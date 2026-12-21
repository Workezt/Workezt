import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import {
  addStatementLines, autoReconcile, balanceSheet, closeYear, createManualEntry, dayDate, incomeStatement, ledger, loadSetup,
  parseAmount, parseDay, parseStatement, pendingPostings, reconcileWithAccount, reverseEntry, setLockDate, syncPostings,
  trialBalance, unreconcile, vatReport,
} from "@/lib/apps/accounting";

/** Contabilidad: partida doble, contabilización automática, conciliación, reportes, cierre y aislamiento. */
function pure() {
  assert.equal(parseAmount("1.234.567,89"), 1234567.89);
  assert.equal(parseAmount("$ -1,234.50"), -1234.5);
  assert.equal(parseAmount("(2.000)"), -2000);
  assert.equal(parseAmount("1.500"), 1500);
  assert.equal(parseAmount("1500,5"), 1500.5);
  assert.equal(parseAmount("25000"), 25000);
  assert.throws(() => parseAmount("abc"));
  assert.equal(parseDay("30/11/2026"), "2026-11-30");
  assert.equal(parseDay("2026-1-5"), "2026-01-05");
  assert.throws(() => parseDay("31/02/2026"));
  const p = parseStatement("Fecha;Descripción;Valor\n05/11/2026;Consignación cliente;11.900\n06/11/2026;Comisión;-8.500\nmalo");
  assert.equal(p.rows.length, 2);
  assert.equal(p.rows[1].amount, -8500);
  assert.equal(p.errors.length, 1);
  const p2 = parseStatement("2026-11-05\tPago\t3.570\t");
  assert.equal(p2.rows[0].amount, 3570);
  const p3 = parseStatement("2026-11-05,Retiro,50000,0");
  assert.equal(p3.rows[0].amount, -50000); // débito / crédito
  // Encabezado débito/crédito: una fila con el crédito vacío es una salida (no una entrada), también pegada desde Excel
  const p4 = parseStatement("Fecha;Descripción;Débito;Crédito\n05/11/2026;Comisión;9.000;\n06/11/2026;Consignación;;120.000");
  assert.deepEqual(p4.rows.map((r) => r.amount), [-9000, 120000]);
  const p5 = parseStatement("Fecha\tDescripción\tDébito\tCrédito\n05/11/2026\tComisión\t9.000\t");
  assert.equal(p5.rows[0].amount, -9000);
  console.log("1. lectura de valores y fechas colombianas y extractos pegados: ok");
}

async function cleanup(slugs: string[]) {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: slugs } }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  await prisma.bankStatementLine.deleteMany(w);
  await prisma.journalEntry.deleteMany(w);
  await prisma.account.deleteMany(w);
  await prisma.accountingConfig.deleteMany(w);
  await prisma.finExpense.deleteMany(w);
  await prisma.payment.deleteMany(w);
  await prisma.invoice.deleteMany(w);
  await prisma.bill.deleteMany(w);
  await prisma.journal.deleteMany(w);
  await prisma.customer.deleteMany(w);
  await prisma.supplier.deleteMany(w);
  await prisma.sequence.deleteMany(w);
  await prisma.domainEvent.deleteMany(w);
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
}

