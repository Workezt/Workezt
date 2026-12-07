import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { closeSession, createOrder, ensurePos, openSession, refundOrder, saveRegister, sessionSummary } from "@/lib/apps/pos";
import { addCashMove, posReport, zReport } from "@/lib/apps/pos-extras";
import { createWarehouse } from "@/lib/apps/stock";
import { dayDate, loadSetup, pendingPostings, syncPostings, trialBalance } from "@/lib/apps/accounting";

/** Punto de venta 2: reglas de caja, nota, entradas/salidas de efectivo, devoluciones parciales, informe Z, reportes y contabilidad. */
const SLUGS = ["test-pos2", "test-pos2-b"];
async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  await prisma.journalEntryLine.deleteMany({ where: { entry: { organizationId: { in: ids } } } });
  for (const m of ["journalEntry", "account", "accountingConfig", "posCashMove", "posOrder", "posSession", "posRegister", "stockMovement", "stockQuant", "transfer", "operationType", "location", "warehouse", "product", "customer", "journal", "sequence", "domainEvent"] as const) {
    await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany(w);
  }
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test POS 2", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra", status: "ACTIVE" } });
  const db = tenantDb(o.id);
  const ctx: ExecContext = { orgId: o.id, db, actorId: null };
  const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };
  await createWarehouse(ctx, { code: "PPAL", name: "Principal" });
  const shirt = await db.product.create({ data: { organizationId: o.id, sku: "CAM", name: "Camiseta", price: 10_000, cost: 6_000, taxRate: 19, category: "Ropa" } });
  const cap = await db.product.create({ data: { organizationId: o.id, sku: "GOR", name: "Gorra", price: 20_000, cost: 8_000, taxRate: 19, category: "Accesorios" } });
  await ensurePos(ctx);
  const reg = await db.posRegister.findFirstOrThrow();

  // ── Reglas de la caja ──
  await assert.rejects(() => saveRegister(ctx, { id: reg.id, name: reg.name, cashJournalId: reg.cashJournalId, maxDiscountPct: 150 }), /0 a 100/);
  await saveRegister(ctx, { id: reg.id, name: reg.name, cashJournalId: reg.cashJournalId, cardJournalId: reg.cardJournalId ?? undefined, transferJournalId: reg.transferJournalId ?? undefined, maxDiscountPct: 10, allowPriceChange: false, receiptHeader: "NIT 900.123.456-8", quickCash: [50000, 10000, 10000, -5] });
  const reg2 = await db.posRegister.findUniqueOrThrow({ where: { id: reg.id } });
  assert.deepEqual(reg2.quickCash, [10000, 50000], "billetes ordenados, sin repetidos ni negativos");
  const s = await openSession(ctx, reg.id, 50_000);
  await assert.rejects(() => createOrder(ctx, s.id, { lines: [{ productId: shirt.id, quantity: 1, discountPct: 20 }], payments: [{ method: "cash", amount: 20_000 }] }), /máximo permitido.*10 %/);
  await assert.rejects(() => createOrder(ctx, s.id, { lines: [{ productId: shirt.id, quantity: 1, unitPrice: 1 }], payments: [{ method: "cash", amount: 20_000 }] }), /no permite cambiar precios/);
  const managerSale = await createOrder(ctx, s.id, { lines: [{ productId: shirt.id, quantity: 1, discountPct: 50, unitPrice: 8_000 }], payments: [{ method: "cash", amount: 4_760 }], note: "Cliente frecuente" }, { manager: true });
  assert.equal(Number(managerSale.order.total), 4_760, "quien configura cajas puede dar más descuento y cambiar precio: 8.000 −50 % + IVA");
  assert.equal(managerSale.order.note, "Cliente frecuente");
  console.log("1. reglas de la caja: tope de descuento, cambio de precio, billetes rápidos, nota: ok");

  // ── Venta para devolución parcial: 3 camisetas + 1 gorra = (30.000 + 20.000) × 1,19 = 59.500 ──
  const sale = await createOrder(ctx, s.id, { lines: [{ productId: shirt.id, quantity: 3 }, { productId: cap.id, quantity: 1 }], payments: [{ method: "card", amount: 59_500 }] });
  const shirtLine = (await db.posOrderLine.findMany({ where: { orderId: sale.order.id } })).find((l) => l.productId === shirt.id)!;
  await assert.rejects(() => refundOrder(ctx, sale.order.id, "cash", [{ lineId: shirtLine.id, quantity: 4 }]), /solo quedan 3/);
  const r1 = await refundOrder(ctx, sale.order.id, "cash", [{ lineId: shirtLine.id, quantity: 1 }]);
  assert.equal(Number(r1.total), -11_900, "devuelve una camiseta con IVA");
  assert.equal((await db.posOrder.findUniqueOrThrow({ where: { id: sale.order.id } })).status, "partial");
  assert.equal(Number((await db.posOrderLine.findUniqueOrThrow({ where: { id: shirtLine.id } })).refundedQty), 1);
  const r2 = await refundOrder(ctx, sale.order.id, "card");
  assert.equal(Number(r2.total), -(59_500 - 11_900), "el resto: exactamente lo que faltaba");
  assert.equal((await db.posOrder.findUniqueOrThrow({ where: { id: sale.order.id } })).status, "refunded");
  await assert.rejects(() => refundOrder(ctx, sale.order.id), /ya fue devuelta/);
  console.log("2. devoluciones parciales: cantidad máxima, valor proporcional, estado parcial → devuelta, resto exacto: ok");

  // ── Entradas y salidas de efectivo ──
  const before = await sessionSummary(ctx, s.id);
  // base 50.000 + efectivo venta 4.760 − devolución 11.900 = 42.860
  assert.equal(before.expectedCash, 42_860);
  await assert.rejects(() => addCashMove(ctx, s.id, { kind: "OUT", amount: 100_000, reason: "Consignación" }), /solo debería haber/);
  await assert.rejects(() => addCashMove(ctx, s.id, { kind: "OUT", amount: 1000, reason: "x" }), /motivo/);
  await assert.rejects(() => addCashMove(ctx, s.id, { kind: "IN", amount: 1000, reason: "Sencillo", counterJournalId: reg.cashJournalId }), /misma caja/);
  await addCashMove(ctx, s.id, { kind: "IN", amount: 20_000, reason: "Sencillo del banco" });
  await addCashMove(ctx, s.id, { kind: "OUT", amount: 30_000, reason: "Consignación Bancolombia" });
  await addCashMove(ctx, s.id, { kind: "EXPENSE", amount: 2_860, reason: "Bolsas", accountCode: "519530" });
  await assert.rejects(() => addCashMove(ctx, s.id, { kind: "EXPENSE", amount: 100, reason: "Algo raro", accountCode: "1105" }), /Cuenta de gasto/);
  const after = await sessionSummary(ctx, s.id);
  assert.equal(after.expectedCash, 42_860 + 20_000 - 30_000 - 2_860);
  console.log("3. entradas y salidas de efectivo: validaciones y efectivo esperado: ok");

  // ── Informe Z ──
  const closed = await closeSession(ctx, s.id, 30_000, "cuadró");
  assert.equal(closed.difference, 0);
  await assert.rejects(() => addCashMove(ctx, s.id, { kind: "IN", amount: 1, reason: "Tarde" }), /cerrado/);
  const z = await zReport(ctx, s.id);
  assert.equal(z.tickets, 2);
  assert.equal(z.refundsCount, 2);
  assert.equal(z.difference, 0);
  assert.equal(z.moves.length, 3);
  assert.ok(z.byTax.some((t) => t.rate === 19));
  assert.equal(z.byCategory[0].category, "Ropa");
  assert.ok(z.first && z.last && z.first !== z.last, "rango de tiquetes");
  console.log("4. informe Z: tiquetes, devoluciones, IVA, categorías, movimientos y diferencia: ok");

  // ── Reporte de ventas ──
  const rep = await posReport(ctx, { from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) });
  assert.equal(rep.tickets, 2);
  assert.equal(rep.net, 4_760, "ventas − devoluciones");
  assert.equal(rep.byMethod.find((m) => m.key === "card")?.total, 59_500 - 47_600);
  assert.equal(rep.byHour.length, 24);
  assert.equal((await posReport(ctxB, { from: new Date(0), to: new Date(Date.now() + 86_400_000) })).tickets, 0, "aislado");
  console.log("5. reporte: neto, medios de pago, horas y aislamiento: ok");

  // ── Contabilidad: ventas, devoluciones y movimientos de caja cuadran ──
  const sync = await syncPostings(ctx);
  assert.deepEqual(sync.errors, []);
  assert.equal(await pendingPostings(ctx), 0);
  const tb = await trialBalance(ctx, dayDate("2000-01-01"), dayDate("2100-01-01"));
  assert.equal(tb.totals.debit, tb.totals.credit);
  const setup = await loadSetup(ctx);
  assert.equal(tb.rows.find((x) => x.id === setup.roles.cash.id)!.closing, 4_760 - 11_900 + 20_000 - 30_000 - 2_860, "caja: ventas, devolución, entrada, retiro y gasto");
  assert.equal(tb.rows.find((x) => x.code === "519530")?.closing ?? tb.rows.find((x) => x.code === "5195")?.closing, 2_860, "gasto en su cuenta");
  console.log("6. contabilidad: movimientos de caja y devoluciones parciales cuadran: ok");

  // ── Aislamiento ──
  await assert.rejects(() => addCashMove(ctxB, s.id, { kind: "IN", amount: 1, reason: "Ajena" }));
  await assert.rejects(() => zReport(ctxB, s.id));
  console.log("7. aislamiento: ok");
}

main().then(() => cleanup()).then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await cleanup().catch(() => undefined); await prisma.$disconnect(); process.exit(1); });
