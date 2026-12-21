import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { applyTemplate, ensureBaseRoles } from "@/lib/templates/apply";
import { createProduct } from "@/lib/apps/inventory";
import { createQuote } from "@/lib/apps/sales";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import {
  addStop, checklistFor, costEfficiency, createCost, createIncident, createRoute, deleteTransportCost, docState, driverScope, logisticsExpiryAlerts,
  logisticsKpis, NO_ROUTES, resolveTransportIncident, saveChecklist, saveDriver, saveVehicle, setDriverActive, setRouteStatus, setStopStatus, setVehicleActive,
} from "@/lib/apps/logistics";
import { addDaysKey, civil, dayEnd, dayStart, todayKey } from "@/lib/apps/ops-shared";

/** Logística: alcance del conductor, doble despacho, entregas a medias, pedidos cancelados, vencimientos, fichas y costos. */
const SLUG = "test-ops-logistics";
const MAILS = ["jefe@test-ops-logistics.local", "planea@test-ops-logistics.local", "diego@test-ops-logistics.local", "dora@test-ops-logistics.local"];
let count = 0;
const ok = (m: string) => { count++; console.log(`✔ ${m}`); };
const fails = (p: Promise<unknown>, re: RegExp, why?: string) => assert.rejects(p, (e: Error) => { assert.match(e.message + JSON.stringify((e as { errors?: object }).errors ?? {}), re, why); return true; });
const wins = async (ps: Promise<unknown>[]) => (await Promise.allSettled(ps)).filter((r) => r.status === "fulfilled").length;

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: { in: MAILS } } });
}

