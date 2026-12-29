import type { ExecContext } from "@/lib/core/context";
import { nextNumber, tenantDb, type TenantDb } from "@/lib/core/db";
import { prisma } from "@/lib/core/prisma";
import { addActivity, notify, usersWithPermission } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { assertDeliveryReleased } from "./custom-chain";
import { addDaysKey, civil, dayEnd, dayKey, LABELS, nonNegative, oneOf, todayKey } from "./ops-shared";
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

export const FUEL_TYPES: Record<string, string> = { GASOLINA: "Gasolina", DIESEL: "Diésel (ACPM)", GAS: "Gas natural", ELECTRICO: "Eléctrico", HIBRIDO: "Híbrido" };
export const LICENSE_CATEGORIES = ["A1", "A2", "B1", "B2", "B3", "C1", "C2", "C3"] as const;
/** Categorías de licencia que sirven para cada tipo de vehículo (las B2/B3 y C2/C3 cubren las menores). */
const LICENSE_FOR: Record<string, string[]> = {
  MOTO: ["A1", "A2"],
  CAMIONETA: ["B1", "B2", "B3", "C1", "C2", "C3"],
  FURGON: ["B1", "B2", "B3", "C1", "C2", "C3"],
  CAMION: ["B2", "B3", "C2", "C3"],
};
export const BLOOD_TYPES = ["O+", "O-", "A+", "A-", "B+", "B-", "AB+", "AB-"] as const;

/** Días que faltan (negativo = vencido) contados en días de Bogotá. */
export function daysUntil(due: Date, today = todayKey()) {
  return Math.round((civil(dayKey(due)).getTime() - civil(today).getTime()) / 86400_000);
}

/** Documento vencido o por vencer en 30 días (por días de Bogotá: vence hoy ≠ vencido). */
export function docState(due: Date | null, today = todayKey()) {
  if (!due) return null;
  const days = daysUntil(due, today);
  if (days < 0) return { tone: "rose", label: "Vencido" };
  if (days === 0) return { tone: "amber", label: "Vence hoy" };
  return days <= 30 ? { tone: "amber", label: `Vence en ${days} d` } : { tone: "emerald", label: "Vigente" };
}

const text = (v: string | undefined, max = 120) => v?.trim().slice(0, max) || null;

/** Campos de la ficha del vehículo (además de placa, tipo y vencimientos), tal como llegan del formulario. */
export type VehicleDetails = Partial<Record<
  "brand" | "line" | "modelYear" | "color" | "engineNumber" | "vin" | "capacityKg" | "capacityM3" | "fuelType" | "ownership" | "ownerName" | "ownerDocument"
  | "propertyCardNumber" | "insurer" | "policyNumber" | "odometerKm" | "gpsProvider" | "gpsId", string>>;

function vehicleDetails(d: VehicleDetails) {
  const year = nonNegative(d.modelYear, "año", { integer: true });
  const maxYear = Number(todayKey().slice(0, 4)) + 1;
  if (year !== null && (year < 1950 || year > maxYear)) throw new ValidationError({ modelYear: `El año del modelo debe estar entre 1950 y ${maxYear}` });
  const ownership = d.ownership === "TERCERO" ? "TERCERO" : "PROPIO";
  const ownerName = text(d.ownerName);
  if (ownership === "TERCERO" && !ownerName) throw new ValidationError({ ownerName: "Si el vehículo es de un tercero, escribe el nombre del propietario" });
  const fuelType = d.fuelType && FUEL_TYPES[d.fuelType] ? d.fuelType : null;
  return {
    brand: text(d.brand), line: text(d.line), modelYear: year, color: text(d.color, 40), engineNumber: text(d.engineNumber, 60)?.toUpperCase() ?? null,
    vin: text(d.vin, 60)?.toUpperCase() ?? null, capacityKg: nonNegative(d.capacityKg, "capacidad en kg"), capacityM3: nonNegative(d.capacityM3, "capacidad en m³"),
    fuelType, ownership, ownerName, ownerDocument: text(d.ownerDocument, 30), propertyCardNumber: text(d.propertyCardNumber, 40),
    insurer: text(d.insurer), policyNumber: text(d.policyNumber, 60), odometerKm: nonNegative(d.odometerKm, "kilometraje", { integer: true }),
    gpsProvider: text(d.gpsProvider), gpsId: text(d.gpsId, 60),
  };
}

