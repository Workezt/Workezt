import type { ExecContext } from "@/lib/core/context";
import { nextNumber, type TenantDb } from "@/lib/core/db";
import { addActivity, notify } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { assertCanAdjustDefault, assertWholeQuantities, canReceiveAt, moveNow, operationType, quickMove, receiverNames, virtualLocation } from "./stock";
import { addDaysKey, civil, dayKey, LABELS, nonNegative, oneOf, todayKey } from "./ops-shared";

/**
 * Mantenimiento: equipos (máquinas, moldes, herramientas, infraestructura), órdenes
 * preventivas/correctivas con firma de ejecución y de recibido, repuestos y cotizaciones.
 * Los repuestos y herramientas son productos del catálogo: sus existencias viven en Inventario.
 */
const OPEN = ["PENDING", "IN_PROGRESS"];
/** Órdenes que de verdad detienen el equipo: una falla abierta o un trabajo en ejecución (un preventivo futuro no). */
const STOPS = { OR: [{ status: "IN_PROGRESS" }, { status: "PENDING", type: "CORRECTIVE" }] };
export const PART_CATEGORIES = { Repuesto: "Repuesto", Herramienta: "Herramienta" } as const;

export const CRITICALITY = { HIGH: ["Alta", "rose"], MEDIUM: ["Media", "amber"], LOW: ["Baja", "slate"] } as const;
export const METER_UNITS = { horas: "Horas de uso", km: "Kilómetros", ciclos: "Ciclos" } as const;

type EquipmentInput = {
  name: string; code: string; type: string; location?: string; workCenterId?: string; moldId?: string;
  // Ficha técnica (todo opcional)
  brand?: string; model?: string; serial?: string; supplierId?: string; purchaseDate?: string; purchaseCost?: string | number;
  warrantyEnd?: string; criticality?: string; meterUnit?: string; meterReading?: string | number; notes?: string;
};

/** Ejecuta en una transacción con un contexto cuyo db es la transacción (todo o nada). */
const inTx = <T>(ctx: ExecContext, fn: (tx: ExecContext) => Promise<T>) =>
  ctx.db.$transaction(async (t) => fn({ ...ctx, db: t as unknown as TenantDb }));

/** Datos de un equipo ya revisados: código único en la empresa, máquina y molde de la misma empresa. */
async function equipmentData(ctx: ExecContext, d: EquipmentInput, id?: string) {
  if (!d.name.trim() || !d.code.trim()) throw new ValidationError({ name: "Nombre y código son obligatorios" });
  const code = d.code.trim().toUpperCase();
  if (await ctx.db.equipment.findFirst({ where: { code, ...(id ? { id: { not: id } } : {}) }, select: { id: true } })) throw new ValidationError({ code: `Ya existe un equipo con el código ${code}` });
  if (d.workCenterId) await ctx.db.workCenter.findUniqueOrThrow({ where: { id: d.workCenterId } });
  if (d.moldId) {
    await ctx.db.mold.findUniqueOrThrow({ where: { id: d.moldId } });
    // Un molde tiene un solo equipo: ahí llegan sus reparaciones desde Moldes
    if (await ctx.db.equipment.findFirst({ where: { moldId: d.moldId, ...(id ? { id: { not: id } } : {}) }, select: { id: true } })) throw new ValidationError({ moldId: "Ese molde ya está vinculado a otro equipo" });
  }
  if (d.supplierId) await ctx.db.supplier.findUniqueOrThrow({ where: { id: d.supplierId }, select: { id: true } });
  const day = (v: string | undefined, field: string, label: string) => {
    if (!v?.trim()) return null;
    try { return civil(v.trim()); } catch { throw new ValidationError({ [field]: `La ${label} no es válida` }); }
  };
  const purchaseDate = day(d.purchaseDate, "purchaseDate", "fecha de compra"), warrantyEnd = day(d.warrantyEnd, "warrantyEnd", "fecha de fin de garantía");
  if (purchaseDate && warrantyEnd && warrantyEnd < purchaseDate) throw new ValidationError({ warrantyEnd: "La garantía no puede terminar antes de la compra" });
  const meterUnit = d.meterUnit?.trim() || null;
  if (meterUnit && !Object.hasOwn(METER_UNITS, meterUnit)) throw new ValidationError({ meterUnit: "Unidad del medidor inválida" });
  const text = (v: string | undefined, max = 120) => v?.trim().slice(0, max) || null;
  return {
    name: d.name.trim(), code, type: oneOf(d.type, LABELS.equipmentType, "tipo"),
    location: d.location?.trim() || null, workCenterId: d.workCenterId || null, moldId: d.moldId || null,
    brand: text(d.brand), model: text(d.model), serial: text(d.serial), supplierId: d.supplierId || null,
    purchaseDate, warrantyEnd, purchaseCost: nonNegative(d.purchaseCost, "costo de compra"),
    criticality: d.criticality ? oneOf(d.criticality, CRITICALITY, "criticidad") : "MEDIUM",
    meterUnit, meterReading: nonNegative(d.meterReading, "lectura del medidor"), notes: text(d.notes, 4000),
  };
}

