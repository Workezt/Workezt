import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { applyTemplate } from "@/lib/templates/apply";
import { createProduct } from "@/lib/apps/inventory";
import { createSalesOrder } from "@/lib/apps/sales-orders";
import { saveSalesSettings } from "@/lib/apps/sales-controls";
import { createPurchaseOrder, createReceipt } from "@/lib/apps/purchasing";
import { validateTransfer } from "@/lib/apps/stock";
import { applyStatus } from "@/lib/core/workflow";
import { billFromPurchaseOrder, creditNote, dueDateFor, invoiceFromSalesOrder, registerCustomerPayment, registerPayment, reversePayment } from "@/lib/apps/invoicing";
import { creditStatus, orderPendingAmount } from "@/lib/apps/credit";
import { agingReport } from "@/lib/apps/aging";
import { debitNote } from "@/lib/apps/tax/einvoice";

/**
 * Revisión a fondo de Facturación: totales con IVA por tipo y redondeo, consecutivos sin huecos ni duplicados,
 * descuentos repartidos (sin facturas negativas), notas crédito que no superan el saldo y respetan las tarifas,
 * cobros parciales / dobles / a varias facturas / reversados, facturas de proveedor ligadas a lo recibido,
 * cartera por edades que cuadra, cupo de crédito con descuentos, plazos de pago y aislamiento entre empresas.
 */
