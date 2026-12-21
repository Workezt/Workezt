import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { applyTemplate, ensureBaseRoles } from "@/lib/templates/apply";
import { createProduct } from "@/lib/apps/inventory";
import {
  cancelMaintenanceOrder, completeMaintenanceOrder, consumePart, createEquipment, createMaintenanceOrder, createPart, createQuote,
  movePart, setEquipmentStatus, startMaintenanceOrder, updateEquipment,
} from "@/lib/apps/maintenance";
import { addStop, assignableOrders, checklistFor, createCost, createRoute, saveChecklist, saveVehicle, setRouteStatus, setStopStatus } from "@/lib/apps/logistics";
import { createQuote as createSalesQuote } from "@/lib/apps/sales";
import { addDaysKey, dayKey, todayKey } from "@/lib/apps/ops-shared";
import { createWarehouse, qtyAt, updateWarehouse } from "@/lib/apps/stock";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";

/** Mantenimiento y logística: equipos, repuestos que salen del inventario una sola vez, preventivos, rutas y entregas. */
const SLUG = "test-mantlog", OTHER = "test-mantlog-otra";
const MAILS = ["jefe@test-mantlog.local", "tecnico@test-mantlog.local", "bodega@test-mantlog.local"];
const n = (v: unknown) => Number(v ?? 0);
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => { assert.match(e.message + JSON.stringify((e as { errors?: object }).errors ?? {}), re); return true; });
const sign = { resolution: "Listo", signatureData: "data:image/png;base64,AA", signedByName: "Recibe", executorSignatureData: "data:image/png;base64,AA", executorName: "Técnico" };

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: { in: [SLUG, OTHER] } } });
  await prisma.user.deleteMany({ where: { email: { in: MAILS } } });
}

