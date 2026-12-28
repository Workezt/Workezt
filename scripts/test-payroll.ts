import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import {
  days360, daysHiredIn, legalMonthlyHours, legalPayroll, monthCost, monthEmployeeShare, monthlyCost, monthPayments, solidarityRate, payDetails, payWindowsOf, pilaAmount, resolvePayroll, type PayProfile,
} from "@/lib/apps/payroll";
import { payProfile, runPayroll } from "@/lib/apps/payroll-run";
import { createEmployee, publishPayslips, updateEmployee } from "@/lib/apps/hr";

/** Nómina colombiana (traída de OR-K WORK): costo empresa, pagos, prestaciones, liquidación del mes y ficha. */
const P = resolvePayroll(null, 2026); // salario mínimo 1.750.905 · auxilio 249.095 · exonerada
const emp = (o: Partial<PayProfile>): PayProfile => ({ contractType: "INDEFINITE", salaryAmount: 2_000_000, salaryPeriod: "MONTHLY", arlRiskLevel: 1, ...o });

function pure() {
  // Parámetros legales y ajuste manual
  assert.equal(P.minimumWage, 1_750_905);
  assert.equal(P.transportAllowance, 249_095);
  assert.equal(P.exempt, true);
  assert.equal(legalPayroll(2027).outdated, false, "2027: Decretos 1985 y 1986 de 2026");
  assert.deepEqual([legalPayroll(2027).minimumWage, legalPayroll(2027).transportAllowance], [1_927_746, 294_254]);
  assert.equal(legalPayroll(2028).outdated, true, "2028 aún sin decreto: usa el último vigente");
  assert.equal(legalPayroll(2028).minimumWage, 1_927_746);
  const manual = resolvePayroll({ year: 2026, manual: true, minimumWage: 1_800_000, transportAllowance: 250_000, exempt: false }, 2026);
  assert.equal(manual.minimumWage, 1_800_000);
  assert.equal(manual.exempt, false);
  assert.equal(resolvePayroll({ year: 2025, manual: true, minimumWage: 1_800_000, transportAllowance: 250_000 }, 2026).minimumWage, 1_750_905, "el valor manual solo vale para su año");

  // Empleado de 2.000.000, exonerado, riesgo I, con auxilio (≤ 2 salarios mínimos)
  const c = monthlyCost(emp({}), P)!;
  assert.equal(c.kind, "employee");
  const line = (l: string) => c.lines.find((x) => x.label.startsWith(l))?.amount;
  assert.equal(line("Auxilio de transporte"), 249_095);
  assert.equal(line("Pensión empleador"), 240_000);
  assert.equal(line("ARL"), 10_440);
  assert.equal(line("Caja"), 80_000);
  assert.equal(line("Salud empleador"), undefined, "exonerada: sin salud del empleador");
  assert.equal(line("Prima"), 187_350);
  assert.equal(line("Cesantías"), 187_350);
  assert.equal(line("Intereses"), 22_491);
  assert.equal(line("Vacaciones"), 83_400);
  assert.equal(c.company, 3_060_126);
  assert.equal(c.employeeNet, 2_249_095 - 160_000);

  // Sin exoneración suma salud 8.5% e ICBF + SENA
  const ne = monthlyCost(emp({}), { ...P, exempt: false })!;
  assert.equal(ne.company, 3_060_126 + 170_000 + 100_000);
  // Desde 10 salarios mínimos la exoneración no aplica
  assert.equal(monthlyCost(emp({ salaryAmount: 18_000_000 }), P)!.exempt, false);
  // Desde 4 salarios mínimos: fondo de solidaridad 1% y sin auxilio
  const high = monthlyCost(emp({ salaryAmount: 8_000_000 }), P)!;
  assert.equal(high.lines.some((l) => l.label === "Auxilio de transporte"), false);
  assert.equal(high.employeeNet, 8_000_000 - 8_000_000 * 0.09);
  // Remoto: sin auxilio aunque gane poco
  assert.equal(monthlyCost(emp({ transportAllowance: false }), P)!.lines.some((l) => l.label === "Auxilio de transporte"), false);
  // Riesgo V
  assert.equal(monthlyCost(emp({ arlRiskLevel: 5 }), P)!.lines.find((l) => l.label.startsWith("ARL"))!.amount, 139_200);
  // Bono: solo el excedente del 40% cotiza salud y pensión
  const b = monthlyCost(emp({ bonusAmount: 2_000_000 }), P)!;
  assert.equal(b.lines.find((l) => l.label.startsWith("Pensión"))!.amount, 288_000, "IBC 2.400.000");
  assert.ok(b.reference.some((r) => r.label.includes("40%") && r.amount === 400_000));
  // Salario quincenal y por hora se llevan a mensual
  assert.equal(monthlyCost(emp({ salaryAmount: 1_000_000, salaryPeriod: "BIWEEKLY" }), P)!.company, 3_060_126);

  // Contratista y aprendiz
  const k = monthlyCost(emp({ contractType: "CIVIL", salaryAmount: 5_000_000, paysOwnSocialSecurity: true }), P)!;
  assert.equal(k.kind, "contractor");
  assert.equal(k.company, 5_000_000);
  assert.equal(k.socialSecurity.length, 0);
  assert.equal(k.reference[0].amount, 580_440);
  const a = monthlyCost(emp({ contractType: "APPRENTICESHIP", salaryAmount: 1_750_905 }), P)!;
  assert.equal(a.kind, "apprentice");
  assert.equal(a.company, 1_978_908);
  assert.equal(monthlyCost(emp({ salaryAmount: null }), P), null);

  // Planilla PILA: cada fondo prorrateado y redondeado al siguiente $100
  assert.equal(pilaAmount([{ label: "Salud", amount: 80_001 }, { label: "ARL", amount: 10_440 }], 30), 80_100 + 10_500);
  assert.equal(pilaAmount([{ label: "Salud", amount: 90_000 }], 15), 45_000);
  const pila = c.socialSecurity.reduce((x, f) => x + f.amount, 0);
  assert.equal(Math.round(pila), 80_000 + 320_000 + 10_440 + 80_000, "salud 4% + pensión 16% + ARL + caja");

  // Calendario comercial de 30 días
  assert.equal(days360("2026-02-01", "2026-02-28"), 30);
  assert.equal(days360("2026-01-16", "2026-01-31"), 15);
  assert.equal(days360("2026-01-01", "2026-12-31"), 360);
  assert.equal(daysHiredIn({ hireDate: "2026-03-16" }, "2026-03"), 15);
  assert.equal(daysHiredIn({ hireDate: "2026-01-01", terminationDate: "2026-03-10" }, "2026-03"), 10);
  assert.equal(daysHiredIn({ hireDate: "2026-05-01" }, "2026-03"), 0);
  assert.equal(monthCost(emp({ hireDate: "2026-03-16" }), P, "2026-03")!.cost, Math.round(3_060_126 / 2));

  // Pagos: quincenal parte en dos y el bono va entero en la segunda
  const pays = monthPayments(emp({ paymentFrequency: "BIWEEKLY", bonusAmount: 300_000, payWindows: [{ from: 13, to: 15 }, { from: 28, to: 30 }] }), P, "2026-02");
  assert.equal(pays.length, 2);
  assert.equal(pays[0].lines.some((l) => l.label.startsWith("Bono")), false);
  assert.ok(pays[1].lines.some((l) => l.label === "Bono extra (mensual)" && l.amount === 300_000));
  assert.equal(pays[0].gross, 1_000_000 + 124_548);
  assert.equal(pays[0].deductions, 80_000);
  assert.equal(pays[1].due, "2026-02-28", "la ventana pasa del fin de febrero");
  assert.equal(pays[0].net + pays[1].net, 2_000_000 + 249_096 + 300_000 - 160_000);
  assert.equal(monthPayments(emp({ contractType: "CIVIL", paymentFrequency: "PER_DELIVERY" }), P, "2026-02").length, 0);
  assert.deepEqual(payWindowsOf([{ from: 5, to: 1 }, { from: 1, to: 5 }, "x"]), [{ from: 1, to: 5 }]);

  // Prestaciones y liquidación: ingreso el 1 de enero, hoy 11 de diciembre
  const d = payDetails(emp({ hireDate: "2026-01-01" }), P, { today: "2026-12-11", vacationDays: 10 })!;
  const prima = d.benefits.find((x) => x.label === "Prima de diciembre")!;
  assert.equal(prima.amount, Math.round((2_249_095 * 180) / 360));
  assert.equal(prima.due, "2026-12-20");
  assert.equal(d.benefits.find((x) => x.label === "Cesantías 2026")!.amount, 2_249_095);
  assert.equal(d.benefits.find((x) => x.label === "Cesantías 2026")!.due, "2027-02-14");
  assert.equal(d.benefits.find((x) => x.label === "Intereses a cesantías 2026")!.amount, Math.round(2_249_095 * 0.12));
  assert.ok(d.settlement!.lines.some((l) => l.label === "Vacaciones pendientes (10 días)" && l.amount === Math.round((10 * 2_000_000) / 30)));
  // Ingreso a mitad del semestre: prima proporcional
  const late = payDetails(emp({ hireDate: "2026-10-01" }), P, { today: "2026-12-11", vacationDays: 0 })!;
  assert.equal(late.benefits[0].amount, Math.round((2_249_095 * 90) / 360));
  // Contratista y aprendiz no tienen prestaciones
  assert.equal(payDetails(emp({ contractType: "CIVIL", hireDate: "2026-01-01" }), P, { today: "2026-12-11", vacationDays: 0 })!.benefits.length, 0);
  assert.equal(payDetails(emp({ contractType: "APPRENTICESHIP", hireDate: "2026-01-01" }), P, { today: "2026-12-11", vacationDays: 0 })!.benefits.length, 0);
  // Fondo de solidaridad (Ley 797): 1% desde 4 SMMLV, +0,2 puntos por salario desde 16, máximo 2% desde 20
  const sm = P.minimumWage;
  assert.equal(solidarityRate(3.99 * sm, sm), 0);
  assert.equal(solidarityRate(4 * sm, sm), 0.01);
  assert.equal(solidarityRate(15.9 * sm, sm), 0.01);
  assert.equal(solidarityRate(16 * sm, sm), 0.012);
  assert.equal(solidarityRate(19.5 * sm, sm), 0.018);
  assert.equal(solidarityRate(30 * sm, sm), 0.02);
  // 30 M (17,1 SMMLV): 1,4% de solidaridad, y en la PILA va aparte de pensión
  const p30 = monthlyCost(emp({ salaryAmount: 30_000_000 }), P)!;
  assert.equal(p30.employeeNet, Math.round(30_000_000 - 30_000_000 * (0.08 + 0.014)));
  assert.equal(p30.socialSecurity.find((x) => x.label === "Fondo de solidaridad")!.amount, 30_000_000 * 0.014);
  assert.equal(p30.socialSecurity.find((x) => x.label === "Pensión")!.amount, 30_000_000 * 0.16);
  // Tope del IBC en 25 SMMLV: 60 M cotiza sobre 43.772.625
  const cap = 25 * sm;
  const p60 = monthlyCost(emp({ salaryAmount: 60_000_000 }), P)!;
  assert.equal(p60.lines.find((l) => l.label.startsWith("Pensión"))!.amount, Math.round(cap * 0.12));
  assert.equal(p60.employeeNet, Math.round(60_000_000 - cap * 0.1));
  const pay60 = monthPayments(emp({ salaryAmount: 60_000_000 }), P, "2026-03")[0];
  assert.equal(pay60.deductions, Math.round(cap * 0.04) * 2 - Math.round(-cap * 0.02));
  // Lo que se le descuenta a la persona (para la nómina electrónica): solo su parte, proporcional a los días
  const share = monthEmployeeShare(emp({ hireDate: "2026-03-16" }), P, "2026-03")!;
  assert.deepEqual([share.days, share.health, share.pension, share.solidarity, share.transport], [15, 40_000, 40_000, 0, Math.round(249_095 / 2)]);
  assert.equal(monthEmployeeShare(emp({ contractType: "APPRENTICESHIP" }), P, "2026-03"), null);
  console.log("1. costo empresa, exoneración, bono, contratista, aprendiz, PILA, pagos, prestaciones y liquidación: ok");
}