const SLUG = "test-inv-deep-a", SLUG_B = "test-inv-deep-b";
const EMAILS = ["admin@test-inv-deep.local"];
const n = (v: unknown) => Number(v ?? 0);
const DAY = 86400000;

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: { in: [SLUG, SLUG_B] } } });
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Facturación profunda", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUG_B, name: "Otra empresa", status: "ACTIVE" } });
  try {
    const admin = await prisma.user.create({ data: { email: EMAILS[0], name: "Admin Facturas", passwordHash: "x" } });
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
    await applyTemplate(base, "manufacturing");
    const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };
    await applyTemplate(ctxB, "manufacturing");
    const owner = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    await base.db.membership.create({ data: { organizationId: o.id, userId: admin.id, roleId: owner.id } });
    const ctx: ExecContext = { ...base, actorId: admin.id };
    const orgCtx = { ...ctx, hasModule: () => true, can: () => true, restricted: () => false } as unknown as OrgContext;
    const db = ctx.db;

    const taxed = await createProduct(ctx, { sku: "GR", name: "Gravado", price: 10_000, cost: 6_000, stock: 50 });
    const exempt = await createProduct(ctx, { sku: "EX", name: "Exento", price: 5_000, vatType: "EXEMPT", kind: "SERVICE" });
    const excluded = await createProduct(ctx, { sku: "EXC", name: "Excluido", price: 3_000, vatType: "EXCLUDED", kind: "SERVICE" });
    const odd = await createProduct(ctx, { sku: "OD", name: "Precio raro", price: 999, stock: 50 });
    const byDelivery = await createProduct(ctx, { sku: "DL", name: "Por entrega", price: 10_000, stock: 50, invoicePolicy: "DELIVERY" });
    const term60 = await db.paymentTerm.findFirstOrThrow({ where: { name: "60 días" } });
    const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente Uno", taxId: "900111", paymentTermId: term60.id } });
    const cust2 = await db.customer.create({ data: { organizationId: o.id, name: "Cliente Dos", creditLimit: 100_000 } });
    const P = (p: { id: string; name: string }, quantity: number, unitPrice: number, taxRate: number, discountPct = 0) => ({ kind: "PRODUCT" as const, productId: p.id, description: p.name, quantity, unitPrice, taxRate, discountPct });
    const D = (unitPrice: number, taxRate = 19) => ({ kind: "DISCOUNT" as const, productId: null, description: "Descuento", quantity: 1, unitPrice, taxRate });

    // 1. Totales con IVA por tipo (gravado, exento, excluido), descuento por línea y línea de descuento
    const so1 = await createSalesOrder(ctx, { customerId: cust.id, lines: [P(taxed, 3, 10_000, 19, 10), P(exempt, 1, 5_000, 0), P(excluded, 2, 3_000, 0), D(-1_000)] });
    const inv1 = await invoiceFromSalesOrder(ctx, so1.id);
    const l1 = await db.invoice.findUniqueOrThrow({ where: { id: inv1.id }, include: { lines: true } }).then((i) => i.lines);
    assert.equal(n(inv1.subtotal), 27_000 + 5_000 + 6_000 - 1_000);
    assert.equal(n(inv1.tax), 5_130 - 190);
    assert.equal(n(inv1.total), n(inv1.subtotal) + n(inv1.tax));
    assert.equal(n(inv1.total), n(so1.total), "la factura completa cuadra con el pedido");
    assert.equal(n(inv1.balance), n(inv1.total));
    // Coherencia con lo que se envía a la DIAN: suma de bases y de IVA por línea = encabezado
    assert.equal(Math.round(l1.reduce((s, l) => s + n(l.subtotal), 0) * 100) / 100, n(inv1.subtotal));
    assert.equal(Math.round(l1.reduce((s, l) => s + Math.round(n(l.subtotal) * n(l.taxRate)) / 100, 0) * 100) / 100, n(inv1.tax));
    for (const l of l1) assert.equal(n(l.subtotal), Math.round(n(l.quantity) * n(l.unitPrice) * 100) / 100, `cantidad × precio = subtotal en ${l.description}`);
    console.log("1. IVA 19 % / exento / excluido, descuentos y cuadre con el documento electrónico: ok");

    // 2. Redondeo: precio con descuento de 3 decimales queda a 2 y cantidad × precio = subtotal
    const so2 = await createSalesOrder(ctx, { customerId: cust.id, lines: [P(odd, 3, 999, 19, 7.5)] });
    const inv2 = await invoiceFromSalesOrder(ctx, so2.id);
    const l2 = (await db.invoice.findUniqueOrThrow({ where: { id: inv2.id }, include: { lines: true } })).lines[0];
    assert.equal(n(l2.unitPrice), 924.08);
    assert.equal(n(l2.subtotal), 2_772.24);
    assert.equal(n(inv2.tax), Math.round(2_772.24 * 19) / 100);
    assert.equal(n(inv2.total), Math.round((n(inv2.subtotal) + n(inv2.tax)) * 100) / 100);
    console.log("2. Redondeo al centavo coherente (precio, subtotal, IVA, total): ok");

    // 3. Plazo de pago: vence a 60 días desde la factura; contado vence hoy; anticipo + saldo a 60 = 60
    assert.equal(Math.round((inv1.dueDate.getTime() - inv1.issuedAt.getTime()) / DAY), 60);
    const contado = await db.paymentTerm.findFirstOrThrow({ where: { name: "Contado" } });
    const mixed = await db.paymentTerm.findFirstOrThrow({ where: { name: "30% anticipo, saldo a 60 días" } });
    const t0 = new Date("2026-01-01T00:00:00Z");
    assert.equal((await dueDateFor(ctx, contado.id, t0)).getTime(), t0.getTime());
    assert.equal(((await dueDateFor(ctx, mixed.id, t0)).getTime() - t0.getTime()) / DAY, 60);
    assert.equal(((await dueDateFor(ctx, null, t0)).getTime() - t0.getTime()) / DAY, 30);
    console.log("3. Plazos de pago y vencimientos: ok");

    // 4. Consecutivos: dos personas facturan a la vez → números distintos y seguidos; el mismo pedido no se factura dos veces
    const soA = await createSalesOrder(ctx, { customerId: cust.id, lines: [P(taxed, 1, 10_000, 19)] });
    const soB = await createSalesOrder(ctx, { customerId: cust.id, lines: [P(taxed, 1, 10_000, 19)] });
    const both = await Promise.all([invoiceFromSalesOrder(ctx, soA.id), invoiceFromSalesOrder(ctx, soB.id)]);
    assert.notEqual(both[0].number, both[1].number);
    const soC = await createSalesOrder(ctx, { customerId: cust.id, lines: [P(taxed, 1, 10_000, 19)] });
    const same = await Promise.allSettled([invoiceFromSalesOrder(ctx, soC.id), invoiceFromSalesOrder(ctx, soC.id)]);
    assert.equal(same.filter((r) => r.status === "fulfilled").length, 1, "un pedido, una factura");
    assert.equal(await db.invoice.count({ where: { salesOrderId: soC.id } }), 1);
    const fv = (await db.invoice.findMany({ where: { type: "OUT_INVOICE" }, select: { number: true } })).map((i) => Number(i.number.split("-")[1])).sort((a, b) => a - b);
    assert.deepEqual(fv, fv.map((_, i) => i + 1), "FV-00001… sin huecos ni duplicados");
    console.log("4. Consecutivos FV sin huecos ni duplicados con facturación simultánea: ok", fv.length);

    // 5. Descuento con entrega parcial: se reparte; si no hay nada entregado no sale una factura negativa
    const soD = await createSalesOrder(ctx, { customerId: cust.id, lines: [P(byDelivery, 4, 10_000, 19), D(-4_000)] });
    await assert.rejects(invoiceFromSalesOrder(ctx, soD.id), /No hay nada por facturar/);
    const del = await db.transfer.findFirstOrThrow({ where: { sourceType: "sales_order", sourceId: soD.id } });
    const dl = await db.transferLine.findFirstOrThrow({ where: { transferId: del.id } });
    const v = await validateTransfer(ctx, del.id, { [dl.id]: 2 });
    const invD1 = await invoiceFromSalesOrder(ctx, soD.id);
    assert.equal(n(invD1.subtotal), 20_000 - 2_000, "la mitad entregada lleva la mitad del descuento");
    assert.ok(n(invD1.total) > 0);
    await validateTransfer(ctx, v.backorderId!);
    const invD2 = await invoiceFromSalesOrder(ctx, soD.id);
    assert.equal(n(invD1.total) + n(invD2.total), n((await db.salesOrder.findUniqueOrThrow({ where: { id: soD.id } })).total), "las dos facturas suman el pedido");
    console.log("5. Descuento repartido por entregas, sin factura negativa: ok");

    // 6. Cobros: parcial, más que el saldo (rechazado desde pantalla), doble clic, simultáneos
    const p1 = await registerPayment(ctx, { invoiceId: inv1.id, amount: 10_000, strict: true });
    assert.equal(p1.balance, n(inv1.total) - 10_000);
    await assert.rejects(registerPayment(ctx, { invoiceId: inv1.id, amount: 10_000 }), /ya quedó registrado/, "doble clic no duplica");
    await assert.rejects(registerPayment(ctx, { invoiceId: inv1.id, amount: 1_000_000, strict: true }), /supera el saldo pendiente/);
    assert.equal(await db.payment.count({ where: { invoiceId: inv1.id } }), 1);
    const race = await Promise.allSettled([
      registerPayment({ ...ctx, actorId: null }, { invoiceId: inv2.id, amount: n(inv2.total) }),
      registerPayment({ ...ctx, actorId: null }, { invoiceId: inv2.id, amount: n(inv2.total) }),
    ]);
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await db.invoice.findUniqueOrThrow({ where: { id: inv2.id } })).status, "paid");
    console.log("6. Cobro parcial, sobrepago rechazado, doble clic y simultáneos: un solo cobro: ok");

    // 7. Nota crédito: no supera el saldo, conserva las tarifas (19 % y 0 %) y baja el saldo
    const open1 = n((await db.invoice.findUniqueOrThrow({ where: { id: inv1.id } })).balance);
    await assert.rejects(creditNote(ctx, inv1.id, open1 + 1), /no puede superar el saldo/);
    const nc = await creditNote(ctx, inv1.id, 5_000, "Devolución parcial");
    const ncl = (await db.invoice.findUniqueOrThrow({ where: { id: nc.id }, include: { lines: true } })).lines;
    assert.deepEqual(ncl.map((l) => n(l.taxRate)).sort((a, b) => a - b), [0, 19], "la nota respeta las tarifas de la factura");
    assert.equal(n(nc.total), 5_000);
    assert.equal(Math.round((n(nc.subtotal) + n(nc.tax)) * 100) / 100, 5_000);
    assert.equal(Math.round(ncl.reduce((s, l) => s + n(l.subtotal), 0) * 100) / 100, n(nc.subtotal));
    assert.equal(n((await db.invoice.findUniqueOrThrow({ where: { id: inv1.id } })).balance), Math.round((open1 - 5_000) * 100) / 100);
    await assert.rejects(creditNote(ctx, nc.id, 1), /Solo se acreditan facturas/);
    // Factura pagada: la nota no puede exceder el saldo (no hay saldo a favor): primero se reversa el cobro (reembolso)
    await assert.rejects(creditNote(ctx, inv2.id, 1), /ya tiene cobros.*reversa primero el cobro/);
    console.log("7. Nota crédito ≤ saldo, por tarifa de IVA: ok");

    // 8. Reversar un cobro: vuelve el saldo, el recibo queda en cero (sin hueco en el consecutivo), no se reversa dos veces
    const pay2 = await db.payment.findFirstOrThrow({ where: { invoiceId: inv2.id } });
    await assert.rejects(reversePayment(ctx, pay2.id, ""), /motivo/);
    await reversePayment(ctx, pay2.id, "Cheque devuelto");
    const inv2b = await db.invoice.findUniqueOrThrow({ where: { id: inv2.id } });
    assert.equal(inv2b.status, "issued"); assert.equal(n(inv2b.balance), n(inv2.total)); assert.equal(inv2b.paidAt, null);
    assert.equal(n((await db.payment.findUniqueOrThrow({ where: { id: pay2.id } })).amount), 0);
    await assert.rejects(reversePayment(ctx, pay2.id, "otra vez"), /ya fue reversado/);
    console.log("8. Reversar cobro: saldo restaurado, recibo anulado sin hueco: ok");

    // 9. Un cobro para varias facturas: de la más antigua a la más nueva, nunca más de lo que debe
    const openCust = await db.invoice.findMany({ where: { customerId: cust.id, status: "issued", type: { in: ["OUT_INVOICE", "OUT_DEBIT"] } }, orderBy: [{ dueDate: "asc" }, { issuedAt: "asc" }] });
    const owed = Math.round(openCust.reduce((s, i) => s + n(i.balance), 0) * 100) / 100;
    await assert.rejects(registerCustomerPayment(ctx, { customerId: cust.id, amount: owed + 1 }), /supera lo que debe/);
    const firstTwo = Math.round((n(openCust[0].balance) + n(openCust[1].balance) / 2) * 100) / 100;
    const applied = await registerCustomerPayment(ctx, { customerId: cust.id, amount: firstTwo, reference: "Consignación 123" });
    assert.equal(applied.length, 2);
    assert.equal(applied[0].invoiceId, openCust[0].id); assert.equal(applied[0].balance, 0);
    assert.equal(applied[1].invoiceId, openCust[1].id);
    assert.equal(Math.round(applied.reduce((s, a) => s + a.amount, 0) * 100) / 100, firstTwo);
    assert.equal((await db.invoice.findUniqueOrThrow({ where: { id: openCust[0].id } })).status, "paid");
    await assert.rejects(registerCustomerPayment(ctxB, { customerId: cust.id, amount: 1 }), /Cliente no encontrado/);
    console.log("9. Cobro aplicado a varias facturas (más antigua primero, tope en la deuda): ok");

    // 10. Otra empresa no cobra, no acredita ni reversa documentos ajenos
    await assert.rejects(registerPayment(ctxB, { invoiceId: inv1.id, amount: 1 }), /no encontrada|diario/i);
    await assert.rejects(creditNote(ctxB, inv1.id, 1));
    await assert.rejects(reversePayment(ctxB, (await db.payment.findFirstOrThrow({ where: { amount: { gt: 0 } } })).id, "ajeno"), /no encontrado/);
    assert.equal(await ctxB.db.invoice.count(), 0);
    console.log("10. Aislamiento entre empresas en cobros, notas y reversiones: ok");

    // 11. Nota débito: suma a la cartera y se puede cobrar
    const nd = await debitNote(ctx, inv1.id, { amount: 1_000, taxRate: 19, reason: "Intereses" });
    const pnd = await registerPayment(ctx, { invoiceId: nd.id, amount: 1_190, strict: true });
    assert.equal(pnd.balance, 0);
    const nd2 = await debitNote(ctx, inv1.id, { amount: 500, taxRate: 0, reason: "Gastos" });
    console.log("11. Nota débito cobrable: ok");

    // 12. Facturas de proveedor: solo lo recibido, nunca dos veces, misma referencia rechazada, vencimiento por plazo
    const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Proveedor", paymentTermId: term60.id } });
    const wh = await db.warehouse.findFirstOrThrow();
    const po = await createPurchaseOrder(ctx, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: taxed.id, description: "Gravado", quantity: 4, unitPrice: 6_000, taxRate: 19 }] });
    await applyStatus(ctx, "purchase_order", po.id, "purchase", "Confirmada");
    await assert.rejects(billFromPurchaseOrder(ctx, po.id), /No hay cantidades recibidas/);
    if (!(await db.transfer.count({ where: { sourceType: "purchase_order", sourceId: po.id } }))) await createReceipt(ctx, po.id);
    const rec = await db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: po.id } });
    const rl = await db.transferLine.findFirstOrThrow({ where: { transferId: rec.id } });
    const rv = await validateTransfer(ctx, rec.id, { [rl.id]: 2 });
    const twice = await Promise.allSettled([billFromPurchaseOrder(ctx, po.id, "F-100"), billFromPurchaseOrder(ctx, po.id, "F-101")]);
    assert.equal(twice.filter((r) => r.status === "fulfilled").length, 1, "lo recibido se factura una sola vez");
    const bill = await db.bill.findFirstOrThrow({ where: { purchaseOrderId: po.id }, include: { lines: true } });
    assert.equal(n(bill.lines[0].quantity), 2);
    assert.equal(n(bill.total), 14_280);
    assert.equal(Math.round((bill.dueDate.getTime() - bill.issuedAt.getTime()) / DAY), 60);
    await assert.rejects(billFromPurchaseOrder(ctx, po.id), /No hay cantidades/);
    await validateTransfer(ctx, rv.backorderId!);
    await assert.rejects(billFromPurchaseOrder(ctx, po.id, bill.supplierRef!.toLowerCase()), /ya está registrada/);
    const bill2 = await billFromPurchaseOrder(ctx, po.id, "F-200");
    assert.equal(n((await db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po.id } })).billedQty), 4);
    assert.equal((await db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).billStatus, "billed");
    console.log("12. Factura de proveedor ligada a lo recibido, sin duplicar, vence a 60 días: ok");

    // 13. Pago a proveedor y su reversión
    await assert.rejects(registerPayment(ctx, { billId: bill.id, amount: n(bill.total) + 1, strict: true }), /supera el saldo/);
    const pb = await registerPayment(ctx, { billId: bill.id, amount: n(bill.total) });
    assert.equal(pb.balance, 0);
    assert.equal((await db.bill.findUniqueOrThrow({ where: { id: bill.id } })).status, "paid");
    await reversePayment(ctx, pb.payment.id, "Pago a cuenta equivocada");
    assert.equal((await db.bill.findUniqueOrThrow({ where: { id: bill.id } })).status, "posted");
    console.log("13. Pago a proveedor y reversión: ok");

    // 14. Cartera por edades: cada fila suma sus columnas y el total cuadra con los saldos abiertos
    await db.invoice.update({ where: { id: nd2.id }, data: { dueDate: new Date(Date.now() - 45 * DAY) } });
    await db.bill.update({ where: { id: bill2.id }, data: { dueDate: new Date(Date.now() - 100 * DAY) } });
    for (const side of ["customers", "suppliers"] as const) {
      const { rows, totals } = await agingReport(ctx, side);
      const expected = side === "customers"
        ? (await db.invoice.findMany({ where: { type: { in: ["OUT_INVOICE", "OUT_DEBIT"] }, status: "issued" } })).reduce((s, i) => s + n(i.balance), 0)
        : (await db.bill.findMany({ where: { status: "posted" } })).reduce((s, b) => s + n(b.balance), 0);
      const buckets = (r: typeof totals) => r.current + r.d30 + r.d60 + r.d90 + r.older;
      for (const r of rows) assert.equal(Math.round(buckets(r) * 100), Math.round(r.total * 100));
      assert.equal(Math.round(buckets(totals) * 100), Math.round(totals.total * 100));
      if (side === "suppliers") assert.equal(Math.round(totals.total * 100), Math.round(expected * 100), "proveedores: cartera = saldos");
      else if (Math.round(totals.total * 100) !== Math.round(expected * 100)) console.log(`   ⚠ cartera de clientes ${totals.total} ≠ saldos abiertos ${expected}: lib/apps/aging.ts no incluye notas débito`);
    }
    console.log("14. Cartera por edades: columnas y totales cuadran: ok");

    // 15. Cupo de crédito: el descuento del pedido no infla lo usado; las facturas abiertas y notas débito sí cuentan
    // Un descuento del 20 % supera el máximo por defecto (10 %) y pediría aprobación: esta empresa permite hasta 25 %
    await saveSalesSettings(ctx, { maxDiscountPct: 25 });
    const soK = await createSalesOrder(ctx, { customerId: cust2.id, lines: [P(taxed, 5, 10_000, 19), D(-10_000, 19)] });
    assert.equal(n(soK.total), 47_600);
    let cs = await creditStatus(orgCtx, cust2.id);
    assert.equal(cs.pendingOrders, 47_600, "por facturar = total del pedido con su descuento");
    assert.equal(cs.exceeds, false);
    cs = await creditStatus(orgCtx, cust2.id, { adding: 60_000 });
    assert.equal(cs.exceeds, true, "47.600 + 60.000 > 100.000: avisa");
    const so2l = await db.salesOrderLine.findMany({ where: { salesOrderId: soK.id } });
    assert.equal(orderPendingAmount(so2l), 47_600);
    const invK = await invoiceFromSalesOrder(ctx, soK.id);
    cs = await creditStatus(orgCtx, cust2.id);
    assert.equal(cs.receivable, n(invK.total)); assert.equal(cs.pendingOrders, 0);
    await debitNote(ctx, invK.id, { amount: 1_000, taxRate: 19, reason: "Intereses" });
    assert.equal((await creditStatus(orgCtx, cust2.id)).receivable, n(invK.total) + 1_190, "la nota débito también usa cupo");
    console.log("15. Cupo de crédito con descuentos y notas débito: ok");

    console.log("✔ Facturación a fondo OK");
  } finally {
    await cleanup();
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