async function main() {
  await cleanup();
  try {
    const o = await prisma.organization.create({ data: { slug: SLUG, name: "Mantenimiento y logística", status: "ACTIVE" } });
    const [boss, tech, keeper] = await Promise.all(MAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Jefe", "Técnico", "Bodeguero"][i], passwordHash: "x" } })));
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: boss.id };
    await ensureBaseRoles(base);
    const role = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    for (const u of [boss, tech, keeper]) await base.db.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
    const as = (id: string) => ({ ...base, actorId: id, user: { id, isPlatformAdmin: false }, role, can: () => true, restricted: () => false, hasModule: () => true }) as unknown as OrgContext;
    const ctx = as(boss.id), T = as(tech.id), K = as(keeper.id);
    const db = ctx.db;

    // 0. Sin almacenes: un repuesto con existencia inicial no se crea a medias
    await fails(createPart(ctx, { name: "Correa", code: "COR", category: "Repuesto", stock: 3, minStock: 1 }), /almacén/);
    assert.equal(await db.product.count({ where: { sku: "COR" } }), 0, "no debe quedar el producto sin su existencia");
    await applyTemplate(ctx, "manufacturing");
    const wh = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });
    const at = (productId: string, w = wh) => qtyAt(ctx, productId, w.stockLocationId!);
    console.log("0. sin almacén no queda un repuesto creado sin existencia: ok");

    // 1. Equipos: crear, código único, editar, molde con un solo equipo
    const press = await createEquipment(ctx, { name: "Prensa", code: "eq1", type: "MACHINE", location: "Planta 1" });
    assert.equal(press.code, "EQ1");
    await fails(createEquipment(ctx, { name: "Otra", code: "EQ1", type: "MACHINE" }), /Ya existe un equipo con el código EQ1/);
    const lathe = await createEquipment(ctx, { name: "Torno", code: "EQ2", type: "MACHINE" });
    await fails(updateEquipment(ctx, lathe.id, { name: "Torno", code: "eq1", type: "MACHINE" }), /código EQ1/);
    const edited = await updateEquipment(ctx, press.id, { name: "Prensa hidráulica", code: "PH-1", type: "MACHINE", location: "" });
    assert.deepEqual([edited.name, edited.code, edited.location], ["Prensa hidráulica", "PH-1", null]);
    const mold = await db.mold.create({ data: { organizationId: o.id, code: "M1", name: "Molde 1" } });
    await updateEquipment(ctx, lathe.id, { name: "Torno", code: "EQ2", type: "MOLD", moldId: mold.id });
    await fails(createEquipment(ctx, { name: "Molde bis", code: "EQ3", type: "MOLD", moldId: mold.id }), /molde ya está vinculado/);
    await fails(updateEquipment(ctx, lathe.id, { name: "", code: "EQ2", type: "MACHINE" }), /obligatorios/);
    console.log("1. equipos: código único, edición y molde con un solo equipo: ok");

    // 2. Repuestos: cantidades enteras, código único, entradas y salidas, mínimo
    await fails(createPart(ctx, { name: "Filtro", code: "FIL", category: "Repuesto", stock: 2.5, minStock: 1 }), /enteras/);
    const filter = await createPart(ctx, { name: "Filtro", code: "fil", category: "Repuesto", stock: 4, minStock: 2 });
    assert.deepEqual([filter.sku, n(filter.minStock), await at(filter.id)], ["FIL", 2, 4]);
    await fails(createPart(ctx, { name: "Filtro 2", code: "FIL", category: "Repuesto", stock: 0, minStock: 0 }), /Ya existe un producto con el código FIL/);
    await fails(movePart(ctx, filter.id, 1.5), /entera/);
    await fails(movePart(ctx, filter.id, 0), /entera/);
    await fails(movePart(ctx, filter.id, -10), /suficientes/);
    await movePart(ctx, filter.id, 3);
    await movePart(ctx, filter.id, -2);
    assert.equal(await at(filter.id), 5);
    console.log("2. repuestos: enteros, código único, entradas y salidas: ok");

    // 3. Órdenes: correctiva detiene el equipo, repuestos descuentan una sola vez, costos y cierre
    const fix = await createMaintenanceOrder(ctx, { equipmentId: press.id, type: "CORRECTIVE", priority: "HIGH", description: "Fuga de aceite", assignedToId: tech.id });
    assert.equal((await db.equipment.findUniqueOrThrow({ where: { id: press.id } })).status, "DOWN");
    await fails(consumePart(T, fix.id, filter.id, 1, wh.id), /Inicia el trabajo/);
    await startMaintenanceOrder(T, fix.id);
    await fails(startMaintenanceOrder(T, fix.id), /ya cambió de estado/);
    await fails(consumePart(T, fix.id, filter.id, 1.5, wh.id), /entera/);
    const grease = await createProduct(ctx, { sku: "GRASA", name: "Grasa", unit: "KG", category: "Repuesto", cost: 1000, stock: 3 });
    await consumePart(T, fix.id, grease.id, 0.5, wh.id);
    assert.equal(await at(grease.id), 2.5, "lo que se pesa sí admite fracciones");
    await consumePart(T, fix.id, filter.id, 2, wh.id);
    assert.equal(await at(filter.id), 3);
    await fails(consumePart(T, fix.id, filter.id, 10, wh.id), /insuficiente/i);
    assert.equal(await at(filter.id), 3, "un consumo que falla no descuenta nada");
    assert.equal(await db.transfer.count({ where: { sourceType: "maintenance_order", sourceId: fix.id, status: "done" } }), 2);
    assert.equal(await db.transfer.count({ where: { sourceType: "maintenance_order", sourceId: fix.id, status: { notIn: ["done", "canceled"] } } }), 0, "no quedan despachos abiertos");
    await createQuote(ctx, { supplier: "Taller externo", description: "Rectificado", amount: 50000, maintenanceOrderId: fix.id });
    await fails(completeMaintenanceOrder(T, fix.id, { ...sign, downtimeMinutes: -5 }), /minutos enteros/);
    await fails(completeMaintenanceOrder(T, fix.id, { ...sign, signatureData: "" }), /recibe/);
    await completeMaintenanceOrder(T, fix.id, { ...sign, downtimeMinutes: 45 });
    await fails(completeMaintenanceOrder(T, fix.id, sign), /ya cambió de estado/);
    const done = await db.maintenanceOrder.findUniqueOrThrow({ where: { id: fix.id } });
    assert.deepEqual([done.status, done.downtimeMinutes, (await db.equipment.findUniqueOrThrow({ where: { id: press.id } })).status], ["DONE", 45, "OPERATIVE"]);
    assert.deepEqual([await at(filter.id), await at(grease.id)], [3, 2.5], "cerrar la orden no vuelve a descontar repuestos");
    await fails(consumePart(T, fix.id, filter.id, 1, wh.id), /Inicia el trabajo/);
    console.log("3. orden correctiva: repuestos una sola vez (enteros o por peso), firmas y equipo operativo: ok");

    // 4. Preventivo periódico: no detiene el equipo, al cerrar programa el siguiente; cancelar detiene la repetición
    const prev = await createMaintenanceOrder(ctx, { equipmentId: press.id, type: "PREVENTIVE", priority: "LOW", description: "Cambio de aceite", scheduledAt: todayKey(), repeatDays: 30, assignedToId: tech.id });
    await fails(createMaintenanceOrder(ctx, { equipmentId: press.id, type: "PREVENTIVE", priority: "LOW", description: "x", repeatDays: 0 }), /1 a 1.825/);
    assert.equal((await db.equipment.findUniqueOrThrow({ where: { id: press.id } })).status, "OPERATIVE");
    await startMaintenanceOrder(T, prev.id);
    assert.equal((await db.equipment.findUniqueOrThrow({ where: { id: press.id } })).status, "MAINTENANCE");
    await fails(setEquipmentStatus(ctx, press.id, "OPERATIVE"), /en ejecución/);
    await completeMaintenanceOrder(T, prev.id, sign);
    const next = await db.maintenanceOrder.findFirstOrThrow({ where: { equipmentId: press.id, status: "PENDING", type: "PREVENTIVE" } });
    assert.deepEqual([dayKey(next.scheduledAt!), next.repeatDays, next.assignedToId], [addDaysKey(todayKey(), 30), 30, tech.id]);
    await cancelMaintenanceOrder(ctx, next.id);
    assert.equal(await db.maintenanceOrder.count({ where: { equipmentId: press.id, status: "PENDING" } }), 0);
    console.log("4. preventivo periódico: se programa solo y cancelar detiene la repetición: ok");

    // 5. Bodega con responsable: solo el bodeguero mueve repuestos (y nada queda a medias)
    await updateWarehouse(ctx, wh.id, { name: wh.name, receiverIds: [keeper.id] });
    await fails(createPart(T, { name: "Rodamiento", code: "ROD", category: "Repuesto", stock: 2, minStock: 0 }), /Solo Bodeguero/);
    assert.equal(await db.product.count({ where: { sku: "ROD" } }), 0);
    await fails(movePart(T, filter.id, 1), /Solo Bodeguero/);
    const fix2 = await createMaintenanceOrder(ctx, { equipmentId: lathe.id, type: "CORRECTIVE", priority: "MEDIUM", description: "Ruido" });
    await startMaintenanceOrder(T, fix2.id);
    await fails(consumePart(T, fix2.id, filter.id, 1, wh.id), /Solo Bodeguero/);
    assert.equal(await at(filter.id), 3);
    await consumePart(K, fix2.id, filter.id, 1, wh.id);
    assert.equal(await at(filter.id), 2);
    await updateWarehouse(ctx, wh.id, { name: wh.name, receiverIds: [] });
    // Bodega archivada: no se descuenta de allí
    const old = await createWarehouse(ctx, { code: "VIE", name: "Vieja" });
    await db.warehouse.update({ where: { id: old.id }, data: { active: false } });
    await fails(consumePart(T, fix2.id, filter.id, 1, old.id), /archivada/);
    console.log("5. bodega con responsable y bodega archivada: ok");

    // 6. Logística: placas únicas, revisión pre-operacional, costos
    const driver = await db.driver.create({ data: { organizationId: o.id, fullName: "Conductor" } });
    const van = await saveVehicle(ctx, { plate: "abc123", type: "CAMION", docs: { soatDue: addDaysKey(todayKey(), 60), technicalReviewDue: addDaysKey(todayKey(), 60) } });
    await fails(saveVehicle(ctx, { plate: "ABC123", type: "CAMION", docs: {} }), /placa ABC123/);
    const moto = await saveVehicle(ctx, { plate: "XYZ99A", type: "MOTO", docs: {} });
    await fails(saveVehicle(ctx, { id: moto.id, plate: "ABC123", type: "MOTO", docs: {} }), /placa ABC123/);
    // Cada punto se marca a propósito: una revisión incompleta no se guarda
    await fails(saveChecklist(ctx, { vehicleId: van.id, driverId: driver.id, date: todayKey(), items: { aceite: "M", hack: "X" } }), /Falta marcar/);
    const all = (mark: string) => Object.fromEntries(checklistFor("CAMION").map((i) => [i.key, mark]));
    await saveChecklist(ctx, { vehicleId: van.id, driverId: driver.id, date: todayKey(), items: { ...all("NA"), aceite: "M", hack: "X" } });
    await saveChecklist(ctx, { vehicleId: van.id, driverId: driver.id, date: todayKey(), items: { ...all("NA"), aceite: "B" } });
    const checks = await db.vehicleChecklistEntry.findMany({ where: { vehicleId: van.id } });
    assert.equal(checks.length, 1, "una revisión por vehículo y día");
    assert.equal((checks[0].items as Record<string, string>).aceite, "B");
    await fails(createCost(ctx, { vehicleId: van.id, date: todayKey(), category: "FUEL", amount: 0 }), /Monto/);
    console.log("6. vehículos con placa única, revisión diaria única y costos válidos: ok");

    // 7. Rutas: pedido reprogramado no se entrega dos veces; vehículo vencido no sale ni registrando entregas
    const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente", address: "Cl 1 # 2-3", city: "Bogotá" } });
    const good = await createProduct(ctx, { sku: "VENTA", name: "Venta", cost: 100, price: 300, stock: 10 });
    const go = async (type: string, id: string, from: string, to: string) => executeTransition(ctx, type, id, (await getWorkflow(db, type))!.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id);
    const sale = async (quantity: number) => {
      const q = await createSalesQuote(ctx, { customerId: cust.id, taxRate: 19, lines: [{ productId: good.id, description: "Venta", quantity, unitPrice: 300 }] });
      for (const [a, b] of [["draft", "sent"], ["sent", "approved"], ["approved", "converted"]]) await go("quote", q.id, a, b);
      return db.salesOrder.findFirstOrThrow({ where: { quoteId: q.id } });
    };
    const s1 = await sale(2);
    const r1 = await createRoute(ctx, { date: todayKey(), vehicleId: van.id, driverId: driver.id, salesOrderIds: [s1.id] });
    const [st1] = await db.deliveryStop.findMany({ where: { routeId: r1.id } });
    await setStopStatus(ctx, r1.id, st1.id, "FAILED", "Cliente cerrado");
    assert.ok((await assignableOrders(ctx)).some((x) => x.id === s1.id), "el no entregado vuelve a la lista");
    const r2 = await createRoute(ctx, { date: todayKey(), vehicleId: van.id, driverId: driver.id, salesOrderIds: [s1.id] });
    await fails(setStopStatus(ctx, r1.id, st1.id, "DELIVERED"), new RegExp(`ruta ${r2.number}`));
    const [st2] = await db.deliveryStop.findMany({ where: { routeId: r2.id } });
    // El SOAT se vence después de planear la ruta: registrar la primera entrega no la saca a la calle
    await saveVehicle(ctx, { id: van.id, plate: "ABC123", type: "CAMION", docs: { soatDue: addDaysKey(todayKey(), -1), technicalReviewDue: addDaysKey(todayKey(), 60) } });
    await fails(setStopStatus(ctx, r2.id, st2.id, "DELIVERED"), /SOAT/);
    assert.equal((await db.deliveryStop.findUniqueOrThrow({ where: { id: st2.id } })).status, "PENDING");
    assert.equal((await db.deliveryRoute.findUniqueOrThrow({ where: { id: r2.id } })).status, "PLANNED");
    await fails(setRouteStatus(ctx, r2.id, "IN_PROGRESS"), /SOAT/);
    await saveVehicle(ctx, { id: van.id, plate: "ABC123", type: "CAMION", docs: { soatDue: addDaysKey(todayKey(), 60), technicalReviewDue: addDaysKey(todayKey(), 60) } });
    await setStopStatus(ctx, r2.id, st2.id, "DELIVERED");
    assert.deepEqual([(await db.salesOrder.findUniqueOrThrow({ where: { id: s1.id } })).deliveryStatus, await at(good.id)], ["full", 8], "la entrega descuenta inventario una vez");
    await fails(setStopStatus(ctx, r2.id, st2.id, "DELIVERED"), /ya se entregó/);
    await setRouteStatus(ctx, r1.id, "DONE");
    await setRouteStatus(ctx, r2.id, "DONE");
    await fails(addStop(ctx, r2.id, { customerId: cust.id }), /finalizada/);
    assert.equal(await at(good.id), 8);
    console.log("7. rutas: reprogramado no se entrega dos veces, vehículo vencido no sale, inventario una sola vez: ok");

    // 8. Otra empresa no ve ni toca nada de esta
    const o2 = await prisma.organization.create({ data: { slug: OTHER, name: "Otra", status: "ACTIVE" } });
    const X = { ...ctx, orgId: o2.id, db: tenantDb(o2.id) } as OrgContext;
    await assert.rejects(updateEquipment(X, press.id, { name: "Robada", code: "R", type: "MACHINE" }));
    await assert.rejects(createMaintenanceOrder(X, { equipmentId: press.id, type: "CORRECTIVE", priority: "LOW", description: "x" }));
    await assert.rejects(setStopStatus(X, r2.id, st2.id, "FAILED", "x"));
    await assert.rejects(saveVehicle(X, { id: van.id, plate: "ROB", type: "CAMION", docs: {} }));
    await assert.rejects(movePart(X, filter.id, 1));
    assert.deepEqual([await X.db.equipment.count(), await X.db.vehicle.count(), await X.db.deliveryRoute.count(), await X.db.maintenanceOrder.count()], [0, 0, 0, 0]);
    assert.equal((await db.equipment.findUniqueOrThrow({ where: { id: press.id } })).name, "Prensa hidráulica");
    console.log("8. aislamiento entre empresas: ok");

    console.log("Mantenimiento y logística: todos los escenarios pasaron");
  } finally {
    await cleanup();
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
