import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hasPermission, isRestricted } from "@/lib/core/permissions";
import { purgeNewOrganization } from "@/lib/core/purge-org";
import { ensureBaseRoles } from "@/lib/templates/apply";
import { createWarehouse } from "@/lib/apps/stock";
import { addDays } from "@/lib/apps/commercial-calendar";
import { coDay, coDate } from "@/lib/apps/sst/dates";
import { removeTask, setTaskDone, updateTask } from "@/lib/apps/tasks";
import { addCorrectiveAction, cancelCorrectiveAction, closeNonconformity, createNonconformity, saveNcAnalysis, setActionDone } from "@/lib/apps/quality/nc";
import { actionOnTime, computeIndicators, count, lastMonths, monthsSince } from "@/lib/apps/quality/indicators";
import { managementReviewDraft, reviewPeriod } from "@/lib/apps/quality/review";
import {
  createQualityRecord, recordHistory, reevaluateQualityRecord, setQualityRecordStatus, signQualityRecord, updateQualityRecord,
} from "@/lib/apps/quality/records";
import { formOf, formVersion, FORMS } from "@/lib/apps/quality/catalog";
import { FORMS as SST_FORMS } from "@/lib/apps/sst/catalog";
import { readFields } from "@/lib/forms/read";
import type { FormDef } from "@/lib/forms/types";
import { buildTrace, findDocument, lotRecall, recallCsv } from "@/lib/apps/traceability";
import { DEFAULT_RADAR_SETTINGS, DETECTORS } from "@/lib/radar/engine";

/**
 * Revisión del SGC: tareas de NC protegidas desde Tareas, indicadores por día de Colombia y por meses de uso,
 * revisión por la dirección desde la anterior, reevaluación de riesgos, cierre con firmas / reapertura con motivo /
 * firmas simultáneas / historial, obligatorios de listas, trazabilidad con alcance y notas crédito, y retiro de lotes.
 */
const SLUG = `test-qsgc-${Date.now().toString(36)}`;
const SLUG2 = `${SLUG}-b`;
const MODULES = ["quality", "sales", "crm", "products", "inventory", "invoicing", "radar", "tasks", "sst"];
const SELLER = ["sales.*", "crm.*", "invoicing.read", "inventory.read", "scope:own:sales"];
const PNG = "data:image/png;base64,iVBORw0KGgo=";
const DAY = 86_400_000;

let passed = 0;
const ok = (m: string) => { passed++; console.log(`✔ ${m}`); };
const fd = (o: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) for (const x of [v].flat()) f.append(k, x);
  return f;
};
type U = { id: string; name: string; email: string };
function orgCtx(orgId: string, user: U, permissions: string[]): OrgContext {
  const mods = new Set(MODULES);
  return {
    orgId, db: tenantDb(orgId), actorId: user.id, user: { ...user, isPlatformAdmin: false },
    org: { id: orgId, slug: SLUG, name: "Prueba SGC", status: "ACTIVE", currency: "COP", industry: null, branding: {}, settings: {}, onboardingStep: 0, templateKey: null },
    role: { id: "r", key: "OWNER", name: "X" }, permissions, modules: mods, flags: new Set(), memberships: [],
    can: (p: string) => hasPermission(permissions, p), hasModule: (k: string) => k === "core" || mods.has(k), restricted: (k: Parameters<typeof isRestricted>[1]) => isRestricted(permissions, k),
  } as unknown as OrgContext;
}

