import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { syncPostings } from "@/lib/apps/accounting";
import {
  addMonths, civilOrLocalYm, createExpense, deleteExpense, loadFinance, localDay, money, payRecurring, saveBudget, saveRecurring,
} from "@/lib/apps/finance";

/**
 * Finanzas a fondo: montos con formato colombiano, ventas de caja en ingresos y rentabilidad, costo de lo vendido
 * al costo promedio, devoluciones, gastos fijos sin duplicar (doble clic / pausados / fuera de ciclo), borrar un gasto
 * contabilizado, presupuesto contra lo ejecutado, cobros con fecha de calendario y aislamiento entre empresas.
 */
const SLUGS = ["test-fin-deep-a", "test-fin-deep-b"];

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  await prisma.journalEntry.deleteMany(w);
  await prisma.account.deleteMany(w);
  await prisma.accountingConfig.deleteMany(w);
  await prisma.finExpense.deleteMany(w);
  await prisma.finRecurringCost.deleteMany(w);
  await prisma.finIncome.deleteMany(w);
  await prisma.finBudget.deleteMany(w);
  await prisma.posOrder.deleteMany(w);
  await prisma.posSession.deleteMany(w);
  await prisma.posRegister.deleteMany(w);
  await prisma.payment.deleteMany(w);
  await prisma.invoice.deleteMany(w);
  await prisma.bill.deleteMany(w);
  await prisma.product.deleteMany(w);
  await prisma.journal.deleteMany(w);
  await prisma.customer.deleteMany(w);
  await prisma.sequence.deleteMany(w);
  await prisma.domainEvent.deleteMany(w);
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test Finanzas a fondo", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra empresa", status: "ACTIVE" } });
  try {
    const db = tenantDb(o.id), dbB = tenantDb(ob.id);
    const ctx: ExecContext = { orgId: o.id, db, actorId: null };
    const ctxB: ExecContext = { orgId: ob.id, db: dbB, actorId: null };
    const ym = localDay().slice(0, 7);
    const mid = (m: string) => new Date(`${m}-12T15:00:00Z`);

    // 1. Montos con formato colombiano
    assert.equal(money("1.500.000"), 1_500_000);
    assert.equal(money("$ 2.350,50"), 2_350.5);
    assert.equal(money("1500000"), 1_500_000);
    assert.equal(money("1500.25"), 1_500.25);
    assert.equal(money(1234.567), 1234.57);
    assert.throws(() => money("mil pesos"), /valor válido/);
    assert.throws(() => money("-5.000"), /mayor o igual a cero/);
    const e1 = await createExpense(ctx, { spentOn: `${ym}-03`, category: "rent", amount: "1.200.000", description: "Arriendo local" });
    assert.equal(Number(e1.amount), 1_200_000);
    await saveBudget(ctx, ym, { rent: "1.000.000", software: "250.000,50" });
    let f = await loadFinance(ctx, ym);
    assert.deepEqual(f.budget, { rent: 1_000_000, software: 250_000.5 });
    console.log("1. montos colombianos (1.500.000 / 2.350,50) en gastos y presupuesto; texto y negativos rechazados: ok");

    // 2. Ventas: facturas con líneas, nota crédito, caja con devolución; costo promedio actual del producto
    const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente Caja" } });
    const prod = await db.product.create({ data: { organizationId: o.id, sku: "P-1", name: "Tornillo", price: 1_000, cost: 400 } });
    const prodB = await dbB.product.create({ data: { organizationId: ob.id, sku: "SECRETO", name: "Producto ajeno", price: 1, cost: 999_999 } });
    await db.invoice.create({
      data: {
        organizationId: o.id, number: "FV-1", customerId: cust.id, subtotal: 10_000, tax: 1_900, total: 11_900, balance: 0, issuedAt: mid(ym), dueDate: mid(ym), status: "paid",
        lines: { create: [{ productId: prod.id, description: "Tornillo", quantity: 10, unitPrice: 1_000, subtotal: 10_000 }] },
      },
    });
    // Nota crédito por devolución de 2 unidades (líneas en positivo, el tipo resta)
    await db.invoice.create({
      data: {
        organizationId: o.id, number: "NC-1", type: "OUT_REFUND", customerId: cust.id, subtotal: 2_000, tax: 380, total: 2_380, balance: 0, issuedAt: mid(ym), dueDate: mid(ym), status: "paid",
        lines: { create: [{ productId: prod.id, description: "Devolución", quantity: 2, unitPrice: 1_000, subtotal: 2_000 }] },
      },
    });
    // Una línea que apunta a un producto de OTRA empresa: no debe tomar su costo ni su nombre
    await db.invoice.create({
      data: {
        organizationId: o.id, number: "FV-2", customerId: cust.id, subtotal: 500, tax: 0, total: 500, balance: 500, issuedAt: mid(ym), dueDate: mid(ym), status: "issued",
        lines: { create: [{ productId: prodB.id, description: "Servicio", quantity: 1, unitPrice: 500, subtotal: 500 }] },
      },
    });
    const cash = await db.journal.create({ data: { organizationId: o.id, code: "CAJ", name: "Caja", type: "CASH" } });
    const reg = await db.posRegister.create({ data: { organizationId: o.id, name: "Caja 1", cashJournalId: cash.id } });
    const ses = await db.posSession.create({ data: { organizationId: o.id, number: "T-1", registerId: reg.id } });
    // Venta a las 8 p. m. del último día del mes anterior en Colombia: cuenta en ese mes, no en este
    const prevYm = addMonths(ym, -1);
    const lastPrev = new Date(new Date(`${ym}-01T00:00:00-05:00`).getTime() - 4 * 3_600_000); // 20:00 del último día, hora Colombia
    const sale = await db.posOrder.create({
      data: {
        organizationId: o.id, number: "POS-1", sessionId: ses.id, customerId: null, subtotal: 5_000, tax: 950, total: 5_950, status: "partial", createdAt: mid(ym),
        lines: { create: [{ productId: prod.id, description: "Tornillo", quantity: 5, unitPrice: 1_000, subtotal: 5_000, total: 5_950 }] },
      },
    });
    await db.posOrder.create({
      data: {
        organizationId: o.id, number: "POS-2", sessionId: ses.id, refundOfId: sale.id, subtotal: -1_000, tax: -190, total: -1_190, status: "paid", createdAt: mid(ym),
        lines: { create: [{ productId: prod.id, description: "Tornillo", quantity: -1, unitPrice: 1_000, subtotal: -1_000, total: -1_190 }] },
      },
    });
    await db.posOrder.create({
      data: {
        organizationId: o.id, number: "POS-3", sessionId: ses.id, customerId: cust.id, customerName: "Cliente Caja", subtotal: 3_000, tax: 0, total: 3_000, status: "paid", createdAt: lastPrev,
        lines: { create: [{ productId: prod.id, description: "Tornillo", quantity: 3, unitPrice: 1_000, subtotal: 3_000, total: 3_000 }] },
      },
    });

    f = await loadFinance(ctx, ym);
    assert.equal(f.income.invoiced, 10_000 - 2_000 + 500);
    assert.equal(f.income.pos, 4_000); // 5.000 − 1.000 devueltos; la venta de las 8 p. m. del mes anterior no entra
    assert.equal(f.income.total, f.income.invoiced + f.income.pos + f.income.other);
    assert.equal(f.trend.at(-1)!.income, f.income.total);
    assert.equal(f.trend.at(-1)!.cost, f.cost.total);
    assert.equal((await loadFinance(ctx, prevYm)).income.pos, 3_000);

    // Rentabilidad (12 meses): costo = cantidad neta × costo promedio actual (400)
    const c = f.profitability.find((r) => r.id === cust.id)!;
    assert.equal(c.invoiced, 8_500);
    assert.equal(c.pos, 3_000);
    assert.equal(c.cogs, (10 - 2 + 3) * 400);
    assert.equal(c.margin, 8_500 + 3_000 - 4_400);
    const walkIn = f.profitability.find((r) => r.id === "")!;
    assert.equal(walkIn.name, "Ventas de caja sin cliente");
    assert.deepEqual([walkIn.pos, walkIn.cogs, walkIn.margin], [4_000, 4 * 400, 2_400]);
    const p = f.productProfitability.find((r) => r.id === prod.id)!;
    assert.deepEqual([p.qty, p.sales, p.cogs, p.margin], [15, 15_000, 6_000, 9_000]);
    const none = f.productProfitability.find((r) => r.id === "")!;
    assert.deepEqual([none.sales, none.cogs], [500, 0]); // el producto ajeno no presta su costo
    assert.ok(!JSON.stringify(f.productProfitability).includes("SECRETO"));
    // Las ventas por producto cuadran con las ventas por cliente (sin otros ingresos)
    const custSales = f.profitability.reduce((a, r) => a + r.invoiced + r.pos, 0);
    assert.equal(f.productProfitability.reduce((a, r) => a + r.sales, 0), custSales);
    // Si el costo promedio sube con una compra, la rentabilidad se recalcula con el nuevo costo
    await db.product.update({ where: { id: prod.id }, data: { cost: 500 } });
    assert.equal((await loadFinance(ctx, ym)).productProfitability.find((r) => r.id === prod.id)!.cogs, 15 * 500);
    console.log("2. ingresos con caja neta de devoluciones (hora Colombia), rentabilidad por cliente y producto con costo promedio, notas crédito y sin fuga de productos ajenos: ok");

    // 3. Gastos fijos: una cuota por mes aunque haya doble clic; pausados, terminados y fuera de ciclo no generan
    const rent = await saveRecurring(ctx, { name: "Hosting", category: "software", amount: "300.000", frequency: "monthly", dueDay: 28, startOn: addMonths(ym, -2) });
    const results = await Promise.allSettled([payRecurring(ctx, rent.id, ym), payRecurring(ctx, rent.id, ym), payRecurring(ctx, rent.id, ym)]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(await db.finExpense.count({ where: { recurringId: rent.id } }), 1);
    await assert.rejects(() => createExpense(ctx, { spentOn: `${ym}-05`, category: "software", amount: 1, recurringId: rent.id }), /ya está registrada/);
    const quarterly = await saveRecurring(ctx, { name: "Revisoría", category: "professional", amount: 900, frequency: "quarterly", dueDay: 10, startOn: addMonths(ym, -1) });
    await assert.rejects(() => payRecurring(ctx, quarterly.id, ym), /no tiene cuota/);
    await db.finRecurringCost.update({ where: { id: quarterly.id }, data: { active: false } });
    await assert.rejects(() => payRecurring(ctx, quarterly.id, addMonths(ym, 2)), /pausado/);
    const ended = await saveRecurring(ctx, { name: "Licencia", category: "software", amount: 50, frequency: "monthly", dueDay: 1, startOn: addMonths(ym, -3), endOn: addMonths(ym, -1) });
    await assert.rejects(() => payRecurring(ctx, ended.id, ym), /no tiene cuota/);
    await assert.rejects(() => payRecurring(ctxB, rent.id, ym), /no encontrado/); // otra empresa
    f = await loadFinance(ctx, ym);
    assert.ok(!f.cost.pending.some((r) => r.id === quarterly.id || r.id === ended.id));
    console.log("3. gastos fijos: una sola cuota con 3 clics simultáneos; fuera de ciclo, pausado, terminado y ajeno rechazados: ok");

    // 4. Presupuesto vs. ejecutado: lo ejecutado no incluye gastos fijos por pagar
    const water = await saveRecurring(ctx, { name: "Agua", category: "utilities", amount: 80_000, frequency: "monthly", dueDay: 28, startOn: ym });
    f = await loadFinance(ctx, ym);
    assert.equal(f.cost.actual.utilities, undefined);
    assert.equal(f.cost.by.utilities, 80_000);
    assert.equal(f.cost.pendingTotal, f.cost.total - f.cost.actualTotal);
    assert.ok(f.cost.pending.some((r) => r.id === water.id));
    assert.equal(f.cost.actual.rent, 1_200_000);
    assert.equal(f.cost.actual.software, 300_000);
    assert.equal(f.cost.total, Object.values(f.cost.by).reduce((a, b) => a + b, 0));
    console.log("4. presupuesto contra ejecutado (sin cuotas por pagar), total de costos = suma por categoría: ok");

    // 5. Cobro con fecha de calendario (medianoche UTC) del día 1: cuenta en ese mes
    assert.equal(civilOrLocalYm(new Date(`${ym}-01T00:00:00.000Z`)), ym);
    assert.equal(civilOrLocalYm(new Date(`${ym}-01T02:00:00.000Z`)), prevYm); // 9 p. m. del día anterior en Colombia
    await db.payment.create({ data: { organizationId: o.id, number: "REC-1", direction: "INBOUND", journalId: cash.id, partnerName: "Cliente Caja", amount: 7_000, date: new Date(`${ym}-01T00:00:00.000Z`) } });
    assert.equal((await loadFinance(ctx, ym)).collected, 7_000);
    assert.equal((await loadFinance(ctx, prevYm)).collected, 0);
    console.log("5. cobro con fecha elegida el día 1 cuenta en su mes: ok");

    // 6. Borrar un gasto ya contabilizado reversa su asiento; otra empresa no puede borrarlo
    const e2 = await createExpense(ctx, { spentOn: `${ym}-04`, category: "marketing", amount: "450.000", description: "Pauta" });
    await syncPostings(ctx);
    const entry = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "fin_expense", sourceId: e2.id } });
    await assert.rejects(() => deleteExpense(ctxB, e2.id), /ya no existe/);
    await deleteExpense(ctx, e2.id);
    assert.equal(await db.finExpense.count({ where: { id: e2.id } }), 0);
    const after = await db.journalEntry.findUniqueOrThrow({ where: { id: entry.id } });
    assert.equal(after.status, "reversed");
    // Un gasto sin contabilizar se borra sin asientos
    const e3 = await createExpense(ctx, { spentOn: `${ym}-04`, category: "marketing", amount: 10 });
    await deleteExpense(ctx, e3.id);
    assert.equal((await syncPostings(ctx)).errors.filter((x) => /Pauta/.test(x)).length, 0);
    console.log("6. borrar un gasto contabilizado lo reversa en Contabilidad; ajeno rechazado: ok");

    // 7. Aislamiento: la otra empresa no ve nada
    const fb = await loadFinance(ctxB, ym);
    assert.equal(fb.income.total, 0);
    assert.equal(fb.cost.total, 0);
    assert.equal(fb.profitability.length, 0);
    assert.equal(fb.productProfitability.length, 0);
    console.log("7. aislamiento: la otra empresa no ve ventas, caja, costos ni rentabilidad: ok");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
