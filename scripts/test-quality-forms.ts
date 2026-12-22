import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { CHAPTERS, DUTIES, FORMS, SUGGESTED_PROCESSES, formOf } from "@/lib/apps/quality/catalog";
import { readFields } from "@/lib/forms/read";
import { isBlock, scoreOf } from "@/lib/forms/types";
import {
  createQualityRecord, dutyStatus, loadSuggestedProcesses, overdueRecords, qualityLookups, saveProcess, setProcessActive,
  setQualityRecordStatus, signQualityRecord, updateQualityRecord, voidQualityRecord,
} from "@/lib/apps/quality/records";
import { approveKnowledgeRevision, createKnowledge, markObsolete, publishKnowledge, reactivateDocument, saveDocumentMeta, updateKnowledge } from "@/lib/apps/knowledge";
import { closeNonconformity, createNonconformity, addCorrectiveAction, saveNcAnalysis } from "@/lib/apps/quality/nc";
import { computeIndicators, goalsOf, statusOf, validateGoals } from "@/lib/apps/quality/indicators";
import { managementReviewDraft } from "@/lib/apps/quality/review";
import { NC_CARD, PLAIN, SST_CARD, USE_GROUPS, visibleGroups } from "@/lib/apps/quality/guide";
import { ANNEX_A_COUNT, enabledStandards, validateStandards } from "@/lib/apps/quality/systems";

/** SGC (ISO 9001): catálogo de formatos, puntajes, mapa de procesos, registros y aislamiento entre empresas. */
const SLUGS = ["test-qms-a", "test-qms-b"];
async function cleanup() {
  const orgs = await prisma.organization.findMany({ where: { slug: { in: SLUGS } } });
  for (const { id } of orgs) for (const m of ["qualityRecord", "knowledgeItem", "graphEdge", "task", "activity", "nonconformity", "sequence", "qualityProcess", "customer", "supplier", "employee", "domainEvent", "auditLog"] as const) await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({ where: { organizationId: id } });
  await prisma.organization.deleteMany({ where: { slug: { in: SLUGS } } });
}
const fd = (o: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) for (const x of [v].flat()) f.append(k, x);
  return f;
};

