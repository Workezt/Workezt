import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hasPermission, isRestricted } from "@/lib/core/permissions";
import { purgeNewOrganization } from "@/lib/core/purge-org";
import { ensureBaseRoles } from "@/lib/templates/apply";
import { coDay, coYear } from "@/lib/apps/sst/dates";
import {
  addAuditItem, addFinding, addFindingTask, addPlannedAudit, assertAuditAccess, auditAccess, auditResultsForPeriod, cancelAudit, closeAudit, closeBlockers,
  defaultClauses, evaluateAuditor, overdueAudits, programCompletion, raiseFindingNc, recordItemResult, removeAuditItem, saveAuditor, saveAuditPlan,
  saveAuditProgram, saveAuditReport, signAudit,
} from "@/lib/apps/quality/audits";
import { AUDIT_CLAUSES, CLAUSE_BY_KEY } from "@/lib/apps/quality/audit-clauses";
import { computeIndicators } from "@/lib/apps/quality/indicators";
import { managementReviewDraft } from "@/lib/apps/quality/review";
import { DEFAULT_RADAR_SETTINGS, DETECTORS } from "@/lib/radar/engine";

/**
 * Auditorías internas: programa → plan (independencia y competencia) → ejecución con evidencia y adjuntos →
 * hallazgos → problemas creados una sola vez (reintentos y doble clic) → informe firmado y cerrado →
 * evaluación del auditor → revisión por la dirección e indicador → atrasos (Radar) → acceso de auditores → aislamiento.
 */
const SLUG = `test-qaud-${Date.now().toString(36)}`;
const SLUG2 = `${SLUG}-b`;
const MODULES = ["quality", "radar", "tasks"];
const PNG = `data:image/png;base64,${"iVBORw0KGgo".repeat(4)}=`;

let passed = 0;
const ok = (m: string) => { passed++; console.log(`✔ ${m}`); };
const rejects = async (p: Promise<unknown>, re: RegExp, msg: string) => {
  await assert.rejects(p, (e: Error) => { assert.match(e.message, re, `${msg}: «${e.message}»`); return true; });
};
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
type U = { id: string; name: string; email: string };
function orgCtx(orgId: string, user: U, permissions: string[]): OrgContext {
  const mods = new Set(MODULES);
  return {
    orgId, db: tenantDb(orgId), actorId: user.id, user: { ...user, isPlatformAdmin: false },
    org: { id: orgId, slug: SLUG, name: "Prueba auditorías", status: "ACTIVE", currency: "COP", industry: null, branding: {}, settings: {}, onboardingStep: 0, templateKey: null },
    role: { id: "r", key: "OWNER", name: "X" }, permissions, modules: mods, flags: new Set(), memberships: [],
    can: (p: string) => hasPermission(permissions, p), hasModule: (k: string) => k === "core" || mods.has(k), restricted: (k: Parameters<typeof isRestricted>[1]) => isRestricted(permissions, k),
  } as unknown as OrgContext;
}

