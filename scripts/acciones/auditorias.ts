import { AUDIT_CLAUSES } from "@/lib/apps/quality/audit-clauses";
import { loadSuggestedProcesses } from "@/lib/apps/quality/records";
import { coDay, coMonth, coYear } from "@/lib/apps/sst/dates";
import { firma } from "./calidad";
import { type Kit, load, pdf, plus } from "./kit";

export async function run(k: Kit) {
  const A = await load("app/(app)/quality/auditorias/actions.ts");
  await loadSuggestedProcesses(k.sys);
  const [p1, p2] = await k.db.qualityProcess.findMany({ orderBy: { position: "asc" }, take: 2 });
  const year = coYear(), month = String(coMonth() + 1), today = coDay();
  const audit = (id: string) => k.db.qualityAudit.findUniqueOrThrow({ where: { id } });

  // ── Programa ──
  const prog = { year: String(year), objectives: "Comprobar el sistema", scope: "Todos los procesos", criteria: "Norma y procedimientos", risks: "Poco tiempo", standard: ["iso9001"] };
  await k.act("ventas", A.saveProgramAction, prog, { fails: /Permiso requerido/ });
  await k.act("calidad", A.saveProgramAction, { ...prog, year: "1800" }, { fails: /Año no válido/ });
  await k.act("calidad", A.saveProgramAction, prog);
  await k.act("calidad", A.saveProgramAction, { ...prog, objectives: "Comprobar y mejorar" });
  const program = await k.db.qualityAuditProgram.findFirstOrThrow({ where: { year } });
  k.check("saveProgramAction", program.objectives === "Comprobar y mejorar" && program.risks === "Poco tiempo" && (await k.db.qualityAuditProgram.count()) === 1, "un solo programa por año, con todos sus datos");
  const plan = { programId: program.id, processId: p1.id, area: "", title: "", standard: ["iso9001"], plannedMonth: month };
  await k.act("calidad", A.addAuditAction, { ...plan, processId: "", area: "" }, { fails: /proceso o escribe el área/ });
  await k.act("calidad", A.addAuditAction, { ...plan, plannedMonth: "13" }, { fails: /mes planeado/ });
  await k.act("calidad", A.addAuditAction, { ...plan, standard: ["iso14001"] }, { fails: /no cubre/ });
  await k.act("ajeno", A.addAuditAction, plan, { fails: /no encontrado/i });
  await k.act("calidad", A.addAuditAction, plan);
  await k.act("calidad", A.addAuditAction, { ...plan, processId: "", area: "Bodega norte", title: "Recorrido de bodega" });
  const [a1, a2] = await k.db.qualityAudit.findMany({ orderBy: { code: "asc" } });
  k.check("addAuditAction", a1.code === `AUD-${year}-01` && a2.code === `AUD-${year}-02` && a1.processId === p1.id && a1.status === "planned" && a2.title === "Recorrido de bodega", "dos auditorías planeadas con consecutivo");

  // ── Auditores ──
  const lead = { id: "", name: "Raso Auditor", kind: "internal", userId: k.users.raso.id, employeeId: k.emp.raso.id, email: "raso@ejemplo.local", company: "", competence: "Curso de auditor", standard: ["iso9001"], ownProcessId: [p2.id] };
  await k.act("calidad", A.saveAuditorAction, { ...lead, name: "" }, { fails: /nombre del auditor/ });
  await k.act("calidad", A.saveAuditorAction, { ...lead, standard: [] }, { fails: /al menos una norma/ });
  await k.act("calidad", A.saveAuditorAction, { ...lead, userId: k.users.ajeno.id }, { fails: /usuario activo de tu empresa/ });
  await k.act("calidad", A.saveAuditorAction, lead);
  await k.act("calidad", A.saveAuditorAction, { ...lead, name: "Repetido" }, { fails: /ya está registrado/ });
  await k.act("calidad", A.saveAuditorAction, { ...lead, name: "Externa Pérez", kind: "external", userId: "", employeeId: "", company: "Auditores SAS", ownProcessId: [] });
  await k.act("calidad", A.saveAuditorAction, { ...lead, name: "Del proceso", userId: "", employeeId: "", ownProcessId: [p1.id] });
  const au = async (name: string) => k.db.qualityAuditor.findFirstOrThrow({ where: { name } });
  const [raso, ext, own] = [await au("Raso Auditor"), await au("Externa Pérez"), await au("Del proceso")];
  await k.act("calidad", A.saveAuditorAction, { ...lead, id: raso.id, competence: "Curso y 3 auditorías" });
  const r2 = await k.db.qualityAuditor.findUniqueOrThrow({ where: { id: raso.id } });
  k.check("saveAuditorAction", r2.competence === "Curso y 3 auditorías" && r2.userId === k.users.raso.id && ext.company === "Auditores SAS" && r2.active, "auditor editado sin perder datos");
  await k.act("ajeno", A.toggleAuditorAction, { id: own.id, active: "0" }, { fails: /no encontrado/i });
  await k.act("calidad", A.toggleAuditorAction, { id: ext.id, active: "0" });
  k.check("toggleAuditorAction", !(await k.db.qualityAuditor.findUniqueOrThrow({ where: { id: ext.id } })).active, "auditor desactivado");

  // ── Plan ──
  const clauses = AUDIT_CLAUSES.filter((c) => c.standard === "iso9001").slice(0, 3);
  const pl = { id: a1.id, startDate: today, endDate: today, plannedMonth: month, objective: "Ver el proceso", scope: "Todo", criteria: "Norma", leadAuditorId: raso.id, teamId: [] as string[], auditees: "Líder del proceso", openingAt: `${today}T08:00`, closingAt: `${today}T16:00`, clause: clauses.slice(0, 2).map((c) => c.key) };
  await k.act("raso", A.savePlanAction, pl, { fails: /Permiso requerido/ });
  await k.act("ajeno", A.savePlanAction, pl, { fails: /no encontrada/ });
  await k.act("calidad", A.savePlanAction, { ...pl, leadAuditorId: own.id }, { fails: /no puede auditarlo/ });
  await k.act("calidad", A.savePlanAction, { ...pl, teamId: [ext.id] }, { fails: /desactivado/ });
  await k.act("calidad", A.savePlanAction, { ...pl, endDate: plus(-9) }, { fails: /antes del inicio/ });
  await k.act("calidad", A.savePlanAction, { ...pl, startDate: `${year + 1}-02-01`, endDate: "" }, { fails: /elige una fecha de ese año/ });
  await k.act("raso", A.recordResultAction, { auditId: a1.id, itemId: "x", result: "C" }, { fails: /Solo Calidad o los auditores/ });
  await k.act("calidad", A.toggleAuditorAction, { id: ext.id, active: "1" });
  await k.act("calidad", A.savePlanAction, { ...pl, teamId: [ext.id] });
  const pa = await audit(a1.id);
  const items = () => k.db.qualityAuditItem.findMany({ where: { auditId: a1.id }, orderBy: { position: "asc" } });
  let list = await items();
  k.check("savePlanAction", pa.status === "scheduled" && pa.leadAuditorId === raso.id && (pa.teamIds as string[])[0] === ext.id && !!pa.openingAt && list.length === clauses.slice(0, 2).flatMap((c) => c.questions).length, "queda con plan y sus preguntas guía");
  k.check("savePlanAction", await k.db.notification.count({ where: { userId: k.users.raso.id, link: `/quality/auditorias/${a1.id}` } }) === 1, "avisa al auditor");
  await k.act("calidad", A.savePlanAction, { ...pl, teamId: [ext.id], clause: [clauses[0].key, clauses[2].key] });
  list = await items();
  k.check("savePlanAction", list.length === [clauses[0], clauses[2]].flatMap((c) => c.questions).length && list.every((i) => [clauses[0].key, clauses[2].key].includes(i.clauseKey!)), "cambiar numerales ajusta la lista sin repetir preguntas");

  // ── Lista de verificación: la llena el auditor, que no tiene permisos de Calidad ──
  await k.act("ventas", A.itemAction, { auditId: a1.id, op: "add", question: "¿Intruso?" }, { fails: /Solo Calidad o los auditores/ });
  await k.act("raso", A.itemAction, { auditId: a1.id, op: "add", question: "", clauseKey: "" }, { fails: /Escribe la pregunta/ });
  await k.act("raso", A.itemAction, { auditId: a1.id, op: "add", question: "¿Está ordenado?", clauseKey: clauses[0].key });
  await k.act("raso", A.itemAction, { auditId: a1.id, op: "add", question: "¿Sobra?", clauseKey: "" });
  const it = async (q: string) => k.db.qualityAuditItem.findFirstOrThrow({ where: { auditId: a1.id, question: q } });
  await k.act("raso", A.itemAction, { auditId: a1.id, itemId: (await it("¿Está ordenado?")).id, op: "edit", question: "¿Está ordenado y limpio?" });
  await k.act("raso", A.itemAction, { auditId: a1.id, itemId: (await it("¿Sobra?")).id, op: "remove" });
  await k.act("calidad", A.itemAction, { auditId: a2.id, itemId: list[0].id, op: "remove" }, { fails: /no encontrada/ });
  k.check("itemAction", (await k.db.qualityAuditItem.count({ where: { auditId: a1.id } })) === list.length + 1 && !!(await it("¿Está ordenado y limpio?")), "agregar, editar y quitar preguntas");
  list = await items();
  const res = (itemId: string, o: object) => ({ auditId: a1.id, itemId, result: "C", evidence: "", severity: "", ...o });
  await k.act("raso", A.recordResultAction, res(list[0].id, { result: "" }), { fails: /Elige el resultado/ });
  await k.act("raso", A.recordResultAction, res(list[0].id, { result: "NC", severity: "major" }), { fails: /evidencia/ });
  await k.act("raso", A.recordResultAction, res(list[0].id, { result: "NC", evidence: "Sin registros" }), { fails: /mayor o menor/ });
  await k.act("raso", A.recordResultAction, res(list[0].id, { result: "NC", evidence: "Sin registros de octubre", severity: "major", files: [pdf("evidencia.pdf")] }));
  const i0 = await k.db.qualityAuditItem.findUniqueOrThrow({ where: { id: list[0].id } }), f0 = await k.db.qualityAuditFinding.findFirstOrThrow({ where: { itemId: list[0].id } });
  k.check("recordResultAction", i0.result === "NC" && (i0.fileIds as string[]).length === 1 && i0.checkedById === k.users.raso.id && f0.severity === "major" && f0.evidence === "Sin registros de octubre" && (await audit(a1.id)).status === "in_progress", "resultado con soporte, hallazgo y auditoría en ejecución");
  await k.act("raso", A.recordResultAction, res(list[1].id, { result: "OBS", evidence: "Se demora el archivo" }));
  await k.act("raso", A.recordResultAction, res(list[1].id, { result: "C" }));
  k.check("recordResultAction", !(await k.db.qualityAuditFinding.count({ where: { itemId: list[1].id } })), "si pasa a conforme, el hallazgo se quita");
  await k.act("raso", A.recordResultAction, res(list[1].id, { result: "OM", evidence: "Podría ser digital" }));
  await k.act("raso", A.itemAction, { auditId: a1.id, itemId: list[1].id, op: "remove" }, { fails: /ya tiene resultado/ });
  await k.act("calidad", A.cancelAuditAction, { id: a1.id, reason: "Ya no se hace" }, { fails: /ya tiene preguntas calificadas/ });

  // ── Hallazgos ──
  const fi = { auditId: a1.id, op: "add", kind: "NC", severity: "minor", clauseKey: clauses[0].key, description: "Extintor sin fecha", evidence: "Pasillo 2" };
  await k.act("raso", A.findingAction, { ...fi, description: "" }, { fails: /Describe el hallazgo/ });
  await k.act("raso", A.findingAction, { ...fi, severity: "" }, { fails: /mayor o menor/ });
  await k.act("raso", A.findingAction, fi);
  await k.act("raso", A.findingAction, { ...fi, kind: "OBS", severity: "", description: "Para quitar" });
  const fd = (d: string) => k.db.qualityAuditFinding.findFirstOrThrow({ where: { auditId: a1.id, description: d } });
  await k.act("raso", A.findingAction, { auditId: a1.id, findingId: (await fd("Para quitar")).id, op: "remove" });
  await k.act("raso", A.findingAction, { auditId: a1.id, findingId: f0.id, op: "remove" }, { fails: /sale de una pregunta/ });
  await k.act("raso", A.findingAction, { auditId: a1.id, findingId: (await fd("Extintor sin fecha")).id, op: "edit", description: "Extintor sin fecha de recarga", severity: "minor" });
  const ext1 = await fd("Extintor sin fecha de recarga");
  k.check("findingAction", ext1.severity === "minor" && ext1.evidence === "Pasillo 2" && !(await k.db.qualityAuditFinding.count({ where: { description: "Para quitar" } })), "editar conserva la evidencia y quitar borra solo ese");
  await k.act("ventas", A.findingAction, { auditId: a1.id, findingId: ext1.id, op: "nc" }, { fails: /Solo Calidad o los auditores/ });
  await k.act("calidad", A.findingAction, { auditId: a1.id, findingId: ext1.id, op: "nc" });
  await k.act("calidad", A.findingAction, { auditId: a1.id, findingId: ext1.id, op: "nc" });
  const ncs = () => k.db.nonconformity.findMany({ where: { sourceRef: a1.code } });
  k.check("findingAction", (await ncs()).length === 1 && (await ncs())[0].severity === "MEDIUM" && (await ncs())[0].processId === p1.id, "abre un solo problema aunque se pulse dos veces");
  await k.act("raso", A.findingAction, { auditId: a1.id, findingId: ext1.id, op: "edit", description: "Otro" }, { fails: /ya abrió un problema/ });
  const om = await k.db.qualityAuditFinding.findFirstOrThrow({ where: { itemId: list[1].id } });
  await k.act("calidad", A.findingAction, { auditId: a1.id, findingId: om.id, op: "task", title: "Digitalizar archivo", assigneeId: k.users.bodega.id, dueDate: plus(20) });
  await k.act("calidad", A.findingAction, { auditId: a1.id, findingId: om.id, op: "task", title: "Digitalizar archivo", assigneeId: k.users.bodega.id, dueDate: plus(20) }, { fails: /ya tiene su tarea/ });
  const tk = await k.db.task.findMany({ where: { sourceType: "quality_audit", sourceId: a1.id } });
  k.check("findingAction", tk.length === 1 && tk[0].assigneeId === k.users.bodega.id, "una tarea para la mejora");

  // ── Informe, firmas y cierre ──
  await k.act("raso", A.closeAuditAction, { id: a1.id }, { fails: /Falta para cerrar/ });
  for (const i of list.slice(2)) await k.act("raso", A.recordResultAction, res(i.id, { result: i === list[2] ? "C" : "NA" }));
  const rep = { id: a1.id, openingAt: `${today}T08:05`, closingAt: `${today}T16:10`, openingNotes: "Se presentó el equipo", closingNotes: "Se leyeron los hallazgos", summary: "Buen proceso", strengths: "Orden", conclusions: "Conforme con salvedades" };
  await k.act("ventas", A.saveReportAction, rep, { fails: /Solo Calidad o los auditores/ });
  await k.act("raso", A.saveReportAction, rep);
  const ra = await audit(a1.id);
  k.check("saveReportAction", ra.summary === "Buen proceso" && ra.strengths === "Orden" && ra.openingAt?.toISOString() === `${today}T13:05:00.000Z` && ra.objective === "Ver el proceso", "informe completo sin borrar el plan");
  await k.act("raso", A.signAuditAction, { id: a1.id }, { fails: /Dibuja la firma/ });
  await k.act("raso", A.signAuditAction, { id: a1.id, ...firma("lider", "Raso Auditor") });
  await k.act("raso", A.signAuditAction, { id: a1.id, ...firma("lider", "Otro") }, { fails: /ya firmó/ });
  await k.act("calidad", A.signAuditAction, { id: a1.id, ...firma("auditado", "Líder del proceso") });
  k.check("signAuditAction", ((await audit(a1.id)).signatures as unknown[]).length === 2, "las dos firmas quedan");
  await k.act("calidad", A.evaluateAuditorAction, { auditId: a1.id, auditorId: raso.id, rating: "5" }, { fails: /cuando la auditoría está cerrada/ });
  await k.act("raso2", A.closeAuditAction, { id: a1.id }, { fails: /Solo Calidad o los auditores/ });
  await k.act("raso", A.closeAuditAction, { id: a1.id });
  const ca = await audit(a1.id), fin = await ncs();
  k.check("closeAuditAction", ca.status === "closed" && !!ca.closedAt && fin.length === 2 && fin.some((n) => n.severity === "HIGH") && fin.every((n) => n.origin === "Auditoría interna"), `cerrada con ${fin.length} problemas (deben ser 2)`);
  await k.act("raso", A.closeAuditAction, { id: a1.id });
  k.check("closeAuditAction", (await ncs()).length === 2, "cerrar dos veces no duplica problemas");
  await k.act("raso", A.recordResultAction, res(list[0].id, { result: "C" }), { fails: /cerrada/ });
  await k.act("calidad", A.savePlanAction, pl, { fails: /cerrada/ });
  await k.act("raso", A.evaluateAuditorAction, { auditId: a1.id, auditorId: raso.id, rating: "5" }, { fails: /Permiso requerido/ });
  await k.act("calidad", A.evaluateAuditorAction, { auditId: a1.id, auditorId: own.id, rating: "5" }, { fails: /no participó/ });
  await k.act("calidad", A.evaluateAuditorAction, { auditId: a1.id, auditorId: raso.id, rating: "9" }, { fails: /1 a 5/ });
  await k.act("calidad", A.evaluateAuditorAction, { auditId: a1.id, auditorId: raso.id, rating: "3", comments: "Bien" });
  await k.act("calidad", A.evaluateAuditorAction, { auditId: a1.id, auditorId: raso.id, rating: "4", comments: "Muy bien" });
  const ev = await k.db.qualityAuditEvaluation.findMany({ where: { auditId: a1.id } });
  k.check("evaluateAuditorAction", ev.length === 1 && ev[0].rating === 4, "una evaluación por auditor, la última");

  // ── Cancelar ──
  await k.act("calidad", A.cancelAuditAction, { id: a2.id, reason: "" }, { fails: /por qué se cancela/ });
  await k.act("ajeno", A.cancelAuditAction, { id: a2.id, reason: "No es mía" }, { fails: /no encontrada/ });
  await k.act("calidad", A.cancelAuditAction, { id: a2.id, reason: "Se aplaza al otro año" });
  const c2 = await audit(a2.id);
  k.check("cancelAuditAction", c2.status === "canceled" && c2.cancelReason === "Se aplaza al otro año", "cancelada con motivo");
  await k.act("calidad", A.savePlanAction, { ...pl, id: a2.id }, { fails: /cancelada/ });
}