export async function saveVehicle(ctx: ExecContext, d: { id?: string; plate: string; type: string; docs: Record<string, string>; details?: VehicleDetails }) {
  await assertPlanner(ctx);
  const plate = d.plate.trim().toUpperCase();
  if (!plate) throw new ValidationError({ plate: "Placa obligatoria" });
  const docs = Object.fromEntries(VEHICLE_DOCS.map((x) => [x.key, d.docs[x.key] ? civil(d.docs[x.key]) : null]));
  const data = { plate, type: oneOf(d.type, LABELS.vehicleType, "tipo"), ...docs, ...(d.details ? vehicleDetails(d.details) : {}) };
  if (await ctx.db.vehicle.findFirst({ where: { plate, ...(d.id ? { id: { not: d.id } } : {}) }, select: { id: true } })) throw new ValidationError({ plate: `Ya existe un vehículo con la placa ${plate}` });
  return d.id ? ctx.db.vehicle.update({ where: { id: d.id }, data }) : ctx.db.vehicle.create({ data: { organizationId: ctx.orgId, ...data } });
}

export async function setVehicleActive(ctx: ExecContext, id: string, active: boolean) {
  await assertPlanner(ctx);
  return ctx.db.vehicle.update({ where: { id }, data: { active } });
}

export type DriverInput = {
  id?: string; fullName: string; phone?: string; userId?: string | null; employeeId?: string;
  documentNumber?: string; licenseNumber?: string; licenseCategory?: string; licenseDue?: string;
  eps?: string; arl?: string; bloodType?: string; emergencyContact?: string; emergencyPhone?: string;
};

/**
 * Ficha del conductor. Si se liga a un colaborador de Talento humano, lo que quede vacío
 * (nombre, cédula, teléfono, EPS, ARL, sangre, contacto de emergencia) se completa con su ficha.
 */
export async function saveDriver(ctx: ExecContext, d: DriverInput) {
  await assertPlanner(ctx);
  const employee = d.employeeId ? await ctx.db.employee.findUnique({ where: { id: d.employeeId } }) : null;
  if (d.employeeId && !employee) throw new ValidationError({ employeeId: "Ese colaborador no existe en la empresa" });
  const pick = (v: string | undefined, fallback: string | null | undefined, max = 120) => text(v, max) ?? (fallback?.trim() || null);
  const fullName = pick(d.fullName, employee?.name);
  if (!fullName) throw new ValidationError({ fullName: "Nombre obligatorio" });
  const licenseCategory = d.licenseCategory?.trim().toUpperCase() || null;
  if (licenseCategory && !(LICENSE_CATEGORIES as readonly string[]).includes(licenseCategory)) throw new ValidationError({ licenseCategory: "Categoría de licencia inválida" });
  const bloodType = pick(d.bloodType, employee?.bloodType, 4)?.toUpperCase() ?? null;
  if (bloodType && !(BLOOD_TYPES as readonly string[]).includes(bloodType)) throw new ValidationError({ bloodType: "Tipo de sangre inválido (ej.: O+)" });
  const data = {
    fullName, phone: pick(d.phone, employee?.phone ?? employee?.privatePhone, 40), documentNumber: pick(d.documentNumber, employee?.documentNumber, 30),
    licenseNumber: text(d.licenseNumber, 40), licenseCategory, licenseDue: d.licenseDue ? civil(d.licenseDue) : null,
    eps: pick(d.eps, employee?.eps), arl: pick(d.arl, employee?.arl), bloodType,
    emergencyContact: pick(d.emergencyContact, employee?.emergencyContact), emergencyPhone: pick(d.emergencyPhone, employee?.emergencyPhone, 40),
    employeeId: employee?.id ?? null,
    ...(d.userId !== undefined ? { userId: d.userId || null } : {}),
  };
  if (await ctx.db.driver.findFirst({ where: { fullName: { equals: fullName, mode: "insensitive" }, ...(d.id ? { id: { not: d.id } } : {}) } })) throw new ValidationError({ fullName: "Ya existe un conductor con ese nombre" });
  if (data.userId) {
    // Solo una persona de esta empresa, y una sola ficha de conductor por usuario
    if (!(await ctx.db.membership.findFirst({ where: { userId: data.userId, status: "ACTIVE" } }))) throw new ValidationError({ userId: "Ese usuario no está activo en la empresa" });
    const other = await ctx.db.driver.findFirst({ where: { userId: data.userId, ...(d.id ? { id: { not: d.id } } : {}) }, select: { fullName: true } });
    if (other) throw new ValidationError({ userId: `Ese usuario ya es el conductor ${other.fullName}` });
  }
  return d.id ? ctx.db.driver.update({ where: { id: d.id }, data }) : ctx.db.driver.create({ data: { organizationId: ctx.orgId, ...data } });
}