export async function createEquipment(ctx: ExecContext, d: EquipmentInput) {
  return ctx.db.equipment.create({ data: { organizationId: ctx.orgId, ...(await equipmentData(ctx, d)) } });
}

/** Corrige nombre, código, tipo, ubicación o vínculo de un equipo; su historial de órdenes se conserva. */
export async function updateEquipment(ctx: ExecContext, id: string, d: EquipmentInput) {
  await ctx.db.equipment.findUniqueOrThrow({ where: { id }, select: { id: true } });
  return ctx.db.equipment.update({ where: { id }, data: await equipmentData(ctx, d, id) });
}

export async function setEquipmentStatus(ctx: ExecContext, id: string, status: string) {
  if (status === "OPERATIVE") {
    const busy = await ctx.db.maintenanceOrder.findFirst({ where: { equipmentId: id, status: "IN_PROGRESS" }, select: { number: true } });
    if (busy) throw new ValidationError({ status: `La orden ${busy.number} está en ejecución: complétala y el equipo queda operativo` });
  }
  return ctx.db.equipment.update({ where: { id }, data: { status: oneOf(status, LABELS.equipmentStatus, "estado") } });
}

export async function createMaintenanceOrder(ctx: ExecContext, d: { equipmentId: string; type: string; priority: string; description: string; assignedToId?: string; scheduledAt?: string; repeatDays?: number | null }) {
  if (!d.description.trim()) throw new ValidationError({ description: "Describe el trabajo o la falla" });
  const eq = await ctx.db.equipment.findUniqueOrThrow({ where: { id: d.equipmentId } });
  if (d.assignedToId) await checkAssignee(ctx, d.assignedToId);
  const preventive = d.type === "PREVENTIVE";
  if (d.repeatDays != null && (!Number.isInteger(d.repeatDays) || d.repeatDays < 1 || d.repeatDays > 1825)) throw new ValidationError({ repeatDays: "La repetición va de 1 a 1.825 días" });
  const order = await ctx.db.maintenanceOrder.create({
    data: {
      organizationId: ctx.orgId, number: await nextNumber(ctx.db, ctx.orgId, "MT", 4), equipmentId: eq.id,
      type: oneOf(d.type, LABELS.maintenanceType, "tipo"), priority: oneOf(d.priority, LABELS.priority, "prioridad"),
      description: d.description.trim(), assignedToId: d.assignedToId || null, reportedById: ctx.actorId ?? "",
      scheduledAt: d.scheduledAt ? civil(d.scheduledAt) : null, repeatDays: preventive ? d.repeatDays ?? null : null,
    },
  });
  await tellAssignee(ctx, order, eq.name);
  if (d.type === "CORRECTIVE" && eq.status === "OPERATIVE") await ctx.db.equipment.update({ where: { id: eq.id }, data: { status: "DOWN" } });
  await addActivity(ctx, "maintenance_order", order.id, `Orden ${order.number} creada para ${eq.name}`);
  return order;
}

async function checkAssignee(ctx: ExecContext, userId: string) {
  if (!(await ctx.db.membership.findFirst({ where: { userId, status: "ACTIVE" }, select: { id: true } }))) throw new ValidationError({ assignedToId: "Asigna la orden a una persona activa de tu empresa" });
}
const tellAssignee = (ctx: ExecContext, o: { id: string; number: string; description: string; assignedToId: string | null }, equipment: string) =>
  notify(ctx, o.assignedToId && o.assignedToId !== ctx.actorId ? [o.assignedToId] : [], { title: `Mantenimiento asignado: ${equipment}`, body: `${o.number} · ${o.description.slice(0, 140)}`, link: `/maintenance/orders/${o.id}` });

