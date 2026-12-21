import type { ExecContext } from "@/lib/core/context";
import { nextNumber } from "@/lib/core/db";
import { addActivity } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { civil, dayKey, LABELS, oneOf, todayKey } from "./ops-shared";
import { validateTransfer } from "./stock";

/**
 * Logística: conductores, vehículos (vencimientos de documentos y revisión pre-operacional),
 * rutas de entrega con paradas (pedidos de venta o entregas manuales a clientes del CRM),
 * costos de transporte y novedades.
 */

export type ChecklistItem = { key: string; category: string; label: string };
// Formato de revisión diaria pre-operacional (moto vs. vehículo de 4 ruedas)
export const CHECKLIST_MOTO: ChecklistItem[] = [
  { key: "frenos_funcionamiento", category: "Frenos y llantas", label: "Funcionamiento adecuado de frenos" },
  { key: "llantas_presion", category: "Frenos y llantas", label: "Presión, estado general de llantas" },
  { key: "luces", category: "Frenos y llantas", label: "Luces delanteras/traseras" },
  { key: "direccion_manillar", category: "Dirección y espejos", label: "Dirección/manillar y espejos" },
  { key: "niveles_fluidos", category: "Dirección y espejos", label: "Niveles de fluidos" },
  { key: "cadena_transmision", category: "Dirección y espejos", label: "Cadena/transmisión" },
  { key: "suspension", category: "Suspensión", label: "Suspensión delantera y trasera" },
  { key: "casco", category: "Protección conductor", label: "Casco de seguridad" },
  { key: "elementos_prevencion", category: "Protección conductor", label: "Elementos de prevención" },
  { key: "carga_asegurada", category: "Carga", label: "Carga asegurada" },
];
export const CHECKLIST_VEHICULO: ChecklistItem[] = [
  { key: "frenos_liquido", category: "Frenos", label: "Nivel y líquido de frenos" },
  { key: "frenos_pastillas", category: "Frenos", label: "Grosor de pastillas / bandas" },
  { key: "llantas_presion", category: "Llantas y ruedas", label: "Presión de aire" },
  { key: "llantas_labrado", category: "Llantas y ruedas", label: "Profundidad de labrado" },
  { key: "llantas_rines", category: "Llantas y ruedas", label: "Estado de rines" },
  { key: "aceite", category: "Fluidos y motor", label: "Nivel y estado de aceite" },
  { key: "fugas_carter", category: "Fluidos y motor", label: "Fugas en cárter o empaques" },
  { key: "refrigerante", category: "Fluidos y motor", label: "Nivel de refrigerante" },
  { key: "luces_altas_bajas", category: "Sistema eléctrico", label: "Luces altas/bajas y direccionales" },
  { key: "luz_freno", category: "Sistema eléctrico", label: "Luz de freno" },
  { key: "pito", category: "Sistema eléctrico", label: "Pito / bocina" },
  { key: "bateria", category: "Sistema eléctrico", label: "Batería (bornes y sulfatación)" },
  { key: "fugas_barras", category: "Suspensión y dirección", label: "Fugas de aceite en barras" },
  { key: "copa_direccion", category: "Suspensión y dirección", label: "Juego en la copa de dirección" },
  { key: "amortiguacion", category: "Suspensión y dirección", label: "Amortiguación trasera" },
  { key: "acelerador", category: "Comandos y cables", label: "Juego libre del acelerador" },
  { key: "embrague", category: "Comandos y cables", label: "Recorrido del embrague" },
  { key: "guayas", category: "Comandos y cables", label: "Estado general de guayas" },
  { key: "botiquin", category: "Equipo de carretera", label: "Botiquín y linterna" },
  { key: "herramientas", category: "Equipo de carretera", label: "Herramientas" },
  { key: "kit_carretera", category: "Equipo de carretera", label: "Kit de carretera / señales" },
  { key: "extintor", category: "Equipo de carretera", label: "Extintor" },
  { key: "espejos", category: "Espejos y otros", label: "Espejos laterales y retrovisor" },
  { key: "filtros", category: "Espejos y otros", label: "Filtros (aire / combustible)" },
];
export const checklistFor = (type: string) => (type === "MOTO" ? CHECKLIST_MOTO : CHECKLIST_VEHICULO);

export const VEHICLE_DOCS = [
  { key: "soatDue", label: "SOAT" },
  { key: "technicalReviewDue", label: "Revisión técnico-mecánica" },
  { key: "policyDue", label: "Póliza" },
  { key: "operationCardDue", label: "Tarjeta de operación" },
  { key: "extinguisherDue", label: "Extintor" },
] as const;

