import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb, type TenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import {
  addStatementLines, bookBalances, closeYear, createManualEntry, dashboard, dayDate, deleteStatementLine, isCostAccount, ledger,
  loadSetup, pendingPostings, postEntry, reconcileSummary, reconcileWithAccount, reverseEntry, reverseSourceEntry, setLockDate,
  syncPostings, unreconcile, vatPeriods,
} from "@/lib/apps/accounting";

/**
 * Contabilidad ↔ Finanzas y la cola de contabilización:
 *  1. la cola no se frena con documentos que fallan ni cuenta lo que nunca se contabiliza
 *  2. reverseSourceEntry dentro de la transacción del llamador (conserva la llave)
 *  3. reversar a mano un asiento de un documento no lo vuelve a contabilizar
 *  4. el consecutivo no se gasta cuando el documento ya tenía asiento
 *  5. bancos que comparten cuenta: cada diario con su saldo
 *  6. gastos con IVA, diario de caja, por pagar, proveedor con NIT e impuesto de renta (54)
 *  7. otros ingresos por tipo (proyectados no; borrados o devueltos se reversan)
 *  8. NIT del tercero en las líneas
 *  9. periodos de IVA bimestrales o cuatrimestrales
 *  12. libro mayor: saldo final real aunque se corte la lista, orden por registro
 *  11/15. cierre y bloqueo juntos; extracto de periodo cerrado no se borra
 * Ejecutar: npx tsx --env-file=.env scripts/test-finance-accounting.ts
 */
const SLUG = "test-fin-acc";

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: SLUG }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  await prisma.bankStatementLine.deleteMany(w);
  await prisma.journalEntry.deleteMany(w);
  await prisma.account.deleteMany(w);
  await prisma.accountingConfig.deleteMany(w);
  await prisma.withholding.deleteMany(w);
  await prisma.finExpense.deleteMany(w);
  await prisma.finIncome.deleteMany(w);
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