/** Reasigna, reprioriza o reprograma una orden abierta. */
export async function planMaintenanceOrder(ctx: ExecContext, id: string, d: { assignedToId?: string; priority: string; scheduledAt?: string }) {
  const before = await ctx.db.maintenanceOrder.findUniqueOrThrow({ where: { id }, include: { equipment: true } });
  if (d.assignedToId && d.assignedToId !== before.assignedToId) await checkAssignee(ctx, d.assignedToId);
  const o = await transition(ctx, id, OPEN, { assignedToId: d.assignedToId || null, priority: oneOf(d.priority, LABELS.priority, "prioridad"), scheduledAt: d.scheduledAt ? civil(d.scheduledAt) : null });
  if (o.assignedToId !== before.assignedToId) await tellAssignee(ctx, o, before.equipment.name);
  await addActivity(ctx, "maintenance_order", id, "Programación actualizada", "TRACKING");
}

/** Repuestos usados en la orden: salen del inventario y quedan en su historial. */
export async function consumePart(ctx: ExecContext, orderId: string, productId: string, quantity: number, warehouseId: string) {
  const o = await ctx.db.maintenanceOrder.findUniqueOrThrow({ where: { id: orderId } });
  if (o.status !== "IN_PROGRESS") throw new ValidationError({ status: "Inicia el trabajo antes de registrar repuestos" });
  if (!Number.isFinite(quantity) || quantity <= 0) throw new ValidationError({ quantity: "Indica una cantidad mayor que cero" });
  const p = await ctx.db.product.findUniqueOrThrow({ where: { id: productId } });
  // Si la empresa ya marcó repuestos y herramientas, solo esos se usan en una orden (la mercancía se mueve desde Inventario)
  if (!isPart(p) && (await ctx.db.product.count({ where: { active: true, category: { in: Object.values(PART_CATEGORIES) } } }))) {
    throw new ValidationError({ productId: `${p.name} no está marcado como repuesto ni herramienta: márcalo en su ficha o elige otro` });
  }
  // Lo que escribe el técnico: en unidades que no se fraccionan (unidad, caja…) va entero
  await assertWholeQuantities(ctx, [{ productId, quantity }]);
  const wh = await ctx.db.warehouse.findUniqueOrThrow({ where: { id: warehouseId } });
  if (!wh.active || !wh.stockLocationId) throw new ValidationError({ warehouseId: `La bodega ${wh.name} está archivada: elige otra` });
  // Es consumo (no un ajuste): sale hacia la ubicación de consumo y en los informes queda como consumo de la orden.
  // El consumo de producción no pide al responsable de la bodega; el de mantenimiento sí, como cualquier despacho.
  if (!canReceiveAt(ctx, wh)) throw new ValidationError({ warehouseId: `Solo ${await receiverNames(ctx, wh.receiverIds)} puede despachar desde ${wh.name}` });
  const [op, consumption] = await Promise.all([operationType(ctx, wh.id, "INTERNAL"), virtualLocation(ctx, "PRODUCTION")]);
  const t = await moveNow(ctx, { operationTypeId: op.id, srcLocationId: wh.stockLocationId!, destLocationId: consumption.id, lines: [{ productId, quantity }], origin: `Consumo de mantenimiento ${o.number}`, sourceType: "maintenance_order", sourceId: o.id });
  await addActivity(ctx, "maintenance_order", o.id, `Repuesto usado: ${quantity} ${p.unit} de ${p.name} (${t.number})`);
  return t;
}

const isPart = (p: { category: string | null }) => (Object.values(PART_CATEGORIES) as string[]).includes(p.category ?? "");

/** Transición atómica: solo cambia si la orden sigue en el estado esperado. */
async function transition(ctx: ExecContext, id: string, from: string[], data: Record<string, unknown>) {
  const changed = await ctx.db.maintenanceOrder.updateMany({ where: { id, status: { in: from } }, data });
  if (changed.count !== 1) throw new ValidationError({ status: "La orden ya cambió de estado; recarga la página" });
  return ctx.db.maintenanceOrder.findUniqueOrThrow({ where: { id } });
}

async function releaseEquipment(ctx: ExecContext, equipmentId: string) {
  const left = await ctx.db.maintenanceOrder.findMany({ where: { equipmentId, ...STOPS }, select: { status: true } });
  if (left.length) {
    await ctx.db.equipment.update({ where: { id: equipmentId }, data: { status: left.some((o) => o.status === "IN_PROGRESS") ? "MAINTENANCE" : "DOWN" } });
    return;
  }
  const eq = await ctx.db.equipment.update({ where: { id: equipmentId }, data: { status: "OPERATIVE" } });
  // Un molde reparado vuelve a quedar disponible en Producción
  if (eq.moldId) await ctx.db.mold.updateMany({ where: { id: eq.moldId, status: "MAINTENANCE" }, data: { status: "AVAILABLE" } });
}

