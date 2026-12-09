import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hasPermission } from "@/lib/core/permissions";
import { ensureBaseRoles } from "@/lib/templates/apply";
import {
  calcVacationBalance, cancelOwnRequest, canManageTicket, canReadHrFile, commentTicket, createEmployee, createPayslip, createTicket,
  decideBenefit, decideCertificate, decideOvertime, decideTimeOff, requestBenefit, requestCertificate, requestOvertime, requestTimeOff,
  revokeTimeOff, today, updateEmployee, updateTicket,
} from "@/lib/apps/hr";

/** Talento humano y portal del colaborador: flujos completos y accesos indebidos. */
const SLUG = "test-hr-portal";
const EMAILS = ["admin@test-hr-portal.local", "jefe@test-hr-portal.local", "ana@test-hr-portal.local", "luis@test-hr-portal.local", "rrhh@test-hr-portal.local", "nueva@test-hr-portal.local"];
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const ok = (n: number, msg: string) => console.log(`${n}. ${msg}: ok`);

async function cleanup() {
  const o = await prisma.organization.findUnique({ where: { slug: SLUG } });
  if (o) {
    const w = { where: { organizationId: o.id } };
    // Hijos primero por si alguna relación no borra en cascada
    for (const m of ["hrTicketEvent", "hrTicketComment", "hrTicket", "hrRequestCategory", "benefitRequest", "benefit", "certificateRequest", "payslip", "overtimeRequest", "timeOffRequest", "fileObject", "employee", "orgUnit", "notification", "auditLog", "domainEvent", "sequence", "membership", "role"] as const) {
      await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany(w);
    }
    await prisma.organization.delete({ where: { id: o.id } });
  }
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Test RR. HH. portal", status: "ACTIVE" } });
  const db = tenantDb(o.id);
  const base: ExecContext = { orgId: o.id, db, actorId: null };
  try {
    await ensureBaseRoles(base);
    const owner = await db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const empRole = await db.role.findFirstOrThrow({ where: { key: "EMPLOYEE" } });
    const [uAdmin, uJefe, uAna, uLuis, uRrhh] = await Promise.all(EMAILS.slice(0, 5).map((email, i) => prisma.user.create({ data: { email, name: ["Admin", "Jefe", "Ana", "Luis", "RRHH"][i], passwordHash: "x" } })));
    await db.membership.create({ data: { organizationId: o.id, userId: uAdmin.id, roleId: owner.id } });
    for (const u of [uJefe, uAna, uLuis, uRrhh]) await db.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: empRole.id } });

    const as = (userId: string, perms: string[]) => ({ ...base, actorId: userId, permissions: perms, can: (p: string) => hasPermission(perms, p) }) as unknown as OrgContext;
    const A = as(uAdmin.id, ["*"]);
    const JEFE = as(uJefe.id, ["hr.portal"]); // jefe inmediato sin permisos de RR. HH.
    const ANA = as(uAna.id, ["hr.portal"]);
    const LUIS = as(uLuis.id, ["hr.portal"]);
    // RR. HH. que gestiona fichas pero no ve nómina
    const RRHH = as(uRrhh.id, ["hr.portal", "hr.employees.read", "hr.employees.write", "hr.tickets.read"]);

    const dep = await db.orgUnit.create({ data: { organizationId: o.id, kind: "DEPARTMENT", name: "Planta" } });
    const hire = new Date(today().getTime() - 400 * 86_400_000); // ~16 días causados
    const jefe = (await createEmployee(A, { name: "Jefe", position: "Gerente", hireDate: hire, userId: uJefe.id, departmentId: dep.id })).employee;
    const ana = (await createEmployee(A, { name: "Ana", position: "Operaria", hireDate: hire, userId: uAna.id, managerId: jefe.id, departmentId: dep.id, salaryAmount: 2_000_000 })).employee;
    const luis = (await createEmployee(A, { name: "Luis", position: "Operario", hireDate: hire, userId: uLuis.id, managerId: jefe.id, departmentId: dep.id, salaryAmount: 1_800_000 })).employee;

    // ── 1. Ficha de colaborador: validaciones ──
    await assert.rejects(createEmployee(A, { name: "", position: "X", hireDate: hire }), /Nombre obligatorio/);
    await assert.rejects(createEmployee(A, { name: "X", position: "X", hireDate: D("2025-01-10"), terminationDate: D("2025-01-01") }), /retiro no puede ser anterior/);
    await assert.rejects(createEmployee(A, { name: "X", position: "X", hireDate: hire, salaryAmount: -5 }), /Salario inválido/);
    await assert.rejects(createEmployee(A, { name: "X", position: "X", hireDate: hire, status: "JUBILADO" }), /Estado inválido/);
    await assert.rejects(createEmployee(A, { name: "X", position: "X", hireDate: hire, contractType: "RARO" }), /contrato inválido/);
    await assert.rejects(createEmployee(A, { name: "X", position: "X", hireDate: hire, userId: uAna.id }), /ya tiene ficha/);
    await assert.rejects(updateEmployee(A, jefe.id, { name: "Jefe", position: "Gerente", hireDate: hire, managerId: ana.id }), /ciclo/);
    const nueva = await createEmployee(A, { name: "Nueva", position: "Aux", hireDate: hire, email: EMAILS[5], documentNumber: "99887766", createAccount: true });
    assert.equal(nueva.tempPassword, "99887766");
    assert.equal((await db.membership.findFirstOrThrow({ where: { userId: nueva.employee.userId! }, include: { role: true } })).role.key, "EMPLOYEE");
    ok(1, "crear/editar colaborador con validaciones y cuenta de portal");

    // ── 2. Ausencias: validaciones ──
    const t0 = today();
    const plus = (n: number) => new Date(t0.getTime() + n * 86_400_000);
    await assert.rejects(requestTimeOff(ANA, ana.id, { type: "PERMIT", subType: "OTRO", startDate: plus(10), endDate: plus(8) }), /igual o posterior/);
    await assert.rejects(requestTimeOff(ANA, ana.id, { type: "PERMIT", subType: "OTRO", startDate: plus(-3), endDate: plus(-2) }), /fechas pasadas/);
    await assert.rejects(requestTimeOff(ANA, ana.id, { type: "PERMIT", subType: "HORAS", startDate: plus(5), endDate: plus(7), startTime: "08:00", endTime: "10:00" }), /un solo día/);
    await assert.rejects(requestTimeOff(ANA, ana.id, { type: "PERMIT", subType: "HORAS", startDate: plus(5), endDate: plus(5), startTime: "10:00", endTime: "08:00" }), /posterior a la de salida/);
    await assert.rejects(requestTimeOff(ANA, ana.id, { type: "INCAPACITY", startDate: plus(-2), endDate: plus(-1) }), /soporte/);
    await assert.rejects(requestTimeOff(ANA, ana.id, { type: "VACATION", startDate: plus(30), endDate: plus(90) }), /suficientes días/);
    ok(2, "ausencias: fechas invertidas, pasadas, permiso por horas de varios días y saldo insuficiente se rechazan");

    // ── 3. Ausencias: doble envío simultáneo no duplica ni deja saldo negativo ──
    const start = plus(40), end = plus(46);
    const race = await Promise.allSettled([1, 2, 3].map(() => requestTimeOff(ANA, ana.id, { type: "VACATION", startDate: start, endDate: end })));
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1, "solo una de las solicitudes simultáneas debe quedar");
    const vac = (race.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ id: string; durationDays: number }>).value;
    assert.equal(await db.timeOffRequest.count({ where: { employeeId: ana.id, type: "VACATION" } }), 1);
    const balBefore = calcVacationBalance(hire, await db.timeOffRequest.findMany({ where: { employeeId: ana.id } }));
    assert.ok(balBefore.diasDisponibles >= 0);
    ok(3, "tres envíos simultáneos de vacaciones → queda una sola solicitud");

    // ── 4. Decidir: permisos, propia solicitud y concurrencia ──
    await assert.rejects(decideTimeOff(LUIS, vac.id, "APPROVED"), /Solo talento humano o el jefe/);
    await assert.rejects(decideTimeOff(ANA, vac.id, "APPROVED"), /Solo talento humano o el jefe|propia solicitud/);
    await assert.rejects(decideTimeOff(JEFE, vac.id, "REJECTED", ""), /motivo de rechazo/);
    const dbl = await Promise.allSettled([decideTimeOff(JEFE, vac.id, "APPROVED"), decideTimeOff(A, vac.id, "APPROVED")]);
    assert.equal(dbl.filter((r) => r.status === "fulfilled").length, 1, "una sola aprobación debe ganar");
    assert.equal((await db.timeOffRequest.findUniqueOrThrow({ where: { id: vac.id } })).status, "APPROVED");
    await assert.rejects(decideTimeOff(A, vac.id, "REJECTED", "tarde"), /ya fue decidida/);
    // El jefe sin permiso de RR. HH. recibió el aviso con un enlace que sí puede abrir
    const bossNote = await db.notification.findFirstOrThrow({ where: { userId: uJefe.id, title: { contains: "solicitada por Ana" } } });
    assert.equal(bossNote.link, "/empleado/equipo");
    assert.equal((await db.notification.findFirstOrThrow({ where: { userId: uAdmin.id, title: { contains: "solicitada por Ana" } } })).link, "/hr/inbox");
    ok(4, "aprobación: solo jefe o RR. HH., sin dobles aprobaciones y avisos con enlace correcto");

    // ── 5. Revocar devuelve los días; Luis no puede revocar ni cancelar lo de Ana ──
    await assert.rejects(revokeTimeOff(LUIS, vac.id, "x"), /Solo talento humano o el jefe/);
    await assert.rejects(revokeTimeOff(JEFE, vac.id, "  "), /motivo/);
    const taken = calcVacationBalance(hire, await db.timeOffRequest.findMany({ where: { employeeId: ana.id } })).diasTomados;
    assert.equal(taken, vac.durationDays);
    await revokeTimeOff(JEFE, vac.id, "Cambio de planes");
    assert.equal(calcVacationBalance(hire, await db.timeOffRequest.findMany({ where: { employeeId: ana.id } })).diasTomados, 0);
    await assert.rejects(revokeTimeOff(JEFE, vac.id, "otra vez"), /Solo se anulan ausencias aprobadas/);
    const pend = await requestTimeOff(ANA, ana.id, { type: "PERMIT", subType: "OTRO", startDate: plus(60), endDate: plus(60) });
    await assert.rejects(cancelOwnRequest(LUIS, "timeOff", pend.id), /pendientes propias/);
    await cancelOwnRequest(ANA, "timeOff", pend.id);
    ok(5, "revocar devuelve saldo; otro colaborador no revoca ni cancela solicitudes ajenas");

    // ── 6. Horas extras ──
    const ayer = plus(-1);
    await assert.rejects(requestOvertime(ANA, ana.id, { date: plus(2), startTime: "18:00", endTime: "20:00", overtimeType: "DIURNA" }), /después de trabajarlas/);
    await assert.rejects(requestOvertime(ANA, ana.id, { date: ayer, startTime: "06:00", endTime: "20:00", overtimeType: "DIURNA" }), /12 horas/);
    await assert.rejects(requestOvertime(ANA, ana.id, { date: ayer, startTime: "18:00", endTime: "20:00", overtimeType: "NADA" }), /inválido/);
    const otRace = await Promise.allSettled([1, 2].map(() => requestOvertime(ANA, ana.id, { date: ayer, startTime: "18:00", endTime: "20:00", overtimeType: "DIURNA" })));
    assert.equal(otRace.filter((r) => r.status === "fulfilled").length, 1);
    const ot = (otRace.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ id: string }>).value;
    await assert.rejects(requestOvertime(ANA, ana.id, { date: ayer, startTime: "19:00", endTime: "21:00", overtimeType: "DIURNA" }), /ese horario/);
    await assert.rejects(decideOvertime(LUIS, ot.id, "APPROVED"), /Solo talento humano o el jefe/);
    await decideOvertime(JEFE, ot.id, "APPROVED");
    await assert.rejects(decideOvertime(A, ot.id, "REJECTED", "no"), /Ya fue decidida/);
    ok(6, "horas extras: futuras, >12 h, cruces y dobles envíos se rechazan; solo el jefe/RR. HH. decide");

    // ── 7. Beneficios y certificados ──
    const ben = await db.benefit.create({ data: { organizationId: o.id, title: "Bono educativo", description: "d" } });
    const bRace = await Promise.allSettled([1, 2].map(() => requestBenefit(ANA, ana.id, ben.id)));
    assert.equal(bRace.filter((r) => r.status === "fulfilled").length, 1);
    const br = (bRace.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ id: string }>).value;
    await assert.rejects(decideBenefit(JEFE, br.id, "APPROVED"), /hr.approve/);
    await decideBenefit(A, br.id, "APPROVED");
    const cRace = await Promise.allSettled([1, 2].map(() => requestCertificate(ANA, ana.id, true)));
    assert.equal(cRace.filter((r) => r.status === "fulfilled").length, 1);
    const cert = (cRace.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ id: string }>).value;
    await assert.rejects(decideCertificate(RRHH, cert.id, "APPROVED"), /hr.payroll.write/);
    await decideCertificate(A, cert.id, "APPROVED");
    await assert.rejects(decideCertificate(A, cert.id, "APPROVED"), /ya decidida/);
    ok(7, "beneficios y certificados: sin duplicados simultáneos y decisión solo con permiso");

    // ── 8. Nómina ──
    await assert.rejects(createPayslip(A, { employeeId: ana.id, period: "2026-11", grossAmount: -1, deductions: 0 }), /Devengado/);
    await assert.rejects(createPayslip(A, { employeeId: ana.id, period: "2026-11", grossAmount: 100, deductions: 200 }), /Deducciones/);
    await assert.rejects(createPayslip(A, { employeeId: ana.id, period: "2026-11", grossAmount: 100, deductions: 0, epsAmount: -4 }), /aportes/);
    const pRace = await Promise.allSettled([1, 2].map(() => createPayslip(A, { employeeId: ana.id, period: "2026-11", grossAmount: 2_000_000, deductions: 160_000 })));
    assert.equal(pRace.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(await db.payslip.count({ where: { employeeId: ana.id, period: "2026-11" } }), 1);
    const slip = await db.payslip.findFirstOrThrow({ where: { employeeId: ana.id } });
    assert.equal(Number(slip.netAmount), 1_840_000);
    const paid = await db.payslip.updateMany({ where: { id: slip.id, isPaid: false }, data: { isPaid: true, paidAt: new Date() } });
    const again = await db.payslip.updateMany({ where: { id: slip.id, isPaid: false }, data: { isPaid: true, paidAt: new Date() } });
    assert.equal(paid.count + again.count, 1);
    ok(8, "nómina: valores negativos o incoherentes se rechazan, sin desprendibles duplicados, pago una sola vez");

    // ── 9. Archivos: nadie abre lo de otro ──
    const fSlip = { entityType: "hr_payslip", entityId: slip.id, uploadedById: uAdmin.id };
    assert.equal(await canReadHrFile(ANA, fSlip), true);
    assert.equal(await canReadHrFile(LUIS, fSlip), false);
    assert.equal(await canReadHrFile(JEFE, fSlip), false, "el jefe no ve la nómina de su equipo");
    const inc = await requestTimeOff(A, luis.id, { type: "INCAPACITY", startDate: plus(-3), endDate: plus(-2) }, { byHr: true });
    const fInc = { entityType: "hr_time_off", entityId: inc.id, uploadedById: uAdmin.id };
    assert.equal(await canReadHrFile(JEFE, fInc), true, "el jefe ve el soporte de su equipo");
    assert.equal(await canReadHrFile(ANA, fInc), false);
    ok(9, "adjuntos de nómina e incapacidad: solo el dueño, su jefe (ausencias) o RR. HH.");

    // ── 10. Vincular otro usuario a una ficha con nómina exige permiso de nómina ──
    await assert.rejects(updateEmployee(RRHH, ana.id, { name: "Ana", position: "Operaria", hireDate: hire, managerId: jefe.id, departmentId: dep.id, userId: uRrhh.id }), /requiere permiso de nómina/);
    assert.equal((await db.employee.findUniqueOrThrow({ where: { id: ana.id } })).userId, uAna.id);
    ok(10, "RR. HH. sin permiso de nómina no puede apropiarse del portal de una ficha con desprendibles");

    // ── 11. Centro de solicitudes: un compañero del mismo departamento no ve ni toca la solicitud ──
    const cat = await db.hrRequestCategory.create({ data: { organizationId: o.id, name: "Nómina", fieldsSchema: [], allowedDepartmentIds: [dep.id] } });
    const tk = await createTicket(ANA, { categoryId: cat.id, subject: "Descuento raro", description: "Me descontaron de más", responsibleId: uJefe.id });
    assert.equal(await canManageTicket(LUIS, tk), false);
    await assert.rejects(updateTicket(LUIS, tk.id, { status: "FINALIZADO" }), /No autorizado/);
    await assert.rejects(commentTicket(LUIS, tk.id, "chisme"), /No autorizado/);
    assert.equal(await canReadHrFile(LUIS, { entityType: "hr_ticket", entityId: tk.id, uploadedById: uAna.id }), false);
    assert.equal(await canReadHrFile(RRHH, { entityType: "hr_ticket", entityId: tk.id, uploadedById: uAna.id }), true);
    // El responsable sin permisos de RR. HH. recibe un enlace del portal
    assert.equal((await db.notification.findFirstOrThrow({ where: { userId: uJefe.id, title: { contains: tk.code } } })).link, `/empleado/solicitudes/${tk.id}`);
    await assert.rejects(updateTicket(ANA, tk.id, { status: "FINALIZADO" }), /Solo puedes cancelar/);
    await commentTicket(JEFE, tk.id, "Lo reviso");
    assert.equal((await db.notification.findFirstOrThrow({ where: { userId: uAna.id, title: { contains: "Nuevo comentario" } } })).link, `/empleado/solicitudes/${tk.id}`);
    await updateTicket(JEFE, tk.id, { status: "FINALIZADO" });
    ok(11, "solicitudes: solo solicitante, responsable o RR. HH.; avisos con enlace que cada quien puede abrir");

    // ── 12. Retiro: cancela pendientes y quita el acceso de Colaborador ──
    const p2 = await requestTimeOff(LUIS, luis.id, { type: "PERMIT", subType: "OTRO", startDate: plus(70), endDate: plus(70) });
    const { notes } = await updateEmployee(A, luis.id, { name: "Luis", position: "Operario", hireDate: hire, managerId: jefe.id, departmentId: dep.id, status: "TERMINATED", userId: uLuis.id });
    assert.ok(notes.some((n) => /desactivó su acceso/.test(n)));
    assert.equal((await db.timeOffRequest.findUniqueOrThrow({ where: { id: p2.id } })).status, "CANCELLED");
    assert.equal((await db.membership.findFirstOrThrow({ where: { userId: uLuis.id } })).status, "DISABLED");
    await assert.rejects(requestTimeOff(A, luis.id, { type: "PERMIT", subType: "OTRO", startDate: plus(80), endDate: plus(80) }), /retirado/);
    ok(12, "retiro: pendientes cancelados, acceso desactivado y sin nuevas solicitudes");

    console.log("\nTalento humano y portal: todo ok");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
