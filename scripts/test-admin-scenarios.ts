import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { OrgContext } from "@/lib/core/context";
import { hasPermission } from "@/lib/core/permissions";
import { checkActions, runAction } from "@/lib/core/automations";
import { parseAmount, parseDateKey } from "@/lib/core/parse";
import { colombianHolidays, countWorkdays } from "@/lib/core/workdays";
import { createAppraisal, launchCampaign, reassignAppraisal, submitAppraisalForm } from "@/lib/apps/appraisals";
import { createCustomEntity, createRecord, updateCustomEntity, updateRecord } from "@/lib/apps/custom-objects";
import { createEmployee, decideTimeOff, requestOvertime, requestTimeOff, revokeTimeOff, updateEmployee } from "@/lib/apps/hr";
import { addQuestion, createSurvey, duplicateSurvey, submitResponse, updateSurvey } from "@/lib/apps/surveys";
import { createTask, removeTask, setTaskDone, taskScope, updateTask } from "@/lib/apps/tasks";
import { decodeCsv, importBatch, parseCsv, suggestMapping, targetFields, validateRows } from "@/lib/import/engine";

/** Administración: lo que pasa a diario en una empresa grande (talento, tareas, importación, encuestas, evaluaciones, reglas y Builder). */
const SLUG = "test-admin";
const MAILS = ["gerente", "jefa", "ana", "luis"].map((n) => `${n}@test-admin.co`);
const day = (k: string) => new Date(`${k}T00:00:00.000Z`);

