import { decideApproval } from "@/lib/core/approvals";
import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { ensureBaseRoles, applyTemplate } from "@/lib/templates/apply";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { createWarehouse, validateTransfer } from "@/lib/apps/stock";
import { createProduct } from "@/lib/apps/inventory";
import { billFromPurchaseOrder, ensureAccountingDefaults } from "@/lib/apps/invoicing";
import { fromPacks, packOf, packText } from "@/lib/apps/units";
import { cancelPurchaseOrder, closePurchaseOrder, createPurchaseOrder, createRequisition, returnToSupplier, rfqFromRequisition, updatePurchaseOrder } from "@/lib/apps/purchasing";
import { saveProfile } from "@/lib/apps/tax/fiscal";
import { ensureConcepts, ensureTaxAccounts, proposeForBill } from "@/lib/apps/tax/withholding";

/**
 * Revisión de Compras: fecha de la factura del proveedor en retenciones (periodo, UVT y vencimiento), base mínima por
 * operación en facturas parciales, líneas libres como bienes, IVA de proveedores no responsables, redondeo igual al de
 * las facturas, cancelar/reabrir con su requisición, devolución con evento de estado, y los campos nuevos de la orden
 * (descuento, plazo de pago, moneda y TRM, entrega, condiciones) y de la factura (precio editable, tope de cantidad).
 */
let n = 0;
const ok = (m: string) => { n++; console.log(`✔ ${m}`); };
const num = (v: unknown) => Number(v ?? 0);
async function rejects(p: Promise<unknown>, re: RegExp, m: string) {
  await assert.rejects(p, (e: Error) => re.test(e.message) || re.test(JSON.stringify((e as { fields?: unknown }).fields ?? {})), m);
  ok(m);
}
const SLUG = "test-ops-purchasing";
const EMAIL = "owner@test-ops-purchasing.local";
const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
const thisYear = Number(day(new Date()).slice(0, 4));

