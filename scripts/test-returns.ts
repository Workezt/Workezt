import { syncPostings } from "@/lib/apps/accounting";
import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { applyTemplate } from "@/lib/templates/apply";
import { createProduct } from "@/lib/apps/inventory";
import { createSalesOrder, createDelivery } from "@/lib/apps/sales-orders";
import { createPurchaseOrder, createReceipt } from "@/lib/apps/purchasing";
import { createTransfer, createWarehouse, operationType, qtyAt, validateTransfer } from "@/lib/apps/stock";
import { applyStatus } from "@/lib/core/workflow";
import { applySupplierCredit, billFromPurchaseOrder, invoiceFromSalesOrder, registerPayment, supplierCreditBalance, supplierCreditNote, voidBill } from "@/lib/apps/invoicing";
import { creditPurchaseReturn, registerCustomerReturn, registerPurchaseReturn } from "@/lib/apps/returns";
import { lotRecall } from "@/lib/apps/traceability";
import { invoiceableLines } from "@/lib/apps/sales-orders";

/**
 * Devoluciones que mueven el inventario: de cliente (con lote, límites, costo, nota crédito parcial y anulación,
 * averías con no conformidad, lo no facturado) y a proveedor (lote, nota crédito del proveedor con retenciones,
 * número repetido, tope, factura pagada → saldo a favor y su aplicación, reposición) y doble clic.
 */
