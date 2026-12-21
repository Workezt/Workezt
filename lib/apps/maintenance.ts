import type { ExecContext } from "@/lib/core/context";
import { nextNumber } from "@/lib/core/db";
import { addActivity, notify } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { assertCanAdjustDefault, assertWholeQuantities, moveNow, operationType, quickMove, virtualLocation } from "./stock";
import { addDaysKey, civil, dayKey, LABELS, oneOf, todayKey } from "./ops-shared";

/**
 * Mantenimiento: equipos (máquinas, moldes, herramientas, infraestructura), órdenes
 * preventivas/correctivas con firma de ejecución y de recibido, repuestos y cotizaciones.
 * Los repuestos y herramientas son productos del catálogo: sus existencias viven en Inventario.
 */
const OPEN = ["PENDING", "IN_PROGRESS"];
/** Órdenes que de verdad detienen el equipo: una falla abierta o un trabajo en ejecución (un preventivo futuro no). */
const STOPS = { OR: [{ status: "IN_PROGRESS" }, { status: "PENDING", type: "CORRECTIVE" }] };
export const PART_CATEGORIES = { Repuesto: "Repuesto", Herramienta: "Herramienta" } as const;

type EquipmentInput = { name: string; code: string; type: string; location?: string; workCenterId?: string; moldId?: string };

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
  return {
    name: d.name.trim(), code, type: oneOf(d.type, LABELS.equipmentType, "tipo"),
    location: d.location?.trim() || null, workCenterId: d.workCenterId || null, moldId: d.moldId || null,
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
  // Lo que escribe el técnico: en unidades que no se fraccionan (unidad, caja…) va entero
  await assertWholeQuantities(ctx, [{ productId, quantity }]);
  const wh = await ctx.db.warehouse.findUniqueOrThrow({ where: { id: warehouseId } });
  if (!wh.active || !wh.stockLocationId) throw new ValidationError({ warehouseId: `La bodega ${wh.name} está archivada: elige otra` });
  const [op, adj] = await Promise.all([operationType(ctx, wh.id, "INTERNAL"), virtualLocation(ctx, "ADJUSTMENT")]);
  const t = await moveNow(ctx, { operationTypeId: op.id, srcLocationId: wh.stockLocationId!, destLocationId: adj.id, lines: [{ productId, quantity }], origin: `Mantenimiento ${o.number}`, sourceType: "maintenance_order", sourceId: o.id });
  await addActivity(ctx, "maintenance_order", o.id, `Repuesto usado: ${quantity} ${p.unit} de ${p.name} (${t.number})`);
  return t;
}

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
  const auto = current.startedAt ? Math.round((completedAt.getTime() - current.startedAt.getTime()) / 60000) : null;
  const o = await transition(ctx, id, ["IN_PROGRESS"], {
    status: "DONE", completedAt, signedAt: completedAt, resolution: d.resolution.trim(),
    signatureData: d.signatureData, signedByName: d.signedByName.trim(), executorSignatureData: d.executorSignatureData, executorName: d.executorName.trim(),
    downtimeMinutes: d.downtimeMinutes ?? auto,
  });
  await releaseEquipment(ctx, o.equipmentId);
  await addActivity(ctx, "maintenance_order", id, `Completada · recibió ${d.signedByName.trim()}`);
  // Preventivo periódico: la siguiente queda programada desde hoy
  if (o.type === "PREVENTIVE" && o.repeatDays) {
    const member = o.assignedToId && (await ctx.db.membership.findFirst({ where: { userId: o.assignedToId, status: "ACTIVE" }, select: { id: true } }));
    const next = await createMaintenanceOrder(ctx, { equipmentId: o.equipmentId, type: "PREVENTIVE", priority: o.priority, description: o.description, assignedToId: member ? o.assignedToId! : undefined, scheduledAt: addDaysKey(todayKey(), o.repeatDays), repeatDays: o.repeatDays });
    await addActivity(ctx, "maintenance_order", id, `Siguiente preventivo: ${next.number} para el ${dayKey(next.scheduledAt!)}`);
  }
  return o;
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
  const eq = (await ctx.db.equipment.findFirst({ where: { moldId } }))
    ?? await ctx.db.equipment.create({ data: { organizationId: ctx.orgId, name: `Molde ${mold.name}`, code: `MOL-${mold.code}`.toUpperCase(), type: "MOLD", moldId } });
  const open = await ctx.db.maintenanceOrder.count({ where: { equipmentId: eq.id, ...STOPS } });
  if (open > 0) return null;
  return createMaintenanceOrder(ctx, { equipmentId: eq.id, type: "CORRECTIVE", priority: "MEDIUM", description: `Reparación de molde ${mold.code} - ${mold.name} (enviado desde Moldes)` });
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

export async function setQuoteStatus(ctx: ExecContext, id: string, status: string) {
  return ctx.db.maintenanceQuote.update({ where: { id }, data: { status: oneOf(status, LABELS.quoteStatus, "estado") } });
}

export async function maintenanceKpis(ctx: ExecContext, range: { gte: Date; lte: Date }) {
  const [openOrders, byType, done, equipmentDown, parts] = await Promise.all([
    ctx.db.maintenanceOrder.count({ where: { status: { in: OPEN } } }),
    ctx.db.maintenanceOrder.groupBy({ by: ["type"], where: { reportedAt: range }, _count: { _all: true } }),
    ctx.db.maintenanceOrder.aggregate({ where: { status: "DONE", completedAt: range }, _count: { _all: true }, _sum: { downtimeMinutes: true } }),
    ctx.db.equipment.count({ where: { status: { in: ["DOWN", "MAINTENANCE"] } } }),
    ctx.db.product.findMany({ where: { category: { in: Object.keys(PART_CATEGORIES) }, active: true }, select: { stock: true, minStock: true } }),
  ]);
  return {
    ordenesAbiertas: openOrders,
    preventivas: byType.find((t) => t.type === "PREVENTIVE")?._count._all ?? 0,
    correctivas: byType.find((t) => t.type === "CORRECTIVE")?._count._all ?? 0,
    completadas: done._count._all,
    tiempoMuertoMin: done._sum.downtimeMinutes ?? 0,
    equiposFueraServicio: equipmentDown,
    itemsBajoMinimo: parts.filter((p) => Number(p.stock) <= Number(p.minStock)).length,
  };
}