async function main() {
  pure();
  await cleanup(["test-acc", "test-acc-b"]);
  const o = await prisma.organization.create({ data: { slug: "test-acc", name: "Test Contabilidad", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: "test-acc-b", name: "Otra", status: "ACTIVE" } });
  const db = tenantDb(o.id);
  const ctx: ExecContext = { orgId: o.id, db, actorId: null };
  const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };

  const bank = await db.journal.create({ data: { organizationId: o.id, code: "BCO", name: "Bancolombia", type: "BANK" } });
  const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente Uno" } });
  const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Proveedor Uno" } });
  const d = (s: string) => new Date(`${s}T15:00:00Z`);
  await db.invoice.create({ data: { organizationId: o.id, number: "FV-1", customerId: cust.id, subtotal: 10_000, tax: 1_900, total: 11_900, balance: 0, issuedAt: d("2025-03-10"), dueDate: d("2025-04-10"), status: "paid" } });
  await db.invoice.create({ data: { organizationId: o.id, number: "NC-1", type: "OUT_REFUND", customerId: cust.id, subtotal: 1_000, tax: 190, total: 1_190, balance: 0, issuedAt: d("2025-03-15"), dueDate: d("2025-03-15"), status: "paid" } });
  const voidLater = await db.invoice.create({ data: { organizationId: o.id, number: "FV-2", customerId: cust.id, subtotal: 2_000, tax: 380, total: 2_380, balance: 2_380, issuedAt: d("2025-03-20"), dueDate: d("2025-04-20"), status: "issued" } });
  await db.invoice.create({ data: { organizationId: o.id, number: "FV-0", customerId: cust.id, subtotal: 5, total: 5, balance: 0, issuedAt: d("2025-03-20"), dueDate: d("2025-03-20"), status: "void" } });
  await db.bill.create({ data: { organizationId: o.id, number: "FP-1", supplierId: sup.id, subtotal: 3_000, tax: 570, total: 3_570, balance: 0, issuedAt: d("2025-03-12"), dueDate: d("2025-04-12"), status: "paid" } });
  const cobro = await db.payment.create({ data: { organizationId: o.id, number: "REC-1", direction: "INBOUND", journalId: bank.id, partnerName: "Cliente Uno", amount: 10_710, date: d("2025-03-25") } });
  await db.payment.create({ data: { organizationId: o.id, number: "PAG-1", direction: "OUTBOUND", journalId: bank.id, partnerName: "Proveedor Uno", amount: 3_570, date: d("2025-03-26") } });
  await db.finExpense.create({ data: { organizationId: o.id, spentOn: dayDate("2025-03-05"), category: "rent", amount: 2_500, description: "Arriendo marzo" } });

  // 1) Contabilización automática e idempotente
  assert.ok((await pendingPostings(ctx)) >= 7);
  const s1 = await syncPostings(ctx);
  assert.deepEqual(s1.errors, []);
  assert.equal(s1.posted, 7); // FV-1, NC-1, FV-2, FP-1, REC-1, PAG-1, gasto
  assert.equal(s1.pending, 0);
  const s2 = await syncPostings(ctx);
  assert.equal(s2.posted, 0);
  const tb = await trialBalance(ctx, dayDate("2025-01-01"), dayDate("2025-12-31"));
  assert.equal(tb.totals.debit, tb.totals.credit);
  const setup = await loadSetup(ctx);
  const row = (id: string) => tb.rows.find((r) => r.id === id)!;
  assert.equal(row(setup.roles.receivable.id).closing, 11_900 - 1_190 + 2_380 - 10_710);
  assert.equal(row(setup.roles.taxOut.id).closing, 1_900 - 190 + 380);
  assert.equal(row(setup.roles.payable.id).closing, 0);
  console.log("2. facturas, notas crédito, facturas de proveedor, cobros, pagos y gastos se contabilizan una sola vez y cuadran: ok");

  // 2) Anular una factura ya contabilizada → reversión automática
  await db.invoice.update({ where: { id: voidLater.id }, data: { status: "void" } });
  const s3 = await syncPostings(ctx);
  assert.equal(s3.reversed, 1);
  assert.equal((await syncPostings(ctx)).reversed, 0);
  const tb2 = await trialBalance(ctx, dayDate("2025-01-01"), dayDate("2026-12-31")); // la reversión va con fecha de hoy
  assert.equal(tb2.rows.find((r) => r.id === setup.roles.receivable.id)!.closing, 0);
  console.log("3. factura anulada después de contabilizada: se reversa una sola vez: ok");

  // 3) Asientos manuales: cuadre y validaciones
  const accs = new Map((await db.account.findMany()).map((a) => [a.code, a.id]));
  await assert.rejects(() => createManualEntry(ctx, { date: "2025-06-01", lines: [{ accountId: accs.get("1105")!, debit: 100 }, { accountId: accs.get("3105")!, credit: 90 }] }), /no cuadra/);
  await assert.rejects(() => createManualEntry(ctx, { date: "2025-06-01", lines: [{ accountId: accs.get("1105")!, debit: 100 }] }), /al menos dos/);
  await assert.rejects(() => createManualEntry(ctx, { date: "2025-06-01", lines: [{ accountId: accs.get("1105")!, debit: 100, credit: 100 }, { accountId: accs.get("3105")!, credit: 0 }] }), /no a ambos|al menos dos/);
  const cap = await createManualEntry(ctx, { date: "2025-01-02", memo: "Aporte de capital", lines: [{ accountId: accs.get("1110")!, debit: 50_000 }, { accountId: accs.get("3105")!, credit: 50_000 }] });
  assert.equal(Number(cap.total), 50_000);
  console.log("4. asientos manuales: cuadre, mínimo dos líneas, débito o crédito: ok");

  // 4) Reportes
  const is = await incomeStatement(ctx, dayDate("2025-01-01"), dayDate("2025-12-31"));
  // Ingresos 2025: 10.000 + 2.000 (FV-2, se reversa en 2026) − 1.000 (devolución) · Compras 3.000 · Gastos 2.500
  assert.equal(is.totalIncome, 11_000);
  assert.equal(is.totalCosts, 3_000);
  assert.equal(is.totalExpenses, 2_500);
  assert.equal(is.netResult, 5_500);
  const bs = await balanceSheet(ctx, dayDate("2025-12-31"));
  assert.ok(bs.balanced, "El balance debe cuadrar");
  assert.equal(bs.unclosed, 5_500);
  const vat = await vatReport(ctx, dayDate("2025-03-01"), dayDate("2025-04-30"));
  assert.deepEqual(vat, { generated: 2_090, deductible: 570, payable: 1_520 });
  const lg = await ledger(ctx, accs.get("1110")!, dayDate("2025-01-01"), dayDate("2025-12-31"));
  assert.equal(lg.closing, 50_000 + 10_710 - 3_570 - 2_500);
  console.log("5. estado de resultados, balance general (cuadra), IVA del bimestre y libro mayor: ok");

  // 5) Extracto y conciliación
  const n1 = await addStatementLines(ctx, bank.id, [
    { date: "2025-03-25", description: "Consignación Cliente Uno", amount: 10_710 },
    { date: "2025-03-26", description: "Pago Proveedor Uno", amount: -3_570 },
    { date: "2025-03-31", description: "Comisión bancaria", amount: -8_500 },
  ]);
  assert.equal(n1, 3);
  assert.equal(await autoReconcile(ctx, bank.id), 2);
  const fee = await db.bankStatementLine.findFirstOrThrow({ where: { status: "unreconciled" } });
  const feeEntry = await reconcileWithAccount(ctx, fee.id, accs.get("5305")!, "Comisión");
  assert.equal(Number(feeEntry.total), 8_500);
  assert.equal(await db.bankStatementLine.count({ where: { status: "unreconciled" } }), 0);
  await unreconcile(ctx, fee.id);
  assert.equal((await db.journalEntry.findUniqueOrThrow({ where: { id: feeEntry.id } })).status, "reversed");
  await reconcileWithAccount(ctx, fee.id, accs.get("5305")!); // se puede volver a conciliar
  const matched = await db.bankStatementLine.findFirstOrThrow({ where: { paymentId: cobro.id } });
  assert.equal(matched.status, "reconciled");
  console.log("6. extracto: conciliación automática con pagos, comisión contra cuenta, deshacer y rehacer: ok");

  // 6) Cierre anual y bloqueo del periodo
  const closing = await closeYear(ctx, 2025);
  assert.equal(closing.result, 5_500 - 8_500);
  const is2 = await incomeStatement(ctx, dayDate("2025-01-01"), dayDate("2025-12-31"));
  assert.equal(is2.netResult, -3_000); // el asiento de cierre no anula el estado de resultados
  const bs2 = await balanceSheet(ctx, dayDate("2025-12-31"));
  assert.equal(bs2.unclosed, 0);
  assert.ok(bs2.balanced);
  await assert.rejects(() => createManualEntry(ctx, { date: "2025-12-01", lines: [{ accountId: accs.get("1105")!, debit: 1 }, { accountId: accs.get("3105")!, credit: 1 }] }), /cerrado/);
  await assert.rejects(() => closeYear(ctx, 2025), /ya está cerrado/);
  // Un documento con fecha en periodo cerrado se contabiliza el primer día abierto
  const late = await db.invoice.create({ data: { organizationId: o.id, number: "FV-9", customerId: cust.id, subtotal: 100, tax: 19, total: 119, balance: 119, issuedAt: d("2025-11-01"), dueDate: d("2025-12-01"), status: "issued" } });
  await syncPostings(ctx);
  const lateEntry = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "invoice", sourceId: late.id } });
  assert.equal(lateEntry.date.toISOString().slice(0, 10), "2026-01-01");
  // Reversar un asiento de periodo cerrado lo deja en el primer día abierto
  const rev = await reverseEntry(ctx, cap.id);
  assert.equal(rev.date.toISOString().slice(0, 10) >= "2026-01-01", true);
  await setLockDate(ctx, null);
  console.log("7. cierre anual: utilidad/pérdida, bloqueo del periodo, documentos tardíos y reversiones al primer día abierto: ok");

  // 7) Aislamiento
  await syncPostings(ctxB);
  assert.equal(await ctxB.db.journalEntry.count(), 0);
  const tbB = await trialBalance(ctxB, dayDate("2025-01-01"), dayDate("2026-12-31"));
  assert.equal(tbB.rows.length, 0);
  await assert.rejects(() => reconcileWithAccount(ctxB, fee.id, accs.get("5305")!));
  await assert.rejects(() => createManualEntry(ctxB, { date: "2026-02-01", lines: [{ accountId: accs.get("1105")!, debit: 1 }, { accountId: accs.get("3105")!, credit: 1 }] }), /inactivas|no existen/);
  console.log("8. aislamiento: otra empresa no ve asientos ni usa cuentas o extractos ajenos: ok");

  await cleanup(["test-acc", "test-acc-b"]);
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