/** Documento vencido o por vencer en 30 días. */
export function docState(due: Date | null) {
  if (!due) return null;
  const days = Math.ceil((due.getTime() - Date.now()) / 86400_000);
  return days < 0 ? { tone: "rose", label: "Vencido" } : days <= 30 ? { tone: "amber", label: `Vence en ${days} d` } : { tone: "emerald", label: "Vigente" };
}

export async function saveVehicle(ctx: ExecContext, d: { id?: string; plate: string; type: string; docs: Record<string, string> }) {
  const plate = d.plate.trim().toUpperCase();
  if (!plate) throw new ValidationError({ plate: "Placa obligatoria" });
  const docs = Object.fromEntries(VEHICLE_DOCS.map((x) => [x.key, d.docs[x.key] ? civil(d.docs[x.key]) : null]));
  const data = { plate, type: oneOf(d.type, LABELS.vehicleType, "tipo"), ...docs };
  if (await ctx.db.vehicle.findFirst({ where: { plate, ...(d.id ? { id: { not: d.id } } : {}) }, select: { id: true } })) throw new ValidationError({ plate: `Ya existe un vehículo con la placa ${plate}` });
  return d.id ? ctx.db.vehicle.update({ where: { id: d.id }, data }) : ctx.db.vehicle.create({ data: { organizationId: ctx.orgId, ...data } });
}

export async function saveChecklist(ctx: ExecContext, d: { vehicleId: string; driverId: string; date: string; items: Record<string, string>; initials?: string; notes?: string }) {
  const v = await ctx.db.vehicle.findUniqueOrThrow({ where: { id: d.vehicleId } });
  await ctx.db.driver.findUniqueOrThrow({ where: { id: d.driverId } });
  const items = Object.fromEntries(checklistFor(v.type).map((i) => [i.key, ["B", "M", "NA"].includes(d.items[i.key]) ? d.items[i.key] : "NA"]));
  const date = civil(d.date);
  const existing = await ctx.db.vehicleChecklistEntry.findFirst({ where: { vehicleId: v.id, date } });
  const data = { driverId: d.driverId, items, initials: d.initials?.trim() || null, notes: d.notes?.trim() || null, createdById: ctx.actorId ?? "" };
  return existing
    ? ctx.db.vehicleChecklistEntry.update({ where: { id: existing.id }, data })
    : ctx.db.vehicleChecklistEntry.create({ data: { organizationId: ctx.orgId, vehicleId: v.id, date, ...data } });
}

/**
 * Pedidos confirmados que aún hay que llevar. Salen de la lista los que ya van en una ruta abierta
 * (salvo que allí no se hayan podido entregar) y los entregados a los que solo les falta el descargue de inventario.
 */
export async function assignableOrders(ctx: ExecContext, onlyIds?: string[]) {
  const orders = await ctx.db.salesOrder.findMany({
    where: { status: "confirmed", deliveryStatus: { not: "full" }, ...(onlyIds ? { id: { in: onlyIds } } : {}) }, include: { customer: true }, orderBy: { createdAt: "asc" }, ...(onlyIds ? {} : { take: 300 }),
  });
  const stops = await ctx.db.deliveryStop.findMany({ where: { salesOrderId: { in: orders.map((o) => o.id) }, status: { not: "FAILED" }, route: { organizationId: ctx.orgId } }, select: { salesOrderId: true, status: true, route: { select: { status: true } } } });
  return orders.filter((o) => !stops.some((x) => x.salesOrderId === o.id && (x.route.status !== "DONE" || (x.status === "DELIVERED" && o.deliveryStatus === "none"))));
}

/** Pedidos elegidos que de verdad se pueden llevar (otra persona pudo asignarlos mientras tanto). */
async function takeOrders(ctx: ExecContext, ids: string[]) {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return [];
  // Se revisan justo los pedidos elegidos (la lista de la pantalla tiene tope y dejaría por fuera los más nuevos)
  const free = new Map((await assignableOrders(ctx, wanted)).map((o) => [o.id, o]));
  if (wanted.some((id) => !free.has(id))) throw new ValidationError({ salesOrderIds: "Uno de los pedidos ya va en otra ruta o ya se entregó. Recarga la página." });
  return wanted.map((id) => free.get(id)!);
}

