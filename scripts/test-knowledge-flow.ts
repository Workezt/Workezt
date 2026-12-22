import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb, TENANT_MODELS } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import {
  acknowledgeRead, addDistribution, createKnowledge, knowledgeReadReminders, markObsolete, myPendingReads, publishKnowledge,
  approveKnowledgeRevision, readStatus, removeDistribution, reviewDocument, saveFlowSettings, submitForReview, updateKnowledge, withdrawReview,
} from "@/lib/apps/knowledge";

/**
 * Flujo de documentos controlados: autor → revisor → aprobador, devolución con comentarios, distribución,
 * «Leí y entendí» (pendientes calculados), versión nueva, obsoleto, personas que entran o salen, recordatorios
 * una vez por día y aislamiento entre empresas.
 * npx tsx --env-file=.env scripts/test-knowledge-flow.ts
 */
const SLUG = "test-kflow", SLUG2 = "test-kflow-otra";
const NAMES = ["autora", "revisor", "aprobador", "aprobadora2", "lectora", "lector2", "planta", "nuevo", "ajena"] as const;
const EMAILS = NAMES.map((n) => `${n}@test-kflow.co`);

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: [SLUG, SLUG2] } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const models = [...TENANT_MODELS].map((m) => m[0].toLowerCase() + m.slice(1));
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

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "KFlow", status: "ACTIVE" } });
  const o2 = await prisma.organization.create({ data: { slug: SLUG2, name: "KFlow otra", status: "ACTIVE" } });
  const mkRole = (organizationId: string, key: string, permissions: string[]) => prisma.role.create({ data: { organizationId, key, name: key, permissions } });
  const [rAuthor, rReviewer, rApprover, rOper, rOther] = await Promise.all([
    mkRole(o.id, "AUTHOR", ["knowledge.read", "knowledge.write"]), mkRole(o.id, "REVIEWER", ["knowledge.read", "knowledge.write", "knowledge.review"]),
    mkRole(o.id, "QUALITY", ["knowledge.*"]), mkRole(o.id, "OPER", ["hr.portal"]), mkRole(o.id, "OTHER", ["hr.portal"]),
  ]);
  const r2 = await mkRole(o2.id, "ADMIN", ["*"]);
  const u = Object.fromEntries(await Promise.all(NAMES.map(async (n, i) => [n, await prisma.user.create({ data: { email: EMAILS[i], name: n, passwordHash: "x" } })]))) as Record<(typeof NAMES)[number], { id: string }>;
  const dept = await prisma.orgUnit.create({ data: { organizationId: o.id, kind: "DEPARTMENT", name: "Planta" } });
  const member = (userId: string, roleId: string, organizationId = o.id) => prisma.membership.create({ data: { organizationId, userId, roleId } });
  await member(u.autora.id, rAuthor.id); await member(u.revisor.id, rReviewer.id); await member(u.aprobador.id, rApprover.id);
  await member(u.aprobadora2.id, rApprover.id); await member(u.lectora.id, rOper.id); await member(u.lector2.id, rOper.id);
  await member(u.planta.id, rOther.id); await member(u.ajena.id, r2.id, o2.id);
  // «planta» pertenece al departamento por su ficha de colaborador (no por la membresía)
  await prisma.employee.create({ data: { organizationId: o.id, name: "Planta", userId: u.planta.id, departmentId: dept.id } });

  const db = tenantDb(o.id), db2 = tenantDb(o2.id);
  const as = (userId: string): ExecContext => ({ orgId: o.id, db, actorId: userId });
  const A = as(u.autora.id), R = as(u.revisor.id), P = as(u.aprobador.id), P2 = as(u.aprobadora2.id), L = as(u.lectora.id);
  const SYS: ExecContext = { orgId: o.id, db, actorId: null };
  const X: ExecContext = { orgId: o2.id, db: db2, actorId: u.ajena.id };
  const notes = (userId: string, prefix: string) => db.notification.count({ where: { userId, title: { startsWith: prefix } } });
  const events = async (itemId: string) => (await db.knowledgeFlowEvent.findMany({ where: { itemId }, orderBy: { createdAt: "asc" } })).map((e) => e.action);

  // ── 1. Revisores: solo personas activas con knowledge.review ──
  const doc = await createKnowledge(A, { type: "PROCEDURE", title: "Limpieza de equipos", body: "Paso 1", criticality: "HIGH" });
  await assert.rejects(() => saveFlowSettings(A, doc.id, { reviewerIds: [u.lectora.id] }), /permiso para revisar/);
  await assert.rejects(() => saveFlowSettings(A, doc.id, { reviewerIds: [u.revisor.id], readReminderDays: -1 }), /entre 0 y 90/);
  await saveFlowSettings(A, doc.id, { reviewerIds: [u.revisor.id], readReminderDays: 5 });
  console.log("1. Revisores con permiso knowledge.review: ok");

  // ── 2. Sin revisión no se aprueba; el autor envía; mientras está en revisión no se edita ──
  await assert.rejects(() => publishKnowledge(P, doc.id), /requiere revisión/);
  assert.equal(await submitForReview(A, doc.id), true);
  assert.equal((await db.knowledgeItem.findFirstOrThrow({ where: { id: doc.id } })).reviewStage, "IN_REVIEW");
  assert.equal(await notes(u.revisor.id, "Documento por revisar"), 1, "avisa al revisor");
  await assert.rejects(() => submitForReview(A, doc.id), /ya está en el flujo/);
  await assert.rejects(() => updateKnowledge(A, doc.id, { title: "Limpieza de equipos", body: "Paso 1 cambiado" }), /en revisión/);
  await assert.rejects(() => publishKnowledge(P, doc.id), /en revisión/);
  await assert.rejects(() => reviewDocument(P, doc.id, "approve"), /No eres revisor asignado/);
  console.log("2. En revisión: no se edita ni se aprueba, solo revisa el asignado: ok");

  // ── 3. Devolver con comentarios vuelve al autor ──
  await assert.rejects(() => reviewDocument(R, doc.id, "return", ""), /qué debe corregirse/);
  await reviewDocument(R, doc.id, "return", "Falta el paso de desinfección");
  assert.equal((await db.knowledgeItem.findFirstOrThrow({ where: { id: doc.id } })).reviewStage, null);
  assert.equal(await notes(u.autora.id, "Revisión devuelta"), 1);
  const ret = await db.knowledgeFlowEvent.findFirstOrThrow({ where: { itemId: doc.id, action: "RETURNED" } });
  assert.equal(ret.note, "Falta el paso de desinfección");
  assert.equal(ret.actorId, u.revisor.id);
  assert.equal(await db.auditLog.count({ where: { action: "KnowledgeReturned", entityId: doc.id } }), 1);
  await updateKnowledge(A, doc.id, { title: "Limpieza de equipos", body: "Paso 1\nPaso 2: desinfección", changeNote: "Agrega desinfección" });
  console.log("3. Devolución con comentarios al autor, auditada: ok");

  // ── 4. Distribución (rol, departamento por ficha, persona) antes de publicar ──
  await assert.rejects(() => addDistribution(A, doc.id, "ROLE", r2.id), /de tu empresa/, "rol de otra empresa");
  await assert.rejects(() => addDistribution(A, doc.id, "USER", u.ajena.id), /de tu empresa/, "persona de otra empresa");
  assert.equal(await addDistribution(A, doc.id, "ROLE", rOper.id), true);
  assert.equal(await addDistribution(A, doc.id, "ROLE", rOper.id), false, "no duplica");
  await addDistribution(A, doc.id, "DEPARTMENT", dept.id);
  const dUser = await db.knowledgeDistribution.findFirst({ where: { itemId: doc.id, kind: "USER" } });
  assert.equal(dUser, null);
  await addDistribution(A, doc.id, "USER", u.aprobadora2.id);
  assert.equal((await readStatus(A, [{ id: doc.id, version: 2, status: "draft" }])).size, 0, "un borrador no tiene lecturas pendientes");

  // ── 5. Revisado → por aprobar; el autor no aprueba; el aprobador publica; la versión guarda quién revisó y aprobó ──
  await submitForReview(A, doc.id);
  await reviewDocument(R, doc.id, "approve", "Ok");
  let item = await db.knowledgeItem.findFirstOrThrow({ where: { id: doc.id } });
  assert.equal(item.reviewStage, "TO_APPROVE");
  assert.equal(item.reviewedById, u.revisor.id);
  assert.ok((await notes(u.aprobador.id, "Documento por aprobar")) >= 1);
  await assert.rejects(() => publishKnowledge(A, doc.id), /Otra persona debe aprobarlo/);
  assert.equal(await publishKnowledge(P, doc.id), true);
  item = await db.knowledgeItem.findFirstOrThrow({ where: { id: doc.id } });
  assert.equal(item.status, "published");
  assert.equal(item.reviewStage, null);
  const v = await db.knowledgeVersion.findFirstOrThrow({ where: { itemId: doc.id, version: item.version } });
  assert.equal(v.reviewedById, u.revisor.id);
  assert.equal(v.approvedById, u.aprobador.id);
  assert.ok(v.reviewedAt && v.approvedAt);
  assert.deepEqual(await events(doc.id), ["SUBMITTED", "RETURNED", "SUBMITTED", "REVIEWED", "APPROVED"]);
  console.log("4-5. Flujo completo autor ≠ revisor ≠ aprobador, versión con revisor y aprobador, línea de tiempo: ok");

  // ── 6. Publicar deja pendientes a la distribución y les avisa ──
  let st = (await readStatus(A, [item])).get(doc.id)!;
  assert.deepEqual(new Set(st.pending), new Set([u.lectora.id, u.lector2.id, u.planta.id, u.aprobadora2.id]));
  assert.equal(st.pct, 0);
  for (const id of [u.lectora.id, u.lector2.id, u.planta.id, u.aprobadora2.id]) assert.equal(await notes(id, "Documento por leer"), 1);
  assert.equal(await notes(u.autora.id, "Documento por leer"), 0, "la autora no está en la distribución");
  assert.equal((await myPendingReads(L, u.lectora.id)).map((d) => d.id).join(), doc.id);
  assert.equal((await myPendingReads(as(u.planta.id), u.planta.id)).length, 1, "por departamento (ficha)");
  console.log("6. Publicar crea las lecturas pendientes (calculadas) y avisa: ok");

  // ── 7. «Leí y entendí» ──
  await assert.rejects(() => acknowledgeRead(A, doc.id, { version: item.version }), /no está en tu lista/);
  await assert.rejects(() => acknowledgeRead(L, doc.id, { version: item.version - 1 }), /mientras leías/);
  assert.equal(await acknowledgeRead(L, doc.id, { version: item.version, ip: "10.0.0.1", userAgent: "test" }), true);
  assert.equal(await acknowledgeRead(L, doc.id, { version: item.version }), false, "no duplica");
  const ack = await db.knowledgeReadAck.findFirstOrThrow({ where: { itemId: doc.id, userId: u.lectora.id } });
  assert.equal(ack.version, item.version); assert.equal(ack.ip, "10.0.0.1");
  st = (await readStatus(A, [item])).get(doc.id)!;
  assert.equal(st.read, 1); assert.equal(st.required, 4); assert.equal(st.pct, 25);
  assert.equal((await myPendingReads(L, u.lectora.id)).length, 0);
  console.log("7. Leí y entendí con versión, IP y sin duplicar; % leído: ok");

  // ── 8. Quien sale de la empresa deja de contar; quien entra a un rol distribuido queda pendiente ──
  await db.membership.updateMany({ where: { userId: u.lector2.id }, data: { status: "DISABLED" } });
  st = (await readStatus(A, [item])).get(doc.id)!;
  assert.equal(st.required, 3); assert.ok(!st.pending.includes(u.lector2.id)); assert.equal(st.pct, 33);
  await member(u.nuevo.id, rOper.id);
  st = (await readStatus(A, [item])).get(doc.id)!;
  assert.ok(st.pending.includes(u.nuevo.id), "el nuevo del rol queda pendiente sin crear nada");
  assert.equal((await myPendingReads(as(u.nuevo.id), u.nuevo.id))[0]?.id, doc.id);
  console.log("8. Salidas excluidas e ingresos pendientes automáticamente: ok");

  // ── 9. Recordatorios a los N días, una vez por día ──
  await db.knowledgeItem.update({ where: { id: doc.id }, data: { approvedAt: new Date(Date.now() - 2 * 86_400_000) } });
  assert.equal(await knowledgeReadReminders(SYS), 0, "antes de los 5 días no recuerda");
  await db.knowledgeItem.update({ where: { id: doc.id }, data: { approvedAt: new Date(Date.now() - 6 * 86_400_000) } });
  const sent = await knowledgeReadReminders(SYS);
  assert.equal(sent, 3, "planta, aprobadora2 y nuevo (lectora ya leyó, lector2 salió)");
  assert.equal(await knowledgeReadReminders(SYS), 0, "una vez por día");
  assert.equal(await notes(u.lectora.id, "Recordatorio"), 0);
  assert.equal(await notes(u.nuevo.id, "Recordatorio"), 1);
  await saveFlowSettings(A, doc.id, { reviewerIds: [u.revisor.id], readReminderDays: 0 });
  await db.notification.deleteMany({ where: { title: { startsWith: "Recordatorio" } } });
  assert.equal(await knowledgeReadReminders(SYS), 0, "0 días = sin recordatorio");
  await saveFlowSettings(A, doc.id, { reviewerIds: [u.revisor.id], readReminderDays: 5 });
  console.log("9. Recordatorios después de N días, sin repetir en el día: ok");

  // ── 10. Una versión nueva deja a todos pendientes otra vez ──
  await updateKnowledge(A, doc.id, { title: "Limpieza de equipos", body: "Paso 1\nPaso 2: desinfección\nPaso 3", changeNote: "Agrega paso 3" });
  await assert.rejects(() => approveKnowledgeRevision(P, doc.id), /requiere revisión/);
  await submitForReview(A, doc.id);
  await reviewDocument(R, doc.id, "approve");
  const nv = await approveKnowledgeRevision(P, doc.id);
  assert.equal(nv, item.version + 1);
  item = await db.knowledgeItem.findFirstOrThrow({ where: { id: doc.id } });
  const nver = await db.knowledgeVersion.findFirstOrThrow({ where: { itemId: doc.id, version: item.version } });
  assert.equal(nver.reviewedById, u.revisor.id); assert.equal(nver.approvedById, u.aprobador.id); assert.equal(nver.createdById, u.autora.id);
  st = (await readStatus(A, [item])).get(doc.id)!;
  assert.equal(st.read, 0); assert.ok(st.pending.includes(u.lectora.id), "la lectora debe leer la versión nueva");
  assert.equal(await notes(u.lectora.id, "Documento por leer"), 2);
  assert.equal(await db.knowledgeReadAck.count({ where: { itemId: doc.id } }), 1, "la confirmación anterior se conserva");
  console.log("10. Versión nueva: pendientes de nuevo, evidencia anterior conservada: ok");

  // ── 11. El revisor no aprueba si hay otro aprobador; si no hay nadie más, sí (auditado) ──
  const d2 = await createKnowledge(A, { type: "POLICY", title: "Política de calidad", body: "x", criticality: "MEDIUM" });
  await saveFlowSettings(A, d2.id, { reviewerIds: [u.aprobador.id] });
  await submitForReview(A, d2.id);
  await reviewDocument(P, d2.id, "approve");
  await assert.rejects(() => publishKnowledge(P, d2.id), /tú lo revisaste/);
  await db.membership.updateMany({ where: { userId: u.aprobadora2.id }, data: { status: "DISABLED" } });
  assert.equal(await publishKnowledge(P, d2.id), true, "nadie más puede aprobar: el revisor aprueba");
  assert.equal(await db.auditLog.count({ where: { action: "KnowledgeReviewerApproved", entityId: d2.id } }), 1);
  await db.membership.updateMany({ where: { userId: u.aprobadora2.id }, data: { status: "ACTIVE" } });
  // El autor no puede ser su propio revisor
  const d3 = await createKnowledge(R, { type: "INSTRUCTIVE", title: "Instructivo", body: "x", criticality: "LOW" });
  await saveFlowSettings(R, d3.id, { reviewerIds: [u.revisor.id] });
  await assert.rejects(() => submitForReview(R, d3.id), /distinto de quien escribió/);
  await saveFlowSettings(R, d3.id, { reviewerIds: [u.revisor.id, u.aprobador.id] });
  await submitForReview(R, d3.id);
  await assert.rejects(() => reviewDocument(R, d3.id, "approve"), /tú escribiste o enviaste/);
  assert.equal(await withdrawReview(R, d3.id), true);
  assert.equal((await db.knowledgeItem.findFirstOrThrow({ where: { id: d3.id } })).reviewStage, null);
  assert.deepEqual(await events(d3.id), ["SUBMITTED", "WITHDRAWN"]);
  // Sin revisores se mantiene el camino simple
  const d4 = await createKnowledge(A, { type: "ARTICLE", title: "Nota", body: "x", criticality: "LOW" });
  assert.equal(await publishKnowledge(P2, d4.id), true);
  console.log("11. Revisor ≠ aprobador salvo que no haya nadie más; autor ≠ revisor; retirar; camino simple: ok");

  // ── 12. Aislamiento entre empresas ──
  await assert.rejects(() => addDistribution(X, doc.id, "USER", u.ajena.id), /no encontrado/);
  await assert.rejects(() => acknowledgeRead(X, doc.id), /no encontrado/);
  assert.equal((await readStatus(X, [item])).get(doc.id)!.required, 0, "otra empresa no ve la distribución");
  assert.equal((await myPendingReads(X, u.lectora.id)).length, 0);
  assert.equal(await db2.knowledgeReadAck.count(), 0);
  assert.equal(await knowledgeReadReminders({ orgId: o2.id, db: db2, actorId: null }), 0);
  const dist = await db.knowledgeDistribution.findFirstOrThrow({ where: { itemId: doc.id, kind: "USER" } });
  await assert.rejects(() => removeDistribution(X, doc.id, dist.id), /no encontrado/);
  console.log("12. Aislamiento entre empresas: ok");

  // ── 13. Obsoleto: se cancelan los pendientes, se conserva la evidencia ──
  assert.equal(await markObsolete(P, doc.id, "Reemplazado por PR-02"), true);
  assert.equal((await readStatus(A, [{ ...item, status: "archived" }])).size, 0);
  assert.equal((await myPendingReads(as(u.nuevo.id), u.nuevo.id)).length, 0);
  await assert.rejects(() => acknowledgeRead(L, doc.id), /no está vigente/);
  const obs = await db.auditLog.findFirstOrThrow({ where: { action: "KnowledgeObsoleted", entityId: doc.id } });
  assert.ok(((obs.changes as { cancelledReads?: number }).cancelledReads ?? 0) >= 3);
  assert.equal(await db.knowledgeReadAck.count({ where: { itemId: doc.id } }), 1);
  await db.notification.deleteMany({ where: { title: { startsWith: "Recordatorio" } } });
  assert.equal(await knowledgeReadReminders(SYS), 0, "un obsoleto no recuerda");
  assert.equal((await events(doc.id)).at(-1), "OBSOLETED");
  console.log("13. Obsoleto cancela pendientes y conserva confirmaciones: ok");
}

main()
  .then(() => console.log("OK"))
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => { await cleanup(); await prisma.$disconnect(); });
