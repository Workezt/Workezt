import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb, TENANT_MODELS } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import {
  addGraphRelation, approveKnowledgeRevision, createKnowledge, discardKnowledgeRevision, knowledgeListPage, lineDiff, markObsolete,
  publishKnowledge, reactivateDocument, removeGraphRelation, saveDocumentMeta, updateKnowledge,
} from "@/lib/apps/knowledge";
import { addSonarItem, createSonarSession, setSonarSessionStatus, structureSonarItem } from "@/lib/apps/sonar";

/**
 * Documentos controlados (ISO 9001 7.5.3): revisión pendiente sin tocar lo vigente, aprobación por otra persona,
 * datos de control auditados, códigos únicos con creación simultánea, y conversión de Sonar con permisos y atómica.
 * npx tsx --env-file=.env scripts/test-quality-knowledge.ts
 */
const SLUG = "test-qk-review";
const EMAILS = ["autora@test-qk-review.co", "aprobador@test-qk-review.co"];

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: SLUG }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    await prisma.sonarItem.deleteMany({ where: { organizationId: { in: ids } } });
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
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "QK Review", status: "ACTIVE" } });
  const role = await prisma.role.create({ data: { organizationId: o.id, key: "ADMIN", name: "Admin", permissions: ["*"] } });
  const [autora, aprobador] = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Autora", "Aprobador"][i], passwordHash: "x" } })));
  for (const u of [autora, aprobador]) await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
  const db = tenantDb(o.id);
  const A: ExecContext = { orgId: o.id, db, actorId: autora.id };
  const B: ExecContext = { orgId: o.id, db, actorId: aprobador.id };
  const gc = await db.qualityProcess.create({ data: { organizationId: o.id, code: "GC", name: "Gestión comercial" } });
  const audits = (action: string, entityId: string) => db.auditLog.findMany({ where: { action, entityId }, orderBy: { createdAt: "asc" } });

  // ── 2. Aprobación por otra persona ──
  const doc = await createKnowledge(A, { type: "PROCEDURE", title: "Atención de pedidos", body: "Paso 1\nPaso 2", criticality: "HIGH", processId: gc.id });
  assert.equal(doc.docCode, "PR-GC-01");
  await assert.rejects(() => publishKnowledge(A, doc.id), /Otra persona debe aprobarlo/, "quien escribió no aprueba");
  assert.equal(await publishKnowledge(B, doc.id), true);
  // Un borrador editado por B lo aprueba A (la última versión es de B)
  const art = await createKnowledge(A, { type: "ARTICLE", title: "Nota de bodega", body: "x", criticality: "LOW" });
  await updateKnowledge(B, art.id, { title: "Nota de bodega", body: "x y z" });
  await assert.rejects(() => publishKnowledge(B, art.id), /Otra persona/);
  assert.equal(await publishKnowledge(A, art.id), true);
  console.log("2. Aprobación: quien escribió la última versión no la aprueba: ok");

  // ── 1. Editar un vigente deja una revisión pendiente ──
  await assert.rejects(() => updateKnowledge(A, doc.id, { title: "Atención de pedidos", body: "Paso 1\nPaso 2\nPaso 3" }), /Describe el cambio/);
  const r1 = await updateKnowledge(A, doc.id, { title: "Atención de pedidos", body: "Paso 1\nPaso 2\nPaso 3", changeNote: "Se agrega el paso 3", expectedVersion: 1, expectedDraftAt: 0 });
  assert.deepEqual(r1, { changed: true, version: 1, pending: true });
  let row = await db.knowledgeItem.findFirstOrThrow({ where: { id: doc.id } });
  assert.equal(row.status, "published", "sigue vigente");
  assert.equal(row.body, "Paso 1\nPaso 2", "los lectores siguen viendo lo aprobado");
  assert.equal(row.version, 1);
  assert.equal(row.draftBody, "Paso 1\nPaso 2\nPaso 3");
  assert.equal(row.draftById, autora.id);
  assert.equal(await prisma.knowledgeVersion.count({ where: { itemId: doc.id } }), 1, "la revisión no es versión hasta aprobarse");
  // Repetir el mismo guardado no cambia nada; otra pestaña con la revisión vieja no la pisa
  assert.equal((await updateKnowledge(A, doc.id, { title: "Atención de pedidos", body: "Paso 1\nPaso 2\nPaso 3", changeNote: "x" })).changed, false);
  await assert.rejects(() => updateKnowledge(B, doc.id, { title: "Atención de pedidos", body: "Otra cosa", changeNote: "y", expectedDraftAt: 0 }), /Otra persona guardó una revisión/);
  assert.deepEqual(lineDiff(row.body, row.draftBody!), [{ op: " ", text: "Paso 1" }, { op: " ", text: "Paso 2" }, { op: "+", text: "Paso 3" }]);
  // Listado maestro: vigente, con revisión pendiente
  const master = await db.knowledgeItem.findMany({ where: { docCode: { not: null }, status: "published" }, select: { id: true, draftAt: true } });
  assert.ok(master.find((d) => d.id === doc.id)?.draftAt, "el listado maestro lo muestra vigente con revisión pendiente");
  // Aprobar la revisión: la autora no puede; otra persona sí, con la revisión que vio
  await assert.rejects(() => approveKnowledgeRevision(A, doc.id), /Otra persona debe aprobarlo/);
  await assert.rejects(() => approveKnowledgeRevision(B, doc.id, row.draftAt!.getTime() - 1), /cambió después/);
  const [v1, v2] = await Promise.all([approveKnowledgeRevision(B, doc.id, row.draftAt!.getTime()), approveKnowledgeRevision(B, doc.id, row.draftAt!.getTime()).catch(() => null)]);
  assert.deepEqual([v1, v2].filter(Boolean), [2], "doble clic: una sola versión nueva");
  row = await db.knowledgeItem.findFirstOrThrow({ where: { id: doc.id } });
  assert.equal(row.body, "Paso 1\nPaso 2\nPaso 3");
  assert.equal(row.version, 2);
  assert.equal(row.approvedById, aprobador.id);
  assert.equal(row.draftAt, null);
  const ver2 = await prisma.knowledgeVersion.findFirstOrThrow({ where: { itemId: doc.id, version: 2 } });
  assert.equal(ver2.changeNote, "Se agrega el paso 3");
  assert.equal(ver2.createdById, autora.id, "la versión registra a quien escribió el cambio");
  assert.equal((await audits("KnowledgeRevisionApproved", doc.id)).length, 1);
  // Descartar una revisión deja lo vigente intacto
  await updateKnowledge(B, doc.id, { title: "Atención de pedidos (borrador)", body: "Nada", changeNote: "Prueba" });
  assert.equal(await discardKnowledgeRevision(A, doc.id), true);
  row = await db.knowledgeItem.findFirstOrThrow({ where: { id: doc.id } });
  assert.equal(row.title, "Atención de pedidos");
  assert.equal(row.draftAt, null);
  assert.equal(await discardKnowledgeRevision(A, doc.id), false);
  await assert.rejects(() => approveKnowledgeRevision(B, doc.id), /No hay una revisión pendiente/);
  // Un borrador que nunca se publicó sigue guardando versiones directamente
  const fresh = await createKnowledge(A, { type: "INSTRUCTIVE", title: "Empaque", body: "a", criticality: "LOW", processId: gc.id });
  assert.deepEqual(await updateKnowledge(A, fresh.id, { title: "Empaque", body: "a b" }), { changed: true, version: 2 });
  assert.equal((await db.knowledgeItem.findFirstOrThrow({ where: { id: fresh.id } })).body, "a b");
  // Obsoleto con revisión pendiente: la revisión se descarta
  await updateKnowledge(A, art.id, { title: "Nota de bodega", body: "nuevo" });
  assert.ok((await db.knowledgeItem.findFirstOrThrow({ where: { id: art.id } })).draftAt);
  await markObsolete(B, art.id, "Ya no aplica");
  assert.equal((await db.knowledgeItem.findFirstOrThrow({ where: { id: art.id } })).draftAt, null);
  console.log("1. Vigente con revisión pendiente: lectores ven lo aprobado, otra persona aprueba, descartar, borradores: ok");

  // ── 3. Datos de control auditados; obsoletos no cambian ──
  await assert.rejects(() => saveDocumentMeta(A, doc.id, { docCode: "", processId: gc.id }), /no puede quedar sin código/);
  await saveDocumentMeta(A, doc.id, { docCode: "PR-GC-10", processId: gc.id, reviewDue: "2027-06-30" });
  const meta = await audits("KnowledgeDocMetaChanged", doc.id);
  assert.equal(meta.length, 1);
  const ch = meta[0].changes as Record<string, { from: unknown; to: unknown }>;
  assert.deepEqual(ch.docCode, { from: "PR-GC-01", to: "PR-GC-10" });
  assert.equal(ch.reviewDue.to, "2027-06-30");
  await saveDocumentMeta(A, doc.id, { docCode: "PR-GC-10", processId: gc.id, reviewDue: "2027-06-30" });
  assert.equal((await audits("KnowledgeDocMetaChanged", doc.id)).length, 1, "sin cambios no audita");
  await assert.rejects(() => saveDocumentMeta(A, art.id, { docCode: "AR-01" }), /obsoleto/);
  await assert.rejects(() => addGraphRelation(A, `USER:${autora.id}`, "KNOWS", `KNOWLEDGE:${art.id}`), /obsoleto/);
  await addGraphRelation(A, `USER:${autora.id}`, "KNOWS", `KNOWLEDGE:${doc.id}`);
  const edge = await db.graphEdge.findFirstOrThrow({ where: { fromId: autora.id, relation: "KNOWS", toId: doc.id } });
  assert.equal(await removeGraphRelation(A, edge.id), true);
  assert.equal((await audits("GraphRelationRemoved", edge.id)).length, 1);
  const artOwnerEdge = await db.graphEdge.findFirst({ where: { toType: "KNOWLEDGE", toId: art.id } });
  if (artOwnerEdge) await assert.rejects(() => removeGraphRelation(A, artOwnerEdge.id), /obsoleto/);
  assert.equal(await reactivateDocument(B, art.id), true);
  assert.equal((await audits("KnowledgeReactivated", art.id)).length, 1);
  console.log("3. Datos de control con auditoría antes/después, sin código no, obsoletos congelados, relaciones: ok");

  // ── 4. Códigos únicos con creación simultánea ──
  const many = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    createKnowledge(A, { type: "FORMAT", title: `Formato ${i}`, body: "", criticality: "LOW", processId: gc.id }, { allowRepeat: true })));
  const codes = many.map((m) => m.docCode);
  assert.equal(new Set(codes).size, 8, `códigos repetidos: ${codes.join(", ")}`);
  assert.ok(codes.every((c) => /^FR-GC-0[1-8]$/.test(c!)));
  const manual = await Promise.allSettled([1, 2, 3].map((i) => createKnowledge(A, { type: "MANUAL", title: `Manual ${i}`, body: "", criticality: "LOW", docCode: "MA-GC-77" }, { allowRepeat: true })));
  assert.equal(manual.filter((m) => m.status === "fulfilled").length, 1, "un código manual lo toma uno solo");
  assert.equal(await db.knowledgeItem.count({ where: { docCode: "MA-GC-77" } }), 1);
  console.log("4. Códigos consecutivos sin repetirse con creación simultánea: ok");

  // ── 5. Lista paginada: primero coincidencias en el título ──
  for (const [t, b] of [["Zeta uno", ""], ["Zeta dos", ""], ["Zeta tres", ""], ["Otro A", "texto zeta"], ["Otro B", "más ZETA"]]) {
    await createKnowledge(A, { type: "ARTICLE", title: t, body: b, criticality: "LOW" }, { allowRepeat: true });
  }
  const p1 = await knowledgeListPage(A, { q: "zeta", page: 1, pageSize: 2 });
  const p2 = await knowledgeListPage(A, { q: "zeta", page: 2, pageSize: 2 });
  const p3 = await knowledgeListPage(A, { q: "zeta", page: 3, pageSize: 2 });
  assert.ok(p1.items.every((i) => i.title.startsWith("Zeta")) && p1.hasNext);
  assert.deepEqual(p2.items.map((i) => i.title.startsWith("Zeta")), [true, false]);
  assert.equal(p3.items.length, 1);
  assert.equal(p3.hasNext, false);
  assert.equal(new Set([...p1.items, ...p2.items, ...p3.items].map((i) => i.id)).size, 5);
  console.log("5. Búsqueda paginada con títulos primero: ok");

  // ── 6. Sonar: permiso de la app destino, conversión atómica ──
  await prisma.organizationModule.createMany({ data: ["tasks", "knowledge", "radar", "sonar"].map((moduleKey) => ({ organizationId: o.id, moduleKey })), skipDuplicates: true });
  const s = await createSonarSession(A, { title: "Taller" });
  const act = await addSonarItem(A, s.id, { kind: "ACTION", title: "Llamar al proveedor" });
  const risk = await addSonarItem(A, s.id, { kind: "RISK", title: "Proveedor único" });
  const sonarOnly = { ...A, can: (p: string) => p.startsWith("sonar.") };
  await assert.rejects(() => structureSonarItem(sonarOnly, act.id), /permiso para crear en Tareas/);
  await assert.rejects(() => structureSonarItem(sonarOnly, risk.id), /permiso para crear en Radar/);
  assert.equal(await db.task.count({ where: { sourceId: act.id } }), 0);
  const done = await structureSonarItem({ ...A, can: () => true }, act.id);
  assert.equal(done.status, "structured");
  assert.ok(done.linkedId);
  // Si crear el artículo falla, no queda nada creado ni el registro "convirtiéndose"
  const bad = await addSonarItem(A, s.id, { kind: "FINDING", title: "Hallazgo enorme" });
  await db.sonarItem.update({ where: { id: bad.id }, data: { description: "x".repeat(200_001) } });
  await assert.rejects(() => structureSonarItem(A, bad.id), /demasiado largo/);
  const badNow = await db.sonarItem.findFirstOrThrow({ where: { id: bad.id } });
  assert.equal(badNow.status, "open");
  assert.equal(badNow.linkedId, null);
  assert.equal(await db.knowledgeItem.count({ where: { title: "Hallazgo enorme" } }), 0);
  // Un registro que quedó "structuring" por un fallo anterior se puede convertir
  await db.sonarItem.update({ where: { id: bad.id }, data: { status: "structuring", description: "corto" } });
  const rec = await structureSonarItem(A, bad.id);
  assert.equal(rec.linkedType, "knowledge");
  // Abrir y cerrar la sesión queda en la auditoría (y repetirlo no duplica)
  assert.equal(await setSonarSessionStatus(A, s.id, "closed"), true);
  assert.equal(await setSonarSessionStatus(A, s.id, "closed"), false);
  await setSonarSessionStatus(A, s.id, "open");
  assert.equal((await audits("SonarSessionClosed", s.id)).length, 1);
  assert.equal((await audits("SonarSessionReopened", s.id)).length, 1);
  console.log("6. Sonar: permiso de la app destino, conversión atómica y recuperable, auditoría de sesión: ok");
}

main()
  .then(() => console.log("OK"))
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => { await cleanup(); await prisma.$disconnect(); });