/** Reintenta ante errores transitorios de la base compartida (P2023 / 08P01). */
async function retry<T>(fn: () => Promise<T>, n = 3): Promise<T> {
  try { return await fn(); } catch (e) {
    if (n > 0 && /P2023|08P01|bind message/i.test(String((e as Error)?.message) + String((e as { code?: string })?.code))) return retry(fn, n - 1);
    throw e;
  }
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Test finanzas ↔ contabilidad", status: "ACTIVE" } });
  try {
    const db = tenantDb(o.id);
    const ctx: ExecContext = { orgId: o.id, db, actorId: null };
    await syncPostings(ctx); // siembra plan de cuentas y diarios
    const setup = await loadSetup(ctx);
    const acc = async () => new Map((await db.account.findMany()).map((a) => [a.code, a.id]));
    const A = await acc();
    const bank = await db.journal.findFirstOrThrow({ where: { code: "BNK" } });
    const cash = await db.journal.findFirstOrThrow({ where: { code: "CAJ" } });
    const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente NIT", taxId: "800.111.222-3" } });
    const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Proveedor NIT", taxId: "900.123.456-7" } });
    const at = (s: string) => new Date(s);
    const entryOf = (sourceType: string, sourceId: string) => db.journalEntry.findFirst({ where: { sourceType, sourceId }, include: { lines: { include: { account: true } } } });

    // ── 1. La cola no se frena ──
    for (let i = 0; i < 3; i++) {
      // Descuadre real (no de redondeo): nunca se contabiliza
      await db.invoice.create({ data: { organizationId: o.id, number: `FV-MAL${i}`, customerId: cust.id, subtotal: 100, tax: 19, total: 500, balance: 500, issuedAt: at(`2025-01-0${i + 1}T15:00:00Z`), dueDate: at("2025-02-01T15:00:00Z"), status: "issued" } });
    }
    for (let i = 0; i < 5; i++) {
      await db.invoice.create({ data: { organizationId: o.id, number: `FV-OK${i}`, customerId: cust.id, subtotal: 1_000, tax: 190, total: 1_190, balance: 1_190, issuedAt: at(`2025-02-0${i + 1}T15:00:00Z`), dueDate: at("2025-03-01T15:00:00Z"), status: "issued" } });
    }
    // Lo que nunca se contabiliza no es pendiente: factura en cero, pago reversado (en cero), retención de factura anulada
    await db.invoice.create({ data: { organizationId: o.id, number: "FV-CERO", customerId: cust.id, subtotal: 0, tax: 0, total: 0, balance: 0, issuedAt: at("2025-01-01T15:00:00Z"), dueDate: at("2025-02-01T15:00:00Z"), status: "issued" } });
    await db.payment.create({ data: { organizationId: o.id, number: "REC-REV", direction: "INBOUND", journalId: bank.id, partnerName: cust.name, amount: 0, date: at("2025-01-02T15:00:00Z") } });
    const voidInv = await db.invoice.create({ data: { organizationId: o.id, number: "FV-ANUL", customerId: cust.id, subtotal: 100, tax: 0, total: 100, balance: 100, issuedAt: at("2025-01-03T15:00:00Z"), dueDate: at("2025-02-01T15:00:00Z"), status: "void" } });
    await db.withholding.create({ data: { organizationId: o.id, sourceType: "invoice", sourceId: voidInv.id, kind: "RTEFTE", conceptName: "Servicios", base: 100, rate: 4, amount: 4, partnerName: cust.name, date: dayDate("2025-01-03") } });
    assert.equal(await pendingPostings(ctx), 8, "3 con error + 5 buenas; lo que no se contabiliza no cuenta");
    const s1 = await retry(() => syncPostings(ctx, 2));
    assert.equal(s1.posted, 2, "Las facturas buenas pasan aunque las dañadas estén primero en la cola");
    assert.equal(s1.failed, 3);
    assert.ok(s1.errors.some((e) => /FV-MAL0: El asiento no cuadra/.test(e)), s1.errors.join(" | "));
    assert.equal(s1.pending, 6);
    const s2 = await retry(() => syncPostings(ctx, 2));
    assert.equal(s2.posted, 2);
    const s3 = await retry(() => syncPostings(ctx, 2));
    assert.equal(s3.posted, 1);
    assert.equal(s3.pending, 3, "Solo quedan las dañadas, que siguen pendientes con su error");
    assert.equal(await db.journalEntry.count({ where: { sourceType: { in: ["withholding", "payment"] } } }), 0);
    await db.invoice.deleteMany({ where: { number: { startsWith: "FV-MAL" } } });
    assert.equal(await pendingPostings(ctx), 0);
    console.log("1. cola: los documentos con error se reportan y no frenan a los demás; lo no contabilizable no es pendiente: ok");

    // ── 3. Reversar a mano el asiento de una factura no la vuelve a contabilizar ──
    const ok0 = await db.invoice.findFirstOrThrow({ where: { number: "FV-OK0" } });
    const e0 = (await entryOf("invoice", ok0.id))!;
    await reverseEntry(ctx, e0.id); // como desde la página del asiento
    const after = (await entryOf("invoice", ok0.id))!;
    assert.equal(after.id, e0.id, "La llave de origen se conserva");
    assert.equal(after.status, "reversed");
    assert.equal(await pendingPostings(ctx), 0);
    assert.equal((await retry(() => syncPostings(ctx))).posted, 0, "La sincronización no la vuelve a contabilizar");
    assert.equal(await db.journalEntry.count({ where: { sourceType: "invoice", sourceId: ok0.id } }), 1);
    // La conciliación bancaria sí se puede deshacer y rehacer (libera su llave), en una sola transacción
    await addStatementLines(ctx, bank.id, [{ date: "2025-03-05", description: "Comisión", amount: -5_000 }]);
    const fee = await db.bankStatementLine.findFirstOrThrow({ where: { description: "Comisión" } });
    const feeEntry = await reconcileWithAccount(ctx, fee.id, A.get("5305")!);
    await unreconcile(ctx, fee.id);
    assert.equal((await db.bankStatementLine.findUniqueOrThrow({ where: { id: fee.id } })).status, "unreconciled");
    assert.equal((await db.journalEntry.findUniqueOrThrow({ where: { id: feeEntry.id } })).sourceType, "bank_line:reversed");
    await reconcileWithAccount(ctx, fee.id, A.get("5305")!);
    console.log("3. reversión manual de un documento sincronizado conserva la llave (no se re-contabiliza); conciliación sí se rehace: ok");

    // ── 4. El consecutivo no se gasta con un documento ya contabilizado ──
    const seq = async () => (await db.sequence.findFirstOrThrow({ where: { key: "AS" } })).value;
    const before = await seq();
    const ok1 = await db.invoice.findFirstOrThrow({ where: { number: "FV-OK1" } });
    await assert.rejects(
      postEntry(ctx, { date: dayDate("2025-02-02"), sourceType: "invoice", sourceId: ok1.id, lines: [{ accountId: A.get("1305")!, debit: 1 }, { accountId: A.get("4135")!, credit: 1 }] }),
      (e: { code?: string }) => e.code === "P2002",
    );
    assert.equal(await seq(), before, "No se consumió número");
    const m = await createManualEntry(ctx, { date: "2025-02-03", memo: "Prueba número", lines: [{ accountId: A.get("1380")!, debit: 10 }, { accountId: A.get("3105")!, credit: 10 }] });
    assert.equal(m.number, `AS-${String(before + 1).padStart(6, "0")}`, "Sin huecos");
    console.log("4. consecutivo: un documento duplicado no gasta número: ok");

    // ── 5. Dos bancos con la misma cuenta contable ──
    const bank2 = await db.journal.create({ data: { organizationId: o.id, code: "BNK2", name: "Banco 2", type: "BANK" } });
    await db.payment.create({ data: { organizationId: o.id, number: "REC-B1", direction: "INBOUND", journalId: bank.id, partnerName: cust.name, invoiceId: ok1.id, amount: 1_000, date: at("2025-03-01T15:00:00Z") } });
    await db.payment.create({ data: { organizationId: o.id, number: "REC-B2", direction: "INBOUND", journalId: bank2.id, partnerName: cust.name, amount: 300, date: at("2025-03-01T15:00:00Z") } });
    await retry(() => syncPostings(ctx));
    const books = await bookBalances(ctx);
    const total1110 = await db.journalEntryLine.aggregate({ where: { accountId: setup.roles.bank.id, entry: { organizationId: o.id } }, _sum: { debit: true, credit: true } });
    const whole = Math.round((Number(total1110._sum.debit) - Number(total1110._sum.credit)) * 100) / 100;
    assert.equal(books.get(bank2.id), 300, "Banco 2 solo con sus movimientos");
    assert.equal(books.get(bank.id), Math.round((whole - 300) * 100) / 100, "Banco 1 con el resto de la cuenta");
    assert.equal((await reconcileSummary(ctx, bank2.id)).bookBalance, 300);
    const dash = await dashboard(ctx);
    assert.equal(dash.banks.find((b) => b.id === bank2.id)!.book, 300);
    const pay1 = await db.payment.findFirstOrThrow({ where: { number: "REC-B1" } });
    assert.equal((await entryOf("payment", pay1.id))!.lines[0].partnerNit, "800111222", "NIT del cliente en el cobro");
    console.log("5. bancos que comparten cuenta: cada diario con el saldo de sus asientos (reconciliación y tablero): ok");

    // ── 6. Gastos de Finanzas ──
    const ex1 = await db.finExpense.create({ data: { organizationId: o.id, spentOn: dayDate("2025-03-10"), category: "rent", amount: 119_000, taxAmount: 19_000, journalId: cash.id, paid: true, description: "Arriendo con IVA" } });
    const ex2 = await db.finExpense.create({ data: { organizationId: o.id, spentOn: dayDate("2025-03-11"), category: "taxes", amount: 50_000, paid: false, supplierId: sup.id, vendor: "texto", description: "Renta" } });
    const ex3 = await db.finExpense.create({ data: { organizationId: o.id, spentOn: dayDate("2025-03-12"), category: "software", amount: 100, taxAmount: 100, description: "IVA mal" } });
    const s6 = await retry(() => syncPostings(ctx));
    assert.ok(s6.errors.some((e) => /el IVA/.test(e)), "IVA igual al total se rechaza con su motivo");
    const lineMap = async (id: string) => new Map((await entryOf("fin_expense", id))!.lines.map((l) => [l.account.code, { d: Number(l.debit), c: Number(l.credit), nit: l.partnerNit, name: l.partnerName }]));
    const l1 = await lineMap(ex1.id);
    assert.deepEqual([l1.get("5120")!.d, l1.get("240810")!.d, l1.get("1105")!.c], [100_000, 19_000, 119_000], "Base al gasto, IVA descontable, crédito a la caja elegida");
    assert.equal((await entryOf("fin_expense", ex1.id))!.journalId, cash.id);
    const l2 = await lineMap(ex2.id);
    assert.equal(l2.get("5405")!.d, 50_000, "Impuestos → 5405 impuesto de renta");
    assert.equal(l2.get("2335")!.c, 50_000, "Por pagar → 2335");
    assert.equal(l2.get("2335")!.nit, "900123456");
    assert.equal(l2.get("2335")!.name, "Proveedor NIT", "Tercero del proveedor registrado");
    await db.finExpense.delete({ where: { id: ex3.id } });
    console.log("6. gastos: base + IVA descontable, caja elegida, por pagar a 2335, proveedor con NIT, impuestos a 5405: ok");

    // ── 7. Otros ingresos ──
    const kinds: [string, string][] = [["other", "4250"], ["interest", "4210"], ["asset_sale", "4245"], ["contribution", "3105"], ["loan", "2105"]];
    const incomes: { id: string }[] = [];
    for (const [kind] of kinds) incomes.push(await db.finIncome.create({ data: { organizationId: o.id, receivedOn: dayDate("2025-04-01"), description: `Ingreso ${kind}`, amount: 1_000, status: "received", kind, customerId: kind === "other" ? cust.id : null } }));
    const sched = await db.finIncome.create({ data: { organizationId: o.id, receivedOn: dayDate("2025-04-02"), description: "Proyectado", amount: 9_999, status: "scheduled" } });
    const toCash = await db.finIncome.create({ data: { organizationId: o.id, receivedOn: dayDate("2025-04-03"), description: "En caja", amount: 500, status: "received", journalId: cash.id } });
    await retry(() => syncPostings(ctx));
    for (let i = 0; i < kinds.length; i++) {
      const e = (await entryOf("fin_income", incomes[i].id))!;
      const codes = new Map(e.lines.map((l) => [l.account.code, l]));
      assert.equal(Number(codes.get(kinds[i][1])?.credit), 1_000, `${kinds[i][0]} → ${kinds[i][1]}`);
      assert.equal(Number(codes.get("1110")?.debit), 1_000, "Entra al banco por defecto");
    }
    assert.equal((await entryOf("fin_income", incomes[0].id))!.lines[0].partnerNit, "800111222");
    assert.equal(await entryOf("fin_income", sched.id), null, "Un ingreso proyectado no se contabiliza");
    assert.ok((await entryOf("fin_income", toCash.id))!.lines.some((l) => l.account.code === "1105" && Number(l.debit) === 500));
    // Como Finanzas: borra (o cambia) el ingreso y reversa su asiento en la misma transacción
    const victim = incomes[1];
    const res = await db.$transaction(async (t) => {
      const tx = t as unknown as TenantDb;
      await tx.finIncome.deleteMany({ where: { id: victim.id } });
      return reverseSourceEntry(ctx, tx, "fin_income", victim.id, { memo: "Ingreso eliminado en Finanzas" });
    });
    assert.ok(res?.reversedId);
    const ve = (await entryOf("fin_income", victim.id))!;
    assert.equal(ve.status, "reversed", "La llave se conserva");
    assert.match((await db.journalEntry.findUniqueOrThrow({ where: { id: res!.reversedId } })).memo, /Ingreso eliminado/);
    assert.equal(await reverseSourceEntry(ctx, db, "fin_income", victim.id), null, "Sin asiento vigente → null");
    // Red de seguridad: un ingreso borrado sin reversar, o devuelto a proyectado, se reversa en la siguiente pasada
    await db.finIncome.delete({ where: { id: incomes[2].id } });
    await db.finIncome.update({ where: { id: incomes[3].id }, data: { status: "scheduled" } });
    const s7 = await retry(() => syncPostings(ctx));
    assert.equal(s7.reversed, 2);
    assert.equal((await entryOf("fin_income", incomes[2].id))!.status, "reversed");
    // El devuelto a proyectado libera su llave: cuando vuelva a llegar, se contabiliza de nuevo
    assert.equal(await entryOf("fin_income", incomes[3].id), null);
    await db.finIncome.update({ where: { id: incomes[3].id }, data: { status: "received" } });
    assert.equal((await retry(() => syncPostings(ctx))).posted, 1);
    assert.equal((await entryOf("fin_income", incomes[3].id))!.status, "posted");
    console.log("7. otros ingresos: cuenta por tipo (aporte a patrimonio, préstamo a pasivo), proyectados no, reversión en la transacción de Finanzas: ok");

    // ── 9. Periodos de IVA ──
    const bi = vatPeriods(2025), cu = vatPeriods(2025, "CUATRIMESTRAL");
    assert.equal(bi.length, 6);
    assert.equal(cu.length, 3);
    assert.deepEqual([cu[1].from.toISOString().slice(0, 10), cu[1].to.toISOString().slice(0, 10), cu[1].label], ["2025-05-01", "2025-08-31", "May–Ago"]);
    assert.equal(bi[0].to.toISOString().slice(0, 10), "2025-02-28");
    assert.ok(isCostAccount("6135") && isCostAccount("3605") && !isCostAccount("4135") && !isCostAccount("1110"));
    console.log("9. IVA bimestral y cuatrimestral; cuentas ocultas con «Ocultar costos»: ok");

    // ── 12. Libro mayor ──
    const lg1380 = A.get("1380")!;
    const made: { number: string }[] = [];
    for (let i = 0; i < 4; i++) made.push(await createManualEntry(ctx, { date: "2025-05-05", memo: `Mayor ${i}`, lines: [{ accountId: lg1380, debit: 100 * (i + 1), partnerName: "Cliente NIT" }, { accountId: A.get("3105")!, credit: 100 * (i + 1) }] }));
    const full = await ledger(ctx, lg1380, dayDate("2025-05-01"), dayDate("2025-05-31"));
    const cut = await ledger(ctx, lg1380, dayDate("2025-05-01"), dayDate("2025-05-31"), 2);
    assert.equal(full.closing, full.opening + 1_000);
    assert.equal(cut.closing, full.closing, "El saldo final no depende de cuántas filas se muestran");
    assert.ok(cut.truncated);
    assert.deepEqual(full.rows.map((r) => r.entry.number), made.map((x) => x.number), "Mismo día: en orden de registro");
    assert.equal(full.rows[0].partnerNit, "800111222", "NIT completado desde la ficha del cliente");
    console.log("12. libro mayor: saldo final real con la lista cortada, orden por fecha y registro; NIT del tercero en asientos manuales: ok");

    // ── 11 y 15. Cierre atómico; extracto de periodo cerrado ──
    await addStatementLines(ctx, bank.id, [{ date: "2025-06-01", description: "Mov viejo", amount: 10 }]);
    const old = await db.bankStatementLine.findFirstOrThrow({ where: { description: "Mov viejo" } });
    const closing = await closeYear(ctx, 2025);
    assert.equal((await loadSetup(ctx)).lockDate?.toISOString().slice(0, 10), "2025-12-31", "El cierre deja el bloqueo en la misma transacción");
    assert.equal((await db.journalEntry.findUniqueOrThrow({ where: { id: closing.entry.id } })).status, "posted");
    await assert.rejects(deleteStatementLine(ctx, old.id), /periodo cerrado/);
    await setLockDate(ctx, null);
    await deleteStatementLine(ctx, old.id);
    console.log("11/15. cierre y bloqueo juntos; un movimiento de extracto de periodo cerrado no se borra: ok");

    // Todo cuadra
    for (const e of await prisma.journalEntry.findMany({ where: { organizationId: o.id }, include: { lines: true } })) {
      const d = e.lines.reduce((s, l) => s + Math.round(Number(l.debit) * 100), 0);
      const c = e.lines.reduce((s, l) => s + Math.round(Number(l.credit) * 100), 0);
      assert.equal(d, c, `El asiento ${e.number} no cuadra`);
    }
    console.log("✓ Finanzas ↔ Contabilidad");
  } finally {
    await cleanup();
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
