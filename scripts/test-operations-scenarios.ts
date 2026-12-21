import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { applyStatus, executeTransition, getWorkflow } from "@/lib/core/workflow";
import { applyTemplate, ensureBaseRoles } from "@/lib/templates/apply";
import { createProduct } from "@/lib/apps/inventory";
import { billFromPurchaseOrder } from "@/lib/apps/invoicing";
import { addStop, assignableOrders, createRoute, deleteRoute, raiseStop, removeStop, saveVehicle, setRouteStatus, setStopStatus } from "@/lib/apps/logistics";
import { cancelMaintenanceOrder, completeMaintenanceOrder, createEquipment, createMaintenanceOrder, createPart, openMoldRepair, planMaintenanceOrder, setEquipmentStatus, startMaintenanceOrder, consumePart } from "@/lib/apps/maintenance";
import { archiveBom, buyShortages, closeProduction, createBom, createProduction, materialsPlan, produce, unbuild, workOrderAction } from "@/lib/apps/manufacturing";
import { addDaysKey, dayKey, shift, todayKey } from "@/lib/apps/ops-shared";
import { createMold, mountMold, setMoldStatus, unmountMold } from "@/lib/apps/plant";
import { closePurchaseOrder, createPurchaseOrder, createReceipt, createRequisition, returnToSupplier, rfqFromRequisition, updatePurchaseOrder, updateRequisition } from "@/lib/apps/purchasing";
import { createQuote } from "@/lib/apps/sales";
import { qtyAt, validateTransfer } from "@/lib/apps/stock";