/** Vehículo activo, con SOAT y técnico-mecánica al día para la fecha de la ruta. */
async function checkVehicle(ctx: ExecContext, vehicleId: string, dateKey: string) {
  const v = await ctx.db.vehicle.findUniqueOrThrow({ where: { id: vehicleId } });
  if (!v.active) throw new ValidationError({ vehicleId: `El vehículo ${v.plate} está inactivo` });
  const expired = ([["SOAT", v.soatDue], ["la revisión técnico-mecánica", v.technicalReviewDue]] as const).filter(([, due]) => due && dayKey(due) < dateKey).map(([label]) => label);
  if (expired.length) throw new ValidationError({ vehicleId: `${v.plate} no puede salir: está vencido ${expired.join(" y ")}. Actualiza la fecha en la ficha del vehículo.` });
}

export async function createRoute(ctx: ExecContext, d: { date: string; vehicleId: string; driverId: string; notes?: string; salesOrderIds: string[] }) {
  await assertPlanner(ctx);
  const date = civil(d.date);
  await checkVehicle(ctx, d.vehicleId, d.date);
  const driver = await ctx.db.driver.findUniqueOrThrow({ where: { id: d.driverId } });
  if (!driver.active) throw new ValidationError({ driverId: `${driver.fullName} está inactivo` });
  const orders = await takeOrders(ctx, d.salesOrderIds);
  const route = await ctx.db.deliveryRoute.create({
    data: {
      organizationId: ctx.orgId, number: await nextNumber(ctx.db, ctx.orgId, "RUT", 4), date, vehicleId: d.vehicleId, driverId: d.driverId,
      notes: d.notes?.trim() || null, createdById: ctx.actorId ?? "",
      stops: { create: orders.map((o, i) => ({ salesOrderId: o.id, customerId: o.customerId, name: `${o.number} · ${o.customer.name}`, phone: o.customer.phone, address: o.customer.address ?? "", city: o.customer.city ?? "", position: i })) },
    },
  });
  await addActivity(ctx, "delivery_route", route.id, `Ruta ${route.number} creada con ${orders.length} pedidos`);
  return route;
}

/**
 * Conductor ligado al usuario actual: ve y maneja solo sus rutas (marca entregas, inicia y cierra),
 * pero no las arma ni las borra. El propietario nunca queda limitado. null = sin límite.
 */
export async function driverScope(ctx: ExecContext): Promise<string | null> {
  if (!ctx.actorId || ("role" in ctx && (ctx as { role?: { key: string } }).role?.key === "OWNER")) return null;
  const d = await ctx.db.driver.findFirst({ where: { userId: ctx.actorId, active: true }, select: { id: true } });
  return d?.id ?? null;
}

async function assertPlanner(ctx: ExecContext) {
  if (await driverScope(ctx)) throw new ValidationError({ route: "Como conductor solo marcas las entregas de tus rutas: pide a logística que la arme o la cambie" });
}

/** Valida que la ruta pertenece a la organización (y, para un conductor, que es suya) antes de tocar sus paradas. */
async function ownRoute(ctx: ExecContext, routeId: string) {
  const route = await ctx.db.deliveryRoute.findUniqueOrThrow({ where: { id: routeId }, include: { stops: { orderBy: [{ position: "asc" }, { id: "asc" }] } } });
  const mine = await driverScope(ctx);
  if (mine && route.driverId !== mine) throw new ValidationError({ route: "Esta ruta no está asignada a ti" });
  return route;
}
async function openRoute(ctx: ExecContext, routeId: string) {
  const route = await ownRoute(ctx, routeId);
  if (route.status === "DONE") throw new ValidationError({ status: "La ruta ya está finalizada: reábrela para cambiarla" });
  return route;
}

export async function addStop(ctx: ExecContext, routeId: string, d: { salesOrderId?: string; customerId?: string; address?: string; city?: string; notes?: string }) {
  await assertPlanner(ctx);
  const route = await openRoute(ctx, routeId);
  const position = Math.max(-1, ...route.stops.map((x) => x.position)) + 1;
  if (d.salesOrderId) {
    const [o] = await takeOrders(ctx, [d.salesOrderId]);
    return ctx.db.deliveryStop.create({ data: { routeId, salesOrderId: o.id, customerId: o.customerId, name: `${o.number} · ${o.customer.name}`, phone: o.customer.phone, address: d.address?.trim() || o.customer.address || "", city: d.city?.trim() || o.customer.city || "", position, notes: d.notes?.trim() || null } });
  }
  const c = await ctx.db.customer.findUniqueOrThrow({ where: { id: d.customerId ?? "" } });
  const address = d.address?.trim() || c.address || "";
  if (!address) throw new ValidationError({ address: "El cliente no tiene dirección; escríbela" });
  if (!c.address && d.address?.trim()) await ctx.db.customer.update({ where: { id: c.id }, data: { address: d.address.trim(), city: c.city ?? (d.city?.trim() || null) } });
  return ctx.db.deliveryStop.create({ data: { routeId, customerId: c.id, name: c.name, phone: c.phone, address, city: d.city?.trim() || c.city || "", position, notes: d.notes?.trim() || null } });
}

