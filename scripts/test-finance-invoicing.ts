import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { applyTemplate } from "@/lib/templates/apply";
import { createProduct } from "@/lib/apps/inventory";
import { createSalesOrder } from "@/lib/apps/sales-orders";
import { createPurchaseOrder } from "@/lib/apps/purchasing";
import { applyStatus } from "@/lib/core/workflow";
import { amountInWords, billFromPurchaseOrder, creditNote, einvoiceBadge, invoiceFromSalesOrder, normalizeSupplierRef, registerPayment, reversePayment, voidBill } from "@/lib/apps/invoicing";
import { ensureAccounting, setLockDate, syncPostings } from "@/lib/apps/accounting";
import { addCustomerWithholding } from "@/lib/apps/tax/withholding";
import { agingReport } from "@/lib/apps/aging";

/**
 * Revisión de Finanzas · Facturación: anular facturas de proveedor (con su asiento y la orden), reversar pagos con
 * el asiento en la misma transacción, notas crédito sobre el valor bruto (tope = total − notas anteriores, concepto
 * DIAN, por líneas), fecha y referencia del pago (no futura, no en periodo cerrado) y número de factura del
 * proveedor obligatorio y comparado normalizado.
 */
const SLUG = "test-fin-invoicing";
const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;
const bogota = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
const addDays = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + days * 864e5).toISOString().slice(0, 10);

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Finanzas facturación", status: "ACTIVE" } });
  try {
    const ctx: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
    await applyTemplate(ctx, "manufacturing");
    await ensureAccounting(ctx);
    const db = ctx.db;
    const today = bogota(new Date());

    const taxed = await createProduct(ctx, { sku: "GR", name: "Gravado", price: 10_000, cost: 6_000, kind: "SERVICE" });
    const exempt = await createProduct(ctx, { sku: "EX", name: "Excluido", price: 5_000, vatType: "EXCLUDED", kind: "SERVICE" });
    const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente", taxId: "900111222" } });
    const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Proveedor", taxId: "800222333" } });
    const wh = await db.warehouse.findFirstOrThrow();
    const P = (p: { id: string; name: string }, quantity: number, unitPrice: number, taxRate: number) => ({ kind: "PRODUCT" as const, productId: p.id, description: p.name, quantity, unitPrice, taxRate });
    const newPo = async (qty = 2) => {
      const po = await createPurchaseOrder(ctx, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: taxed.id, description: "Servicio", quantity: qty, unitPrice: 50_000, taxRate: 19 }] });
      await applyStatus(ctx, "purchase_order", po.id, "purchase", "Confirmada");
      return po;
    };
    const newInvoice = async (lines = [P(taxed, 3, 10_000, 19), P(exempt, 2, 5_000, 0)], extra: Record<string, string> = {}) => {
      const so = await createSalesOrder(ctx, { customerId: cust.id, lines, ...extra });
      return invoiceFromSalesOrder(ctx, so.id);
    };

    // 9. Número de la factura del proveedor: obligatorio y comparado normalizado («FE-123» = «fe 123» = «FE.123»)
    assert.equal(normalizeSupplierRef(" fe-1.2 3 "), "FE123");
    const po1 = await newPo();
    await assert.rejects(billFromPurchaseOrder(ctx, po1.id), /número de la factura del proveedor/);
    await assert.rejects(billFromPurchaseOrder(ctx, po1.id, "   "), /número de la factura del proveedor/);
    const bill1 = await billFromPurchaseOrder(ctx, po1.id, "FE-123");
    const po2 = await newPo();
    for (const dup of ["FE123", "fe 123", "FE.123", " fe-123 "]) await assert.rejects(billFromPurchaseOrder(ctx, po2.id, dup), /ya está registrada/, `«${dup}» es la misma factura FE-123`);
    // Datos viejos guardados con otro formato también se reconocen
    await db.bill.update({ where: { id: bill1.id }, data: { supplierRef: "fe 123" } });
    await assert.rejects(billFromPurchaseOrder(ctx, po2.id, "FE-123"), /ya está registrada/);
    await db.bill.update({ where: { id: bill1.id }, data: { supplierRef: "FE-123" } });
    console.log("9. Número de factura del proveedor obligatorio y sin duplicados por formato: ok");

    // 1. Anular factura de proveedor
    await syncPostings(ctx);
    const billEntry = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "bill", sourceId: bill1.id } });
    assert.equal(billEntry.status, "posted");
    await assert.rejects(voidBill(ctx, bill1.id, "no"), /motivo/);
    const pay = await registerPayment(ctx, { billId: bill1.id, amount: 10_000 });
    await assert.rejects(voidBill(ctx, bill1.id, "Registrada dos veces"), /tiene pagos/);
    await reversePayment(ctx, pay.payment.id, "Pago de prueba");
    // Periodo cerrado: no se anula una factura con fecha en él
    await setLockDate(ctx, today);
    await assert.rejects(voidBill(ctx, bill1.id, "Registrada dos veces"), /periodo contable cerrado/);
    await setLockDate(ctx, null);
    // Retenciones ya declaradas (formulario 350 presentado) no se anulan
    const po3 = await newPo(1);
    const bill3 = await billFromPurchaseOrder(ctx, po3.id, "FE-300");
    const month = today.slice(0, 7);
    await db.withholding.create({ data: { organizationId: o.id, sourceType: "bill", sourceId: bill3.id, kind: "RTEFTE", conceptName: "Servicios", base: 50_000, rate: 4, amount: 2_000, partnerName: sup.name, date: new Date(`${today}T00:00:00Z`) } });
    await db.taxDeadline.create({ data: { organizationId: o.id, obligation: "RTEFTE", period: month, filedAt: new Date(`${today}T00:00:00Z`) } });
    await assert.rejects(voidBill(ctx, bill3.id, "El proveedor la anuló"), /ya se declararon/);

    const before = (await agingReport(ctx, "suppliers")).totals.total;
    const v = await voidBill(ctx, bill1.id, "Registrada dos veces");
    assert.equal(v.reversed, true);
    const voided = await db.bill.findUniqueOrThrow({ where: { id: bill1.id } });
    assert.equal(voided.status, "void"); assert.equal(voided.voidReason, "Registrada dos veces"); assert.ok(voided.voidedAt); assert.equal(n(voided.balance), 0);
    const reversedEntry = await db.journalEntry.findUniqueOrThrow({ where: { id: billEntry.id } });
    assert.equal(reversedEntry.status, "reversed", "el asiento de la factura quedó reversado");
    assert.equal(await db.journalEntry.count({ where: { sourceType: "reversal", sourceId: billEntry.id } }), 1);
    await syncPostings(ctx);
    assert.equal(await db.journalEntry.count({ where: { sourceType: "bill", sourceId: bill1.id } }), 1, "la sincronización no la vuelve a contabilizar");
    const poLine = await db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po1.id } });
    assert.equal(n(poLine.billedQty), 0, "lo facturado vuelve a quedar pendiente en la orden");
    assert.equal((await db.purchaseOrder.findUniqueOrThrow({ where: { id: po1.id } })).billStatus, "none");
    assert.equal(r2(before - (await agingReport(ctx, "suppliers")).totals.total), n(bill1.total), "la factura anulada sale de cuentas por pagar");
    await assert.rejects(voidBill(ctx, bill1.id, "Otra vez"), /ya está anulada/);
    // La orden se vuelve a facturar, incluso con el mismo número (la anulada no cuenta como duplicado)
    const rebill = await billFromPurchaseOrder(ctx, po1.id, "FE-123");
    assert.equal(n(rebill.total), n(bill1.total));
    // Una factura sin contabilizar todavía también se anula (no hay asiento que reversar) y la sincronización no la toma
    const po4 = await newPo(1);
    const bill4 = await billFromPurchaseOrder(ctx, po4.id, "FE-400");
    assert.equal((await voidBill(ctx, bill4.id, "Error de digitación")).reversed, false);
    await syncPostings(ctx);
    assert.equal(await db.journalEntry.count({ where: { sourceType: "bill", sourceId: bill4.id, status: "posted" } }), 0);
    console.log("1. Anular factura de proveedor: sin pagos, periodo abierto, retenciones sin declarar; asiento reversado, orden liberada, fuera de cartera: ok");

    // 2. Reversar un pago: el asiento se reversa en la misma transacción y la sincronización no lo vuelve a tomar
    const inv0 = await newInvoice([P(taxed, 1, 10_000, 19)]);
    const p0 = await registerPayment(ctx, { invoiceId: inv0.id, amount: 5_000 });
    await syncPostings(ctx);
    const payEntry = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "payment", sourceId: p0.payment.id } });
    assert.equal(payEntry.status, "posted");
    await reversePayment(ctx, p0.payment.id, "Cheque devuelto");
    assert.equal((await db.journalEntry.findUniqueOrThrow({ where: { id: payEntry.id } })).status, "reversed");
    assert.equal(await db.journalEntry.count({ where: { sourceType: "reversal", sourceId: payEntry.id } }), 1);
    await syncPostings(ctx);
    assert.equal(await db.journalEntry.count({ where: { sourceType: "payment", sourceId: p0.payment.id } }), 1);
    assert.equal(n((await db.invoice.findUniqueOrThrow({ where: { id: inv0.id } })).balance), n(inv0.total));
    // Reversado antes de contabilizar: queda en cero y nunca se contabiliza
    const p1 = await registerPayment(ctx, { invoiceId: inv0.id, amount: 1_000 });
    await reversePayment(ctx, p1.payment.id, "Error");
    await syncPostings(ctx);
    assert.equal(await db.journalEntry.count({ where: { sourceType: "payment", sourceId: p1.payment.id } }), 0);
    console.log("2. Reversión de pago con su asiento en la misma transacción, sin doble contabilización: ok");

    // 5. Fecha y referencia del pago
    const tomorrow = addDays(today, 1), lastWeek = addDays(today, -7);
    await assert.rejects(registerPayment(ctx, { invoiceId: inv0.id, amount: 100, date: tomorrow }), /no puede ser futura/);
    await assert.rejects(registerPayment(ctx, { invoiceId: inv0.id, amount: 100, date: "2026-02-31" }), /inválida/);
    await setLockDate(ctx, addDays(today, -3));
    await assert.rejects(registerPayment(ctx, { invoiceId: inv0.id, amount: 100, date: lastWeek }), /periodo contable cerrado/);
    await setLockDate(ctx, null);
    const p2 = await registerPayment(ctx, { invoiceId: inv0.id, amount: 100, date: lastWeek, reference: "  Transferencia 991  " });
    assert.equal(bogota(p2.payment.date), lastWeek, "la fecha queda en el día de Colombia elegido");
    assert.equal(p2.payment.reference, "Transferencia 991");
    const p3 = await registerPayment(ctx, { invoiceId: inv0.id, amount: 100, date: today });
    assert.equal(bogota(p3.payment.date), today);
    console.log("5. Fecha del pago (no futura, no en periodo cerrado) y referencia: ok");

    // 3b. Nota total sobre el valor bruto: reversa subtotal e IVA completos aunque el cliente haya retenido
    const inv1 = await newInvoice();
    assert.equal(n(inv1.subtotal), 40_000); assert.equal(n(inv1.tax), 5_700); assert.equal(n(inv1.total), 45_700);
    await addCustomerWithholding(ctx, inv1.id, { kind: "RTEFTE", base: 40_000, rate: 2.5 });
    assert.equal(n((await db.invoice.findUniqueOrThrow({ where: { id: inv1.id } })).balance), 44_700);
    await assert.rejects(creditNote(ctx, inv1.id, undefined, "Anulación", { correctionCode: "9" }), /concepto/);
    await assert.rejects(creditNote(ctx, inv1.id, 1_000, "Parcial", { correctionCode: "2" }), /anulación acredita todo/);
    const nc1 = await creditNote(ctx, inv1.id, undefined, "Anulación por error en el cliente", { correctionCode: "2" });
    assert.equal(n(nc1.subtotal), 40_000); assert.equal(n(nc1.tax), 5_700); assert.equal(n(nc1.total), 45_700, "acredita el total, no el saldo tras retención");
    assert.equal(nc1.correctionCode, "2");
    const after1 = await db.invoice.findUniqueOrThrow({ where: { id: inv1.id } });
    assert.equal(n(after1.balance), 0); assert.equal(after1.status, "paid");
    await assert.rejects(creditNote(ctx, inv1.id, 1, "Otra", { correctionCode: "5" }), /acreditada por completo/);
    console.log("3b/3d. Nota total = subtotal + IVA completos (concepto DIAN guardado), aunque haya retención: ok");

    // 3a/3b. Parcial proporcional por tarifa; el resto cuadra exacto con la factura; tope = total − notas anteriores
    const inv2 = await newInvoice();
    const nc2 = await creditNote(ctx, inv2.id, 9_140, "Descuento comercial", { correctionCode: "3" });
    const nc2l = (await db.invoice.findUniqueOrThrow({ where: { id: nc2.id }, include: { lines: true } })).lines;
    assert.deepEqual(nc2l.map((l) => n(l.taxRate)).sort((a, b) => a - b), [0, 19]);
    assert.ok(Math.abs(n(nc2.total) - 9_140) < 0.02);
    await assert.rejects(creditNote(ctx, inv2.id, 45_700, "Demasiado", { correctionCode: "5" }), /queda por acreditar/);
    const nc3 = await creditNote(ctx, inv2.id, undefined, "Resto", { correctionCode: "5" });
    assert.equal(r2(n(nc2.subtotal) + n(nc3.subtotal)), 40_000);
    assert.equal(r2(n(nc2.tax) + n(nc3.tax)), 5_700);
    assert.equal(r2(n(nc2.total) + n(nc3.total)), 45_700);
    console.log("3a/3b. Nota parcial por tarifa y el resto cuadra al centavo; tope total − notas anteriores: ok");

    // 3a. Factura ya cobrada: la nota no se vuelve saldo a favor; se reversa el cobro (reembolso) y luego se acredita
    const inv3 = await newInvoice([P(taxed, 1, 10_000, 19)]);
    const p4 = await registerPayment(ctx, { invoiceId: inv3.id, amount: n(inv3.total) });
    await assert.rejects(creditNote(ctx, inv3.id, 1_000, "Devolución", { correctionCode: "3" }), /ya tiene cobros.*reversa primero el cobro/);
    await reversePayment(ctx, p4.payment.id, "Reembolso por nota crédito");
    const nc4 = await creditNote(ctx, inv3.id, undefined, "Devolución total", { correctionCode: "2" });
    assert.equal(n(nc4.total), n(inv3.total));
    console.log("3a. Factura cobrada: exige reversar el cobro (reembolso) antes de acreditar: ok");

    // 3c. Devolución por cantidades: el pedido vuelve a quedar por facturar
    const so5 = await createSalesOrder(ctx, { customerId: cust.id, lines: [P(taxed, 3, 10_000, 19)] });
    const inv5 = await invoiceFromSalesOrder(ctx, so5.id);
    const il = (await db.invoice.findUniqueOrThrow({ where: { id: inv5.id }, include: { lines: true } })).lines[0];
    await assert.rejects(creditNote(ctx, inv5.id, undefined, "Devolución", { correctionCode: "3", lines: [{ invoiceLineId: il.id, quantity: 1 }] }), /concepto 1/);
    const nc5 = await creditNote(ctx, inv5.id, undefined, "Devolución de una unidad", { correctionCode: "1", lines: [{ invoiceLineId: il.id, quantity: 1 }] });
    assert.equal(n(nc5.total), 11_900);
    assert.equal(n((await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: so5.id } })).invoicedQty), 2);
    await assert.rejects(creditNote(ctx, inv5.id, undefined, "Más", { correctionCode: "1", lines: [{ invoiceLineId: il.id, quantity: 3 }] }), /solo quedan 2/);
    console.log("3c. Devolución por cantidad: baja lo facturado del pedido: ok");

    // 4. La factura trae la orden de compra del cliente y el medio de pago del pedido
    const inv6 = await newInvoice([P(taxed, 1, 10_000, 19)], { customerPoRef: "OC-778", paymentMethod: "Transferencia", deliveryPlace: "Bodega norte" });
    assert.equal(inv6.customerPoRef, "OC-778"); assert.equal(inv6.paymentMethod, "Transferencia"); assert.match(inv6.notes, /Bodega norte/);
    assert.equal(einvoiceBadge({ status: "accepted", provider: "simulated" }).label, "Simulado");
    assert.equal(einvoiceBadge({ status: "rejected", provider: "x" }).tone, "rose");
    assert.equal(amountInWords(1_250_000.5), "UN MILLÓN DOSCIENTOS CINCUENTA MIL PESOS CON 50/100 M/CTE");
    console.log("4/10. Datos del pedido en la factura, estado DIAN «Simulado» y valor en letras: ok");

    // 3f. Con facturación electrónica activa, no hay nota sobre una factura que la DIAN no aceptó
    if (!(await prisma.organizationModule.updateMany({ where: { organizationId: o.id, moduleKey: "tax" }, data: { enabled: true } })).count) {
      await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: "tax", enabled: true } });
    }
    await db.eDocument.create({ data: { organizationId: o.id, docType: "INVOICE", sourceType: "invoice", sourceId: inv6.id, consecutive: 1, number: "SETP1", status: "rejected" } });
    await assert.rejects(creditNote(ctx, inv6.id, 1_000, "Descuento", { correctionCode: "3" }), /rechazada.*DIAN/);
    console.log("3f. Nota crédito bloqueada si la factura electrónica no está aceptada: ok");

    console.log("✔ Finanzas · Facturación OK");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
