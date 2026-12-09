import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hasPermission } from "@/lib/core/permissions";
import { purgeNewOrganization } from "@/lib/core/purge-org";
import { enableModules, ensureBaseRoles } from "@/lib/templates/apply";
import { addQuestion, createSurvey, submitResponse, updateSurvey } from "@/lib/apps/surveys";
import { announceIfDue, createEmployee, createPayslip, publishScheduledAnnouncements, today, updateEmployee } from "@/lib/apps/hr";

/** Integridad en la base: una respuesta por persona (también anónima), un desprendible por periodo, una ficha por usuario y noticias programadas. */
const SLUG = "test-hr-survey-integrity";
const EMAILS = ["adm@test-hsi.co", "lina@test-hsi.co", "pablo@test-hsi.co"];

async function cleanup() {
  for (const o of await prisma.organization.findMany({ where: { slug: SLUG }, select: { id: true } })) {
    await prisma.hrAnnouncement.deleteMany({ where: { organizationId: o.id } });
    await purgeNewOrganization(o.id);
  }
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Test integridad", status: "ACTIVE" } });
  const db = tenantDb(o.id);
  const base: ExecContext = { orgId: o.id, db, actorId: null };
  try {
    await ensureBaseRoles(base);
    await enableModules(base, ["surveys", "hr"]);
    const owner = await db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const emp = await db.role.findFirstOrThrow({ where: { key: "EMPLOYEE" } });
    const [adm, lina, pablo] = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Admin", "Lina", "Pablo"][i], passwordHash: "x" } })));
    await db.membership.create({ data: { organizationId: o.id, userId: adm.id, roleId: owner.id } });
    for (const u of [lina, pablo]) await db.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: emp.id } });
    const as = (userId: string, perms: string[]) => ({ ...base, actorId: userId, permissions: perms, can: (p: string) => hasPermission(perms, p) }) as unknown as OrgContext;
    const A = as(adm.id, ["*"]), L = as(lina.id, ["hr.portal"]);

    // 1. Encuesta anónima interna: una sola respuesta por persona, aunque envíe dos veces al mismo tiempo
    const sv = await createSurvey(A, { title: "Clima", anonymous: true });
    const q = await addQuestion(A, sv.id, { kind: "scale", label: "¿Cómo te sientes?" });
    await updateSurvey(A, sv.id, { title: "Clima", description: "", anonymous: true, publicLink: false, status: "open" });
    const both = await Promise.allSettled([submitResponse(L, sv.id, { [q.id]: 5 }, { name: "Lina" }), submitResponse(L, sv.id, { [q.id]: 5 }, { name: "Lina" })]);
    assert.equal(both.filter((r) => r.status === "fulfilled").length, 1, "solo una de las dos respuestas simultáneas entra");
    assert.match(String((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason?.message ?? JSON.stringify((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)), /Ya respondiste/);
    await assert.rejects(submitResponse(L, sv.id, { [q.id]: 1 }, { name: "Lina" }), /Ya respondiste/);
    assert.equal(await db.surveyResponse.count({ where: { surveyId: sv.id } }), 1);
    const resp = await db.surveyResponse.findFirstOrThrow({ where: { surveyId: sv.id } });
    assert.equal(resp.respondentUserId, null, "la respuesta anónima no guarda quién respondió");
    await submitResponse(as(pablo.id, ["hr.portal"]), sv.id, { [q.id]: 3 }, { name: "Pablo" });
    assert.equal(await db.surveyResponse.count({ where: { surveyId: sv.id } }), 2);
    console.log("1. Encuesta anónima: una respuesta por persona, también con envíos simultáneos");

    // 2. Desprendibles: uno por colaborador y periodo aunque lleguen dos a la vez
    const ana = (await createEmployee(A, { name: "Lina", position: "Operaria", hireDate: new Date("2025-01-01T00:00:00Z"), userId: lina.id })).employee;
    const slip = { employeeId: ana.id, period: "2026-11", grossAmount: 2_000_000, deductions: 160_000 };
    const two = await Promise.allSettled([createPayslip(A, slip), createPayslip(A, slip)]);
    assert.equal(two.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(await db.payslip.count({ where: { employeeId: ana.id, period: "2026-11" } }), 1);
    console.log("2. Desprendible: uno por periodo aunque se envíe dos veces a la vez");

    // 3. Una ficha por usuario
    await assert.rejects(createEmployee(A, { name: "Lina bis", position: "X", hireDate: new Date("2025-01-01T00:00:00Z"), userId: lina.id }), /ya tiene una ficha|ya está vinculado|ya tiene ficha/i);
    const otra = (await createEmployee(A, { name: "Sin usuario", position: "X", hireDate: new Date("2025-01-01T00:00:00Z") })).employee;
    await assert.rejects(updateEmployee(A, otra.id, { name: "Sin usuario", position: "X", hireDate: new Date("2025-01-01T00:00:00Z"), userId: lina.id }), /ya tiene una ficha|ya está vinculado|ya tiene ficha/i);
    console.log("3. Un usuario no puede tener dos fichas");

    // 4. Noticias: la de hoy avisa una sola vez; la programada avisa el día de su fecha
    const notes = () => db.notification.count({ where: { userId: lina.id, link: "/empleado/noticias" } });
    const now = await db.hrAnnouncement.create({ data: { organizationId: o.id, title: "Hoy", body: "x" } });
    await Promise.all([announceIfDue(A, now.id), announceIfDue(A, now.id)]);
    assert.equal(await notes(), 1, "dos avisos simultáneos de la misma noticia salen una vez");
    const tomorrow = new Date(today().getTime() + 86_400_000);
    const later = await db.hrAnnouncement.create({ data: { organizationId: o.id, title: "Mañana", body: "x", scheduledAt: tomorrow } });
    assert.equal(await announceIfDue(A, later.id), false, "la programada no avisa antes de su fecha");
    await publishScheduledAnnouncements();
    assert.equal(await notes(), 1);
    await db.hrAnnouncement.update({ where: { id: later.id }, data: { scheduledAt: today() } }); // llegó su fecha
    await publishScheduledAnnouncements();
    await publishScheduledAnnouncements(); // la tarea puede correr dos veces sin repetir avisos
    assert.equal(await notes(), 2);
    assert.ok((await db.hrAnnouncement.findUniqueOrThrow({ where: { id: later.id } })).notifiedAt);
    console.log("4. Noticias: avisan una vez; las programadas el día de su fecha");

    console.log("✔ Integridad de RR. HH. y encuestas OK");
  } finally {
    await cleanup();
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
