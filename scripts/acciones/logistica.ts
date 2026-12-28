import { type Kit, load, plus } from "./kit";
import { createSalesOrder } from "@/lib/apps/sales-orders";
import { checklistFor } from "@/lib/apps/logistics";
import { at, cuadre, idOf, nuevo, num } from "./productos";

/** Logística: vehículos, conductores, revisión diaria, rutas con entregas, costos y novedades. */
export async function run(k: Kit) {
  const A = await load("app/(app)/logistics/actions.ts"), Rep = await load("app/(app)/ops-report-actions.ts"), w = "bodega" as const, db = k.db;
  // ── Vehículos ──
  const car = { plate: "abc 123", type: "CAMIONETA", soatDue: plus(100), technicalReviewDue: plus(100), policyDue: plus(100), operationCardDue: plus(100), extinguisherDue: plus(100), brand: "Renault", line: "Kangoo", modelYear: "2020", color: "Blanco", capacityKg: "600", fuelType: "GASOLINA", ownership: "PROPIO", odometerKm: "50000" };
  const v = await db.vehicle.findUniqueOrThrow({ where: { id: idOf((await k.act(w, A.saveVehicleAction, car)).redirect) } });
  k.check("saveVehicleAction", v.plate.replace(/\W/g, "") === "ABC123" && v.brand === "Renault" && v.odometerKm === 50_000 && v.soatDue, `placa ${v.plate}`);
  await k.act(w, A.saveVehicleAction, car, { fails: /Ya existe un vehículo/ });
  await k.act(w, A.saveVehicleAction, { ...car, plate: "" }, { fails: /Placa/ });
  await k.act(w, A.saveVehicleAction, { ...car, plate: "ZZZ999", modelYear: "1800" }, { fails: /año/ });
  await k.act(w, A.saveVehicleAction, { ...car, plate: "ZZZ999", ownership: "TERCERO" }, { fails: /propietario/ });
  await k.act(w, A.saveVehicleAction, { ...car, id: v.id, color: "Rojo" });
  k.check("saveVehicleAction", (await db.vehicle.findUniqueOrThrow({ where: { id: v.id } })).color === "Rojo", "editado");
  await k.act("ajeno", A.saveVehicleAction, { ...car, id: v.id }, { fails: /no encontrad/i });
  const v2 = await db.vehicle.findUniqueOrThrow({ where: { id: idOf((await k.act(w, A.saveVehicleAction, { ...car, plate: "VEN111", soatDue: plus(-5) })).redirect) } });
  await k.act("ajeno", A.toggleVehicle, { id: v.id, active: "0" }, { fails: /no encontrad/i });

  // ── Conductores ──
  const dr = { fullName: "Pedro Conductor", phone: "300", employeeId: "", documentNumber: "77", licenseNumber: "L1", licenseCategory: "C1", licenseDue: plus(300), eps: "Sura", arl: "Sura", bloodType: "O+", emergencyContact: "Luz", emergencyPhone: "301", userId: "" };
  await k.act(w, A.saveDriverAction, dr);
  const d = await db.driver.findFirstOrThrow({ where: { fullName: "Pedro Conductor" } });
  await k.act(w, A.saveDriverAction, dr, { fails: /Ya existe un conductor/ });
  await k.act(w, A.saveDriverAction, { ...dr, fullName: "" }, { fails: /Nombre/ });
  await k.act(w, A.saveDriverAction, { ...dr, fullName: "Otro", bloodType: "ZZ" }, { fails: /sangre/ });
  await k.act(w, A.saveDriverAction, { ...dr, id: d.id, phone: "999" });
  k.check("saveDriverAction", (await db.driver.findUniqueOrThrow({ where: { id: d.id } })).phone === "999", "editado");
  await k.act("ajeno", A.saveDriverAction, { ...dr, id: d.id }, { fails: /no encontrad/i });
  await k.act(w, A.toggleDriver, { id: d.id, active: "0" });
  await k.act("ajeno", A.toggleDriver, { id: d.id, active: "1" }, { fails: /no encontrad/i });

  // ── Revisión diaria ──
  const items = Object.fromEntries(checklistFor("CAMIONETA").map((i) => [`item:${i.key}`, "B"])), chk = { vehicleId: v.id, driverId: d.id, date: plus(0), initials: "PC", notes: "", ...items };
  await k.act(w, A.saveChecklistAction, chk, { fails: /inactivo/ });
  await k.act(w, A.toggleDriver, { id: d.id, active: "1" });
  k.check("toggleDriver", (await db.driver.findUniqueOrThrow({ where: { id: d.id } })).active, "reactivado");
  await k.act(w, A.saveChecklistAction, chk);
  await k.act(w, A.saveChecklistAction, { ...chk, "item:pito": "M" });
  const es = await db.vehicleChecklistEntry.findMany({ where: { vehicleId: v.id } });
  k.check("saveChecklistAction", es.length === 1 && (es[0].items as Record<string, string>).pito === "M", "una revisión por día, se corrige");
  await k.act(w, A.saveChecklistAction, { ...chk, "item:pito": "" }, { fails: /Falta marcar/ });
  await k.act("ajeno", A.saveChecklistAction, chk, { fails: /no encontrad/i });

  // ── Rutas ──
  const p = await nuevo(k, "LOG-A", { stock: "50" }), ventas = await k.ctx("ventas");
  const so = async (q: number) => (await k.run("ventas", () => createSalesOrder(ventas, { customerId: k.customers[0].id, warehouseId: k.wh.id, lines: [{ productId: p.id, description: p.name, quantity: q, unitPrice: 20000 }] })));
  const [s1, s2, s3] = [await so(3), await so(4), await so(5)];
  await db.customer.update({ where: { id: k.customers[0].id }, data: { address: "Calle 10 # 5-20", city: "Bogotá" } });
  const rt = { date: plus(0), vehicleId: v.id, driverId: d.id, notes: "Zona norte", salesOrderIds: [s1.id, s2.id] };
  await k.act(w, A.saveRoute, { ...rt, vehicleId: v2.id }, { fails: /vencido/ });
  await k.act(w, A.saveRoute, { ...rt, driverId: "" }, { fails: /./ });
  await k.act("ajeno", A.saveRoute, rt, { fails: /./ });
  const id = idOf((await k.act(w, A.saveRoute, rt)).redirect), route = () => db.deliveryRoute.findUniqueOrThrow({ where: { id }, include: { stops: { orderBy: { position: "asc" } } } });
  k.check("saveRoute", (await route()).stops.length === 2 && (await route()).status === "PLANNED", "ruta con 2 pedidos");
  await k.act(w, A.saveRoute, rt, { fails: /ya va en otra ruta/ });
  await k.act(w, A.saveStop, { routeId: id, target: `so:${s3.id}`, address: "Cra 8 # 1-1", city: "Chía", notes: "Llamar" });
  await k.act(w, A.saveStop, { routeId: id, target: `c:${k.customers[1].id}`, address: "Av 3", city: "Cali" });
  await k.act(w, A.saveStop, { routeId: id, target: "" }, { fails: /Selecciona/ });
  await k.act(w, A.saveStop, { routeId: id, target: `so:${s3.id}`, address: "x" }, { fails: /./ });
  await k.act("ajeno", A.saveStop, { routeId: id, target: `c:${k.customers[1].id}`, address: "x" }, { fails: /no encontrad/i });
  let stops = (await route()).stops;
  k.check("saveStop", stops.length === 4, `4 paradas (${stops.length})`);
  const act = (stop: { id: string }, more: object) => ({ routeId: id, stopId: stop.id, ...more });
  await k.act(w, A.stopAction, act(stops[2], { op: "up" }));
  stops = (await route()).stops;
  k.check("stopAction", stops[1].salesOrderId === s3.id, "sube un puesto");
  await k.act(w, A.stopAction, act(stops[3], { op: "remove" }));
  k.check("stopAction", (await route()).stops.length === 3, "parada quitada");
  await k.act(w, A.routeStatus, { id, status: "IN_PROGRESS" });
  await k.act(w, A.routeStatus, { id, status: "PLANNED" }, { fails: /no vuelve/ });
  await k.act("ajeno", A.routeStatus, { id, status: "DONE" }, { fails: /no encontrad/i });
  await k.act(w, A.removeRoute, { id }, { fails: /planeadas/ });
  stops = (await route()).stops;
  const of = (s: { id: string }) => stops.find((x) => x.salesOrderId === s.id)!;
  await k.act(w, A.stopAction, act(of(s1), { status: "DELIVERED" }));
  k.check("stopAction", (await at(k, p.id)) === 47 && num((await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: s1.id } })).deliveredQty) === 3, `entregar descuenta 3: queda ${await at(k, p.id)}`);
  await k.act(w, A.stopAction, act(of(s1), { status: "DELIVERED" }), { fails: /ya se entregó/ });
  await k.act(w, A.stopAction, act(of(s1), { op: "remove" }), { fails: /ya entregada/ });
  await k.act(w, A.stopAction, act(of(s2), { status: "FAILED", reason: "" }), { fails: /por qué/ });
  await k.act(w, A.stopAction, act(of(s2), { status: "FAILED", reason: "Cerrado" }));
  await k.act("ajeno", A.stopAction, act(of(s3), { status: "DELIVERED" }), { fails: /no encontrad/i });
  await k.act(w, A.routeStatus, { id, status: "DONE" }, { fails: /Falta 1 parada/ });
  await k.act(w, A.stopAction, act(of(s3), { status: "DELIVERED" }));
  await k.act(w, A.routeStatus, { id, status: "DONE" });
  k.check("routeStatus", (await route()).status === "DONE" && (await at(k, p.id)) === 42, "ruta terminada");
  await k.act(w, A.saveStop, { routeId: id, target: `c:${k.customers[1].id}`, address: "x" }, { fails: /finalizada/ });
  // El pedido no entregado se reprograma; ruta planeada se elimina
  const r2 = idOf((await k.act(w, A.saveRoute, { ...rt, date: plus(1), salesOrderIds: [s2.id] })).redirect);
  await k.act("ajeno", A.removeRoute, { id: r2 }, { fails: /no encontrad/i });
  await k.act(w, A.removeRoute, { id: r2 });
  k.check("removeRoute", !(await db.deliveryRoute.count({ where: { id: r2 } })), "ruta eliminada");

  // ── Costos y novedades ──
  const c = { vehicleId: v.id, date: plus(0), category: "COMBUSTIBLE", amount: "120000", routeId: id, odometerKm: "50120", quantity: "9.5", quantityUnit: "GAL", supplierName: "Terpel", invoiceNumber: "F1", notes: "" };
  await k.act(w, A.saveCost, c);
  const cost = await db.transportCost.findFirstOrThrow({ where: { vehicleId: v.id } });
  k.check("saveCost", num(cost.amount) === 120_000 && num(cost.quantity) === 9.5 && cost.routeId === id, "costo con galones y ruta");
  await k.act(w, A.saveCost, { ...c, amount: "0" }, { fails: /Monto/ });
  await k.act(w, A.saveCost, { ...c, vehicleId: v2.id }, { fails: /otro vehículo/ });
  await k.act("ajeno", A.saveCost, c, { fails: /no encontrad/i });
  await k.act(w, Rep.saveOpsReport, { module: "logistics", from: plus(-2), to: plus(1), notes: "Semana" });
  k.check("saveOpsReport", JSON.stringify((await db.operationsReport.findFirstOrThrow({ where: { module: "logistics" } })).kpis).includes("120000"), "el informe trae el costo");
  await k.act("ajeno", A.deleteCost, { id: cost.id }, { fails: /no encontrad/i });
  await k.act(w, A.deleteCost, { id: cost.id });
  k.check("deleteCost", !(await db.transportCost.count({ where: { id: cost.id } })), "costo borrado");
  await k.act(w, A.deleteCost, { id: cost.id }, { fails: /no encontrad/i });
  const inc = { vehicleId: v.id, driverId: d.id, date: plus(0), type: "Pinchazo", description: "Llanta trasera", correctiveAction: "" };
  await k.act(w, A.saveIncident, inc);
  await k.act(w, A.saveIncident, { ...inc, description: "" }, { fails: /obligatorios/ });
  await k.act("ajeno", A.saveIncident, inc, { fails: /no encontrad/i });
  const ic = await db.transportIncident.findFirstOrThrow({ where: { vehicleId: v.id } });
  await k.act(w, A.resolveIncident, { id: ic.id, correctiveAction: "" }, { fails: /acción/ });
  await k.act("ajeno", A.resolveIncident, { id: ic.id, correctiveAction: "x" }, { fails: /./ });
  await k.act(w, A.resolveIncident, { id: ic.id, correctiveAction: "Se cambió la llanta" });
  const solved = await db.transportIncident.findUniqueOrThrow({ where: { id: ic.id } });
  k.check("resolveIncident", solved.status !== ic.status && solved.correctiveAction === "Se cambió la llanta", `estado ${solved.status}`);
  await k.act(w, A.toggleVehicle, { id: v.id, active: "0" });
  await k.act(w, A.saveRoute, { ...rt, salesOrderIds: [] }, { fails: /inactivo/ });
  await k.act(w, A.toggleVehicle, { id: v.id, active: "1" });
  k.check("toggleVehicle", (await db.vehicle.findUniqueOrThrow({ where: { id: v.id } })).active, "reactivado");
  await cuadre(k, "cuadre logística", [p.id]);
}
