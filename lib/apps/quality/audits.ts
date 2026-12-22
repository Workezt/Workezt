import type { ExecContext, OrgContext } from "@/lib/core/context";
import { addActivity, audit, notify } from "@/lib/core/notify";
import { saveFile } from "@/lib/core/files";
import { parseDateKey } from "@/lib/core/parse";
import { readSignatures } from "@/lib/forms/read";
import type { FormDef, Signature } from "@/lib/forms/types";
import { ValidationError } from "../crm";
import { createTask } from "../tasks";
import { coDay, coMonthStart, coYear, parseCo } from "../sst/dates";
import { createNonconformity } from "./nc";
import { CLAUSE_BY_KEY, clauseLabel } from "./audit-clauses";
import { STANDARDS, type Standard } from "./systems";

/**
 * Auditorías internas (ISO 9001 9.2 · ISO 19011), integradas con las demás normas del sistema:
 *  programa anual → auditoría planeada (proceso o área, normas, mes) → plan (fechas, equipo, auditados, numerales,
 *  reuniones) → lista de verificación (resultado y evidencia por pregunta) → hallazgos → informe firmado → cierre
 *  (cada no conformidad abre un problema, una sola vez) → evaluación de los auditores.
 *
 * Reglas:
 *  - Independencia (9.2.2 c): nadie audita un proceso en el que trabaja o del que es responsable.
 *  - Competencia: entre el líder y el equipo deben cubrir todas las normas de la auditoría.
 *  - Quien está asignado como auditor (por su usuario) ejecuta la auditoría aunque no tenga permisos de Calidad;
 *    el plan lo arma Calidad (quality.write) y el cierre lo hace Calidad o el auditor líder.
 *  - Los formatos PGA/PAI/LVA/IAU/EAU del catálogo siguen disponibles para quien ya los usa.
 */

type Db = ExecContext["db"];
export const AUDIT_ENTITY = "quality_audit";
export const AUDIT_ATTACHMENT = `att:${AUDIT_ENTITY}`;

export const AUDIT_STATUS_LABEL: Record<string, string> = {
  planned: "Planeada", scheduled: "Con plan", in_progress: "En ejecución", closed: "Cerrada", canceled: "Cancelada",
};
export const AUDIT_STATUS_TONE: Record<string, string> = { planned: "slate", scheduled: "blue", in_progress: "amber", closed: "emerald", canceled: "rose" };

export const AUDIT_RESULTS = [
  { value: "C", label: "Conforme", tone: "emerald" },
  { value: "NC", label: "No conforme", tone: "rose" },
  { value: "OBS", label: "Observación", tone: "amber" },
  { value: "OM", label: "Oportunidad de mejora", tone: "cyan" },
  { value: "NA", label: "No aplica", tone: "slate" },
] as const;
export type AuditResult = (typeof AUDIT_RESULTS)[number]["value"];
export const RESULT_LABEL = Object.fromEntries(AUDIT_RESULTS.map((r) => [r.value, r.label])) as Record<string, string>;
export const RESULT_TONE = Object.fromEntries(AUDIT_RESULTS.map((r) => [r.value, r.tone])) as Record<string, string>;
/** Resultados que son hallazgo */
export const FINDING_KINDS = ["NC", "OBS", "OM"] as const;
export const NC_SEVERITY = [
  { value: "major", label: "Mayor", hint: "Falla del sistema: un requisito no se cumple en absoluto o el problema afecta al cliente o a la ley" },
  { value: "minor", label: "Menor", hint: "Falla puntual: el requisito se cumple casi siempre, pero hubo un caso que no" },
] as const;
const SEVERITY_TO_NC: Record<string, string> = { major: "HIGH", minor: "MEDIUM" };

/** Firmas del informe (mismo patrón que los formatos del SGC: PNG dibujado + nombre). */
export const AUDIT_SIGN_DEF = {
  signatures: [{ role: "lider", label: "Auditor líder" }, { role: "auditado", label: "Responsable del proceso auditado" }],
} as unknown as FormDef;

export const MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