export async function startMaintenanceOrder(ctx: ExecContext, id: string) {
  const o = await transition(ctx, id, ["PENDING"], { status: "IN_PROGRESS", startedAt: new Date() });
  await ctx.db.equipment.update({ where: { id: o.equipmentId }, data: { status: "MAINTENANCE" } });
  await addActivity(ctx, "maintenance_order", id, "Trabajo iniciado");
  return o;
}

export async function completeMaintenanceOrder(ctx: ExecContext, id: string, d: { resolution: string; downtimeMinutes?: number | null; signatureData: string; signedByName: string; executorSignatureData: string; executorName: string }) {
  const errors: Record<string, string> = {};
  if (!d.resolution.trim()) errors.resolution = "Describe el trabajo realizado";
  if (!d.executorSignatureData.startsWith("data:image/png") || !d.executorName.trim()) errors.executor = "Falta la firma y el nombre de quien ejecutó";
  if (!d.signatureData.startsWith("data:image/png") || !d.signedByName.trim()) errors.signature = "Falta la firma y el nombre de quien recibe";
  if (d.signatureData.length > 200_000 || d.executorSignatureData.length > 200_000) errors.size = "Firma demasiado grande";
  if (d.downtimeMinutes != null && (!Number.isInteger(d.downtimeMinutes) || d.downtimeMinutes < 0)) errors.downtimeMinutes = "El tiempo muerto va en minutos enteros";
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const current = await ctx.db.maintenanceOrder.findUniqueOrThrow({ where: { id } });
  const completedAt = new Date();
  // Tiempo muerto automático: una falla detiene el equipo desde que se reporta; un preventivo, desde que empieza el trabajo
  const stoppedAt = current.type === "CORRECTIVE" ? current.reportedAt : current.startedAt;
  const auto = stoppedAt ? Math.max(0, Math.round((completedAt.getTime() - stoppedAt.getTime()) / 60000)) : null;
  // Cierre, equipo liberado y siguiente preventivo: todo o nada
  return inTx(ctx, async (tx) => {
    const o = await transition(tx, id, ["IN_PROGRESS"], {
      status: "DONE", completedAt, signedAt: completedAt, resolution: d.resolution.trim(),
      signatureData: d.signatureData, signedByName: d.signedByName.trim(), executorSignatureData: d.executorSignatureData, executorName: d.executorName.trim(),
      downtimeMinutes: d.downtimeMinutes ?? auto,
    });
    await releaseEquipment(tx, o.equipmentId);
    await addActivity(tx, "maintenance_order", id, `Completada · recibió ${d.signedByName.trim()}`);
    if (o.type === "PREVENTIVE" && o.repeatDays) await scheduleNextPreventive(tx, o);
    return o;
  });
}

/** Día del siguiente preventivo: el programado + la frecuencia (no desde hoy); si ya pasó, el siguiente que no haya pasado. */
export function nextPreventiveDay(scheduled: Date | null, repeatDays: number, today = todayKey()) {
  let next = addDaysKey(scheduled ? dayKey(scheduled) : today, repeatDays);
  if (next < today) {
    const behind = Math.ceil((civil(today).getTime() - civil(next).getTime()) / (repeatDays * 86400_000));
    next = addDaysKey(next, behind * repeatDays);
  }
  return next;
}

/** Preventivo periódico: programa el siguiente, salvo que ya haya uno pendiente del mismo plan en el equipo. */
async function scheduleNextPreventive(ctx: ExecContext, o: { id: string; equipmentId: string; priority: string; description: string; assignedToId: string | null; scheduledAt: Date | null; repeatDays: number | null }) {
  const repeatDays = o.repeatDays!;
  const pending = await ctx.db.maintenanceOrder.findFirst({ where: { equipmentId: o.equipmentId, type: "PREVENTIVE", status: "PENDING", repeatDays, description: o.description, id: { not: o.id } }, select: { number: true } });
  if (pending) {
    await addActivity(ctx, "maintenance_order", o.id, `El siguiente preventivo ya está programado: ${pending.number}`);
    return null;
  }
  const member = o.assignedToId && (await ctx.db.membership.findFirst({ where: { userId: o.assignedToId, status: "ACTIVE" }, select: { id: true } }));
  const next = await createMaintenanceOrder(ctx, { equipmentId: o.equipmentId, type: "PREVENTIVE", priority: o.priority, description: o.description, assignedToId: member ? o.assignedToId! : undefined, scheduledAt: nextPreventiveDay(o.scheduledAt, repeatDays), repeatDays });
  await addActivity(ctx, "maintenance_order", o.id, `Siguiente preventivo: ${next.number} para el ${dayKey(next.scheduledAt!)}`);
  return next;
}

