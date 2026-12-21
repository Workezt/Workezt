import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { closeSession, createOrder, ensurePos, openSession, priceCart, refundOrder, sessionSummary } from "@/lib/apps/pos";
import { createWarehouse } from "@/lib/apps/stock";
import { dayDate, syncPostings, trialBalance, loadSetup } from "@/lib/apps/accounting";

/** Punto de venta: precios, pagos combinados y cambio, inventario, devoluciones, arqueo, contabilidad y aislamiento. */
async function cleanup(slugs: string[]) {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: slugs } }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  await prisma.journalEntry.deleteMany(w);
  await prisma.account.deleteMany(w);
  await prisma.accountingConfig.deleteMany(w);
  await prisma.posCashMove.deleteMany(w);
  await prisma.posOrder.deleteMany(w);
  await prisma.posSession.deleteMany(w);
  await prisma.posRegister.deleteMany(w);
  await prisma.stockMovement.deleteMany(w);
  await prisma.stockQuant.deleteMany(w);
  await prisma.transfer.deleteMany(w);
  await prisma.operationType.deleteMany(w);
  await prisma.location.deleteMany(w);
  await prisma.warehouse.deleteMany(w);
  await prisma.product.deleteMany(w);
  await prisma.customer.deleteMany(w);
  await prisma.journal.deleteMany(w);
  await prisma.sequence.deleteMany(w);
  await prisma.domainEvent.deleteMany(w);
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
}

async function main() {
  const p = priceCart([{ quantity: 2, unitPrice: 10_000, discountPct: 10, taxRate: 19 }, { quantity: 1, unitPrice: 5_000, discountPct: 0, taxRate: 0 }]);
  assert.deepEqual([p.subtotal, p.tax, p.total], [23_000, 3_420, 26_420]);
  console.log("1. precios: descuento por línea, IVA por producto, productos exentos: ok");

  await cleanup(["test-pos", "test-pos-b"]);
  const o = await prisma.organization.create({ data: { slug: "test-pos", name: "Test POS", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: "test-pos-b", name: "Otra", status: "ACTIVE" } });
  const db = tenantDb(o.id);
  const ctx: ExecContext = { orgId: o.id, db, actorId: null };
  const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };
  await createWarehouse(ctx, { code: "PPAL", name: "Principal" });
  const shirt = await db.product.create({ data: { organizationId: o.id, sku: "CAM", name: "Camiseta", price: 10_000, taxRate: 19 } });
  const svc = await db.product.create({ data: { organizationId: o.id, sku: "SRV", name: "Estampado", price: 5_000, taxRate: 0, kind: "SERVICE" } });

  await ensurePos(ctx);
  await ensurePos(ctx);
  const reg = await db.posRegister.findFirstOrThrow();
  assert.equal(await db.posRegister.count(), 1);
  const s = await openSession(ctx, reg.id, 100_000);
  await assert.rejects(() => openSession(ctx, reg.id, 0), /ya tiene el turno/);
  console.log("2. caja por defecto (una sola), apertura con base, no dos turnos abiertos: ok");

  // Venta mixta con cambio: total 26.420 · tarjeta 20.000 + efectivo 10.000 → cambio 3.580
  const sale = await createOrder(ctx, s.id, {
    lines: [{ productId: shirt.id, quantity: 2, discountPct: 10 }, { productId: svc.id, quantity: 1 }],
    payments: [{ method: "card", amount: 20_000 }, { method: "cash", amount: 10_000 }],
  });
  assert.equal(sale.change, 3_580);
  assert.equal(sale.stockWarning, null);
  const pays = await db.posOrder.findUniqueOrThrow({ where: { id: sale.order.id }, include: { payments: true } });
  assert.equal(pays.payments.find((x) => x.method === "cash")!.amount.toString(), "6420"); // neto de cambio
  assert.equal(Number((await db.product.findUniqueOrThrow({ where: { id: shirt.id } })).stock), -2); // sin existencias: no frena la venta
  await assert.rejects(() => createOrder(ctx, s.id, { lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "cash", amount: 100 }] }), /Falta por pagar/);
  await assert.rejects(() => createOrder(ctx, s.id, { lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "card", amount: 50_000 }] }), /cambio/);
  await assert.rejects(() => createOrder(ctx, s.id, { lines: [{ productId: shirt.id, quantity: 1, discountPct: 120 }], payments: [{ method: "cash", amount: 50_000 }] }), /descuento/);
  console.log("3. venta: pago combinado, cambio solo en efectivo, faltante, descuentos inválidos, descuento de inventario: ok");

  // Devolución en el mismo turno
  const ref = await refundOrder(ctx, sale.order.id);
  assert.equal(Number(ref.total), -26_420);
  await assert.rejects(() => refundOrder(ctx, sale.order.id), /ya fue devuelta/);
  assert.equal(Number((await db.product.findUniqueOrThrow({ where: { id: shirt.id } })).stock), 0);
  console.log("4. devolución: venta espejo, no doble devolución, reingreso de inventario: ok");

  const sale2 = await createOrder(ctx, s.id, { lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "cash", amount: 11_900 }] });
  const sum = await sessionSummary(ctx, s.id);
  assert.equal(sum.sales, 26_420 + 11_900);
  assert.equal(sum.refunds, 26_420);
  assert.equal(sum.expectedCash, 100_000 + 6_420 - 26_420 + 11_900);
  const closed = await closeSession(ctx, s.id, 91_000);
  assert.equal(closed.difference, 91_000 - sum.expectedCash);
  await assert.rejects(() => closeSession(ctx, s.id, 1), /ya está cerrado/);
  await assert.rejects(() => createOrder(ctx, s.id, { lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "cash", amount: 20_000 }] }), /cerrado/);
  console.log("5. arqueo: ventas, devoluciones, efectivo esperado y diferencia; turno cerrado no vende: ok");

  // Contabilidad: ventas y devoluciones cuadran y el neto queda en ingresos
  const r = await syncPostings(ctx);
  assert.deepEqual(r.errors, []);
  assert.equal(r.posted, 4); // 3 ventas/devoluciones + el faltante del arqueo
  const setup = await loadSetup(ctx);
  const tb = await trialBalance(ctx, dayDate("2000-01-01"), dayDate("2100-01-01"));
  assert.equal(tb.totals.debit, tb.totals.credit);
  assert.equal(tb.rows.find((x) => x.id === setup.roles.sales.id)!.closing, 10_000); // solo la segunda venta
  assert.equal(tb.rows.find((x) => x.id === setup.roles.taxOut.id)!.closing, 1_900);
  void sale2;
  console.log("6. contabilidad: ventas y devoluciones POS cuadran, ingreso neto e IVA correctos: ok");

  // Aislamiento
  await assert.rejects(() => openSession(ctxB, reg.id, 0));
  await assert.rejects(() => refundOrder(ctxB, sale2.order.id));
  assert.equal(await ctxB.db.posOrder.count(), 0);
  console.log("7. aislamiento: otra empresa no abre cajas ni devuelve ventas ajenas: ok");
  await cleanup(["test-pos", "test-pos-b"]);
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