async function cleanup() {
  const org = await prisma.organization.findUnique({ where: { slug: SLUG } });
  if (org) {
    // Orden: primero lo que referencia a otros; cada tabla solo de la empresa de prueba
    const w = { where: { organizationId: org.id } };
    await prisma.automationRun.deleteMany({ where: { automation: { organizationId: org.id } } }).catch(() => undefined);
    for (const del of [
      () => prisma.appraisalGoal.deleteMany(w), () => prisma.appraisal.deleteMany(w), () => prisma.survey.deleteMany(w), () => prisma.task.deleteMany(w),
      () => prisma.notification.deleteMany(w), () => prisma.importJob.deleteMany(w), () => prisma.customRecord.deleteMany(w), () => prisma.customFieldDefinition.deleteMany(w),
      () => prisma.customEntity.deleteMany(w), () => prisma.workflow.deleteMany(w), () => prisma.employee.updateMany({ ...w, data: { managerId: null } }), () => prisma.employee.deleteMany(w),
      () => prisma.orgUnit.deleteMany(w), () => prisma.contact.deleteMany(w), () => prisma.customer.deleteMany(w), () => prisma.auditLog.deleteMany(w), () => prisma.domainEvent.deleteMany(w),
      () => prisma.membership.deleteMany(w), () => prisma.role.deleteMany(w), () => prisma.sequence.deleteMany(w), () => prisma.organization.delete({ where: { id: org.id } }),
    ]) await del();
  }
  await prisma.user.deleteMany({ where: { email: { in: MAILS } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Multinacional de prueba", status: "ACTIVE", timezone: "America/Bogota" } });
  const owner = await prisma.role.create({ data: { organizationId: o.id, key: "OWNER", name: "Propietario", permissions: ["*"], isSystem: true } });
  const staff = await prisma.role.create({ data: { organizationId: o.id, key: "STAFF", name: "Equipo", permissions: ["hr.portal"] } });
  const users = await Promise.all(MAILS.map((email) => prisma.user.create({ data: { email, name: email.split("@")[0], passwordHash: "x" } })));
  const db = tenantDb(o.id);
  const contexts: OrgContext[] = [];
  for (const [i, user] of users.entries()) {
    const role = i === 0 ? owner : staff;
    await prisma.membership.create({ data: { organizationId: o.id, userId: user.id, roleId: role.id } });
    contexts.push({ orgId: o.id, db, actorId: user.id, user, role, permissions: role.permissions, can: (p: string) => hasPermission(role.permissions, p), hasModule: () => true } as unknown as OrgContext);
  }
  const [boss, lead, ana, luis] = contexts;
  const inbox = (ctx: OrgContext, text: string) => db.notification.count({ where: { userId: ctx.actorId!, title: { contains: text } } });

  // 1. Números, fechas y festivos
  assert.deepEqual(["1.500.000", "1,5", "1.500,5", "1,500.50", "0.500", ""].map(parseAmount), [1500000, 1.5, 1500.5, 1500.5, 0.5, null]);
  assert.ok(Number.isNaN(parseAmount("abc")));
  assert.deepEqual([parseDateKey("31/03/2026"), parseDateKey("31/02/2026")], ["2026-03-31", null]);
  assert.equal(colombianHolidays(2026).size, 18);
  assert.equal(countWorkdays(day("2026-12-07"), day("2026-12-13"), { saturday: false, holidays: true }), 4);
  console.log("1. montos, fechas y días hábiles con festivos: ok");

  // 2. Talento humano
  const person = async (ctx: OrgContext, name: string, managerId: string | null) =>
    (await createEmployee(boss, { name, email: ctx.user.email, position: "Analista", hireDate: day("2020-01-15"), userId: ctx.actorId, managerId })).employee;
  const eLead = await person(lead, "Jefa", null), eAna = await person(ana, "Ana", eLead.id), eLuis = await person(luis, "Luis", eLead.id);
  const vac = await requestTimeOff(ana, eAna.id, { type: "VACATION", startDate: day("2027-01-18"), endDate: day("2027-01-24") } as Parameters<typeof requestTimeOff>[2]);
  assert.equal(Number((await db.timeOffRequest.findUniqueOrThrow({ where: { id: vac.id } })).durationDays), 6);
  await assert.rejects(() => decideTimeOff(ana, vac.id, "APPROVED"));
  const decisions = await Promise.allSettled([decideTimeOff(boss, vac.id, "APPROVED"), decideTimeOff(boss, vac.id, "REJECTED", "No")]);
  assert.equal(decisions.filter((d) => d.status === "fulfilled").length, 1);
  if ((await db.timeOffRequest.findUniqueOrThrow({ where: { id: vac.id } })).status === "APPROVED") {
    await revokeTimeOff(boss, vac.id, "Cambio de fechas");
    assert.notEqual((await db.timeOffRequest.findUniqueOrThrow({ where: { id: vac.id } })).status, "APPROVED");
  }
  const shift = { date: day("2026-12-01"), startTime: "22:00", endTime: "02:00", overtimeType: "NOCTURNA" };
  await requestOvertime(ana, eAna.id, shift);
  await assert.rejects(() => requestOvertime(ana, eAna.id, { ...shift, startTime: "23:00", endTime: "01:00" }));
  console.log("2. vacaciones en días hábiles, nadie se aprueba solo, una sola decisión, anulación y turno nocturno: ok");

  // 3. Tareas
  const task = await createTask(boss, { title: "Cerrar inventario", assigneeId: ana.actorId!, dueDate: "2026-12-20" });
  assert.equal(await inbox(ana, "tarea"), 1);
  const sees = async (ctx: OrgContext) => db.task.count({ where: { AND: [{ id: task.id }, await taskScope(ctx)] } });
  assert.deepEqual([await sees(ana), await sees(lead), await sees(luis)], [1, 1, 0]);
  await assert.rejects(() => updateTask(luis, task.id, { title: "Ajena" }));
  await setTaskDone(ana, task.id, true);
  assert.ok((await db.task.findUniqueOrThrow({ where: { id: task.id } })).completedAt);
  await removeTask(boss, task.id);
  console.log("3. tareas: aviso, alcance por equipo y permisos: ok");

  // 4. Importación
  const csv = "Razón social;NIT;Correo\nPeñón S.A.;900.123.456-1;a@penon.co\nOtra;900123456;b@otra.co\nMala;800;correo\nBuena Ltda;811222333;c@buena.co\n";
  const { headers, rows } = parseCsv(decodeCsv(Buffer.from(csv, "latin1")));
  assert.equal(rows[0]["Razón social"], "Peñón S.A.");
  const mapping = suggestMapping(headers, await targetFields(boss, "customer"));
  assert.deepEqual(mapping, { "Razón social": "name", NIT: "taxId", Correo: "email" });
  const checked = await validateRows(boss, "customer", rows, mapping);
  assert.deepEqual(checked.valid, [0, 3]);
  const job = async (entityType: string, r: Record<string, string>[], m: Record<string, string>, errors: object[] = []) =>
    db.importJob.create({ data: { organizationId: o.id, entityType, fileName: "t.csv", headers: Object.keys(r[0]), rows: r, mapping: m, errors, status: "IMPORTING", totalRows: r.length, createdById: boss.actorId! } });
  const j = await job("customer", rows, mapping, checked.errors);
  assert.equal((await importBatch(boss, j.id, 0)).finished, false); // sin tiempo: queda pendiente y se puede retomar
  await Promise.all([importBatch(boss, j.id), importBatch(boss, j.id)]);
  assert.equal(await db.customer.count(), 2);
  assert.equal((await db.importJob.findUniqueOrThrow({ where: { id: j.id } })).importedRows, 2);
  assert.equal((await validateRows(boss, "customer", rows, mapping)).valid.length, 0); // subir el mismo archivo no duplica

  const team = [
    { Nombre: "Operario", Cargo: "Operario", Documento: "1.001", Ingreso: "15/02/2024", Salario: "1.750.000", Área: "Planta", Jefe: "2002" },
    { Nombre: "Supervisor", Cargo: "Supervisor", Documento: "2.002", Ingreso: "2023-05-01", Salario: "3.200.000", Área: "planta", Jefe: "" },
  ];
  const tm = { Nombre: "name", Cargo: "position", Documento: "documentNumber", Ingreso: "hireDate", Salario: "salaryAmount", Área: "department", Jefe: "managerDocument" };
  assert.deepEqual((await validateRows(boss, "employee", team, tm)).errors, []);
  await importBatch(boss, (await job("employee", team, tm)).id);
  const worker = await db.employee.findFirstOrThrow({ where: { name: "Operario" }, include: { manager: true } });
  assert.deepEqual([Number(worker.salaryAmount), worker.manager?.name], [1750000, "Supervisor"]);
  assert.equal(await db.orgUnit.count({ where: { kind: "DEPARTMENT" } }), 1);
  assert.ok(!(await targetFields(ana, "employee")).some((f) => f.key === "salaryAmount"));
  console.log("4. importación: tildes de Excel, NIT repetido, reanudar sin duplicar, jefes y salarios: ok");

  // 5. Encuestas
  const survey = await createSurvey(boss, { title: "Clima", anonymous: true });
  await addQuestion(boss, survey.id, { kind: "text", label: "¿Qué mejorarías?", required: true });
  const open = { title: "Clima", description: "", anonymous: true, publicLink: false, status: "open" };
  await updateSurvey(boss, survey.id, open);
  assert.equal(await inbox(ana, "Encuesta: Clima"), 1);
  const q = await prisma.surveyQuestion.findFirstOrThrow({ where: { surveyId: survey.id } });
  await submitResponse(ana, survey.id, { [q.id]: "Más pausas" }, { name: "Ana" });
  const trace = { entityType: "survey", entityId: survey.id, actorId: ana.actorId };
  assert.equal((await db.auditLog.count({ where: trace })) + (await db.domainEvent.count({ where: trace })), 0);
  await assert.rejects(() => updateSurvey(boss, survey.id, { ...open, anonymous: false }), /anónima/);
  await assert.rejects(() => addQuestion(boss, survey.id, { kind: "text", label: "Otra" }), /respuestas/);
  assert.equal(await prisma.surveyQuestion.count({ where: { surveyId: (await duplicateSurvey(boss, survey.id)).id } }), 1);
  console.log("5. encuestas: anónimas de verdad, preguntas protegidas y copia: ok");

  // 6. Evaluaciones
  const ap = await createAppraisal(boss, { employeeId: eAna.id, deadline: "2026-12-31", periodLabel: "2026" });
  assert.equal(ap.managerUserId, lead.actorId);
  const questions = await prisma.surveyQuestion.findMany({ where: { surveyId: ap.surveyId! } });
  const answers = Object.fromEntries(questions.map((x) => [x.id, x.kind === "scale" ? "4" : x.kind === "choice" ? (x.options as string[])[0] : "Bien"]));
  await assert.rejects(() => submitAppraisalForm(ana, ap.id, "self", {}, "Ana"));
  assert.equal((await db.appraisal.findUniqueOrThrow({ where: { id: ap.id } })).selfDoneAt, null);
  const sent = await Promise.allSettled([1, 2].map(() => submitAppraisalForm(ana, ap.id, "self", answers, "Ana")));
  assert.equal(sent.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(await prisma.surveyResponse.count({ where: { appraisalId: ap.id } }), 1);
  await assert.rejects(() => reassignAppraisal(boss, ap.id, ana.actorId!), /sí mismo/);
  await reassignAppraisal(boss, ap.id, boss.actorId!);
  await db.appraisal.update({ where: { id: ap.id }, data: { status: "done" } });
  await launchCampaign(boss, { deadline: "2026-12-31", periodLabel: "2026" });
  assert.equal(await db.appraisal.count({ where: { employeeId: eAna.id } }), 1);
  console.log("6. evaluaciones: un solo envío, cambio de evaluador y campaña sin repetidos: ok");

  // 7. Builder y automatizaciones
  const ent = await createCustomEntity(boss, { key: "", label: "Visita técnica", labelPlural: "Visitas técnicas" });
  assert.equal(ent.key, "visita_tecnica");
  await assert.rejects(() => createCustomEntity(boss, { key: "", label: "Factura rara", labelPlural: "Facturas raras", prefix: "FV" }), /prefijo/);
  for (const [position, key] of ["sitio", "nota"].entries()) await db.customFieldDefinition.create({ data: { organizationId: o.id, entityType: "x:visita_tecnica", key, label: key, type: "text", position } });
  const rec = await createRecord(boss, ent.key, { sitio: "Cali", nota: "Vieja" });
  await db.customFieldDefinition.updateMany({ where: { key: "nota" }, data: { active: false } });
  await updateRecord(boss, ent.key, rec.id, { sitio: "Medellín" });
  assert.deepEqual((await db.customRecord.findUniqueOrThrow({ where: { id: rec.id } })).data, { nota: "Vieja", sitio: "Medellín" });
  const type = "x:visita_tecnica";
  assert.match((await checkActions(boss, type, [{ type: "SET_STATUS", status: "inventado" }])) ?? "", /estado/);
  assert.match((await checkActions(boss, type, [{ type: "CREATE_TASK", title: "" }])) ?? "", /título/);
  assert.equal(await checkActions(boss, type, [{ type: "SET_FIELD", field: "sitio", value: "Bogotá" }]), null);
  const facts = { id: rec.id, ownerId: null } as Record<string, unknown>;
  await runAction({ type: "SET_FIELD", field: "sitio", value: "Bogotá" }, { ctx: boss, entityType: type, entityId: rec.id, facts });
  assert.equal(((await db.customRecord.findUniqueOrThrow({ where: { id: rec.id } })).data as { sitio: string }).sitio, "Bogotá");
  await runAction({ type: "CREATE_TASK", title: "Revisar", assignTo: { role: "SIN_GENTE" }, dueInDays: 2 }, { ctx: boss, entityType: type, entityId: rec.id, facts });
  assert.equal((await db.task.findFirstOrThrow({ where: { title: "Revisar" } })).assigneeId, boss.actorId);
  await db.customRecord.update({ where: { id: rec.id }, data: { status: "canceled" } });
  await assert.rejects(() => updateRecord(boss, ent.key, rec.id, { sitio: "X" }), /cerrado/);
  await updateCustomEntity(boss, ent.id, { label: "Visita", labelPlural: "Visitas", icon: "", titleField: "sitio", active: false });
  await assert.rejects(() => createRecord(boss, ent.key, { sitio: "X" }), /no encontrado/);
  console.log("7. Builder y automatizaciones: editar, prefijos, reglas revisadas y tareas sin dueño: ok");

  // 8. Retiro: al final, porque deja a Luis sin acceso
  const { notes } = await updateEmployee(boss, eLuis.id, { name: "Luis", email: luis.user.email, position: "Analista", hireDate: day("2020-01-15"), userId: luis.actorId, managerId: eLead.id, status: "TERMINATED" });
  assert.ok(notes.length);
  assert.equal((await db.membership.findFirstOrThrow({ where: { userId: luis.actorId! } })).status, "DISABLED");
  assert.equal(await db.appraisal.count({ where: { employeeId: eLuis.id, status: { in: ["pending", "in_progress"] } } }), 0);
  console.log("8. retiro: sin acceso ni pendientes abiertos: ok");
}

main().then(cleanup).then(() => console.log("Administración: todo ok")).catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