/**
 * Resultado de una parada. Entregar un pedido valida su despacho: descuenta inventario y actualiza el pedido.
 * Si el inventario no alcanza, la entrega queda registrada igual y se devuelve el aviso para corregirlo.
 */
export async function setStopStatus(ctx: ExecContext, routeId: string, stopId: string, status: string, reason?: string) {
  const to = oneOf(status, LABELS.stopStatus, "estado");
  const route = await openRoute(ctx, routeId);
  const stop = route.stops.find((x) => x.id === stopId);
  if (!stop) throw new ValidationError({ stop: "Parada no encontrada" });
  if (stop.status === "DELIVERED" && stop.salesOrderId) throw new ValidationError({ stop: "Este pedido ya se entregó" });
  if (to === "FAILED" && !reason?.trim()) throw new ValidationError({ reason: "Escribe por qué no se entregó" });
  // Un pedido no entregado que ya se reprogramó en otra ruta se entrega allá: si no, quedaría entregado dos veces
  if (to === "DELIVERED" && stop.salesOrderId && stop.status === "FAILED") {
    const other = await ctx.db.deliveryStop.findFirst({ where: { salesOrderId: stop.salesOrderId, id: { not: stop.id }, status: { not: "FAILED" }, route: { organizationId: ctx.orgId } }, select: { route: { select: { number: true } } } });
    if (other) throw new ValidationError({ stop: `Este pedido ya va en la ruta ${other.route.number}: márcalo allá` });
  }
  // Registrar la primera entrega pone la ruta en camino: el vehículo debe poder salir (SOAT y técnico-mecánica al día)
  if (route.status === "PLANNED") await checkVehicle(ctx, route.vehicleId, todayKey());
  const r = await ctx.db.deliveryStop.updateMany({ where: { id: stopId, routeId, status: stop.status }, data: { status: to, ...(to === "FAILED" ? { notes: `No entregado: ${reason!.trim().slice(0, 200)}` } : {}) } });
  if (r.count !== 1) throw new ValidationError({ stop: "Otra persona ya actualizó esta parada. Recarga la página." });
  if (route.status === "PLANNED") await ctx.db.deliveryRoute.update({ where: { id: routeId }, data: { status: "IN_PROGRESS" } });
  await addActivity(ctx, "delivery_route", routeId, `${stop.name}: ${LABELS.stopStatus[to][0]}${to === "FAILED" ? ` · ${reason!.trim()}` : ""}`);
  if (to !== "DELIVERED" || !stop.salesOrderId) return {};
  await addActivity(ctx, "sales_order", stop.salesOrderId, `Entregado al cliente en la ruta ${route.number}`);
  const pending = await ctx.db.transfer.findMany({ where: { sourceType: "sales_order", sourceId: stop.salesOrderId, status: { notIn: ["done", "canceled"] } } });
  for (const t of pending) {
    try {
      await validateTransfer(ctx, t.id);
    } catch (e) {
      const why = e instanceof ValidationError ? Object.values(e.errors)[0] : "revísalo en Inventario";
      const warning = `Entrega registrada, pero falta descontar el despacho ${t.number} del inventario: ${why}`;
      await addActivity(ctx, "sales_order", stop.salesOrderId, warning);
      return { warning };
    }
  }
  return {};
}

export async function removeStop(ctx: ExecContext, routeId: string, stopId: string) {
  await assertPlanner(ctx);
  const route = await openRoute(ctx, routeId);
  if (route.stops.find((x) => x.id === stopId)?.status === "DELIVERED") throw new ValidationError({ stop: "No se quita una parada ya entregada" });
  await ctx.db.deliveryStop.deleteMany({ where: { id: stopId, routeId } });
}