export async function setDriverActive(ctx: ExecContext, id: string, active: boolean) {
  await assertPlanner(ctx);
  return ctx.db.driver.update({ where: { id }, data: { active } });
}

export async function saveChecklist(ctx: ExecContext, d: { vehicleId: string; driverId: string; date: string; items: Record<string, string>; initials?: string; notes?: string }) {
  const v = await ctx.db.vehicle.findUniqueOrThrow({ where: { id: d.vehicleId } });
  const driver = await ctx.db.driver.findUniqueOrThrow({ where: { id: d.driverId } });
  if (!driver.active) throw new ValidationError({ driverId: `${driver.fullName} está inactivo: no puede firmar la revisión` });
  const mine = await driverScope(ctx);
  if (mine && mine !== driver.id) throw new ValidationError({ driverId: "Como conductor solo registras tu propia revisión" });
  // Cada punto se marca a conciencia: nada queda «bueno» por defecto
  const list = checklistFor(v.type);
  const missing = list.filter((i) => !["B", "M", "NA"].includes(d.items[i.key]));
  if (missing.length) {
    const names = missing.slice(0, 3).map((i) => i.label.toLowerCase()).join(", ");
    throw new ValidationError({ items: `Falta marcar ${missing.length === 1 ? "1 punto" : `${missing.length} puntos`} de la revisión (${names}${missing.length > 3 ? "…" : ""}). Marca B, M o NA en cada uno.` });
  }
  const items = Object.fromEntries(list.map((i) => [i.key, d.items[i.key]]));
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

type RawTx = { $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> };
/**
 * Un pedido entra a una sola ruta abierta aunque dos personas lo asignen a la vez: se bloquea cada pedido
 * (en orden, para no cruzarse) dentro de la transacción y se vuelve a revisar con el bloqueo puesto.
 */
async function withOrders<T>(ctx: ExecContext, ids: string[], fn: (txCtx: ExecContext, orders: Awaited<ReturnType<typeof takeOrders>>) => Promise<T>) {
  const wanted = [...new Set(ids)].sort();
  return ctx.db.$transaction(async (t) => {
    const tx = t as unknown as TenantDb;
    for (const id of wanted) await (t as unknown as RawTx).$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`delivery-order:${ctx.orgId}:${id}`}))::text`;
    const txCtx = { ...ctx, db: tx };
    return fn(txCtx, await takeOrders(txCtx, ids));
  });
}

/** Vehículo activo, con SOAT y técnico-mecánica al día para la fecha de la ruta. */
async function checkVehicle(ctx: ExecContext, vehicleId: string, dateKey: string) {
  const v = await ctx.db.vehicle.findUniqueOrThrow({ where: { id: vehicleId } });
  if (!v.active) throw new ValidationError({ vehicleId: `El vehículo ${v.plate} está inactivo` });
  const expired = ([["SOAT", v.soatDue], ["la revisión técnico-mecánica", v.technicalReviewDue]] as const).filter(([, due]) => due && dayKey(due) < dateKey).map(([label]) => label);
  if (expired.length) throw new ValidationError({ vehicleId: `${v.plate} no puede salir: está vencido ${expired.join(" y ")}. Actualiza la fecha en la ficha del vehículo.` });
  return v;
}

/** Conductor activo, con la licencia vigente para la fecha y de una categoría que sirva para el vehículo. */
async function checkDriver(ctx: ExecContext, driverId: string, dateKey: string, vehicleType: string) {
  const driver = await ctx.db.driver.findUniqueOrThrow({ where: { id: driverId } });
  if (!driver.active) throw new ValidationError({ driverId: `${driver.fullName} está inactivo` });
  if (driver.licenseDue && dayKey(driver.licenseDue) < dateKey) throw new ValidationError({ driverId: `${driver.fullName} no puede salir: su licencia de conducción está vencida. Actualiza la fecha en la ficha del conductor.` });
  const allowed = LICENSE_FOR[vehicleType];
  if (driver.licenseCategory && allowed && !allowed.includes(driver.licenseCategory)) {
    const kind = (LABELS.vehicleType as Record<string, readonly [string, string]>)[vehicleType]?.[0].toLowerCase() ?? "este vehículo";
    throw new ValidationError({ driverId: `La licencia ${driver.licenseCategory} de ${driver.fullName} no sirve para ${kind}: necesita ${allowed.join(", ")}` });
  }
  return driver;
}

export async function createRoute(ctx: ExecContext, d: { date: string; vehicleId: string; driverId: string; notes?: string; salesOrderIds: string[] }) {
  await assertPlanner(ctx);
  const date = civil(d.date);
  const vehicle = await checkVehicle(ctx, d.vehicleId, d.date);
  await checkDriver(ctx, d.driverId, d.date, vehicle.type);
  const { route, count } = await withOrders(ctx, d.salesOrderIds, async (tx, orders) => ({
    count: orders.length,
    route: await tx.db.deliveryRoute.create({
      data: {
        organizationId: ctx.orgId, number: await nextNumber(tx.db, ctx.orgId, "RUT", 4), date, vehicleId: d.vehicleId, driverId: d.driverId,
        notes: d.notes?.trim() || null, createdById: ctx.actorId ?? "",
        stops: { create: orders.map((o, i) => ({ salesOrderId: o.id, customerId: o.customerId, name: `${o.number} · ${o.customer.name}`, phone: o.customer.phone, address: o.customer.address ?? "", city: o.customer.city ?? "", position: i })) },
      },
    }),
  }));
  await addActivity(ctx, "delivery_route", route.id, `Ruta ${route.number} creada con ${count} pedidos`);
  return route;
}

/** Marca de un conductor desactivado: no coincide con ninguna ruta, así que no ve ni maneja ninguna. */
export const NO_ROUTES = "__conductor-inactivo__";

/**
 * Conductor ligado al usuario actual: ve y maneja solo sus rutas (marca entregas, inicia y cierra),
 * pero no las arma ni las borra. Un conductor desactivado sigue limitado y ya no ve ninguna ruta.
 * El propietario nunca queda limitado. null = sin límite.
 */
export async function driverScope(ctx: ExecContext): Promise<string | null> {
  if (!ctx.actorId || ("role" in ctx && (ctx as { role?: { key: string } }).role?.key === "OWNER")) return null;
  const d = await ctx.db.driver.findFirst({ where: { userId: ctx.actorId }, select: { id: true, active: true } });
  if (!d) return null;
  return d.active ? d.id : NO_ROUTES;
}

export async function assertPlanner(ctx: ExecContext) {
  if (await driverScope(ctx)) throw new ValidationError({ route: "Como conductor solo marcas las entregas de tus rutas: pide a logística que haga este cambio" });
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
    return withOrders(ctx, [d.salesOrderId], async (tx, [o]) => {
      // La ruta pudo finalizarse mientras tanto
      if ((await tx.db.deliveryRoute.findUniqueOrThrow({ where: { id: routeId }, select: { status: true } })).status === "DONE") throw new ValidationError({ status: "La ruta ya está finalizada: reábrela para cambiarla" });
      return tx.db.deliveryStop.create({ data: { routeId, salesOrderId: o.id, customerId: o.customerId, name: `${o.number} · ${o.customer.name}`, phone: o.customer.phone, address: d.address?.trim() || o.customer.address || "", city: d.city?.trim() || o.customer.city || "", position, notes: d.notes?.trim() || null } });
    });
  }
  const c = await ctx.db.customer.findUniqueOrThrow({ where: { id: d.customerId ?? "" } });
  const address = d.address?.trim() || c.address || "";
  if (!address) throw new ValidationError({ address: "El cliente no tiene dirección; escríbela" });
  if (!c.address && d.address?.trim()) await ctx.db.customer.update({ where: { id: c.id }, data: { address: d.address.trim(), city: c.city ?? (d.city?.trim() || null) } });
  return ctx.db.deliveryStop.create({ data: { routeId, customerId: c.id, name: c.name, phone: c.phone, address, city: d.city?.trim() || c.city || "", position, notes: d.notes?.trim() || null } });
}

/**
 * Resultado de una parada. Entregar un pedido valida su despacho: descuenta inventario y actualiza el pedido.
 * Si el inventario no alcanza, la entrega queda registrada igual y se devuelve el aviso para que bodega lo corrija.
 */
export async function setStopStatus(ctx: ExecContext, routeId: string, stopId: string, status: string, reason?: string): Promise<{ warning?: string }> {
  const to = oneOf(status, LABELS.stopStatus, "estado");
  const route = await openRoute(ctx, routeId);
  const stop = route.stops.find((x) => x.id === stopId);
  if (!stop) throw new ValidationError({ stop: "Parada no encontrada" });
  if (stop.status === "DELIVERED" && stop.salesOrderId) throw new ValidationError({ stop: "Este pedido ya se entregó" });
  if (to === "FAILED" && !reason?.trim()) throw new ValidationError({ reason: "Escribe por qué no se entregó" });
  if (to === "DELIVERED" && stop.salesOrderId) {
    // Solo se entrega un pedido vigente: uno cancelado o cerrado no sale de bodega
    const so = await ctx.db.salesOrder.findUnique({ where: { id: stop.salesOrderId }, select: { number: true, status: true } });
    if (!so || so.status === "canceled") throw new ValidationError({ stop: `El pedido ${so?.number ?? ""} fue cancelado: no se puede entregar. Márcalo como no entregado o quítalo de la ruta.`.replace(/ +/g, " ") });
    if (so.status !== "confirmed") throw new ValidationError({ stop: `El pedido ${so.number} ya está cerrado: no se puede entregar de nuevo` });
  }
  // Un pedido no entregado que ya se reprogramó en otra ruta se entrega allá: si no, quedaría entregado dos veces
  if (to === "DELIVERED" && stop.salesOrderId && stop.status === "FAILED") {
    const other = await ctx.db.deliveryStop.findFirst({ where: { salesOrderId: stop.salesOrderId, id: { not: stop.id }, status: { not: "FAILED" }, route: { organizationId: ctx.orgId } }, select: { route: { select: { number: true } } } });
    if (other) throw new ValidationError({ stop: `Este pedido ya va en la ruta ${other.route.number}: márcalo allá` });
  }
  // La parada se marca entregada aunque falle el inventario: lo que está retenido se detiene antes
  if (to === "DELIVERED" && stop.salesOrderId) {
    const lines = (await ctx.db.transfer.findMany({ where: { sourceType: "sales_order", sourceId: stop.salesOrderId, operationType: { kind: "DELIVERY" }, status: { notIn: ["done", "canceled"] } }, include: { lines: true } })).flatMap((t) => t.lines);
    await assertDeliveryReleased(ctx, stop.salesOrderId, lines);
  }
  // Registrar la primera entrega pone la ruta en camino: vehículo y conductor deben poder salir
  if (route.status === "PLANNED") await checkDeparture(ctx, route);
  const r = await ctx.db.deliveryStop.updateMany({ where: { id: stopId, routeId, status: stop.status }, data: { status: to, ...(to === "FAILED" ? { notes: `No entregado: ${reason!.trim().slice(0, 200)}` } : {}) } });
  if (r.count !== 1) throw new ValidationError({ stop: "Otra persona ya actualizó esta parada. Recarga la página." });
  if (route.status === "PLANNED") await ctx.db.deliveryRoute.update({ where: { id: routeId }, data: { status: "IN_PROGRESS" } });
  await addActivity(ctx, "delivery_route", routeId, `${stop.name}: ${LABELS.stopStatus[to][0]}${to === "FAILED" ? ` · ${reason!.trim()}` : ""}`);
  if (to !== "DELIVERED" || !stop.salesOrderId) return {};
  await addActivity(ctx, "sales_order", stop.salesOrderId, `Entregado al cliente en la ruta ${route.number}`);
  const pending = await ctx.db.transfer.findMany({ where: { sourceType: "sales_order", sourceId: stop.salesOrderId, status: { notIn: ["done", "canceled"] } } });
  const problems: string[] = [];
  for (const t of pending) {
    try {
      await validateTransfer(ctx, t.id);
    } catch (e) {
      const why = e instanceof ValidationError ? Object.values(e.errors)[0] : "revísalo en Inventario";
      const warning = `Entrega registrada, pero el inventario no se descontó: ${String(why).replace(/\.$/, "")}. Pide a bodega validar el despacho ${t.number}.`;
      await addActivity(ctx, "sales_order", stop.salesOrderId, warning);
      problems.push(warning);
    }
  }
  return problems.length ? { warning: problems.join(" ") } : {};
}

async function checkDeparture(ctx: ExecContext, route: { vehicleId: string; driverId: string }) {
  const v = await checkVehicle(ctx, route.vehicleId, todayKey());
  await checkDriver(ctx, route.driverId, todayKey(), v.type);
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
  if (s === "IN_PROGRESS" && route.status === "PLANNED") await checkDeparture(ctx, route);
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

export async function createCost(ctx: ExecContext, d: {
  vehicleId: string; date: string; category: string; amount: number; notes?: string;
  routeId?: string; odometerKm?: string; quantity?: string; quantityUnit?: string; supplierName?: string; invoiceNumber?: string;
}) {
  await assertPlanner(ctx);
  const vehicle = await ctx.db.vehicle.findUniqueOrThrow({ where: { id: d.vehicleId } });
  if (!Number.isFinite(d.amount) || d.amount <= 0) throw new ValidationError({ amount: "Monto inválido" });
  if (d.routeId) {
    const route = await ctx.db.deliveryRoute.findUnique({ where: { id: d.routeId }, select: { vehicleId: true, number: true } });
    if (!route) throw new ValidationError({ routeId: "Esa ruta no existe" });
    if (route.vehicleId !== vehicle.id) throw new ValidationError({ routeId: `La ruta ${route.number} va en otro vehículo` });
  }
  const odometerKm = nonNegative(d.odometerKm, "kilometraje", { integer: true });
  const quantity = nonNegative(d.quantity, "cantidad");
  const quantityUnit = quantity ? (d.quantityUnit === "L" ? "L" : "GAL") : null;
  const cost = await ctx.db.transportCost.create({
    data: {
      organizationId: ctx.orgId, vehicleId: d.vehicleId, date: civil(d.date), category: oneOf(d.category, LABELS.costCategory, "categoría"), amount: Math.round(d.amount),
      notes: d.notes?.trim() || null, createdById: ctx.actorId ?? "", routeId: d.routeId || null, odometerKm, quantity, quantityUnit,
      supplierName: text(d.supplierName), invoiceNumber: text(d.invoiceNumber, 40),
    },
  });
  // El kilometraje de la ficha sigue la lectura más alta registrada
  if (odometerKm !== null && odometerKm > (vehicle.odometerKm ?? -1)) await ctx.db.vehicle.update({ where: { id: vehicle.id }, data: { odometerKm } });
  return cost;
}

export async function deleteTransportCost(ctx: ExecContext, id: string) {
  await assertPlanner(ctx);
  return ctx.db.transportCost.delete({ where: { id } });
}

export async function createIncident(ctx: ExecContext, d: { vehicleId?: string; driverId?: string; date: string; type: string; description: string; correctiveAction?: string }) {
  if (!d.type.trim() || !d.description.trim()) throw new ValidationError({ type: "Tipo y descripción son obligatorios" });
  // Un conductor reporta novedades a su nombre
  const mine = await driverScope(ctx);
  if (mine === NO_ROUTES) throw new ValidationError({ driverId: "Tu ficha de conductor está inactiva" });
  const driverId = mine ?? (d.driverId || null);
  if (d.vehicleId) await ctx.db.vehicle.findUniqueOrThrow({ where: { id: d.vehicleId } });
  if (driverId) await ctx.db.driver.findUniqueOrThrow({ where: { id: driverId } });
  return ctx.db.transportIncident.create({ data: { organizationId: ctx.orgId, vehicleId: d.vehicleId || null, driverId, date: civil(d.date), type: d.type.trim(), description: d.description.trim(), correctiveAction: mine ? null : d.correctiveAction?.trim() || null, createdById: ctx.actorId ?? "" } });
}

export async function resolveTransportIncident(ctx: ExecContext, id: string, correctiveAction: string) {
  await assertPlanner(ctx);
  if (!correctiveAction.trim()) throw new ValidationError({ correctiveAction: "Escribe la acción tomada" });
  return ctx.db.transportIncident.update({ where: { id }, data: { status: "RESOLVED", correctiveAction: correctiveAction.trim() } });
}

/** Indicadores del periodo. Con driverId cuenta solo las rutas de ese conductor y no muestra costos ni novedades de la empresa. */
export async function logisticsKpis(ctx: ExecContext, range: { gte: Date; lte: Date }, driverId?: string) {
  const [routes, costs, openIncidents] = await Promise.all([
    ctx.db.deliveryRoute.findMany({ where: { date: range, ...(driverId ? { driverId } : {}) }, select: { status: true, stops: { select: { status: true } } } }),
    driverId ? null : ctx.db.transportCost.aggregate({ where: { date: range }, _sum: { amount: true } }),
    driverId ? 0 : ctx.db.transportIncident.count({ where: { status: "OPEN" } }),
  ]);
  const stops = routes.flatMap((r) => r.stops);
  return {
    rutasTotal: routes.length, rutasFinalizadas: routes.filter((r) => r.status === "DONE").length,
    paradasEnRuta: stops.length, paradasEntregadas: stops.filter((s) => s.status === "DELIVERED").length,
    costoTotal: Number(costs?._sum.amount ?? 0), novedadesAbiertas: openIncidents,
  };
}

/**
 * Costo por kilómetro (por vehículo, con la diferencia entre la menor y la mayor lectura de kilometraje
 * registrada en los costos del periodo) y costo por parada entregada.
 */
export async function costEfficiency(ctx: ExecContext, range: { gte: Date; lte: Date }) {
  const [vehicles, costs, routes] = await Promise.all([
    ctx.db.vehicle.findMany({ select: { id: true, plate: true }, orderBy: { plate: "asc" } }),
    ctx.db.transportCost.findMany({ where: { date: range }, select: { vehicleId: true, amount: true, odometerKm: true } }),
    ctx.db.deliveryRoute.findMany({ where: { date: range }, select: { vehicleId: true, stops: { where: { status: "DELIVERED" }, select: { id: true } } } }),
  ]);
  const rows = vehicles.map((v) => {
    const mine = costs.filter((c) => c.vehicleId === v.id);
    const total = mine.reduce((s, c) => s + Number(c.amount), 0);
    const reads = mine.map((c) => c.odometerKm).filter((x): x is number => x !== null);
    const km = reads.length >= 2 ? Math.max(...reads) - Math.min(...reads) : null;
    const delivered = routes.filter((r) => r.vehicleId === v.id).reduce((s, r) => s + r.stops.length, 0);
    return { id: v.id, plate: v.plate, total, km, perKm: km ? total / km : null, delivered, perStop: delivered ? total / delivered : null };
  }).filter((r) => r.total > 0 || r.delivered > 0);
  const total = rows.reduce((s, r) => s + r.total, 0), delivered = rows.reduce((s, r) => s + r.delivered, 0);
  const km = rows.reduce((s, r) => s + (r.km ?? 0), 0), kmCost = rows.filter((r) => r.km).reduce((s, r) => s + r.total, 0);
  return { rows, total, delivered, perStop: delivered ? total / delivered : null, km, perKm: km ? kmCost / km : null };
}

/** Quienes planean logística: pueden escribir en la app y no son conductores (activos o no). */
async function planners(ctx: ExecContext) {
  const [users, drivers] = await Promise.all([
    usersWithPermission(ctx, "logistics.write"),
    ctx.db.driver.findMany({ where: { userId: { not: null } }, select: { userId: true } }),
  ]);
  const driverUsers = new Set(drivers.map((d) => d.userId));
  return users.filter((u) => !driverUsers.has(u));
}

/**
 * Aviso diario a quienes planean: documentos de vehículos y licencias de conductores que vencen en 15 días
 * o ya vencieron. Cada documento avisa una sola vez por día (se revisan los avisos ya enviados hoy).
 */
export async function logisticsExpiryAlerts(ctx: ExecContext, today = todayKey()) {
  const limit = dayEnd(addDaysKey(today, 15));
  const [vehicles, drivers] = await Promise.all([
    ctx.db.vehicle.findMany({ where: { active: true, OR: VEHICLE_DOCS.map((x) => ({ [x.key]: { lte: limit } })) } }),
    ctx.db.driver.findMany({ where: { active: true, licenseDue: { lte: limit } } }),
  ]);
  const when = (due: Date) => { const n = daysUntil(due, today); return n < 0 ? "Vencido" : n === 0 ? "Vence hoy" : n === 1 ? "Vence mañana" : `Vence en ${n} días`; };
  const items = [
    ...vehicles.flatMap((v) => VEHICLE_DOCS.filter((x) => v[x.key] && v[x.key]! <= limit).map((x) => ({
      title: `${when(v[x.key]!)}: ${x.label} del vehículo ${v.plate}`, link: `/logistics/vehicles/${v.id}`,
      body: `Fecha de vencimiento: ${dayKey(v[x.key]!)}. Cuando lo renueves, actualiza la fecha en la ficha del vehículo.`,
    }))),
    ...drivers.map((d) => ({
      title: `${when(d.licenseDue!)}: licencia de conducción de ${d.fullName}`, link: `/logistics/drivers?editar=${d.id}`,
      body: `Fecha de vencimiento: ${dayKey(d.licenseDue!)}. Sin licencia vigente no se le pueden asignar rutas.`,
    })),
  ];
  if (!items.length) return 0;
  const to = await planners(ctx);
  if (!to.length) return 0;
  // Inicio del día en Bogotá (UTC-5)
  const sent = await ctx.db.notification.findMany({ where: { createdAt: { gte: new Date(`${today}T05:00:00.000Z`) }, link: { in: items.map((i) => i.link) } }, select: { title: true, link: true } });
  const done = new Set(sent.map((n) => `${n.title}|${n.link}`));
  let count = 0;
  for (const it of items) {
    if (done.has(`${it.title}|${it.link}`)) continue;
    await notify(ctx, to, it);
    count++;
  }
  return count;
}

/** Corre los avisos de vencimiento en cada empresa activa con Logística encendida (tarea diaria). */
export async function logisticsExpiryAlertsAllOrgs() {
  const mods = await prisma.organizationModule.findMany({ where: { moduleKey: "logistics", enabled: true, organization: { status: "ACTIVE" } }, select: { organizationId: true } });
  let sent = 0;
  for (const m of mods) {
    try { sent += await logisticsExpiryAlerts({ orgId: m.organizationId, db: tenantDb(m.organizationId), actorId: null }); } catch (e) { console.error(`[logistics] avisos de vencimiento ${m.organizationId}`, e); }
  }
  return sent;
}
