import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hasPermission } from "@/lib/core/permissions";
import { purgeNewOrganization } from "@/lib/core/purge-org";
import { enableModules, ensureBaseRoles } from "@/lib/templates/apply";
import { addQuestion, createSurvey, publicSurvey, submitPublicSurvey, submitResponse, surveyResults, updateSurvey } from "@/lib/apps/surveys";
import { createAppraisal, finalizeAppraisal, reassignAppraisal, rolesFor, submitAppraisalForm } from "@/lib/apps/appraisals";
import { createTask, removeTask, setTaskDone, taskScope, updateTask } from "@/lib/apps/tasks";
import { localNow } from "@/lib/apps/commercial-calendar";

/** Encuestas, evaluaciones, tareas y calendario: flujos completos, permisos y aislamiento entre empresas. */
const SLUGS = ["test-sat-a", "test-sat-b"];
const EMAILS = ["adm@test-sat.co", "lina@test-sat.co", "jefe@test-sat.co", "otro@test-sat.co"];

async function cleanup() {
  for (const o of await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })) await purgeNewOrganization(o.id);
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test SAT", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra SAT", status: "ACTIVE" } });
  const db = tenantDb(o.id);
  const base: ExecContext = { orgId: o.id, db, actorId: null };
  await ensureBaseRoles(base);
  await enableModules(base, ["surveys", "appraisals"]);
  const owner = await db.role.findFirstOrThrow({ where: { key: "OWNER" } });
  const employeeRole = await db.role.findFirstOrThrow({ where: { key: "EMPLOYEE" } });
  const [adm, lina, jefe, otro] = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Admin", "Lina", "Jefe", "Otro"][i], passwordHash: "x" } })));
  await prisma.membership.create({ data: { organizationId: o.id, userId: adm.id, roleId: owner.id } });
  for (const u of [lina, jefe, otro]) await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: employeeRole.id } });
  const as = (u: typeof adm, role: { id: string; key: string; name: string; permissions: string[] }): OrgContext => {
    const permissions = [...role.permissions, "tasks.read", "tasks.write"];
    return { orgId: o.id, db, actorId: u.id, user: { ...u, isPlatformAdmin: false }, role, permissions, can: (p: string) => hasPermission(permissions, p), hasModule: () => true } as unknown as OrgContext;
  };
  const cAdm = as(adm, owner), cLina = as(lina, employeeRole), cJefe = as(jefe, employeeRole), cOtro = as(otro, employeeRole);
  const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };

  try {
    // ── Encuestas ──
    const sv = await createSurvey(cAdm, { title: "Pulso" });
    await assert.rejects(() => updateSurvey(cAdm, sv.id, { title: "Pulso", description: "", anonymous: false, publicLink: true, status: "open" }), /al menos una pregunta/);
    const q1 = await addQuestion(cAdm, sv.id, { kind: "scale", label: "¿Cómo vas?" });
    await addQuestion(cAdm, sv.id, { kind: "single", label: "Sede", options: "Norte\nSur" });
    await assert.rejects(() => submitResponse(cLina, sv.id, { [q1.id]: 4 }, { name: "Lina" }), /no está abierta/); // borrador
    const draftPub = await db.survey.findUniqueOrThrow({ where: { id: sv.id } });
    await updateSurvey(cAdm, sv.id, { title: "Pulso", description: "", anonymous: false, publicLink: true, status: "draft" });
    await assert.rejects(() => submitPublicSurvey(draftPub.publicToken, { name: "X", answers: {} }), /ya no recibe/);
    await updateSurvey(cAdm, sv.id, { title: "Pulso", description: "", anonymous: false, publicLink: true, status: "open" });
    const q2 = (await db.survey.findUniqueOrThrow({ where: { id: sv.id }, include: { questions: { orderBy: { position: "asc" } } } })).questions[1];
    await assert.rejects(() => submitResponse(cLina, sv.id, { [q1.id]: 9, [q2.id]: "Norte" }, { name: "Lina" }), /Calificación inválida/);
    await assert.rejects(() => submitResponse(cLina, sv.id, { [q1.id]: 3, [q2.id]: "Este" }, { name: "Lina" }), /Opción inválida/);
    await submitResponse(cLina, sv.id, { [q1.id]: 4, [q2.id]: "Norte" }, { name: "Lina" });
    await assert.rejects(() => submitResponse(cLina, sv.id, { [q1.id]: 5, [q2.id]: "Sur" }, { name: "Lina" }), /Ya respondiste/);
    await submitPublicSurvey(draftPub.publicToken, { name: "Cliente", answers: { [q1.id]: "2", [q2.id]: "Sur" } });
    const res = await surveyResults(cAdm, sv.id);
    assert.equal(res.total, 2);
    assert.equal(res.questions[0].avg, 3);
    await assert.rejects(() => surveyResults(ctxB, sv.id)); // otra empresa no ve resultados
    await assert.rejects(() => submitResponse(ctxB, sv.id, { [q1.id]: 4, [q2.id]: "Norte" }, { name: "Intruso" }));
    await assert.rejects(() => addQuestion(ctxB, sv.id, { kind: "text", label: "Intrusa" }));
    await assert.rejects(() => addQuestion(cAdm, sv.id, { kind: "text", label: "Tarde" }), /Ya hay respuestas/);
    await updateSurvey(cAdm, sv.id, { title: "Pulso", description: "", anonymous: false, publicLink: true, status: "closed" });
    await assert.rejects(() => submitResponse(cJefe, sv.id, { [q1.id]: 4, [q2.id]: "Norte" }, { name: "Jefe" }), /no está abierta/);
    await assert.rejects(() => submitPublicSurvey(draftPub.publicToken, { name: "Tarde", answers: { [q1.id]: "2", [q2.id]: "Sur" } }), /ya no recibe/);
    await prisma.organizationModule.updateMany({ where: { organizationId: o.id, moduleKey: "surveys" }, data: { enabled: false } });
    assert.equal(await publicSurvey(draftPub.publicToken), null); // app apagada: el enlace deja de existir
    await prisma.organizationModule.updateMany({ where: { organizationId: o.id, moduleKey: "surveys" }, data: { enabled: true } });
    console.log("1. encuestas: abrir con preguntas, validaciones, una por persona, enlace público, cerrada, aislamiento: ok");

    // Las plantillas de evaluación nunca se exponen por enlace público
    const tpl = await createSurvey(cAdm, { title: "", template: "appraisal" });
    await updateSurvey(cAdm, tpl.id, { title: tpl.title, description: "", anonymous: false, publicLink: true, status: "open" });
    const tplRow = await db.survey.findUniqueOrThrow({ where: { id: tpl.id } });
    assert.equal(tplRow.publicLink, false);
    await prisma.survey.update({ where: { id: tpl.id }, data: { publicLink: true } }); // aunque quedara marcada (datos viejos)
    assert.equal(await publicSurvey(tplRow.publicToken), null);
    await assert.rejects(() => submitPublicSurvey(tplRow.publicToken, { name: "X", answers: {} }), /no disponible/);
    console.log("2. plantillas de evaluación: sin enlace público: ok");

    // ── Evaluaciones ──
    const eJefe = await db.employee.create({ data: { organizationId: o.id, name: "Jefe", userId: jefe.id } });
    const eLina = await db.employee.create({ data: { organizationId: o.id, name: "Lina", userId: lina.id, managerId: eJefe.id } });
    await assert.rejects(() => createAppraisal(cAdm, { employeeId: eLina.id, surveyId: sv.id, deadline: "2026-12-31" }), /Plantilla de evaluación/);
    await assert.rejects(() => createAppraisal(cAdm, { employeeId: eLina.id, managerUserId: lina.id, surveyId: tpl.id, deadline: "2026-12-31" }), /a sí mismo/);
    await assert.rejects(() => createAppraisal(ctxB, { employeeId: eLina.id, deadline: "2026-12-31" }), /no encontrado/);
    const ap = await createAppraisal(cAdm, { employeeId: eLina.id, surveyId: tpl.id, deadline: "2026-12-31", periodLabel: "2026-S2" });
    assert.equal(ap.managerUserId, jefe.id); // su jefe evalúa
    const roleL = await rolesFor(cLina, ap.id), roleJ = await rolesFor(cJefe, ap.id), roleO = await rolesFor(cOtro, ap.id);
    assert.deepEqual([roleL.isSelf, roleL.isManager, roleJ.isSelf, roleJ.isManager, roleO.isSelf, roleO.isManager], [true, false, false, true, false, false]);
    assert.equal(cOtro.can("appraisals.read"), false); // la página le responde 404
    const qs = (await db.survey.findUniqueOrThrow({ where: { id: tpl.id }, include: { questions: true } })).questions;
    const answers = (n: number) => Object.fromEntries(qs.map((q) => [q.id, q.kind === "scale" ? n : "Comentario"]));
    await assert.rejects(() => submitAppraisalForm(cOtro, ap.id, "manager", answers(5), "Otro"), /evaluador asignado/);
    await assert.rejects(() => submitAppraisalForm(cOtro, ap.id, "self", answers(5), "Otro"), /Solo el colaborador/);
    await assert.rejects(() => submitAppraisalForm(cLina, ap.id, "self", answers(6), "Lina"), /Calificación inválida/);
    assert.equal((await db.appraisal.findUniqueOrThrow({ where: { id: ap.id } })).selfDoneAt, null); // el error no deja la parte marcada
    await submitAppraisalForm(cLina, ap.id, "self", answers(5), "Lina");
    await assert.rejects(() => finalizeAppraisal(cJefe, ap.id, { finalRating: 4, managerNote: "" }), /Primero/);
    await assert.rejects(() => reassignAppraisal(cAdm, ap.id, lina.id), /a sí mismo/);
    await submitAppraisalForm(cJefe, ap.id, "manager", answers(4), "Jefe");
    await assert.rejects(() => finalizeAppraisal(cJefe, ap.id, { finalRating: 0, managerNote: "" }), /1 a 5/);
    // Lina con permisos de gestión no puede cerrar su propia evaluación
    await assert.rejects(() => finalizeAppraisal({ ...cAdm, actorId: lina.id }, ap.id, { finalRating: 5, managerNote: "" }), /propia evaluación/);
    await finalizeAppraisal(cJefe, ap.id, { finalRating: 4, managerNote: "Buen semestre" });
    await assert.rejects(() => finalizeAppraisal(cJefe, ap.id, { finalRating: 5, managerNote: "" }), /ya está cerrada/);
    const done = await db.appraisal.findUniqueOrThrow({ where: { id: ap.id } });
    assert.equal(done.status, "done");
    assert.equal(done.finalRating, 4);
    assert.equal(await db.domainEvent.count({ where: { type: "AppraisalDone", entityId: ap.id } }), 1);
    assert.equal((await surveyResults(cAdm, tpl.id)).total, 0); // las respuestas de la evaluación no se mezclan con la plantilla
    assert.equal(await db.notification.count({ where: { userId: lina.id, title: { contains: "finalizada" } } }), 1);
    console.log("3. evaluaciones: plantilla válida, roles, puntajes 1–5, sin autofinalizar, AppraisalDone una vez: ok");

    // ── Tareas ──
    const tAdm = await createTask(cAdm, { title: "Privada del admin", dueDate: "2026-12-10" });
    const tLina = await createTask(cAdm, { title: "Para Lina", assigneeId: lina.id });
    await assert.rejects(() => createTask(cAdm, { title: "" }), /título/);
    await assert.rejects(() => createTask(cAdm, { title: "Fecha mala", dueDate: "2026-02-30" }), /fecha/i);
    await assert.rejects(() => createTask(cAdm, { title: "Ajena", assigneeId: "usuario-de-otra-empresa" }), /responsable activo/);
    const seen = async (c: OrgContext, id: string) => db.task.count({ where: { AND: [{ id }, await taskScope(c)] } });
    assert.equal(await seen(cLina, tAdm.id), 0);
    assert.equal(await seen(cLina, tLina.id), 1);
    assert.equal(await seen(cJefe, tLina.id), 1); // su jefe ve las tareas del equipo
    assert.equal(await seen(cOtro, tLina.id), 0);
    await assert.rejects(() => updateTask(cLina, tAdm.id, { title: "Hackeada" }), /sin acceso/);
    await assert.rejects(() => setTaskDone(cOtro, tLina.id, true), /sin acceso/);
    await assert.rejects(() => removeTask(cLina, tAdm.id), /sin acceso/);
    await assert.rejects(() => removeTask(cLina, tLina.id), /Solo quien creó/); // la responsable no la borra
    await setTaskDone(cLina, tLina.id, true);
    await setTaskDone(cLina, tLina.id, true); // doble clic: sin efecto
    const tl = await db.task.findUniqueOrThrow({ where: { id: tLina.id } });
    assert.equal(tl.status, "DONE");
    assert.ok(tl.completedAt);
    assert.equal(await db.notification.count({ where: { userId: adm.id, title: "Tarea completada" } }), 1);
    await setTaskDone(cLina, tLina.id, false);
    await removeTask(cAdm, tLina.id);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: tLina.id } })).status, "CANCELED");
    await assert.rejects(() => setTaskDone(cAdm, tLina.id, true), /no encontrada/);
    await assert.rejects(() => updateTask({ ...cAdm, orgId: ob.id, db: tenantDb(ob.id) } as OrgContext, tAdm.id, { title: "x" }), /no encontrada/);
    console.log("4. tareas: crear, alcance por persona y equipo, sin editar ajenas, completar, eliminar, aislamiento: ok");

    // ── Calendario: el día lo da la zona horaria de la empresa (Colombia, UTC−5) ──
    const lateNight = Date.UTC(2026, 11, 9, 3, 30); // 22:30 del 8 de diciembre en Bogotá
    assert.deepEqual(localNow("America/Bogota", lateNight), { key: "2026-12-08", minutes: 22 * 60 + 30 });
    const ev = await db.calendarEvent.create({ data: { organizationId: o.id, organizerId: adm.id, title: "Comité", day: new Date("2026-12-08T00:00:00Z"), startMinute: 7 * 60, endMinute: 8 * 60, attendeeIds: [lina.id] } });
    const access = (u: string) => ({ canceledAt: null, OR: [{ organizerId: u }, { attendeeIds: { has: u } }] });
    assert.equal(await db.calendarEvent.count({ where: { id: ev.id, ...access(lina.id) } }), 1);
    assert.equal(await db.calendarEvent.count({ where: { id: ev.id, ...access(otro.id) } }), 0);
    assert.equal(await ctxB.db.calendarEvent.count({ where: { id: ev.id } }), 0);
    console.log("5. calendario: día local de Colombia, asistentes y aislamiento: ok");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