export async function cancelMaintenanceOrder(ctx: ExecContext, id: string) {
  const before = await ctx.db.maintenanceOrder.findUniqueOrThrow({ where: { id } });
  const o = await transition(ctx, id, OPEN, { status: "CANCELLED" });
  // Cancelar un preventivo que no había empezado no dice nada sobre el estado del equipo
  if (before.type === "CORRECTIVE" || before.status === "IN_PROGRESS") await releaseEquipment(ctx, o.equipmentId);
  await addActivity(ctx, "maintenance_order", id, "Orden cancelada");
  return o;
}

/** Molde enviado a mantenimiento desde Moldes: asegura su equipo y abre una correctiva (una sola abierta). */
export async function openMoldRepair(ctx: ExecContext, moldId: string) {
  const mold = await ctx.db.mold.findUniqueOrThrow({ where: { id: moldId } });
  const eq = (await ctx.db.equipment.findFirst({ where: { moldId } })) ?? await moldEquipment(ctx, mold);
  const open = await ctx.db.maintenanceOrder.count({ where: { equipmentId: eq.id, ...STOPS } });
  if (open > 0) return null;
  return createMaintenanceOrder(ctx, { equipmentId: eq.id, type: "CORRECTIVE", priority: "MEDIUM", description: `Reparación de molde ${mold.code} - ${mold.name} (enviado desde Moldes)` });
}

/**
 * Equipo del molde. Si ya existe un equipo con el código MOL-<código> sin molde vinculado (creado a mano),
 * se reutiliza y se vincula; si ese código es de otro molde, se usa MOL-<código>-2, -3…
 */
async function moldEquipment(ctx: ExecContext, mold: { id: string; code: string; name: string }) {
  const base = `MOL-${mold.code}`.toUpperCase();
  for (let i = 1; i < 50; i++) {
    const code = i === 1 ? base : `${base}-${i}`;
    const same = await ctx.db.equipment.findFirst({ where: { code } });
    if (!same) return ctx.db.equipment.create({ data: { organizationId: ctx.orgId, name: `Molde ${mold.name}`, code, type: "MOLD", moldId: mold.id } });
    if (!same.moldId) return ctx.db.equipment.update({ where: { id: same.id }, data: { moldId: mold.id, type: "MOLD" } });
  }
  throw new ValidationError({ code: `No se pudo crear el equipo del molde ${mold.code}: revisa los códigos MOL-${mold.code}` });
}

/** Molde a reparación: su estado y la orden correctiva quedan juntos (si algo falla, no cambia nada). */
export async function sendMoldToRepair(ctx: ExecContext, moldId: string) {
  const { setMoldStatus } = await import("./plant");
  return inTx(ctx, async (tx) => {
    await setMoldStatus(tx, moldId, "MAINTENANCE");
    return openMoldRepair(tx, moldId);
  });
}

// ── Repuestos y herramientas (productos del catálogo) ──

export async function createPart(ctx: ExecContext, d: { name: string; code: string; category: string; stock: number; minStock: number; unit?: string }) {
  if (!d.name.trim() || !d.code.trim()) throw new ValidationError({ name: "Nombre y código son obligatorios" });
  if (![d.stock, d.minStock].every((v) => Number.isInteger(v) && v >= 0)) throw new ValidationError({ stock: "Existencia y mínimo van en unidades enteras, desde cero" });
  const category = oneOf(d.category, PART_CATEGORIES, "categoría");
  const sku = d.code.trim().toUpperCase();
  if (await ctx.db.product.findFirst({ where: { sku }, select: { id: true } })) throw new ValidationError({ code: `Ya existe un producto con el código ${sku}` });
  if (d.stock > 0) {
    // Se revisa antes de crear: nunca queda un repuesto creado sin la existencia que se escribió
    if (!(await ctx.db.warehouse.count({ where: { active: true, kind: { not: "QUARANTINE" } } }))) throw new ValidationError({ stock: "Crea primero un almacén en Inventario para registrar la existencia inicial" });
    await assertCanAdjustDefault(ctx);
  }
  const p = await ctx.db.product.create({
    data: {
      organizationId: ctx.orgId, sku, name: d.name.trim(), category, unit: d.unit?.trim() || "UND",
      minStock: d.minStock, kind: "GOODS", canBeSold: false, canBePurchased: true,
    },
  });
  if (d.stock > 0) await quickMove(ctx, p.id, "ADJUST", d.stock, "Existencia inicial de repuesto");
  return p;
}

