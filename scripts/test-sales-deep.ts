import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { applyTemplate } from "@/lib/templates/apply";
import { createProduct } from "@/lib/apps/inventory";
import { computeQuoteLines, createQuote, invoiceFromQuote, updateQuote } from "@/lib/apps/sales";
import { createSalesOrder, onSalesOrderCanceled, priceFor, salesOrderFromQuote } from "@/lib/apps/sales-orders";
import { invoiceFromSalesOrder } from "@/lib/apps/invoicing";
import { acceptQuote, declineQuote, quoteByToken, salesAnalysis, shareQuote } from "@/lib/apps/sales-extras";
import { adjustCard, importCards, redeemCard, reverseMoves, saveProgram } from "@/lib/apps/loyalty";
import { validateTransfer } from "@/lib/apps/stock";
import { applyStatus } from "@/lib/core/workflow";

/**
 * Revisión a fondo de Ventas: IVA por tipo, listas de precios, referencias de otra empresa, recompensas,
 * enlace público (una sola respuesta, vencido, inválido), conversión sin duplicar, entregas parciales,
 * facturar lo entregado sin doble factura, cancelación con reversión de puntos.
 */
const SLUG = "test-sales-deep-a", SLUG_B = "test-sales-deep-b";
const EMAILS = ["admin@test-sales-deep.local"];
const SIG = "data:image/png;base64," + "iVBORw0KGgo".repeat(40);
const n = (v: unknown) => Number(v ?? 0);

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: { in: [SLUG, SLUG_B] } } });
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Ventas profundas", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUG_B, name: "Otra empresa", status: "ACTIVE" } });
  await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: "sales", enabled: true } }); // enlaces públicos exigen Ventas activa
  try {
    const admin = await prisma.user.create({ data: { email: EMAILS[0], name: "Admin Ventas", passwordHash: "x" } });
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
    await applyTemplate(base, "manufacturing");
    const owner = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    await base.db.membership.create({ data: { organizationId: o.id, userId: admin.id, roleId: owner.id } });
    const ctx: ExecContext = { ...base, actorId: admin.id };
    const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };
    const db = ctx.db;

    const taxed = await createProduct(ctx, { sku: "GR-1", name: "Gravado", price: 10_000, cost: 6_000, stock: 10, invoicePolicy: "DELIVERY", category: "Cat A" });
    const exempt = await createProduct(ctx, { sku: "EX-1", name: "Exento", price: 5_000, cost: 1_000, vatType: "EXEMPT", kind: "SERVICE" });
    const excluded = await createProduct(ctx, { sku: "EXC-1", name: "Excluido", price: 3_000, cost: 1_000, vatType: "EXCLUDED", kind: "SERVICE" });
    const foreign = await ctxB.db.product.create({ data: { organizationId: ob.id, sku: "B-1", name: "De otra empresa", price: 1 } });
    const foreignPl = await ctxB.db.pricelist.create({ data: { organizationId: ob.id, name: "Ajena" } });
    const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente Uno", taxId: "900111" } });
    const cust2 = await db.customer.create({ data: { organizationId: o.id, name: "Cliente Dos" } });
    const line = (p: { id: string; name: string; price: unknown; taxRate: unknown }, quantity: number, extra: object = {}) =>
      ({ kind: "PRODUCT" as const, productId: p.id, description: p.name, quantity, unitPrice: n(p.price), discountPct: 0, taxRate: n(p.taxRate), ...extra });

    // 1. Totales con IVA por tipo, descuento por línea y redondeo
    const t = computeQuoteLines([
      { ...line(taxed, 3), discountPct: 10 }, line(exempt, 1, { taxRate: 0 }), line(excluded, 2, { taxRate: 0 }),
      { kind: "DISCOUNT", productId: null, description: "Descuento", quantity: 1, unitPrice: -1_000, discountPct: 0, taxRate: 19 },
    ] as Parameters<typeof computeQuoteLines>[0], 19);
    assert.equal(t.subtotal, 27_000 + 5_000 + 6_000 - 1_000);
    assert.equal(t.tax, Math.round((27_000 - 1_000) * 0.19 * 100) / 100);
    assert.equal(t.total, t.subtotal + t.tax);
    console.log("1. totales: gravado 19 %, exento y excluido 0 %, descuento resta base e IVA: ok");

    // 2. El IVA lo manda el producto: un exento enviado con 19 % se guarda al 0 %
    const q1 = await createQuote(ctx, { customerId: cust.id, lines: [line(taxed, 1), line(exempt, 1, { taxRate: 19 }), line(excluded, 1, { taxRate: 19 })] });
    const q1l = await db.quote.findUniqueOrThrow({ where: { id: q1.id }, include: { lines: { orderBy: { position: "asc" } } } });
    assert.deepEqual(q1l.lines.map((l) => n(l.taxRate)), [19, 0, 0]);
    assert.equal(n(q1l.tax), 1_900);
    console.log("2. exento/excluido con IVA manipulado → 0 %: ok");

    // 3. Productos y listas de otra empresa: rechazados
    await assert.rejects(createQuote(ctx, { customerId: cust.id, lines: [line(foreign, 1)] }), /no existen en esta empresa/);
    await assert.rejects(createQuote(ctx, { customerId: cust.id, pricelistId: foreignPl.id, lines: [line(taxed, 1)] }), /Lista de precios no encontrada/);
    await assert.rejects(createSalesOrder(ctx, { customerId: cust.id, lines: [line(foreign, 1)] }), /no existen en esta empresa/);
    const foreignWh = await ctxB.db.warehouse.create({ data: { organizationId: ob.id, code: "BW", name: "Bodega ajena" } });
    await assert.rejects(createSalesOrder(ctx, { customerId: cust.id, warehouseId: foreignWh.id, lines: [line(taxed, 1)] }), /Almacén no encontrado/);
    console.log("3. producto, lista de precios y almacén de otra empresa rechazados: ok");

    // 4. Listas de precios: regla de producto por cantidad > categoría > general; precio manual se respeta
    const pl = await db.pricelist.create({ data: { organizationId: o.id, name: "Mayoristas", items: { create: [
      { minQty: 0, discountPct: 5 }, { category: "Cat A", minQty: 0, discountPct: 10 }, { productId: taxed.id, minQty: 5, fixedPrice: 7_000 },
    ] } } });
    assert.equal(await priceFor(ctx, pl.id, taxed.id, 1), 9_000);
    assert.equal(await priceFor(ctx, pl.id, taxed.id, 5), 7_000);
    assert.equal(await priceFor(ctx, pl.id, exempt.id, 1), 4_750);
    await db.customer.update({ where: { id: cust2.id }, data: { pricelistId: pl.id } });
    const q2 = await createQuote(ctx, { customerId: cust2.id, lines: [line(taxed, 5), line(taxed, 1, { unitPrice: 9_999 })] });
    const q2l = await db.quoteLine.findMany({ where: { quoteId: q2.id }, orderBy: { position: "asc" } });
    assert.deepEqual(q2l.map((l) => n(l.unitPrice)), [7_000, 9_999]);
    assert.equal(q2.pricelistId, pl.id);
    console.log("4. listas de precios: por cantidad, categoría y general; la del cliente aplica en la cotización: ok");

    // 5. Recompensas: no se canjea 1 punto por un descuento enorme ni una tarjeta de otro cliente
    const prog = await saveProgram(ctx, { name: "Puntos", type: "loyalty", active: true, pos: true, earnPoints: 1, earnPerAmount: 1_000, pointValue: 10, minRedeem: 0 });
    const card = await db.loyaltyCard.create({ data: { organizationId: o.id, programId: prog.id, customerId: cust.id, code: "PTDEEP1", points: 100 } });
    const cheat = { kind: "DISCOUNT" as const, productId: null, description: "Canje", quantity: 1, unitPrice: -9_000, discountPct: 0, taxRate: 0, rewardCardId: card.id, rewardPoints: 1 };
    await assert.rejects(createQuote(ctx, { customerId: cust.id, lines: [line(taxed, 1), cheat] }), /supera lo que cubre/);
    await assert.rejects(createSalesOrder(ctx, { customerId: cust.id, lines: [line(taxed, 1), cheat] }), /supera lo que cubre/);
    await assert.rejects(createQuote(ctx, { customerId: cust2.id, lines: [line(taxed, 1), { ...cheat, unitPrice: -100, rewardPoints: 10 }] }), /otro cliente/);
    const fair = await redeemCard(ctx, card.id, { customerId: cust.id, total: 11_900 });
    assert.equal(fair.unitPrice, -1_000);
    console.log("5. recompensas validadas en el servidor (valor, cliente): ok");

    // 6. Enlace público: una sola respuesta, token inválido, vencido, sin datos de otra cotización
    const { url } = await shareQuote(ctx, q1.id, "http://x", "link");
    const tok = url.split("/f/q/")[1];
    const r1 = await quoteByToken(tok);
    assert.equal(r1?.q.id, q1.id);
    assert.ok(r1!.q.lines.every((l) => l.quoteId === q1.id));
    assert.equal(await quoteByToken("x".repeat(24)), null);
    assert.equal(await quoteByToken("short"), null);
    await assert.rejects(acceptQuote("y".repeat(24), { name: "Ana Pérez", signature: SIG, accept: true }), /no encontrada/);
    await assert.rejects(acceptQuote(tok, { name: "Ana Pérez", signature: SIG, accept: false }), /Debes aceptar/);
    await acceptQuote(tok, { name: "Ana Pérez", signature: SIG, accept: true });
    await assert.rejects(acceptQuote(tok, { name: "Ana Pérez", signature: SIG, accept: true }), /ya fue aceptada/);
    await assert.rejects(declineQuote(tok, "no"), /ya fue aceptada/);
    await assert.rejects(updateQuote(ctx, q1.id, { customerId: cust.id, lines: [line(taxed, 9)] }), /ya aceptó y firmó/);
    // Rechazo → nueva versión → puede volver a responder
    const q3 = await createQuote(ctx, { customerId: cust.id, lines: [line(taxed, 1)] });
    const tok3 = (await shareQuote(ctx, q3.id, "http://x", "whatsapp")).url.split("/f/q/")[1];
    await declineQuote(tok3, "Muy caro");
    await assert.rejects(declineQuote(tok3, "otra vez"), /rechazada/);
    await updateQuote(ctx, q3.id, { customerId: cust.id, lines: [{ ...line(taxed, 1), discountPct: 10 }] });
    assert.equal((await db.quote.findUniqueOrThrow({ where: { id: q3.id } })).declinedAt, null);
    await acceptQuote(tok3, { name: "Ana Pérez", signature: SIG, accept: true });
    // Vencida: no se puede responder
    const q4 = await createQuote(ctx, { customerId: cust.id, validUntil: "2020-01-01", lines: [line(taxed, 1)] });
    const tok4 = (await shareQuote(ctx, q4.id, "http://x", "link")).url.split("/f/q/")[1];
    await assert.rejects(acceptQuote(tok4, { name: "Ana Pérez", signature: SIG, accept: true }), /venció/);
    await assert.rejects(declineQuote(tok4, ""), /venció/);
    console.log("6. enlace público: una respuesta, firmada no se edita, rechazo→nueva versión, inválido y vencido: ok");

    // 7. Convertir sin duplicar (dos conversiones a la vez) y puntos una sola vez
    const qc = await createQuote(ctx, { customerId: cust.id, lines: [line(taxed, 6)] });
    const [a, b] = await Promise.all([salesOrderFromQuote(ctx, qc.id), salesOrderFromQuote(ctx, qc.id)]);
    assert.equal(a.id, b.id);
    assert.equal(await db.salesOrder.count({ where: { quoteId: qc.id } }), 1);
    const so = a;
    const earned = await db.loyaltyMove.findMany({ where: { sourceType: "sales_order", sourceId: so.id } });
    assert.equal(earned.length, 1);
    assert.equal(n(earned[0].delta), Math.floor(71_400 / 1_000));
    console.log("7. conversión concurrente → un solo pedido, puntos acumulados una vez: ok");

    // 8. Entrega parcial: se factura solo lo entregado y nunca dos veces
    const del1 = await db.transfer.findFirstOrThrow({ where: { sourceType: "sales_order", sourceId: so.id }, include: { lines: true } });
    assert.equal(del1.status, "ready", "con 10 en bodega, las 6 quedan apartadas");
    await assert.rejects(invoiceFromSalesOrder(ctx, so.id), /No hay nada por facturar/);
    await validateTransfer(ctx, del1.id, { [del1.lines[0].id]: 4 });
    let fresh = await db.salesOrder.findUniqueOrThrow({ where: { id: so.id }, include: { lines: true } });
    assert.equal(fresh.deliveryStatus, "partial");
    assert.equal(n(fresh.lines[0].deliveredQty), 4);
    const inv1 = await invoiceFromSalesOrder(ctx, so.id);
    assert.equal(n(inv1.subtotal), 40_000);
    await assert.rejects(invoiceFromSalesOrder(ctx, so.id), /No hay nada por facturar/);
    // La factura «desde la cotización» no duplica: devuelve la existente (solo cotizaciones aprobadas o convertidas)
    await assert.rejects(invoiceFromQuote(ctx, qc.id), /aprobadas o convertidas/);
    await db.quote.update({ where: { id: qc.id }, data: { status: "converted" } });
    assert.equal((await invoiceFromQuote(ctx, qc.id)).id, inv1.id);
    const back = await db.transfer.findFirstOrThrow({ where: { sourceType: "sales_order", sourceId: so.id, status: { notIn: ["done", "canceled"] } }, include: { lines: true } });
    await validateTransfer(ctx, back.id);
    const inv2 = await invoiceFromSalesOrder(ctx, so.id);
    assert.equal(n(inv2.subtotal), 20_000);
    fresh = await db.salesOrder.findUniqueOrThrow({ where: { id: so.id }, include: { lines: true } });
    assert.equal(fresh.deliveryStatus, "full");
    assert.equal(fresh.invoiceStatus, "invoiced");
    assert.equal(fresh.status, "done");
    console.log("8. entrega parcial 4/6, factura 4, sin doble factura, resto entregado y facturado → completado: ok");

    // 9. Factura directa de la cotización y luego pedido: el pedido nace facturado
    // (factura sin pedido de versiones anteriores: hoy «Crear factura» sobre la cotización crea primero el pedido)
    const ql = await createQuote(ctx, { customerId: cust2.id, lines: [line(exempt, 2)] });
    const legacy = await db.invoice.create({ data: { organizationId: o.id, number: "FV-LEGACY", customerId: cust2.id, quoteId: ql.id, subtotal: ql.subtotal, tax: ql.tax, total: ql.total, balance: ql.total, dueDate: new Date() } });
    const sol = await salesOrderFromQuote(ctx, ql.id);
    assert.equal((await db.salesOrder.findUniqueOrThrow({ where: { id: sol.id } })).invoiceStatus, "invoiced");
    assert.equal((await db.invoice.findUniqueOrThrow({ where: { id: legacy.id } })).salesOrderId, sol.id);
    await assert.rejects(invoiceFromSalesOrder(ctx, sol.id), /No hay nada por facturar/);
    console.log("9. factura desde cotización + pedido → sin segunda factura: ok");

    // 10. Cancelar: libera lo apartado y revierte puntos (canjeados vuelven, ganados se quitan), idempotente
    const before = n((await db.loyaltyCard.findUniqueOrThrow({ where: { id: card.id } })).points);
    const redeem = await redeemCard(ctx, card.id, { customerId: cust.id, total: 500 });
    const soX = await createSalesOrder(ctx, { customerId: cust.id, lines: [line(taxed, 2), redeem] });
    const used = redeem.rewardPoints!;
    const gained = Math.floor(n(soX.total) / 1_000);
    assert.equal(n((await db.loyaltyCard.findUniqueOrThrow({ where: { id: card.id } })).points), before - used + gained);
    const delX = await db.transfer.findFirstOrThrow({ where: { sourceType: "sales_order", sourceId: soX.id } });
    assert.equal(delX.status, "ready");
    await applyStatus(ctx, "sales_order", soX.id, "canceled", "Prueba");
    assert.equal((await db.transfer.findUniqueOrThrow({ where: { id: delX.id } })).status, "canceled");
    await onSalesOrderCanceled(ctx, soX.id);
    await onSalesOrderCanceled(ctx, soX.id);
    assert.equal(n((await db.loyaltyCard.findUniqueOrThrow({ where: { id: card.id } })).points), before);
    console.log("10. cancelar libera la reserva y revierte puntos una sola vez: ok");

    // 11. Saldo nunca negativo: ganados ya gastados, ajuste e importación
    const c2 = await db.loyaltyCard.create({ data: { organizationId: o.id, programId: prog.id, customerId: cust2.id, code: "PTDEEP2", points: 0 } });
    await db.loyaltyMove.create({ data: { organizationId: o.id, cardId: c2.id, delta: 50, reason: "Compra", sourceType: "sales_order", sourceId: "fake-so" } });
    await db.loyaltyCard.update({ where: { id: c2.id }, data: { points: 20 } }); // gastó 30
    await reverseMoves(ctx, "sales_order", "fake-so", "PV-X");
    assert.equal(n((await db.loyaltyCard.findUniqueOrThrow({ where: { id: c2.id } })).points), 0);
    await assert.rejects(adjustCard(ctx, c2.id, -1, "x"), /negativo/);
    const imp = await importCards(ctx, prog.id, "PTDEEP2;;-50");
    assert.equal(imp.updated, 0);
    assert.match(imp.errors.join(" "), /negativos/);
    console.log("11. reversión sin negativo, ajuste e importación negativa rechazados: ok");

    // 12. Análisis por empresa y por vendedor
    const mine = await salesAnalysis(ctx, { from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000), dim: "product" });
    assert.ok(mine.lineCount > 0);
    const other = await salesAnalysis(ctxB, { from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000), dim: "product" });
    assert.equal(other.lineCount, 0);
    const nobody = await salesAnalysis(ctx, { from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000), dim: "product", ownerOnly: "nadie" });
    assert.equal(nobody.lineCount, 0);
    console.log("12. análisis limitado a la empresa y al vendedor: ok");

    console.log("\nOK: test-sales-deep");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