async function main() {
  await cleanup();

  // ── Catálogo ──
  assert.equal(new Set(FORMS.map((f) => f.key)).size, FORMS.length, "claves únicas");
  assert.equal(new Set(FORMS.map((f) => f.prefix)).size, FORMS.length, "prefijos únicos");
  // Guía sencilla: cada formato aparece una sola vez en los grupos por situación, con su texto para qué y cuándo
  const grouped = USE_GROUPS.flatMap((g) => g.forms);
  assert.equal(new Set(grouped).size, grouped.length, "un formato repetido en los grupos");
  assert.deepEqual([...grouped].filter((k) => k !== NC_CARD && k !== SST_CARD).sort(), FORMS.map((f) => f.key).sort(), "todos los formatos en algún grupo");
  // Sistema integrado: cada formato de una norma va en el grupo de esa norma, y los grupos se ocultan si la norma no está activa
  for (const g of USE_GROUPS) for (const k of g.forms) { const st = formOf(k)?.standard; if (st) assert.equal(g.standard, st, `${k}: en el grupo de su norma`); }
  assert.equal(ANNEX_A_COUNT, 93, "anexo A de la ISO 27001:2022 con 93 controles");
  assert.deepEqual(enabledStandards({}), ["iso9001"]);
  assert.deepEqual(enabledStandards({ qualityStandards: ["iso14001", "x", "iso9001"] }), ["iso9001", "iso14001"]);
  assert.deepEqual(validateStandards(["iso27001", "iso27001", "nada", "iso9001"]), ["iso27001"]);
  assert.ok(!visibleGroups(["iso9001"]).some((g) => g.standard), "solo ISO 9001: sin grupos de otras normas");
  assert.equal(visibleGroups(["iso9001", "iso14001", "iso45001", "iso27001", "antisoborno"]).length, USE_GROUPS.length);
  assert.ok(FORMS.filter((f) => f.sensitive).every((f) => f.standard === "antisoborno"), "solo lo de cumplimiento es reservado");
  for (const k of grouped) assert.ok(PLAIN[k]?.what && PLAIN[k]?.when, `${k}: sin texto sencillo`);
  assert.deepEqual(Object.keys(PLAIN).sort(), [...grouped].sort(), "textos sencillos sin formato");
  const chapters = new Set(CHAPTERS.map((c) => c.key));
  for (const f of FORMS) {
    assert.ok(chapters.has(f.phase), `${f.key}: capítulo válido`);
    assert.ok(f.norm && f.frequency && f.retention, `${f.key}: cita norma, frecuencia y conservación`);
    assert.ok(f.fields.some((x) => x.key === f.titleField), `${f.key}: titleField existe`);
    if (f.dateField) assert.ok(f.fields.some((x) => x.key === f.dateField && (x.type === "date" || x.type === "datetime")), `${f.key}: dateField es fecha`);
    if (f.dueField) assert.ok(f.fields.some((x) => x.key === f.dueField && x.type === "date"), `${f.key}: dueField es fecha`);
    assert.equal(new Set(f.fields.map((x) => x.key)).size, f.fields.length, `${f.key}: campos sin repetir`);
    for (const s of f.scores ?? []) for (const k of s.fields) {
      const fld = f.fields.find((x) => x.key === k);
      assert.ok(fld && fld.type === "select" && fld.options.every((o) => Number.isFinite(Number(o.value))), `${f.key}: puntaje «${s.label}» usa selects numéricos (${k})`);
    }
    for (const s of f.signatures ?? []) assert.ok(s.role && s.label, `${f.key}: firma con rol`);
    const proc = f.fields.find((x) => x.key === "process");
    if (proc) assert.ok(proc.type === "lookup" && proc.source === "process", `${f.key}: «process» es el lookup de procesos`);
    assert.ok(f.fields.some((x) => !isBlock(x)), `${f.key}: tiene campos simples`);
  }
  for (const d of DUTIES) assert.ok(formOf(d.form), `obligación ${d.form} apunta a un formato`);
  for (const k of ["contexto", "partes-interesadas", "caracterizacion", "politica", "riesgo", "brief", "liberacion", "salida-nc", "proveedor", "satisfaccion", "auditoria-programa", "auditoria-informe", "revision-direccion", "queja"])
    assert.ok(formOf(k), `existe el formato ${k}`);
  // Revisión por la dirección: todas las entradas de 9.3.2
  const rvd = formOf("revision-direccion")!;
  for (const k of ["in_a", "in_b", "in_c1", "in_c2", "in_c3", "in_c4", "in_c5", "in_c6", "in_c7", "in_d", "in_e", "in_f", "conclusion", "out_improve", "out_changes", "out_resources"]) assert.ok(rvd.fields.some((x) => x.key === k), `9.3: ${k}`);
  // Autorización de imagen: texto legal con los derechos del titular
  const aut = formOf("autorizacion-imagen")!;
  assert.ok(aut.terms?.some((t) => /Ley 1581/.test(t)) && aut.terms.some((t) => /menor/i.test(t)) && aut.terms.some((t) => /revocar/.test(t)));
  // Sin datos de un cliente concreto en las plantillas
  assert.ok(!JSON.stringify(FORMS).match(/huella|SGS|CO17/i), "plantillas genéricas");

  // ── Puntajes ──
  const rie = formOf("riesgo")!;
  const [inh, res] = rie.scores!;
  assert.deepEqual(pick(scoreOf(inh, { probability: "4", impact: "5" })), { value: 20, band: "Extremo" });
  assert.deepEqual(pick(scoreOf(inh, { probability: "2", impact: "3" })), { value: 6, band: "Moderado" });
  assert.deepEqual(pick(scoreOf(inh, { probability: "1", impact: "2" })), { value: 2, band: "Bajo" });
  assert.equal(scoreOf(res, { probability: "4", impact: "5" }), null, "sin datos residuales no hay puntaje");
  const prv = formOf("proveedor")!.scores![0];
  const all = (n: string) => Object.fromEntries(["c1", "c2", "c3", "c4", "c5", "c6", "c7"].map((k) => [k, n]));
  assert.deepEqual(pick(scoreOf(prv, all("4"))), { value: 28, band: "Aprobado" });
  assert.deepEqual(pick(scoreOf(prv, all("3"))), { value: 21, band: "Condicionado" });
  assert.deepEqual(pick(scoreOf(prv, { ...all("3"), c1: "2" })), { value: 20, band: "No aprobado" });
  const sat = formOf("satisfaccion")!.scores![0];
  assert.equal(scoreOf(sat, { a1: "4", a2: "3", a3: "4", a4: "3", a5: "4", a6: "3", general: "4" })?.band?.label, "Muy satisfecho");
  assert.equal(scoreOf(sat, { a1: "3", a2: "3" })?.band?.label, "Satisfecho", "promedio solo de lo respondido");

  // ── Empresas, procesos y catálogos ──
  const orgA = await prisma.organization.create({ data: { slug: SLUGS[0], name: "QMS A", status: "ACTIVE" } });
  const orgB = await prisma.organization.create({ data: { slug: SLUGS[1], name: "QMS B", status: "ACTIVE" } });
  const a: ExecContext = { orgId: orgA.id, db: tenantDb(orgA.id), actorId: null };
  const b: ExecContext = { orgId: orgB.id, db: tenantDb(orgB.id), actorId: null };
  assert.equal(await loadSuggestedProcesses(a), SUGGESTED_PROCESSES.length);
  assert.equal(await loadSuggestedProcesses(a), 0, "no duplica el mapa sugerido");
  const gp = (await a.db.qualityProcess.findFirst({ where: { code: "GP" } }))!;
  await assert.rejects(() => saveProcess(a, null, { code: "gp", name: "Otro", kind: "SUPPORT" }), /Ya existe/, "sigla única (sin importar mayúsculas)");
  await assert.rejects(() => saveProcess(a, null, { code: "G P", name: "X", kind: "SUPPORT" }), /sigla/);
  await assert.rejects(() => saveProcess(a, null, { code: "GX", name: "X", kind: "OTRO" }), /tipo/);
  const gt = await saveProcess(a, null, { code: "gt", name: "Gestión tecnológica", kind: "SUPPORT", owner: "Coordinador TI" });
  assert.equal(gt.code, "GT");
  const bProc = await saveProcess(b, null, { code: "GP", name: "Producción B", kind: "MISSIONAL" });
  const cust = await a.db.customer.create({ data: { organizationId: a.orgId, name: "Cliente Uno" } });
  const bCust = await b.db.customer.create({ data: { organizationId: b.orgId, name: "Cliente Ajeno" } });
  const sup = await a.db.supplier.create({ data: { organizationId: a.orgId, name: "Alquiler de luces" } });
  const lk = await qualityLookups(a);
  assert.equal(lk.process?.length, SUGGESTED_PROCESSES.length + 1);
  assert.ok(!lk.customer?.some((c) => c.value === bCust.id), "los catálogos son de la empresa");

  // ── Formulario y registros ──
  const y = new Date().getFullYear();
  const rieData = readFields(rie, fd({
    "f.process": gp.id, "f.date": `${y}-01-15`, "f.risk": "Pérdida del material grabado", "f.probability": "3", "f.impact": "5",
    "f.probability2": "2", "f.impact2": "3", "f.treatment": "Reducir", "f.followUp": `${y - 1}-12-01`,
    "f.actions.0.action": "Respaldo espejo diario", "f.actions.0.owner": "Postproducción",
  }));
  assert.throws(() => readFields(rie, fd({ "f.process": gp.id, "f.date": `${y}-01-15`, "f.risk": "X", "f.probability": "9", "f.impact": "5" })), /Probabilidad/, "valor fuera de la escala");
  const r1 = await createQualityRecord(a, "riesgo", { data: rieData });
  assert.equal(r1.code, "RIE-0001");
  assert.equal(r1.title, "Pérdida del material grabado");
  assert.equal(r1.processId, gp.id, "el registro queda clasificado por proceso");
  assert.equal((await createQualityRecord(a, "riesgo", { data: { ...rieData, risk: "Otro" } })).code, "RIE-0002", "consecutivo por formato");
  await assert.rejects(() => createQualityRecord(a, "riesgo", { data: { ...rieData, process: bProc.id } }), /tu empresa/, "no acepta procesos de otra empresa");
  const car = await createQualityRecord(a, "caracterizacion", { data: { process: gp.id, version: "1", date: `${y}-01-10`, owner: "Director", objective: "x", scope: "y" } });
  assert.equal(car.title, "GP · Gestión de producción", "el título de la caracterización es el proceso");

  const brief = await createQualityRecord(a, "brief", { data: { project: "Lanzamiento", customer: cust.id, date: `${y}-02-01`, description: "Video", canMeet: "Sí" } });
  assert.equal(brief.code, "BRF-0001");
  await assert.rejects(() => createQualityRecord(a, "brief", { data: { project: "X", customer: bCust.id, date: `${y}-02-01`, description: "x", canMeet: "Sí" } }), /tu empresa/);
  const prov = await createQualityRecord(a, "proveedor", { data: { kind: "Selección", supplier: sup.id, supplierName: "Alquiler de luces", supplies: "Luces", date: `${y}-02-01`, ...all("5"), decision: "Aprobado" } });
  assert.equal(prov.title, "Alquiler de luces");

  // Edición, cierre y anulación
  const snc = await createQualityRecord(a, "salida-nc", { data: { date: `${y}-03-01`, project: "Lanzamiento", detectedBy: "Editor", kind: "Producto: audio", description: "Ruido", treatment: "Reproceso", action: "Nueva mezcla", dueDate: `${y - 1}-03-05` } });
  assert.ok(snc.dueDate, "toma la fecha límite");
  assert.ok((await overdueRecords(a)).some((r) => r.id === snc.id), "aparece en vencidos");
  await assert.rejects(() => setQualityRecordStatus(a, r1.id, "closed"), /no se cierra/, "el riesgo no es cerrable");
  // Cerrar exige todas las firmas del formato; reabrir exige el motivo
  await assert.rejects(() => setQualityRecordStatus(a, snc.id, "closed"), /Faltan firmas/, "cerrar exige las firmas");
  await signQualityRecord(a, snc.id, fd(Object.fromEntries(formOf("salida-nc")!.signatures!.flatMap((x) => [[`sig.${x.role}`, "data:image/png;base64,iVBORw0KGgo="], [`sig.${x.role}.name`, "Firmante"]]))));
  await setQualityRecordStatus(a, snc.id, "closed");
  assert.ok(!(await overdueRecords(a)).some((r) => r.id === snc.id), "cerrado no está vencido");
  await assert.rejects(() => updateQualityRecord(a, snc.id, { data: { ...(snc.data as object) } }), /cerrado/);
  await assert.rejects(() => setQualityRecordStatus(a, snc.id, "open"), /por qué/, "reabrir exige el motivo");
  await setQualityRecordStatus(a, snc.id, "open", "Apareció otro ruido en la mezcla");
  const upd = await updateQualityRecord(a, snc.id, { data: { ...(snc.data as object), dueDate: "" } });
  assert.equal(upd.dueDate, null);
  await assert.rejects(() => voidQualityRecord(a, r1.id, "x"), /motivo/);
  await voidQualityRecord(a, r1.id, "Riesgo duplicado");
  await assert.rejects(() => updateQualityRecord(a, r1.id, { data: rieData }), /anulado/);
  assert.equal((await createQualityRecord(a, "riesgo", { data: { ...rieData, risk: "Tercero" } })).code, "RIE-0003", "el anulado conserva su consecutivo");

  // Doble clic: un envío idéntico de la misma persona no duplica
  const user = await prisma.user.findFirst({ select: { id: true } });
  if (user) {
    const ua: ExecContext = { ...a, actorId: user.id };
    const d = { topic: "Comité de calidad", date: `${y}-04-01`, notes: "Se revisaron indicadores" };
    const [x1, x2] = await Promise.all([createQualityRecord(ua, "acta", { data: d }), createQualityRecord(ua, "acta", { data: d })]);
    assert.equal(x1.id, x2.id, "doble envío simultáneo = un registro");
  }

  // Obligaciones periódicas
  await createQualityRecord(a, "revision-direccion", { data: { period: String(y - 1), date: `${y}-01-20`, conclusion: "El SGC es conveniente, adecuado y eficaz" } });
  const duties = await dutyStatus(a);
  assert.equal(duties.find((d) => d.form === "revision-direccion")?.overdue, false);
  assert.equal(duties.find((d) => d.form === "riesgo")?.overdue, false, "cuenta solo registros no anulados");
  assert.equal(duties.find((d) => d.form === "contexto")?.overdue, true, "sin registro = pendiente");

  // Procesos retirados: no aparecen en formularios nuevos, los registros se conservan
  await setProcessActive(a, gt.id, false);
  assert.ok(!(await qualityLookups(a)).process?.some((p) => p.value === gt.id));
  assert.ok((await qualityLookups(a, { all: true })).process?.some((p) => p.value === gt.id));

  // Aislamiento
  assert.equal(await b.db.qualityRecord.count(), 0, "la otra empresa no ve los registros");
  assert.equal(await b.db.qualityRecord.findUnique({ where: { id: brief.id } }), null);
  assert.equal((await b.db.qualityProcess.findMany()).length, 1);
  await assert.rejects(() => voidQualityRecord(b, brief.id, "Intento ajeno"), "no anula registros de otra empresa");
  assert.equal((await createQualityRecord(b, "brief", { data: { project: "B", date: `${y}-02-01`, description: "x", canMeet: "Sí" } })).code, "BRF-0001", "consecutivo por empresa");

  // ── Control de documentos (7.5) ──
  const doc = (title: string, extra: Record<string, unknown> = {}) => createKnowledge(a, { type: "PROCEDURE", title, body: "Paso 1", criticality: "MEDIUM", ...extra }, { allowRepeat: true });
  const d1 = await doc("Procedimiento de producción", { processId: gp.id });
  assert.equal(d1.docCode, "PR-GP-01", "código automático por tipo y proceso");
  assert.equal((await doc("Procedimiento de edición", { processId: gp.id })).docCode, "PR-GP-02");
  assert.equal((await doc("Instructivo de respaldo", { processId: gp.id, type: "INSTRUCTIVE" })).docCode, "IN-GP-01");
  assert.equal((await doc("Nota suelta")).docCode, null, "sin proceso no se codifica");
  await assert.rejects(() => doc("Otro", { docCode: "pr-gp-01" }), /ya lo usa/, "código único sin importar mayúsculas");
  await assert.rejects(() => doc("Ajeno", { processId: bProc.id }), /proceso de tu empresa/);
  const ext = await doc("NTC-ISO 9001:2015", { type: "STANDARD", origin: "EXTERNAL", issuer: "ICONTEC", externalRef: "Edición 2015", processId: gp.id });
  assert.equal(ext.docCode, null, "los externos no reciben código interno");
  assert.equal(ext.issuer, "ICONTEC");
  await publishKnowledge(a, d1.id);
  const pub = await a.db.knowledgeItem.findUniqueOrThrow({ where: { id: d1.id } });
  assert.ok(pub.reviewDue && pub.reviewDue.getTime() > Date.now() + 360 * 86_400_000, "al aprobar se programa la revisión a un año");
  await assert.rejects(() => updateKnowledge(a, d1.id, { title: pub.title, body: "Paso 1 y 2" }), /Describe el cambio/, "documento vigente: el cambio se describe");
  await updateKnowledge(a, d1.id, { title: pub.title, body: "Paso 1 y 2", changeNote: "Se agrega el paso 2" });
  assert.equal((await a.db.knowledgeItem.findUniqueOrThrow({ where: { id: d1.id } })).body, "Paso 1", "mientras la revisión está pendiente se lee la versión aprobada");
  await approveKnowledgeRevision(a, d1.id); // única persona que aprueba en esta empresa: autoaprobación auditada
  const v2 = await a.db.knowledgeVersion.findFirstOrThrow({ where: { itemId: d1.id, version: 2 } });
  assert.equal(v2.changeNote, "Se agrega el paso 2");
  await saveDocumentMeta(a, d1.id, { docCode: "PR-GP-10", processId: gp.id, reviewDue: `${y + 1}-06-30` });
  assert.equal((await a.db.knowledgeItem.findUniqueOrThrow({ where: { id: d1.id } })).docCode, "PR-GP-10");
  await assert.rejects(() => markObsolete(a, d1.id, "x"), /obsoleto/);
  assert.equal(await markObsolete(a, d1.id, "Reemplazado por PR-GP-11"), true);
  await assert.rejects(() => updateKnowledge(a, d1.id, { title: "x", body: "y", changeNote: "z" }), /obsoleto/);
  await assert.rejects(() => publishKnowledge(a, d1.id), /obsoleto/);
  assert.equal(await reactivateDocument(a, d1.id), true);
  assert.equal((await a.db.knowledgeItem.findUniqueOrThrow({ where: { id: d1.id } })).status, "draft");
  assert.equal(await b.db.knowledgeItem.count(), 0, "documentos aislados por empresa");

  // ── No conformidades completas (10.2) ──
  await assert.rejects(() => createNonconformity(a, { title: "x", origin: "Inventado" }), /Origen/);
  await assert.rejects(() => createNonconformity(a, { title: "x", processId: bProc.id }), /proceso de tu empresa/);
  await assert.rejects(() => createNonconformity(a, { title: "x", kind: "OTRA" }), /Tipo/);
  const nc = await createNonconformity(a, { title: "Audio con ruido entregado", origin: "Entregable con fallas", processId: gp.id, sourceRef: snc.code, detectedAt: `${y}-03-01`, correction: "Se reemplazó el archivo" });
  assert.equal(nc.kind, "CORRECTIVE");
  assert.equal(nc.sourceRef, snc.code);
  const due = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const act = await addCorrectiveAction(a, nc.id, { title: "Revisión de audio con audífonos", dueDate: due });
  await a.db.task.update({ where: { id: act.id }, data: { status: "DONE", completedAt: new Date() } });
  await assert.rejects(() => closeNonconformity(a, nc.id, "Diez entregas sin ruido"), /causa raíz/);
  await saveNcAnalysis(a, nc.id, { whys: ["No se escuchó con audífonos"], causes: { method: "Sin lista de revisión de audio" }, rootCause: "La liberación no incluía revisión de audio" });
  assert.equal(await closeNonconformity(a, nc.id, "Diez entregas sin ruido"), true);
  const imp = await createNonconformity(a, { title: "Plantillas de proyecto", kind: "IMPROVEMENT", origin: "Lo vio el mismo equipo" });
  const act2 = await addCorrectiveAction(a, imp.id, { title: "Crear plantillas", dueDate: due });
  await a.db.task.update({ where: { id: act2.id }, data: { status: "DONE", completedAt: new Date() } });
  assert.equal(await closeNonconformity(a, imp.id, "Plantillas en uso por el equipo"), true, "la mejora no exige causa raíz");

  // ── Indicadores (9.1) ──
  const today = new Date().toISOString().slice(0, 10);
  for (const v of ["4", "4", "2"]) await createQualityRecord(a, "satisfaccion", { data: { contact: `C${v}${Math.random()}`, date: today, a1: v, a2: v, general: v } });
  await createQualityRecord(a, "produccion", { data: { project: "P1", date: today, plannedDays: 10, realDays: 8 } });
  await createQualityRecord(a, "produccion", { data: { project: "P2", date: today, plannedDays: 5, realDays: 7 } });
  await createQualityRecord(a, "liberacion", { data: { project: "P1", date: today, reviewer: "", result: "Aprobado para entrega" } });
  await createQualityRecord(a, "formacion", { data: { course: "Audio", date: today, efficacy: "Eficaz" } });
  const old = new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 10);
  await createQualityRecord(a, "queja", { data: { contact: "Q1", date: old, kind: "Reclamo", description: "Demora", answerDate: old } });
  await createQualityRecord(a, "queja", { data: { contact: "Q2", date: old, kind: "Queja", description: "Sin respuesta" } });
  await createQualityRecord(a, "auditoria-programa", { data: { year: String(y), date: today, owner: "Calidad", objectives: "x", processes: [{ process: "GP", state: "Realizada" }, { process: "GC", state: "Programada" }, { process: "GA", state: "Cancelada" }] } });
  assert.equal((await computeIndicators(a)).find((i) => i.key === "risks_high")!.value, 0, "residual 6 manda sobre inherente 15");
  await createQualityRecord(a, "riesgo", { data: { process: gp.id, date: today, risk: "Daño de cámara en rodaje", probability: "4", impact: "4" } });
  const ind = new Map((await computeIndicators(a)).map((i) => [i.key, i]));
  assert.equal(ind.get("satisfaction")!.value, 66.7, "2 de 3 encuestas satisfechas");
  assert.equal(ind.get("on_time")!.value, 50);
  assert.equal(ind.get("first_pass")!.value, 100);
  assert.equal(ind.get("training_ok")!.value, 100);
  assert.equal(ind.get("complaints_on_time")!.value, 50, "una respondida a tiempo, otra vencida sin respuesta");
  assert.equal(ind.get("suppliers_ok")!.value, 100);
  assert.equal(ind.get("audit_program")!.value, 50, "los cancelados no cuentan");
  assert.equal(ind.get("nc_effective")!.value, 100);
  assert.equal(ind.get("actions_on_time")!.value, null, "aún no vence ninguna acción");
  assert.equal(ind.get("risks_high")!.value, 1, "sin residual cuenta el inherente (16)");
  assert.equal(ind.get("satisfaction")!.status, "bad");
  assert.equal(ind.get("satisfaction")!.months.at(-1), 66.7, "valor del mes actual");
  assert.equal(statusOf({ better: "up", unit: "%" }, 90, 85), "warn");
  assert.equal(statusOf({ better: "down", unit: "#" }, 2, 2), "ok");
  assert.equal(goalsOf({ qualityGoals: { satisfaction: 80 } }).satisfaction, 80);
  assert.equal(goalsOf({}).on_time, 90);
  assert.throws(() => validateGoals({ satisfaction: "120" }), /Meta no válida/);
  assert.deepEqual(validateGoals({ satisfaction: "85,5", on_time: "" }), { satisfaction: 85.5 });
  assert.equal((await computeIndicators({ db: a.db, org: { settings: { qualityGoals: { satisfaction: 60 } } } })).find((i) => i.key === "satisfaction")!.status, "ok", "usa la meta de la empresa");
  // Sistema integrado: las metas de otras normas solo aparecen con la norma activa y se calculan con sus formatos
  assert.ok(!(await computeIndicators(a)).some((i) => i.key === "waste_recovered"), "sin ISO 14001 no aparece la meta de residuos");
  assert.ok((await computeIndicators(a)).some((i) => i.key === "legal_ok"), "la matriz legal es común");
  await createQualityRecord(a, "residuos", { data: { month: "Mes", date: today, items: [{ kind: "Aprovechable (blanca)", kg: "30" }, { kind: "Orgánico (verde)", kg: "10" }, { kind: "No aprovechable (negra)", kg: "60" }, { kind: "Peligroso (RESPEL)", kg: "" }] } });
  await createQualityRecord(a, "consulta-titular", { data: { holder: "T1", received: old, kind: "Consulta (qué datos tienen)", request: "x", deadline: old, answered: old } });
  await createQualityRecord(a, "consulta-titular", { data: { holder: "T2", received: old, kind: "Reclamo: borrar los datos", request: "x", deadline: old } });
  await createQualityRecord(a, "consulta-titular", { data: { holder: "T3", received: today, kind: "Reclamo: borrar los datos", request: "x", deadline: `${y + 1}-01-31` } });
  await createQualityRecord(a, "requisitos-legales", { data: { period: String(y), date: today, items: [{ norm: "Ley 1581", ok: "Sí" }, { norm: "Decreto 1072", ok: "Parcial" }, { norm: "Res. 2184", ok: "Sí" }, { norm: "Vacío" }] } });
  const ddOld = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
  await createQualityRecord(a, "debida-diligencia", { data: { name: "Proveedor A", date: ddOld, kind: "Proveedor o contratista", id: "900", pep: "No", risk: "Bajo", decision: "Vincular" } });
  await createQualityRecord(a, "debida-diligencia", { data: { name: "Proveedor A", date: today, kind: "Proveedor o contratista", id: "900", pep: "No", risk: "Bajo", decision: "Vincular" } });
  await createQualityRecord(a, "debida-diligencia", { data: { name: "Cliente B", date: ddOld, kind: "Cliente", id: "800", pep: "No", risk: "Medio", decision: "Vincular" } });
  const allStd = { qualityStandards: ["iso14001", "iso45001", "iso27001", "antisoborno"] };
  const sys = new Map((await computeIndicators({ db: a.db, org: { settings: allStd } })).map((i) => [i.key, i]));
  assert.equal(sys.get("waste_recovered")!.value, 40, "40 de 100 kg aprovechables u orgánicos");
  assert.equal(sys.get("data_requests_on_time")!.value, 50, "una a tiempo, una vencida sin respuesta, otra aún en plazo");
  assert.equal(sys.get("legal_ok")!.value, 66.7, "2 de 3 requisitos evaluados (parcial no cuenta)");
  assert.equal(sys.get("dd_current")!.value, 50, "por contraparte cuenta la última revisión: A al día, B vencida");
  assert.equal(sys.get("security_incidents")!.n, 0);

  // ── Revisión por la dirección prellenada (9.3.2) ──
  const draft = await managementReviewDraft(a);
  assert.match(draft.in_a, /RVD-0001/, "acciones de la revisión anterior");
  assert.match(draft.in_c1, /Clientes contentos: 66,7 %/);
  assert.match(draft.in_c1, /Queja: 1 · Reclamo: 1|Reclamo: 1 · Queja: 1/);
  assert.match(draft.in_c4, /No conformidades registradas: 2 \(1 de mejora\)/);
  assert.match(draft.in_c6, /Auditorías hechas según lo planeado: 50 %/);
  assert.match(draft.in_e, /Riesgos vigentes: 3 · Moderado: 2 · Extremo: 1/);
  for (const k of ["in_a", "in_b", "in_c1", "in_c2", "in_c3", "in_c4", "in_c5", "in_c6", "in_c7", "in_d", "in_e", "in_f"]) assert.ok(draft[k] && rvd.fields.some((f) => f.key === k), `borrador llena ${k}`);
  assert.ok(!(await managementReviewDraft(b)).in_c1.includes("66,7"), "el borrador usa solo datos de la empresa");

  console.log(`✓ SGC ISO 9001: ${FORMS.length} formatos en ${CHAPTERS.length} capítulos, puntajes, procesos, registros, documentos, no conformidades, indicadores, revisión por la dirección y aislamiento`);
}

function pick(s: ReturnType<typeof scoreOf>) {
  return s ? { value: s.value, band: s.band?.label } : null;
}

main().then(cleanup).catch(async (e) => { console.error(e); await cleanup(); process.exit(1); }).finally(() => prisma.$disconnect());
