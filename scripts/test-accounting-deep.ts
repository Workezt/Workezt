import "dotenv/config";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import {
  addStatementLines, balanceSheet, closeYear, createAccount, createManualEntry, dayDate, deleteAccount, incomeStatement, loadSetup,
  postEntry, reconcileSummary, reconcileWithAccount, reconcileWithPayment, reverseEntry, saveAccountingConfig, setLockDate,
  syncPostings, toggleAccount, trialBalance, unreconcile,
} from "@/lib/apps/accounting";

/**
 * Contabilidad a fondo: partida doble sin centavos sueltos, contabilización automática una sola vez (también
 * con dos procesos a la vez), fechas en hora de Colombia, periodos cerrados, cierre y reapertura del año,
 * jerarquía PUC, conciliación sin dobles y diferencias, permisos de las acciones y aislamiento.
 * Ejecutar: DB_POOL_MAX=1 npx tsx scripts/test-accounting-deep.ts
 */
const SLUGS = ["test-acc-deep-a", "test-acc-deep-b"];

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  await prisma.bankStatementLine.deleteMany(w);
  await prisma.journalEntry.deleteMany(w);
  await prisma.account.deleteMany(w);
  await prisma.accountingConfig.deleteMany(w);
  await prisma.finExpense.deleteMany(w);
  await prisma.payment.deleteMany(w);
  await prisma.invoice.deleteMany(w);
  await prisma.quote.deleteMany(w);
  await prisma.bill.deleteMany(w);
  await prisma.journal.deleteMany(w);
  await prisma.customer.deleteMany(w);
  await prisma.supplier.deleteMany(w);
  await prisma.sequence.deleteMany(w);
  await prisma.domainEvent.deleteMany(w);
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
}

/** Todo asiento de la empresa cuadra (débitos = créditos, al centavo) y su total es la suma de débitos. */
async function assertAllBalanced(orgId: string) {
  const entries = await prisma.journalEntry.findMany({ where: { organizationId: orgId }, include: { lines: true } });
  for (const e of entries) {
    const d = e.lines.reduce((s, l) => s + Math.round(Number(l.debit) * 100), 0);
    const c = e.lines.reduce((s, l) => s + Math.round(Number(l.credit) * 100), 0);
    assert.equal(d, c, `El asiento ${e.number} no cuadra: ${d / 100} ≠ ${c / 100}`);
    assert.equal(Math.round(Number(e.total) * 100), d, `Total del asiento ${e.number}`);
  }
  return entries.length;
}

/** Toda acción exportada de Contabilidad pide permiso de escritura o de cierre antes de hacer nada. */
function actionsRequirePermission() {
  const src = readFileSync("app/(app)/accounting/actions.ts", "utf8");
  const fns = src.split(/export async function /).slice(1);
  assert.ok(fns.length >= 10);
  for (const f of fns) {
    const name = f.slice(0, f.indexOf("("));
    assert.match(f, /const ctx = await (write|manage)\(\)/, `La acción ${name} no valida permisos`);
  }
  assert.match(src, /const write = \(\) => actionContext\("accounting\.write", "accounting"\)/);
  assert.match(src, /const manage = \(\) => actionContext\("accounting\.close", "accounting"\)/);
  for (const f of ["saveConfig", "saveLockDate", "runCloseYear"]) assert.match(fns.find((x) => x.startsWith(f))!, /await manage\(\)/, `${f} requiere permiso de cierre`);
  assert.match(fns.find((x) => x.startsWith("reverse"))!, /closing[\s\S]*accounting\.close/, "Reversar el cierre requiere permiso de cierre");
}

