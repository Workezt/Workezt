import { type Fields, type Kit, load, plus } from "./kit";

export async function run(k: Kit) {
  const A = await load("app/(app)/appraisals/actions.ts"), db = k.db, period = `P-${plus(0).slice(0, 7)}`;
  const base = { managerUserId: "", surveyId: "", periodLabel: period, deadline: plus(15) };
  const of = (employeeId: string) => db.appraisal.findFirstOrThrow({ where: { employeeId }, orderBy: { createdAt: "desc" } });

  // ── Evaluación individual ──
  await k.act("rrhh", A.newAppraisal, { ...base, employeeId: k.emp.raso.id, managerUserId: k.users.produccion.id });
  await k.act("rrhh", A.newAppraisal, { ...base, employeeId: k.emp.raso.id }, { fails: /ya tiene una evaluación abierta/ });
  await k.act("rrhh", A.newAppraisal, { ...base, employeeId: k.emp.raso2.id, deadline: "" }, { fails: /Fecha límite/ });
  await k.act("rrhh", A.newAppraisal, { ...base, employeeId: k.emp.raso2.id, managerUserId: k.users.raso2.id }, { fails: /sí mismo/ });
  await k.act("rrhh", A.newAppraisal, { ...base, employeeId: k.emp.raso2.id, managerUserId: k.users.ajeno.id }, { fails: /no pertenece/ });
  await k.act("raso", A.newAppraisal, { ...base, employeeId: k.emp.raso2.id }, { fails: /Permiso requerido/ });
  await k.act("ajeno", A.newAppraisal, { ...base, employeeId: k.emp.raso.id }, { fails: /no encontrado/ });
  const a = await of(k.emp.raso.id);
  k.check("newAppraisal", a.status === "pending" && a.managerUserId === k.users.produccion.id && a.surveyId, "pendiente, con evaluador y plantilla");
  const questions = (await db.survey.findUniqueOrThrow({ where: { id: a.surveyId! }, include: { questions: true } })).questions;
  const answers = (v: string): Fields => Object.fromEntries(questions.map((q) => [`q_${q.id}`, q.kind === "scale" ? v : q.kind === "single" || q.kind === "multiple" ? (q.options as string[])[0] : "Buen trabajo"]));

  // ── Cambiar evaluador, llenar y finalizar ──
  await k.act("rrhh", A.reassign, { id: a.id, managerUserId: k.users.raso.id }, { fails: /sí mismo/ });
  await k.act("rrhh", A.reassign, { id: a.id, managerUserId: k.users.ajeno.id }, { fails: /usuario activo/ });
  await k.act("rrhh", A.reassign, { id: a.id, managerUserId: k.users.gerente.id });
  k.check("reassign", (await of(k.emp.raso.id)).managerUserId === k.users.gerente.id, "nuevo evaluador");
  const first = questions.find((q) => q.required)!;
  await k.act("raso", A.submitForm, { id: a.id, role: "self", ...answers("4"), [`q_${first.id}`]: "" }, { fails: /Responde/ });
  k.check("submitForm", !(await of(k.emp.raso.id)).selfDoneAt, "si falta una respuesta no queda enviada");
  await k.act("raso2", A.submitForm, { id: a.id, role: "self", ...answers("4") }, { fails: /Solo el colaborador/ });
  await k.act("raso", A.submitForm, { id: a.id, role: "manager", ...answers("5") }, { fails: /tu propia evaluación/ });
  await k.act("gerente", A.finalize, { id: a.id, finalRating: "4", managerNote: "" }, { fails: /Primero llena/ });
  await k.act("raso", A.submitForm, { id: a.id, role: "self", ...answers("4") });
  await k.act("raso", A.submitForm, { id: a.id, role: "self", ...answers("2") }, { fails: /ya fue enviada/ });
  await k.act("produccion", A.submitForm, { id: a.id, role: "manager", ...answers("3") }, { fails: /Solo el evaluador/ });
  await k.act("gerente", A.submitForm, { id: a.id, role: "manager", ...answers("3") });
  k.check("submitForm", (await db.surveyResponse.count({ where: { appraisalId: a.id } })) === 2 && (await of(k.emp.raso.id)).status === "in_progress", "dos respuestas, en curso");
  await k.act("rrhh", A.reassign, { id: a.id, managerUserId: k.users.produccion.id }, { fails: /ya envió/ });
  await k.act("gerente", A.finalize, { id: a.id, finalRating: "9", managerNote: "" }, { fails: /1 a 5/ });
  await k.act("raso", A.finalize, { id: a.id, finalRating: "5" }, { fails: /Solo el evaluador/ });
  await k.act("gerente", A.finalize, { id: a.id, finalRating: "4", managerNote: "Sigue así" });
  await k.act("gerente", A.finalize, { id: a.id, finalRating: "1" }, { fails: /ya está cerrada/ });
  await k.act("raso", A.employeeNote, { id: a.id, note: "Gracias" });
  await k.act("raso2", A.employeeNote, { id: a.id, note: "Metiche" }, { fails: /Solo el colaborador/ });
  const done = await of(k.emp.raso.id);
  k.check("finalize", done.status === "done" && done.finalRating === 4 && done.managerNote === "Sigue así" && done.employeeNote === "Gracias", "finalizada con nota y comentario");
  await k.act("rrhh", A.cancel, { id: a.id }, { fails: /no se cancela/ });

  // ── Cancelar y campaña ──
  await k.act("rrhh", A.newAppraisal, { ...base, employeeId: k.emp.raso2.id });
  const b = await of(k.emp.raso2.id);
  k.check("newAppraisal", b.managerUserId === k.users.dueno.id, "sin elegir evaluador, su jefe");
  await k.act("ajeno", A.cancel, { id: b.id }, { fails: /no encontrad/i });
  await k.act("rrhh", A.cancel, { id: b.id });
  k.check("cancel", (await of(k.emp.raso2.id)).status === "cancelled", "cancelada");
  const cam = { periodLabel: period, departmentId: k.area.id, surveyId: a.surveyId, deadline: plus(20) };
  await k.act("rrhh", A.campaign, { ...cam, periodLabel: "" }, { fails: /periodo/ });
  await k.act("rrhh", A.campaign, { ...cam, surveyId: "no-existe" }, { fails: /Plantilla/ });
  const r = await k.act("rrhh", A.campaign, cam);
  const opened = await db.appraisal.count({ where: { periodLabel: period, status: "pending" } });
  k.check("campaign", opened > 5 && r.ok?.startsWith(`${opened} `) && /Dueno Prueba \(no tiene jefe/.test(r.ok) && /Raso Prueba \(ya fue evaluado/.test(r.ok), `campaña: ${r.ok}`);
  await k.act("rrhh", A.campaign, cam);
  k.check("campaign", (await db.appraisal.count({ where: { periodLabel: period, status: "pending" } })) === opened, "lanzarla dos veces no repite");

  // ── Objetivos ──
  const goal = (title: string) => db.appraisalGoal.findFirstOrThrow({ where: { title } });
  await k.act("rrhh", A.newGoal, { employeeId: k.emp.raso.id, title: "Reducir mermas", description: "Menos de 2 %", deadline: plus(60) });
  await k.act("rrhh", A.newGoal, { employeeId: k.emp.raso.id, title: "Curso", deadline: "", appraisalId: a.id });
  await k.act("rrhh", A.newGoal, { employeeId: k.emp.raso.id, title: "" }, { fails: /objetivo/ });
  await k.act("rrhh", A.newGoal, { employeeId: k.emp.raso2.id, title: "Cruzado", appraisalId: a.id }, { fails: /Evaluación no encontrada/ });
  const g = await goal("Reducir mermas"), g2 = await goal("Curso");
  await k.act("raso", A.goalProgress, { id: g.id, progress: "40" });
  k.check("goalProgress", (await goal("Reducir mermas")).progress === 40, "avance 40 %");
  await k.act("raso2", A.goalProgress, { id: g.id, progress: "90" }, { fails: /Solo puedes actualizar/ });
  await k.act("raso", A.goalProgress, { id: g.id, progress: "140" }, { fails: /0 a 100/ });
  await k.act("raso", A.goalProgress, { id: g.id, status: "done" }, { fails: /Tu jefe/ });
  await k.act("raso", A.goalProgress, { id: g.id, progress: "100" });
  k.check("goalProgress", (await goal("Reducir mermas")).status === "active", "al 100 % espera la confirmación del jefe");
  await k.act("dueno", A.goalProgress, { id: g.id, status: "done" });
  k.check("goalProgress", (await goal("Reducir mermas")).status === "done", "el jefe lo confirma");
  await k.act("rrhh", A.goalProgress, { id: g2.id, status: "cancelled" });
  k.check("goalProgress", (await goal("Curso")).status === "cancelled", "cancelado");
  await k.act("raso", A.goalProgress, { id: g2.id, progress: "10" }, { fails: /objetivos activos/ });
  // Casilla de avance borrada y guardada: no es un cero escrito por la persona
  await k.act("rrhh", A.newGoal, { employeeId: k.emp.raso.id, title: "Inglés" });
  const g3 = await goal("Inglés");
  await k.act("raso", A.goalProgress, { id: g3.id, progress: "60" });
  await k.act("raso", A.goalProgress, { id: g3.id, progress: "" }, { fails: /Escribe el avance/ });
  k.check("goalProgress", (await goal("Inglés")).progress === 60, "guardar la casilla de avance vacía lo dejó en 0 %");
}