/** Entrada (+) o salida (−) de unidades en el almacén principal. */
export async function movePart(ctx: ExecContext, productId: string, delta: number, note?: string) {
  if (!Number.isInteger(delta) || delta === 0) throw new ValidationError({ delta: "Indica una cantidad entera distinta de cero" });
  const p = await ctx.db.product.findUniqueOrThrow({ where: { id: productId } });
  // Desde Mantenimiento solo se mueven repuestos y herramientas: la mercancía se mueve desde Inventario (con su costo y documento)
  if (!Object.values(PART_CATEGORIES).includes(p.category as never)) throw new ValidationError({ productId: `${p.name} no es un repuesto ni una herramienta: muévelo desde Inventario` });
  if (Number(p.stock) + delta < 0) throw new ValidationError({ delta: "No hay existencias suficientes" });
  return quickMove(ctx, p.id, delta > 0 ? "IN" : "OUT", Math.abs(delta), note || (delta > 0 ? "Entrada de repuesto" : "Consumo en mantenimiento"));
}

export async function createQuote(ctx: ExecContext, d: { supplierId?: string; supplier?: string; description: string; amount: number; maintenanceOrderId?: string }) {
  const sup = d.supplierId ? await ctx.db.supplier.findUniqueOrThrow({ where: { id: d.supplierId } }) : null;
  const name = sup?.name ?? d.supplier?.trim();
  if (!name || !d.description.trim()) throw new ValidationError({ supplier: "Proveedor y descripción son obligatorios" });
  if (!Number.isFinite(d.amount) || d.amount < 0) throw new ValidationError({ amount: "Monto inválido" });
  if (d.maintenanceOrderId) await ctx.db.maintenanceOrder.findUniqueOrThrow({ where: { id: d.maintenanceOrderId } });
  return ctx.db.maintenanceQuote.create({ data: { organizationId: ctx.orgId, supplierId: sup?.id ?? null, supplier: name, description: d.description.trim(), amount: Math.round(d.amount), maintenanceOrderId: d.maintenanceOrderId || null } });
}

/** De qué estado se puede llegar a cada uno: una cotización comprada no vuelve atrás. */
const QUOTE_FROM: Record<string, string[]> = {
  REQUESTED: ["REJECTED"], APPROVED: ["REQUESTED"], REJECTED: ["REQUESTED", "APPROVED"], PURCHASED: ["APPROVED"],
};
/** A qué estados puede pasar una cotización desde cada uno (para mostrar solo esas opciones). */
export const QUOTE_NEXT: Record<string, string[]> = Object.fromEntries(Object.keys(QUOTE_FROM).map((from) => [from, Object.keys(QUOTE_FROM).filter((to) => QUOTE_FROM[to].includes(from))]));

export async function setQuoteStatus(ctx: ExecContext, id: string, status: string) {
  const to = oneOf(status, LABELS.quoteStatus, "estado");
  const q = await ctx.db.maintenanceQuote.findUniqueOrThrow({ where: { id } });
  if (q.status === to) return q;
  const label = (k: string) => LABELS.quoteStatus[k as keyof typeof LABELS.quoteStatus]?.[0] ?? k;
  if (!QUOTE_FROM[to].includes(q.status)) {
    throw new ValidationError({ status: q.status === "PURCHASED" ? "La cotización ya se compró: no cambia de estado" : to === "PURCHASED" ? "Aprueba la cotización antes de marcarla como comprada" : `Una cotización ${label(q.status).toLowerCase()} no pasa a ${label(to).toLowerCase()}` });
  }
  const changed = await ctx.db.maintenanceQuote.updateMany({ where: { id, status: q.status }, data: { status: to } });
  if (changed.count !== 1) throw new ValidationError({ status: "La cotización cambió mientras tanto, recarga la página" });
  return ctx.db.maintenanceQuote.findUniqueOrThrow({ where: { id } });
}

/** Día de Bogotá de un momento real. */
const bogotaDay = (d: Date) => dayKey(new Date(d.getTime() - 5 * 3600_000));
const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * Indicadores de mantenimiento del periodo (`range`: momentos reales, días de Bogotá).
 * - MTTR: horas promedio de reparación de las correctivas cerradas (desde que se reporta la falla hasta cerrarla).
 * - MTBF: horas promedio entre una falla y la siguiente del mismo equipo (fallas reportadas en el periodo).
 * - Disponibilidad: tiempo que los equipos estuvieron operando / tiempo del periodo (paradas sin contar dos veces).
 * - Costo: repuestos usados (sin los devueltos) + cotizaciones aprobadas o compradas de las órdenes.
 * - Cumplimiento preventivo: preventivos programados en el periodo hechos a más tardar el día programado.
 */