async function main() {
  const emails = ["admin", "aud", "otro", "b"].map((u) => `${u}@${SLUG}.local`);
  const orgIds: string[] = [];
  try {
    const o = await prisma.organization.create({ data: { slug: SLUG, name: SLUG, status: "ACTIVE" } });
    const o2 = await prisma.organization.create({ data: { slug: SLUG2, name: SLUG2, status: "ACTIVE" } });
    orgIds.push(o.id, o2.id);
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
    const base2: ExecContext = { orgId: o2.id, db: tenantDb(o2.id), actorId: null };
    await ensureBaseRoles(base); await ensureBaseRoles(base2);
    for (const id of orgIds) for (const m of MODULES) await prisma.organizationModule.create({ data: { organizationId: id, moduleKey: m, enabled: true } });
    const role = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const role2 = await base2.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const users: U[] = [];
    for (const [i, email] of emails.entries()) {
      const u = await prisma.user.create({ data: { email, name: ["Admin Calidad", "Laura Auditora", "Pedro Operario", "Usuario B"][i], passwordHash: "x" } });
      if (i < 3) await base.db.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
      else await base2.db.membership.create({ data: { organizationId: o2.id, userId: u.id, roleId: role2.id } });
      users.push({ id: u.id, name: u.name, email: u.email });
    }
    const [admin, audUser, other, userB] = users;
    const A = orgCtx(o.id, admin, ["*"]);
    const AUD = orgCtx(o.id, audUser, ["tasks.read"]); // sin permisos de Calidad
    const OTHER = orgCtx(o.id, other, ["tasks.read"]);
    const B = orgCtx(o2.id, userB, ["*"]);
    const db = A.db;
    const year = coYear();

    // ───────── 0. Numerales: estructura común y propios, sin repetidos ─────────
    assert.equal(new Set(AUDIT_CLAUSES.map((c) => c.key)).size, AUDIT_CLAUSES.length, "claves únicas");
    for (const n of ["4.1", "5.2", "6.1", "7.5", "8.5", "8.7", "9.2", "10.2"]) assert.ok(CLAUSE_BY_KEY.has(`iso9001:${n}`), `ISO 9001 ${n}`);
    for (const s of ["iso14001", "iso45001", "iso27001", "antisoborno"]) for (const n of ["4.1", "6.1", "9.2", "10.2"]) assert.ok(CLAUSE_BY_KEY.has(`${s}:${n}`), `${s} ${n}`);
    assert.ok(CLAUSE_BY_KEY.has("iso14001:6.1.2") && CLAUSE_BY_KEY.has("iso45001:5.4") && CLAUSE_BY_KEY.has("iso27001:A.8") && CLAUSE_BY_KEY.has("antisoborno:8.2"));
    assert.ok(AUDIT_CLAUSES.every((c) => c.questions.length > 0 && !c.questions.some((q) => q.includes("{s}"))));
    ok(`Numerales auditables: ${AUDIT_CLAUSES.length} (ISO 9001 4 a 10 y estructura común de 14001/45001/27001/37001), con preguntas guía`);

    // ───────── 1. Programa y auditores ─────────
    const [gc, pr] = await Promise.all([
      db.qualityProcess.create({ data: { organizationId: o.id, code: "GC", name: "Gestión de calidad", kind: "STRATEGIC", owner: "Laura Auditora" } }),
      db.qualityProcess.create({ data: { organizationId: o.id, code: "PR", name: "Producción", kind: "MISSIONAL", owner: "Jefe de planta" } }),
    ]);
    const program = await saveAuditProgram(A, year, { objectives: "Verificar el SGC", standards: [] });
    assert.deepEqual(program.standards, ["iso9001"], "la ISO 9001 siempre va");
    const again = await saveAuditProgram(A, year, { objectives: "Verificar el SGC y el ambiental", standards: ["iso14001"] });
    assert.equal(again.id, program.id, "un programa por año");
    const laura = await saveAuditor(A, null, { name: "Laura Auditora", userId: audUser.id, standards: ["iso9001"], competence: "Curso de auditor interno ISO 9001 (40 h)" });
    const pedro = await saveAuditor(A, null, { name: "Pedro Operario", standards: ["iso9001"], ownProcessIds: [pr.id] });
    const ext = await saveAuditor(A, null, { name: "Consultora Verde", kind: "external", company: "Verde SAS", standards: ["iso14001"] });
    await rejects(saveAuditor(A, null, { name: "Sin normas", standards: [] }), /al menos una norma/, "competencia obligatoria");
    await rejects(saveAuditor(A, null, { name: "Duplicado", userId: audUser.id, standards: ["iso9001"] }), /ya está registrado/, "un auditor por usuario");
    ok("Programa anual único por año (ISO 9001 siempre) y auditores con competencia; un auditor por usuario");

    // ───────── 2. Auditorías del programa ─────────
    const prAudit = await addPlannedAudit(A, program.id, { processId: pr.id, standards: ["iso9001"], plannedMonth: 12 });
    assert.match(prAudit.code, new RegExp(`^AUD-${year}-01$`));
    assert.equal(prAudit.title, "PR · Producción");
    assert.deepEqual(prAudit.clauses, defaultClauses(["iso9001"]));
    const gcAudit = await addPlannedAudit(A, program.id, { processId: gc.id, standards: ["iso9001"], plannedMonth: 12 });
    const envAudit = await addPlannedAudit(A, program.id, { area: "Planta principal", standards: ["iso9001", "iso14001"], plannedMonth: 12 });
    assert.equal(envAudit.code, `AUD-${year}-03`);
    await rejects(addPlannedAudit(A, program.id, { processId: pr.id, standards: ["iso27001"], plannedMonth: 5 }), /no cubre/, "norma fuera del programa");
    await rejects(addPlannedAudit(A, program.id, { standards: ["iso9001"], plannedMonth: 5 }), /proceso o escribe el área/, "proceso o área");
    ok("Auditorías del programa por proceso o área, con consecutivo AUD-AAAA-NN y numerales sugeridos; normas del programa");

    // ───────── 3. Independencia y competencia ─────────
    const today = coDay();
    await rejects(saveAuditPlan(A, prAudit.id, { leadAuditorId: pedro.id, startDate: today }), /trabaja en el proceso PR · Producción: no puede auditarlo/, "auditor del propio proceso");
    await rejects(saveAuditPlan(A, gcAudit.id, { leadAuditorId: laura.id, startDate: today }), /es responsable del proceso GC/, "responsable escrito en el proceso");
    await rejects(saveAuditPlan(A, envAudit.id, { leadAuditorId: laura.id, startDate: today }), /Nadie en el equipo es competente en ISO 14001/, "competencia del equipo");
    await saveAuditPlan(A, envAudit.id, { leadAuditorId: laura.id, teamIds: [ext.id], startDate: today });
    await rejects(saveAuditPlan(A, prAudit.id, { leadAuditorId: laura.id, startDate: `${year - 1}-06-01` }), /programa/, "fecha fuera del año");
    ok("Independencia (procesos declarados y responsable del proceso) y competencia del equipo por norma");

    // ───────── 4. Plan y lista de verificación ─────────
    const clauses = ["iso9001:7.2", "iso9001:8.5", "iso9001:10.2"];
    await saveAuditPlan(A, prAudit.id, { leadAuditorId: laura.id, startDate: today, endDate: today, auditees: "Jefe de planta", objective: "Verificar producción", clauses });
    let items = await db.qualityAuditItem.findMany({ where: { auditId: prAudit.id }, orderBy: { position: "asc" } });
    const expected = clauses.reduce((n, k) => n + CLAUSE_BY_KEY.get(k)!.questions.length, 0);
    assert.equal(items.length, expected, "preguntas guía de los numerales");
    assert.equal((await db.qualityAudit.findUniqueOrThrow({ where: { id: prAudit.id } })).status, "scheduled");
    await saveAuditPlan(A, prAudit.id, { leadAuditorId: laura.id, startDate: today, endDate: today, clauses });
    assert.equal(await db.qualityAuditItem.count({ where: { auditId: prAudit.id } }), expected, "guardar de nuevo no repite preguntas");
    await addAuditItem(A, prAudit.id, { question: "¿Las órdenes de producción tienen lote?", clauseKey: "iso9001:8.5" });
    const extra2 = await addAuditItem(A, prAudit.id, { question: "Pregunta de más" });
    await removeAuditItem(A, extra2.id);
    items = await db.qualityAuditItem.findMany({ where: { auditId: prAudit.id }, orderBy: { position: "asc" } });
    assert.equal(items.length, expected + 1);
    assert.equal(await db.notification.count({ where: { userId: audUser.id, link: `/quality/auditorias/${prAudit.id}` } }), 1, "aviso al auditor asignado");
    ok(`Plan: fechas, líder, auditados y numerales; lista de verificación con ${expected} preguntas guía (sin repetir) y preguntas propias; aviso al auditor`);

    // ───────── 5. Acceso: auditor asignado sin permisos de Calidad ─────────
    const fresh = await db.qualityAudit.findUniqueOrThrow({ where: { id: prAudit.id } });
    const acc2 = await auditAccess(AUD, fresh);
    assert.deepEqual([acc2.read, acc2.execute, acc2.plan, acc2.close, acc2.evaluate], [true, true, false, true, false], "líder: ejecuta y cierra, no planea");
    const accOther = await auditAccess(OTHER, fresh);
    assert.equal(accOther.read, false);
    await rejects(assertAuditAccess(OTHER, prAudit.id, "execute"), /auditores asignados/, "otro usuario no ejecuta");
    await rejects(assertAuditAccess(AUD, prAudit.id, "plan"), /quality\.write/, "el auditor no cambia el plan");
    await assertAuditAccess(AUD, prAudit.id, "execute");
    ok("Acceso: el auditor asignado (sin permisos de Calidad) ejecuta y cierra; otros usuarios no; el plan es de Calidad");

    // ───────── 6. Ejecución ─────────
    const [i1, i2, i3, i4, ...rest] = items;
    await rejects(recordItemResult(AUD, i1.id, { result: "NC", severity: "major" }), /evidencia/, "evidencia obligatoria");
    await rejects(recordItemResult(AUD, i1.id, { result: "NC", evidence: "Sin registros de formación" }), /mayor o menor/, "severidad obligatoria");
    const file = new File([Buffer.from("89504e47", "hex")], "evidencia.png", { type: "image/png" });
    await recordItemResult(AUD, i1.id, { result: "NC", severity: "major", evidence: "Dos operarios sin inducción registrada", files: [file] });
    await recordItemResult(AUD, i2.id, { result: "NC", severity: "minor", evidence: "Una orden sin firma de liberación" });
    await recordItemResult(AUD, i3.id, { result: "OBS", evidence: "Instructivo con versión vieja en la pared" });
    await recordItemResult(AUD, i4.id, { result: "OM", evidence: "Se podría usar el tablero para el seguimiento" });
    await recordItemResult(AUD, i3.id, { result: "C", evidence: "" });
    assert.equal(await db.qualityAuditFinding.count({ where: { itemId: i3.id } }), 0, "deja de ser hallazgo");
    await recordItemResult(AUD, i3.id, { result: "OBS", evidence: "Instructivo con versión vieja en la pared" });
    for (const [k, it] of rest.entries()) await recordItemResult(AUD, it.id, { result: k === 0 ? "NA" : "C", evidence: "" });
    const it1 = await db.qualityAuditItem.findUniqueOrThrow({ where: { id: i1.id } });
    const fileIds = it1.fileIds as string[];
    assert.equal(fileIds.length, 1);
    assert.equal((await db.fileObject.findUniqueOrThrow({ where: { id: fileIds[0] } })).entityType, "att:quality_audit");
    assert.equal((await db.qualityAudit.findUniqueOrThrow({ where: { id: prAudit.id } })).status, "in_progress");
    const manual = await addFinding(AUD, prAudit.id, { kind: "OM", description: "Digitalizar las listas de chequeo", evidence: "Se llenan a mano" });
    const findings = await db.qualityAuditFinding.findMany({ where: { auditId: prAudit.id } });
    assert.deepEqual(["NC", "OBS", "OM"].map((k) => findings.filter((f) => f.kind === k).length), [2, 1, 2]);
    ok("Ejecución: resultado y evidencia por pregunta (obligatoria en hallazgos), adjuntos, NC mayor/menor; los hallazgos se sincronizan");

    // ───────── 7. Problemas: una sola vez ─────────
    const ncF = findings.filter((f) => f.kind === "NC").sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const settled = await Promise.allSettled([raiseFindingNc(A, ncF[0].id), raiseFindingNc(A, ncF[0].id), raiseFindingNc(AUD, ncF[0].id)]);
    const got = settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    for (const r of settled) if (r.status === "rejected") assert.match((r.reason as Error).message, /se está creando/);
    assert.ok(got.length >= 1 && new Set(got).size === 1, "mismo problema");
    assert.equal(await db.nonconformity.count({ where: { sourceRef: prAudit.code } }), 1, "doble clic: un solo problema");
    assert.equal(await raiseFindingNc(A, ncF[0].id), got[0], "reintento devuelve el mismo");
    const nc1 = await db.nonconformity.findUniqueOrThrow({ where: { id: got[0] } });
    assert.equal(nc1.origin, "Auditoría interna");
    assert.equal(nc1.severity, "HIGH", "mayor → alta");
    assert.equal(nc1.processId, pr.id);
    assert.match(nc1.title, new RegExp(`^${prAudit.code}-H1`));
    await rejects(recordItemResult(AUD, i1.id, { result: "C", evidence: "" }), /ya abrió un problema/, "no se cambia una NC con problema");
    await rejects(raiseFindingNc(A, manual.id), /Solo las no conformidades/, "observación no abre problema");
    const task = await addFindingTask(A, manual.id, { title: "Digitalizar listas", dueDate: today });
    await rejects(addFindingTask(A, manual.id, { title: "Otra" }), /ya tiene su tarea/, "una tarea por hallazgo");
    assert.equal(task.sourceType, "quality_audit");
    ok("Problemas: el hallazgo NC abre un problema una sola vez (concurrente y reintento), origen «Auditoría interna», severidad y proceso; tareas opcionales para mejoras");

    // ───────── 8. Informe, firmas y cierre ─────────
    let a = await db.qualityAudit.findUniqueOrThrow({ where: { id: prAudit.id } });
    const blockers = await closeBlockers(db, a);
    assert.ok(blockers.some((b) => /resumen/.test(b)) && blockers.some((b) => /conclusiones/.test(b)) && blockers.some((b) => /Firma del auditor líder/.test(b)));
    await rejects(closeAudit(AUD, prAudit.id), /Falta para cerrar/, "no cierra incompleta");
    await saveAuditReport(AUD, prAudit.id, { summary: "Se auditó la producción del mes", conclusions: "El proceso cumple con dos no conformidades", strengths: "Buen orden" });
    await signAudit(AUD, prAudit.id, fd({ "sig.lider": PNG, "sig.lider.name": "Laura Auditora" }));
    await rejects(signAudit(AUD, prAudit.id, fd({ "sig.lider": PNG, "sig.lider.name": "Otra" })), /ya firmó/, "firma no se reemplaza");
    const closed = await closeAudit(AUD, prAudit.id);
    assert.equal(closed.length, 2);
    assert.equal(closed[0], got[0], "reusa el problema abierto antes");
    const retry = await closeAudit(AUD, prAudit.id);
    assert.deepEqual(retry, closed, "reintento del cierre: mismos problemas");
    assert.equal(await db.nonconformity.count({ where: { sourceRef: prAudit.code } }), 2, "sin duplicados");
    a = await db.qualityAudit.findUniqueOrThrow({ where: { id: prAudit.id } });
    assert.equal(a.status, "closed");
    assert.ok(a.closedAt);
    await rejects(saveAuditReport(AUD, prAudit.id, { summary: "x" }), /cerrada/, "informe cerrado");
    await rejects(recordItemResult(AUD, i2.id, { result: "C", evidence: "" }), /cerrada/, "lista cerrada");
    ok("Informe: resumen, conclusiones y firma del líder para cerrar; al cerrar se abren los problemas que faltan; reintento sin duplicados");

    // ───────── 9. Evaluación del auditor ─────────
    await evaluateAuditor(A, prAudit.id, { auditorId: laura.id, rating: 5, comments: "Clara y puntual" });
    await evaluateAuditor(A, prAudit.id, { auditorId: laura.id, rating: 4 });
    assert.equal(await db.qualityAuditEvaluation.count({ where: { auditId: prAudit.id } }), 1);
    await rejects(evaluateAuditor(A, prAudit.id, { auditorId: pedro.id, rating: 3 }), /no participó/, "solo el equipo");
    await rejects(evaluateAuditor(A, prAudit.id, { auditorId: laura.id, rating: 7 }), /1 a 5/, "escala");
    ok("Evaluación del auditor de 1 a 5 (una por auditor y auditoría)");

    // ───────── 10. Programa, indicador, revisión y atrasos ─────────
    await cancelAudit(A, gcAudit.id, "Se fusiona con la auditoría de dirección");
    const comp = await programCompletion(db, year);
    assert.deepEqual(comp, { planned: 2, done: 1, pct: 50 }, "canceladas no cuentan");
    const ind = (await computeIndicators(A)).find((i) => i.key === "audit_program")!;
    assert.equal(ind.value, 50, "indicador con el programa estructurado");
    const res = await auditResultsForPeriod(db, new Date(Date.now() - 86_400_000), new Date(Date.now() + 60_000));
    assert.deepEqual(res?.counts, { audits: 1, nc: 2, major: 1, minor: 1, obs: 1, om: 2 });
    const draft = await managementReviewDraft(A);
    assert.match(draft.in_c6, /Auditorías internas cerradas: 1\. Hallazgos: 2 no conformidades \(1 mayores, 1 menores\), 1 observaciones y 2 oportunidades de mejora/);
    assert.match(draft.in_c6, /No conformidades por proceso: PR: 2/);
    assert.match(draft.in_c6, /Auditorías hechas según lo planeado: 50 %/);
    // Atrasos: una auditoría del programa del año pasado que nunca se planeó
    const lastYear = await saveAuditProgram(A, year - 1, { standards: [] });
    const late = await addPlannedAudit(A, lastYear.id, { processId: pr.id, standards: ["iso9001"], plannedMonth: 6 });
    const over = await overdueAudits(db);
    assert.ok(over.some((x) => x.id === late.id && x.reason === "sin plan"), "la del año pasado está atrasada");
    assert.ok(!over.some((x) => x.id === prAudit.id || x.id === gcAudit.id || x.id === envAudit.id), "cerradas, canceladas y las de hoy no");
    const det = DETECTORS.find((d) => d.key === "quality.audit_overdue")!;
    const found = await det.detect(base, DEFAULT_RADAR_SETTINGS);
    assert.ok(found.some((f) => f.fingerprint === `audit-overdue:${late.id}` && f.entityType === "quality_audit"));
    await rejects(cancelAudit(A, prAudit.id, "Ya no aplica"), /cerrada/, "no se cancela cerrada");
    ok("Indicador «Auditorías hechas según lo planeado» y revisión por la dirección con resultados estructurados; Radar quality.audit_overdue");

    // ───────── 11. Aislamiento entre empresas ─────────
    assert.equal(await B.db.qualityAudit.count(), 0);
    assert.equal(await B.db.qualityAuditFinding.count(), 0);
    await rejects(saveAuditPlan(B, envAudit.id, { leadAuditorId: laura.id }), /no encontrada/, "plan de otra empresa");
    await rejects(raiseFindingNc(B, ncF[1].id), /no encontrado/, "hallazgo de otra empresa");
    await rejects(addPlannedAudit(B, program.id, { processId: pr.id, standards: ["iso9001"], plannedMonth: 3 }), /no encontrado/, "programa de otra empresa");
    await rejects(saveAuditor(B, null, { name: "X", userId: audUser.id, standards: ["iso9001"] }), /usuario activo/, "usuario de otra empresa");
    const progB = await saveAuditProgram(B, year, { standards: [] });
    await rejects(addPlannedAudit(B, progB.id, { processId: pr.id, standards: ["iso9001"], plannedMonth: 3 }), /proceso de tu empresa/, "proceso de otra empresa");
    await rejects(assertAuditAccess(B, prAudit.id, "read"), /no encontrada/, "acceso de otra empresa");
    assert.equal(await programCompletion(B.db, year).then((p) => p?.planned), 0);
    ok("Aislamiento: otra empresa no ve ni toca programas, auditorías, hallazgos, auditores ni procesos ajenos");

    console.log(`\n${passed} comprobaciones de auditorías internas OK`);
  } finally {
    for (const id of orgIds) if (!(await purgeNewOrganization(id))) console.error(`No se pudo borrar la empresa ${id}`);
    const us = await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
    for (const m of ["notification", "userSession", "membership"]) {
      await (prisma as unknown as Record<string, { deleteMany: (a: unknown) => Promise<unknown> }>)[m]?.deleteMany({ where: { userId: { in: us.map((u) => u.id) } } }).catch(() => {});
    }
    await prisma.auditLog.deleteMany({ where: { organizationId: { in: orgIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: us.map((u) => u.id) } } }).catch(() => {});
  }
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
