import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hasPermission, isRestricted, membershipPermissions, type Restriction } from "@/lib/core/permissions";
import { ensureBaseRoles } from "@/lib/templates/apply";
import { ensureAccounting, pendingPostings, syncPostings } from "@/lib/apps/accounting";
import { deleteExpense, localDay } from "@/lib/apps/finance";
import {
  addReportLine, addVoucher, advanceBalances, cancelAdvance, countCash, createFund, createReport, decideDocument, employeeBalances,
  fundStatus, payAdvance, requestAdvance, requestReplenishment, saveExpenseSettings, settleReport, submitReport, voidVoucher,
} from "@/lib/apps/expense-reports";

/**
 * Anticipos, legalización de gastos y caja menor: anticipo → legalización por menos y por más del anticipo,
 * nadie aprueba lo suyo, rechazo con motivo, soporte obligatorio desde el tope, vales, reembolso y arqueo con
 * diferencia; contabilidad cuadrada (la sincronización no duplica los gastos) y aislamiento entre empresas.
 */
const SLUGS = ["test-exp-reports-a", "test-exp-reports-b"];
const EMAIL = (k: string) => `test-exp-reports-${k}@x.co`;
let count = 0;
const ok = (m: string) => { count++; console.log(`${count}. ${m}: ok`); };
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => { assert.match(e.message, re); return true; });
const receipt = () => new File([Buffer.from("%PDF-1.4 recibo")], "recibo.pdf", { type: "application/pdf" });

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const w = { where: { organizationId: { in: ids } } };
    await prisma.journalEntry.deleteMany(w);
    for (const m of ["employeeAdvance", "expenseReportLine", "expenseReport", "pettyCashFund", "pettyCashVoucher", "pettyCashReplenishment", "pettyCashCount",
      "finExpense", "account", "accountingConfig", "fileObject", "activity", "approval", "notification", "journal", "supplier", "employee", "sequence", "domainEvent", "auditLog", "membership", "role"] as const) {
      await (prisma[m] as unknown as { deleteMany: (a: unknown) => Promise<unknown> }).deleteMany(w);
    }
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: ["fin", "fin2", "juan", "own"].map(EMAIL) } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test Legalizaciones", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra empresa", status: "ACTIVE" } });
  try {
    const db = tenantDb(o.id), dbB = tenantDb(ob.id);
    const sys: ExecContext = { orgId: o.id, db, actorId: null };
    await ensureBaseRoles(sys);
    await ensureAccounting(sys);
    const join = async (key: string, k: string, name: string): Promise<OrgContext> => {
      const role = await db.role.findFirstOrThrow({ where: { key } });
      const user = await prisma.user.create({ data: { email: EMAIL(k), name, passwordHash: "x" } });
      const m = await prisma.membership.create({ data: { organizationId: o.id, userId: user.id, roleId: role.id }, include: { role: true } });
      const permissions = membershipPermissions(m);
      return { ...sys, actorId: user.id, user: { ...user, isPlatformAdmin: false }, org: o, role: { id: role.id, key, name: role.name }, permissions,
        flags: new Set(), can: (p: string) => hasPermission(permissions, p), restricted: (r: Restriction) => isRestricted(permissions, r), hasModule: () => true } as unknown as OrgContext;
    };
    const fin = await join("FINANCE", "fin", "Fina Finanzas");
    const fin2 = await join("FINANCE", "fin2", "Otro Finanzas");
    const juanU = await join("FINANCE", "juan", "Juan Pérez"); // colaborador que además es de Finanzas: no se aprueba lo suyo
    const juan = await db.employee.create({ data: { organizationId: o.id, name: "Juan Pérez", documentNumber: "1.020.304.050", userId: juanU.user.id } });
    const ana = await db.employee.create({ data: { organizationId: o.id, name: "Ana Gómez", documentNumber: "52.111.222" } });
    const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Hotel Central SAS", taxId: "900111222" } });
    const bank = await db.journal.findFirstOrThrow({ where: { type: "BANK" } });
    const empB = await dbB.employee.create({ data: { organizationId: ob.id, name: "Ajeno" } });
    const today = localDay();
    const juanCtx: ExecContext = { orgId: o.id, db, actorId: juanU.user.id };

    // 1. Anticipo: lo pide el colaborador; no se lo aprueba él mismo; otra persona sí; se gira desde el banco
    const adv = await requestAdvance(juanCtx, { employeeId: juan.id, amount: "500.000", purpose: "Viaje a Medellín" });
    assert.equal(adv.status, "requested");
    await fails(payAdvance(fin, adv.id, {}), /aún no está aprobado/);
    await fails(decideDocument(juanU, "employee_advance", adv.id, true), /debe aprobarla otra persona/);
    await decideDocument(fin, "employee_advance", adv.id, true);
    assert.equal((await db.employeeAdvance.findUniqueOrThrow({ where: { id: adv.id } })).status, "approved");
    await payAdvance(fin, adv.id, { journalId: bank.id });
    assert.equal((await db.employeeAdvance.findUniqueOrThrow({ where: { id: adv.id } })).status, "paid");
    assert.equal((await advanceBalances(db, [adv.id])).get(adv.id), 500_000);
    const advEntry = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "employee_advance", sourceId: adv.id }, include: { lines: { include: { account: true } } } });
    assert.deepEqual(advEntry.lines.map((l) => [l.account.code, Number(l.debit), Number(l.credit)]).sort(), [["1110", 0, 500_000], ["1330", 500_000, 0]]);
    assert.equal(advEntry.lines[0].partnerNit, "1020304050");
    ok("anticipo: pedido, aprobado por otra persona y girado (Dr 1330 · Cr banco)");

    // 2. Soporte obligatorio desde el tope
    await saveExpenseSettings(fin, { receiptMin: "100.000" });
    const r1 = await createReport(juanCtx, { employeeId: juan.id, title: "Viaje a Medellín", advanceId: adv.id });
    await addReportLine(juanCtx, r1.id, { spentOn: today, category: "travel", amount: "238.000", taxRate: "19", supplierId: sup.id, description: "Hotel 1 noche" });
    await addReportLine(juanCtx, r1.id, { spentOn: today, category: "travel", amount: "60.000", vendor: "Taxi", description: "Taxis" });
    await fails(submitReport(juanCtx, r1.id), /Falta el soporte/);
    const hotel = await db.expenseReportLine.findFirstOrThrow({ where: { reportId: r1.id, supplierId: sup.id } });
    await prisma.fileObject.create({ data: { organizationId: o.id, name: "hotel.pdf", mimeType: "application/pdf", size: 10, storageKey: "db:x", entityType: "att:expense_report_line", entityId: hotel.id } });
    await fails(addReportLine(juanCtx, r1.id, { spentOn: "2099-01-01", category: "travel", amount: 1, vendor: "x" }), /futura/);
    await fails(addReportLine(juanCtx, r1.id, { spentOn: today, category: "payroll", amount: 1, vendor: "x" }), /Categoría inválida/);
    await fails(addReportLine(juanCtx, r1.id, { spentOn: today, category: "travel", amount: 1, vendor: "x" }, null, { employeeId: ana.id }), /no encontrada/);
    ok("soporte obligatorio por encima del tope; fecha futura, categoría automática y legalización ajena rechazadas");

    // 3. Rechazo con motivo → se corrige → se envía de nuevo
    await submitReport(juanCtx, r1.id);
    await fails(addReportLine(juanCtx, r1.id, { spentOn: today, category: "travel", amount: 1, vendor: "x" }), /ya se envió/);
    await fails(decideDocument(fin, "expense_report", r1.id, false), /por qué la rechazas/);
    await decideDocument(fin, "expense_report", r1.id, false, "Falta la factura del taxi");
    let rep = await db.expenseReport.findUniqueOrThrow({ where: { id: r1.id } });
    assert.equal(rep.status, "rejected");
    assert.equal(rep.rejectReason, "Falta la factura del taxi");
    assert.equal(await db.finExpense.count(), 0, "rechazada: no crea gastos");
    await addReportLine(juanCtx, r1.id, { spentOn: today, category: "supplies", amount: "50.000", vendor: "Papelería", vendorNit: "800.999.111" });
    assert.equal((await db.expenseReport.findUniqueOrThrow({ where: { id: r1.id } })).status, "draft");
    await submitReport(juanCtx, r1.id);
    ok("rechazo con motivo obligatorio; al corregir vuelve a borrador y se reenvía");

    // 4. Nadie aprueba su legalización; gastó menos que el anticipo (348.000 de 500.000) → devuelve 152.000
    await fails(decideDocument(juanU, "expense_report", r1.id, true), /debe aprobarla otra persona/);
    await decideDocument(fin, "expense_report", r1.id, true);
    rep = await db.expenseReport.findUniqueOrThrow({ where: { id: r1.id } });
    assert.equal(rep.status, "approved");
    assert.equal(Number(rep.total), 348_000);
    assert.equal(Number(rep.advanceApplied), 348_000);
    assert.equal(Number(rep.balance), -152_000);
    const exps = await db.finExpense.findMany({ orderBy: { amount: "desc" } });
    assert.equal(exps.length, 3);
    assert.equal(Number(exps[0].taxAmount), 38_000);
    assert.equal(exps[0].vendor, "Hotel Central SAS");
    assert.ok(exps.every((e) => !e.paid && e.journalId === null), "a crédito: se le debe al colaborador (2335)");
    assert.equal((await advanceBalances(db, [adv.id])).get(adv.id), 152_000);
    assert.equal((await employeeBalances(db, juan.id)).get(juan.id)?.advances, 152_000);
    await settleReport(fin, r1.id, { method: "bank", journalId: bank.id });
    rep = await db.expenseReport.findUniqueOrThrow({ where: { id: r1.id } });
    assert.equal(rep.status, "legalized");
    assert.equal((await advanceBalances(db, [adv.id])).get(adv.id), 0);
    assert.equal((await db.employeeAdvance.findUniqueOrThrow({ where: { id: adv.id } })).status, "settled");
    await fails(settleReport(fin, r1.id, { method: "bank" }), /no tiene saldo/);
    ok("legalización por menos del anticipo: gastos a Finanzas sin IVA, cruce y devolución al banco");

    // 4b. Aunque Finanzas la envíe por él, el colaborador no aprueba su propia legalización
    const rj = await createReport(fin, { employeeId: juan.id, title: "Parqueaderos" });
    await addReportLine(fin, rj.id, { spentOn: today, category: "travel", amount: 12_000, vendor: "Parqueadero" });
    await submitReport(fin, rj.id);
    await fails(decideDocument(juanU, "expense_report", rj.id, true), /Este gasto es tuyo/);
    assert.equal(await db.approval.count({ where: { entityId: rj.id, status: "PENDING" } }), 1, "la aprobación sigue pendiente");
    assert.equal((await db.expenseReport.findUniqueOrThrow({ where: { id: rj.id } })).status, "submitted");
    await decideDocument(fin, "expense_report", rj.id, false, "Duplicada");
    ok("el colaborador no aprueba su legalización aunque la haya enviado otra persona (la aprobación vuelve a pendiente)");

    // 5. Gastó más que el anticipo → la empresa le debe; con la nómina (solo marcado)
    const adv2 = await requestAdvance(fin, { employeeId: ana.id, amount: 100_000, purpose: "Visita a cliente" });
    await decideDocument(fin2, "employee_advance", adv2.id, true);
    await payAdvance(fin, adv2.id, {});
    const r2 = await createReport(fin, { employeeId: ana.id, title: "Visita cliente", advanceId: adv2.id });
    await addReportLine(fin, r2.id, { spentOn: today, category: "travel", amount: 80_000, vendor: "Peajes" });
    await addReportLine(fin, r2.id, { spentOn: today, category: "marketing", amount: 70_000, vendor: "Almuerzo cliente" });
    await submitReport(fin, r2.id);
    await decideDocument(fin2, "expense_report", r2.id, true);
    let rep2 = await db.expenseReport.findUniqueOrThrow({ where: { id: r2.id } });
    assert.equal(Number(rep2.advanceApplied), 100_000);
    assert.equal(Number(rep2.balance), 50_000);
    assert.equal((await db.employeeAdvance.findUniqueOrThrow({ where: { id: adv2.id } })).status, "settled");
    assert.equal((await employeeBalances(db, ana.id)).get(ana.id)?.owedToEmployee, 50_000);
    await settleReport(fin, r2.id, { method: "payroll" });
    rep2 = await db.expenseReport.findUniqueOrThrow({ where: { id: r2.id } });
    assert.equal(rep2.status, "legalized");
    assert.equal(rep2.settlement, "payroll");
    assert.equal(await db.journalEntry.count({ where: { sourceId: r2.id, sourceType: { in: ["expense_report_payment", "expense_report_refund"] } } }), 0);
    // Sin anticipo: todo se le debe; se paga por banco
    const r3 = await createReport(fin, { employeeId: ana.id, title: "Caja chica personal" });
    await addReportLine(fin, r3.id, { spentOn: today, category: "supplies", amount: 30_000, vendor: "Tienda" });
    await submitReport(fin, r3.id);
    await decideDocument(fin2, "expense_report", r3.id, true);
    await settleReport(fin, r3.id, { method: "bank" });
    assert.equal(await db.journalEntry.count({ where: { sourceType: "expense_report_payment", sourceId: r3.id } }), 1);
    // Un anticipo sin girar se anula; uno ajeno no se cruza
    const adv3 = await requestAdvance(fin, { employeeId: ana.id, amount: 10_000, purpose: "x" });
    await fails(createReport(fin, { employeeId: juan.id, title: "x", advanceId: adv3.id }), /Anticipo no encontrado/);
    await fails(createReport(fin, { employeeId: ana.id, title: "x", advanceId: adv3.id }), /girado y abierto/);
    await cancelAdvance(fin, adv3.id);
    assert.equal(await db.approval.count({ where: { entityId: adv3.id, status: "PENDING" } }), 0);
    ok("legalización por más del anticipo (saldo a favor del colaborador, con la nómina) y sin anticipo (pagada por banco)");

    // 6. Caja menor: fondo fijo, vales, alerta, arqueo con faltante y reembolso que repone todo
    await saveExpenseSettings(fin, { receiptMin: "20.000" });
    const fund = await createFund(fin, { name: "Sede norte", custodianId: ana.id, amount: "200.000", bankJournalId: bank.id, maxVoucher: "100.000" });
    let st = (await fundStatus(db, [fund.id])).get(fund.id)!;
    assert.equal(st.available, 200_000);
    await fails(addVoucher(fin, fund.id, { spentOn: today, category: "supplies", amount: 30_000, vendor: "Tienda" }), /Adjunta el soporte/);
    await fails(addVoucher(fin, fund.id, { spentOn: today, category: "supplies", amount: 150_000, vendor: "Tienda" }, receipt()), /tope por vale/);
    const v1 = await addVoucher(fin, fund.id, { spentOn: today, category: "supplies", amount: 59_500, taxRate: "19", vendor: "Papelería", description: "Resmas" }, receipt());
    const v2 = await addVoucher(fin, fund.id, { spentOn: today, category: "travel", amount: 90_000, vendor: "Mensajería" }, receipt());
    const v3 = await addVoucher(fin, fund.id, { spentOn: today, category: "supplies", amount: 10_000, vendor: "Tinto" });
    await voidVoucher(fin, v3.id);
    st = (await fundStatus(db, [fund.id])).get(fund.id)!;
    assert.equal(st.available, 50_500);
    assert.equal(st.low, false);
    await fails(addVoucher(fin, fund.id, { spentOn: today, category: "supplies", amount: 60_000, vendor: "x" }, receipt()), /solo tiene/);
    const v4 = await addVoucher(fin, fund.id, { spentOn: today, category: "supplies", amount: 20_000, vendor: "Aseo" });
    st = (await fundStatus(db, [fund.id])).get(fund.id)!;
    assert.equal(st.low, true, "30.500 < 20 % de 200.000");
    assert.ok(await db.notification.count({ where: { link: `/finance/petty-cash/${fund.id}` } }) > 0, "aviso de caja baja");
    const c1 = await countCash(fin, fund.id, { counted: "25.500" });
    assert.equal(Number(c1.expected), 30_500);
    assert.equal(Number(c1.difference), -5_000);
    assert.equal((await fundStatus(db, [fund.id])).get(fund.id)!.available, 25_500);
    const repl = await requestReplenishment(fin, fund.id, { voucherIds: [v1.id, v2.id, v4.id] });
    assert.equal(Number(repl.vouchersTotal), 169_500);
    assert.equal(Number(repl.total), 174_500, "repone vales + faltante");
    await fails(requestReplenishment(fin, fund.id, { voucherIds: [v1.id] }), /otro reembolso/);
    // Rechazo: los vales vuelven a caja; reenviado y aprobado
    await decideDocument(fin2, "petty_cash_replenishment", repl.id, false, "Revisar el vale de mensajería");
    assert.equal(await db.pettyCashVoucher.count({ where: { fundId: fund.id, status: "pending" } }), 3);
    const repl2 = await requestReplenishment(fin, fund.id, { voucherIds: [v1.id, v2.id, v4.id] });
    await fails(decideDocument(fin, "petty_cash_replenishment", repl2.id, true), /debe aprobarla otra persona/);
    await decideDocument(fin2, "petty_cash_replenishment", repl2.id, true);
    st = (await fundStatus(db, [fund.id])).get(fund.id)!;
    assert.equal(st.available, 200_000, "el fondo vuelve a su valor fijo");
    assert.equal(await db.pettyCashVoucher.count({ where: { fundId: fund.id, status: "reimbursed", finExpenseId: { not: null } } }), 3);
    const pettyExp = await db.finExpense.findMany({ where: { journalId: fund.journalId } });
    assert.equal(pettyExp.length, 3);
    assert.ok(pettyExp.every((e) => e.paid));
    // Sobrante: el siguiente reembolso lo descuenta
    await countCash(fin, fund.id, { counted: "201.000" });
    assert.equal((await fundStatus(db, [fund.id])).get(fund.id)!.available, 201_000);
    ok("caja menor: fondo fijo, vales con soporte y tope, alerta < 20 %, arqueo con faltante y sobrante, reembolso rechazado y aprobado");

    // 7. Contabilidad: todo cuadra, la sincronización no duplica los gastos y el saldo de caja menor es el fondo
    const before = await db.journalEntry.count();
    const sync = await syncPostings(sys);
    assert.equal(sync.failed, 0, sync.errors.join(" | "));
    assert.equal(await db.journalEntry.count(), before, "los gastos de legalizaciones y vales ya tenían asiento");
    assert.equal(await pendingPostings(sys), 0);
    const entries = await db.journalEntry.findMany({ include: { lines: { include: { account: true } } } });
    for (const e of entries) {
      const d = e.lines.reduce((t, l) => t + Number(l.debit), 0), c = e.lines.reduce((t, l) => t + Number(l.credit), 0);
      assert.ok(Math.abs(d - c) < 0.005, `${e.sourceType} ${e.number} no cuadra`);
    }
    const bal = (code: string) => entries.flatMap((e) => e.lines).filter((l) => l.account.code === code).reduce((t, l) => t + Number(l.debit) - Number(l.credit), 0);
    assert.equal(bal("1330"), 0, "anticipos: girados, cruzados y devueltos");
    assert.equal(bal("2335"), -50_000, "queda por pagar a Ana con la nómina");
    assert.equal(bal("1105"), 201_000, "caja menor = fondo + sobrante del arqueo");
    assert.equal(bal("240810"), 38_000 + 9_500, "IVA descontable del hotel y la papelería");
    assert.equal(bal("5195"), 50_000 + 30_000 + 50_000 + 20_000 + 5_000, "papelería y faltante");
    ok("contabilidad cuadrada: la sincronización no repite los gastos; 1330 en cero, 2335 con lo que va por nómina, caja menor en el fondo");

    // 8. El gasto de una legalización no se borra desde Finanzas: dejaría abierto un anticipo ya legalizado
    const one = exps.find((e) => Number(e.amount) === 60_000)!;
    await fails(deleteExpense(sys, one.id), /viene de la legalización/);
    assert.equal((await db.journalEntry.findFirstOrThrow({ where: { sourceType: "fin_expense", sourceId: one.id } })).status, "posted");
    ok("gasto de legalización: no se borra desde Finanzas y su asiento sigue firme");

    // 9. Aislamiento entre empresas
    assert.equal(await dbB.expenseReport.count(), 0);
    assert.equal(await dbB.employeeAdvance.count(), 0);
    assert.equal(await dbB.pettyCashFund.count(), 0);
    assert.equal(await dbB.expenseReport.findUnique({ where: { id: r1.id } }), null);
    await fails(createReport(fin, { employeeId: empB.id, title: "x" }), /Colaborador no encontrado/);
    await fails(addVoucher({ orgId: ob.id, db: dbB, actorId: null }, fund.id, { spentOn: today, category: "supplies", amount: 1, vendor: "x" }, receipt()), /no encontrada/);
    await fails(payAdvance({ orgId: ob.id, db: dbB, actorId: null }, adv.id, {}), /ya no existe/);
    ok("aislamiento: otra empresa no ve ni toca anticipos, legalizaciones ni cajas menores");

    console.log(`\nOK: test-expense-reports (${count} escenarios)`);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
