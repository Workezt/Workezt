import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { ensureBaseRoles, applyTemplate } from "@/lib/templates/apply";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { decideApproval } from "@/lib/core/approvals";
import { createWarehouse, qtyAt, validateTransfer } from "@/lib/apps/stock";
import { createProduct } from "@/lib/apps/inventory";
import { billFromPurchaseOrder, ensureAccountingDefaults } from "@/lib/apps/invoicing";
import {
  addToReplenishmentRfq, closePurchaseOrder, createPurchaseOrder, createReceipt, createRequisition, pendingToBill,
  returnToSupplier, rfqFromRequisition, updatePurchaseOrder, updateRequisition,
} from "@/lib/apps/purchasing";
import { listSupplierPrices, priceComparison, saveSupplierPrice, supplierPriceBook } from "@/lib/apps/supplier-prices";
import { checkSupplierTaxId, suppliedProducts, supplierStats } from "@/lib/apps/partners";

/**
 * Compras y proveedores de punta a punta: requisición → aprobación → SdC → OC (aprobación por monto) →
 * recepciones parciales → factura de proveedor → devolución → cierre; precios por proveedor, permisos y aislamiento entre empresas.
 */
let n = 0;
const ok = (m: string) => { n++; console.log(`✔ ${m}`); };
const num = (v: unknown) => Number(v ?? 0);
async function rejects(p: Promise<unknown>, re: RegExp, m: string) {
  await assert.rejects(p, (e: Error) => re.test(e.message) || re.test(JSON.stringify((e as { fields?: unknown }).fields ?? {})), m);
  ok(m);
}

const SLUGS = ["test-purch-sup-a", "test-purch-sup-b"];
const EMAILS = ["owner", "buyer", "boss", "asker", "viewer", "keeper", "other"].map((k) => `${k}@test-purch-sup.local`);