/** Sube una parada un puesto en el orden de visita. */
export async function raiseStop(ctx: ExecContext, routeId: string, stopId: string) {
  await assertPlanner(ctx);
  const ids = (await openRoute(ctx, routeId)).stops.map((x) => x.id);
  const i = ids.indexOf(stopId);
  if (i < 1) return;
  [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
  await ctx.db.$transaction(async (tx) => { for (const [position, id] of ids.entries()) await tx.deliveryStop.updateMany({ where: { id, routeId }, data: { position } }); });
}

export async function setRouteStatus(ctx: ExecContext, routeId: string, status: string) {
  const s = oneOf(status, LABELS.routeStatus, "estado");
  const route = await ownRoute(ctx, routeId);
  if (route.status === s) return;
  if (s === "PLANNED") throw new ValidationError({ status: "Una ruta que ya salió no vuelve a planeada" });
  if (!route.stops.length) throw new ValidationError({ status: "Agrega al menos una parada" });
  if (s === "IN_PROGRESS" && route.status === "PLANNED") await checkVehicle(ctx, route.vehicleId, todayKey());
  const left = route.stops.filter((x) => x.status === "PENDING").length;
  if (s === "DONE" && left) throw new ValidationError({ status: `${left === 1 ? "Falta 1 parada" : `Faltan ${left} paradas`} por marcar como entregada o no entregada` });
  const c = await ctx.db.deliveryRoute.updateMany({ where: { id: routeId, status: route.status }, data: { status: s } });
  if (c.count !== 1) throw new ValidationError({ status: "Otra persona ya cambió el estado de la ruta. Recarga la página." });
  await addActivity(ctx, "delivery_route", routeId, `Estado: ${LABELS.routeStatus[s][0]}`);
}

export async function deleteRoute(ctx: ExecContext, routeId: string) {
  await assertPlanner(ctx);
  const r = await ownRoute(ctx, routeId);
  if (r.status !== "PLANNED") throw new ValidationError({ status: "Solo se eliminan rutas planeadas" });
  await ctx.db.deliveryRoute.delete({ where: { id: routeId } });
}

/** Enlace de Google Maps con la ruta completa (sin API key): origen = primera parada. */
export function mapsUrl(stops: { address: string; city: string }[]) {
  const pts = stops.filter((s) => s.address).map((s) => `${s.address}, ${s.city}`.trim());
  if (!pts.length) return null;
  const enc = (s: string) => encodeURIComponent(s);
  if (pts.length === 1) return `https://www.google.com/maps/search/?api=1&query=${enc(pts[0])}`;
  return `https://www.google.com/maps/dir/?api=1&origin=${enc(pts[0])}&destination=${enc(pts[pts.length - 1])}${pts.length > 2 ? `&waypoints=${enc(pts.slice(1, -1).join("|"))}` : ""}&travelmode=driving`;
}

export async function createCost(ctx: ExecContext, d: { vehicleId: string; date: string; category: string; amount: number; notes?: string }) {
  await ctx.db.vehicle.findUniqueOrThrow({ where: { id: d.vehicleId } });
  if (!Number.isFinite(d.amount) || d.amount <= 0) throw new ValidationError({ amount: "Monto inválido" });
  return ctx.db.transportCost.create({ data: { organizationId: ctx.orgId, vehicleId: d.vehicleId, date: civil(d.date), category: oneOf(d.category, LABELS.costCategory, "categoría"), amount: Math.round(d.amount), notes: d.notes?.trim() || null, createdById: ctx.actorId ?? "" } });
}

export async function createIncident(ctx: ExecContext, d: { vehicleId?: string; driverId?: string; date: string; type: string; description: string; correctiveAction?: string }) {
  if (!d.type.trim() || !d.description.trim()) throw new ValidationError({ type: "Tipo y descripción son obligatorios" });
  if (d.vehicleId) await ctx.db.vehicle.findUniqueOrThrow({ where: { id: d.vehicleId } });
  if (d.driverId) await ctx.db.driver.findUniqueOrThrow({ where: { id: d.driverId } });
  return ctx.db.transportIncident.create({ data: { organizationId: ctx.orgId, vehicleId: d.vehicleId || null, driverId: d.driverId || null, date: civil(d.date), type: d.type.trim(), description: d.description.trim(), correctiveAction: d.correctiveAction?.trim() || null, createdById: ctx.actorId ?? "" } });
}

export async function logisticsKpis(ctx: ExecContext, range: { gte: Date; lte: Date }) {
  const [routes, costs, openIncidents] = await Promise.all([
    ctx.db.deliveryRoute.findMany({ where: { date: range }, select: { status: true, stops: { select: { status: true } } } }),
    ctx.db.transportCost.aggregate({ where: { date: range }, _sum: { amount: true } }),
    ctx.db.transportIncident.count({ where: { status: "OPEN" } }),
  ]);
  const stops = routes.flatMap((r) => r.stops);
  return {
    rutasTotal: routes.length, rutasFinalizadas: routes.filter((r) => r.status === "DONE").length,
    paradasEnRuta: stops.length, paradasEntregadas: stops.filter((s) => s.status === "DELIVERED").length,
    costoTotal: Number(costs._sum.amount ?? 0), novedadesAbiertas: openIncidents,
  };
}