async function main() {
  const emails = ["admin", "v1", "v2"].map((u) => `${u}@${SLUG}.local`);
  const orgIds: string[] = [];
  try {
    const o = await prisma.organization.create({ data: { slug: SLUG, name: SLUG, status: "ACTIVE" } });
    const o2 = await prisma.organization.create({ data: { slug: SLUG2, name: SLUG2, status: "ACTIVE" } });
    orgIds.push(o.id, o2.id);
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
    await ensureBaseRoles(base);
    for (const m of MODULES) await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: m, enabled: true } });
    const role = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const users: U[] = [];
    for (const email of emails) {
      const u = await prisma.user.create({ data: { email, name: email.split("@")[0], passwordHash: "x" } });
      await base.db.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
      users.push({ id: u.id, name: u.name, email: u.email });
    }
    const [admin, v1, v2] = users;
    const A = orgCtx(o.id, admin, ["*"]), V2 = orgCtx(o.id, v2, SELLER);
    const db = base.db;
    const today = coDay();
    const yesterday = addDays(today, -1), tomorrow = addDays(today, 1);

    // ───────── 1. Tareas de una NC: reglas de la página del problema también desde Tareas ─────────
    const nc = await createNonconformity(A, { title: "Entrega tardía", kind: "CORRECTIVE" });
    const t1 = await addCorrectiveAction(A, nc.id, { title: "Ajustar el cronograma", dueDate: tomorrow, assigneeId: admin.id });
    const t2 = await addCorrectiveAction(A, nc.id, { title: "Tarea que sobra", dueDate: tomorrow, assigneeId: admin.id });
    await assert.rejects(() => removeTask(A, t2.id), /se cancela desde Calidad/);
    ok("Una tarea de NC no se elimina desde Tareas");
    await assert.rejects(() => updateTask(A, t1.id, { title: t1.title, assigneeId: admin.id }), /llevan fecha límite/);
    await updateTask(A, t1.id, { title: t1.title, assigneeId: admin.id, dueDate: addDays(today, 5) });
    await updateTask(A, t1.id, { title: t1.title, assigneeId: admin.id, dueDate: addDays(today, 9) });
    const moves = await db.auditLog.findMany({ where: { action: "TaskDueDateChanged", entityId: t1.id }, orderBy: { createdAt: "asc" } });
    assert.equal(moves.length, 2);
    assert.deepEqual(moves.map((m) => (m.changes as { original: string }).original), [tomorrow, tomorrow], "la fecha comprometida se conserva en cada cambio");
    assert.ok(await db.activity.findFirst({ where: { entityType: "nonconformity", entityId: nc.id, content: { startsWith: "Cambió la fecha" } } }), "queda en la historia del problema");
    ok("Mover la fecha límite registra la fecha original (auditoría + historia de la NC); no se puede quitar la fecha");
    await assert.rejects(() => cancelCorrectiveAction(A, nc.id, t2.id, "no"), /por qué se cancela/);
    assert.equal(await cancelCorrectiveAction(A, nc.id, t2.id, "Quedó incluida en la otra tarea"), true);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: t2.id } })).status, "CANCELED");
    assert.ok(await db.activity.findFirst({ where: { entityId: nc.id, content: { contains: "Motivo: Quedó incluida" } } }));
    ok("Cancelar una tarea se hace desde la NC con motivo");
    await setActionDone(A, nc.id, t1.id, true);
    await saveNcAnalysis(A, nc.id, { rootCause: "No se planeó la carga" });
    assert.equal(await closeNonconformity(A, nc.id, "Se revisó el siguiente mes y no se repitió"), true);
    await assert.rejects(() => setTaskDone(A, t1.id, false), /está cerrado/);
    await assert.rejects(() => updateTask(A, t1.id, { title: "Otro", assigneeId: admin.id, dueDate: tomorrow }), /está cerrado/);
    ok("Con la NC cerrada su tarea no se reabre ni se edita desde Tareas");

    // ───────── 2. Indicadores ─────────
    const m12 = lastMonths();
    assert.equal(count([{ month: m12[11] }, { month: m12[11] }, { month: m12[10] }], m12, m12[9]).value, 1, "3 en 3 meses de uso = 1/mes");
    assert.equal(count([{ month: m12[11] }], m12, null).value, 0.1, "sin inicio: 12 meses");
    assert.equal(count([{ month: m12[11] }], m12, "1999-01").value, 0.1, "uso anterior a la ventana: 12 meses");
    assert.deepEqual(monthsSince(new Date(Date.now() - 70 * DAY)).length >= 3, true);
    assert.equal(actionOnTime({ status: "OPEN", completedAt: null }, tomorrow, today), null, "vence mañana: no está atrasada");
    assert.equal(actionOnTime({ status: "OPEN", completedAt: null }, today, today), null, "vence hoy: todavía no está atrasada");
    assert.equal(actionOnTime({ status: "OPEN", completedAt: null }, yesterday, today), false);
    assert.equal(actionOnTime({ status: "DONE", completedAt: new Date() }, today, today), true);
    assert.equal(actionOnTime({ status: "DONE", completedAt: new Date() }, yesterday, today), false, "hecha después del día");
    // Hecha a las 11 p. m. de Colombia del día límite (04:00 UTC del día siguiente): a tiempo
    const lateNight = new Date(`${addDays(today, 1)}T04:00:00Z`);
    assert.equal(actionOnTime({ status: "DONE", completedAt: lateNight }, today, addDays(today, 3)), true, "por día de Colombia, no UTC");
    ok("Conteo mensual dividido por meses de uso y tareas a tiempo por día de Colombia");

    const nc2 = await createNonconformity(A, { title: "Fallas de audio", kind: "IMPROVEMENT" });
    const late = await addCorrectiveAction(A, nc2.id, { title: "a: vencida ayer, hecha hoy", dueDate: yesterday, assigneeId: admin.id });
    await addCorrectiveAction(A, nc2.id, { title: "b: vence mañana", dueDate: tomorrow, assigneeId: admin.id });
    await addCorrectiveAction(A, nc2.id, { title: "c: vence hoy", dueDate: today, assigneeId: admin.id });
    const moved = await addCorrectiveAction(A, nc2.id, { title: "d: vencía ayer y la corrieron", dueDate: yesterday, assigneeId: admin.id });
    const good = await addCorrectiveAction(A, nc2.id, { title: "e: vence hoy, hecha", dueDate: today, assigneeId: admin.id });
    await setTaskDone(A, late.id, true);
    await setTaskDone(A, good.id, true);
    await updateTask(A, moved.id, { title: moved.title, assigneeId: admin.id, dueDate: addDays(today, 5) });
    // Uso del SGC desde este mes: 2 salidas no conformes este mes = 2 por mes (no 2/12)
    await createQualityRecord(A, "liberacion", { data: { date: today, result: "Aprobado para entrega" } });
    for (const d of ["Ruido", "Corte"]) await createQualityRecord(A, "salida-nc", { data: { date: today, description: d, kind: "Producto: audio" } });
    const ind = new Map((await computeIndicators(A)).map((i) => [i.key, i]));
    assert.equal(ind.get("outputs_nc")!.value, 2, "promedio sobre los meses de uso");
    assert.equal(ind.get("actions_on_time")!.n, 3, "cuentan a, d (por su fecha original) y e; no b ni c");
    assert.equal(ind.get("actions_on_time")!.value, 33.3);
    ok("Indicadores: salidas no conformes por mes de uso; tareas a tiempo contra la fecha comprometida");

    // Radar: tareas vencidas de NC (la que vence hoy no avisa; una vencida ayer y abierta sí)
    const det = DETECTORS.find((d) => d.key === "quality.nc_overdue")!;
    assert.ok(!(await det.detect(A, DEFAULT_RADAR_SETTINGS)).some((f) => f.entityId === nc2.id), "lo que vence hoy no está atrasado");
    await addCorrectiveAction(A, nc2.id, { title: "f: vencida ayer, abierta", dueDate: yesterday, assigneeId: admin.id });
    const found = await det.detect(A, DEFAULT_RADAR_SETTINGS);
    assert.ok(found.some((f) => f.fingerprint === `nc-overdue:${nc2.id}`), "NC con tarea vencida");
    assert.ok(!found.some((f) => f.entityId === nc.id), "la cerrada no avisa");
    assert.ok(Array.isArray(await DETECTORS.find((d) => d.key === "sst.legal_deadline" && d.module === "sst")!.detect(A, DEFAULT_RADAR_SETTINGS)), "el detector del SG-SST corre");
    ok("Radar: quality.nc_overdue detecta la tarea vencida (por día de Colombia) y existe sst.legal_deadline");

    // ───────── 3. Revisión por la dirección: desde la revisión anterior ─────────
    const daysAgo = (n: number) => coDay(new Date(Date.now() - n * DAY));
    await createQualityRecord(A, "queja", { data: { date: daysAgo(60), kind: "Queja", description: "Antes de la revisión" } });
    const rvd = await createQualityRecord(A, "revision-direccion", { data: { date: daysAgo(40), period: "Primer semestre" } });
    await createQualityRecord(A, "queja", { data: { date: daysAgo(10), kind: "Queja", description: "Después de la revisión" } });
    const per = await reviewPeriod(A);
    assert.equal(per.lastRvd?.id, rvd.id);
    assert.ok(Math.abs(per.from.getTime() - rvd.date.getTime()) < 1000);
    const draft = await managementReviewDraft(A);
    assert.equal(draft.period, `${coDate(rvd.date)} a ${coDate(new Date())}`);
    assert.match(draft.in_c1, /Queja: 1\b/, "solo la queja posterior a la revisión anterior");
    assert.match(draft.in_a, new RegExp(rvd.code));
    const ctx2: ExecContext = { orgId: o2.id, db: tenantDb(o2.id), actorId: null };
    const per2 = await reviewPeriod(ctx2);
    assert.equal(per2.lastRvd, null);
    assert.ok(Date.now() - per2.from.getTime() > 330 * DAY, "sin revisión anterior: 12 meses");
    ok("Revisión por la dirección: periodo desde la revisión anterior (o 12 meses) y entradas de ese periodo");

    // ───────── 4. Riesgos: solo cuenta la última valoración ─────────
    const rie = { date: today, risk: "Daño del equipo de grabación", probability: "5", impact: "5", probability2: "4", impact2: "4" };
    const r1 = await createQualityRecord(A, "riesgo", { data: rie });
    assert.equal((await computeIndicators(A)).find((i) => i.key === "risks_high")!.value, 1);
    const r2 = await reevaluateQualityRecord(A, r1.id, { data: { ...rie, probability2: "1", impact2: "2" } });
    const old = await db.qualityRecord.findUniqueOrThrow({ where: { id: r1.id } });
    assert.equal(old.status, "superseded");
    assert.equal(old.supersededById, r2.id);
    assert.equal(r2.supersedesId, r1.id);
    const rh = (await computeIndicators(A)).find((i) => i.key === "risks_high")!;
    assert.equal(rh.value, 0, "la valoración vigente es baja");
    assert.equal(rh.n, 1, "un solo riesgo vigente");
    await assert.rejects(() => reevaluateQualityRecord(A, r1.id, { data: rie }), /reemplazado|ya se reevaluó/);
    await assert.rejects(() => updateQualityRecord(A, r1.id, { data: rie }), /reemplazado/);
    await assert.rejects(() => reevaluateQualityRecord(A, rvd.id, { data: {} }), /no se reevalúa/);
    assert.match((await managementReviewDraft(A)).in_e, /Riesgos vigentes: 1 /);
    ok("Reevaluar un riesgo reemplaza el anterior: risks_high y la entrada e) cuentan solo el vigente");

    // ───────── 5. Registros: cierre con firmas, reapertura con motivo, firmas simultáneas, historial ─────────
    const sncDef = formOf("salida-nc")!;
    const roles = sncDef.signatures!.map((x) => x.role);
    assert.ok(roles.length >= 2);
    const sigForm = (role: string, name: string) => fd({ [`sig.${role}`]: PNG, [`sig.${role}.name`]: name });
    const snc = await createQualityRecord(A, "salida-nc", { data: { date: today, description: "Color", kind: "Producto: video" } });
    await assert.rejects(() => setQualityRecordStatus(A, snc.id, "closed"), /Faltan firmas/);
    await Promise.all([signQualityRecord(A, snc.id, sigForm(roles[0], "Ana")), signQualityRecord(A, snc.id, sigForm(roles[1], "Beto"))]);
    assert.deepEqual(((await db.qualityRecord.findUniqueOrThrow({ where: { id: snc.id } })).signatures as { role: string }[]).map((s) => s.role).sort(), [...roles].sort(), "dos firmas a la vez: ninguna se pierde");
    await setQualityRecordStatus(A, snc.id, "closed");
    await assert.rejects(() => setQualityRecordStatus(A, snc.id, "open", "x"), /por qué/);
    await assert.rejects(() => setQualityRecordStatus({ ...A, can: () => false } as OrgContext, snc.id, "open", "Falta corregir el color"), /permiso/);
    await setQualityRecordStatus(A, snc.id, "open", "Falta corregir el color");
    const hist = await recordHistory(A, snc.id);
    assert.ok(hist.some((h) => h.action === "QualityRecordClosed"));
    assert.ok(hist.some((h) => h.action === "QualityRecordReopened" && (h.changes as { reason: string }).reason === "Falta corregir el color"));
    ok("Cerrar exige las firmas; reabrir exige motivo y permiso y queda en el historial");

    // Edición concurrente: alguien firma mientras otro edita
    const s2 = await createQualityRecord(A, "salida-nc", { data: { date: today, description: "Brillo", kind: "Producto: video" } });
    const loadedAt = s2.updatedAt.toISOString();
    await new Promise((r) => setTimeout(r, 5));
    await signQualityRecord(A, s2.id, sigForm(roles[0], "Ana"));
    const data2 = s2.data as Record<string, unknown>;
    await assert.rejects(() => updateQualityRecord(A, s2.id, { data: { ...data2, description: "Brillo y contraste" }, loadedAt }), /mientras lo editabas/);
    await updateQualityRecord(A, s2.id, { data: data2, loadedAt, form: sigForm(roles[1], "Beto") });
    assert.equal(((await db.qualityRecord.findUniqueOrThrow({ where: { id: s2.id } })).signatures as unknown[]).length, 2, "sin cambios en los datos: se suman las firmas");
    const fresh = await db.qualityRecord.findUniqueOrThrow({ where: { id: s2.id } });
    await updateQualityRecord(A, s2.id, { data: { ...data2, description: "Brillo y contraste" }, loadedAt: fresh.updatedAt.toISOString() });
    const after = await db.qualityRecord.findUniqueOrThrow({ where: { id: s2.id } });
    assert.equal((after.signatures as unknown[]).length, 0, "datos cambiados: las firmas se retiran");
    const upd = (await recordHistory(A, s2.id)).find((h) => h.action === "QualityRecordUpdated" && (h.changes as { fields: string[] }).fields.includes("description"));
    assert.ok(upd && (upd.changes as { signaturesCleared?: boolean }).signaturesCleared, "el historial guarda los campos cambiados");
    ok("Edición con bloqueo: una firma puesta mientras se editaba no se pierde; historial con campos cambiados");

    // ───────── 6. Obligatorios de listas ─────────
    const def = {
      key: "t", prefix: "T", name: "T", phase: "x", description: "", norm: "", frequency: "", titleField: "a",
      fields: [
        { key: "a", label: "Texto", type: "text" },
        { key: "rows", label: "Filas", type: "rows", required: true, columns: [{ key: "x", label: "X" }] },
        { key: "emps", label: "Personas", type: "employees", required: true },
        { key: "multi", label: "Opciones", type: "multi", required: true, options: [{ value: "1", label: "Uno" }] },
        { key: "chk", label: "Revisión", type: "checklist", required: true, items: ["Uno"] },
        { key: "opt", label: "Filas opcionales", type: "rows", columns: [{ key: "x", label: "X" }] },
      ],
    } as FormDef;
    try { readFields(def, fd({ "f.a": "hola", "f.rows.0.x": "" })); assert.fail("debía fallar"); } catch (e) {
      assert.deepEqual(Object.keys((e as { errors: Record<string, string> }).errors).sort(), ["chk", "emps", "multi", "rows"]);
    }
    const okData = readFields(def, fd({ "f.rows.0.x": "fila", "f.emps": "e1", "f.multi": "1", "f.chk.0": "C" }));
    assert.deepEqual(okData.opt, []);
    // Compatibilidad: ningún formato de Calidad o SG-SST marca hoy listas como obligatorias (su comportamiento no cambia)
    const listReq = [...FORMS, ...SST_FORMS].flatMap((f) => f.fields.filter((x) => ["rows", "employees", "multi", "checklist"].includes(x.type) && "required" in x && x.required).map((x) => `${f.key}.${x.key}`));
    console.log(`  listas obligatorias en el catálogo: ${listReq.join(", ") || "ninguna"}`);
    ok("readFields: filas, personas, opciones y listas de verificación obligatorias no pueden ir vacías");

    // 8. Versión del formato
    assert.ok(FORMS.every((f) => formVersion(f) >= 1 && f.version === formVersion(f)));

    // ───────── 9. Trazabilidad: alcance del vendedor, notas crédito y remisiones ─────────
    const wh = await createWarehouse(A, { code: "WH", name: "Principal" });
    const delivery = await db.operationType.findFirstOrThrow({ where: { warehouseId: wh.id, kind: "DELIVERY" } });
    const internal = await db.operationType.findFirstOrThrow({ where: { warehouseId: wh.id, kind: "INTERNAL" } });
    const c1 = await db.customer.create({ data: { organizationId: o.id, name: "Cliente Uno", ownerId: v1.id, taxId: "900123456" } });
    const so1 = await db.salesOrder.create({ data: { organizationId: o.id, number: "PV-T1", customerId: c1.id, warehouseId: wh.id, ownerId: v1.id, subtotal: 1000, total: 1000 } });
    const fv = await db.invoice.create({ data: { organizationId: o.id, number: "FV-T1", customerId: c1.id, total: 1000, balance: 700, status: "issued", salesOrderId: so1.id, dueDate: new Date() } });
    const ncr = await db.invoice.create({ data: { organizationId: o.id, number: "NCR-T1", customerId: c1.id, total: 300, balance: 0, status: "paid", type: "OUT_REFUND", refundOfId: fv.id, dueDate: new Date() } });
    const p1 = await db.payment.create({ data: { organizationId: o.id, number: "PAG-T1", direction: "INBOUND", journalId: "j", invoiceId: fv.id, partnerName: "Cliente Uno", amount: 100 } });
    const mk = (number: string, op: typeof delivery, sourceType: string | null, sourceId: string | null, partnerName?: string) =>
      db.transfer.create({ data: { organizationId: o.id, number, operationTypeId: op.id, srcLocationId: op.defaultSrcId!, destLocationId: op.defaultDestId!, sourceType, sourceId, status: "done", doneAt: new Date(), partnerName } });
    const rem = await mk("REM-T1", delivery, "sales_order", so1.id, "Cliente Uno");
    await mk("INT-T1", internal, null, null);
    const fromSo = await buildTrace(A, "sales_order", so1.id);
    const fromInv = await buildTrace(A, "invoice", fv.id);
    const fromRefund = await buildTrace(A, "invoice", ncr.id);
    assert.equal(fromSo!.metrics.invoiced, 700, "desde el pedido incluye la nota crédito");
    assert.equal(fromInv!.metrics.invoiced, 700);
    assert.equal(fromRefund!.metrics.invoiced, 700, "desde la nota crédito se llega al pedido");
    assert.equal(fromRefund!.title, "PV-T1");
    ok("Trazabilidad: mismos totales desde el pedido, la factura o la nota crédito");
    assert.deepEqual(await findDocument(A, "REM-T1"), { kind: "delivery", id: rem.id });
    const intHit = await findDocument(A, "INT-T1");
    assert.ok(intHit && !intHit.kind && /no una remisión/.test(intHit.message!), "un traslado interno no es remisión");
    const intT = await db.transfer.findFirstOrThrow({ where: { number: "INT-T1" } });
    assert.equal(await buildTrace(A, "delivery", intT.id), null);
    ok("Solo una entrega al cliente cuenta como remisión");
    assert.equal(await findDocument(V2, "FV-T1"), null, "factura de un cliente ajeno");
    assert.equal(await findDocument(V2, "PAG-T1"), null, "cobro de un cliente ajeno");
    assert.equal(await buildTrace(V2, "invoice", fv.id), null);
    assert.equal(await buildTrace(V2, "invoice", ncr.id), null);
    assert.equal(await buildTrace(V2, "payment", p1.id), null);
    assert.equal(await buildTrace(V2, "delivery", rem.id), null);
    ok("Vendedor limitado: no ve facturas, notas, cobros ni remisiones de clientes ajenos por número o enlace directo");

    // ───────── 10. Retiro de lote: todos los despachos, por cliente, menos devoluciones ─────────
    const prod = await db.product.create({ data: { organizationId: o.id, sku: "LT-1", name: "Producto con lote", tracking: "lot" } });
    const lot = await db.stockLot.create({ data: { organizationId: o.id, productId: prod.id, name: "L-2026" } });
    const custLoc = delivery.defaultDestId!, stockLoc = delivery.defaultSrcId!;
    assert.equal((await db.location.findUniqueOrThrow({ where: { id: custLoc } })).kind, "CUSTOMER");
    const longAgo = new Date(Date.now() - 400 * DAY);
    // 600 movimientos internos viejos: con «los primeros 500 ascendentes» los despachos no aparecerían
    await db.stockMovement.createMany({ data: Array.from({ length: 600 }, (_, i) => ({ organizationId: o.id, productId: prod.id, type: "INTERNAL", quantity: 1, fromLocationId: stockLoc, toLocationId: stockLoc, lotId: lot.id, createdAt: new Date(longAgo.getTime() + i * 1000) })) });
    const so2 = await db.salesOrder.create({ data: { organizationId: o.id, number: "PV-T2", customerId: c1.id, warehouseId: wh.id, subtotal: 1, total: 1 } });
    const d2 = await mk("REM-T2", delivery, "sales_order", so2.id, "Nombre viejo del cliente");
    const d3 = await mk("REM-T3", delivery, null, null, "Tienda Sin Registro");
    const dev = await mk("REM-T2-DEV", delivery, "reversal", d2.id);
    const mv = (transferId: string, qty: number, from: string, to: string) => ({ organizationId: o.id, productId: prod.id, type: "OUT", quantity: qty, fromLocationId: from, toLocationId: to, transferId, lotId: lot.id });
    await db.stockMovement.createMany({ data: [mv(rem.id, 10, stockLoc, custLoc), mv(d2.id, 5, stockLoc, custLoc), mv(d3.id, 4, stockLoc, custLoc), mv(dev.id, 2, custLoc, stockLoc)] });
    const rc = await lotRecall(A, lot.id);
    const byName = new Map(rc.customers.map((c) => [c.name, c]));
    assert.equal(rc.customers.length, 2, "agrupado por cliente (id del pedido), no por el nombre de la remisión");
    assert.deepEqual([byName.get("Cliente Uno")!.dispatched, byName.get("Cliente Uno")!.returned, byName.get("Cliente Uno")!.net], [15, 2, 13]);
    assert.equal(byName.get("Cliente Uno")!.nit, "900123456");
    assert.equal(byName.get("Tienda Sin Registro")!.net, 4, "sin cliente: por el nombre de la remisión");
    const csv = recallCsv(rc.rows, rc.customers);
    const lines = csv.replace(/^\uFEFF/, "").trim().split("\r\n");
    assert.equal(lines[0], "Cliente;NIT / documento;Documento;Fecha;Cantidad;Neto del cliente");
    assert.ok(lines.some((l) => l.startsWith("Cliente Uno;900123456;REM-T2-DEV;") && l.includes(";-2;13")), "la devolución resta");
    assert.equal(lines.length, 5);
    ok("Retiro de lote: despachos agregados (sin límite), por cliente, netos de devoluciones; CSV con NIT, documento, fecha y cantidad");

    console.log(`\n${passed} comprobaciones del SGC OK`);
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