/** Operaciones: compras, manufactura, mantenimiento y logística con lo que sale mal a diario en una empresa grande. */
const SLUG = "test-ops", MAIL = "test-ops@x.co";
const n = (v: unknown) => Number(v ?? 0);
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => { assert.match(e.message, re); return true; });
const wins = async (ps: Promise<unknown>[]) => (await Promise.allSettled(ps)).filter((r) => r.status === "fulfilled").length;

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Operaciones de prueba", status: "ACTIVE" } });
  const u = await prisma.user.upsert({ where: { email: MAIL }, update: {}, create: { email: MAIL, name: "Operaciones", passwordHash: "x" } });
  const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: u.id };
  await ensureBaseRoles(base);
  const role = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
  await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
  const ctx = { ...base, user: { ...u, isPlatformAdmin: false }, role, can: () => true, restricted: () => false, hasModule: () => true } as unknown as OrgContext;
  await applyTemplate(ctx, "manufacturing");
  const db = ctx.db;
  const wh = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });
  const at = (productId: string) => qtyAt(ctx, productId, wh.stockLocationId!);
  const go = async (type: string, id: string, from: string, to: string) => executeTransition(ctx, type, id, (await getWorkflow(db, type))!.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id);
  const A = await db.supplier.create({ data: { organizationId: o.id, name: "Aceros" } });
  const B = await db.supplier.create({ data: { organizationId: o.id, name: "Básculas" } });
  const product = (sku: string, extra: object = {}) => createProduct(ctx, { sku, name: sku, cost: 100, price: 300, ...extra });
  const receipt = (poId: string) => db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: poId, status: { notIn: ["done", "canceled"] } }, include: { lines: true } });
  const order = (id: string) => db.purchaseOrder.findUniqueOrThrow({ where: { id }, include: { lines: true } });

  // 1. Requisición → compra
  const steel = await product("LAMINA"), bolt = await product("TORNILLO"), freight = await product("FLETE", { kind: "SERVICE" });
  const rq = await createRequisition(ctx, { warehouseId: wh.id, lines: [{ productId: steel.id, description: "Lámina", quantity: 10 }] });
  await go("requisition", rq.id, "draft", "submitted");
  await fails(updateRequisition(ctx, rq.id, { lines: [{ description: "x", quantity: 1 }] }), /no se han enviado/);
  await go("requisition", rq.id, "submitted", "rejected");
  await go("requisition", rq.id, "rejected", "draft");
  await updateRequisition(ctx, rq.id, { warehouseId: wh.id, lines: [{ productId: steel.id, description: "Lámina", quantity: 8 }] });
  await go("requisition", rq.id, "draft", "submitted");
  await go("requisition", rq.id, "submitted", "approved");
  assert.equal(await wins([rfqFromRequisition(ctx, rq.id, A.id), rfqFromRequisition(ctx, rq.id, A.id)]), 1);
  const first = await db.purchaseOrder.findFirstOrThrow({ where: { requisitionId: rq.id } });
  await go("purchase_order", first.id, "draft", "canceled");
  assert.equal((await db.requisition.findUniqueOrThrow({ where: { id: rq.id } })).status, "approved");
  const po = await rfqFromRequisition(ctx, rq.id, B.id);
  console.log("1. requisición: corregir tras rechazo, sin duplicar por doble clic y de vuelta a aprobada si se cancela la compra: ok");

  // 2. Cotización editada, recepción parcial, devolución y cierre
  await updatePurchaseOrder(ctx, po.id, { supplierId: B.id, warehouseId: wh.id, expectedAt: "2027-01-15", lines: [{ productId: steel.id, description: "Lámina", quantity: 8, unitPrice: 120, taxRate: 19 }, { productId: bolt.id, description: "Tornillo", quantity: 100, unitPrice: 2, taxRate: 19 }] });
  assert.equal(n((await order(po.id)).total), Math.round((960 + 200) * 1.19 * 100) / 100);
  await fails(updatePurchaseOrder(ctx, po.id, { supplierId: B.id, warehouseId: wh.id, expectedAt: "2027-02-31", lines: [{ description: "x", quantity: 1, unitPrice: 1 }] }), /fecha/);
  await fails(createReceipt(ctx, po.id), /confirmadas/);
  await go("purchase_order", po.id, "draft", "purchase");
  await Promise.allSettled([createReceipt(ctx, po.id), createReceipt(ctx, po.id)]);
  assert.equal(await db.transfer.count({ where: { sourceType: "purchase_order", sourceId: po.id, status: { notIn: ["done", "canceled"] } } }), 1);
  await fails(updatePurchaseOrder(ctx, po.id, { supplierId: B.id, warehouseId: wh.id, lines: [{ description: "x", quantity: 1, unitPrice: 1 }] }), /confirmado/);
  const rec = await receipt(po.id);
  await validateTransfer(ctx, rec.id, Object.fromEntries(rec.lines.map((l) => [l.id, l.productId === steel.id ? 8 : 60])));
  const steelLine = (await order(po.id)).lines.find((l) => l.productId === steel.id)!;
  await fails(returnToSupplier(ctx, po.id, { [steelLine.id]: 9 }, "Oxidada"), /solo se han recibido 8/);
  assert.equal(await wins([returnToSupplier(ctx, po.id, { [steelLine.id]: 5 }, "Oxidada"), returnToSupplier(ctx, po.id, { [steelLine.id]: 5 }, "Oxidada")]), 1);
  assert.equal(await at(steel.id), 3);
  await billFromPurchaseOrder(ctx, po.id, "FV-100");
  assert.equal(await closePurchaseOrder(ctx, po.id, "No hay más existencias"), "closed");
  const closed = await order(po.id);
  assert.deepEqual([closed.status, closed.receiptStatus, closed.billStatus, ...closed.lines.map((l) => n(l.quantity)).sort((a, b) => a - b)], ["received", "full", "billed", 3, 60]);
  assert.equal(await db.transfer.count({ where: { sourceId: po.id, status: { notIn: ["done", "canceled"] } } }), 0);
  assert.equal((await db.requisition.findUniqueOrThrow({ where: { id: rq.id } })).status, "received");
  console.log("2. cotización editada, recepción única, parcial, devolución al proveedor y cierre por lo recibido: ok");

  // 3. Servicios, factura repetida y orden cancelada
  const svc = await createPurchaseOrder(ctx, { supplierId: B.id, warehouseId: wh.id, lines: [{ productId: freight.id, description: "Flete", quantity: 1, unitPrice: 500 }] });
  await go("purchase_order", svc.id, "draft", "purchase");
  await fails(billFromPurchaseOrder(ctx, svc.id, " fv-100 "), /ya está registrada/);
  await billFromPurchaseOrder(ctx, svc.id, "FV-101");
  assert.equal((await order(svc.id)).status, "received");
  const dead = await createPurchaseOrder(ctx, { supplierId: A.id, warehouseId: wh.id, lines: [{ productId: bolt.id, description: "Tornillo", quantity: 5, unitPrice: 2 }] });
  await go("purchase_order", dead.id, "draft", "purchase");
  await fails(closePurchaseOrder(ctx, dead.id, " "), /por qué/);
  assert.equal(await closePurchaseOrder(ctx, dead.id, "Proveedor quebró"), "canceled");
  assert.equal(await db.transfer.count({ where: { sourceId: dead.id, status: { not: "canceled" } } }), 0);
  console.log("3. compra de servicios, factura del proveedor repetida y orden confirmada que se cancela: ok");

  // 4. Listas de materiales
  const resin = await product("RESINA", { stock: 10 }), part = await product("PIEZA"), box = await product("CAJA");
  const wc = await db.workCenter.create({ data: { organizationId: o.id, code: "INY1", name: "Inyectora", kind: "MACHINE" } });
  const v1 = await createBom(ctx, { productId: part.id, lines: [{ componentId: resin.id, quantity: 0.2 }, { componentId: resin.id, quantity: 0.133 }], operations: [{ workCenterId: wc.id, name: "Inyectar", durationMinutes: 10 }] });
  assert.equal(await db.bomLine.count({ where: { bomId: v1.id } }), 1);
  await createBom(ctx, { productId: box.id, lines: [{ componentId: part.id, quantity: 2 }] });
  await fails(createBom(ctx, { productId: part.id, lines: [{ componentId: box.id, quantity: 1 }] }), /circular/);
  await fails(createBom(ctx, { productId: box.id, lines: [{ componentId: freight.id, quantity: 1 }] }), /inventario/);
  const v2 = await createBom(ctx, { productId: part.id, lines: [{ componentId: resin.id, quantity: 0.333 }], operations: [{ workCenterId: wc.id, name: "Inyectar", durationMinutes: 10 }] });
  assert.deepEqual((await db.bom.findMany({ where: { productId: part.id, active: true } })).map((b) => b.id), [v2.id]);
  await fails(createProduction(ctx, { productId: box.id, quantity: 1, bomId: v2.id }), /lista de materiales/);
  console.log("4. listas: componentes repetidos, circulares, servicios y versión vigente única: ok");

  // 5. Producción
  const mo = await createProduction(ctx, { productId: part.id, quantity: 7, warehouseId: wh.id });
  const wo = await db.workOrder.findFirstOrThrow({ where: { productionId: mo.id } });
  await fails(workOrderAction(ctx, wo.id, "start"), /no está en curso/);
  await go("production", mo.id, "draft", "confirmed");
  await fails(produce(ctx, mo.id, 8), /faltan 7/);
  assert.equal(await wins([produce(ctx, mo.id, 3), produce(ctx, mo.id, 3)]), 1);
  assert.equal(await at(part.id), 3);
  await workOrderAction(ctx, wo.id, "start");
  await workOrderAction(ctx, wo.id, "finish");
  await fails(workOrderAction(ctx, wo.id, "start"), /cambió de estado/);
  for (const q of [1, 1, 1, 1]) await produce(ctx, mo.id, q);
  const done = await db.productionOrder.findUniqueOrThrow({ where: { id: mo.id }, include: { components: true } });
  assert.deepEqual([done.status, n(done.components[0].consumed), n(done.components[0].required)], ["done", 2.331, 2.331]);
  assert.equal(await at(resin.id), 7.669);
  assert.equal(await wins([unbuild(ctx, mo.id, 4), unbuild(ctx, mo.id, 4)]), 1);
  assert.equal(await at(part.id), 3);
  // Sin material: no queda nada a medias
  const big = await createProduction(ctx, { productId: part.id, quantity: 1000, warehouseId: wh.id });
  await go("production", big.id, "draft", "confirmed");
  const before = await at(resin.id);
  await fails(produce(ctx, big.id), /insuficiente/i);
  assert.deepEqual([n((await db.productionOrder.findUniqueOrThrow({ where: { id: big.id } })).producedQty), await at(resin.id)], [0, before]);
  await produce(ctx, big.id, 2);
  assert.equal((await closeProduction(ctx, big.id, "Cliente redujo el pedido")).made, 2);
  assert.equal((await db.productionOrder.findUniqueOrThrow({ where: { id: big.id } })).status, "done");
  console.log("5. producción: doble clic, excedente, redondeo exacto, desarme, faltantes y cierre parcial: ok");

  // 6. Faltantes: lo que se fabrica va a producción y lo que se compra al mejor precio
  await db.supplierPrice.create({ data: { organizationId: o.id, productId: resin.id, supplierId: A.id, price: 80 } });
  const boxes = await createProduction(ctx, { productId: box.id, quantity: 50, warehouseId: wh.id });
  const out = await buyShortages(ctx, { canProduce: true });
  assert.ok(out.some((x) => /PIEZA.*producción OP/.test(x)), out.join(" | "));
  const out2 = await buyShortages(ctx, { canProduce: true });
  assert.ok(out2.some((x) => /RESINA.*OC/.test(x)), out2.join(" | "));
  const rfq = await db.purchaseOrder.findFirstOrThrow({ where: { supplierId: A.id, origin: "Reabastecimiento" }, include: { lines: true } });
  assert.equal(n(rfq.lines[0].unitPrice), 80);
  assert.equal((await materialsPlan(ctx)).filter((r) => r.shortage > 0).length, 0);
  await applyStatus(ctx, "production", boxes.id, "canceled", "prueba");
  await archiveBom(ctx, v2.id);
  await fails(createProduction(ctx, { productId: part.id, quantity: 1 }), /lista de materiales/);
  console.log("6. planificación: subensambles a producción, compra al precio pactado y sin pedir dos veces: ok");

  // 7. Moldes y mantenimiento
  const mold = await createMold(ctx, { code: "M1", name: "Tapa" }), mold2 = await createMold(ctx, { code: "M2", name: "Base" });
  assert.equal(await wins([mountMold(ctx, { workCenterId: wc.id, moldId: mold.id }), mountMold(ctx, { workCenterId: wc.id, moldId: mold2.id })]), 1);
  assert.equal(await db.mold.count({ where: { status: "IN_USE" } }), 1);
  await unmountMold(ctx, (await db.moldChange.findFirstOrThrow({ where: { finishedAt: null } })).id);
  await setMoldStatus(ctx, mold.id, "MAINTENANCE");
  const repair = await openMoldRepair(ctx, mold.id);
  assert.equal(await openMoldRepair(ctx, mold.id), null);
  await fails(setMoldStatus(ctx, mold.id, "AVAILABLE"), /reparación/);
  const SIG = "data:image/png;base64,AAAA", sign = { resolution: "Listo", signatureData: SIG, signedByName: "Jefe", executorSignatureData: SIG, executorName: "Técnico" };
  await startMaintenanceOrder(ctx, repair!.id);
  await completeMaintenanceOrder(ctx, repair!.id, sign);
  assert.equal((await db.mold.findUniqueOrThrow({ where: { id: mold.id } })).status, "AVAILABLE");
  const eq = await createEquipment(ctx, { name: "Prensa", code: "EQ1", type: "MACHINE" });
  const state = async () => (await db.equipment.findUniqueOrThrow({ where: { id: eq.id } })).status;
  const prev = await createMaintenanceOrder(ctx, { equipmentId: eq.id, type: "PREVENTIVE", priority: "LOW", description: "Cambio de aceite", scheduledAt: todayKey(), repeatDays: 90 });
  assert.equal(await state(), "OPERATIVE");
  const fix = await createMaintenanceOrder(ctx, { equipmentId: eq.id, type: "CORRECTIVE", priority: "HIGH", description: "Fuga" });
  assert.equal(await state(), "DOWN");
  await fails(planMaintenanceOrder(ctx, fix.id, { assignedToId: "nadie", priority: "HIGH" }), /persona activa/);
  const filter = await createPart(ctx, { name: "Filtro", code: "FIL", category: "Repuesto", stock: 2, minStock: 1 });
  await fails(consumePart(ctx, fix.id, filter.id, 1, wh.id), /Inicia el trabajo/);
  await startMaintenanceOrder(ctx, fix.id);
  await fails(setEquipmentStatus(ctx, eq.id, "OPERATIVE"), /en ejecución/);
  await fails(consumePart(ctx, fix.id, filter.id, 5, wh.id), /insuficiente/i);
  await consumePart(ctx, fix.id, filter.id, 1, wh.id);
  assert.equal(await at(filter.id), 1);
  await completeMaintenanceOrder(ctx, fix.id, sign);
  assert.equal(await state(), "OPERATIVE", "Un preventivo futuro no deja el equipo detenido");
  await startMaintenanceOrder(ctx, prev.id);
  await completeMaintenanceOrder(ctx, prev.id, sign);
  const next = await db.maintenanceOrder.findFirstOrThrow({ where: { equipmentId: eq.id, status: "PENDING" } });
  assert.deepEqual([dayKey(next.scheduledAt!), next.repeatDays, await state()], [addDaysKey(todayKey(), 90), 90, "OPERATIVE"]);
  await setEquipmentStatus(ctx, eq.id, "DOWN");
  await cancelMaintenanceOrder(ctx, next.id);
  assert.equal(await state(), "DOWN", "Cancelar un preventivo no revive un equipo dañado");
  assert.equal((shift("2026-12-01", "22:00", "06:00").endTime.getTime() - shift("2026-12-01", "22:00", "06:00").startTime.getTime()) / 3600_000, 8);
  assert.throws(() => shift("2026-12-01", "14:00", "08:00"));
  console.log("7. moldes, fallas, repuestos desde inventario, preventivo que se reprograma solo y turno nocturno: ok");

  // 8. Logística
  const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente", address: "Cl 1 # 2-3", city: "Bogotá" } });
  const good = await product("VENTA", { stock: 5 });
  const sale = async (quantity: number) => {
    const q = await createQuote(ctx, { customerId: cust.id, taxRate: 19, lines: [{ productId: good.id, description: "Venta", quantity, unitPrice: 300 }] });
    for (const [a, b] of [["draft", "sent"], ["sent", "approved"], ["approved", "converted"]]) await go("quote", q.id, a, b);
    return db.salesOrder.findFirstOrThrow({ where: { quoteId: q.id } });
  };
  const s1 = await sale(2), s2 = await sale(1), s3 = await sale(50);
  const driver = await db.driver.create({ data: { organizationId: o.id, fullName: "Conductor" } });
  const today = todayKey();
  const old = await saveVehicle(ctx, { plate: "OLD111", type: "CAMION", docs: { soatDue: addDaysKey(today, -1) } });
  const van = await saveVehicle(ctx, { plate: "VAN222", type: "CAMION", docs: { soatDue: today } });
  await fails(createRoute(ctx, { date: today, vehicleId: old.id, driverId: driver.id, salesOrderIds: [] }), /SOAT/);
  const route = await createRoute(ctx, { date: today, vehicleId: van.id, driverId: driver.id, salesOrderIds: [s1.id, s2.id] });
  await fails(createRoute(ctx, { date: today, vehicleId: van.id, driverId: driver.id, salesOrderIds: [s1.id] }), /otra ruta/);
  const extra = await addStop(ctx, route.id, { customerId: cust.id });
  await raiseStop(ctx, route.id, extra.id);
  const stops = () => db.deliveryStop.findMany({ where: { routeId: route.id }, orderBy: { position: "asc" } });
  assert.equal((await stops())[1].id, extra.id);
  await removeStop(ctx, route.id, extra.id);
  await setRouteStatus(ctx, route.id, "IN_PROGRESS");
  await fails(deleteRoute(ctx, route.id), /planeadas/);
  await fails(setRouteStatus(ctx, route.id, "DONE"), /Faltan 2 paradas/);
  const [p1, p2] = await stops();
  assert.equal(await wins([setStopStatus(ctx, route.id, p1.id, "DELIVERED"), setStopStatus(ctx, route.id, p1.id, "DELIVERED")]), 1);
  assert.deepEqual([(await db.salesOrder.findUniqueOrThrow({ where: { id: s1.id } })).deliveryStatus, await at(good.id)], ["full", 3]);
  await fails(setStopStatus(ctx, route.id, p2.id, "FAILED"), /por qué/);
  await setStopStatus(ctx, route.id, p2.id, "FAILED", "Cliente cerrado");
  await setRouteStatus(ctx, route.id, "DONE");
  await fails(removeStop(ctx, route.id, p2.id), /finalizada/);
  assert.deepEqual((await assignableOrders(ctx)).map((x) => x.id).sort(), [s2.id, s3.id].sort());
  const r2 = await createRoute(ctx, { date: today, vehicleId: van.id, driverId: driver.id, salesOrderIds: [s3.id] });
  const [p3] = await db.deliveryStop.findMany({ where: { routeId: r2.id } });
  assert.match((await setStopStatus(ctx, r2.id, p3.id, "DELIVERED")).warning ?? "", /Entrega registrada, pero el inventario no se descontó/);
  await setRouteStatus(ctx, r2.id, "DONE");
  assert.deepEqual((await assignableOrders(ctx)).map((x) => x.id), [s2.id]);
  console.log("8. rutas: documentos vencidos, pedido en dos rutas, entrega que descuenta inventario, no entregado que se reprograma: ok");

  await cleanup();
  console.log("Operaciones: todos los escenarios pasaron");
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
