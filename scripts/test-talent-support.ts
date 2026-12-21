import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { addMessage, createTicket, customerReply, ensureHelpdesk, helpdeskStats, rateTicket, slaFailed, submitPublicTicket, ticketByToken, updateTicket } from "@/lib/apps/helpdesk";
import { addQuestion, createSurvey, normalizeAnswers, submitPublicSurvey, submitResponse, surveyResults, updateSurvey } from "@/lib/apps/surveys";
import { cancelAppraisal, createAppraisal, createGoal, finalizeAppraisal, launchCampaign, reassignAppraisal, rolesFor, submitAppraisalForm, updateGoal } from "@/lib/apps/appraisals";

/** Soporte al cliente, encuestas y evaluaciones de desempeño. */
async function cleanup(slugs: string[]) {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: slugs } }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  await prisma.helpdeskTicket.deleteMany(w);
  await prisma.helpdeskTeam.deleteMany(w);
  await prisma.appraisalGoal.deleteMany(w);
  await prisma.appraisal.deleteMany(w);
  await prisma.survey.deleteMany(w);
  await prisma.notification.deleteMany(w);
  await prisma.activity.deleteMany(w);
  await prisma.employee.deleteMany(w);
  await prisma.customer.deleteMany(w);
  await prisma.organizationModule.deleteMany(w);
  await prisma.membership.deleteMany(w);
  await prisma.role.deleteMany(w);
  await prisma.sequence.deleteMany(w);
  await prisma.domainEvent.deleteMany(w);
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { email: { in: ["jefe@test-tal.co", "ana@test-tal.co", "eva@test-tal.co"] } } });
}