async function main() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: EMAIL } });
  const org = await prisma.organization.create({ data: { slug: SLUG, name: "Compras Ops", status: "ACTIVE" } });
  try {
    const owner = await prisma.user.create({ data: { email: EMAIL, name: "Olga", passwordHash: "x" } });
    const base: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: owner.id };
    await ensureBaseRoles(base);
    const role = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    await base.db.membership.create({ data: { organizationId: org.id, userId: owner.id, roleId: role.id } });
    const O = { ...base, user: { ...owner, isPlatformAdmin: false }, role: { id: role.id, key: "OWNER", name: "Propietario" }, can: () => true, restricted: () => false, hasModule: () => true } as unknown as OrgContext;
    await applyTemplate(O, "manufacturing");
    await ensureAccountingDefaults(O);
    await prisma.organizationModule.upsert({ where: { organizationId_moduleKey: { organizationId: org.id, moduleKey: "tax" } }, update: { enabled: true }, create: { organizationId: org.id, moduleKey: "tax" } });
    await ensureTaxAccounts(O); await ensureConcepts(O);
    await saveProfile(O, "org", org.id, { personType: "JURIDICA", idType: "31", idNumber: "800197268-4", legalName: "Compras Ops SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: [], incomeDeclarant: true, invoiceObligated: true, address: "Cra 7", cityCode: "11001", cityName: "Bogotá", einvoiceEmail: "fe@ops.test" });

    const wh = await createWarehouse(O, { code: "PRI", name: "Principal" });
    const term60 = await O.db.paymentTerm.findFirstOrThrow({ where: { name: "60 días" } });
    const term15 = await O.db.paymentTerm.findFirstOrThrow({ where: { name: "15 días" } });
    const sup = await O.db.supplier.create({ data: { organizationId: org.id, name: "Aceros SAS", taxId: "900123456-8", paymentTermId: term60.id } });
    await saveProfile(O, "supplier", sup.id, { personType: "JURIDICA", idType: "31", idNumber: "900123456-8", legalName: "Aceros SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: [], incomeDeclarant: true, invoiceObligated: true });
    const noVat = await O.db.supplier.create({ data: { organizationId: org.id, name: "Don Pedro (persona natural)" } });
    await saveProfile(O, "supplier", noVat.id, { personType: "NATURAL", idType: "13", idNumber: "79123456", legalName: "Pedro Pérez", vatRegime: "NO_RESPONSABLE_IVA", responsibilities: ["R-99-PN"], incomeDeclarant: false, invoiceObligated: false });
    const steel = await createProduct(O, { sku: "AC", name: "Acero", unit: "KG", cost: 600, taxRate: 19 });
    const wf = (await getWorkflow(O.db, "purchase_order"))!;
    const tr = (from: string, to: string) => wf.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id;
    const confirm = async (id: string) => { await executeTransition(O, "purchase_order", id, tr("draft", "purchase")); return O.db.purchaseOrder.findUniqueOrThrow({ where: { id }, include: { lines: true } }); };
    const receiptOf = (id: string) => O.db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: id, status: { notIn: ["done", "canceled"] } }, include: { lines: true } });
    const whOf = async (billId: string) => O.db.withholding.findMany({ where: { sourceType: "bill", sourceId: billId }, orderBy: { conceptName: "asc" } });

    // ── 0. Compra por empaque: 2 rollos de 100 m a $300.000 entran como 200 m a $3.000 ──
    {
      const cable = await createProduct(O, { sku: "CAB", name: "Cable", unit: "M", purchaseUnit: "Rollo", purchaseFactor: 100, taxRate: 19 });
      const pack = packOf(cable)!;
      assert.equal(packOf(steel), null);
      const line = fromPacks(pack, 2, 300_000);
      assert.deepEqual(line, { quantity: 200, unitPrice: 3000 });
      const po = await createPurchaseOrder(O, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: cable.id, description: "Cable", ...line, taxRate: 19 }] });
      assert.equal(Number(po.subtotal), 600_000);
      await confirm(po.id);
      await validateTransfer(O, (await receiptOf(po.id)).id);
      const after = await O.db.product.findUniqueOrThrow({ where: { id: cable.id } });
      assert.equal(Number(after.stock), 200); assert.equal(Number(after.cost), 3000);
      assert.equal(packText(200, "M", pack), "2 Rollo × 100 M"); assert.equal(packText(250, "M", pack), null);
      assert.equal(fromPacks({ name: "Caja", factor: 3 }, 1, 100).unitPrice, 33.33);
      ok("2 rollos de 100 m a $300.000: orden por $600.000, entran 200 m y el metro cuesta $3.000");
    }

    // ── 1. Fecha de la factura del proveedor: periodo, UVT y vencimiento ──
    {
      // 510.000 supera la base de compras de 2025 (10 UVT × 49.799 = 497.990) pero no la de 2026 (523.740)
      const po = await createPurchaseOrder(O, { supplierId: sup.id, warehouseId: wh.id, lines: [{ description: "Repuestos varios", quantity: 1, unitPrice: 510_000, taxRate: 19 }] });
      assert.equal((await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).paymentTermId, term60.id);
      ok("La orden toma el plazo de pago del proveedor");
      await confirm(po.id);
      await rejects(billFromPurchaseOrder(O, po.id, "F-1", { supplierInvoiceDate: `${thisYear + 1}-01-05` }), /no puede ser futura/, "La fecha de la factura del proveedor no puede ser futura");
      const bill = await billFromPurchaseOrder(O, po.id, "F-1", { supplierInvoiceDate: "2025-12-15" });
      assert.equal(day(bill.issuedAt), "2025-12-15");
      assert.equal(day(bill.supplierInvoiceDate!), "2025-12-15");
      assert.equal(day(bill.dueDate), "2026-02-13", "vence a 60 días desde la fecha de su factura");
      ok("La factura queda con la fecha del proveedor y vence según el plazo de la orden contado desde esa fecha");
      const p = await proposeForBill(O, bill.id);
      assert.equal(p.uvt.year, 2025);
      const w = await whOf(bill.id);
      assert.deepEqual(w.map((x) => [x.conceptName, num(x.amount)]), [["Compras generales", 12_750]]);
      assert.equal(w[0].date.toISOString().slice(0, 10), "2025-12-15", "la retención cae en el periodo de la factura (formulario 350 de diciembre 2025)");
      ok("Retención con la UVT y el periodo de la fecha de la factura del proveedor, no del día en que se registró");
    }

    // ── 2. Base mínima por operación (facturas parciales de la misma orden) ──
    {
      const po = await createPurchaseOrder(O, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: steel.id, description: "Acero", quantity: 1000, unitPrice: 600, taxRate: 19 }] });
      const c = await confirm(po.id);
      const r1 = await receiptOf(po.id);
      const v = await validateTransfer(O, r1.id, { [r1.lines[0].id]: 500 });
      const b1 = await billFromPurchaseOrder(O, po.id, "P-1");
      assert.equal(num(b1.subtotal), 300_000);
      assert.equal((await whOf(b1.id)).length, 0, "300.000 solos no llegan a la base de compras (523.740)");
      await validateTransfer(O, v.backorderId!);
      const b2 = await billFromPurchaseOrder(O, po.id, "P-2");
      const w2 = await whOf(b2.id);
      assert.deepEqual(w2.map((x) => [x.conceptName, num(x.base), num(x.amount)]), [["Compras generales", 300_000, 7_500]]);
      ok("La segunda factura parcial sí retiene: la operación completa (600.000) cruza la base; se retiene sobre lo de esta factura");
      // Recalcular la primera no cuenta la segunda (es posterior)
      assert.equal((await proposeForBill(O, b1.id)).proposed.length, 0);
      ok("La factura anterior no cambia al recalcularla: solo cuentan las facturas anteriores de la orden");
      void c;
    }

    // ── 3. Líneas libres: bienes por defecto, servicio si la orden lo dice ──
    {
      const po = await createPurchaseOrder(O, { supplierId: sup.id, warehouseId: wh.id, lines: [
        { description: "Tornillería", quantity: 1, unitPrice: 600_000, taxRate: 19 },
        { description: "Mantenimiento de la máquina", quantity: 1, unitPrice: 600_000, taxRate: 19, isService: true },
      ] });
      const lines = await O.db.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id }, orderBy: { description: "asc" } });
      assert.deepEqual(lines.map((l) => [l.description, l.isService]), [["Mantenimiento de la máquina", true], ["Tornillería", false]]);
      await confirm(po.id);
      const bill = await billFromPurchaseOrder(O, po.id, "L-1");
      assert.deepEqual((await whOf(bill.id)).map((x) => [x.conceptName, num(x.amount)]), [["Compras generales", 15_000], ["Servicios generales", 24_000]]);
      ok("Una línea sin producto retiene como compra (2,5 %); marcada como servicio, como servicio (4 %)");
    }

    // ── 4. Proveedor no responsable de IVA ──
    {
      const po = await createPurchaseOrder(O, { supplierId: noVat.id, warehouseId: wh.id, lines: [{ productId: steel.id, description: "Acero", quantity: 10, unitPrice: 600, taxRate: 19 }] });
      const l = await O.db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po.id } });
      assert.equal(num(l.taxRate), 0);
      assert.equal(num((await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).tax), 0);
      await updatePurchaseOrder(O, po.id, { supplierId: noVat.id, warehouseId: wh.id, lines: [{ productId: steel.id, description: "Acero", quantity: 10, unitPrice: 600, taxRate: 19 }] });
      assert.equal(num((await O.db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po.id } })).taxRate), 0);
      const rq = await createRequisition(O, { warehouseId: wh.id, lines: [{ productId: steel.id, description: "Acero", quantity: 5 }] });
      const wfR = (await getWorkflow(O.db, "requisition"))!;
      const rt = (f: string, t: string) => wfR.transitions.find((x) => x.fromKey === f && x.toKey === t)!.id;
      await executeTransition(O, "requisition", rq.id, rt("draft", "submitted"));
      await executeTransition(O, "requisition", rq.id, rt("submitted", "approved"));
      const rfq = await rfqFromRequisition(O, rq.id, noVat.id);
      assert.equal(num((await O.db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: rfq.id } })).taxRate), 0);
      ok("A un proveedor no responsable de IVA no se le carga IVA: orden nueva, editada y desde requisición quedan al 0 %");
      await executeTransition(O, "purchase_order", rfq.id, tr("draft", "canceled"));
    }

    // ── 5. Redondeo igual al de la factura ──
    {
      const po = await createPurchaseOrder(O, { supplierId: sup.id, warehouseId: wh.id, lines: [1, 2, 3].map((i) => ({ description: `Servicio ${i}`, quantity: 1, unitPrice: 10.03, taxRate: 19, isService: true })) });
      const row = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
      assert.equal(num(row.tax), 5.73, "IVA por línea (1,91 × 3), no sobre la suma (5,72)");
      await confirm(po.id);
      const bill = await billFromPurchaseOrder(O, po.id, "S-1");
      assert.deepEqual([num(bill.subtotal), num(bill.tax), num(bill.total)], [num(row.subtotal), num(row.tax), num(row.total)]);
      const odd = await createPurchaseOrder(O, { supplierId: sup.id, warehouseId: wh.id, lines: [{ description: "Fracción", quantity: 3, unitPrice: 3333.337, taxRate: 19 }] });
      const oddLine = await O.db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: odd.id } });
      assert.equal(num(oddLine.unitPrice), 3333.34);
      assert.equal(num(oddLine.total), 10_000.02, "el total sale del precio ya redondeado");
      ok("Precio a 2 decimales e IVA por línea: la orden suma lo mismo que su factura");
    }

    // ── 6. Cancelar y reabrir ──
    {
      const rq = await createRequisition(O, { warehouseId: wh.id, lines: [{ productId: steel.id, description: "Acero", quantity: 20 }] });
      const wfR = (await getWorkflow(O.db, "requisition"))!;
      const rt = (f: string, t: string) => wfR.transitions.find((x) => x.fromKey === f && x.toKey === t)!.id;
      await executeTransition(O, "requisition", rq.id, rt("draft", "submitted"));
      await executeTransition(O, "requisition", rq.id, rt("submitted", "approved"));
      const po1 = await rfqFromRequisition(O, rq.id, sup.id);
      await executeTransition(O, "purchase_order", po1.id, tr("draft", "canceled"));
      assert.equal((await O.db.requisition.findUniqueOrThrow({ where: { id: rq.id } })).status, "approved");
      await executeTransition(O, "purchase_order", po1.id, tr("canceled", "draft"));
      assert.equal((await O.db.requisition.findUniqueOrThrow({ where: { id: rq.id } })).status, "ordered");
      ok("Reabrir una compra cancelada devuelve su requisición a «pedida»");
      await confirm(po1.id);
      await validateTransfer(O, (await receiptOf(po1.id)).id);
      assert.equal((await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: po1.id } })).status, "received");
      assert.equal((await O.db.requisition.findUniqueOrThrow({ where: { id: rq.id } })).status, "received");
      ok("La compra reabierta, al recibirse completa, cierra su requisición");

      // Reabrir cuando la requisición ya se pidió en otra compra
      const rq2 = await createRequisition(O, { warehouseId: wh.id, lines: [{ productId: steel.id, description: "Acero", quantity: 2 }] });
      await executeTransition(O, "requisition", rq2.id, rt("draft", "submitted"));
      await executeTransition(O, "requisition", rq2.id, rt("submitted", "approved"));
      const a = await rfqFromRequisition(O, rq2.id, sup.id);
      await executeTransition(O, "purchase_order", a.id, tr("draft", "canceled"));
      const b = await rfqFromRequisition(O, rq2.id, sup.id);
      await rejects(executeTransition(O, "purchase_order", a.id, tr("canceled", "draft")), new RegExp(`ya se pidió en ${b.number}`), "No se reabre una compra cuya requisición ya se pidió en otra");

      // Devolución: de «recibida» vuelve a «orden de compra» dejando el cambio de estado
      const r = await returnToSupplier(O, po1.id, { [(await O.db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po1.id } })).id]: 5 }, "Llegó oxidado");
      assert.equal((await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: po1.id } })).status, "purchase");
      const ev = await prisma.domainEvent.findFirst({ where: { organizationId: org.id, type: "PurchaseOrderStatusChanged", entityId: po1.id }, orderBy: { createdAt: "desc" } });
      assert.deepEqual([(ev?.payload as { from?: string })?.from, (ev?.payload as { to?: string })?.to], ["received", "purchase"]);
      const act = await O.db.activity.findFirst({ where: { entityType: "purchase_order", entityId: po1.id, content: { contains: "Recibida → Orden de compra" } } });
      assert.ok(act, "la actividad registra el cambio de estado");
      ok(`La devolución ${r.number} reabre la orden con su evento de cambio de estado`);

      // Cancelar con algo recibido: bloqueado aunque la empresa haya agregado ese botón a su flujo
      await prisma.workflowTransition.create({ data: { workflowId: wf.id, fromKey: "purchase", toKey: "canceled", label: "Cancelar", permission: "purchasing.write", position: 99 } });
      const wf2 = (await getWorkflow(O.db, "purchase_order"))!;
      await rejects(executeTransition(O, "purchase_order", po1.id, wf2.transitions.find((t) => t.fromKey === "purchase" && t.toKey === "canceled")!.id), /recibida o facturada/, "Una orden con mercancía recibida no se cancela");
      await rejects(closePurchaseOrder(O, po1.id, "x").then(() => cancelPurchaseOrder(O, po1.id, "x")), /ya no se cancela/, "Cancelar desde la orden solo aplica antes de confirmarla");

      // Por aprobar → cancelar
      const big = await createPurchaseOrder(O, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: steel.id, description: "Acero", quantity: 5000, unitPrice: 600, taxRate: 19 }] });
      const res = await executeTransition(O, "purchase_order", big.id, tr("draft", "purchase"));
      assert.equal(res.pendingApproval, true);
      await cancelPurchaseOrder(O, big.id, "Se compró a otro proveedor");
      assert.equal((await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: big.id } })).status, "canceled");
      assert.equal(await O.db.approval.count({ where: { entityType: "purchase_order", entityId: big.id, status: "PENDING" } }), 0);
      ok("Una orden «por aprobar» se cancela y su aprobación pendiente se anula");
    }

    // ── Campos de la orden y factura con precio editable ──
    {
      await rejects(createPurchaseOrder(O, { supplierId: sup.id, warehouseId: wh.id, currency: "USD", lines: [{ description: "Licencia", quantity: 1, unitPrice: 100, taxRate: 0, isService: true }] }), /TRM/, "Una orden en dólares necesita la TRM");
      const po = await createPurchaseOrder(O, {
        supplierId: sup.id, warehouseId: wh.id, currency: "USD", exchangeRate: 4000, paymentTermId: term15.id, deliveryAddress: "Obra Calle 80 #10-20", terms: "Garantía de 12 meses",
        lines: [{ productId: steel.id, description: "Acero", quantity: 100, unitPrice: 10, discountPct: 10, taxRate: 19 }],
      });
      const row = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id }, include: { lines: true } });
      assert.deepEqual([row.currency, num(row.exchangeRate), row.paymentTermId, row.deliveryAddress, row.terms], ["USD", 4000, term15.id, "Obra Calle 80 #10-20", "Garantía de 12 meses"]);
      assert.deepEqual([num(row.lines[0].discountPct), num(row.lines[0].total), num(row.subtotal)], [10, 900, 900]);
      ok("La orden guarda descuento por línea, plazo de pago, moneda con TRM, lugar de entrega y condiciones");
      // 1.071 USD × 4.000 = 4,3 millones: el tope está en pesos, así que pide aprobación
      assert.equal((await confirm(po.id)).status, "to_approve");
      const pend = await O.db.approval.findFirstOrThrow({ where: { entityType: "purchase_order", entityId: po.id, status: "PENDING" } });
      await decideApproval(O, pend.id, true);
      ok("Una orden en dólares se compara con el tope de aprobación por su valor en pesos");
      const r = await receiptOf(po.id);
      await validateTransfer(O, r.id, { [r.lines[0].id]: 60 });
      assert.equal(num((await O.db.supplierPrice.findFirstOrThrow({ where: { productId: steel.id, supplierId: sup.id } })).price), 40_000);
      assert.equal(num((await O.db.stockMovement.findFirstOrThrow({ where: { productId: steel.id, type: "IN" }, orderBy: { createdAt: "desc" } })).unitCost), 36_000);
      ok("El precio pactado y el kardex de una compra en dólares quedan en pesos");
      const lineId = row.lines[0].id;
      await rejects(billFromPurchaseOrder(O, po.id, "U-1", { lines: [{ lineId, quantity: 61 }] }), /solo hay 60 recibidas/, "La factura no pasa de lo recibido");
      const bill = await billFromPurchaseOrder(O, po.id, "U-1", { supplierInvoiceDate: day(new Date()), lines: [{ lineId, quantity: 40, unitPrice: 37_000 }] });
      const bl = await O.db.billLine.findFirstOrThrow({ where: { billId: bill.id } });
      assert.deepEqual([num(bl.quantity), num(bl.unitPrice), num(bill.subtotal)], [40, 37_000, 1_480_000]);
      const note = await O.db.activity.findFirst({ where: { entityType: "purchase_order", entityId: po.id, content: { contains: "precio distinto" } } });
      assert.ok(note?.content.includes("36.000"), "deja la diferencia contra el precio de la orden (9 USD × 4.000)");
      ok("La factura en pesos sale de la TRM de la orden, acepta el precio real y deja la diferencia en la actividad");
      const rest = await billFromPurchaseOrder(O, po.id, "U-2");
      assert.equal(num((await O.db.billLine.findFirstOrThrow({ where: { billId: rest.id } })).unitPrice), 36_000);
      assert.equal(num((await O.db.billLine.findFirstOrThrow({ where: { billId: rest.id } })).quantity), 20);
      ok("Sin precio escrito, la factura usa el precio de la orden con su descuento");
    }

    console.log(`\n${n} comprobaciones de Compras OK`);
  } finally {
    await prisma.organization.deleteMany({ where: { slug: SLUG } });
    await prisma.user.deleteMany({ where: { email: EMAIL } });
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