async function cleanup(slugs: string[]) {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: slugs } }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  await prisma.notification.deleteMany(w);
  await prisma.payslip.deleteMany(w);
  await prisma.employee.deleteMany(w);
  await prisma.auditLog.deleteMany(w);
  await prisma.domainEvent.deleteMany(w);
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
}

async function main() {
  pure();
  await cleanup(["test-payroll", "test-payroll-b"]);
  const o = await prisma.organization.create({ data: { slug: "test-payroll", name: "Test Nómina", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: "test-payroll-b", name: "Otra", status: "ACTIVE" } });
  const db = tenantDb(o.id);
  const ctx: ExecContext = { orgId: o.id, db, actorId: null };
  const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

  // Ficha completa: se guarda y lo que no viene no se toca
  const { employee: ana } = await createEmployee(ctx, {
    name: "Ana", position: "Analista", hireDate: day("2026-01-01"), salaryAmount: 2_000_000, salaryPeriod: "MONTHLY", contractType: "INDEFINITE",
    documentType: "CC", city: "Medellín", arlRiskLevel: 2, severanceFund: "Protección", compensationFund: "Comfama", paymentFrequency: "BIWEEKLY",
    payWindows: [{ from: 13, to: 15 }, { from: 28, to: 30 }], bonusAmount: 100_000, bankName: "Bancolombia", bankAccountType: "SAVINGS", bankAccountNumber: "1234567890",
    emergencyContact: "Luz", emergencyRelation: "Madre",
  });
  assert.equal(ana.arlRiskLevel, 2);
  assert.equal(ana.paymentFrequency, "BIWEEKLY");
  await updateEmployee(ctx, ana.id, { name: "Ana", position: "Analista sénior", hireDate: day("2026-01-01") });
  const after = await db.employee.findFirstOrThrow({ where: { id: ana.id } });
  assert.equal(Number(after.salaryAmount), 2_000_000, "sin salario en el formulario, el salario no se borra");
  assert.equal(after.bankAccountNumber, "1234567890");
  assert.equal(after.city, "Medellín");
  assert.equal(after.emergencyRelation, "Madre");
  await assert.rejects(() => updateEmployee(ctx, ana.id, { name: "Ana", position: "x", hireDate: day("2026-01-01"), arlRiskLevel: 6 }), /riesgo/i);
  await assert.rejects(() => updateEmployee(ctx, ana.id, { name: "Ana", position: "x", hireDate: day("2026-01-01"), payWindows: [{ from: 20, to: 5 }] }), /días de pago/i);
  await assert.rejects(() => updateEmployee(ctx, ana.id, { name: "Ana", position: "x", hireDate: day("2026-01-01"), contractType: "INDEFINITE", paymentFrequency: "PER_DELIVERY" }), /laboral/i);

  const { employee: beto } = await createEmployee(ctx, { name: "Beto", position: "Auxiliar", hireDate: day("2026-03-16"), salaryAmount: 1_750_905, contractType: "FIXED_TERM", contractEndDate: day("2027-03-15"), payWindows: [{ from: 28, to: 30 }] });
  await createEmployee(ctx, { name: "Caro", position: "Diseñadora", hireDate: day("2026-01-01"), salaryAmount: 4_000_000, contractType: "CIVIL", paymentFrequency: "PER_DELIVERY" });
  await createEmployee(ctx, { name: "Dani", position: "Pasante", hireDate: day("2026-01-01") });
  await createEmployee(ctx, { name: "Eva", position: "Ventas", hireDate: day("2026-04-01"), salaryAmount: 3_000_000 });

  // Liquidar marzo: Ana dos quincenas, Beto entra el 16 (medio mes), Caro por cuenta de cobro y Dani sin salario se omiten, Eva aún no entra
  const r = await runPayroll(ctx, "2026-03", null);
  assert.deepEqual(r.created.map((x) => x.period).sort(), ["2026-03", "2026-03 Q1", "2026-03 Q2"]);
  assert.ok(r.skipped.some((x) => x.name === "Caro" && /cuenta de cobro/.test(x.reason)));
  assert.ok(r.skipped.some((x) => x.name === "Dani" && /sin salario/.test(x.reason)));
  assert.equal(r.created.some((x) => x.name === "Eva"), false);
  const slips = await db.payslip.findMany({ where: { period: { startsWith: "2026-03" } }, orderBy: { period: "asc" } });
  const anaQ1 = slips.find((s) => s.employeeId === ana.id && s.period === "2026-03 Q1")!;
  const anaQ2 = slips.find((s) => s.employeeId === ana.id && s.period === "2026-03 Q2")!;
  assert.equal(Number(anaQ1.grossAmount), 1_000_000 + 124_548);
  assert.equal(Number(anaQ1.deductions), 80_000);
  assert.equal(Number(anaQ2.grossAmount), 1_000_000 + 124_548 + 100_000, "el bono va con la segunda quincena");
  assert.equal(anaQ2.paymentDueDate?.toISOString().slice(0, 10), "2026-03-30");
  // El desprendible solo muestra lo que se le descuenta a la persona (4% + 4%), no los aportes de la empresa
  assert.equal(Number(anaQ1.epsAmount), 40_000, "salud 4% de la quincena");
  assert.equal(Number(anaQ1.pensionAmount), 40_000, "pensión 4% de la quincena");
  assert.equal(anaQ1.arlAmount, null, "la ARL la paga la empresa: no va como descuento");
  assert.equal(anaQ1.status, "DRAFT", "la liquidación queda en borrador");
  assert.ok((anaQ1.lines as { label: string }[]).some((l) => l.label === "Auxilio de transporte"), "detalle por concepto");
  const betoSlip = slips.find((s) => s.employeeId === beto.id)!;
  const betoFull = monthPayments(payProfile(beto), P, "2026-03")[0];
  // Cada concepto se redondea por separado en el desprendible: puede variar un peso frente al total redondeado
  assert.ok(Math.abs(Number(betoSlip.grossAmount) - Math.round(betoFull.gross / 2)) <= 1, "entró el 16: medio mes");
  assert.equal(betoSlip.isPaid, false);

  // Volver a liquidar no duplica
  const again = await runPayroll(ctx, "2026-03", null);
  assert.equal(again.created.length, 0);
  assert.equal(await db.payslip.count({ where: { period: { startsWith: "2026-03" } } }), 3);
  await assert.rejects(() => runPayroll(ctx, "2026-13", null), /Mes inválido/);

  // Otra empresa no ve ni liquida a estas personas
  const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };
  assert.equal((await runPayroll(ctxB, "2026-03", null)).created.length, 0);
  assert.equal(await prisma.payslip.count({ where: { organizationId: ob.id } }), 0);
  // Retiro a mitad de mes: recibe su último pago, y el bono (mensual) va por los días del mes
  const { employee: fede } = await createEmployee(ctx, { name: "Fede", position: "Bodega", hireDate: day("2026-01-01"), salaryAmount: 2_000_000, contractType: "INDEFINITE", paymentFrequency: "BIWEEKLY", bonusAmount: 300_000 });
  await db.employee.update({ where: { id: fede.id }, data: { status: "TERMINATED", terminationDate: day("2026-04-15") } });
  const apr = await runPayroll(ctx, "2026-04", null);
  assert.deepEqual(apr.created.filter((x) => x.name === "Fede").map((x) => x.period), ["2026-04 Q1"], "se retiró el 15: solo la primera quincena");
  const fedeQ1 = await db.payslip.findFirstOrThrow({ where: { employeeId: fede.id, period: "2026-04 Q1" } });
  assert.equal(Number(fedeQ1.grossAmount), 1_000_000 + 124_548 + 150_000, "salario y auxilio de la quincena + bono de 15 días");
  // Ingreso a mitad de la segunda quincena: el bono va por los días del mes, no por los de la quincena
  const { employee: gabi } = await createEmployee(ctx, { name: "Gabi", position: "Ventas", hireDate: day("2026-05-21"), salaryAmount: 2_000_000, contractType: "INDEFINITE", paymentFrequency: "BIWEEKLY", bonusAmount: 300_000 });
  await runPayroll(ctx, "2026-05", null);
  const gabiQ2 = await db.payslip.findFirstOrThrow({ where: { employeeId: gabi.id, period: "2026-05 Q2" } });
  assert.equal(Number(gabiQ2.grossAmount), Math.round((1_000_000 + 124_548) * 10 / 15) + 100_000, "10 días: bono 300.000 × 10/30");
  // Ya retirado en meses anteriores: no vuelve a salir
  assert.equal((await runPayroll(ctx, "2026-06", null)).created.some((x) => x.name === "Fede"), false);
  console.log("2. ficha completa, validaciones y liquidación del mes (quincenas, ingreso a mitad de mes, sin duplicar, aislamiento): ok");

  // ── 3. Revisión legal: retiro, mínimo, integral, horas legales, novedades y publicación ──
  const base3 = { position: "Operario", hireDate: day("2026-01-01") };
  // Término fijo exige su fin pactado; el fin pactado no es la fecha de retiro
  await assert.rejects(() => createEmployee(ctx, { name: "Sin fin", ...base3, contractType: "FIXED_TERM", salaryAmount: 2_000_000 }), /término fijo/);
  const { employee: hugo } = await createEmployee(ctx, { name: "Hugo", ...base3, contractType: "FIXED_TERM", contractEndDate: day("2027-06-30"), salaryAmount: 2_000_000 });
  assert.equal(hugo.terminationDate, null);
  await assert.rejects(() => updateEmployee(ctx, hugo.id, { name: "Hugo", ...base3, status: "TERMINATED", terminationReason: null }), /motivo del retiro/);
  const ret = await updateEmployee(ctx, hugo.id, { name: "Hugo", ...base3, status: "TERMINATED", terminationReason: "RESIGNATION", terminationDate: day("2026-07-10") });
  assert.equal(ret.employee.terminationDate?.toISOString().slice(0, 10), "2026-07-10", "retiro real, no el fin del contrato");
  assert.equal(ret.employee.contractEndDate?.toISOString().slice(0, 10), "2027-06-30");
  assert.equal((await runPayroll(ctx, "2026-08", null)).created.some((x) => x.name === "Hugo"), false, "retirado en julio: no sale en agosto aunque el contrato iba hasta 2027");
  // Salario mínimo y salario integral
  await assert.rejects(() => createEmployee(ctx, { name: "Bajo", ...base3, salaryAmount: 500_000 }), /salario mínimo/);
  await createEmployee(ctx, { name: "Medio tiempo", ...base3, salaryAmount: 900_000, workSchedule: "PART_TIME" });
  await assert.rejects(() => createEmployee(ctx, { name: "Integral bajo", ...base3, salaryAmount: 10_000_000, integralSalary: true }), /integral/);
  const { employee: ines } = await createEmployee(ctx, { name: "Inés", ...base3, salaryAmount: 26_000_000, integralSalary: true });
  const ic = monthlyCost(payProfile(ines), P)!;
  assert.ok(!ic.lines.some((l) => /Prima|Cesantías|Auxilio/.test(l.label)), "integral: sin prima, cesantías ni auxilio");
  assert.equal(ic.lines.find((l) => /Pensión empleador/.test(l.label))!.amount, Math.round(26_000_000 * 0.7 * 0.12), "cotiza sobre el 70%");
  // Horas del mes legal (Ley 2101): 42 h semanales desde el 15 de julio de 2026 → 210 h
  assert.equal(legalMonthlyHours("2026-07-15"), 210);
  assert.equal(legalMonthlyHours("2026-07-14"), 220);
  assert.equal(legalMonthlyHours("2023-01-01"), 240);
  await assert.rejects(() => createEmployee(ctx, { name: "Hora baja", ...base3, salaryAmount: 5_000, salaryPeriod: "HOURLY", workSchedule: "HOURLY" }), /hora mínima/);
  // Documento repetido aunque esté escrito con puntos
  await createEmployee(ctx, { name: "Juana", ...base3, documentNumber: "1.023.456.789" });
  await assert.rejects(() => createEmployee(ctx, { name: "Juana bis", ...base3, documentNumber: "1023456789" }), /Ya existe un colaborador con este documento/);
  // Novedades: incapacidad general (66.67%), licencia no remunerada y horas extra entran en la liquidación
  const { employee: kike } = await createEmployee(ctx, { name: "Kike", ...base3, salaryAmount: 3_000_000 });
  const tor = (type: string, from: string, to: string, extra: object = {}) => db.timeOffRequest.create({ data: { organizationId: o.id, employeeId: kike.id, type, startDate: day(from), endDate: day(to), durationDays: 1, status: "APPROVED", ...extra } });
  await tor("INCAPACITY", "2026-09-03", "2026-09-06", { incapacityType: "ENFERMEDAD_GENERAL" });
  await tor("UNPAID", "2026-09-10", "2026-09-11");
  await tor("VACATION", "2026-09-20", "2026-09-22");
  await db.overtimeRequest.create({ data: { organizationId: o.id, employeeId: kike.id, date: day("2026-09-15"), startTime: "18:00", endTime: "20:00", hours: 2, overtimeType: "DIURNA", status: "APPROVED" } });
  await runPayroll(ctx, "2026-09", null);
  const ks = await db.payslip.findFirstOrThrow({ where: { employeeId: kike.id, period: "2026-09" } });
  const kl = ks.lines as { label: string; amount: number; kind: string }[];
  assert.equal(kl.find((l) => l.label === "Salario")!.amount, 2_400_000, "30 − 4 incapacidad − 2 no remunerados = 24 días");
  assert.equal(kl.find((l) => /Incapacidad enfermedad general/.test(l.label))!.amount, Math.round(100_000 * (2 / 3) * 4), "4 días al 66.67%");
  assert.equal(kl.find((l) => l.label === "Horas extra diurnas")!.amount, Math.round((3_000_000 / 210) * 2 * 1.25), "2 h × 1.25 sobre la hora del mes legal de 210 h");
  assert.equal(ks.status, "DRAFT");
  // El borrador no lo ve la persona; al publicarlo sí
  assert.equal(await publishPayslips(ctx, { period: "2026-09" }) > 0, true);
  assert.equal((await db.payslip.findFirstOrThrow({ where: { id: ks.id } })).status, "PUBLISHED");
  console.log("3. retiro real vs fin del contrato, mínimo, integral, horas legales, documento, novedades y publicación: ok");

  await cleanup(["test-payroll", "test-payroll-b"]);
  console.log("✓ Nómina colombiana");
}

main().then(() => prisma.$disconnect(), async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
