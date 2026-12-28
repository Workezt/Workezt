import { KNOWLEDGE_TYPES, myPendingReads } from "@/lib/apps/knowledge";
import { SONAR_KINDS } from "@/lib/apps/sonar";
import { idDe } from "./calidad";
import { type Fields, type Kit, load, plus, type Who } from "./kit";

export async function run(k: Kit) {
  const A = await load("app/(app)/knowledge/actions.ts");
  const get = (id: string) => k.db.knowledgeItem.findUniqueOrThrow({ where: { id }, include: { versions: { orderBy: { version: "asc" } } } });
  const proc = await k.db.qualityProcess.create({ data: { organizationId: k.org.id, code: "QZ", name: "Proceso QZ", kind: "SUPPORT" } });

  // ── Crear todos los tipos ──
  const f: Fields = { type: "PROCEDURE", title: "Despacho de pedidos", body: "Paso 1\n  Paso 2 ", ownerId: k.users.bodega.id, criticality: "HIGH", departmentId: k.area.id, docCode: "", processId: proc.id, origin: "INTERNAL", issuer: "", externalRef: "", reviewDue: "" };
  await k.act("ventas", A.saveKnowledge, f, { fails: /Permiso requerido/ });
  await k.act("calidad", A.saveKnowledge, { ...f, title: "" }, { fails: /Título/i });
  await k.act("calidad", A.saveKnowledge, { ...f, type: "NADA" }, { fails: /Tipo no válido/ });
  await k.act("calidad", A.saveKnowledge, { ...f, ownerId: k.users.ajeno.id }, { fails: /empresa/ });
  const id = idDe(await k.act("calidad", A.saveKnowledge, f));
  let d = await get(id);
  k.check("saveKnowledge", d.docCode === "PR-QZ-01" && d.version === 1 && d.status === "draft" && d.body === f.body && d.ownerId === k.users.bodega.id && d.departmentId === k.area.id && d.criticality === "HIGH", `documento con código automático y todos sus datos: ${d.docCode}`);
  await k.act("calidad", A.saveKnowledge, f, { fails: /ya quedó creado/ });
  for (const t of KNOWLEDGE_TYPES.filter((x) => x.value !== "PROCEDURE")) {
    const x = await get(idDe(await k.act("calidad", A.saveKnowledge, { ...f, type: t.value, title: `Documento ${t.label}`, origin: t.value === "STANDARD" ? "EXTERNAL" : "INTERNAL", issuer: "Icontec", externalRef: "NTC" })));
    k.check("saveKnowledge", x.type === t.value && (t.value === "ARTICLE" || t.value === "STANDARD" ? !x.docCode : x.docCode === `${t.prefix}-QZ-01`) && x.issuer === (t.value === "STANDARD" ? "Icontec" : null), `[${t.value}] código ${x.docCode} y emisor ${x.issuer}`);
  }

  // ── Editar el borrador ──
  await k.act("calidad", A.saveKnowledge, { id, version: "1", draftAt: "0", title: f.title, body: "Paso 1\nPaso 3", changeNote: "Cambia el paso 2" });
  d = await get(id);
  k.check("saveKnowledge", d.version === 2 && d.versions.length === 2 && d.ownerId === k.users.bodega.id && d.docCode === "PR-QZ-01", "versión 2 sin perder dueño ni código");
  await k.act("calidad", A.saveKnowledge, { id, version: "1", draftAt: "0", title: f.title, body: "Otro texto" }, { fails: /Otra persona guardó/ });
  await k.act("ajeno", A.saveKnowledge, { id, version: "2", title: "Robado", body: "x" }, { fails: /no encontrado/i });
  await k.act("calidad", A.restoreVersion, { id, versionId: "x" }, { fails: /Versión no encontrada/ });
  await k.act("calidad", A.restoreVersion, { id, versionId: d.versions[0].id });
  d = await get(id);
  k.check("restoreVersion", d.version === 3 && d.body === f.body && d.versions.length === 3, "restaurar crea la versión 3 con el texto de la 1");

  // ── Datos de control ──
  const meta: Fields = { id, docCode: "PR-QZ-01", processId: proc.id, origin: "INTERNAL", issuer: "", externalRef: "Carpeta 7", reviewDue: plus(90) };
  await k.act("calidad", A.saveDocMeta, { ...meta, docCode: "a b*c" }, { fails: /letras, números y guiones/ });
  await k.act("calidad", A.saveDocMeta, { ...meta, docCode: "PO-QZ-01" }, { fails: /ya lo usa/ });
  await k.act("ajeno", A.saveDocMeta, { ...meta, processId: "" }, { fails: /no encontrado/i });
  await k.act("calidad", A.saveDocMeta, meta);
  d = await get(id);
  k.check("saveDocMeta", d.externalRef === "Carpeta 7" && d.reviewDue?.toISOString().slice(0, 10) === plus(90) && d.version === 3, "datos de control sin crear versión");

  // ── Autor → revisor → aprobador ──
  await k.act("calidad", A.approveKnowledge, { id, version: "3" }, { fails: /tú escribiste este cambio/ });
  await k.act("calidad", A.saveFlow, { id, reviewerIds: [k.users.ventas.id], readReminderDays: "3" }, { fails: /permiso para revisar/ });
  await k.act("calidad", A.saveFlow, { id, reviewerIds: [k.users.gerente.id], readReminderDays: "200" }, { fails: /0 y 90/ });
  await k.act("calidad", A.sendToReview, { id }, { fails: /no tiene revisores/ });
  await k.act("calidad", A.saveFlow, { id, reviewerIds: [k.users.gerente.id], readReminderDays: "3" });
  d = await get(id);
  k.check("saveFlow", d.reviewerIds.join() === k.users.gerente.id && d.readReminderDays === 3, "revisor y recordatorio");
  await k.act("dueno", A.approveKnowledge, { id, version: "3" }, { fails: /envíalo a revisión/ });
  await k.act("calidad", A.sendToReview, { id });
  await k.act("calidad", A.sendToReview, { id }, { fails: /ya está en el flujo/ });
  await k.act("calidad", A.saveKnowledge, { id, version: "3", title: f.title, body: "Cambio a escondidas" }, { fails: /está en revisión/ });
  await k.act("calidad", A.withdrawFromReview, { id });
  await k.act("calidad", A.withdrawFromReview, { id }, { fails: /no estaba en revisión/ });
  await k.act("calidad", A.sendToReview, { id });
  await k.act("dueno", A.reviewDoc, { id, decision: "approve" }, { fails: /No eres revisor/ });
  await k.act("gerente", A.reviewDoc, { id, decision: "return", note: "" }, { fails: /qué debe corregirse/ });
  await k.act("gerente", A.reviewDoc, { id, decision: "return", note: "Falta el responsable" });
  k.check("reviewDoc", !(await get(id)).reviewStage && (await k.db.notification.count({ where: { userId: k.users.calidad.id, title: { startsWith: "Revisión devuelta" } } })) === 1, "devuelto y avisado al autor");
  await k.act("calidad", A.sendToReview, { id });
  await k.act("gerente", A.reviewDoc, { id, decision: "approve", note: "Listo" });
  await k.act("gerente", A.approveKnowledge, { id, version: "3" }, { fails: /tú lo revisaste/ });
  await k.act("dueno", A.approveKnowledge, { id, version: "2" }, { fails: /guardó la versión/ });

  // ── Distribución y publicación ──
  const role = await k.db.role.findFirstOrThrow({ where: { key: "INVENTORY" } });
  await k.act("calidad", A.addDist, { id, target: `USER:${k.users.ajeno.id}` }, { fails: /persona activa de tu empresa/ });
  for (const target of [`USER:${k.users.raso.id}`, `ROLE:${role.id}`]) await k.act("calidad", A.addDist, { id, target });
  await k.act("calidad", A.addDist, { id, target: `ROLE:${role.id}` });
  k.check("addDist", (await k.db.knowledgeDistribution.count({ where: { itemId: id } })) === 2, "dos destinatarios sin repetir");
  await k.act("raso", A.confirmRead, { id, version: "3" }, { fails: /./, open: true });
  await k.act("dueno", A.approveKnowledge, { id, version: "3" });
  await k.act("dueno", A.approveKnowledge, { id, version: "3" }, { fails: /Ya estaba publicado/ });
  d = await get(id);
  k.check("approveKnowledge", d.status === "published" && d.approvedById === k.users.dueno.id && d.versions[2].reviewedById === k.users.gerente.id && !d.reviewStage, "vigente, con quién revisó y quién aprobó");
  const pend = async (w: Who) => (await myPendingReads(k.sys, k.users[w].id)).some((x) => x.id === id);
  k.check("addDist", (await pend("raso")) && (await pend("bodega")) && !(await pend("ventas")), "por leer solo para la distribución");
  await k.act("raso", A.confirmRead, { id, version: "3" });
  await k.act("raso", A.confirmRead, { id, version: "3" });
  await k.act("ventas", A.confirmRead, { id, version: "3" }, { fails: /./, open: true });
  await k.act("ajeno", A.confirmRead, { id, version: "3" }, { fails: /no encontrado/i, open: true });
  k.check("confirmRead", (await k.db.knowledgeReadAck.count({ where: { itemId: id } })) === 1 && !(await pend("raso")), "una sola confirmación");

  // ── Cambio a un documento vigente ──
  const edit: Fields = { id, version: "3", draftAt: "0", title: f.title, body: "Paso 1\nPaso 2\nPaso 4", changeNote: "Agrega el paso 4" };
  await k.act("calidad", A.saveKnowledge, { ...edit, changeNote: "" }, { fails: /Describe el cambio/ });
  await k.act("calidad", A.saveKnowledge, edit);
  d = await get(id);
  k.check("saveKnowledge", d.version === 3 && d.body === f.body && d.draftBody === edit.body && d.status === "published", "lo vigente no cambia hasta aprobar");
  await k.act("calidad", A.discardRevision, { id });
  await k.act("calidad", A.discardRevision, { id }, { fails: /No había una revisión/ });
  k.check("discardRevision", !(await get(id)).draftBody && (await get(id)).version === 3, "descartada sin tocar lo vigente");
  await k.act("calidad", A.saveKnowledge, edit);
  await k.act("calidad", A.sendToReview, { id });
  await k.act("gerente", A.reviewDoc, { id, decision: "approve" });
  d = await get(id);
  await k.act("dueno", A.approveKnowledge, { id, revision: "1", draftAt: "123" }, { fails: /cambió después/ });
  await k.act("dueno", A.approveKnowledge, { id, revision: "1", draftAt: String(d.draftAt!.getTime()) });
  d = await get(id);
  k.check("approveKnowledge", d.version === 4 && d.body === edit.body && !d.draftBody && d.versions[3].changeNote === "Agrega el paso 4" && (await pend("raso")), "versión 4 vigente y todos vuelven a leer");
  await k.act("calidad", A.removeDist, { id, distId: "x" }, { fails: /Destinatario no encontrado/ });
  await k.act("calidad", A.removeDist, { id, distId: (await k.db.knowledgeDistribution.findFirstOrThrow({ where: { itemId: id, kind: "ROLE" } })).id });
  k.check("removeDist", !(await pend("bodega")) && (await pend("raso")), "se quita solo ese destinatario");

  // ── Grafo ──
  const rel: Fields = { id, source: `KNOWLEDGE:${id}`, relation: "DEPENDS_ON", target: `DEPARTMENT:${k.area.id}` };
  await k.act("calidad", A.addRelation, { ...rel, relation: "NADA" }, { fails: /Relación no válida/ });
  await k.act("calidad", A.addRelation, { ...rel, target: rel.source }, { fails: /distintos/ });
  await k.act("calidad", A.addRelation, { ...rel, target: `USER:${k.users.ajeno.id}` }, { fails: /tu empresa/ });
  await k.act("calidad", A.addRelation, rel);
  await k.act("calidad", A.addRelation, rel);
  const e = await k.db.graphEdge.findMany({ where: { fromType: "KNOWLEDGE", fromId: id, relation: "DEPENDS_ON" } });
  k.check("addRelation", e.length === 1, "una sola relación");
  await k.act("ajeno", A.removeRelation, { id, edgeId: e[0]?.id }, { fails: /Relación no encontrada/ });
  await k.act("calidad", A.removeRelation, { id, edgeId: e[0]?.id });
  k.check("removeRelation", !(await k.db.graphEdge.count({ where: { id: e[0]?.id } })), "relación eliminada");

  // ── Obsoleto y reactivar ──
  await k.act("calidad", A.obsoleteDoc, { id, reason: "" }, { fails: /por qué queda obsoleto/ });
  await k.act("calidad", A.obsoleteDoc, { id, reason: "Reemplazado por otro" });
  d = await get(id);
  k.check("obsoleteDoc", d.status === "archived" && d.docCode === "PR-QZ-01" && d.obsoleteReason === "Reemplazado por otro" && !(await pend("raso")), "obsoleto, conserva el código y nadie lo tiene pendiente");
  await k.act("calidad", A.saveKnowledge, { id, version: "4", title: "X", body: "Y" }, { fails: /obsoleto/ });
  await k.act("calidad", A.saveDocMeta, meta, { fails: /obsoleto/ });
  const aj = await k.act("ajeno", A.obsoleteDoc, { id, reason: "No es mío pero intento" }, { fails: /no existe/ });
  k.check("obsoleteDoc", !aj?.ok, `alguien de otra empresa recibe «${aj.ok}» sobre un documento que no es suyo`);
  await k.act("calidad", A.reactivateDoc, { id });
  d = await get(id);
  k.check("reactivateDoc", d.status === "draft" && !d.obsoleteAt && !d.approvedAt && d.version === 4, "vuelve a borrador");

  // ── Sonar ──
  const sf: Fields = { title: "Taller de bodega", area: "Bodega", summary: "Se habló de despachos", participants: [k.users.bodega.id, k.users.ajeno.id] };
  await k.act("ventas", A.saveSonarSession, sf, { fails: /Permiso requerido/ });
  await k.act("calidad", A.saveSonarSession, { ...sf, title: "" }, { fails: /Título obligatorio/ });
  const sid = idDe(await k.act("calidad", A.saveSonarSession, sf));
  const twin = idDe(await k.act("calidad", A.saveSonarSession, sf));
  const ses = await k.db.sonarSession.findUniqueOrThrow({ where: { id: sid } });
  k.check("saveSonarSession", sid === twin && (ses.participants as string[]).join() === k.users.bodega.id && ses.facilitatorId === k.users.calidad.id, "una sola sesión y solo personas de la empresa");
  await k.act("calidad", A.saveSonarItem, { sessionId: sid, kind: "X", title: "a" }, { fails: /Tipo no válido/ });
  await k.act("ajeno", A.saveSonarItem, { sessionId: sid, kind: "ACTION", title: "a" }, { fails: /Sesión no encontrada/ });
  for (const x of SONAR_KINDS) await k.act("calidad", A.saveSonarItem, { sessionId: sid, kind: x.value, title: `Registro ${x.label}`, description: "Detalle", ownerId: k.users.bodega.id });
  await k.act("calidad", A.saveSonarItem, { sessionId: sid, kind: "ACTION", title: "Registro Acción" }, { fails: /ya quedó guardado/ });
  const items = await k.db.sonarItem.findMany({ where: { sessionId: sid } });
  k.check("saveSonarItem", items.length === SONAR_KINDS.length, "un registro de cada tipo");
  await k.act("ajeno", A.structureItem, { itemId: items[0].id, sessionId: sid }, { fails: /no encontrado/i });
  for (const it of items) {
    // Calidad no crea avisos de Radar: esos los convierte Gerencia
    const radar = ["RISK", "PROBLEM", "OPPORTUNITY"].includes(it.kind);
    if (radar) await k.act("calidad", A.structureItem, { itemId: it.id, sessionId: sid }, { fails: /No tienes permiso para crear en Radar/ });
    const who: Who = radar ? "gerente" : "calidad";
    await k.act(who, A.structureItem, { itemId: it.id, sessionId: sid });
    await k.act(who, A.structureItem, { itemId: it.id, sessionId: sid });
    const x = await k.db.sonarItem.findUniqueOrThrow({ where: { id: it.id } });
    const n = x.linkedType === "task" ? await k.db.task.count({ where: { sourceType: "sonar_item", sourceId: it.id, title: it.title, assigneeId: k.users.bodega.id } })
      : x.linkedType === "knowledge" ? await k.db.knowledgeItem.count({ where: { title: it.title, ownerId: k.users.bodega.id } })
        : await k.db.insight.count({ where: { fingerprint: `sonar:${it.id}`, responsibleUserId: k.users.bodega.id } });
    k.check("structureItem", x.status === "structured" && n === 1, `[${it.kind}] se convierte una sola vez (${x.linkedType}: ${n})`);
  }
  await k.act("calidad", A.setSessionStatus, { sessionId: sid, status: "closed" });
  await k.act("calidad", A.saveSonarItem, { sessionId: sid, kind: "ACTION", title: "Tarde" }, { fails: /está cerrada/ });
  await k.act("ajeno", A.setSessionStatus, { sessionId: sid, status: "open" }, { fails: /Sesión no encontrada/ });
  await k.act("calidad", A.setSessionStatus, { sessionId: sid, status: "open" });
  k.check("setSessionStatus", (await k.db.sonarSession.findUniqueOrThrow({ where: { id: sid } })).status === "open", "reabierta");
}
