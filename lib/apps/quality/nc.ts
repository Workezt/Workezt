import type { ExecContext, OrgContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { addActivity, audit } from "@/lib/core/notify";
import { ValidationError } from "../crm";
import { createTask, setTaskDone } from "../tasks";
import { keyToDate, localKey } from "../commercial-calendar";

/**
 * Calidad: no conformidades (NC) con acciones correctivas y verificación de eficacia.
 * Estado guardado: "open" | "closed". La etapa intermedia se deduce de sus acciones
 * (tareas con sourceType "nonconformity"): sin acciones → en tratamiento → por verificar.
 */
export const NC_SEVERITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
/** CORRECTIVE: no conformidad real (exige causa raíz, 10.2). IMPROVEMENT: oportunidad de mejora (10.3). */
export const NC_KINDS = [
  { value: "CORRECTIVE", label: "Problema (hay que buscar la causa)" },
  { value: "IMPROVEMENT", label: "Mejora (no hay un problema)" },
] as const;
export const NC_ORIGINS = [
  "Auditoría interna", "Auditoría externa", "Queja o reclamo de un cliente", "Entregable con fallas", "Meta sin cumplir",
  "Revisión de la gerencia", "Pasó algo que estaba en los riesgos", "Calificación de proveedor", "Lo vio el mismo equipo", "Incumplimiento de una ley o norma", "Incidente ambiental", "Incidente de seguridad de la información", "Otro",
] as const;
/** Espina de pescado (Ishikawa, 6M): categorías donde se buscan las causas. */
export const NC_CAUSE_CATEGORIES = [
  { key: "method", label: "Forma de trabajar" }, { key: "people", label: "Personas" }, { key: "materials", label: "Materiales" },
  { key: "machines", label: "Equipos" }, { key: "measurement", label: "Mediciones" }, { key: "environment", label: "Entorno" },
] as const;
export type NcAnalysis = { whys: string[]; causes: Record<string, string> };

export function ncAnalysisOf(v: unknown): NcAnalysis {
  const a = (v && typeof v === "object" ? v : {}) as Partial<NcAnalysis>;
  return { whys: Array.isArray(a.whys) ? a.whys.map(String) : [], causes: a.causes && typeof a.causes === "object" ? (a.causes as Record<string, string>) : {} };
}
export const NC_SOURCE = "nonconformity";
const REPEAT_WINDOW_MS = 20_000;

export type NcPhase = "no_actions" | "in_progress" | "to_verify" | "closed";
export const NC_PHASE_LABEL: Record<NcPhase, string> = {
  no_actions: "Sin plan", in_progress: "En curso", to_verify: "Listo para cerrar", closed: "Cerrado",
};
export const NC_PHASE_TONE: Record<NcPhase, string> = { no_actions: "rose", in_progress: "amber", to_verify: "blue", closed: "emerald" };

export function ncPhase(status: string, actions: { status: string }[]): NcPhase {
  if (status === "closed") return "closed";
  const live = actions.filter((a) => a.status !== "CANCELED");
  if (live.length === 0) return "no_actions";
  return live.some((a) => a.status === "OPEN") ? "in_progress" : "to_verify";
}

/** Hoy en Colombia como medianoche UTC (así se guardan las fechas límite de las tareas). */
const todayKeyDate = () => keyToDate(localKey(Date.now(), "America/Bogota"));
export const isOverdue = (a: { status: string; dueDate: Date | null }) => a.status === "OPEN" && !!a.dueDate && a.dueDate < todayKeyDate();

/** Consecutivo propio (la llave "NC" ya la usan las notas crédito de Facturación). Arranca después del mayor código existente. */
async function nextNcCode(ctx: ExecContext) {
  const key = "quality-nc";
  const where = { organizationId_key: { organizationId: ctx.orgId, key } };
  if (!(await ctx.db.sequence.findFirst({ where: { key }, select: { id: true } }))) {
    const codes = await ctx.db.nonconformity.findMany({ select: { code: true } });
    const max = codes.reduce((m, c) => Math.max(m, Number(/(\d+)$/.exec(c.code)?.[1] ?? 0)), 0);
    await ctx.db.sequence.upsert({ where, create: { organizationId: ctx.orgId, key, value: max }, update: {} }).catch(() => {});
  }
  const seq = await ctx.db.sequence.upsert({ where, create: { organizationId: ctx.orgId, key, value: 1 }, update: { value: { increment: 1 } } });
  return `NC-${String(seq.value).padStart(4, "0")}`;
}

export async function createNonconformity(
  ctx: ExecContext,
  d: {
    title: string; description?: string; supplierId?: string | null; productId?: string | null; severity?: string;
    kind?: string; origin?: string | null; processId?: string | null; sourceRef?: string | null; detectedAt?: string | null; correction?: string | null;
  },
) {
  const title = d.title?.trim() ?? "";
  if (!title) throw new ValidationError({ title: "Título obligatorio" });
  if (title.length > 200) throw new ValidationError({ title: "El título admite hasta 200 caracteres" });
  const severity = d.severity || "MEDIUM";
  if (!(NC_SEVERITIES as readonly string[]).includes(severity)) throw new ValidationError({ severity: "Severidad no válida" });
  const supplierId = d.supplierId || null, productId = d.productId || null;
  // Solo proveedores y productos de esta empresa
  if (supplierId && !(await ctx.db.supplier.findFirst({ where: { id: supplierId }, select: { id: true } }))) {
    throw new ValidationError({ supplierId: "Selecciona un proveedor de tu empresa" });
  }
  if (productId && !(await ctx.db.product.findFirst({ where: { id: productId }, select: { id: true } }))) {
    throw new ValidationError({ productId: "Selecciona un producto de tu empresa" });
  }
  const kind = d.kind || "CORRECTIVE";
  if (!NC_KINDS.some((k) => k.value === kind)) throw new ValidationError({ kind: "Tipo de acción no válido" });
  const origin = d.origin?.trim() || null;
  if (origin && !(NC_ORIGINS as readonly string[]).includes(origin)) throw new ValidationError({ origin: "Origen no válido" });
  const processId = d.processId || null;
  if (processId && !(await ctx.db.qualityProcess.findFirst({ where: { id: processId }, select: { id: true } }))) {
    throw new ValidationError({ processId: "Selecciona un proceso de tu empresa" });
  }
  const detectedAt = d.detectedAt && /^\d{4}-\d{2}-\d{2}$/.test(d.detectedAt) ? new Date(`${d.detectedAt}T12:00:00Z`) : null;
  if (detectedAt && detectedAt.getTime() > Date.now() + 86_400_000) throw new ValidationError({ detectedAt: "La fecha de detección no puede ser futura" });
  const description = d.description?.trim().slice(0, 4000) || null;
  // Doble clic o reenvío del formulario: la misma NC recién registrada no se repite
  const recent = await ctx.db.nonconformity.findFirst({
    where: { title, supplierId, productId, description, createdAt: { gte: new Date(Date.now() - REPEAT_WINDOW_MS) } },
    select: { code: true },
  });
  if (recent) throw new ValidationError({ title: `Esa no conformidad ya quedó registrada hace un momento (${recent.code}).` });

  const nc = await ctx.db.nonconformity.create({
    data: {
      organizationId: ctx.orgId, code: await nextNcCode(ctx), title, description, supplierId, productId, severity,
      kind, origin, processId, detectedAt, sourceRef: d.sourceRef?.trim().slice(0, 40) || null, correction: d.correction?.trim().slice(0, 4000) || null,
    },
  });
  await addActivity(ctx, NC_SOURCE, nc.id, "Problema reportado");
  await emitEvent(ctx, "NonconformityCreated", "nonconformity", nc.id, { code: nc.code, severity: nc.severity });
  return nc;
}

async function findNc(ctx: ExecContext, id: string) {
  const nc = id ? await ctx.db.nonconformity.findFirst({ where: { id } }) : null;
  if (!nc) throw new ValidationError({ id: "No conformidad no encontrada" });
  return nc;
}

export const ncActions = (ctx: ExecContext, ncId: string) =>
  ctx.db.task.findMany({ where: { sourceType: NC_SOURCE, sourceId: ncId, status: { not: "CANCELED" } }, orderBy: { createdAt: "asc" } });

/** Acción correctiva = tarea con responsable y fecha límite; el responsable recibe el aviso de la tarea. */
export async function addCorrectiveAction(ctx: ExecContext, ncId: string, d: { title: string; assigneeId?: string; dueDate?: string }) {
  const nc = await findNc(ctx, ncId);
  if (nc.status === "closed") throw new ValidationError({ id: "La no conformidad está cerrada: reábrela para agregar acciones" });
  const title = d.title?.trim() ?? "";
  if (!title) throw new ValidationError({ title: "Describe la acción correctiva" });
  if (!d.dueDate) throw new ValidationError({ dueDate: "Elige la fecha límite de la acción" });
  const recent = await ctx.db.task.findFirst({
    where: { sourceType: NC_SOURCE, sourceId: nc.id, title, status: { not: "CANCELED" }, createdAt: { gte: new Date(Date.now() - REPEAT_WINDOW_MS) } },
    select: { id: true },
  });
  if (recent) throw new ValidationError({ title: "Esa acción ya quedó registrada hace un momento" });
  const t = await createTask(ctx, {
    title, assigneeId: d.assigneeId || undefined, dueDate: d.dueDate,
    description: `Para resolver el problema ${nc.code}: ${nc.title}`, sourceType: NC_SOURCE, sourceId: nc.id,
  });
  await addActivity(ctx, NC_SOURCE, nc.id, `Tarea: ${t.title}`);
  return t;
}

/** Marca una acción de esta NC como hecha o pendiente (respeta quién puede gestionar la tarea). */
export async function setActionDone(ctx: OrgContext, ncId: string, taskId: string, done: boolean) {
  const nc = await findNc(ctx, ncId);
  if (nc.status === "closed") throw new ValidationError({ id: "La no conformidad está cerrada" });
  const t = await ctx.db.task.findFirst({ where: { id: taskId, sourceType: NC_SOURCE, sourceId: nc.id }, select: { id: true } });
  if (!t) throw new ValidationError({ id: "Acción no encontrada" });
  await setTaskDone(ctx, t.id, done);
}

/** Cancela una acción de la NC con su motivo (desde Tareas no se puede: ahí se perdería el porqué). */
export async function cancelCorrectiveAction(ctx: ExecContext, ncId: string, taskId: string, reason: string) {
  const nc = await findNc(ctx, ncId);
  if (nc.status === "closed") throw new ValidationError({ id: "La no conformidad está cerrada: reábrela para cambiar sus tareas" });
  const note = reason?.trim() ?? "";
  if (note.length < 5) throw new ValidationError({ reason: "Escribe por qué se cancela la tarea" });
  const t = await ctx.db.task.findFirst({ where: { id: taskId, sourceType: NC_SOURCE, sourceId: nc.id }, select: { id: true, title: true, status: true } });
  if (!t) throw new ValidationError({ id: "Acción no encontrada" });
  const r = await ctx.db.task.updateMany({ where: { id: t.id, status: { not: "CANCELED" } }, data: { status: "CANCELED" } });
  if (!r.count) return false;
  await addActivity(ctx, NC_SOURCE, nc.id, `Tarea cancelada: ${t.title}. Motivo: ${note.slice(0, 1000)}`);
  await audit(ctx, "NonconformityActionCanceled", "task", t.id, { nonconformityId: nc.id, code: nc.code, reason: note.slice(0, 1000) });
  return true;
}

/**
 * Fecha límite comprometida de cada tarea (la original si se movió desde Tareas): el cambio queda en la
 * auditoría «TaskDueDateChanged» con la fecha original. Devuelve «AAAA-MM-DD» por id de tarea.
 */
export async function originalDueDates(db: ExecContext["db"], taskIds: string[]) {
  const out = new Map<string, string>();
  if (!taskIds.length) return out;
  const logs = await db.auditLog.findMany({ where: { action: "TaskDueDateChanged", entityType: "task", entityId: { in: taskIds } }, orderBy: { createdAt: "asc" }, select: { entityId: true, changes: true } });
  for (const l of logs) {
    const o = (l.changes as { original?: string | null }).original;
    if (l.entityId && o && !out.has(l.entityId)) out.set(l.entityId, o);
  }
  return out;
}

/**
 * Tratamiento de la NC (10.2.1): corrección inmediata, análisis de causa (5 porqués y espina de pescado),
 * causa raíz, NC similares y cambios al SGC. Se puede ajustar mientras esté abierta.
 */
export async function saveNcAnalysis(
  ctx: ExecContext, ncId: string,
  d: { correction?: string; whys?: string[]; causes?: Record<string, string>; rootCause?: string; similar?: string; sgcChanges?: string },
) {
  const nc = await findNc(ctx, ncId);
  if (nc.status === "closed") throw new ValidationError({ id: "La no conformidad está cerrada: reábrela para cambiar el análisis" });
  const t = (v: string | undefined, max = 2000) => v?.trim().slice(0, max) || null;
  const whys = (d.whys ?? []).map((w) => w.trim().slice(0, 500)).filter(Boolean).slice(0, 7);
  const causes = Object.fromEntries(NC_CAUSE_CATEGORIES.flatMap((c) => { const v = d.causes?.[c.key]?.trim().slice(0, 1000); return v ? [[c.key, v]] : []; }));
  await ctx.db.nonconformity.update({
    where: { id: nc.id },
    data: { correction: t(d.correction, 4000), analysis: { whys, causes }, rootCause: t(d.rootCause), similar: t(d.similar), sgcChanges: t(d.sgcChanges) },
  });
  if (!nc.rootCause && t(d.rootCause)) await addActivity(ctx, NC_SOURCE, nc.id, `Causa de fondo: ${t(d.rootCause)}`);
}

/** Cierre con verificación de eficacia: causa raíz (si es correctiva), todas las acciones hechas y el resultado de la verificación escrito. */
export async function closeNonconformity(ctx: ExecContext, ncId: string, verification: string) {
  const nc = await findNc(ctx, ncId);
  const note = verification?.trim() ?? "";
  if (note.length < 5) throw new ValidationError({ verification: "Escribe cómo verificaste que las acciones eliminaron el problema" });
  const actions = await ncActions(ctx, nc.id);
  if (actions.length === 0) throw new ValidationError({ verification: "Registra al menos una acción correctiva antes de cerrar" });
  if (actions.some((a) => a.status === "OPEN")) throw new ValidationError({ verification: "Hay acciones correctivas pendientes" });
  if (nc.kind === "CORRECTIVE" && !nc.rootCause) throw new ValidationError({ verification: "Registra la causa raíz en el análisis antes de cerrar (ISO 9001 10.2.1 b)" });
  const r = await ctx.db.nonconformity.updateMany({ where: { id: nc.id, status: "open" }, data: { status: "closed", effectiveness: note.slice(0, 2000), closedAt: new Date() } });
  if (!r.count) return false; // doble clic u otra persona ya la cerró
  // «Cerrada» y «Reabierta» al inicio: el indicador de eficacia (indicators.ts) busca la actividad por ese prefijo
  await addActivity(ctx, NC_SOURCE, nc.id, `Cerrada. Cómo se comprobó que funcionó: ${note.slice(0, 2000)}`);
  await audit(ctx, "NonconformityClosed", NC_SOURCE, nc.id, { code: nc.code });
  return true;
}

export async function reopenNonconformity(ctx: ExecContext, ncId: string, reason: string) {
  const nc = await findNc(ctx, ncId);
  const note = reason?.trim() ?? "";
  if (note.length < 5) throw new ValidationError({ reason: "Escribe por qué se reabre (la acción no fue eficaz, reapareció el problema…)" });
  const r = await ctx.db.nonconformity.updateMany({ where: { id: nc.id, status: "closed" }, data: { status: "open", closedAt: null, effectiveness: null } });
  if (!r.count) return false;
  await addActivity(ctx, NC_SOURCE, nc.id, `Reabierta: ${note.slice(0, 2000)}`);
  await audit(ctx, "NonconformityReopened", NC_SOURCE, nc.id, { code: nc.code });
  return true;
}

/** Indicadores del tablero de Calidad. */
export async function qualityIndicators(ctx: ExecContext) {
  const [ncs, actions] = await Promise.all([
    ctx.db.nonconformity.findMany({ select: { id: true, status: true, severity: true } }),
    ctx.db.task.findMany({ where: { sourceType: NC_SOURCE, status: { not: "CANCELED" } }, select: { sourceId: true, status: true, dueDate: true } }),
  ]);
  const byNc = new Map<string, { status: string; dueDate: Date | null }[]>();
  for (const a of actions) byNc.set(a.sourceId ?? "", [...(byNc.get(a.sourceId ?? "") ?? []), a]);
  const phases = ncs.map((n) => ({ ...n, phase: ncPhase(n.status, byNc.get(n.id) ?? []) }));
  const open = phases.filter((n) => n.status !== "closed");
  const ids = new Set(ncs.map((n) => n.id));
  return {
    total: ncs.length,
    open: open.length,
    closed: ncs.length - open.length,
    noActions: open.filter((n) => n.phase === "no_actions").length,
    toVerify: open.filter((n) => n.phase === "to_verify").length,
    severeOpen: open.filter((n) => n.severity === "HIGH" || n.severity === "CRITICAL").length,
    overdueActions: actions.filter((a) => ids.has(a.sourceId ?? "") && isOverdue(a)).length,
    phases: new Map(phases.map((p) => [p.id, p.phase])),
    overdueByNc: new Map([...byNc].map(([k, v]) => [k, v.filter(isOverdue).length])),
  };
}
