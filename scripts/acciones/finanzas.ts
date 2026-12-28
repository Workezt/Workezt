import { type Kit, load, pdf, plus, png } from "./kit";
import { asiento, cuadra, idOf, journal, n, neto, r2, saldo, same, sync, ymd } from "./contabilidad";
import { addMonths } from "@/lib/apps/finance";
import { advanceBalances, fundStatus } from "@/lib/apps/expense-reports";

/** IVA incluido en un valor, al centavo (calculado aquí, no con la función de la app). */
const iva = (total: number, rate: number) => r2(total - total / (1 + rate / 100));

export async function run(k: Kit) {
  const F = await load("app/(app)/finance/actions.ts"), R = await load("app/(app)/finance/reports/actions.ts");
  const bank = await journal(k, "BANK"), cash = await journal(k, "CASH"), today = plus(0), ym = today.slice(0, 7);
  const exp = (description: string) => k.db.finExpense.findFirstOrThrow({ where: { description }, orderBy: { createdAt: "desc" } });
  const inc = (description: string) => k.db.finIncome.findFirstOrThrow({ where: { description } });

  // ── Gastos ──
  const base = { spentOn: today, category: "utilities", amount: "1.190.000", taxRate: "19", supplierId: k.suppliers[0].id, journalId: cash.id, paid: "1", description: "Energía", customerId: k.customers[0].id };
  await k.act("finanzas", F.addExpense, base);
  let e = await exp("Energía");
  k.check("addExpense", same(e.amount, 1_190_000) && same(e.taxAmount, 190_000) && e.vendor === "Proveedor 0" && e.journalId === cash.id && e.customerId === k.customers[0].id && ymd(e.spentOn) === today, `gasto ${JSON.stringify(e)}`);
  await k.act("finanzas", F.editExpense, { ...base, id: e.id, amount: "1.000.000", taxRate: "5" });
  const e1 = await exp("Energía"); k.check("editExpense", e1.id === e.id && same(e1.taxAmount, iva(1_000_000, 5)) && e1.supplierId === k.suppliers[0].id && e1.customerId === k.customers[0].id, "sin contabilizar debía cambiarse en su lugar");
  await sync(k);
  await asiento(k, "addExpense", "fin_expense", e.id, { "5135": 952_380.95, "240810": 47_619.05, "1105": -1_000_000 });
  const r = await k.act("finanzas", F.editExpense, { ...base, id: e.id, amount: "595000", paid: "0" });
  e = await exp("Energía"); k.check("editExpense", idOf(r) === e.id && e.id !== e1.id && !e.paid && !e.journalId, "contabilizado: debía rehacerse y quedar por pagar");
  await sync(k);
  await asiento(k, "editExpense", "fin_expense", e.id, { "5135": 500_000, "240810": 95_000, "2335": -595_000 });
  k.check("editExpense", (await neto(k, "fin_expense", e1.id)).count === 0, "el asiento viejo seguía vigente");
  await k.act("finanzas", F.addExpense, { ...base, taxRate: "", taxAmount: "500", amount: "10.000", description: "IVA a mano" });
  k.check("addExpense", same((await exp("IVA a mano")).taxAmount, 500), "IVA escrito a mano");
  for (const [x, re] of [[{ amount: "" }, /mayor que cero|valor/i], [{ amount: "0" }, /mayor que cero/], [{ amount: "-5" }, /valor|negativ|cero/i], [{ category: "nada" }, /Categoría inválida/], [{ spentOn: "2026-02-31" }, /Fecha inválida/], [{ taxRate: "", taxAmount: "2000000" }, /menor que el valor/], [{ taxRate: "7" }, /Tarifa/], [{ supplierId: "x" }, /Proveedor no encontrado/], [{ journalId: "x" }, /banco o caja/], [{ customerId: "x" }, /Cliente no encontrado/]] as const)
    await k.act("finanzas", F.addExpense, { ...base, description: "Malo", ...x }, { fails: re });
  k.check("addExpense", !(await k.db.finExpense.count({ where: { description: "Malo" } })), "se guardó un gasto rechazado");
  await k.act("ventas", F.addExpense, base, { fails: /permiso/i });
  await k.act("ajeno", F.editExpense, { ...base, supplierId: "", journalId: "", customerId: "", id: e.id }, { fails: /ya no existe|no encontrad/i });
  await k.act("ajeno", F.deleteExpense, { id: e.id }, { fails: /ya no existe|no encontrad/i });
  const del = await k.act("finanzas", F.deleteExpense, { id: e.id, back: "/finance/expenses" });
  k.check("deleteExpense", del.redirect === "/finance/expenses" && !(await k.db.finExpense.count({ where: { id: e.id } })) && (await neto(k, "fin_expense", e.id)).count === 0, "no se borró o quedó su asiento");
  await k.act("finanzas", F.deleteExpense, { id: e.id }, { fails: /ya no existe/ });

  // ── Gastos fijos ──
  const fijo = { name: "Internet oficina", category: "internet", amount: "119000", frequency: "monthly", dueDay: "31", startOn: addMonths(ym, -3), endOn: "", vendor: "ISP", notes: "Fibra" };
  await k.act("finanzas", F.addRecurring, fijo);
  const rec = await k.db.finRecurringCost.findFirstOrThrow({ where: { name: "Internet oficina" } }); k.check("addRecurring", same(rec.amount, 119_000) && rec.active && rec.notes === "Fibra", "gasto fijo mal guardado");
  for (const [x, re] of [[{ name: "" }, /Nombre obligatorio/], [{ dueDay: "32" }, /1 a 31/], [{ frequency: "x" }, /Frecuencia/], [{ endOn: addMonths(ym, -4) }, /anterior al inicio/], [{ amount: "0", name: "Fijo en cero" }, /cero/]] as const) await k.act("finanzas", F.addRecurring, { ...fijo, ...x }, { fails: re });
  await k.act("finanzas", F.toggleRecurring, { id: rec.id });
  await k.act("finanzas", F.markRecurringPaid, { id: rec.id, month: ym }, { fails: /pausado/ });
  await k.act("finanzas", F.toggleRecurring, { id: rec.id });
  await k.act("finanzas", F.markRecurringPaid, { id: rec.id, month: addMonths(ym, -5) }, { fails: /no tiene cuota/ });
  await k.act("finanzas", F.markRecurringPaid, { id: rec.id, month: ym });
  await k.act("finanzas", F.markRecurringPaid, { id: rec.id, month: ym }, { fails: /ya está registrada/ });
  const cuota = await k.db.finExpense.findMany({ where: { recurringId: rec.id } });
  const fin = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).toISOString().slice(0, 10);
  k.check("markRecurringPaid", cuota.length === 1 && same(cuota[0].amount, 119_000) && ymd(cuota[0].spentOn) === fin, `cuota ${cuota.length} con fecha ${ymd(cuota[0]?.spentOn)}`);
  await k.act("ajeno", F.toggleRecurring, { id: rec.id }, { fails: /no encontrad/i });
  await k.act("ajeno", F.deleteRecurring, { id: rec.id }, { fails: /no encontrad/i });
  await k.act("finanzas", F.deleteRecurring, { id: rec.id });
  k.check("deleteRecurring", !(await k.db.finRecurringCost.count({ where: { id: rec.id } })) && (await k.db.finExpense.count({ where: { id: cuota[0]?.id, recurringId: null } })) === 1, "debía conservar la cuota pagada como gasto suelto");

  // ── Otros ingresos ──
  const ing = { receivedOn: today, description: "Intereses CDT", amount: "250.000", status: "scheduled", customerId: k.customers[1].id, kind: "interest", journalId: bank.id };
  await k.act("finanzas", F.addIncome, ing);
  let i = await inc("Intereses CDT"); k.check("addIncome", same(i.amount, 250_000) && i.status === "scheduled" && i.kind === "interest", "ingreso mal guardado");
  await sync(k); k.check("addIncome", (await neto(k, "fin_income", i.id)).count === 0, "un ingreso proyectado no se contabiliza");
  await k.act("finanzas", F.markIncomeReceived, { id: i.id, receivedOn: plus(-1) }); await sync(k);
  i = await inc("Intereses CDT"); k.check("markIncomeReceived", i.status === "received" && ymd(i.receivedOn) === plus(-1), "no quedó recibido");
  await asiento(k, "markIncomeReceived", "fin_income", i.id, { "1110": 250_000, "4210": -250_000 });
  await k.act("finanzas", F.markIncomeReceived, { id: i.id }, { fails: /ya está marcado/ });
  await k.act("finanzas", F.unreceiveIncome, { id: i.id });
  k.check("unreceiveIncome", (await neto(k, "fin_income", i.id)).count === 0, "seguía contabilizado");
  i = await inc("Intereses CDT"); k.check("unreceiveIncome", i.status === "scheduled" && same(i.amount, 250_000) && i.customerId === k.customers[1].id && (await k.db.finIncome.count({ where: { description: "Intereses CDT" } })) === 1, "no volvió a proyectado con sus datos");
  await k.act("finanzas", F.unreceiveIncome, { id: i.id }, { fails: /ya está proyectado/ });
  await k.act("finanzas", F.markIncomeReceived, { id: i.id, receivedOn: today }); await sync(k);
  await asiento(k, "markIncomeReceived", "fin_income", i.id, { "1110": 250_000, "4210": -250_000 });
  await k.act("ajeno", F.deleteIncome, { id: i.id }, { fails: /no existe|no encontrad/i });
  await k.act("finanzas", F.deleteIncome, { id: i.id });
  k.check("deleteIncome", !(await k.db.finIncome.count({ where: { id: i.id } })) && (await neto(k, "fin_income", i.id)).count === 0, "quedó el ingreso o su asiento");
  for (const [kind, code] of [["other", "4250"], ["asset_sale", "4245"], ["contribution", "3105"], ["loan", "2105"]]) {
    await k.act("finanzas", F.addIncome, { ...ing, description: `Ing ${kind}`, kind, status: "received" }); await sync(k);
    await asiento(k, "addIncome", "fin_income", (await inc(`Ing ${kind}`)).id, { "1110": 250_000, [code]: -250_000 });
  }
  await k.act("finanzas", F.addIncome, { ...ing, description: "" }, { fails: /Describe el ingreso/ });
  await k.act("finanzas", F.addIncome, { ...ing, description: "Ingreso en cero", amount: "0" }, { fails: /cero/ });

  // ── Presupuesto ──
  const prev = addMonths(ym, 5), mes = addMonths(ym, 6);
  await k.act("finanzas", F.copyBudget, { month: mes }, { fails: /No hay presupuesto/ });
  await k.act("finanzas", F.updateBudget, { month: prev, "b:rent": "2.000.000", "b:travel": "500000" });
  await k.act("finanzas", F.copyBudget, { month: mes });
  await k.act("finanzas", F.copyBudget, { month: mes });
  const bud = (m: string) => k.db.finBudget.findMany({ where: { year: +m.slice(0, 4), month: +m.slice(5) }, orderBy: { category: "asc" } });
  k.check("copyBudget", (await bud(mes)).map((b) => `${b.category}=${n(b.amount)}`).join() === "rent=2000000,travel=500000", "presupuesto copiado mal o doble");
  await k.act("finanzas", F.updateBudget, { month: mes, "b:rent": "", "b:travel": "600000" });
  k.check("updateBudget", (await bud(mes)).filter((b) => n(b.amount)).map((b) => `${b.category}=${n(b.amount)}`).join() === "travel=600000", "borrar una categoría no la quitó");
  await k.act("finanzas", F.updateBudget, { month: "2026-13", "b:rent": "1" }, { fails: /Mes inválido/ });
  await k.act("lector", F.updateBudget, { month: mes }, { fails: /permiso/i });

  // ── Anticipos ──
  await k.act("finanzas", R.saveSettingsAction, { receiptMin: "50.000" });
  await k.act("finanzas", R.saveSettingsAction, { receiptMin: "-3" }, { fails: /valor|negativ/i });
  const raso = k.emp.raso, nit = raso.documentNumber as string;
  const anticipo = async (amount: string, pay = true) => {
    const id = idOf(await k.act("finanzas", R.requestAdvanceAction, { employeeId: raso.id, amount, purpose: "Viaje a Cali", requestedOn: today }));
    await k.act("dueno", R.decideAction, { entityType: "employee_advance", id, decision: "approve" });
    if (pay) await k.act("finanzas", R.payAdvanceAction, { id, journalId: bank.id, paidOn: today });
    return id;
  };
  await k.act("finanzas", R.requestAdvanceAction, { employeeId: raso.id, amount: "0", purpose: "x" }, { fails: /mayor que cero/ });
  await k.act("finanzas", R.requestAdvanceAction, { employeeId: raso.id, amount: "1000", purpose: "" }, { fails: /para qué/ });
  await k.act("ajeno", R.requestAdvanceAction, { employeeId: raso.id, amount: "1000", purpose: "x" }, { fails: /Colaborador no encontrado/ });
  const a0 = idOf(await k.act("finanzas", R.requestAdvanceAction, { employeeId: raso.id, amount: "70000", purpose: "Taxis" }));
  await k.act("finanzas", R.payAdvanceAction, { id: a0 }, { fails: /aún no está aprobado/ });
  await k.act("dueno", R.decideAction, { entityType: "employee_advance", id: a0, decision: "reject" }, { fails: /Escribe por qué/ });
  await k.act("dueno", R.decideAction, { entityType: "employee_advance", id: a0, decision: "reject", comment: "Sin presupuesto" });
  k.check("decideAction", (await k.db.employeeAdvance.findUniqueOrThrow({ where: { id: a0 } })).status === "rejected", "no quedó rechazado");
  const a1 = await anticipo("90000", false);
  await k.act("ajeno", R.cancelAdvanceAction, { id: a1 }, { fails: /Solo se anula|no encontrad/ });
  await k.act("finanzas", R.cancelAdvanceAction, { id: a1 });
  k.check("cancelAdvanceAction", (await k.db.employeeAdvance.findUniqueOrThrow({ where: { id: a1 } })).status === "canceled", "no quedó anulado");
  await k.act("finanzas", R.payAdvanceAction, { id: a1 }, { fails: /por girar/ });
  const adv = await anticipo("500.000"), cta = (await k.db.account.count({ where: { code: "133015" } })) ? "133015" : "1330";
  await asiento(k, "payAdvanceAction", "employee_advance", adv, { [cta]: 500_000, "1110": -500_000 });
  await k.act("finanzas", R.payAdvanceAction, { id: adv, journalId: bank.id }, { fails: /por girar/ });
  await k.act("finanzas", R.cancelAdvanceAction, { id: adv }, { fails: /no se ha girado/ });

  // ── Legalizaciones ──
  const informe = (title: string, advanceId = "") => k.act("finanzas", R.createReportAction, { employeeId: raso.id, title, advanceId }).then(idOf);
  const linea = (reportId: string, amount: string, x = {}) => k.act("finanzas", R.addLineAction, { reportId, spentOn: today, category: "travel", amount, taxRate: "19", vendor: "Hotel", vendorNit: "900111222", description: "Noche", receipt: pdf(), ...x });
  const estado = (id: string) => k.db.expenseReport.findUniqueOrThrow({ where: { id }, include: { lines: true } });
  const aprobar = async (id: string) => { await k.act("finanzas", R.submitReportAction, { id }); await k.act("dueno", R.decideAction, { entityType: "expense_report", id, decision: "approve" }); };
  await k.act("finanzas", R.createReportAction, { employeeId: raso.id, title: "" }, { fails: /nombre/ });
  await k.act("finanzas", R.createReportAction, { employeeId: k.emp.raso2.id, title: "De otro", advanceId: adv }, { fails: /Anticipo no encontrado/ });
  const l1 = await informe("Viaje a Cali", adv);
  await k.act("finanzas", R.submitReportAction, { id: l1 }, { fails: /al menos un gasto/ });
  await linea(l1, "357.000"); await linea(l1, "60.000", { taxRate: "0", vendor: "", supplierId: k.suppliers[1].id, description: "Comida", receipt: null }); await linea(l1, "9999", { description: "Sobra", receipt: null });
  await k.act("finanzas", R.addLineAction, { reportId: l1, spentOn: plus(3), category: "travel", amount: "1", vendor: "x" }, { fails: /futura/ });
  await k.act("finanzas", R.addLineAction, { reportId: l1, spentOn: today, category: "travel", amount: "100", vendor: "" }, { fails: /quién le pagaste/ });
  await k.act("finanzas", R.addLineAction, { reportId: l1, spentOn: today, category: "travel", amount: "100", vendor: "x", receipt: new File(["<script>"], "x.html", { type: "text/html" }) }, { fails: /Tipo de archivo/ });
  k.check("addLineAction", (await estado(l1)).lines.length === 3, `un soporte inválido dejó el gasto guardado: hay ${(await estado(l1)).lines.length} gastos`);
  for (const x of (await estado(l1)).lines.filter((x) => n(x.amount) < 10_000)) await k.act("finanzas", R.removeLineAction, { id: x.id });
  let rep = await estado(l1);
  k.check("removeLineAction", rep.lines.length === 2 && same(rep.total, 417_000) && same(rep.taxTotal, 57_000), `totales ${rep.total} / ${rep.taxTotal}`);
  await k.act("finanzas", R.submitReportAction, { id: l1 }, { fails: /Falta el soporte/ });
  const sin = rep.lines.find((x) => x.description === "Comida")!;
  await k.act("finanzas", R.attachReceiptAction, { id: sin.id }, { fails: /Elige el archivo/ });
  await k.act("ajeno", R.attachReceiptAction, { id: sin.id, receipt: png() }, { fails: /Gasto no encontrado/ });
  await k.act("finanzas", R.attachReceiptAction, { id: sin.id, receipt: png() });
  await k.act("finanzas", R.submitReportAction, { id: l1 });
  await k.act("finanzas", R.submitReportAction, { id: l1 }, { fails: /ya se envió/ });
  await k.act("finanzas", R.decideAction, { entityType: "expense_report", id: l1, decision: "approve" }, { fails: /tuya|permiso|otra persona/i });
  await k.act("dueno", R.decideAction, { entityType: "expense_report", id: l1, decision: "approve" });
  rep = await estado(l1);
  k.check("decideAction", rep.status === "approved" && same(rep.advanceApplied, 417_000) && same(rep.balance, -83_000) && rep.lines.every((x) => x.finExpenseId), `legalización ${rep.status}, saldo ${rep.balance}`);
  await k.act("dueno", R.decideAction, { entityType: "expense_report", id: l1, decision: "approve" }, { fails: /pendiente/ });
  await asiento(k, "decideAction", "fin_expense", rep.lines.find((x) => n(x.amount) === 357_000)!.finExpenseId!, { "5155": 300_000, "240810": 57_000, "2335": -357_000 });
  await asiento(k, "decideAction", "expense_report", l1, { "2335": 417_000, [cta]: -417_000 });
  await k.act("finanzas", R.settleReportAction, { id: l1, method: "x" }, { fails: /Elige cómo/ });
  await k.act("finanzas", R.settleReportAction, { id: l1, method: "bank", journalId: bank.id, date: today });
  await asiento(k, "settleReportAction", "expense_report_refund", l1, { "1110": 83_000, [cta]: -83_000 });
  await k.act("finanzas", R.settleReportAction, { id: l1, method: "bank", journalId: bank.id }, { fails: /no tiene saldo/ });
  k.check("settleReportAction", (await k.db.employeeAdvance.findUniqueOrThrow({ where: { id: adv } })).status === "settled" && same(await saldo(k, cta, nit), 0), `el anticipo debía quedar en 0: ${await saldo(k, cta, nit)}`);
  // Sin anticipo: la empresa le paga; y otra por nómina
  const l2 = await informe("Taxis"); await linea(l2, "119.000"); await aprobar(l2);
  await k.act("finanzas", R.settleReportAction, { id: l2, method: "bank", journalId: cash.id, date: today });
  await asiento(k, "settleReportAction", "expense_report_payment", l2, { "2335": 119_000, "1105": -119_000 });
  const l3 = await informe("Por nómina"); await linea(l3, "20.000", { taxRate: "0", receipt: null }); await aprobar(l3);
  await k.act("finanzas", R.settleReportAction, { id: l3, method: "payroll" });
  k.check("settleReportAction", (await estado(l3)).status === "legalized" && (await estado(l3)).settlement === "payroll", "no quedó para nómina");
  // Rechazada → se corrige → se borra
  const l4 = await informe("Rechazada"); await linea(l4, "30000"); await k.act("finanzas", R.submitReportAction, { id: l4 });
  await k.act("finanzas", R.deleteReportAction, { id: l4 }, { fails: /ya se envió/ });
  await k.act("dueno", R.decideAction, { entityType: "expense_report", id: l4, decision: "reject", comment: "Falta detalle" });
  k.check("decideAction", (await estado(l4)).status === "rejected" && !(await k.db.finExpense.count({ where: { description: { contains: (await estado(l4)).number } } })), "rechazada no debía crear gastos");
  await k.act("ajeno", R.deleteReportAction, { id: l4 }, { fails: /no encontrada/ });
  await k.act("finanzas", R.deleteReportAction, { id: l4 }); k.check("deleteReportAction", !(await k.db.expenseReport.count({ where: { id: l4 } })), "seguía la legalización");

  // Un anticipo legalizado en dos partes: 100.000 = 60.000 + 40.000. No debe quedar devolución por cobrar.
  const adv2 = await anticipo("100.000");
  const p1 = await informe("Parte 1", adv2); await linea(p1, "60.000", { taxRate: "0" }); await aprobar(p1);
  const p2 = await informe("Parte 2", adv2); await linea(p2, "40.000", { taxRate: "0" }); await aprobar(p2);
  k.check("decideAction", same((await advanceBalances(k.db, [adv2])).get(adv2), 0), "el anticipo legalizado en dos partes debía quedar en 0");
  if ((await estado(p1)).status === "approved") {
    await k.act("finanzas", R.settleReportAction, { id: p1, method: "bank", journalId: bank.id, date: today }, { fails: /no tiene saldo|cubierto|legaliz/i });
    k.check("settleReportAction", same(await saldo(k, cta, nit), 0), `anticipo legalizado en dos partes: se cobró de nuevo y la cuenta ${cta} de la persona quedó en ${await saldo(k, cta, nit)}`);
  }
  // Gasto de una legalización aprobada: borrarlo en Finanzas descuadraría lo que se le debe a la persona
  const l5 = await informe("Con gasto borrable"); await linea(l5, "25.000", { taxRate: "0", receipt: null }); await aprobar(l5);
  const antes = await saldo(k, "2335", nit), g5 = (await estado(l5)).lines[0].finExpenseId!;
  await k.act("finanzas", F.deleteExpense, { id: g5 }, { fails: /legalización/i });
  k.check("deleteExpense", same(await saldo(k, "2335", nit), antes), `borrar el gasto cambió lo que se le debe a la persona (2335): ${antes} → ${await saldo(k, "2335", nit)}, y la legalización sigue «${(await estado(l5)).status}» por ${n((await estado(l5)).balance)}`);

  // ── Caja menor ──
  const fondo = { name: "Caja sede", custodianId: k.emp.recepcion.id, amount: "300.000", bankJournalId: bank.id, date: today, maxVoucher: "150.000" };
  await k.act("finanzas", R.createFundAction, { ...fondo, name: "" }, { fails: /nombre/ });
  await k.act("finanzas", R.createFundAction, { ...fondo, maxVoucher: "400000" }, { fails: /tope por vale/ });
  const f = idOf(await k.act("finanzas", R.createFundAction, fondo));
  await asiento(k, "createFundAction", "petty_cash_fund", f, { "1110": -300_000, "1105": 300_000 });
  const vale = { fundId: f, spentOn: today, category: "supplies", amount: "47.600", taxRate: "19", vendor: "Papelería", vendorNit: "800555", description: "Resmas" };
  await k.act("finanzas", R.addVoucherAction, vale);
  await k.act("finanzas", R.addVoucherAction, { ...vale, amount: "60.000", description: "Sin soporte" }, { fails: /soporte/ });
  await k.act("finanzas", R.addVoucherAction, { ...vale, amount: "160000", receipt: pdf() }, { fails: /tope por vale/ });
  await k.act("finanzas", R.addVoucherAction, { ...vale, amount: "100.000", taxRate: "0", description: "Transporte", receipt: pdf() });
  await k.act("finanzas", R.addVoucherAction, { ...vale, amount: "10.000", description: "Error" });
  await k.act("finanzas", R.addVoucherAction, { ...vale, amount: "5.000", description: "Vale con archivo malo", receipt: new File(["<script>"], "x.html", { type: "text/html" }) }, { fails: /Tipo de archivo/ });
  const malo = await k.db.pettyCashVoucher.findFirst({ where: { fundId: f, description: "Vale con archivo malo" } });
  k.check("addVoucherAction", !malo, "el archivo se rechazó pero el vale quedó registrado y descontó la caja");
  if (malo) await k.act("finanzas", R.voidVoucherAction, { id: malo.id });
  const vs = await k.db.pettyCashVoucher.findMany({ where: { fundId: f } }), v = (d: string) => vs.find((x) => x.description === d)!;
  await k.act("ajeno", R.voidVoucherAction, { id: v("Error").id }, { fails: /Solo se anula/ });
  await k.act("finanzas", R.voidVoucherAction, { id: v("Error").id });
  await k.act("finanzas", R.voidVoucherAction, { id: v("Error").id }, { fails: /Solo se anula/ });
  k.check("voidVoucherAction", same((await fundStatus(k.db, [f])).get(f)!.available, 152_400), "disponible: 300.000 − 47.600 − 100.000 = 152.400");
  await k.act("finanzas", R.countCashAction, { fundId: f, counted: "150.000", date: today, notes: "Arqueo" });
  const cnt = await k.db.pettyCashCount.findFirstOrThrow({ where: { fundId: f } }); k.check("countCashAction", same(cnt.expected, 152_400) && same(cnt.difference, -2_400), `diferencia ${cnt.difference}`);
  await asiento(k, "countCashAction", "petty_cash_count", cnt.id, { "5195": 2_400, "1105": -2_400 });
  await k.act("finanzas", R.requestReplenishmentAction, { fundId: f }, { fails: /Elige los vales/ });
  await k.act("ajeno", R.requestReplenishmentAction, { fundId: f, voucherIds: [v("Resmas").id] }, { fails: /no encontrada/ });
  await k.act("finanzas", R.requestReplenishmentAction, { fundId: f, voucherIds: [v("Resmas").id, v("Transporte").id], bankJournalId: bank.id });
  await k.act("finanzas", R.requestReplenishmentAction, { fundId: f, voucherIds: [v("Resmas").id] }, { fails: /otro reembolso/ });
  const rem = await k.db.pettyCashReplenishment.findFirstOrThrow({ where: { fundId: f } }); k.check("requestReplenishmentAction", same(rem.total, 150_000) && same(rem.vouchersTotal, 147_600), `reembolso ${rem.total}`);
  await k.act("dueno", R.decideAction, { entityType: "petty_cash_replenishment", id: rem.id, decision: "approve" });
  await asiento(k, "decideAction", "petty_cash_replenishment", rem.id, { "1105": 150_000, "1110": -150_000 });
  const gv = (await k.db.pettyCashVoucher.findUniqueOrThrow({ where: { id: v("Resmas").id } }));
  await asiento(k, "decideAction", "fin_expense", gv.finExpenseId ?? "", { "5195": 40_000, "240810": 7_600, "1105": -47_600 });
  k.check("decideAction", gv.status === "reimbursed" && same((await fundStatus(k.db, [f])).get(f)!.available, 300_000), "el fondo no volvió a 300.000");
  // En la contabilidad la caja menor debe tener el fondo completo
  const cj = await k.db.journalEntryLine.aggregate({ where: { account: { code: "1105" }, entry: { organizationId: k.org.id, journalId: (await k.db.pettyCashFund.findUniqueOrThrow({ where: { id: f } })).journalId } }, _sum: { debit: true, credit: true } });
  k.check("decideAction", same(n(cj._sum.debit) - n(cj._sum.credit), 300_000), `libros de la caja menor: ${n(cj._sum.debit) - n(cj._sum.credit)}`);
  await k.act("finanzas", F.deleteExpense, { id: gv.finExpenseId! }, { fails: /caja menor|vale/i });
  await sync(k); await cuadra(k, "finanzas");
}
