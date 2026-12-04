import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { adjustStock, createWarehouse, operationType } from "@/lib/apps/stock";
import { onTimePct, supplierStats } from "@/lib/apps/partners";
import { stockAt, totalOf } from "@/lib/apps/stock-at";
import { agingReport } from "@/lib/apps/aging";
import { creditStatus } from "@/lib/apps/credit";
import { CustomerInput } from "@/lib/apps/crm";

/**
 * Mejoras tomadas de la revisión de Odoo: cumplimiento del proveedor, existencias a una fecha,
 * cartera por antigüedad (clientes y proveedores) y cupo de crédito del cliente.
 */
const SLUG = "test-partners";
const DAY = 864e5;
const ago = (d: number) => new Date(Date.now() - d * DAY);

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: SLUG }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  for (const m of ["invoice", "bill", "salesOrder", "purchaseOrder", "stockMovement", "stockQuant", "transfer", "operationType", "location", "warehouse", "product", "supplier", "customer", "activity", "domainEvent", "notification", "auditLog", "sequence"] as const) {
    await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany(w).catch(() => {});
  }
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
}

async function main() {
  await cleanup();
  const org = await prisma.organization.create({ data: { slug: SLUG, name: "Test Clientes y Proveedores", status: "ACTIVE" } });
  const base: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: null };
  const ctx = { ...base, can: () => true, restricted: () => false, hasModule: () => true } as unknown as OrgContext;
  const wh = await createWarehouse(ctx, { code: "PRI", name: "Principal" });
  const rec = await operationType(ctx, wh.id, "RECEIPT");

  // ── 1. Cumplimiento del proveedor ──
  const [alfa, beta] = await Promise.all(["Alfa", "Beta"].map((name) => ctx.db.supplier.create({ data: { organizationId: org.id, name } })));
  let seq = 0;
  const po = async (supplierId: string, expectedDaysAgo: number | null, receivedDaysAgo: number | null, receiptStatus = receivedDaysAgo === null ? "none" : "full") => {
    const p = await ctx.db.purchaseOrder.create({ data: { organizationId: org.id, number: `OC-${++seq}`, supplierId, warehouseId: wh.id, status: receiptStatus === "full" ? "received" : "purchase", receiptStatus, createdAt: ago(40), confirmedAt: ago(40), expectedAt: expectedDaysAgo === null ? null : ago(expectedDaysAgo) } });
    if (receivedDaysAgo !== null) await ctx.db.transfer.create({ data: { organizationId: org.id, number: `REC-${seq}`, operationTypeId: rec.id, srcLocationId: wh.stockLocationId!, destLocationId: wh.stockLocationId!, status: "done", sourceType: "purchase_order", sourceId: p.id, doneAt: ago(receivedDaysAgo) } });
    return p;
  };
  await po(alfa.id, 10, 10);   // a tiempo (mismo día)
  await po(alfa.id, 10, 9.5);  // a tiempo (dentro del día de gracia)
  await po(alfa.id, 10, 4);    // 6 días tarde
  await po(alfa.id, 5, null);  // sin recibir y ya venció: tardía (5 días)
  await po(alfa.id, -3, null); // aún no llega su fecha: no cuenta
  await po(alfa.id, null, 2);  // sin fecha prevista: no cuenta
  await po(beta.id, 3, 3);
  const ss = await supplierStats(ctx);
  const a = ss.get(alfa.id)!;
  assert.deepEqual([a.measured, a.onTime, onTimePct(a)], [4, 2, 50], "mide solo órdenes con fecha prevista ya vencida o recibida");
  assert.equal(a.avgDelay, 5.5, "promedio de retraso de las tardías: (6 + 5) / 2");
  assert.equal(onTimePct(ss.get(beta.id)!), 100);
  console.log("1. cumplimiento del proveedor: % a tiempo, día de gracia, pendientes vencidas cuentan como tardías: ok");

  // ── 2. Existencias a una fecha ──
  const wh2 = await createWarehouse(ctx, { code: "SEC", name: "Secundaria" });
  const prod = await ctx.db.product.create({ data: { organizationId: org.id, sku: "P-1", name: "Tornillo", unit: "UND", price: 100, cost: 50 } });
  await adjustStock(ctx, prod.id, wh.stockLocationId!, 10);
  await prisma.stockMovement.updateMany({ where: { organizationId: org.id, productId: prod.id }, data: { createdAt: ago(5) } });
  await adjustStock(ctx, prod.id, wh2.stockLocationId!, 3);
  await prisma.stockMovement.updateMany({ where: { organizationId: org.id, productId: prod.id, createdAt: { gt: ago(1) } }, data: { createdAt: ago(3) } });
  await adjustStock(ctx, prod.id, wh.stockLocationId!, 6); // hoy salen 4
  const at4 = await stockAt(ctx, ago(4));
  assert.equal(totalOf(at4.stock.get(prod.id)), 10, "hace 4 días: 10 en Principal");
  assert.equal(at4.stock.get(prod.id)?.get(wh2.id) ?? 0, 0);
  const at2 = await stockAt(ctx, ago(2));
  assert.deepEqual([at2.stock.get(prod.id)?.get(wh.id), at2.stock.get(prod.id)?.get(wh2.id)], [10, 3], "hace 2 días: 10 + 3");
  assert.equal(totalOf((await stockAt(ctx, ago(6))).stock.get(prod.id)), 0, "antes de la primera entrada: nada");
  assert.equal(totalOf((await stockAt(ctx, new Date())).stock.get(prod.id)), 9, "hoy: 6 + 3");
  assert.equal(totalOf((await stockAt(ctx, ago(2), wh2.id)).stock.get(prod.id)), 3, "filtrado por almacén");
  console.log("2. existencias a una fecha: deshace movimientos posteriores, por almacén: ok");

  // ── 3. Cartera por antigüedad ──
  const [c1, c2] = await Promise.all(["Cliente Uno", "Cliente Dos"].map((name) => ctx.db.customer.create({ data: { organizationId: org.id, name } })));
  let inv = 0;
  const invoice = (customerId: string, balance: number, dueDaysAgo: number, status = "issued") =>
    ctx.db.invoice.create({ data: { organizationId: org.id, number: `FV-${++inv}`, customerId, total: balance, balance, dueDate: ago(dueDaysAgo), status } });
  await invoice(c1.id, 100, -10); // por vencer (no esta semana)
  await invoice(c1.id, 50, -3);   // por vencer esta semana
  await invoice(c1.id, 200, 15);  // 1–30
  await invoice(c1.id, 300, 95);  // +90
  await invoice(c2.id, 70, 45);   // 31–60
  await invoice(c2.id, 999, 45, "paid"); // pagada: no cuenta
  const ar = await agingReport(ctx, "customers");
  const r1 = ar.rows.find((r) => r.id === c1.id)!;
  assert.deepEqual([r1.current, r1.d30, r1.older, r1.total, r1.overdue, r1.oldestDays, r1.docs], [150, 200, 300, 650, 500, 95, 4]);
  assert.deepEqual([ar.totals.d60, ar.totals.total, ar.totals.dueThisWeek], [70, 720, 50]);
  await ctx.db.bill.create({ data: { organizationId: org.id, number: "FP-1", supplierId: alfa.id, total: 400, balance: 400, dueDate: ago(70) } });
  const ap = await agingReport(ctx, "suppliers");
  assert.deepEqual([ap.rows.length, ap.totals.d90, ap.totals.total], [1, 400, 400], "proveedores: 61–90 días");
  console.log("3. cartera por antigüedad: tramos, por vencer esta semana, pagadas excluidas, clientes y proveedores: ok");

  // ── 4. Cupo de crédito ──
  assert.equal(CustomerInput.parse({ name: "Cliente X", creditLimit: "1500000" }).creditLimit, 1500000);
  assert.equal(CustomerInput.parse({ name: "Cliente X", creditLimit: "" }).creditLimit, null, "vacío = sin cupo");
  assert.equal(CustomerInput.parse({ name: "Cliente X" }).creditLimit, undefined, "ausente = no se toca");
  assert.equal(CustomerInput.safeParse({ name: "Cliente X", creditLimit: "-5" }).success, false);
  assert.equal(CustomerInput.safeParse({ name: "Cliente X", creditLimit: "abc" }).success, false);
  let cs = await creditStatus(ctx, c2.id, { adding: 1_000_000 });
  assert.deepEqual([cs.limit, cs.exceeds, cs.inArrears, cs.overdue], [null, false, true, 70], "sin cupo no avisa de cupo, sí de mora");
  await ctx.db.customer.update({ where: { id: c2.id }, data: { creditLimit: 1000 } });
  await ctx.db.salesOrder.create({ data: { organizationId: org.id, number: "PV-1", customerId: c2.id, warehouseId: wh.id, status: "confirmed", invoiceStatus: "partial", subtotal: 500, tax: 95, total: 595,
    lines: { create: [{ description: "Tornillo", quantity: 10, unitPrice: 50, total: 500, invoicedQty: 4 }] } } });
  cs = await creditStatus(ctx, c2.id, { adding: 300 });
  assert.equal(Math.round(cs.pendingOrders), 357, "por facturar: 6 de 10 unidades con IVA = 357");
  assert.equal(Math.round(cs.used), 427, "usado = 70 de cartera + 357 de pedido");
  assert.equal(cs.exceeds, false, "427 + 300 ≤ 1000");
  assert.equal((await creditStatus(ctx, c2.id, { adding: 600 })).exceeds, true, "427 + 600 > 1000");
  assert.equal((await creditStatus(ctx, c1.id)).exceeds, false, "sin cupo nunca excede");
  console.log("4. cupo de crédito: validación del campo, cartera + pedidos por facturar, aviso de cupo y mora: ok");

  await cleanup();
  console.log("✔ Clientes y Proveedores: todo ok");
}

main().catch(async (e) => { console.error(e); await cleanup().catch(() => {}); process.exit(1); }).finally(() => prisma.$disconnect());