async function main() {
  await cleanup();
  try {
    const org = await prisma.organization.create({ data: { slug: SLUG, name: "Logística de prueba", status: "ACTIVE" } });
    const [boss, planner, diego, dora] = await Promise.all(MAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Jefe", "Planeadora", "Diego", "Dora"][i], passwordHash: "x" } })));
    const base: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: boss.id };
    await ensureBaseRoles(base);
    const owner = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const logi = await base.db.role.create({ data: { organizationId: org.id, key: "LOGI", name: "Logística", permissions: ["logistics.read", "logistics.write"] } });
    await base.db.membership.create({ data: { organizationId: org.id, userId: boss.id, roleId: owner.id } });
    for (const u of [planner, diego, dora]) await base.db.membership.create({ data: { organizationId: org.id, userId: u.id, roleId: logi.id } });
    const as = (id: string, role: { id: string; key: string; name: string }) => ({ ...base, actorId: id, user: { id, isPlatformAdmin: false }, role, can: () => true, restricted: () => false, hasModule: () => true }) as unknown as OrgContext;
    const O = as(boss.id, owner), P = as(planner.id, logi), D = as(diego.id, logi), D2 = as(dora.id, logi);
    const db = O.db;
    await applyTemplate(O, "manufacturing");
    const today = todayKey();

    // ── 1. Fechas por días de Bogotá ──
    assert.equal(docState(civil(today), today)?.label, "Vence hoy");
    assert.equal(docState(civil(addDaysKey(today, -1)), today)?.label, "Vencido");
    assert.equal(docState(civil(addDaysKey(today, 1)), today)?.label, "Vence en 1 d");
    assert.equal(docState(civil(addDaysKey(today, 45)), today)?.label, "Vigente");
    // Un vencimiento guardado como medianoche UTC del día siguiente sigue siendo «mañana», no «hoy»
    assert.equal(docState(new Date(`${addDaysKey(today, 1)}T00:00:00.000Z`), today)?.label, "Vence en 1 d");
    ok("Vence hoy / vencido se cuentan por días de Bogotá");

    // ── 2. Fichas de vehículo y conductor ──
    await fails(saveVehicle(P, { plate: "TER001", type: "CAMION", docs: {}, details: { ownership: "TERCERO" } }), /propietario/);
    await fails(saveVehicle(P, { plate: "TER001", type: "CAMION", docs: {}, details: { modelYear: "1800" } }), /año del modelo/);
    const truck = await saveVehicle(P, {
      plate: "trk123", type: "CAMION", docs: { soatDue: addDaysKey(today, 5), technicalReviewDue: addDaysKey(today, 90) },
      details: { brand: "Chevrolet", line: "NHR", modelYear: "2022", capacityKg: "3500", capacityM3: "18.5", fuelType: "DIESEL", ownership: "TERCERO", ownerName: "Transportes S.A.S.", ownerDocument: "900123456", insurer: "Sura", policyNumber: "P-77", odometerKm: "12000", vin: "abc9" },
    });
    assert.deepEqual([truck.plate, truck.brand, truck.modelYear, Number(truck.capacityKg), Number(truck.capacityM3), truck.fuelType, truck.ownership, truck.ownerName, truck.policyNumber, truck.odometerKm, truck.vin],
      ["TRK123", "Chevrolet", 2022, 3500, 18.5, "DIESEL", "TERCERO", "Transportes S.A.S.", "P-77", 12000, "ABC9"]);
    const moto = await saveVehicle(P, { plate: "MOT12A", type: "MOTO", docs: {}, details: {} });
    assert.equal(moto.ownership, "PROPIO");
    ok("Ficha del vehículo: marca, capacidad, combustible, propiedad, seguro y kilometraje");

    const emp = await db.employee.create({ data: { organizationId: org.id, name: "Diego Pérez", documentNumber: "1010", phone: "300111", eps: "Sanitas", arl: "Sura", bloodType: "O+", emergencyContact: "Ana", emergencyPhone: "300222" } });
    const dr1 = await saveDriver(P, { fullName: "", employeeId: emp.id, licenseNumber: "L1", licenseCategory: "c2", licenseDue: addDaysKey(today, 300), userId: diego.id });
    assert.deepEqual([dr1.fullName, dr1.documentNumber, dr1.phone, dr1.eps, dr1.arl, dr1.bloodType, dr1.emergencyContact, dr1.emergencyPhone, dr1.licenseCategory, dr1.employeeId],
      ["Diego Pérez", "1010", "300111", "Sanitas", "Sura", "O+", "Ana", "300222", "C2", emp.id]);
    await fails(saveDriver(P, { fullName: "X", licenseCategory: "Z9" }), /Categoría de licencia/);
    const dr2 = await saveDriver(P, { fullName: "Dora", licenseCategory: "B1", licenseDue: addDaysKey(today, 200), userId: dora.id });
    const expired = await saveDriver(P, { fullName: "Ernesto", licenseCategory: "C3", licenseDue: addDaysKey(today, -1) });
    const motoDriver = await saveDriver(P, { fullName: "Mario", licenseCategory: "A2", licenseDue: addDaysKey(today, 10) });
    ok("Ficha del conductor: se completa con la ficha de Talento humano");

    // ── 3. Licencia al armar la ruta ──
    await fails(createRoute(P, { date: today, vehicleId: truck.id, driverId: expired.id, salesOrderIds: [] }), /licencia de conducción está vencida/);
    await fails(createRoute(P, { date: today, vehicleId: truck.id, driverId: dr2.id, salesOrderIds: [] }), /licencia B1 de Dora no sirve para camión/);
    await fails(createRoute(P, { date: today, vehicleId: moto.id, driverId: dr1.id, salesOrderIds: [] }), /no sirve para moto/);
    await createRoute(P, { date: today, vehicleId: moto.id, driverId: motoDriver.id, salesOrderIds: [] });
    ok("Licencia vencida o de otra categoría no sale a ruta");

    // ── 4. Alcance del conductor ──
    assert.equal(await driverScope(D), dr1.id);
    await fails(saveDriver(D, { id: dr1.id, fullName: "Diego jefe" }), /conductor/, "conductor no edita conductores");
    await fails(setDriverActive(D, dr2.id, false), /conductor/, "conductor no desactiva conductores");
    await fails(saveVehicle(D, { id: truck.id, plate: "TRK123", type: "CAMION", docs: {} }), /conductor/, "conductor no edita vehículos");
    await fails(setVehicleActive(D, truck.id, false), /conductor/, "conductor no desactiva vehículos");
    await fails(createCost(D, { vehicleId: truck.id, date: today, category: "COMBUSTIBLE", amount: 1000 }), /conductor/, "conductor no registra costos");
    const someCost = await createCost(P, { vehicleId: truck.id, date: today, category: "PEAJES", amount: 9000 });
    await fails(deleteTransportCost(D, someCost.id), /conductor/, "conductor no borra costos");
    const inc = await createIncident(D, { date: today, type: "Pinchazo", description: "Llanta trasera", driverId: dr2.id });
    assert.equal(inc.driverId, dr1.id, "el conductor reporta a su nombre");
    await fails(resolveTransportIncident(D, inc.id, "Cambiada"), /conductor/, "conductor no cierra novedades");
    await resolveTransportIncident(P, inc.id, "Cambiada");
    assert.equal((await db.driver.findUniqueOrThrow({ where: { id: dr2.id } })).active, true);
    assert.equal((await db.vehicle.findUniqueOrThrow({ where: { id: truck.id } })).active, true);
    ok("Un conductor no cambia conductores, vehículos, costos ni cierra novedades");

    const mineRoute = await createRoute(P, { date: today, vehicleId: truck.id, driverId: dr1.id, salesOrderIds: [] });
    const kpisDriver = await logisticsKpis(D, { gte: dayStart(today), lte: dayEnd(today) }, dr1.id);
    const kpisAll = await logisticsKpis(P, { gte: dayStart(today), lte: dayEnd(today) });
    assert.deepEqual([kpisDriver.rutasTotal, kpisDriver.costoTotal, kpisDriver.novedadesAbiertas], [1, 0, 0]);
    assert.deepEqual([kpisAll.rutasTotal, kpisAll.costoTotal], [2, 9000]);
    ok("Los indicadores del conductor cuentan solo sus rutas y no muestran costos");

    // Desactivado: sigue limitado y no ve ninguna ruta (antes volvía a ver todas)
    await setDriverActive(P, dr1.id, false);
    assert.equal(await driverScope(D), NO_ROUTES);
    assert.equal(await db.deliveryRoute.count({ where: { driverId: (await driverScope(D))! } }), 0);
    await fails(setRouteStatus(D, mineRoute.id, "IN_PROGRESS"), /no está asignada a ti/);
    await fails(createRoute(D, { date: today, vehicleId: truck.id, driverId: dr2.id, salesOrderIds: [] }), /conductor/);
    await fails(createIncident(D, { date: today, type: "x", description: "y" }), /inactiva/);
    await setDriverActive(P, dr1.id, true);
    ok("Un conductor desactivado no ve ninguna ruta ni recupera acceso a todo");

    // ── 5. Revisión pre-operacional ──
    const all = (mark: string) => Object.fromEntries(checklistFor("CAMION").map((i) => [i.key, mark]));
    await fails(saveChecklist(P, { vehicleId: truck.id, driverId: dr1.id, date: today, items: { aceite: "B" } }), /Falta marcar \d+ puntos/);
    await fails(saveChecklist(D, { vehicleId: truck.id, driverId: dr2.id, date: today, items: all("B") }), /tu propia revisión/);
    await setDriverActive(P, dr2.id, false);
    await fails(saveChecklist(P, { vehicleId: truck.id, driverId: dr2.id, date: today, items: all("B") }), /inactivo/);
    await setDriverActive(P, dr2.id, true);
    await saveChecklist(D, { vehicleId: truck.id, driverId: dr1.id, date: today, items: { ...all("B"), aceite: "M" } });
    assert.equal(((await db.vehicleChecklistEntry.findFirstOrThrow({ where: { vehicleId: truck.id } })).items as Record<string, string>).aceite, "M");
    ok("La revisión exige marcar cada punto y la firma un conductor activo");

    // ── 6. Pedidos: doble despacho, cancelado, entrega a medias ──
    const cust = await db.customer.create({ data: { organizationId: org.id, name: "Cliente", address: "Cl 1 # 2-3", city: "Bogotá" } });
    const good = await createProduct(O, { sku: "CAJA", name: "Caja", cost: 100, price: 300, stock: 5 });
    const go = async (type: string, id: string, from: string, to: string) => executeTransition(O, type, id, (await getWorkflow(db, type))!.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id);
    const sale = async (quantity: number) => {
      const q = await createQuote(O, { customerId: cust.id, taxRate: 19, lines: [{ productId: good.id, description: "Caja", quantity, unitPrice: 300 }] });
      for (const [a, b] of [["draft", "sent"], ["sent", "approved"], ["approved", "converted"]]) await go("quote", q.id, a, b);
      return db.salesOrder.findFirstOrThrow({ where: { quoteId: q.id } });
    };
    const s1 = await sale(1), s2 = await sale(1), big = await sale(50), canceled = await sale(1);
    const routeFor = () => createRoute(P, { date: today, vehicleId: truck.id, driverId: dr1.id, salesOrderIds: [s1.id] });
    assert.equal(await wins([routeFor(), routeFor(), routeFor()]), 1, "un pedido entra a una sola ruta aunque lo asignen a la vez");
    assert.equal(await db.deliveryStop.count({ where: { salesOrderId: s1.id } }), 1);
    const rA = await createRoute(P, { date: today, vehicleId: truck.id, driverId: dr1.id, salesOrderIds: [] });
    const rB = await createRoute(P, { date: today, vehicleId: truck.id, driverId: dr1.id, salesOrderIds: [] });
    assert.equal(await wins([addStop(P, rA.id, { salesOrderId: s2.id }), addStop(P, rB.id, { salesOrderId: s2.id }), createRoute(P, { date: today, vehicleId: truck.id, driverId: dr1.id, salesOrderIds: [s2.id] })]), 1);
    assert.equal(await db.deliveryStop.count({ where: { salesOrderId: s2.id } }), 1);
    ok("Doble despacho: el mismo pedido no queda en dos rutas abiertas");

    const r = await createRoute(P, { date: today, vehicleId: truck.id, driverId: dr1.id, salesOrderIds: [big.id, canceled.id] });
    const [stBig, stCanceled] = await db.deliveryStop.findMany({ where: { routeId: r.id }, orderBy: { position: "asc" } });
    await db.salesOrder.update({ where: { id: canceled.id }, data: { status: "canceled" } });
    await fails(setStopStatus(D, r.id, stCanceled.id, "DELIVERED"), /cancelado: no se puede entregar/);
    assert.equal((await db.deliveryStop.findUniqueOrThrow({ where: { id: stCanceled.id } })).status, "PENDING");
    await setStopStatus(D, r.id, stCanceled.id, "FAILED", "Pedido cancelado");
    ok("Un pedido cancelado no se marca como entregado");

    const res = await setStopStatus(D, r.id, stBig.id, "DELIVERED");
    assert.match(res.warning ?? "", /^Entrega registrada, pero el inventario no se descontó: .+\. Pide a bodega validar el despacho \S+\.$/);
    assert.equal((await db.deliveryStop.findUniqueOrThrow({ where: { id: stBig.id } })).status, "DELIVERED", "la entrega sí queda registrada");
    ok("Entrega con inventario insuficiente: queda registrada y avisa a bodega");

    // Conductor de otra ruta no la toca
    await fails(setStopStatus(D2, r.id, stBig.id, "FAILED", "x"), /no está asignada a ti/);

    // ── 7. Costos: ruta, kilometraje, cantidad, proveedor y factura ──
    await fails(createCost(P, { vehicleId: moto.id, date: today, category: "COMBUSTIBLE", amount: 1000, routeId: r.id }), /otro vehículo/);
    const fuel1 = await createCost(P, { vehicleId: truck.id, date: today, category: "COMBUSTIBLE", amount: 200000, routeId: r.id, odometerKm: "12100", quantity: "12.5", quantityUnit: "GAL", supplierName: "EDS Terpel", invoiceNumber: "FE-1" });
    assert.deepEqual([fuel1.routeId, fuel1.odometerKm, Number(fuel1.quantity), fuel1.quantityUnit, fuel1.supplierName, fuel1.invoiceNumber], [r.id, 12100, 12.5, "GAL", "EDS Terpel", "FE-1"]);
    await createCost(P, { vehicleId: truck.id, date: today, category: "COMBUSTIBLE", amount: 191000, odometerKm: "12500", quantity: "40", quantityUnit: "L" });
    assert.equal((await db.vehicle.findUniqueOrThrow({ where: { id: truck.id } })).odometerKm, 12500, "el kilometraje de la ficha sigue la lectura más alta");
    const eff = await costEfficiency(P, { gte: dayStart(today), lte: dayEnd(today) });
    const row = eff.rows.find((x) => x.id === truck.id)!;
    // 9.000 + 200.000 + 191.000 = 400.000 en 400 km; 1 parada entregada
    assert.deepEqual([row.total, row.km, row.perKm, row.delivered, row.perStop], [400000, 400, 1000, 1, 400000]);
    ok("Costo por km (diferencia de kilometrajes) y costo por entrega");

    // ── 8. Avisos de vencimiento: a quien planea, una vez por día ──
    await db.driver.update({ where: { id: dr2.id }, data: { licenseDue: civil(addDaysKey(today, -2)) } });
    await db.vehicle.update({ where: { id: moto.id }, data: { active: false, soatDue: civil(addDaysKey(today, 1)) } });
    const sent = await logisticsExpiryAlerts(O);
    // SOAT del camión (5 días), licencia de Mario (10 días), licencia de Dora (vencida); Ernesto vencido también
    const notes = await db.notification.findMany({ where: { link: { startsWith: "/logistics" } } });
    const to = new Set(notes.map((x) => x.userId));
    assert.ok(to.has(planner.id) && to.has(boss.id), "avisa a quienes planean");
    assert.ok(!to.has(diego.id) && !to.has(dora.id), "no avisa a los conductores");
    assert.ok(notes.some((x) => x.title === "Vence en 5 días: SOAT del vehículo TRK123"));
    assert.ok(notes.some((x) => x.title === "Vencido: licencia de conducción de Dora"));
    assert.ok(!notes.some((x) => x.title.includes("MOT12A")), "un vehículo inactivo no avisa");
    assert.equal(sent, 4);
    assert.equal(await logisticsExpiryAlerts(O), 0, "el mismo día no se repite");
    assert.equal(await db.notification.count({ where: { link: { startsWith: "/logistics" } } }), notes.length);
    ok("Avisos de vencimiento de documentos y licencias, sin repetir en el día");

    // ── 9. Otra empresa no ve nada ──
    const X = { ...O, orgId: "otra-empresa", db: tenantDb("otra-empresa") } as OrgContext;
    await assert.rejects(setVehicleActive(X, truck.id, false));
    await assert.rejects(deleteTransportCost(X, fuel1.id));
    ok("Aislamiento entre empresas");

    console.log(`\nLogística: ${count} comprobaciones OK`);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