export async function maintenanceKpis(ctx: ExecContext, range: { gte: Date; lte: Date }) {
  const now = new Date();
  const end = range.lte < now ? range.lte : now;
  const [openOrders, byType, done, equipmentDown, parts, equipmentCount, corrective, stops, due] = await Promise.all([
    ctx.db.maintenanceOrder.count({ where: { status: { in: OPEN } } }),
    ctx.db.maintenanceOrder.groupBy({ by: ["type"], where: { reportedAt: range }, _count: { _all: true } }),
    ctx.db.maintenanceOrder.aggregate({ where: { status: "DONE", completedAt: range }, _count: { _all: true }, _sum: { downtimeMinutes: true } }),
    ctx.db.equipment.count({ where: { status: { in: ["DOWN", "MAINTENANCE"] } } }),
    ctx.db.product.findMany({ where: { category: { in: Object.keys(PART_CATEGORIES) }, active: true }, select: { stock: true, minStock: true } }),
    ctx.db.equipment.count({ where: { createdAt: { lte: end } } }),
    ctx.db.maintenanceOrder.findMany({ where: { type: "CORRECTIVE", status: { not: "CANCELLED" }, reportedAt: { lte: range.lte } }, select: { equipmentId: true, reportedAt: true, completedAt: true, downtimeMinutes: true, status: true }, orderBy: { reportedAt: "asc" } }),
    // Paradas que tocan el periodo: una falla desde que se reporta; un preventivo desde que empieza
    ctx.db.maintenanceOrder.findMany({
      where: { status: { not: "CANCELLED" }, OR: [{ completedAt: null }, { completedAt: { gte: range.gte } }], AND: [{ OR: [{ type: "CORRECTIVE", reportedAt: { lte: end } }, { type: "PREVENTIVE", startedAt: { lte: end } }] }] },
      select: { equipmentId: true, type: true, reportedAt: true, startedAt: true, completedAt: true, status: true },
    }),
    ctx.db.maintenanceOrder.findMany({ where: { type: "PREVENTIVE", status: { not: "CANCELLED" }, scheduledAt: range }, select: { status: true, scheduledAt: true, completedAt: true } }),
  ]);

  // MTTR
  const repaired = corrective.filter((o) => o.status === "DONE" && o.completedAt && o.completedAt >= range.gte && o.completedAt <= range.lte);
  const repairMin = repaired.map((o) => o.downtimeMinutes ?? Math.max(0, (o.completedAt!.getTime() - o.reportedAt.getTime()) / 60000));
  const mttr = repairMin.length ? repairMin.reduce((a, b) => a + b, 0) / repairMin.length / 60 : 0;

  // MTBF: brechas entre fallas consecutivas del mismo equipo cuya segunda falla cae en el periodo
  const lastFailure = new Map<string, Date>(), gaps: number[] = [];
  for (const o of corrective) {
    const prev = lastFailure.get(o.equipmentId);
    if (prev && o.reportedAt >= range.gte) gaps.push((o.reportedAt.getTime() - prev.getTime()) / 3600_000);
    lastFailure.set(o.equipmentId, o.reportedAt);
  }
  const mtbf = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;

  // Disponibilidad: por equipo se unen los intervalos detenidos (recortados al periodo)
  const periodMs = Math.max(0, end.getTime() - range.gte.getTime());
  const byEq = new Map<string, [number, number][]>();
  for (const o of stops) {
    const from = o.type === "CORRECTIVE" ? o.reportedAt : o.startedAt;
    if (!from) continue;
    const a = Math.max(from.getTime(), range.gte.getTime()), b = Math.min((o.completedAt ?? now).getTime(), end.getTime());
    if (b > a) byEq.set(o.equipmentId, [...(byEq.get(o.equipmentId) ?? []), [a, b]]);
  }
  let downMs = 0;
  for (const list of byEq.values()) {
    list.sort((x, y) => x[0] - y[0]);
    let [ca, cb] = list[0];
    for (const [a, b] of list.slice(1)) {
      if (a <= cb) cb = Math.max(cb, b);
      else { downMs += cb - ca; [ca, cb] = [a, b]; }
    }
    downMs += cb - ca;
  }
  const totalMs = periodMs * equipmentCount;
  const availability = totalMs > 0 ? Math.max(0, 100 * (1 - downMs / totalMs)) : 100;

  // Costo de mantenimiento del periodo
  const costs = await maintenanceCostByEquipment(ctx, range);
  const totalCost = costs.reduce((s, c) => s + c.total, 0);

  // Cumplimiento preventivo: hechos a más tardar el día programado / programados en el periodo (que ya vencieron)
  const today = todayKey();
  const dueNow = due.filter((o) => dayKey(o.scheduledAt!) <= today);
  const onTime = dueNow.filter((o) => o.status === "DONE" && o.completedAt && bogotaDay(o.completedAt) <= dayKey(o.scheduledAt!)).length;

  return {
    ordenesAbiertas: openOrders,
    preventivas: byType.find((t) => t.type === "PREVENTIVE")?._count._all ?? 0,
    correctivas: byType.find((t) => t.type === "CORRECTIVE")?._count._all ?? 0,
    completadas: done._count._all,
    tiempoMuertoMin: done._sum.downtimeMinutes ?? 0,
    equiposFueraServicio: equipmentDown,
    itemsBajoMinimo: parts.filter((p) => Number(p.stock) <= Number(p.minStock)).length,
    mttrHoras: round1(mttr),
    mtbfHoras: round1(mtbf),
    disponibilidadPct: round1(availability),
    costoMantenimiento: Math.round(totalCost),
    costoPorEquipo: costs.length ? Math.round(totalCost / costs.length) : 0,
    preventivosProgramados: dueNow.length,
    cumplimientoPreventivoPct: dueNow.length ? round1((onTime / dueNow.length) * 100) : 0,
  };
}