const SLUG = "test-returns";
const EMAIL = "admin@test-returns.local";
const n = (v: unknown) => Number(v ?? 0);
let count = 0;
const ok = (m: string) => { count++; console.log(`✔ ${m}`); };
async function rejects(p: Promise<unknown>, re: RegExp, m: string) {
  await assert.rejects(p, (e: Error) => { if (!re.test(e.message)) console.error(`   got: ${e.message}`); return re.test(e.message); }, m);
  ok(m);
}

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: EMAIL } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Devoluciones", status: "ACTIVE" } });
  try {
    const admin = await prisma.user.create({ data: { email: EMAIL, name: "Admin Devoluciones", passwordHash: "x" } });
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
    await applyTemplate(base, "manufacturing");
    const owner = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    await base.db.membership.create({ data: { organizationId: o.id, userId: admin.id, roleId: owner.id } });
    const ctx: ExecContext = { ...base, actorId: admin.id };
    const db = ctx.db;
    const wh = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });
    const loc = wh.stockLocationId!;
    const bad = await createWarehouse(ctx, { code: "AVE", name: "Averías", kind: "QUARANTINE" });

    const resin = await createProduct(ctx, { sku: "RES", name: "Resina", price: 2_000, cost: 1_000, tracking: "lot" });
    const screw = await createProduct(ctx, { sku: "TOR", name: "Tornillo", price: 500, cost: 100 });
    const byDelivery = await createProduct(ctx, { sku: "DLV", name: "Por entrega", price: 1_000, cost: 400, invoicePolicy: "DELIVERY" });
    const receive = async (lines: { productId: string; quantity: number; lots?: { name: string; qty: number }[] }[]) => {
      const t = await createTransfer(ctx, { operationTypeId: (await operationType(ctx, wh.id, "RECEIPT")).id, lines: lines.map(({ productId, quantity }) => ({ productId, quantity })) });
      const tl = await db.transferLine.findMany({ where: { transferId: t.id } });
      await validateTransfer(ctx, t.id, undefined, { lots: Object.fromEntries(lines.filter((l) => l.lots).map((l) => [tl.find((x) => x.productId === l.productId)!.id, l.lots!])) });
    };
    await receive([{ productId: resin.id, quantity: 20, lots: [{ name: "L-A", qty: 10 }, { name: "L-B", qty: 10 }] }, { productId: screw.id, quantity: 100 }, { productId: byDelivery.id, quantity: 10 }]);
    const lotQty = async (name: string, at = loc) => {
      const lot = await db.stockLot.findFirstOrThrow({ where: { name } });
      return n((await db.lotQuant.findFirst({ where: { lotId: lot.id, locationId: at } }))?.quantity);
    };
    const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente Devolución", taxId: "900222" } });
    const P = (p: { id: string; name: string }, quantity: number, unitPrice: number) => ({ kind: "PRODUCT" as const, productId: p.id, description: p.name, quantity, unitPrice, taxRate: 19 });

    const deliver = async (soId: string, lots?: Record<string, { name: string; qty: number }[]>) => {
      const t = (await db.transfer.findFirst({ where: { sourceType: "sales_order", sourceId: soId, status: { notIn: ["done", "canceled"] } } })) ?? (await createDelivery(ctx, soId))!;
      const tl = await db.transferLine.findMany({ where: { transferId: t.id } });
      await validateTransfer(ctx, t.id, undefined, lots ? { lots: Object.fromEntries(Object.entries(lots).map(([pid, l]) => [tl.find((x) => x.productId === pid)!.id, l])) } : {});
    };

    // ───────── A. Cliente ─────────
    const so = await createSalesOrder(ctx, { customerId: cust.id, lines: [P(resin, 8, 2_000), P(screw, 10, 500)] });
    await deliver(so.id, { [resin.id]: [{ name: "L-A", qty: 5 }, { name: "L-B", qty: 3 }] });
    const inv = await invoiceFromSalesOrder(ctx, so.id);
    assert.equal(n(inv.total), (8 * 2_000 + 10 * 500) * 1.19);
    const soLines = await db.salesOrderLine.findMany({ where: { salesOrderId: so.id } });
    const resinLine = soLines.find((l) => l.productId === resin.id)!, screwLine = soLines.find((l) => l.productId === screw.id)!;
    assert.equal(await lotQty("L-A"), 5);
    // El costo cambia después de la entrega: lo devuelto entra al costo con el que salió (1.000)
    await db.product.update({ where: { id: resin.id }, data: { cost: 1_600 } });

    await rejects(registerCustomerReturn(ctx, { salesOrderId: so.id, lines: [{ lineId: resinLine.id, quantity: 9, lots: [{ name: "L-A", qty: 9 }] }], reason: "Sobrante" }), /solo quedan 8 por devolver/, "No se devuelve más de lo entregado");
    await rejects(registerCustomerReturn(ctx, { salesOrderId: so.id, lines: [{ lineId: resinLine.id, quantity: 2 }], reason: "Sobrante" }), /indica de qué lotes/, "Producto con lote despachado de dos lotes: hay que decir de cuál vuelve");
    await rejects(registerCustomerReturn(ctx, { salesOrderId: so.id, lines: [{ lineId: resinLine.id, quantity: 2, lots: [{ name: "L-X", qty: 2 }] }], reason: "Sobrante" }), /no se le despachó al cliente/, "Un lote que no se le despachó a este cliente se rechaza");
    await rejects(registerCustomerReturn(ctx, { salesOrderId: so.id, lines: [{ lineId: resinLine.id, quantity: 4, lots: [{ name: "L-B", qty: 4 }] }], reason: "Sobrante" }), /solo quedan 3 por devolver/, "No se devuelve de un lote más de lo que se despachó de él");
    await rejects(registerCustomerReturn(ctx, { salesOrderId: so.id, lines: [{ lineId: resinLine.id, quantity: 1, lots: [{ name: "L-A", qty: 1 }] }], reason: "" }), /motivo/, "La devolución pide motivo");
    assert.equal(await db.stockReturn.count(), 0);
    ok("…y ningún intento fallido dejó devolución ni movimiento");

    // Devolución parcial con lote y nota crédito por líneas
    const r1 = await registerCustomerReturn(ctx, { salesOrderId: so.id, invoiceId: inv.id, lines: [{ lineId: resinLine.id, quantity: 2, lots: [{ name: "l-a", qty: 2 }] }, { lineId: screwLine.id, quantity: 3 }], reason: "No los usó", token: "tok-1" });
    assert.match(r1.number, /^DEV-/);
    assert.equal(await lotQty("L-A"), 7, "el lote L-A vuelve a la bodega");
    assert.equal(await qtyAt(ctx, screw.id, loc), 100 - 10 + 3);
    const t1 = await db.transfer.findUniqueOrThrow({ where: { id: r1.transferId! }, include: { lines: true } });
    const custLoc = await db.location.findFirstOrThrow({ where: { kind: "CUSTOMER" } });
    assert.equal(t1.sourceType, "customer_return");
    assert.equal(t1.sourceId, so.id);
    assert.equal(t1.status, "done");
    assert.equal(t1.srcLocationId, custLoc.id);
    assert.deepEqual((t1.lines.find((l) => l.productId === resin.id)!.lots as { name: string; qty: number }[]).map((x) => `${x.name}:${x.qty}`), ["L-A:2"]);
    ok("Devolución parcial: transferencia customer_return validada desde Clientes, el lote correcto vuelve a existencias");
    const mv = await db.stockMovement.findFirstOrThrow({ where: { transferId: t1.id, productId: resin.id } });
    assert.equal(n(mv.unitCost), 1_000, "entra al costo con el que salió");
    const resinNow = await db.product.findUniqueOrThrow({ where: { id: resin.id } });
    // Había 12 en bodega a 1.600 + 2 que vuelven a 1.000 → (12×1600 + 2×1000)/14
    assert.equal(n(resinNow.cost), Math.round(((12 * 1_600 + 2 * 1_000) / 14) * 100) / 100);
    ok("Kardex: lo devuelto entra al costo original y el costo promedio se mezcla con lo que había");
    assert.equal(r1.credit?.notes.length, 1);
    const nc1 = await db.invoice.findUniqueOrThrow({ where: { id: r1.credit!.notes[0].id }, include: { lines: true } });
    assert.equal(nc1.type, "OUT_REFUND");
    assert.equal(nc1.correctionCode, "1");
    assert.equal(nc1.refundOfId, inv.id);
    assert.equal(n(nc1.total), (2 * 2_000 + 3 * 500) * 1.19);
    const invAfter = await db.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    assert.equal(n(invAfter.balance), n(inv.total) - n(nc1.total));
    const ret1 = await db.stockReturn.findUniqueOrThrow({ where: { id: r1.id }, include: { lines: true } });
    assert.equal(ret1.creditStatus, "issued");
    assert.deepEqual(ret1.lines.map((l) => n(l.creditedQty)).sort(), [2, 3]);
    ok("Nota crédito por líneas (concepto 1 devolución parcial) por lo devuelto: valores y saldo de la factura");
    const l1 = await db.salesOrderLine.findMany({ where: { salesOrderId: so.id } });
    assert.equal(n(l1.find((l) => l.id === resinLine.id)!.returnedQty), 2);
    assert.equal(n(l1.find((l) => l.id === resinLine.id)!.invoicedQty), 6);
    assert.equal((await invoiceableLines(ctx, so.id)).every((r) => r.qty === 0), true, "lo devuelto no vuelve a quedar por facturar");
    assert.equal((await db.salesOrder.findUniqueOrThrow({ where: { id: so.id } })).invoiceStatus, "invoiced");
    ok("El pedido guarda lo devuelto y no queda «por facturar»");
    const recall = await lotRecall(ctx, (await db.stockLot.findFirstOrThrow({ where: { name: "L-A" } })).id);
    const who = recall.customers.find((c) => c.customerId === cust.id);
    assert.ok(who, "el retiro agrupa la devolución con el cliente del pedido");
    assert.equal(recall.customers.length, 1);
    assert.equal(who!.dispatched, 5);
    assert.equal(who!.returned, 2);
    assert.equal(who!.net, 3);
    ok("Retiro de lote: «Despachado a» descuenta la devolución del mismo cliente");

    // Doble clic: la misma llave del formulario, o el mismo envío sin llave
    await rejects(registerCustomerReturn(ctx, { salesOrderId: so.id, lines: [{ lineId: screwLine.id, quantity: 1 }], reason: "Otra", token: "tok-1" }), /ya quedó registrada \(DEV-/, "La misma llave del formulario no registra dos devoluciones");
    const twice = await Promise.allSettled([1, 2].map(() => registerCustomerReturn(ctx, { salesOrderId: so.id, lines: [{ lineId: screwLine.id, quantity: 1 }], reason: "Doble clic", creditNote: false })));
    assert.equal(twice.filter((x) => x.status === "fulfilled").length, 1, "doble clic: una sola devolución");
    assert.match(String((twice.find((x) => x.status === "rejected") as PromiseRejectedResult).reason.message), /ya quedó registrada hace un momento/);
    assert.equal(await qtyAt(ctx, screw.id, loc), 100 - 10 + 3 + 1);
    ok("Doble clic sin llave: el candado del pedido deja pasar una sola devolución");

    // Lo que queda (la línea de tornillos tiene 1 devuelto sin nota): devolver todo → anulación por lo que falta
    const r2 = await registerCustomerReturn(ctx, { salesOrderId: so.id, lines: [{ lineId: resinLine.id, quantity: 6, lots: [{ name: "L-A", qty: 3 }, { name: "L-B", qty: 3 }] }, { lineId: screwLine.id, quantity: 6 }], reason: "Cancela el pedido" });
    assert.equal(await lotQty("L-B"), 10);
    assert.equal(r2.credit?.notes.length, 1);
    const nc2 = await db.invoice.findUniqueOrThrow({ where: { id: r2.credit!.notes[0].id } });
    assert.equal(nc2.correctionCode, "1", "queda un tornillo facturado (devuelto sin nota): no es anulación");
    await rejects(registerCustomerReturn(ctx, { salesOrderId: so.id, lines: [{ lineId: screwLine.id, quantity: 2 }], reason: "Más" }), /solo quedan 0 por devolver|no hay nada entregado/, "Todo devuelto: no se devuelve más");
    ok("Devolución del resto: existencias completas y nota por líneas de lo que faltaba acreditar");

    // Anulación: una factura que vuelve completa
    const soT = await createSalesOrder(ctx, { customerId: cust.id, lines: [P(screw, 4, 500)] });
    await deliver(soT.id);
    const invT = await invoiceFromSalesOrder(ctx, soT.id);
    const lT = await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: soT.id } });
    const rT = await registerCustomerReturn(ctx, { salesOrderId: soT.id, lines: [{ lineId: lT.id, quantity: 4 }], reason: "Devuelve todo" });
    const ncT = await db.invoice.findUniqueOrThrow({ where: { id: rT.credit!.notes[0].id } });
    assert.equal(ncT.correctionCode, "2");
    assert.equal(n(ncT.total), n(invT.total));
    const invT2 = await db.invoice.findUniqueOrThrow({ where: { id: invT.id } });
    assert.equal(n(invT2.balance), 0);
    assert.equal((await db.salesOrder.findUniqueOrThrow({ where: { id: soT.id } })).invoiceStatus, "invoiced");
    ok("Devolución total de una factura: anulación (concepto 2) por el total, factura en cero, pedido resuelto");

    // Dañado: a la bodega de averías, con no conformidad
    const soD = await createSalesOrder(ctx, { customerId: cust.id, lines: [P(screw, 5, 500)] });
    await deliver(soD.id);
    await invoiceFromSalesOrder(ctx, soD.id);
    const lD = await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: soD.id } });
    const rD = await registerCustomerReturn(ctx, { salesOrderId: soD.id, lines: [{ lineId: lD.id, quantity: 2 }], condition: "damaged", nonconformity: true, reason: "Llegaron doblados" });
    assert.equal(rD.warehouseId, bad.id);
    assert.equal(await qtyAt(ctx, screw.id, bad.stockLocationId!), 2);
    assert.ok(rD.nonconformity, "se abrió la no conformidad");
    const ncQ = await db.nonconformity.findFirstOrThrow({ where: { sourceRef: rD.number } });
    assert.equal(ncQ.productId, screw.id);
    ok("Devolución dañada: entra a averías (no a existencias) y abre la no conformidad en Calidad");

    // Por entrega sin facturar: no hay nota, y lo devuelto ya no se factura
    const soE = await createSalesOrder(ctx, { customerId: cust.id, lines: [P(byDelivery, 4, 1_000)] });
    await deliver(soE.id);
    const lE = await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: soE.id } });
    const rE = await registerCustomerReturn(ctx, { salesOrderId: soE.id, lines: [{ lineId: lE.id, quantity: 1 }], reason: "Sobró" });
    assert.equal(rE.credit?.notes.length, 0);
    assert.equal((await db.stockReturn.findUniqueOrThrow({ where: { id: rE.id } })).creditStatus, "none");
    const invE = await invoiceFromSalesOrder(ctx, soE.id);
    assert.equal(n(invE.subtotal), 3 * 1_000, "se factura lo entregado menos lo devuelto");
    ok("Devuelto antes de facturar: sin nota crédito y la factura sale por lo que se quedó el cliente");

    // ───────── B. Proveedor ─────────
    const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Proveedor Resinas", taxId: "800111" } });
    const po = await createPurchaseOrder(ctx, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: resin.id, description: "Resina", quantity: 10, unitPrice: 900, taxRate: 19 }, { productId: screw.id, description: "Tornillo", quantity: 20, unitPrice: 80, taxRate: 19 }] });
    await applyStatus(ctx, "purchase_order", po.id, "purchase", "Confirmada");
    if (!(await db.transfer.count({ where: { sourceType: "purchase_order", sourceId: po.id } }))) await createReceipt(ctx, po.id);
    const rec = await db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: po.id, status: { not: "done" } } });
    const rtl = await db.transferLine.findMany({ where: { transferId: rec.id } });
    await validateTransfer(ctx, rec.id, undefined, { lots: { [rtl.find((l) => l.productId === resin.id)!.id]: [{ name: "P-1", qty: 10 }] } });
    assert.equal((await db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).status, "received");
    const bill = await billFromPurchaseOrder(ctx, po.id, "FE-500");
    // Retención en la fuente de la factura (2,5 % de la base), como la deja Impuestos
    const wh1 = Math.round(n(bill.subtotal) * 0.025);
    await db.withholding.create({ data: { organizationId: o.id, sourceType: "bill", sourceId: bill.id, kind: "RTEFTE", conceptName: "Compras", base: n(bill.subtotal), rate: 2.5, amount: wh1, partnerName: sup.name, partnerIdNumber: "800111", date: new Date() } });
    await db.bill.update({ where: { id: bill.id }, data: { balance: n(bill.total) - wh1 } });
    const poLines = await db.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
    const pResin = poLines.find((l) => l.productId === resin.id)!;
    const stockBefore = await qtyAt(ctx, resin.id, loc);

    await rejects(registerPurchaseReturn(ctx, { purchaseOrderId: po.id, lines: [{ lineId: pResin.id, quantity: 11, lots: [{ name: "P-1", qty: 11 }] }], reason: "Húmeda" }), /solo se han recibido 10/, "No se devuelve más de lo recibido");
    await rejects(registerPurchaseReturn(ctx, { purchaseOrderId: po.id, lines: [{ lineId: pResin.id, quantity: 2, lots: [{ name: "L-A", qty: 2 }] }], reason: "Húmeda" }), /no llegó en esta compra/, "Solo se devuelven al proveedor lotes que llegaron en esa compra");
    const pr = await registerPurchaseReturn(ctx, { purchaseOrderId: po.id, lines: [{ lineId: pResin.id, quantity: 4 }], reason: "Llegó húmeda", resolution: "credit", credit: { supplierRef: "NC-77" } });
    assert.match(pr.number, /^DVP-/);
    assert.equal(await qtyAt(ctx, resin.id, loc), stockBefore - 4);
    assert.equal(await lotQty("P-1"), 6, "sale el lote de esa compra (único candidato)");
    const tp = await db.transfer.findUniqueOrThrow({ where: { id: pr.transferId! } });
    assert.equal(tp.sourceType, "purchase_return");
    assert.equal(tp.destLocationId, (await db.location.findFirstOrThrow({ where: { kind: "SUPPLIER" } })).id);
    const pResin2 = await db.purchaseOrderLine.findUniqueOrThrow({ where: { id: pResin.id } });
    assert.equal(n(pResin2.receivedQty), 6);
    assert.equal(n(pResin2.billedQty), 6);
    assert.equal(n(pResin2.quantity), 6, "con nota crédito la orden queda por lo recibido");
    assert.equal((await db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).status, "received");
    ok("Devolución a proveedor: sale a Proveedores con el lote de la compra, baja lo recibido y la orden queda por lo recibido");
    assert.ok(pr.credit?.note);
    const ncp = await db.bill.findUniqueOrThrow({ where: { id: pr.credit!.note!.id }, include: { lines: true } });
    assert.equal(ncp.type, "IN_REFUND");
    assert.equal(ncp.refundOfId, bill.id);
    assert.equal(n(ncp.total), -4 * 900 * 1.19);
    const whRev = await db.withholding.findMany({ where: { sourceType: "bill", sourceId: ncp.id } });
    assert.equal(whRev.length, 1);
    assert.equal(n(whRev[0].amount), -Math.round(wh1 * (4 * 900) / n(bill.subtotal)));
    const bill2 = await db.bill.findUniqueOrThrow({ where: { id: bill.id } });
    assert.equal(n(bill2.balance), Math.round((n(bill.total) - wh1 - (4 * 900 * 1.19 + n(whRev[0].amount))) * 100) / 100);
    assert.equal(ncp.status, "applied");
    ok("Nota crédito del proveedor: en negativo, reversa la retención en proporción y baja el saldo por pagar (neto de la retención)");
    await rejects(supplierCreditNote(ctx, bill.id, { supplierRef: "nc 77", reason: "Repetida", amount: 1_000 }), /ya está registrada/, "El mismo número de nota del proveedor (normalizado) no se registra dos veces");
    await rejects(supplierCreditNote(ctx, bill.id, { supplierRef: "NC-79", reason: "Mucho", amount: n(bill.total) }), /no puede superar lo que queda por acreditar/, "La nota no pasa de la factura menos las notas anteriores");
    await rejects(supplierCreditNote(ctx, bill.id, { supplierRef: "", reason: "Sin número", amount: 100 }), /número de la nota crédito/, "El número de la nota del proveedor es obligatorio");
    await rejects(voidBill(ctx, bill.id, "Registrada por error"), /notas crédito del proveedor/, "Una factura con notas crédito no se anula");
    // Lo que queda por acreditar exacto: retención reversada completa
    const rest = await supplierCreditNote(ctx, bill.id, { supplierRef: "NC-80", reason: "Descuento total" });
    const allRev = await db.withholding.findMany({ where: { sourceType: "bill", sourceId: { in: [ncp.id, rest.id] } } });
    assert.equal(allRev.reduce((s, w) => s + n(w.amount), 0), -wh1, "acreditar todo reversa exactamente la retención");
    assert.equal(n((await db.bill.findUniqueOrThrow({ where: { id: bill.id } })).balance), 0);
    assert.equal((await db.bill.findUniqueOrThrow({ where: { id: bill.id } })).status, "paid");
    await rejects(supplierCreditNote(ctx, bill.id, { supplierRef: "NC-81", reason: "Otra", amount: 10 }), /acreditada por completo|vigentes/, "Factura acreditada por completo: no admite más notas");
    ok("Nota total por lo que faltaba: la factura queda en cero y la retención reversada completa");

    // Factura pagada: la nota queda como saldo a favor y se aplica a otra factura del proveedor
    const po2 = await createPurchaseOrder(ctx, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: screw.id, description: "Tornillo", quantity: 10, unitPrice: 80, taxRate: 19 }] });
    await applyStatus(ctx, "purchase_order", po2.id, "purchase", "Confirmada");
    if (!(await db.transfer.count({ where: { sourceType: "purchase_order", sourceId: po2.id } }))) await createReceipt(ctx, po2.id);
    await validateTransfer(ctx, (await db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: po2.id, status: { not: "done" } } })).id);
    const b2 = await billFromPurchaseOrder(ctx, po2.id, "FE-600");
    await registerPayment(ctx, { billId: b2.id, amount: n(b2.total) });
    const l2 = await db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po2.id } });
    const pr2 = await registerPurchaseReturn(ctx, { purchaseOrderId: po2.id, lines: [{ lineId: l2.id, quantity: 2 }], reason: "Defectuosos", credit: { supplierRef: "NC-90" } });
    const fav = await db.bill.findUniqueOrThrow({ where: { id: pr2.credit!.note!.id } });
    assert.equal(fav.status, "credit");
    assert.equal(n(fav.balance), -190.4);
    assert.equal((await db.bill.findUniqueOrThrow({ where: { id: b2.id } })).status, "paid");
    assert.equal((await supplierCreditBalance(ctx, sup.id)).total, 190.4);
    ok("Factura ya pagada: la nota crédito queda como saldo a favor del proveedor");
    const po3 = await createPurchaseOrder(ctx, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: screw.id, description: "Tornillo", quantity: 5, unitPrice: 80, taxRate: 19 }] });
    await applyStatus(ctx, "purchase_order", po3.id, "purchase", "Confirmada");
    if (!(await db.transfer.count({ where: { sourceType: "purchase_order", sourceId: po3.id } }))) await createReceipt(ctx, po3.id);
    await validateTransfer(ctx, (await db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: po3.id, status: { not: "done" } } })).id);
    const b3 = await billFromPurchaseOrder(ctx, po3.id, "FE-601");
    const other = await db.supplier.create({ data: { organizationId: o.id, name: "Otro proveedor" } });
    const foreign = await db.bill.create({ data: { organizationId: o.id, number: "FP-X", supplierId: other.id, total: 1000, balance: 1000, dueDate: new Date() } });
    await rejects(applySupplierCredit(ctx, fav.id, foreign.id), /mismo proveedor/, "El saldo a favor solo se aplica a facturas del mismo proveedor");
    const twiceApply = await Promise.allSettled([applySupplierCredit(ctx, fav.id, b3.id), applySupplierCredit(ctx, fav.id, b3.id)]);
    assert.equal(twiceApply.filter((x) => x.status === "fulfilled").length, 1, "doble clic: se aplica una vez");
    const b3a = await db.bill.findUniqueOrThrow({ where: { id: b3.id } });
    assert.equal(n(b3a.balance), Math.round((n(b3.total) - 190.4) * 100) / 100);
    assert.equal((await db.bill.findUniqueOrThrow({ where: { id: fav.id } })).status, "applied");
    assert.equal(await db.billCreditApplication.count({ where: { creditBillId: fav.id, billId: b3.id } }), 1);
    await rejects(applySupplierCredit(ctx, fav.id, b3.id), /ya no tiene saldo a favor/, "Un saldo a favor ya aplicado no se aplica otra vez");
    ok("Saldo a favor aplicado a otra factura del proveedor: baja su saldo y queda la aplicación registrada");

    // Reposición: la orden vuelve a quedar pendiente; sin nota
    const l3 = await db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po3.id } });
    const pr3 = await registerPurchaseReturn(ctx, { purchaseOrderId: po3.id, lines: [{ lineId: l3.id, quantity: 1 }], reason: "Cambio por otro", resolution: "replacement" });
    const po3a = await db.purchaseOrder.findUniqueOrThrow({ where: { id: po3.id }, include: { lines: true } });
    assert.equal(po3a.status, "purchase");
    assert.equal(po3a.receiptStatus, "partial");
    assert.equal(n(po3a.lines[0].quantity), 5);
    assert.equal((await db.stockReturn.findUniqueOrThrow({ where: { id: pr3.id } })).creditStatus, "none");
    ok("Reposición: la orden vuelve a quedar pendiente por lo devuelto (sin nota crédito)");

    // Nota que falla (número repetido) → devolución con problema → reintento
    const pr4 = await registerPurchaseReturn(ctx, { purchaseOrderId: po3.id, lines: [{ lineId: l3.id, quantity: 1 }], reason: "Rayado", credit: { supplierRef: "NC-90" } });
    const ret4 = await db.stockReturn.findUniqueOrThrow({ where: { id: pr4.id } });
    assert.equal(ret4.creditStatus, "failed");
    assert.match(ret4.creditError ?? "", /ya está registrada/);
    const retry = await creditPurchaseReturn(ctx, pr4.id, { supplierRef: "NC-91" });
    assert.ok(retry.note);
    assert.equal((await db.stockReturn.findUniqueOrThrow({ where: { id: pr4.id } })).creditStatus, "issued");
    ok("Nota del proveedor rechazada (número repetido): la devolución queda con problema y se reintenta con el número correcto");

    // Doble clic en la devolución a proveedor
    const twiceP = await Promise.allSettled([1, 2].map(() => registerPurchaseReturn(ctx, { purchaseOrderId: po3.id, lines: [{ lineId: l3.id, quantity: 1 }], reason: "Doble", resolution: "replacement" })));
    assert.equal(twiceP.filter((x) => x.status === "fulfilled").length, 1);
    ok("Doble clic en la devolución a proveedor: una sola");

    // Contabilidad: las notas crédito de proveedor y el reverso de sus retenciones se contabilizan al revés y cuadran
    await syncPostings(ctx, 1000);
    const notes = await db.bill.findMany({ where: { type: "IN_REFUND" }, select: { id: true, total: true } });
    assert.ok(notes.length > 0);
    for (const nt of notes) {
      const e = await db.journalEntry.findFirst({ where: { sourceType: "bill", sourceId: nt.id }, include: { lines: { include: { account: true } } } });
      assert.ok(e, "la nota crédito de proveedor tiene asiento");
      const dr = e!.lines.reduce((a, l) => a + n(l.debit), 0), cr = e!.lines.reduce((a, l) => a + n(l.credit), 0);
      assert.ok(Math.abs(dr - cr) < 0.01, "el asiento de la nota cuadra");
      assert.ok(Math.abs(dr - Math.abs(n(nt.total))) < 0.01, "el asiento es por el valor de la nota");
      assert.ok(e!.lines.some((l) => n(l.debit) > 0 && l.account.code.startsWith("22")), "la nota debita cuentas por pagar");
    }
    const negW = await db.withholding.findMany({ where: { amount: { lt: 0 } }, select: { id: true } });
    for (const w of negW) assert.ok(await db.journalEntry.findFirst({ where: { sourceType: "withholding", sourceId: w.id } }), "el reverso de la retención se contabiliza");
    ok("Contabilidad: notas crédito de proveedor y reversos de retención contabilizados y cuadrados");

    console.log(`\n${count} comprobaciones de devoluciones OK`);
  } finally {
    await cleanup();
  }
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