async function main() {
  await prisma.organization.deleteMany({ where: { slug: { in: SLUGS } } });
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
  const [oa, ob] = await Promise.all(SLUGS.map((slug, i) => prisma.organization.create({ data: { slug, name: `Compras ${i ? "B" : "A"}`, status: "ACTIVE" } })));
  try {
    const users = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Olga", "Bruno", "Gerente", "Ana", "Vera", "Kevin", "Otro"][i], passwordHash: "x" } })));
    const [owner, buyer, boss, asker, viewer, keeper, other] = users;
    const baseA: ExecContext = { orgId: oa.id, db: tenantDb(oa.id), actorId: owner.id };
    const baseB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: other.id };
    await ensureBaseRoles(baseA); await ensureBaseRoles(baseB);
    const roleOf = async (b: ExecContext, key: string) => b.db.role.findFirstOrThrow({ where: { key } });
    const ownerRole = await roleOf(baseA, "OWNER"), mgmt = await roleOf(baseA, "MANAGEMENT");
    const custom = await baseA.db.role.create({ data: { organizationId: oa.id, key: "BUYER", name: "Comprador", permissions: ["purchasing.read", "purchasing.write", "purchasing.requisitions.read", "inventory.read", "invoicing.write", "approvals.read", "approvals.write"] } });
    for (const [u, r] of [[owner, ownerRole], [buyer, custom], [boss, mgmt], [asker, custom], [viewer, custom], [keeper, custom]] as const) {
      await baseA.db.membership.create({ data: { organizationId: oa.id, userId: u.id, roleId: r.id } });
    }
    await baseB.db.membership.create({ data: { organizationId: ob.id, userId: other.id, roleId: (await roleOf(baseB, "OWNER")).id } });

    const perms: Record<string, string[]> = {
      owner: ["*"],
      buyer: ["purchasing.read", "purchasing.write", "purchasing.requisitions.read", "inventory.read", "invoicing.write", "approvals.read", "approvals.write"],
      boss: [...mgmt.permissions, "approvals.read", "approvals.write"],
      asker: ["purchasing.requisitions.read", "purchasing.requisitions.write"],
      viewer: ["purchasing.read"],
      keeper: ["purchasing.read", "inventory.read", "inventory.write"],
    };
    const has = (granted: string[], p: string) => granted.some((g) => g === "*" || g === p || (g.endsWith(".*") && p.startsWith(g.slice(0, -1))));
    const as = (u: typeof owner, key: keyof typeof perms, roleKey = key === "owner" ? "OWNER" : key === "boss" ? "MANAGEMENT" : "BUYER"): OrgContext => ({
      ...baseA, actorId: u.id, user: { ...u, isPlatformAdmin: false }, role: { id: "x", key: roleKey, name: roleKey },
      can: (p: string) => has(perms[key], p), restricted: () => false, hasModule: () => true,
    }) as unknown as OrgContext;
    const O = as(owner, "owner"), B = as(buyer, "buyer"), G = as(boss, "boss"), R = as(asker, "asker"), V = as(viewer, "viewer"), K = as(keeper, "keeper");

    await applyTemplate(O, "manufacturing");
    await ensureAccountingDefaults(O);
    const wh = await createWarehouse(O, { code: "PRI", name: "Principal" });
    const guarded = await createWarehouse(O, { code: "MP", name: "Materia prima", receiverIds: [keeper.id] });
    const sup = await O.db.supplier.create({ data: { organizationId: oa.id, name: "Resinas SAS", taxId: "900123456-8" } });
    const sup2 = await O.db.supplier.create({ data: { organizationId: oa.id, name: "Plásticos Ltda" } });
    const resin = await createProduct(O, { sku: "PP", name: "Polipropileno", unit: "KG", cost: 5000, taxRate: 19, defaultSupplierId: sup.id });
    const box = await createProduct(O, { sku: "CJ", name: "Caja", unit: "UND", cost: 1000, taxRate: 5 });
    const freight = await createProduct(O, { sku: "FL", name: "Flete", kind: "SERVICE", cost: 0, taxRate: 0 });

    // ── Aislamiento entre empresas ──
    const whB = await createWarehouse(baseB, { code: "B1", name: "Bodega B" });
    const supB = await baseB.db.supplier.create({ data: { organizationId: ob.id, name: "Proveedor secreto B" } });
    const prodB = await createProduct(baseB, { sku: "SEC", name: "Secreto", cost: 77777 });
    const poB = await createPurchaseOrder(baseB, { supplierId: supB.id, warehouseId: whB.id, lines: [{ productId: prodB.id, description: "Secreto", quantity: 3, unitPrice: 77777, taxRate: 19 }] });
    await baseB.db.purchaseOrder.update({ where: { id: poB.id }, data: { status: "purchase", confirmedAt: new Date() } });
    const book = await supplierPriceBook(O);
    assert.equal(book[supB.id], undefined, "el libro de precios no debe traer proveedores de otra empresa");
    assert.ok(!JSON.stringify(book).includes("77777"));
    ok("El libro de precios de la compra solo trae precios de la propia empresa");
    assert.equal((await priceComparison(O, [prodB.id])).size, 0);
    assert.equal((await listSupplierPrices(O, prodB.id)).length, 0);
    assert.equal((await suppliedProducts(O, supB.id)).length, 0);
    ok("Comparación de precios y productos suministrados no ven compras de otra empresa");
    await rejects(createPurchaseOrder(B, { supplierId: supB.id, warehouseId: wh.id, lines: [{ description: "x", quantity: 1, unitPrice: 1 }] }), /Proveedor no encontrado/, "No se compra a un proveedor de otra empresa");
    await rejects(createPurchaseOrder(B, { supplierId: sup.id, warehouseId: whB.id, lines: [{ description: "x", quantity: 1, unitPrice: 1 }] }), /bodega no existe/, "No se recibe en una bodega de otra empresa");
    await rejects(createPurchaseOrder(B, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: prodB.id, description: "x", quantity: 1, unitPrice: 1 }] }), /productos ya no existe/, "No se compra un producto de otra empresa");
    await rejects(saveSupplierPrice(O, { productId: resin.id, supplierId: supB.id, price: 1 }), /Proveedor no encontrado/, "No se guarda precio con un proveedor de otra empresa");

    // ── NIT del proveedor ──
    await rejects(checkSupplierTaxId(O, "900.123.456-1"), /dígito de verificación de ese NIT es 8/, "NIT con dígito de verificación equivocado se rechaza y dice el correcto");
    await rejects(checkSupplierTaxId(O, "900123456"), /Ya existe un proveedor con ese NIT: Resinas SAS/, "NIT sin DV choca con el mismo NIT guardado con DV");
    await rejects(checkSupplierTaxId(O, "9001234568"), /Ya existe/, "NIT con el DV pegado choca con el mismo NIT con guion");
    await rejects(checkSupplierTaxId(O, "900 123 456-8"), /Ya existe/, "NIT con espacios choca con el mismo NIT");
    assert.equal(await checkSupplierTaxId(O, "900123456-8", sup.id), "900123456-8", "al editar el mismo proveedor no choca consigo mismo");
    assert.equal(await checkSupplierTaxId(O, "800.197.268-4"), "800197268-4");
    assert.equal(await checkSupplierTaxId(O, ""), null);
    await baseB.db.supplier.create({ data: { organizationId: ob.id, name: "Mismo NIT en B", taxId: "800197268-4" } });
    assert.equal(await checkSupplierTaxId(O, "800197268-4"), "800197268-4", "otra empresa puede tener el mismo proveedor");
    ok("NIT: valida el dígito de verificación y detecta duplicados con o sin DV, solo dentro de la empresa");

    // ── Precios por proveedor ──
    await rejects(saveSupplierPrice(O, { productId: resin.id, supplierId: sup.id, price: "" }), /Escribe el precio/, "El precio del proveedor es obligatorio");
    await rejects(saveSupplierPrice(O, { productId: resin.id, supplierId: sup.id, price: -1 }), /no es válido/, "El precio del proveedor no puede ser negativo");
    await rejects(saveSupplierPrice(O, { productId: resin.id, supplierId: sup.id, price: 1, leadDays: 1.5 }), /días de entrega/, "Días de entrega enteros");
    await saveSupplierPrice(O, { productId: resin.id, supplierId: sup.id, price: "4500", minQty: 50, leadDays: 3 });
    await saveSupplierPrice(O, { productId: resin.id, supplierId: sup2.id, price: 4800 });
    const list = await listSupplierPrices(O, resin.id);
    assert.deepEqual(list.map((r) => [r.supplier, r.price]), [["Resinas SAS", 4500], ["Plásticos Ltda", 4800]]);
    ok("La lista de precios por proveedor queda ordenada del más barato al más caro");

    // ── Requisición: quien pide no aprueba ──
    const rq = await createRequisition(R, { area: "Inyección", warehouseId: wh.id, suggestedSupplier: "Resinas SAS", lines: [{ productId: resin.id, description: "Polipropileno", quantity: 100, unitPrice: 5200 }, { productId: box.id, description: "Caja", quantity: 20, unitPrice: 900 }] });
    await rejects(createRequisition(R, { lines: [{ productId: box.id, description: "Caja", quantity: 2.5 }] }), /entera|enteras|enteros/i, "Las cajas (UND) se piden en cantidades enteras");
    const wfR = (await getWorkflow(O.db, "requisition"))!;
    const tr = (from: string, to: string) => wfR.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id;
    await executeTransition(R, "requisition", rq.id, tr("draft", "submitted"));
    await rejects(updateRequisition(R, rq.id, { lines: [{ description: "Otra", quantity: 1 }] }), /no se han enviado a aprobación/, "La requisición enviada ya no se edita");
    await rejects(executeTransition(R, "requisition", rq.id, tr("submitted", "approved")), /Permiso requerido/, "Quien pide la requisición no la aprueba sin permiso de aprobar");
    await rejects(executeTransition(B, "requisition", rq.id, tr("submitted", "approved")), /Permiso requerido/, "Un comprador sin purchasing.approve no aprueba requisiciones");
    await rejects(rfqFromRequisition(B, rq.id, sup.id), /debe estar aprobada/, "Una requisición sin aprobar no se convierte en solicitud");
    await executeTransition(G, "requisition", rq.id, tr("submitted", "approved"));
    ok("Gerencia (purchasing.approve) aprueba la requisición");
    const own = await createRequisition(G, { area: "Gerencia", warehouseId: wh.id, lines: [{ productId: box.id, description: "Caja", quantity: 5 }] });
    await executeTransition(O, "requisition", own.id, tr("draft", "submitted"));
    await rejects(executeTransition(G, "requisition", own.id, tr("submitted", "approved")), /tu propia requisición/, "Gerencia no aprueba su propia requisición si otra persona puede");
    await executeTransition(O, "requisition", own.id, tr("submitted", "approved"));
    ok("La requisición propia la aprueba otra persona (aquí, el propietario)");

    // ── Requisición → SdC con el precio pactado ──
    const rfq = await rfqFromRequisition(B, rq.id, sup.id);
    await rejects(rfqFromRequisition(B, rq.id, sup2.id), /debe estar aprobada|ya generó/, "La misma requisición no genera dos solicitudes");
    const rfqLines = await O.db.purchaseOrderLine.findMany({ where: { purchaseOrderId: rfq.id }, orderBy: { description: "asc" } });
    assert.deepEqual(rfqLines.map((l) => [l.description, num(l.unitPrice), num(l.taxRate)]), [["Caja", 1000, 5], ["Polipropileno", 4500, 19]]);
    ok("La SdC usa el precio pactado con el proveedor y el IVA de cada producto");
    assert.equal((await O.db.requisition.findUniqueOrThrow({ where: { id: rq.id } })).status, "ordered");

    // ── Totales con IVA mixto ──
    const rfqRow = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id } });
    assert.equal(num(rfqRow.subtotal), 470000); // 100×4.500 + 20×1.000
    assert.equal(num(rfqRow.tax), 86500); // 450.000×19% + 20.000×5%
    assert.equal(num(rfqRow.total), 556500);
    ok("Totales: subtotal 470.000, IVA 86.500 (19 % y 5 %), total 556.500");
    const odd = await createPurchaseOrder(B, { supplierId: sup2.id, warehouseId: wh.id, lines: [{ description: "a", quantity: 3, unitPrice: 0.1, taxRate: 19 }, { description: "b", quantity: 1, unitPrice: 0.2, taxRate: 19 }] });
    const oddRow = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: odd.id } });
    assert.equal(num(oddRow.subtotal), 0.5); assert.equal(num(oddRow.total), num(oddRow.subtotal) + num(oddRow.tax));
    ok("Los totales con decimales cuadran: total = subtotal + impuestos");
    await rejects(createPurchaseOrder(B, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: box.id, description: "Caja", quantity: 1.5, unitPrice: 1 }] }), /entera|enteras|enteros/i, "La OC no acepta media caja");
    await rejects(createPurchaseOrder(B, { supplierId: sup.id, warehouseId: wh.id, lines: [] }), /al menos una línea/, "La OC necesita al menos una línea");
    await rejects(createPurchaseOrder(B, { supplierId: sup.id, warehouseId: wh.id, lines: [{ description: "x", quantity: 1, unitPrice: -5 }] }), /Precio inválido/, "La OC no acepta precios negativos");

    // ── Editar la solicitud y confirmar con aprobación por monto ──
    await updatePurchaseOrder(B, rfq.id, {
      supplierId: sup.id, warehouseId: guarded.id, expectedAt: "2026-12-20",
      lines: [{ productId: resin.id, description: "Polipropileno", quantity: 500, unitPrice: 4500, taxRate: 19 }, { productId: box.id, description: "Caja", quantity: 20, unitPrice: 1000, taxRate: 5 }],
    });
    const edited = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id } });
    assert.equal(num(edited.total), 2_698_500); // 2.250.000 + 427.500 + 20.000 + 1.000
    assert.equal(edited.requisitionId, rq.id, "editar no pierde el vínculo con la requisición");
    ok("La solicitud se edita antes de confirmar (bodega, fecha, cantidades) y recalcula el total");
    const wfP = (await getWorkflow(O.db, "purchase_order"))!;
    const tp = (from: string, to: string) => wfP.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id;
    await rejects(executeTransition(V, "purchase_order", rfq.id, tp("draft", "purchase")), /Permiso requerido/, "Solo lectura no confirma órdenes");
    const r1 = await executeTransition(B, "purchase_order", rfq.id, tp("draft", "purchase"));
    assert.equal(r1.pendingApproval, true);
    assert.equal((await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id } })).status, "to_approve");
    ok("Una OC sobre el tope (2.000.000) queda por aprobar");
    await rejects(updatePurchaseOrder(B, rfq.id, { supplierId: sup.id, warehouseId: wh.id, lines: [{ description: "x", quantity: 1, unitPrice: 1 }] }), /no se han confirmado/, "Una OC por aprobar no se edita");
    const ap = await O.db.approval.findFirstOrThrow({ where: { entityType: "purchase_order", entityId: rfq.id, status: "PENDING" } });
    await rejects(decideApproval(B, ap.id, true), /Solo Gerencia/, "El comprador no aprueba su propia OC");
    await decideApproval(G, ap.id, true);
    const confirmed = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id } });
    assert.equal(confirmed.status, "purchase"); assert.ok(confirmed.confirmedAt);
    ok("Gerencia aprueba: la OC queda confirmada");
    const receipt = await O.db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: rfq.id, status: { notIn: ["done", "canceled"] } }, include: { lines: true } });
    assert.equal(receipt.lines.length, 2);
    ok("Al aprobar se genera la recepción de lo pedido");
    await rejects(updatePurchaseOrder(B, rfq.id, { supplierId: sup.id, warehouseId: wh.id, lines: [{ description: "x", quantity: 1, unitPrice: 1 }] }), /no se han confirmado/, "Una OC confirmada no se edita");
    assert.equal((await createReceipt(B, rfq.id))?.id, receipt.id, "no duplica la recepción");
    ok("Generar recepción dos veces devuelve la misma");

    // ── Recepción parcial en bodega con responsable ──
    const resinLine = receipt.lines.find((l) => l.productId === resin.id)!, boxLine = receipt.lines.find((l) => l.productId === box.id)!;
    await rejects(validateTransfer(B, receipt.id, { [resinLine.id]: 200, [boxLine.id]: 0 }), /Solo Kevin puede recibir/, "Solo el responsable de la bodega confirma la recepción de compra");
    const v1 = await validateTransfer(K, receipt.id, { [resinLine.id]: 200, [boxLine.id]: 0 });
    assert.ok(v1.backorderId, "lo pendiente queda en un backorder");
    let po = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id }, include: { lines: true } });
    assert.equal(po.receiptStatus, "partial");
    assert.equal(num(po.lines.find((l) => l.productId === resin.id)!.receivedQty), 200);
    assert.equal(await qtyAt(O, resin.id, guarded.stockLocationId!), 200);
    ok("Recepción parcial: 200 de 500 kg, backorder con el resto");
    await rejects(validateTransfer(K, v1.backorderId!, { [(await O.db.transferLine.findFirstOrThrow({ where: { transferId: v1.backorderId!, productId: box.id } })).id]: 0.5 }), /entera|enteras|enteros/i, "No se recibe media caja");

    // ── Factura de proveedor: solo lo recibido, sin facturar dos veces ──
    assert.equal(await pendingToBill(O, po.lines), 200);
    const bill1 = await billFromPurchaseOrder(B, rfq.id, "FV-100");
    assert.equal(num(bill1.subtotal), 900_000); // 200 × 4.500
    await rejects(billFromPurchaseOrder(B, rfq.id, "FV-101"), /No hay cantidades recibidas pendientes/, "No se factura otra vez lo ya facturado");
    po = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id }, include: { lines: true } });
    assert.equal(po.billStatus, "partial");
    ok("La factura del proveedor cobra solo lo recibido (200 kg = 900.000 + IVA)");

    // ── Recibir el resto ──
    const bo = await O.db.transfer.findUniqueOrThrow({ where: { id: v1.backorderId! }, include: { lines: true } });
    await validateTransfer(K, bo.id);
    po = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id }, include: { lines: true } });
    assert.equal(po.status, "received"); assert.equal(po.receiptStatus, "full");
    assert.equal((await O.db.requisition.findUniqueOrThrow({ where: { id: rq.id } })).status, "received");
    ok("Al recibir todo, la OC y la requisición quedan recibidas");
    await rejects(billFromPurchaseOrder(B, rfq.id, "fv-100"), /ya está registrada/, "La misma factura del proveedor no se registra dos veces");
    await billFromPurchaseOrder(B, rfq.id, "FV-102");
    po = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id }, include: { lines: true } });
    assert.equal(po.billStatus, "billed");
    assert.ok(po.lines.every((l) => num(l.billedQty) === num(l.quantity)));
    ok("Segunda factura: lo restante; la OC queda facturada completa");

    // ── Devolución al proveedor ──
    await rejects(returnToSupplier(K, rfq.id, { [po.lines[0].id]: 1 }, ""), /motivo/, "La devolución pide motivo");
    await rejects(returnToSupplier(K, rfq.id, { [resinLine.sourceLineId!]: 9999 }, "Dañado"), /solo se han recibido/, "No se devuelve más de lo recibido");
    await rejects(returnToSupplier(B, rfq.id, { [resinLine.sourceLineId!]: 10 }, "Dañado"), /Solo Kevin puede despachar/, "La devolución desde la bodega con responsable la hace su responsable");
    po = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id }, include: { lines: true } });
    assert.equal(num(po.lines.find((l) => l.productId === resin.id)!.receivedQty), 500, "si la devolución falla, lo recibido no cambia");
    const ret = await returnToSupplier(K, rfq.id, { [resinLine.sourceLineId!]: 10 }, "Llegó húmedo");
    assert.equal(ret.overbilled, true);
    po = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id }, include: { lines: true } });
    assert.equal(po.status, "purchase"); assert.equal(po.receiptStatus, "partial");
    assert.equal(await qtyAt(O, resin.id, guarded.stockLocationId!), 490);
    ok("Devolución de 10 kg: sale del inventario, la OC vuelve a quedar pendiente y avisa que ya estaba facturada");
    const closed = await closePurchaseOrder(B, rfq.id, "El proveedor da nota crédito");
    assert.equal(closed, "closed");
    po = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id }, include: { lines: true } });
    assert.equal(po.status, "received");
    ok("Se cierra lo pendiente después de la devolución");

    // ── Cancelar una OC sin recibir: la requisición vuelve a quedar aprobada ──
    const rq2 = await createRequisition(R, { warehouseId: wh.id, lines: [{ productId: box.id, description: "Caja", quantity: 10, unitPrice: 0 }] });
    await executeTransition(R, "requisition", rq2.id, tr("draft", "submitted"));
    await executeTransition(G, "requisition", rq2.id, tr("submitted", "approved"));
    const po2 = await rfqFromRequisition(B, rq2.id, sup2.id);
    assert.equal(num((await O.db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po2.id } })).unitPrice), 1000, "sin precio pactado usa el costo del producto");
    await executeTransition(B, "purchase_order", po2.id, tp("draft", "purchase"));
    assert.equal((await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: po2.id } })).status, "purchase");
    assert.equal(await closePurchaseOrder(B, po2.id, "Sin existencias"), "canceled");
    assert.equal((await O.db.requisition.findUniqueOrThrow({ where: { id: rq2.id } })).status, "approved");
    assert.equal(await O.db.transfer.count({ where: { sourceType: "purchase_order", sourceId: po2.id, status: { notIn: ["done", "canceled"] } } }), 0);
    ok("OC sin recibir se cancela, su recepción se anula y la requisición vuelve a aprobada");
    // Una compra cancelada que vuelve a borrador sigue siendo la compra de la requisición
    await executeTransition(B, "purchase_order", po2.id, tp("canceled", "draft"));
    // Al reabrirla, la requisición vuelve a «pedida» (para cerrarse al recibir): ya no está aprobada para pedirla otra vez
    assert.equal((await O.db.requisition.findUniqueOrThrow({ where: { id: rq2.id } })).status, "ordered");
    await rejects(rfqFromRequisition(B, rq2.id, sup.id), /ya tiene la compra|debe estar aprobada/, "Reabrir la compra cancelada impide pedir la misma requisición dos veces");
    // Un combo no se compra (no tiene recepción propia)
    const combo = await createProduct(O, { sku: "CB", name: "Combo regalo", kind: "COMBO", cost: 1 });
    await rejects(createPurchaseOrder(B, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: combo.id, description: "Combo", quantity: 1, unitPrice: 1 }] }), /es un combo/, "Un combo no entra en una compra: se compran sus componentes");
    await rejects(createPurchaseOrder(B, { supplierId: sup.id, warehouseId: wh.id, requisitionId: "no-existe", lines: [{ description: "x", quantity: 1, unitPrice: 1 }] }), /requisición no existe/, "No se liga una compra a una requisición inexistente");
    // Precio aprendido al confirmar
    assert.equal(num((await O.db.supplierPrice.findFirstOrThrow({ where: { supplierId: sup2.id, productId: box.id } })).price), 1000);
    ok("Al confirmar la OC, el precio queda en la lista del proveedor");

    // ── Servicios: sin recepción, se cierra al facturar ──
    const svc = await createPurchaseOrder(B, { supplierId: sup2.id, warehouseId: wh.id, lines: [{ productId: freight.id, description: "Flete", quantity: 1, unitPrice: 300000, taxRate: 0 }] });
    await executeTransition(B, "purchase_order", svc.id, tp("draft", "purchase"));
    assert.equal(await O.db.transfer.count({ where: { sourceType: "purchase_order", sourceId: svc.id } }), 0);
    await billFromPurchaseOrder(B, svc.id, "FV-SVC-1");
    assert.equal((await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: svc.id } })).status, "received");
    ok("OC de servicio: no genera recepción y queda cerrada al facturarla");

    // ── Reabastecimiento hacia compras ──
    const r1a = await addToReplenishmentRfq(O, { supplierId: sup.id, warehouseId: wh.id, productId: resin.id, description: "Polipropileno", quantity: 10, unitPrice: 5000, taxRate: 19 });
    const r1b = await addToReplenishmentRfq(O, { supplierId: sup.id, warehouseId: wh.id, productId: resin.id, description: "Polipropileno", quantity: 5, unitPrice: 5000, taxRate: 19 });
    assert.equal(r1a.id, r1b.id);
    const rl = await O.db.purchaseOrderLine.findMany({ where: { purchaseOrderId: r1a.id } });
    assert.equal(rl.length, 1); assert.equal(num(rl[0].unitPrice), 4500);
    assert.equal(num(rl[0].quantity), 55, "10 kg suben a la compra mínima (50) y luego se suman 5");
    const rpo = await O.db.purchaseOrder.findUniqueOrThrow({ where: { id: r1a.id } });
    assert.equal(num(rpo.subtotal), 247500);
    ok("El reabastecimiento agrupa en una SdC por proveedor, con su precio pactado y su compra mínima");
    const r2 = await addToReplenishmentRfq(O, { supplierId: sup2.id, warehouseId: wh.id, productId: box.id, description: "Caja", quantity: 2.2, unitPrice: 1000, taxRate: 5 });
    assert.equal(num((await O.db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: r2.id } })).quantity), 3);
    ok("Lo que no se fracciona se pide completo (2,2 cajas → 3)");

    // ── Indicadores del proveedor ──
    const st = (await supplierStats(O, [sup.id], { invoicing: true })).get(sup.id)!;
    assert.equal(st.orders12m, 1);
    assert.ok(st.payable > 0);
    ok("La ficha del proveedor muestra compras de 12 meses y saldo por pagar");

    console.log(`\n${n} comprobaciones OK`);
  } finally {
    await prisma.organization.deleteMany({ where: { slug: { in: SLUGS } } });
    await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
