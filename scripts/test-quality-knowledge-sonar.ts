import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb, TENANT_MODELS } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import {
  addCorrectiveAction, closeNonconformity, createNonconformity, ncActions, saveNcAnalysis, ncPhase, qualityIndicators, reopenNonconformity, setActionDone,
} from "@/lib/apps/quality";
import {
  addGraphRelation, createKnowledge, knowledgeSearchWhere, knowledgeVersion, publishKnowledge, restoreKnowledgeVersion, updateKnowledge,
} from "@/lib/apps/knowledge";
import { addSonarItem, createSonarSession, setSonarSessionStatus, sonarSessionStats, structureSonarItem } from "@/lib/apps/sonar";

/** Calidad (no conformidades), Conocimiento (versiones, grafo, búsqueda) y Sonar (sesiones y conversión). */
const SLUGS = ["test-qks-deep-a", "test-qks-deep-b"];
const EMAILS = ["jefe@test-qks-deep.co", "ana@test-qks-deep.co", "otro@test-qks-deep.co"];

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    await prisma.sonarItem.deleteMany({ where: { organizationId: { in: ids } } });
    const models = [...TENANT_MODELS].map((m) => m[0].toLowerCase() + m.slice(1));
    // Varias pasadas: algunas tablas dependen de otras
    for (let pass = 0; pass < 3; pass++) {
      for (const m of models) {
        const del = (prisma as unknown as Record<string, { deleteMany?: (a: object) => Promise<unknown> }>)[m]?.deleteMany;
        if (del) await del({ where: { organizationId: { in: ids } } }).catch(() => {});
      }
    }
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
const shift = (key: string, days: number) => { const d = new Date(`${key}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "QKS A", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "QKS B", status: "ACTIVE" } });
  const role = await prisma.role.create({ data: { organizationId: o.id, key: "ADMIN", name: "Admin", permissions: ["*"] } });
  const roleB = await prisma.role.create({ data: { organizationId: ob.id, key: "ADMIN", name: "Admin", permissions: ["*"] } });
  const [boss, ana, otro] = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Jefe", "Ana", "Otro"][i], passwordHash: "x" } })));
  for (const u of [boss, ana]) await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
  await prisma.membership.create({ data: { organizationId: ob.id, userId: otro.id, roleId: roleB.id } });
  const db = tenantDb(o.id), dbB = tenantDb(ob.id);
  const ctx: ExecContext = { orgId: o.id, db, actorId: boss.id };
  const ctxB: ExecContext = { orgId: ob.id, db: dbB, actorId: otro.id };
  const orgCtx = (userId: string) => ({ ...ctx, actorId: userId, user: { id: userId }, role: { key: "STAFF" }, can: () => false }) as unknown as OrgContext;

  // ── Calidad ──
  const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Aceros SA" } });
  const supB = await dbB.supplier.create({ data: { organizationId: ob.id, name: "Ajeno SA" } });
  const prod = await db.product.create({ data: { organizationId: o.id, sku: "QKS-1", name: "Lámina" } });
  const prodB = await dbB.product.create({ data: { organizationId: ob.id, sku: "QKS-B", name: "Ajeno" } });
  await assert.rejects(() => createNonconformity(ctx, { title: "x", supplierId: supB.id }), /proveedor de tu empresa/);
  await assert.rejects(() => createNonconformity(ctx, { title: "x", productId: prodB.id }), /producto de tu empresa/);
  await assert.rejects(() => createNonconformity(ctx, { title: "x", severity: "GRAVE" }), /Severidad/);
  await assert.rejects(() => createNonconformity(ctx, { title: "  " }), /Título/);
  // Ya hay una NC con código manual: el consecutivo sigue después del mayor
  await db.nonconformity.create({ data: { organizationId: o.id, code: "NC-0007", title: "Vieja" } });
  const nc = await createNonconformity(ctx, { title: "Espesor fuera de tolerancia", supplierId: sup.id, productId: prod.id, severity: "HIGH" });
  assert.equal(nc.code, "NC-0008");
  await assert.rejects(() => createNonconformity(ctx, { title: "Espesor fuera de tolerancia", supplierId: sup.id, productId: prod.id, severity: "HIGH" }), /hace un momento/);
  const many = await Promise.all([1, 2, 3, 4].map((i) => createNonconformity(ctx, { title: `Paralela ${i}` })));
  assert.equal(new Set(many.map((n) => n.code)).size, 4);
  // La empresa B tiene su propio consecutivo y no ve las NC de A
  assert.equal((await createNonconformity(ctxB, { title: "De B" })).code, "NC-0001");
  await assert.rejects(() => closeNonconformity(ctxB, nc.id, "verificado ok"), /no encontrada/);
  await assert.rejects(() => addCorrectiveAction(ctxB, nc.id, { title: "x", dueDate: today() }), /no encontrada/);
  console.log("1. NC: proveedor/producto de la misma empresa, severidad, consecutivo único, doble clic, aislamiento: ok");

  assert.equal(ncPhase(nc.status, await ncActions(ctx, nc.id)), "no_actions");
  await assert.rejects(() => closeNonconformity(ctx, nc.id, "Se verificó todo"), /al menos una acción/);
  await assert.rejects(() => addCorrectiveAction(ctx, nc.id, { title: "Cambiar proveedor", assigneeId: otro.id, dueDate: today() }), /activo de tu empresa/);
  await assert.rejects(() => addCorrectiveAction(ctx, nc.id, { title: "Sin fecha", assigneeId: ana.id }), /fecha límite/);
  const late = await addCorrectiveAction(ctx, nc.id, { title: "Inspección de recibo al 100 %", assigneeId: ana.id, dueDate: shift(today(), -1) });
  await assert.rejects(() => addCorrectiveAction(ctx, nc.id, { title: "Inspección de recibo al 100 %", assigneeId: ana.id, dueDate: shift(today(), -1) }), /hace un momento/);
  const fine = await addCorrectiveAction(ctx, nc.id, { title: "Reunión con proveedor", assigneeId: ana.id, dueDate: today() });
  assert.equal(await db.notification.count({ where: { userId: ana.id, title: "Te asignaron una tarea" } }), 2); // aviso al responsable
  let k = await qualityIndicators(ctx);
  assert.equal(k.overdueActions, 1); // vencida ayer; la de hoy aún no
  assert.equal(k.phases.get(nc.id), "in_progress");
  assert.equal(k.open, 6);
  assert.equal(k.severeOpen, 1);
  await assert.rejects(() => closeNonconformity(ctx, nc.id, "Se verificó todo"), /pendientes/);
  await setActionDone(orgCtx(ana.id), nc.id, late.id, true);
  await setActionDone(orgCtx(ana.id), nc.id, fine.id, true);
  await setActionDone(orgCtx(ana.id), nc.id, fine.id, true); // doble clic: sigue hecha
  await assert.rejects(() => setActionDone(orgCtx(ana.id), many[0].id, fine.id, false), /Acción no encontrada/); // acción de otra NC
  k = await qualityIndicators(ctx);
  assert.equal(k.overdueActions, 0);
  assert.equal(k.phases.get(nc.id), "to_verify");
  await assert.rejects(() => closeNonconformity(ctx, nc.id, "ok"), /verificaste/);
  // ISO 9001 10.2.1 b: una NC correctiva no se cierra sin causa raíz
  await assert.rejects(() => closeNonconformity(ctx, nc.id, "Tres lotes siguientes sin defectos"), /causa raíz/);
  await saveNcAnalysis(ctx, nc.id, { whys: ["Lámina delgada", "El proveedor cambió de molino", "", "No se exigió certificado"], causes: { materials: "Lámina sin certificado", bogus: "x" }, rootCause: "Sin requisito de certificado de calidad en la compra" });
  const an = await db.nonconformity.findFirstOrThrow({ where: { id: nc.id } });
  assert.deepEqual(an.analysis, { whys: ["Lámina delgada", "El proveedor cambió de molino", "No se exigió certificado"], causes: { materials: "Lámina sin certificado" } }, "porqués vacíos y categorías desconocidas se descartan");
  const [c1, c2] = await Promise.all([closeNonconformity(ctx, nc.id, "Tres lotes siguientes sin defectos"), closeNonconformity(ctx, nc.id, "Tres lotes siguientes sin defectos")]);
  assert.equal([c1, c2].filter(Boolean).length, 1); // doble clic: un solo cierre
  const closed = await db.nonconformity.findFirstOrThrow({ where: { id: nc.id } });
  assert.equal(closed.status, "closed");
  assert.equal(closed.effectiveness, "Tres lotes siguientes sin defectos");
  assert.ok(closed.closedAt);
  await assert.rejects(() => saveNcAnalysis(ctx, nc.id, { rootCause: "otra" }), /cerrada/);
  assert.equal(await db.activity.count({ where: { entityType: "nonconformity", entityId: nc.id, content: { startsWith: "Cerrada" } } }), 1);
  await assert.rejects(() => addCorrectiveAction(ctx, nc.id, { title: "Otra", dueDate: today() }), /cerrada/);
  await assert.rejects(() => reopenNonconformity(ctx, nc.id, ""), /por qué/);
  assert.equal(await reopenNonconformity(ctx, nc.id, "Reapareció en el lote 45"), true);
  assert.equal(await reopenNonconformity(ctx, nc.id, "Reapareció en el lote 45"), false);
  assert.equal((await qualityIndicators(ctx)).phases.get(nc.id), "to_verify");
  console.log("2. NC: acciones con responsable y aviso, vencidas, verificación de eficacia, cierre único, reapertura: ok");

  // ── Conocimiento ──
  const dept = await db.orgUnit.create({ data: { organizationId: o.id, name: "Producción", kind: "DEPARTMENT" } });
  const deptB = await dbB.orgUnit.create({ data: { organizationId: ob.id, name: "Ajeno", kind: "DEPARTMENT" } });
  const base = { type: "PROCEDURE", criticality: "HIGH", body: "<script>alert(1)</script> Paso 1" };
  await assert.rejects(() => createKnowledge(ctx, { ...base, title: "x", ownerId: otro.id }), /activa de tu empresa/);
  await assert.rejects(() => createKnowledge(ctx, { ...base, title: "x", departmentId: deptB.id }), /departamento de tu empresa/);
  await assert.rejects(() => createKnowledge(ctx, { ...base, title: "x", type: "MEMO" }), /Tipo/);
  await assert.rejects(() => createKnowledge(ctx, { ...base, title: "x", criticality: "URGENTE" }), /Criticidad/);
  const art = await createKnowledge(ctx, { ...base, title: "Calibración PLC", ownerId: ana.id, departmentId: dept.id });
  await assert.rejects(() => createKnowledge(ctx, { ...base, title: "Calibración PLC", ownerId: ana.id }), /hace un momento/);
  assert.equal(await db.graphEdge.count({ where: { fromType: "USER", fromId: ana.id, relation: "OWNS", toId: art.id } }), 1);
  const artB = await createKnowledge(ctxB, { ...base, title: "Secreto B" });

  assert.deepEqual(await updateKnowledge(ctx, art.id, { title: "Calibración PLC", body: base.body }), { changed: false, version: 1 });
  await assert.rejects(() => updateKnowledge(ctx, art.id, { title: "", body: "x" }), /Título/);
  await assert.rejects(() => updateKnowledge(ctx, artB.id, { title: "Hack", body: "x" }), /no encontrado/);
  assert.equal((await updateKnowledge(ctx, art.id, { title: "Calibración PLC", body: "Paso 1\nPaso 2", expectedVersion: 1 })).version, 2);
  await assert.rejects(() => updateKnowledge(ctx, art.id, { title: "Calibración PLC", body: "Paso viejo", expectedVersion: 1 }), /Otra persona/);
  await Promise.all([1, 2].map(() => updateKnowledge(ctx, art.id, { title: "Calibración PLC", body: "Paso 1\nPaso 2\nPaso 3", expectedVersion: 2 }).catch(() => null)));
  let versions = await prisma.knowledgeVersion.findMany({ where: { itemId: art.id }, orderBy: { version: "asc" } });
  assert.deepEqual(versions.map((v) => v.version), [1, 2, 3]); // doble clic: una sola versión nueva
  const v1 = versions[0];
  await assert.rejects(() => knowledgeVersion(ctxB, art.id, v1.id), /no encontrada/); // versión de otra empresa
  const vB = await prisma.knowledgeVersion.findFirstOrThrow({ where: { itemId: artB.id } });
  await assert.rejects(() => restoreKnowledgeVersion(ctx, art.id, vB.id), /no encontrada/); // versión ajena con artículo propio
  await assert.rejects(() => restoreKnowledgeVersion(ctx, artB.id, vB.id), /no encontrada/);
  // Quien escribió la última versión no la aprueba: la aprueba otra persona
  const ctxAna: ExecContext = { ...ctx, actorId: ana.id };
  await assert.rejects(() => publishKnowledge(ctx, art.id), /Otra persona debe aprobarlo/);
  assert.equal(await publishKnowledge(ctxAna, art.id), true);
  assert.equal(await publishKnowledge(ctxAna, art.id), false);
  await assert.rejects(() => publishKnowledge(ctx, artB.id), /no encontrado/);
  // Restaurar sobre un vigente deja una revisión pendiente: lo vigente no cambia hasta aprobarla
  assert.deepEqual(await restoreKnowledgeVersion(ctx, art.id, v1.id), { changed: true, version: 3, pending: true });
  const now = await db.knowledgeItem.findFirstOrThrow({ where: { id: art.id } });
  assert.equal(now.body, "Paso 1\nPaso 2\nPaso 3");
  assert.equal(now.draftBody, base.body);
  assert.equal(now.status, "published");
  versions = await prisma.knowledgeVersion.findMany({ where: { itemId: art.id } });
  assert.equal(versions.length, 3); // el historial no se reescribe

  assert.equal((await db.knowledgeItem.findMany({ where: knowledgeSearchWhere("PASO 3") })).length, 1); // busca en lo vigente
  assert.equal((await db.knowledgeItem.findMany({ where: knowledgeSearchWhere("SCRIPT") })).length, 0); // no en la revisión pendiente
  assert.equal((await db.knowledgeItem.findMany({ where: knowledgeSearchWhere("calibración") })).length, 1);
  assert.equal((await db.knowledgeItem.findMany({ where: knowledgeSearchWhere("Secreto") })).length, 0); // no busca en otra empresa

  const proc = await createKnowledge(ctx, { type: "PROCESS", title: "Soldadura", body: "", criticality: "CRITICAL" });
  await assert.rejects(() => addGraphRelation(ctx, `KNOWLEDGE:${proc.id}`, "DEPENDS_ON", `KNOWLEDGE:${artB.id}`), /de tu empresa/);
  await assert.rejects(() => addGraphRelation(ctx, `USER:${otro.id}`, "KNOWS", `KNOWLEDGE:${art.id}`), /de tu empresa/);
  await assert.rejects(() => addGraphRelation(ctx, `KNOWLEDGE:${proc.id}`, "HACKS", `KNOWLEDGE:${art.id}`), /Relación/);
  await assert.rejects(() => addGraphRelation(ctx, `KNOWLEDGE:${proc.id}`, "DEPENDS_ON", `KNOWLEDGE:${proc.id}`), /distintos/);
  await addGraphRelation(ctx, `KNOWLEDGE:${proc.id}`, "DEPENDS_ON", `KNOWLEDGE:${art.id}`);
  await addGraphRelation(ctx, `KNOWLEDGE:${proc.id}`, "DEPENDS_ON", `KNOWLEDGE:${art.id}`); // repetida: no duplica
  await addGraphRelation(ctx, `USER:${boss.id}`, "BACKUP_FOR", `KNOWLEDGE:${art.id}`);
  assert.equal(await db.graphEdge.count({ where: { fromId: proc.id } }), 1);
  console.log("3. Conocimiento: validaciones, versiones sin repetirse, restaurar, publicar, búsqueda, grafo sin enlaces ajenos: ok");

  // ── Sonar ──
  const s = await createSonarSession(ctx, { title: "Taller de planta", participants: [ana.id, otro.id, ana.id, "inventado"] });
  assert.deepEqual(s.participants, [ana.id]);
  assert.equal((await createSonarSession(ctx, { title: "Taller de planta" })).id, s.id); // doble clic
  await assert.rejects(() => createSonarSession(ctx, { title: "" }), /Título/);
  await assert.rejects(() => addSonarItem(ctx, s.id, { kind: "CHISME", title: "x" }), /Tipo/);
  await assert.rejects(() => addSonarItem(ctx, s.id, { kind: "ACTION", title: "x", ownerId: otro.id }), /activa de tu empresa/);
  await assert.rejects(() => addSonarItem(ctxB, s.id, { kind: "ACTION", title: "x" }), /Sesión no encontrada/);
  const act = await addSonarItem(ctx, s.id, { kind: "ACTION", title: "Grabar video de calibración", ownerId: ana.id });
  await assert.rejects(() => addSonarItem(ctx, s.id, { kind: "ACTION", title: "Grabar video de calibración", ownerId: ana.id }), /hace un momento/);
  const know = await addSonarItem(ctx, s.id, { kind: "KNOWLEDGE", title: "Cómo purgar la línea", description: "Abrir válvula 3", ownerId: ana.id });
  const risk = await addSonarItem(ctx, s.id, { kind: "RISK", title: "Solo Ana sabe calibrar" });
  await assert.rejects(() => structureSonarItem(ctxB, act.id), /no encontrado/);
  // Solo convierte hacia apps activas (las tareas las tienen todas las empresas)
  await assert.rejects(() => structureSonarItem(ctx, know.id), /Activa la app Conocimiento/);
  await prisma.organizationModule.createMany({ data: ["knowledge", "radar"].map((moduleKey) => ({ organizationId: o.id, moduleKey })), skipDuplicates: true });
  await Promise.all([structureSonarItem(ctx, act.id), structureSonarItem(ctx, act.id)]);
  const tasks = await db.task.findMany({ where: { sourceType: "sonar_item", sourceId: act.id } });
  assert.equal(tasks.length, 1); // doble clic: una sola tarea
  assert.equal(tasks[0].assigneeId, ana.id);
  assert.ok(await db.notification.findFirst({ where: { userId: ana.id, body: "Grabar video de calibración" } })); // aviso al responsable
  const kd = await structureSonarItem(ctx, know.id);
  assert.equal(kd.linkedType, "knowledge");
  assert.equal(await db.graphEdge.count({ where: { fromId: ana.id, relation: "KNOWS", toId: kd.linkedId! } }), 1);
  assert.equal((await structureSonarItem(ctx, risk.id)).linkedType, "insight");
  const st = (await sonarSessionStats(ctx)).get(s.id)!;
  assert.deepEqual(st, { total: 3, structured: 3 });
  await setSonarSessionStatus(ctx, s.id, "closed");
  await assert.rejects(() => addSonarItem(ctx, s.id, { kind: "FINDING", title: "Tarde" }), /cerrada/);
  await assert.rejects(() => setSonarSessionStatus(ctxB, s.id, "open"), /no encontrada/);
  assert.equal((await sonarSessionStats(ctxB)).size, 0);
  console.log("4. Sonar: participantes y responsables de la empresa, doble clic, conversión única con aviso, cifras, cierre: ok");
}

main()
  .then(() => console.log("OK"))
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => { await cleanup(); await prisma.$disconnect(); });