const KNOWN = new Set<string>(STANDARDS.map((s) => s.key));
const t = (v: string | null | undefined, max = 2000) => v?.trim().slice(0, max) || null;
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
export const standardsOf = (v: unknown) => ids(v).filter((s): s is Standard => KNOWN.has(s));
const norm = (s: string | null | undefined) => (s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const dateOf = (key: string | null | undefined, field: string, label: string) => {
  if (!key) return null;
  const k = parseDateKey(key);
  if (!k) throw new ValidationError({ [field]: `«${label}» no es una fecha válida` });
  return new Date(`${k}T12:00:00Z`);
};

function validStandards(list: string[], field = "standards") {
  const out = [...new Set(list)].filter((s): s is Standard => KNOWN.has(s));
  if (!out.length) throw new ValidationError({ [field]: "Elige al menos una norma" });
  return out;
}

// ───────────── Programa anual ─────────────

export async function saveAuditProgram(ctx: ExecContext, year: number, d: { objectives?: string; scope?: string; criteria?: string; risks?: string; standards: string[] }) {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new ValidationError({ year: "Año no válido" });
  const standards = validStandards(["iso9001", ...d.standards]);
  const data = { objectives: t(d.objectives), scope: t(d.scope), criteria: t(d.criteria), risks: t(d.risks), standards };
  const where = { organizationId_year: { organizationId: ctx.orgId, year } };
  return ctx.db.qualityAuditProgram.upsert({ where, create: { organizationId: ctx.orgId, year, createdById: ctx.actorId, ...data }, update: data });
}

async function findProgram(ctx: ExecContext, id: string) {
  const p = id ? await ctx.db.qualityAuditProgram.findFirst({ where: { id } }) : null;
  if (!p) throw new ValidationError({ programId: "Programa de auditorías no encontrado" });
  return p;
}

/** Siguiente código AUD-AAAA-NN del año del programa. */
async function nextAuditCode(db: Db, programId: string, year: number) {
  const codes = await db.qualityAudit.findMany({ where: { programId }, select: { code: true } });
  const n = codes.reduce((m, c) => Math.max(m, Number(/(\d+)$/.exec(c.code)?.[1] ?? 0)), 0) + 1;
  return `AUD-${year}-${String(n).padStart(2, "0")}`;
}

/** Agrega una auditoría al programa (por proceso o por área), con sus normas y el mes planeado. */
export async function addPlannedAudit(ctx: ExecContext, programId: string, d: { processId?: string | null; area?: string | null; title?: string | null; standards: string[]; plannedMonth: number }) {
  const program = await findProgram(ctx, programId);
  const processId = d.processId || null;
  const area = t(d.area, 200);
  if (!processId && !area) throw new ValidationError({ processId: "Elige el proceso o escribe el área que se va a auditar" });
  const proc = processId ? await ctx.db.qualityProcess.findFirst({ where: { id: processId }, select: { code: true, name: true } }) : null;
  if (processId && !proc) throw new ValidationError({ processId: "Selecciona un proceso de tu empresa" });
  const month = Number(d.plannedMonth);
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new ValidationError({ plannedMonth: "Elige el mes planeado" });
  const programStd = standardsOf(program.standards);
  const standards = validStandards(d.standards.length ? d.standards : ["iso9001"]);
  const outside = standards.filter((s) => !programStd.includes(s));
  if (outside.length) throw new ValidationError({ standards: `El programa ${program.year} no cubre ${outside.map((s) => STANDARDS.find((x) => x.key === s)?.short ?? s).join(", ")}: agrégala primero al programa` });
  const title = (t(d.title, 160) ?? (proc ? `${proc.code} · ${proc.name}` : area!)).slice(0, 160);
  for (let i = 0; i < 4; i++) {
    try {
      const a = await ctx.db.qualityAudit.create({
        data: {
          organizationId: ctx.orgId, programId: program.id, code: await nextAuditCode(ctx.db, program.id, program.year), title, processId, area, standards,
          plannedMonth: month, createdById: ctx.actorId, clauses: defaultClauses(standards),
        },
      });
      await addActivity(ctx, AUDIT_ENTITY, a.id, `Auditoría planeada para ${MONTHS[month - 1].toLowerCase()} de ${program.year}`);
      return a;
    } catch (e) {
      if ((e as { code?: string }).code !== "P2002" || i === 3) throw e; // dos personas agregando a la vez: otro consecutivo
    }
  }
  throw new Error("No se pudo asignar el código de la auditoría");
}

/** Numerales sugeridos para auditar un proceso: los comunes de proceso y los propios de cada norma (se ajustan en el plan). */
const PROCESS_NUMS = ["4.4", "6.1", "6.2", "7.2", "7.5", "8.1", "9.1", "10.2"];
export const defaultClauses = (standards: readonly string[]) =>
  [...CLAUSE_BY_KEY.values()].filter((c) => standards.includes(c.standard) && (PROCESS_NUMS.includes(c.num) || (c.own && c.standard !== "iso9001"))).map((c) => c.key);

async function findAudit(ctx: ExecContext, id: string) {
  const a = id ? await ctx.db.qualityAudit.findFirst({ where: { id } }) : null;
  if (!a) throw new ValidationError({ id: "Auditoría no encontrada" });
  return a;
}
const editable = (a: { status: string; code: string }) => {
  if (a.status === "closed") throw new ValidationError({ id: `La auditoría ${a.code} está cerrada` });
  if (a.status === "canceled") throw new ValidationError({ id: `La auditoría ${a.code} está cancelada` });
};

export async function cancelAudit(ctx: ExecContext, id: string, reason: string) {
  const a = await findAudit(ctx, id);
  editable(a);
  const note = reason?.trim() ?? "";
  if (note.length < 5) throw new ValidationError({ reason: "Escribe por qué se cancela la auditoría" });
  const done = await ctx.db.qualityAuditItem.count({ where: { auditId: a.id, result: { not: null } } });
  if (done) throw new ValidationError({ reason: "La auditoría ya tiene preguntas calificadas: ciérrala con lo encontrado" });
  const r = await ctx.db.qualityAudit.updateMany({ where: { id: a.id, status: { notIn: ["closed", "canceled"] } }, data: { status: "canceled", cancelReason: note.slice(0, 1000) } });
  if (!r.count) return false;
  await addActivity(ctx, AUDIT_ENTITY, a.id, `Cancelada: ${note.slice(0, 1000)}`);
  await audit(ctx, "QualityAuditCanceled", AUDIT_ENTITY, a.id, { code: a.code, reason: note.slice(0, 1000) });
  return true;
}

// ───────────── Auditores ─────────────

export type AuditorInput = {
  name: string; kind?: string; userId?: string | null; employeeId?: string | null; email?: string | null; company?: string | null;
  competence?: string | null; standards: string[]; ownProcessIds?: string[];
};

export async function saveAuditor(ctx: ExecContext, id: string | null, d: AuditorInput) {
  const name = t(d.name, 120);
  if (!name) throw new ValidationError({ name: "Escribe el nombre del auditor" });
  const kind = d.kind === "external" ? "external" : "internal";
  const userId = d.userId || null, employeeId = d.employeeId || null;
  if (userId && !(await ctx.db.membership.findFirst({ where: { userId, status: "ACTIVE" }, select: { id: true } }))) throw new ValidationError({ userId: "Selecciona un usuario activo de tu empresa" });
  if (employeeId && !(await ctx.db.employee.findFirst({ where: { id: employeeId }, select: { id: true } }))) throw new ValidationError({ employeeId: "Selecciona un trabajador de tu empresa" });
  const own = [...new Set(d.ownProcessIds ?? [])].filter(Boolean);
  if (own.length && (await ctx.db.qualityProcess.count({ where: { id: { in: own } } })) !== own.length) throw new ValidationError({ ownProcessIds: "Elige procesos de tu empresa" });
  if (userId) {
    const dup = await ctx.db.qualityAuditor.findFirst({ where: { userId, ...(id ? { id: { not: id } } : {}) }, select: { name: true } });
    if (dup) throw new ValidationError({ userId: `Ese usuario ya está registrado como auditor (${dup.name})` });
  }
  const data = {
    name, kind, userId, employeeId, email: t(d.email, 200), company: kind === "external" ? t(d.company, 200) : null,
    competence: t(d.competence, 4000), standards: validStandards(d.standards), ownProcessIds: own,
  };
  if (id) {
    const prev = await ctx.db.qualityAuditor.findFirst({ where: { id }, select: { id: true } });
    if (!prev) throw new ValidationError({ id: "Auditor no encontrado" });
    return ctx.db.qualityAuditor.update({ where: { id }, data });
  }
  return ctx.db.qualityAuditor.create({ data: { organizationId: ctx.orgId, ...data } });
}

export async function setAuditorActive(ctx: ExecContext, id: string, active: boolean) {
  const r = await ctx.db.qualityAuditor.updateMany({ where: { id }, data: { active } });
  if (!r.count) throw new ValidationError({ id: "Auditor no encontrado" });
}

/**
 * Independencia (9.2.2 c): el auditor no puede auditar un proceso en el que trabaja o del que es responsable.
 * Se mira lo que se declaró al registrarlo y el responsable escrito en el proceso (nombre o cargo).
 */
export async function independenceIssue(db: Db, auditor: { name: string; ownProcessIds: unknown; employeeId: string | null; userId: string | null }, processId: string | null) {
  if (!processId) return null;
  const proc = await db.qualityProcess.findFirst({ where: { id: processId }, select: { code: true, name: true, owner: true } });
  if (!proc) return null;
  if (ids(auditor.ownProcessIds).includes(processId)) return `${auditor.name} trabaja en el proceso ${proc.code} · ${proc.name}: no puede auditarlo (la auditoría debe ser imparcial). Elige otro auditor.`;
  const owner = norm(proc.owner);
  if (!owner) return null;
  const names = [auditor.name];
  if (auditor.employeeId) {
    const e = await db.employee.findFirst({ where: { id: auditor.employeeId }, select: { name: true, position: true } });
    if (e) names.push(e.name, e.position ?? "");
  }
  if (auditor.userId) {
    const m = await db.membership.findFirst({ where: { userId: auditor.userId }, select: { user: { select: { name: true } } } });
    if (m) names.push(m.user.name);
  }
  if (names.some((n) => norm(n) && norm(n) === owner)) return `${auditor.name} es responsable del proceso ${proc.code} · ${proc.name}: no puede auditarlo (la auditoría debe ser imparcial). Elige otro auditor.`;
  return null;
}

// ───────────── Plan de la auditoría ─────────────

export type AuditPlanInput = {
  objective?: string; scope?: string; criteria?: string; startDate?: string; endDate?: string; plannedMonth?: number;
  leadAuditorId?: string | null; teamIds?: string[]; auditees?: string; openingAt?: string; closingAt?: string; clauses?: string[];
};

/**
 * Guarda el plan: valida independencia y competencia del equipo, arma la lista de verificación con las preguntas
 * guía de los numerales nuevos (las ya calificadas no se tocan) y avisa a los auditores con usuario.
 */
export async function saveAuditPlan(ctx: ExecContext, id: string, d: AuditPlanInput) {
  const a = await findAudit(ctx, id);
  editable(a);
  const program = await findProgram(ctx, a.programId);
  const startDate = dateOf(d.startDate, "startDate", "Fecha de inicio"), endDate = dateOf(d.endDate, "endDate", "Fecha de fin") ?? startDate;
  if (startDate && endDate && endDate < startDate) throw new ValidationError({ endDate: "La fecha de fin no puede ser antes del inicio" });
  if (startDate && coYear(startDate) !== program.year) throw new ValidationError({ startDate: `La auditoría es del programa ${program.year}: elige una fecha de ese año` });
  const leadAuditorId = d.leadAuditorId || null;
  const teamIds = [...new Set(d.teamIds ?? [])].filter((x) => x && x !== leadAuditorId);
  const all = [leadAuditorId, ...teamIds].filter((x): x is string => !!x);
  const auditors = all.length ? await ctx.db.qualityAuditor.findMany({ where: { id: { in: all } } }) : [];
  if (auditors.length !== all.length) throw new ValidationError({ leadAuditorId: "Elige auditores registrados en tu empresa" });
  if (auditors.some((x) => !x.active && x.id !== a.leadAuditorId && !ids(a.teamIds).includes(x.id))) throw new ValidationError({ teamIds: "Hay un auditor desactivado en el equipo" });
  for (const au of auditors) {
    const issue = await independenceIssue(ctx.db, au, a.processId);
    if (issue) throw new ValidationError({ [au.id === leadAuditorId ? "leadAuditorId" : "teamIds"]: issue });
  }
  const std = standardsOf(a.standards);
  if (auditors.length) {
    const covered = new Set(auditors.flatMap((x) => standardsOf(x.standards)));
    const missing = std.filter((s) => !covered.has(s));
    if (missing.length) throw new ValidationError({ teamIds: `Nadie en el equipo es competente en ${missing.map((s) => STANDARDS.find((x) => x.key === s)?.short ?? s).join(", ")}: agrega un auditor que la conozca o actualiza su competencia` });
  }
  const clauses = [...new Set(d.clauses ?? ids(a.clauses))].filter((k) => { const c = CLAUSE_BY_KEY.get(k); return c && std.includes(c.standard); });
  const month = d.plannedMonth ? Number(d.plannedMonth) : a.plannedMonth;
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new ValidationError({ plannedMonth: "Mes no válido" });
  const openingAt = d.openingAt ? parseCo(d.openingAt) : null, closingAt = d.closingAt ? parseCo(d.closingAt) : null;
  if (d.openingAt && !openingAt) throw new ValidationError({ openingAt: "Fecha de la reunión de apertura no válida" });
  if (d.closingAt && !closingAt) throw new ValidationError({ closingAt: "Fecha de la reunión de cierre no válida" });

  const status = a.status === "planned" && startDate && leadAuditorId ? "scheduled" : a.status;
  await ctx.db.qualityAudit.update({
    where: { id: a.id },
    data: {
      objective: t(d.objective), scope: t(d.scope), criteria: t(d.criteria), startDate, endDate, plannedMonth: month,
      leadAuditorId, teamIds, auditees: t(d.auditees, 1000), openingAt, closingAt, clauses, status,
    },
  });
  // Lista de verificación: preguntas guía de los numerales nuevos; se quitan las de numerales retirados que aún no se calificaron
  const items = await ctx.db.qualityAuditItem.findMany({ where: { auditId: a.id }, select: { id: true, clauseKey: true, result: true, position: true } });
  const have = new Set(items.map((i) => i.clauseKey));
  const removed = items.filter((i) => i.clauseKey && !clauses.includes(i.clauseKey) && !i.result).map((i) => i.id);
  if (removed.length) await ctx.db.qualityAuditItem.deleteMany({ where: { id: { in: removed }, result: null } });
  let pos = items.reduce((m, i) => Math.max(m, i.position), 0);
  const fresh = clauses.filter((k) => !have.has(k)).flatMap((k) => CLAUSE_BY_KEY.get(k)!.questions.map((q) => ({ organizationId: ctx.orgId, auditId: a.id, clauseKey: k, clause: clauseLabel(k), question: q, position: ++pos })));
  if (fresh.length) await ctx.db.qualityAuditItem.createMany({ data: fresh });

  // Aviso a los auditores nuevos que tienen usuario en la app
  const before = new Set([a.leadAuditorId, ...ids(a.teamIds)].filter(Boolean));
  const newcomers = auditors.filter((x) => !before.has(x.id) && x.userId).map((x) => x.userId!);
  if (newcomers.length) {
    await notify(ctx, newcomers.filter((u) => u !== ctx.actorId), {
      title: `Te asignaron la auditoría ${a.code}`, body: `${a.title}${startDate ? ` · desde el ${coDay(startDate)}` : ""}`, link: `/quality/auditorias/${a.id}`,
    });
  }
  await addActivity(ctx, AUDIT_ENTITY, a.id, `Plan actualizado${status !== a.status ? " (auditoría con plan)" : ""}`);
}

// ───────────── Lista de verificación ─────────────

export async function addAuditItem(ctx: ExecContext, auditId: string, d: { question: string; clauseKey?: string | null }) {
  const a = await findAudit(ctx, auditId);
  editable(a);
  const question = t(d.question, 1000);
  if (!question) throw new ValidationError({ question: "Escribe la pregunta" });
  const clauseKey = d.clauseKey && CLAUSE_BY_KEY.has(d.clauseKey) ? d.clauseKey : null;
  const last = await ctx.db.qualityAuditItem.findFirst({ where: { auditId: a.id }, orderBy: { position: "desc" }, select: { position: true } });
  return ctx.db.qualityAuditItem.create({ data: { organizationId: ctx.orgId, auditId: a.id, clauseKey, clause: clauseKey ? clauseLabel(clauseKey) : null, question, position: (last?.position ?? 0) + 1 } });
}

async function findItem(ctx: ExecContext, itemId: string) {
  const it = itemId ? await ctx.db.qualityAuditItem.findFirst({ where: { id: itemId } }) : null;
  if (!it) throw new ValidationError({ itemId: "Pregunta no encontrada" });
  const a = await findAudit(ctx, it.auditId);
  return { it, a };
}

export async function editAuditItem(ctx: ExecContext, itemId: string, question: string) {
  const { it, a } = await findItem(ctx, itemId);
  editable(a);
  const q = t(question, 1000);
  if (!q) throw new ValidationError({ question: "Escribe la pregunta" });
  await ctx.db.qualityAuditItem.update({ where: { id: it.id }, data: { question: q } });
}

export async function removeAuditItem(ctx: ExecContext, itemId: string) {
  const { it, a } = await findItem(ctx, itemId);
  editable(a);
  if (it.result) throw new ValidationError({ itemId: "La pregunta ya tiene resultado: márcala «No aplica» si no corresponde" });
  await ctx.db.qualityAuditItem.deleteMany({ where: { id: it.id, result: null } });
}

/**
 * Resultado de una pregunta con su evidencia (y adjuntos). Si es NC, observación u oportunidad de mejora queda
 * como hallazgo; si deja de serlo, el hallazgo se quita (salvo que ya haya abierto un problema).
 */
export async function recordItemResult(ctx: ExecContext, itemId: string, d: { result: string; evidence?: string; severity?: string | null; files?: File[] }) {
  const { it, a } = await findItem(ctx, itemId);
  editable(a);
  if (!a.leadAuditorId) throw new ValidationError({ itemId: "Primero completa el plan con el auditor líder" });
  const result = d.result as AuditResult;
  if (!AUDIT_RESULTS.some((r) => r.value === result)) throw new ValidationError({ result: "Elige el resultado" });
  const evidence = t(d.evidence, 4000);
  const isFinding = (FINDING_KINDS as readonly string[]).includes(result);
  if (isFinding && !evidence) throw new ValidationError({ evidence: "Describe la evidencia: qué se vio, dónde y a quién (se necesita para todo hallazgo)" });
  const severity = result === "NC" ? (d.severity === "major" ? "major" : d.severity === "minor" ? "minor" : null) : null;
  if (result === "NC" && !severity) throw new ValidationError({ severity: "Indica si la no conformidad es mayor o menor" });
  const finding = await ctx.db.qualityAuditFinding.findFirst({ where: { itemId: it.id } });
  if (finding?.nonconformityId && result !== "NC") throw new ValidationError({ result: "Esta no conformidad ya abrió un problema: el resultado no se puede cambiar" });

  const fileIds = ids(it.fileIds);
  for (const f of d.files ?? []) fileIds.push(await saveFile(ctx, f, { entityType: AUDIT_ATTACHMENT, entityId: a.id }));
  await ctx.db.qualityAuditItem.update({ where: { id: it.id }, data: { result, evidence, fileIds: fileIds.slice(0, 20), checkedById: ctx.actorId, checkedAt: new Date() } });

  if (isFinding) {
    const data = { kind: result, severity, clause: it.clause, processId: a.processId, description: finding?.nonconformityId ? finding.description : `${it.question}`.slice(0, 2000), evidence };
    if (finding) await ctx.db.qualityAuditFinding.update({ where: { id: finding.id }, data: finding.nonconformityId ? { evidence } : data });
    else {
      try { await ctx.db.qualityAuditFinding.create({ data: { organizationId: ctx.orgId, auditId: a.id, itemId: it.id, createdById: ctx.actorId, ...data } }); }
      catch (e) { if ((e as { code?: string }).code !== "P2002") throw e; } // doble clic: el hallazgo ya existe
    }
  } else if (finding) {
    await ctx.db.qualityAuditFinding.deleteMany({ where: { id: finding.id, nonconformityId: null } });
  }
  if (a.status === "planned" || a.status === "scheduled") {
    await ctx.db.qualityAudit.updateMany({ where: { id: a.id, status: { in: ["planned", "scheduled"] } }, data: { status: "in_progress" } });
  }
}

// ───────────── Hallazgos ─────────────

/** Hallazgo que no sale de una pregunta de la lista (algo que se vio en el recorrido). */
export async function addFinding(ctx: ExecContext, auditId: string, d: { kind: string; severity?: string | null; clauseKey?: string | null; description: string; evidence?: string }) {
  const a = await findAudit(ctx, auditId);
  editable(a);
  if (!(FINDING_KINDS as readonly string[]).includes(d.kind)) throw new ValidationError({ kind: "Elige el tipo de hallazgo" });
  const description = t(d.description);
  if (!description) throw new ValidationError({ description: "Describe el hallazgo" });
  const evidence = t(d.evidence, 4000);
  if (!evidence) throw new ValidationError({ evidence: "Describe la evidencia del hallazgo" });
  const severity = d.kind === "NC" ? (d.severity === "major" || d.severity === "minor" ? d.severity : null) : null;
  if (d.kind === "NC" && !severity) throw new ValidationError({ severity: "Indica si la no conformidad es mayor o menor" });
  const clause = d.clauseKey && CLAUSE_BY_KEY.has(d.clauseKey) ? clauseLabel(d.clauseKey) : null;
  const f = await ctx.db.qualityAuditFinding.create({ data: { organizationId: ctx.orgId, auditId: a.id, kind: d.kind, severity, clause, processId: a.processId, description, evidence, createdById: ctx.actorId } });
  if (a.status === "planned" || a.status === "scheduled") await ctx.db.qualityAudit.updateMany({ where: { id: a.id, status: { in: ["planned", "scheduled"] } }, data: { status: "in_progress" } });
  return f;
}

export async function updateFinding(ctx: ExecContext, findingId: string, d: { description?: string; severity?: string | null }) {
  const f = findingId ? await ctx.db.qualityAuditFinding.findFirst({ where: { id: findingId } }) : null;
  if (!f) throw new ValidationError({ findingId: "Hallazgo no encontrado" });
  editable(await findAudit(ctx, f.auditId));
  if (f.nonconformityId) throw new ValidationError({ findingId: "Este hallazgo ya abrió un problema: los cambios se hacen en el problema" });
  const description = t(d.description) ?? f.description;
  const severity = f.kind === "NC" ? (d.severity === "major" || d.severity === "minor" ? d.severity : f.severity) : null;
  await ctx.db.qualityAuditFinding.update({ where: { id: f.id }, data: { description, severity } });
}

export async function removeFinding(ctx: ExecContext, findingId: string) {
  const f = findingId ? await ctx.db.qualityAuditFinding.findFirst({ where: { id: findingId } }) : null;
  if (!f) throw new ValidationError({ findingId: "Hallazgo no encontrado" });
  editable(await findAudit(ctx, f.auditId));
  if (f.itemId) throw new ValidationError({ findingId: "Este hallazgo sale de una pregunta: cambia el resultado de la pregunta" });
  const r = await ctx.db.qualityAuditFinding.deleteMany({ where: { id: f.id, nonconformityId: null } });
  if (!r.count) throw new ValidationError({ findingId: "Este hallazgo ya abrió un problema y no se puede quitar" });
}

const CLAIM = "claim:";
const STALE_CLAIM_MS = 60_000;
const ncTitle = (code: string, n: number, f: { clause: string | null; description: string }) =>
  `${code}-H${n}${f.clause ? ` · ${f.clause.replace(/^(ISO[^ ]* )/, "")}` : ""}: ${f.description}`.replace(/\s+/g, " ").slice(0, 200);

/**
 * Abre el problema (Nonconformity) de un hallazgo NC, una sola vez: el hallazgo se «reclama» antes de crear el
 * problema, así un doble clic, un reintento o el cierre de la auditoría no lo duplican. Devuelve el id del problema.
 */
export async function raiseFindingNc(ctx: ExecContext, findingId: string): Promise<string> {
  const f = findingId ? await ctx.db.qualityAuditFinding.findFirst({ where: { id: findingId } }) : null;
  if (!f) throw new ValidationError({ findingId: "Hallazgo no encontrado" });
  if (f.kind !== "NC") throw new ValidationError({ findingId: "Solo las no conformidades abren un problema" });
  if (f.nonconformityId && !f.nonconformityId.startsWith(CLAIM)) return f.nonconformityId;
  const a = await findAudit(ctx, f.auditId);
  if (a.status === "canceled") throw new ValidationError({ findingId: "La auditoría está cancelada" });
  if (!f.severity) throw new ValidationError({ findingId: "Indica si la no conformidad es mayor o menor" });
  const all = await ctx.db.qualityAuditFinding.findMany({ where: { auditId: a.id, kind: "NC" }, orderBy: { createdAt: "asc" }, select: { id: true } });
  const title = ncTitle(a.code, all.findIndex((x) => x.id === f.id) + 1, f);
  const claim = `${CLAIM}${f.id}`;
  let got = await ctx.db.qualityAuditFinding.updateMany({ where: { id: f.id, nonconformityId: null }, data: { nonconformityId: claim } });
  if (!got.count) {
    const now = await ctx.db.qualityAuditFinding.findFirstOrThrow({ where: { id: f.id } });
    if (now.nonconformityId && !now.nonconformityId.startsWith(CLAIM)) return now.nonconformityId;
    // Reclamo viejo (el proceso que lo tomó se cayó): si el problema alcanzó a crearse se enlaza; si no, se retoma
    if (now.updatedAt.getTime() > Date.now() - STALE_CLAIM_MS) throw new ValidationError({ findingId: "El problema de este hallazgo se está creando: espera un momento" });
    const orphan = await ctx.db.nonconformity.findFirst({ where: { sourceRef: a.code, title }, select: { id: true } });
    if (orphan) {
      await ctx.db.qualityAuditFinding.update({ where: { id: f.id }, data: { nonconformityId: orphan.id } });
      return orphan.id;
    }
    got = await ctx.db.qualityAuditFinding.updateMany({ where: { id: f.id, nonconformityId: claim, updatedAt: now.updatedAt }, data: { nonconformityId: claim } });
    if (!got.count) throw new ValidationError({ findingId: "El problema de este hallazgo se está creando: espera un momento" });
  }
  try {
    const nc = await createNonconformity(ctx, {
      title, kind: "CORRECTIVE", origin: "Auditoría interna", severity: SEVERITY_TO_NC[f.severity] ?? "MEDIUM", processId: f.processId,
      sourceRef: a.code, detectedAt: coDay(a.startDate && a.startDate < new Date() ? a.startDate : new Date()),
      description: [
        `No conformidad ${f.severity === "major" ? "mayor" : "menor"} de la auditoría interna ${a.code} (${a.title}).`,
        f.clause ? `Requisito: ${f.clause}.` : "", `Hallazgo: ${f.description}`, f.evidence ? `Evidencia: ${f.evidence}` : "",
      ].filter(Boolean).join("\n"),
    });
    await ctx.db.qualityAuditFinding.update({ where: { id: f.id }, data: { nonconformityId: nc.id } });
    await addActivity(ctx, AUDIT_ENTITY, a.id, `Problema ${nc.code} abierto por un hallazgo`);
    return nc.id;
  } catch (e) {
    await ctx.db.qualityAuditFinding.updateMany({ where: { id: f.id, nonconformityId: claim }, data: { nonconformityId: null } });
    throw e;
  }
}

/** Tarea opcional para una observación u oportunidad de mejora (una por hallazgo). */
export async function addFindingTask(ctx: ExecContext, findingId: string, d: { title: string; assigneeId?: string; dueDate?: string }) {
  const f = findingId ? await ctx.db.qualityAuditFinding.findFirst({ where: { id: findingId } }) : null;
  if (!f) throw new ValidationError({ findingId: "Hallazgo no encontrado" });
  if (f.kind === "NC") throw new ValidationError({ findingId: "Las no conformidades se tratan en su problema" });
  if (f.taskId) throw new ValidationError({ findingId: "Este hallazgo ya tiene su tarea" });
  const a = await findAudit(ctx, f.auditId);
  const task = await createTask(ctx, { title: d.title || f.description.slice(0, 200), assigneeId: d.assigneeId, dueDate: d.dueDate, description: `${RESULT_LABEL[f.kind]} de la auditoría ${a.code}: ${f.description}`, sourceType: AUDIT_ENTITY, sourceId: a.id });
  const r = await ctx.db.qualityAuditFinding.updateMany({ where: { id: f.id, taskId: null }, data: { taskId: task.id } });
  if (!r.count) await ctx.db.task.update({ where: { id: task.id }, data: { status: "CANCELED" } }); // otra persona la creó a la vez
  return task;
}

// ───────────── Reuniones, informe, firmas y cierre ─────────────

export async function saveAuditReport(ctx: ExecContext, id: string, d: { openingNotes?: string; closingNotes?: string; summary?: string; conclusions?: string; strengths?: string; openingAt?: string; closingAt?: string }) {
  const a = await findAudit(ctx, id);
  editable(a);
  const at = (v: string | undefined, field: string, prev: Date | null) => {
    if (v === undefined) return prev;
    if (!v) return null;
    const x = parseCo(v);
    if (!x) throw new ValidationError({ [field]: "Fecha y hora no válidas" });
    return x;
  };
  await ctx.db.qualityAudit.update({
    where: { id: a.id },
    data: {
      openingNotes: t(d.openingNotes, 4000), closingNotes: t(d.closingNotes, 4000), summary: t(d.summary, 4000), conclusions: t(d.conclusions, 4000), strengths: t(d.strengths, 4000),
      openingAt: at(d.openingAt, "openingAt", a.openingAt), closingAt: at(d.closingAt, "closingAt", a.closingAt),
    },
  });
}

export async function signAudit(ctx: ExecContext, id: string, form: FormData) {
  const a = await findAudit(ctx, id);
  editable(a);
  const prev = (Array.isArray(a.signatures) ? a.signatures : []) as Signature[];
  const next = readSignatures(AUDIT_SIGN_DEF, form, prev, ctx.actorId);
  if (next.length === prev.length) throw new ValidationError({ sig: "Dibuja la firma y escribe el nombre" });
  // Solo se agrega si nadie firmó el mismo rol entre tanto
  const r = await ctx.db.qualityAudit.updateMany({ where: { id: a.id, updatedAt: a.updatedAt }, data: { signatures: next } });
  if (!r.count) throw new ValidationError({ sig: "Otra persona cambió la auditoría al mismo tiempo: recarga e intenta de nuevo" });
}

/** Lo que falta para cerrar (vacío = se puede cerrar). */
export async function closeBlockers(db: Db, a: { id: string; leadAuditorId: string | null; summary: string | null; conclusions: string | null; signatures: unknown }) {
  const [items, pending, ncNoSev] = await Promise.all([
    db.qualityAuditItem.count({ where: { auditId: a.id } }),
    db.qualityAuditItem.count({ where: { auditId: a.id, result: null } }),
    db.qualityAuditFinding.count({ where: { auditId: a.id, kind: "NC", severity: null } }),
  ]);
  const out: string[] = [];
  if (!a.leadAuditorId) out.push("Asignar el auditor líder en el plan");
  if (!items) out.push("Agregar preguntas a la lista de verificación");
  if (pending) out.push(`Calificar ${pending === 1 ? "la pregunta pendiente" : `las ${pending} preguntas pendientes`} (o marcarlas «No aplica»)`);
  if (ncNoSev) out.push("Indicar si cada no conformidad es mayor o menor");
  if (!a.summary) out.push("Escribir el resumen del informe");
  if (!a.conclusions) out.push("Escribir las conclusiones");
  if (!((Array.isArray(a.signatures) ? a.signatures : []) as Signature[]).some((s) => s.role === "lider")) out.push("Firma del auditor líder");
  return out;
}

/**
 * Cierra la auditoría: abre el problema de cada no conformidad (sin duplicar si se reintenta) y deja el informe cerrado.
 * Devuelve los ids de los problemas de la auditoría.
 */
export async function closeAudit(ctx: ExecContext, id: string) {
  const a = await findAudit(ctx, id);
  if (a.status === "canceled") throw new ValidationError({ id: "La auditoría está cancelada" });
  if (a.status !== "closed") {
    const missing = await closeBlockers(ctx.db, a);
    if (missing.length) throw new ValidationError({ id: `Falta para cerrar: ${missing.join(" · ")}` });
  }
  // Los problemas primero: si algo falla a mitad, el reintento completa los que faltan
  const ncFindings = await ctx.db.qualityAuditFinding.findMany({ where: { auditId: a.id, kind: "NC" }, orderBy: { createdAt: "asc" }, select: { id: true } });
  const ncIds: string[] = [];
  for (const f of ncFindings) ncIds.push(await raiseFindingNc(ctx, f.id));
  const r = await ctx.db.qualityAudit.updateMany({ where: { id: a.id, status: { notIn: ["closed", "canceled"] } }, data: { status: "closed", closedAt: new Date() } });
  if (r.count) {
    await addActivity(ctx, AUDIT_ENTITY, a.id, `Cerrada con ${ncIds.length} ${ncIds.length === 1 ? "no conformidad" : "no conformidades"}`);
    await audit(ctx, "QualityAuditClosed", AUDIT_ENTITY, a.id, { code: a.code, nonconformities: ncIds.length });
  }
  return ncIds;
}

// ───────────── Evaluación de los auditores ─────────────

export async function evaluateAuditor(ctx: ExecContext, auditId: string, d: { auditorId: string; rating: number; comments?: string }) {
  const a = await findAudit(ctx, auditId);
  if (a.status !== "closed") throw new ValidationError({ auditorId: "Los auditores se evalúan cuando la auditoría está cerrada" });
  if (![a.leadAuditorId, ...ids(a.teamIds)].includes(d.auditorId)) throw new ValidationError({ auditorId: "Ese auditor no participó en la auditoría" });
  const rating = Number(d.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new ValidationError({ rating: "Califica de 1 a 5" });
  const data = { rating, comments: t(d.comments), evaluatedById: ctx.actorId };
  return ctx.db.qualityAuditEvaluation.upsert({
    where: { auditId_auditorId: { auditId: a.id, auditorId: d.auditorId } },
    create: { organizationId: ctx.orgId, auditId: a.id, auditorId: d.auditorId, ...data }, update: data,
  });
}

// ───────────── Acceso ─────────────

/**
 * Qué puede hacer la persona con la auditoría: leer (Calidad o asignado), ejecutar (Calidad o asignado),
 * planear (Calidad) y cerrar (Calidad o el auditor líder).
 */
export async function auditAccess(ctx: OrgContext, a: { leadAuditorId: string | null; teamIds: unknown }) {
  const mine = await ctx.db.qualityAuditor.findFirst({ where: { userId: ctx.user.id }, select: { id: true } });
  const lead = !!mine && a.leadAuditorId === mine.id;
  const assigned = lead || (!!mine && ids(a.teamIds).includes(mine.id));
  const write = ctx.can("quality.write");
  return { read: ctx.can("quality.read") || assigned, execute: write || assigned, plan: write, close: write || lead, evaluate: write, assigned, lead };
}

export type AuditAction = "read" | "execute" | "plan" | "close" | "evaluate";
export async function assertAuditAccess(ctx: OrgContext, auditId: string, need: AuditAction) {
  const a = auditId ? await ctx.db.qualityAudit.findFirst({ where: { id: auditId }, select: { id: true, leadAuditorId: true, teamIds: true } }) : null;
  if (!a) throw new ValidationError({ id: "Auditoría no encontrada" });
  const acc = await auditAccess(ctx, a);
  if (!acc[need]) throw new Error(need === "plan" || need === "evaluate" ? "Permiso requerido: quality.write" : "Solo Calidad o los auditores asignados a esta auditoría pueden hacerlo");
  return a;
}

/** Auditorías asignadas a la persona (para quien no tiene permisos de Calidad). */
export async function myAudits(ctx: OrgContext) {
  const mine = await ctx.db.qualityAuditor.findFirst({ where: { userId: ctx.user.id }, select: { id: true } });
  if (!mine) return [];
  const list = await ctx.db.qualityAudit.findMany({ where: { status: { not: "canceled" } }, orderBy: [{ startDate: "asc" }, { code: "asc" }] });
  return list.filter((a) => a.leadAuditorId === mine.id || ids(a.teamIds).includes(mine.id));
}

// ───────────── Seguimiento: atrasos, riesgo, programa y revisión ─────────────

/** Fecha límite de una auditoría: su fin, su inicio o el último día del mes planeado. */
export function auditDeadline(a: { startDate: Date | null; endDate: Date | null; plannedMonth: number }, year: number) {
  return a.endDate ?? a.startDate ?? new Date(coMonthStart(year, a.plannedMonth).getTime() - 1);
}

/** Auditorías atrasadas: sin empezar pasada su fecha, o en ejecución y sin cerrar 15 días después del fin. */
export async function overdueAudits(db: Db, now = new Date()) {
  const list = await db.qualityAudit.findMany({ where: { status: { in: ["planned", "scheduled", "in_progress"] } }, select: { id: true, code: true, title: true, status: true, startDate: true, endDate: true, plannedMonth: true, programId: true, leadAuditorId: true } });
  if (!list.length) return [];
  const programs = new Map((await db.qualityAuditProgram.findMany({ where: { id: { in: [...new Set(list.map((a) => a.programId))] } }, select: { id: true, year: true } })).map((p) => [p.id, p.year]));
  const today = coDay(now);
  return list.flatMap((a) => {
    const deadline = auditDeadline(a, programs.get(a.programId) ?? coYear(now));
    const limit = a.status === "in_progress" ? new Date(deadline.getTime() + 15 * 86_400_000) : deadline;
    if (coDay(limit) >= today) return [];
    const days = Math.max(1, Math.floor((now.getTime() - limit.getTime()) / 86_400_000));
    return [{ ...a, deadline, days, reason: a.status === "in_progress" ? "sin cerrar" : a.status === "planned" ? "sin plan" : "sin empezar" }];
  });
}

/**
 * Pista de frecuencia por riesgo (ISO 19011 5.2): problemas del proceso en los últimos 12 meses, los abiertos
 * graves y las no conformidades de auditorías de los últimos 2 años.
 */
export async function riskHints(db: Db, processIds: string[], now = new Date()) {
  const uniq = [...new Set(processIds.filter(Boolean))];
  const out = new Map<string, { score: number; level: "high" | "medium" | "low"; hint: string }>();
  if (!uniq.length) return out;
  const year = new Date(now.getTime() - 365 * 86_400_000), two = new Date(now.getTime() - 730 * 86_400_000);
  const [ncs, findings] = await Promise.all([
    db.nonconformity.findMany({ where: { processId: { in: uniq }, OR: [{ createdAt: { gte: year } }, { status: "open" }] }, select: { processId: true, status: true, severity: true, createdAt: true } }),
    db.qualityAuditFinding.findMany({ where: { processId: { in: uniq }, kind: "NC", createdAt: { gte: two } }, select: { processId: true } }),
  ]);
  for (const p of uniq) {
    const mine = ncs.filter((n) => n.processId === p);
    const score = mine.filter((n) => n.createdAt >= year).length + 2 * mine.filter((n) => n.status === "open" && (n.severity === "HIGH" || n.severity === "CRITICAL")).length + findings.filter((f) => f.processId === p).length;
    const level = score >= 5 ? "high" : score >= 2 ? "medium" : "low";
    out.set(p, {
      score, level,
      hint: level === "high" ? "Riesgo alto: auditar dos veces al año y con más tiempo" : level === "medium" ? "Riesgo medio: auditar una vez al año" : "Riesgo bajo: una vez al año basta, puede ser más corta",
    });
  }
  return out;
}

/** Cumplimiento del programa del año: auditorías cerradas sobre las planeadas (sin canceladas). */
export async function programCompletion(db: Db, year: number) {
  const program = await db.qualityAuditProgram.findFirst({ where: { year }, select: { id: true } });
  if (!program) return null;
  const list = await db.qualityAudit.findMany({ where: { programId: program.id, status: { not: "canceled" } }, select: { status: true } });
  const done = list.filter((a) => a.status === "closed").length;
  return { planned: list.length, done, pct: list.length ? Math.round((done / list.length) * 1000) / 10 : null };
}

/** Resultados de las auditorías cerradas en un periodo, para la revisión por la dirección (9.3.2 c 6). */
export async function auditResultsForPeriod(db: Db, from: Date, to: Date) {
  const audits = await db.qualityAudit.findMany({ where: { status: "closed", closedAt: { gte: from, lte: to } }, orderBy: { closedAt: "asc" }, select: { id: true, code: true, title: true, conclusions: true, processId: true } });
  if (!audits.length) return null;
  const findings = await db.qualityAuditFinding.findMany({ where: { auditId: { in: audits.map((a) => a.id) } }, select: { auditId: true, kind: true, severity: true, clause: true, processId: true, nonconformityId: true } });
  const procs = new Map((await db.qualityProcess.findMany({ where: { id: { in: [...new Set(findings.map((f) => f.processId).filter((x): x is string => !!x))] } }, select: { id: true, code: true } })).map((p) => [p.id, p.code]));
  const by = (k: string, sev?: string) => findings.filter((f) => f.kind === k && (!sev || f.severity === sev)).length;
  const counts = { audits: audits.length, nc: by("NC"), major: by("NC", "major"), minor: by("NC", "minor"), obs: by("OBS"), om: by("OM") };
  const tally = (xs: string[]) => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}: ${n}`).join(" · "); };
  const ncs = findings.filter((f) => f.kind === "NC");
  const lines = [
    `Auditorías internas cerradas: ${counts.audits}. Hallazgos: ${counts.nc} no conformidades (${counts.major} mayores, ${counts.minor} menores), ${counts.obs} observaciones y ${counts.om} oportunidades de mejora.`,
    ncs.length ? `No conformidades por proceso: ${tally(ncs.map((f) => (f.processId && procs.get(f.processId)) || "Sin proceso"))}.` : "",
    ncs.length ? `No conformidades por requisito: ${tally(ncs.map((f) => f.clause ?? "Sin numeral"))}.` : "",
    ...audits.map((a) => `- ${a.code} ${a.title}${a.conclusions ? `: ${a.conclusions.slice(0, 300)}` : ""}`),
  ].filter(Boolean);
  return { counts, lines };
}