/**
 * Costo de mantenimiento por equipo en el periodo: repuestos consumidos (al costo del producto, sin los
 * devueltos) + cotizaciones aprobadas o compradas ligadas a sus órdenes. Solo equipos con costo.
 */
export async function maintenanceCostByEquipment(ctx: ExecContext, range: { gte: Date; lte: Date }) {
  const [moves, quotes] = await Promise.all([
    ctx.db.transfer.findMany({ where: { sourceType: "maintenance_order", status: "done", doneAt: range }, select: { id: true, sourceId: true, lines: { select: { productId: true, doneQty: true } } } }),
    ctx.db.maintenanceQuote.findMany({ where: { status: { in: ["APPROVED", "PURCHASED"] }, maintenanceOrderId: { not: null }, createdAt: range }, select: { maintenanceOrderId: true, amount: true } }),
  ]);
  const undone = new Set((await ctx.db.transfer.findMany({ where: { sourceType: "reversal", sourceId: { in: moves.map((t) => t.id) }, status: "done" }, select: { sourceId: true } })).map((t) => t.sourceId));
  const kept = moves.filter((t) => !undone.has(t.id));
  const orderIds = [...new Set([...kept.map((t) => t.sourceId!), ...quotes.map((q) => q.maintenanceOrderId!)])];
  const [orders, products] = await Promise.all([
    ctx.db.maintenanceOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, equipmentId: true } }),
    ctx.db.product.findMany({ where: { id: { in: [...new Set(kept.flatMap((t) => t.lines.map((l) => l.productId)))] } }, select: { id: true, cost: true } }),
  ]);
  const eqOf = new Map(orders.map((o) => [o.id, o.equipmentId]));
  const cost = new Map(products.map((p) => [p.id, Number(p.cost ?? 0)]));
  const out = new Map<string, { parts: number; quotes: number }>();
  const add = (orderId: string | null, k: "parts" | "quotes", v: number) => {
    const eq = orderId && eqOf.get(orderId);
    if (!eq) return;
    const cur = out.get(eq) ?? { parts: 0, quotes: 0 };
    cur[k] += v;
    out.set(eq, cur);
  };
  for (const t of kept) for (const l of t.lines) add(t.sourceId, "parts", Number(l.doneQty) * (cost.get(l.productId) ?? 0));
  for (const q of quotes) add(q.maintenanceOrderId, "quotes", Number(q.amount));
  const eqs = new Map((await ctx.db.equipment.findMany({ where: { id: { in: [...out.keys()] } }, select: { id: true, code: true, name: true } })).map((e) => [e.id, e]));
  return [...out].map(([id, c]) => ({ equipmentId: id, code: eqs.get(id)?.code ?? "", name: eqs.get(id)?.name ?? "", parts: Math.round(c.parts), quotes: Math.round(c.quotes), total: Math.round(c.parts + c.quotes) }))
    .sort((a, b) => b.total - a.total);
}