async function main() {
  actionsRequirePermission();
  console.log("1. permisos: toda acción exige accounting.write (o accounting.close para cierre, bloqueo, configuración y reabrir el año): ok");

  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test contabilidad a fondo", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra empresa", status: "ACTIVE" } });
  try {
    const db = tenantDb(o.id);
    const ctx: ExecContext = { orgId: o.id, db, actorId: null };
    const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };
    await syncPostings(ctx); // siembra plan de cuentas y diarios
    await syncPostings(ctxB);
    const bank = await db.journal.findFirstOrThrow({ where: { type: "BANK" } });
    const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente Centavos" } });
    const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Proveedor Centavos" } });
    const at = (s: string) => new Date(s);

    // ── 2. Partida doble con centavos y documentos sin desglose ──
    // Total con un centavo de redondeo respecto a base + IVA
    await db.invoice.create({ data: { organizationId: o.id, number: "FV-C1", customerId: cust.id, subtotal: 33_333.33, tax: 6_333.33, total: 39_666.67, balance: 0, issuedAt: at("2025-02-10T15:00:00Z"), dueDate: at("2025-03-10T15:00:00Z"), status: "paid" } });
    await db.bill.create({ data: { organizationId: o.id, number: "FP-C1", supplierId: sup.id, subtotal: 1_000.1, tax: 190.02, total: 1_190.11, balance: 0, issuedAt: at("2025-02-11T15:00:00Z"), dueDate: at("2025-03-11T15:00:00Z"), status: "paid" } });
    // Factura creada desde una cotización solo con el total (subtotal e IVA en cero)
    const quote = await db.quote.create({ data: { organizationId: o.id, number: "COT-1", customerId: cust.id, subtotal: 50_000, tax: 9_500, total: 59_500 } });
    await db.invoice.create({ data: { organizationId: o.id, number: "FV-Q1", customerId: cust.id, quoteId: quote.id, total: 59_500, balance: 59_500, issuedAt: at("2025-02-12T15:00:00Z"), dueDate: at("2025-03-12T15:00:00Z"), status: "issued" } });
    // Un descuadre real (no de redondeo) no se contabiliza a la fuerza
    await db.invoice.create({ data: { organizationId: o.id, number: "FV-MAL", customerId: cust.id, subtotal: 100, tax: 19, total: 500, balance: 500, issuedAt: at("2025-02-13T15:00:00Z"), dueDate: at("2025-03-13T15:00:00Z"), status: "issued" } });
    const s1 = await syncPostings(ctx);
    assert.equal(s1.errors.length, 1);
    assert.match(s1.errors[0], /FV-MAL: El asiento no cuadra/);
    await db.invoice.deleteMany({ where: { number: "FV-MAL" } });
    const setup = await loadSetup(ctx);
    const tb0 = await trialBalance(ctx, dayDate("2025-01-01"), dayDate("2025-12-31"));
    const bal = (id: string) => tb0.rows.find((r) => r.id === id)?.closing ?? 0;
    assert.equal(bal(setup.roles.receivable.id), 39_666.67 + 59_500);
    assert.equal(bal(setup.roles.sales.id), 33_333.34 + 50_000); // ajuste al peso en la base
    assert.equal(bal(setup.roles.taxOut.id), 6_333.33 + 9_500); // IVA de la cotización
    assert.equal(bal(setup.roles.payable.id), 1_190.11);
    assert.equal(tb0.totals.debit, tb0.totals.credit);
    await assertAllBalanced(o.id);
    console.log("2. partida doble: centavos de redondeo ajustados a la base, factura sin desglose toma la cotización, descuadre real se rechaza: ok");

    // ── 3. Una sola vez aunque dos procesos contabilicen a la vez; anulación reversada una sola vez ──
    for (let i = 0; i < 6; i++) {
      await db.invoice.create({ data: { organizationId: o.id, number: `FV-P${i}`, customerId: cust.id, subtotal: 1_000, tax: 190, total: 1_190, balance: 1_190, issuedAt: at("2025-04-01T15:00:00Z"), dueDate: at("2025-05-01T15:00:00Z"), status: "issued" } });
    }
    const pay = await db.payment.create({ data: { organizationId: o.id, number: "REC-P", direction: "INBOUND", journalId: bank.id, partnerName: cust.name, amount: 1_190, date: at("2025-04-02T15:00:00Z") } });
    const [a, b] = await Promise.all([syncPostings(ctx), syncPostings(ctx)]);
    assert.deepEqual([...a.errors, ...b.errors], [], "Dos sincronizaciones a la vez no deben mostrar errores");
    assert.equal(a.posted + b.posted, 7);
    for (let i = 0; i < 6; i++) {
      const inv = await db.invoice.findFirstOrThrow({ where: { number: `FV-P${i}` } });
      assert.equal(await db.journalEntry.count({ where: { sourceType: "invoice", sourceId: inv.id } }), 1);
    }
    assert.equal(await db.journalEntry.count({ where: { sourceType: "payment", sourceId: pay.id } }), 1);
    await db.invoice.updateMany({ where: { number: { in: ["FV-P0", "FV-P1"] } }, data: { status: "void" } });
    const [v1, v2] = await Promise.all([syncPostings(ctx), syncPostings(ctx)]);
    assert.deepEqual([...v1.errors, ...v2.errors], []);
    assert.equal(v1.reversed + v2.reversed, 2);
    assert.equal(await db.journalEntry.count({ where: { sourceType: "reversal" } }), 2);
    assert.equal((await syncPostings(ctx)).reversed, 0);
    await assertAllBalanced(o.id);
    console.log("3. contabilización automática: una vez por documento con dos procesos a la vez; anulación reversada una sola vez: ok");

    // ── 4. Fechas en hora de Colombia ──
    const exp = await db.finExpense.create({ data: { organizationId: o.id, spentOn: dayDate("2025-06-01"), category: "rent", amount: 2_000, description: "Arriendo junio" } });
    const payYmd = await db.payment.create({ data: { organizationId: o.id, number: "PAG-YMD", direction: "OUTBOUND", journalId: bank.id, partnerName: sup.name, amount: 500, date: new Date("2025-06-01") } });
    const night = await db.invoice.create({ data: { organizationId: o.id, number: "FV-NOCHE", customerId: cust.id, subtotal: 100, tax: 19, total: 119, balance: 119, issuedAt: at("2025-07-01T02:30:00Z"), dueDate: at("2025-08-01T15:00:00Z"), status: "issued" } });
    await syncPostings(ctx);
    const dateOf = async (sourceType: string, id: string) => (await db.journalEntry.findFirstOrThrow({ where: { sourceType, sourceId: id } })).date.toISOString().slice(0, 10);
    assert.equal(await dateOf("fin_expense", exp.id), "2025-06-01", "Un gasto del 1 de junio no puede quedar en mayo");
    assert.equal(await dateOf("payment", payYmd.id), "2025-06-01", "Un pago con fecha del formulario conserva su día");
    assert.equal(await dateOf("invoice", night.id), "2025-06-30", "Factura de las 9:30 p. m. del 30 de junio en Colombia");
    console.log("4. fechas: gastos y pagos con fecha de calendario conservan el día; facturas usan la hora de Colombia: ok");

    // ── 5. Asientos manuales: doble clic, diario ajeno, cuentas de grupo ──
    const accs = async () => new Map((await db.account.findMany()).map((x) => [x.code, x.id]));
    let A = await accs();
    const token = "form-123";
    const entry = { date: "2025-08-01", memo: "Aporte", lines: [{ accountId: A.get("1110")!, debit: 100_000 }, { accountId: A.get("3105")!, credit: 100_000 }], token };
    const [m1, m2] = await Promise.all([createManualEntry(ctx, entry), createManualEntry(ctx, entry)]);
    assert.equal(m1.id, m2.id);
    assert.equal(await db.journalEntry.count({ where: { sourceType: "manual", memo: "Aporte" } }), 1);
    assert.equal((await createManualEntry(ctx, entry)).id, m1.id, "Reintento con el mismo formulario");
    const foreignJournal = await ctxB.db.journal.findFirstOrThrow();
    await assert.rejects(createManualEntry(ctx, { ...entry, token: undefined, journalId: foreignJournal.id }), /Diario no encontrado/);
    // Jerarquía PUC
    await assert.rejects(createAccount(ctx, { code: "111", name: "Corta", type: "ASSET" }), /al menos 4 dígitos/);
    await assert.rejects(createAccount(ctx, { code: "4136", name: "Tipo malo", type: "ASSET" }), /tipo Ingreso/);
    await assert.rejects(createAccount(ctx, { code: "8105", name: "Orden", type: "ASSET" }), /cuentas de orden/);
    const sub = await createAccount(ctx, { code: "111005", name: "Bancolombia", type: "ASSET" });
    A = await accs();
    await assert.rejects(createManualEntry(ctx, { date: "2025-08-02", lines: [{ accountId: A.get("1110")!, debit: 10 }, { accountId: A.get("3105")!, credit: 10 }] }), /tiene subcuentas/);
    await createManualEntry(ctx, { date: "2025-08-02", lines: [{ accountId: sub.id, debit: 10 }, { accountId: A.get("3105")!, credit: 10 }] });
    // La contabilización automática sigue funcionando sobre la cuenta del rol
    await db.payment.create({ data: { organizationId: o.id, number: "REC-SUB", direction: "INBOUND", journalId: bank.id, partnerName: cust.name, amount: 10, date: at("2025-08-03T15:00:00Z") } });
    assert.deepEqual((await syncPostings(ctx)).errors, []);
    console.log("5. asientos manuales: doble clic y reintento registran uno, diario de otra empresa rechazado, PUC (longitud, clase y tipo, subcuentas): ok");

    // ── 6. Borrar y desactivar cuentas ──
    await assert.rejects(deleteAccount(ctx, sub.id), /movimiento/);
    await assert.rejects(deleteAccount(ctx, setup.roles.profit.id), /contabilizar automáticamente/);
    const typo = await createAccount(ctx, { code: "5196", name: "Error de digitación", type: "EXPENSE" });
    await deleteAccount(ctx, typo.id);
    assert.equal(await db.account.count({ where: { code: "5196" } }), 0);
    await assert.rejects(deleteAccount(ctxB, sub.id)); // otra empresa no la encuentra
    await saveAccountingConfig(ctx, { roles: {}, journalAccounts: { [bank.id]: "111005" } });
    await assert.rejects(toggleAccount(ctx, sub.id), /banco o caja/);
    await saveAccountingConfig(ctx, { roles: {}, journalAccounts: {} });
    console.log("6. cuentas: no se borra con movimientos ni si es de un rol; la del banco no se desactiva; error de digitación se borra: ok");

    // ── 7. Conciliación bancaria ──
    const stmt = [
      { date: "2025-04-02", description: "Consignación", amount: 1_190 },
      { date: "2025-04-03", description: "Comisión", amount: -9_000 },
      { date: "2025-04-03", description: "Comisión", amount: -9_000 }, // dos idénticas en el mismo extracto: valen las dos
    ];
    assert.equal(await addStatementLines(ctx, bank.id, stmt), 3);
    assert.equal(await addStatementLines(ctx, bank.id, stmt), 0, "Pegar el mismo extracto otra vez no duplica");
    const lines = await db.bankStatementLine.findMany({ orderBy: [{ date: "asc" }, { createdAt: "asc" }] });
    const [dep, fee1, fee2] = lines;
    const pay2 = await db.payment.create({ data: { organizationId: o.id, number: "REC-P2", direction: "INBOUND", journalId: bank.id, partnerName: cust.name, amount: 1_190, date: at("2025-04-02T16:00:00Z") } });
    const tries = await Promise.allSettled([reconcileWithPayment(ctx, dep.id, pay.id), reconcileWithPayment(ctx, dep.id, pay.id)]);
    assert.equal(tries.filter((t) => t.status === "fulfilled").length, 1, "La misma línea no se concilia dos veces");
    await assert.rejects(reconcileWithPayment(ctx, dep.id, pay2.id), /ya está conciliado/);
    await db.bankStatementLine.create({ data: { organizationId: o.id, journalId: bank.id, date: dayDate("2025-04-02"), description: "Consignación repetida", amount: 1_190 } });
    const dep2 = await db.bankStatementLine.findFirstOrThrow({ where: { description: "Consignación repetida" } });
    await assert.rejects(reconcileWithPayment(ctx, dep2.id, pay.id), /ya está conciliado con otro movimiento/);
    await assert.rejects(reconcileWithAccount(ctx, fee1.id, A.get("1110")!), /tiene subcuentas|distinta/);
    const feeEntry = await reconcileWithAccount(ctx, fee1.id, A.get("5305")!);
    await assert.rejects(reconcileWithAccount(ctx, fee1.id, A.get("5305")!), /ya está conciliado/);
    await assert.rejects(reverseEntry(ctx, feeEntry.id), /conciliación bancaria/, "Ese asiento se deshace desde Conciliación");
    await unreconcile(ctx, fee1.id);
    await reconcileWithAccount(ctx, fee1.id, A.get("5305")!);
    const sum = await reconcileSummary(ctx, bank.id);
    assert.equal(sum.statement, 1_190 - 9_000 - 9_000 + 1_190);
    assert.equal(sum.unreconciled.count, 2); // la otra comisión y la consignación repetida
    assert.equal(sum.unreconciled.amount, -9_000 + 1_190);
    assert.equal(sum.difference, Math.round((sum.statement - sum.bookBalance) * 100) / 100);
    assert.ok(sum.paymentsNotInStatement.count >= 1);
    await assert.rejects(reconcileSummary(ctxB, bank.id), /diario de banco/);
    console.log("7. conciliación: sin dobles (línea, pago, reimportación), asiento de comisión solo se deshace desde Conciliación, diferencias calculadas: ok");

    // ── 8. Periodos cerrados y reversiones ──
    await setLockDate(ctx, "2025-08-31");
    await assert.rejects(createManualEntry(ctx, { date: "2025-08-15", lines: [{ accountId: sub.id, debit: 1 }, { accountId: A.get("3105")!, credit: 1 }] }), /cerrado/);
    await assert.rejects(postEntry(ctx, { date: dayDate("2025-08-31"), lines: [{ accountId: sub.id, debit: 1 }, { accountId: A.get("3105")!, credit: 1 }] }), /cerrado/);
    await assert.rejects(reverseEntry(ctx, m1.id, dayDate("2025-08-20")), /periodo está cerrado/, "Reversión con fecha en periodo cerrado");
    await assert.rejects(reverseEntry(ctx, m1.id, dayDate("2025-07-01")), /periodo está cerrado|anterior/);
    const revM = await reverseEntry(ctx, m1.id);
    assert.equal(revM.date.toISOString().slice(0, 10), "2025-09-01", "Sin fecha va al primer día abierto");
    await setLockDate(ctx, null);
    const late = await createManualEntry(ctx, { date: "2025-10-10", lines: [{ accountId: sub.id, debit: 5 }, { accountId: A.get("3105")!, credit: 5 }] });
    await assert.rejects(reverseEntry(ctx, late.id, dayDate("2025-10-01")), /anterior al asiento/);
    console.log("8. periodos cerrados: no se registra ni se reversa con fecha cerrada; sin fecha va al primer día abierto; reversión no antecede al asiento: ok");

    // ── 9. Cierre de año, reapertura y cuadre de informes ──
    await setLockDate(ctx, "2026-01-31");
    await assert.rejects(closeYear(ctx, 2025), /bloqueado hasta el 2026-01-31/);
    await setLockDate(ctx, null);
    await assert.rejects(closeYear(ctx, 2026), /años terminados/);
    const is = await incomeStatement(ctx, dayDate("2025-01-01"), dayDate("2025-12-31"));
    const [c1, c2] = await Promise.allSettled([closeYear(ctx, 2025), closeYear(ctx, 2025)]);
    assert.equal([c1, c2].filter((x) => x.status === "fulfilled").length, 1, "El año se cierra una sola vez");
    const closing = (c1.status === "fulfilled" ? c1.value : (c2 as PromiseFulfilledResult<Awaited<ReturnType<typeof closeYear>>>).value);
    assert.equal(closing.result, is.netResult);
    const bs = await balanceSheet(ctx, dayDate("2025-12-31"));
    assert.ok(bs.balanced, "Activo = pasivo + patrimonio");
    assert.equal(bs.unclosed, 0);
    assert.equal(bs.equity.flatMap((g) => g.accounts).find((x) => x.id === (closing.result >= 0 ? setup.roles.profit.id : setup.roles.loss.id))!.amount, Math.abs(closing.result) * (closing.result >= 0 ? 1 : -1));
    const tb = await trialBalance(ctx, dayDate("2025-01-01"), dayDate("2025-12-31"));
    assert.equal(tb.totals.debit, tb.totals.credit, "Balance de prueba: sumas iguales");
    assert.equal(Math.round(tb.rows.reduce((s, r) => s + (["ASSET", "EXPENSE"].includes(r.type) ? r.closing : -r.closing), 0) * 100), 0, "Saldos finales suman cero");
    for (const r of tb.rows.filter((x) => x.type === "INCOME" || x.type === "EXPENSE")) assert.equal(r.closing, 0, `La cuenta ${r.code} queda en cero tras el cierre`);
    // Reabrir: con el año bloqueado no se puede; desbloqueado sí, en la misma fecha, y se vuelve a cerrar
    await assert.rejects(reverseEntry(ctx, closing.entry.id), /quita el bloqueo/);
    await setLockDate(ctx, null);
    const reopen = await reverseEntry(ctx, closing.entry.id, dayDate("2026-03-01"));
    assert.equal(reopen.date.toISOString().slice(0, 10), "2025-12-31", "La reapertura va en la fecha del cierre");
    assert.equal((await balanceSheet(ctx, dayDate("2025-12-31"))).unclosed, closing.result);
    const again = await closeYear(ctx, 2025);
    assert.equal(again.result, closing.result);
    await setLockDate(ctx, null);
    await assertAllBalanced(o.id);
    console.log("9. cierre: un solo asiento aunque se pida dos veces, traslado del resultado, balance y balance de prueba cuadran, reabrir y volver a cerrar: ok");

    // ── 10. Aislamiento ──
    assert.equal(await ctxB.db.journalEntry.count(), 0);
    await assert.rejects(reconcileWithAccount(ctxB, fee2.id, A.get("5305")!));
    await assert.rejects(reverseEntry(ctxB, late.id));
    const tbB = await trialBalance(ctxB, dayDate("2025-01-01"), dayDate("2026-12-31"));
    assert.equal(tbB.rows.length, 0);
    console.log("10. aislamiento: otra empresa no ve, reversa ni concilia lo ajeno: ok");
  } finally {
    await cleanup();
  }
  console.log("✓ Contabilidad a fondo");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