async function main() {
  await cleanup(["test-tal", "test-tal-b"]);
  const o = await prisma.organization.create({ data: { slug: "test-tal", name: "Test Talento", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: "test-tal-b", name: "Otra", status: "ACTIVE" } });
  const role = await prisma.role.create({ data: { organizationId: o.id, key: "ADMIN", name: "Admin", permissions: ["*"] } });
  const boss = await prisma.user.create({ data: { email: "jefe@test-tal.co", name: "Jefe", passwordHash: "x" } });
  const ana = await prisma.user.create({ data: { email: "ana@test-tal.co", name: "Ana", passwordHash: "x" } });
  const eva = await prisma.user.create({ data: { email: "eva@test-tal.co", name: "Eva", passwordHash: "x" } });
  for (const u of [boss, ana, eva]) await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
  const db = tenantDb(o.id);
  const ctx: ExecContext = { orgId: o.id, db, actorId: boss.id };
  const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };

  // ── Soporte ──
  await ensureHelpdesk(ctx);
  const team = await db.helpdeskTeam.findFirstOrThrow();
  const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente Uno", email: "cliente@uno.co" } });
  const t = await createTicket(ctx, { subject: "No enciende", customerId: cust.id, priority: 3, assigneeId: ana.id });
  assert.equal(t.contactEmail, "cliente@uno.co");
  assert.ok(Math.abs(t.slaDeadline!.getTime() - t.createdAt.getTime() - 8 * 3_600_000) < 5_000); // urgente = 8 h
  await assert.rejects(() => createTicket(ctx, { subject: "" }), /asunto/);
  await assert.rejects(() => createTicket(ctx, { subject: "x", priority: 9 }), /Prioridad/);
  await addMessage(ctx, t.id, "Nota", true, "Jefe");
  assert.equal((await db.helpdeskTicket.findUniqueOrThrow({ where: { id: t.id } })).firstResponseAt, null); // nota interna no cuenta
  await addMessage(ctx, t.id, "Hola, ¿revisaste el cable?", false, "Jefe");
  let fresh = await db.helpdeskTicket.findUniqueOrThrow({ where: { id: t.id } });
  assert.ok(fresh.firstResponseAt);
  assert.equal(fresh.stage, "in_progress");
  await updateTicket(ctx, t.id, { priority: 0 });
  fresh = await db.helpdeskTicket.findUniqueOrThrow({ where: { id: t.id } });
  assert.ok(Math.abs(fresh.slaDeadline!.getTime() - t.createdAt.getTime() - 72 * 3_600_000) < 5_000);
  assert.equal(slaFailed({ ...fresh, slaDeadline: new Date(Date.now() - 1000) }), true);
  console.log("1. tickets: datos del cliente, SLA por prioridad, notas internas, primera respuesta, recálculo: ok");

  // Portal público (requiere la app activa)
  await assert.rejects(() => submitPublicTicket("test-tal", { teamId: team.id, name: "Luis", email: "luis@x.co", subject: "Ayuda", description: "Falla" }), /no está disponible/);
  await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: "helpdesk", enabled: true } });
  await assert.rejects(() => submitPublicTicket("test-tal", { teamId: team.id, name: "Luis", email: "malo", subject: "", description: "Falla" }), /correo válido/);
  await assert.rejects(() => submitPublicTicket("test-tal", { teamId: team.id, name: "Bot", email: "b@x.co", subject: "", description: "x", honeypot: "spam" }));
  const pub = await submitPublicTicket("test-tal", { teamId: team.id, name: "Cliente", email: "CLIENTE@uno.co", subject: "", description: "Llegó roto" });
  const pt = await ticketByToken(pub.token);
  // El correo no está verificado: el cliente queda como sugerencia, el agente confirma el vínculo
  assert.equal(pt!.ticket.customerId, null);
  assert.equal(pt!.ticket.suggestedCustomerId, cust.id);
  assert.equal(pt!.ticket.channel, "web");
  await addMessage(ctx, pt!.ticket.id, "Secreto interno", true, "Jefe");
  assert.equal((await ticketByToken(pub.token))!.ticket.messages.length, 0); // el cliente no ve notas internas
  await assert.rejects(() => rateTicket(pub.token, 5, ""), /resuelto/);
  await updateTicket(ctx, pt!.ticket.id, { stage: "solved" });
  await rateTicket(pub.token, 4, "Bien");
  await customerReply(pub.token, "Volvió a fallar");
  assert.equal((await db.helpdeskTicket.findUniqueOrThrow({ where: { id: pt!.ticket.id } })).stage, "in_progress"); // se reabre
  assert.equal(await ticketByToken("x".repeat(25)), null);
  const st = await helpdeskStats(ctx);
  assert.equal(st.open, 2);
  assert.equal(st.rating, null); // al reabrirse se limpió la calificación: el cliente podrá calificar de nuevo
  console.log("2. portal público: app activa, validaciones, antispam, cliente por correo, sin notas internas, calificación y reapertura: ok");

  // ── Encuestas ──
  const sv = await createSurvey(ctx, { title: "", template: "climate" });
  assert.equal(sv.anonymous, true);
  const qs = await db.survey.findUniqueOrThrow({ where: { id: sv.id }, include: { questions: { orderBy: { position: "asc" } } } });
  await assert.rejects(() => submitResponse(ctx, sv.id, {}, { name: "Jefe" }), /no está abierta/);
  await updateSurvey(ctx, sv.id, { title: sv.title, description: "", anonymous: true, publicLink: true, status: "open" });
  assert.equal((await db.survey.findUniqueOrThrow({ where: { id: sv.id } })).publicLink, false); // clima es interna: sin enlace público
  const full = (scale: number) => Object.fromEntries(qs.questions.map((q) => [q.id, q.kind === "scale" ? String(scale) : q.kind === "multiple" ? ["Salario", "Ambiente"] : "Nada"]));
  await assert.rejects(() => submitResponse(ctx, sv.id, { [qs.questions[0].id]: "4" }, { name: "Jefe" }), /Responde/);
  await assert.rejects(() => submitResponse(ctx, sv.id, { ...full(4), [qs.questions[0].id]: "9" }, { name: "Jefe" }), /inválida/);
  await submitResponse(ctx, sv.id, full(4), { name: "Jefe" });
  await submitResponse({ ...ctx, actorId: ana.id }, sv.id, full(2), { name: "Ana" });
  await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: "surveys", enabled: true } });
  // Un enlace público que quedó activo en una interna (dato viejo) tampoco recibe respuestas
  await db.survey.update({ where: { id: sv.id }, data: { publicLink: true } });
  await assert.rejects(() => submitPublicSurvey(sv.publicToken, { name: "Externo", answers: full(3) }), /no disponible/);
  await submitResponse({ ...ctx, actorId: eva.id }, sv.id, full(3), { name: "Eva" });
  // La de clientes sí se responde por enlace
  const cs = await createSurvey(ctx, { title: "", template: "customer" });
  assert.equal(cs.publicLink, true);
  await updateSurvey(ctx, cs.id, { title: cs.title, description: "", anonymous: false, publicLink: true, status: "open" });
  const csq = await db.surveyQuestion.findMany({ where: { surveyId: cs.id }, orderBy: { position: "asc" } });
  await submitPublicSurvey(cs.publicToken, { name: "Cliente", answers: Object.fromEntries(csq.map((q) => [q.id, q.kind === "scale" ? "5" : q.kind === "single" ? "Vendedor" : "Nada"])) });
  assert.equal((await surveyResults(ctx, cs.id)).total, 1);
  const res = await surveyResults(ctx, sv.id);
  assert.equal(res.total, 3);
  assert.equal(res.questions[0].avg, 3);
  assert.deepEqual(res.questions[0].dist, [0, 1, 1, 1, 0]);
  assert.equal(res.questions.find((q) => q.kind === "multiple")!.counts!.find((c) => c.option === "Salario")!.n, 3);
  assert.ok(res.responses.every((r) => !r.respondentUserId && !r.respondentName)); // anónima
  // No anónima: una respuesta por persona
  const gen = await createSurvey(ctx, { title: "Almuerzo", kind: "general" });
  const q1 = await addQuestion(ctx, gen.id, { kind: "single", label: "¿Qué día?", options: "Lunes\nMartes" });
  await assert.rejects(() => addQuestion(ctx, gen.id, { kind: "single", label: "x", options: "solo una" }), /dos opciones/);
  await updateSurvey(ctx, gen.id, { title: "Almuerzo", description: "", anonymous: false, publicLink: false, status: "open" });
  await submitResponse(ctx, gen.id, { [q1.id]: "Lunes" }, { name: "Jefe" });
  await assert.rejects(() => submitResponse(ctx, gen.id, { [q1.id]: "Martes" }, { name: "Jefe" }), /Ya respondiste/);
  await assert.rejects(() => submitResponse({ ...ctx, actorId: ana.id }, gen.id, { [q1.id]: "Domingo" }, { name: "Ana" }), /inválida/);
  await assert.rejects(() => submitPublicSurvey(gen.publicToken, { name: "x", answers: {} }), /no disponible/); // sin enlace público
  assert.throws(() => normalizeAnswers([{ id: "a", kind: "multiple", label: "M", options: ["x"], required: true }], { a: ["x", "y"] }), /inválida/);
  console.log("3. encuestas: plantillas, abrir/cerrar, obligatorias, escala, opciones, anónimas, una por persona, enlace público y resultados: ok");

  // ── Evaluaciones ──
  const jefeEmp = await db.employee.create({ data: { organizationId: o.id, name: "Jefe", userId: boss.id } });
  const anaEmp = await db.employee.create({ data: { organizationId: o.id, name: "Ana", userId: ana.id, managerId: jefeEmp.id } });
  await db.employee.create({ data: { organizationId: o.id, name: "Retirado", status: "TERMINATED" } });
  // Jefe no tiene a quién le evalúe: se omite y se informa, sin frenar la campaña
  const camp = await launchCampaign(ctx, { deadline: "2026-12-31", periodLabel: "2026-S2" });
  assert.equal(camp.created, 1);
  assert.deepEqual(camp.skipped.map((x) => x.name), ["Jefe"]);
  assert.match(camp.skipped[0].reason, /jefe/);
  const again = await launchCampaign(ctx, { deadline: "2026-12-31", periodLabel: "2026-S2" });
  assert.equal(again.created, 0);
  assert.deepEqual(again.skipped.map((x) => x.name).sort(), ["Ana", "Jefe"]);
  await assert.rejects(() => launchCampaign(ctx, { deadline: "mañana", periodLabel: "2027" }), /inválida/); // se valida antes de crear nada
  assert.equal(await db.appraisal.count({ where: { periodLabel: "2027" } }), 0);
  const ap = await db.appraisal.findFirstOrThrow({ where: { employeeId: anaEmp.id } });
  assert.equal(ap.managerUserId, boss.id); // el jefe en Talento humano
  const tpl = await db.survey.findFirstOrThrow({ where: { kind: "appraisal" }, include: { questions: true } });
  const answers = (n: number) => Object.fromEntries(tpl.questions.map((q) => [q.id, q.kind === "scale" ? String(n) : "Texto"]));
  const anaCtx = { ...ctx, actorId: ana.id, can: () => false };
  const bossCtx = { ...ctx, actorId: boss.id, can: () => false };
  await assert.rejects(() => submitAppraisalForm(anaCtx, ap.id, "manager", answers(5), "Ana"), /propia/);
  await assert.rejects(() => submitAppraisalForm(bossCtx, ap.id, "self", answers(5), "Jefe"), /Solo el colaborador/);
  await assert.rejects(() => finalizeAppraisal(ctx, ap.id, { finalRating: 4, managerNote: "" }), /Primero/);
  await submitAppraisalForm(anaCtx, ap.id, "self", answers(5), "Ana");
  await assert.rejects(() => submitAppraisalForm(anaCtx, ap.id, "self", answers(5), "Ana"), /ya fue enviada/);
  // Quien gestiona evaluaciones pero no es el evaluador no se salta al evaluador asignado
  await assert.rejects(() => submitAppraisalForm({ ...ctx, actorId: eva.id, can: () => true }, ap.id, "manager", answers(4), "Eva"), /asígnate/);
  await submitAppraisalForm(bossCtx, ap.id, "manager", answers(4), "Jefe");
  await assert.rejects(() => finalizeAppraisal(ctx, ap.id, { finalRating: 7, managerNote: "" }), /1 a 5/);
  await finalizeAppraisal(ctx, ap.id, { finalRating: 4, managerNote: "Buen semestre" });
  const done = await db.appraisal.findUniqueOrThrow({ where: { id: ap.id } });
  assert.equal(done.status, "done");
  assert.equal(await db.surveyResponse.count({ where: { appraisalId: ap.id } }), 2);
  assert.equal((await surveyResults(ctx, tpl.id)).total, 0); // las respuestas de evaluaciones no se mezclan con la plantilla
  assert.ok(await db.notification.count({ where: { userId: ana.id } }) >= 2);
  // Quien gestiona evaluaciones no gestiona la propia: ni ve al jefe, ni la llena, ni la cancela ni la reasigna
  const own = await createAppraisal(ctx, { employeeId: jefeEmp.id, managerUserId: ana.id, deadline: "2026-12-31", periodLabel: "propia" });
  const hrSelf = { ...ctx, actorId: boss.id, can: () => true };
  const ownRoles = await rolesFor(hrSelf, own.id);
  assert.equal(ownRoles.isManager, false);
  assert.ok(ownRoles.managerBlock);
  await assert.rejects(() => submitAppraisalForm(hrSelf, own.id, "manager", answers(5), "Jefe"), /propia/);
  await assert.rejects(() => cancelAppraisal(hrSelf, own.id), /propia/);
  await assert.rejects(() => reassignAppraisal(hrSelf, own.id, eva.id), /propia/);
  console.log("4. evaluaciones: campaña sin duplicados ni retirados (y dice a quién omitió), jefe como evaluador, permisos por rol, nadie gestiona la propia, envío único y finalización: ok");

  const g = await createGoal(ctx, { employeeId: anaEmp.id, title: "Reducir devoluciones 20 %", deadline: "2027-06-30", appraisalId: ap.id });
  // La dueña reporta 100 %, pero no se lo da por cumplido: su jefe lo confirma
  await updateGoal(anaCtx, g.id, { progress: 100 });
  assert.equal((await db.appraisalGoal.findUniqueOrThrow({ where: { id: g.id } })).status, "active");
  assert.equal(await db.notification.count({ where: { userId: boss.id, title: { contains: "objetivo al 100" } } }), 1);
  await assert.rejects(() => updateGoal(anaCtx, g.id, { status: "done" }), /jefe/);
  await updateGoal(ctx, g.id, { status: "done" });
  assert.equal((await db.appraisalGoal.findUniqueOrThrow({ where: { id: g.id } })).status, "done");
  const g2 = await createGoal(ctx, { employeeId: anaEmp.id, title: "Otro" });
  await updateGoal(ctx, g2.id, { progress: 100 }); // el jefe sí: su 100 % lo marca cumplido
  assert.equal((await db.appraisalGoal.findUniqueOrThrow({ where: { id: g2.id } })).status, "done");
  await assert.rejects(() => updateGoal(ctx, g.id, { progress: 150 }), /0 a 100/);
  await assert.rejects(() => createAppraisal(ctx, { employeeId: anaEmp.id, deadline: "mañana" }), /inválida/);
  console.log("5. objetivos: avance, solo el jefe da por cumplido, validaciones: ok");

  // Aislamiento
  await assert.rejects(() => updateTicket(ctxB, t.id, { stage: "solved" }));
  await assert.rejects(() => submitResponse(ctxB, gen.id, { [q1.id]: "Lunes" }, { name: "x" }));
  await assert.rejects(() => createAppraisal(ctxB, { employeeId: anaEmp.id, deadline: "2026-12-31" }), /no encontrado/);
  await assert.rejects(() => addQuestion(ctxB, gen.id, { kind: "text", label: "x" }));
  assert.equal(await ctxB.db.helpdeskTicket.count(), 0);
  console.log("6. aislamiento: otra empresa no toca tickets, encuestas ni evaluaciones ajenas: ok");
  await cleanup(["test-tal", "test-tal-b"]);
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
