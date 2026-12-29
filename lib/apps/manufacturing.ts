import { z } from "zod";
import type { ExecContext } from "@/lib/core/context";
import { nextNumber } from "@/lib/core/db";
import { parseDateKey } from "@/lib/core/parse";
import { getWorkflow, initialState, applyStatus } from "@/lib/core/workflow";
import { addActivity } from "@/lib/core/notify";
import { emitEvent } from "@/lib/core/events";
import { supplyAt } from "./replenishment";
import { ValidationError } from "./crm";
import { assertProductionReleased, recordedLots } from "./custom-chain";
import { assertWholeQuantities, defaultWarehouse, moveInTx, operationType, virtualLocation } from "./stock";
import { isTracked, lotExpired, type LotRequest } from "./lots";
import { todayKey } from "./ops-shared";
import { assignment } from "./work-areas";
import { unitAllowsDecimals } from "./units";
import { validPriceWhere } from "./supplier-prices";

/**
 * Manufactura: Listas de materiales (BoM normal o kit), órdenes de producción con
 * consumo de componentes y órdenes de trabajo por centro de trabajo.
 * Producir = consumir componentes (Existencias → Producción) + ingresar terminado (Producción → Existencias).
 */
const num = (v: unknown) => Number(v ?? 0);
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const OPEN = ["confirmed", "in_progress"];

export const BomInput = z.object({
  productId: z.string().min(1, "Selecciona el producto a fabricar"),
  code: z.string().optional(),
  type: z.enum(["NORMAL", "KIT"]).default("NORMAL"),
  quantity: z.coerce.number().positive("La cantidad que produce debe ser mayor que cero").default(1),
  lines: z.array(z.object({
    componentId: z.string().min(1), quantity: z.coerce.number().positive("Cantidad > 0"),
    scrapPct: z.coerce.number().min(0, "El desperdicio va de 0 a 100 %").max(100, "El desperdicio va de 0 a 100 %").default(0),
  })).min(1, "Agrega al menos un componente"),
  operations: z.array(z.object({ workCenterId: z.string().min(1), name: z.string().min(1), durationMinutes: z.coerce.number().int().positive() })).default([]),
});

export async function createBom(ctx: ExecContext, raw: unknown) {
  const p = BomInput.safeParse(raw);
  if (!p.success) throw new ValidationError(Object.fromEntries(p.error.issues.map((i) => [i.path.join("."), i.message])));
  const d = p.data;
  // «KIT» y «COMBO» marcan los kits de Productos: una lista manual con esa referencia quedaría tratada como kit
  if (["KIT", "COMBO"].includes((d.code ?? "").trim().toUpperCase())) throw new ValidationError({ code: "Las referencias KIT y COMBO están reservadas para los kits de Productos: usa otra" });
  if (d.lines.some((l) => l.componentId === d.productId)) throw new ValidationError({ lines: "Un producto no puede ser componente de sí mismo" });
  // El mismo componente en dos líneas se suma
  const qty = new Map<string, number>(), scrap = new Map<string, number>();
  for (const l of d.lines) {
    qty.set(l.componentId, Math.round(((qty.get(l.componentId) ?? 0) + l.quantity) * 10000) / 10000);
    scrap.set(l.componentId, Math.max(scrap.get(l.componentId) ?? 0, Math.round(l.scrapPct * 100) / 100));
  }
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: [d.productId, ...qty.keys()] } } })).map((p) => [p.id, p]));
  if (products.size !== qty.size + 1) throw new ValidationError({ lines: "Uno de los productos ya no existe" });
  const target = products.get(d.productId)!;
  if (target.kind === "SERVICE" || (d.type === "NORMAL" && target.kind !== "GOODS")) throw new ValidationError({ productId: `${target.name} no maneja inventario propio: no se puede fabricar` });
  const bad = [...qty.keys()].map((id) => products.get(id)!).filter((p) => p.kind !== "GOODS");
  if (bad.length) throw new ValidationError({ lines: `Los componentes deben ser productos con inventario: ${bad.map((p) => p.name).join(", ")}` });
  if (d.operations.length && (await ctx.db.workCenter.count({ where: { id: { in: d.operations.map((o) => o.workCenterId) } } })) !== new Set(d.operations.map((o) => o.workCenterId)).size) throw new ValidationError({ operations: "Centro de trabajo no encontrado" });
  // Lista circular: A lleva B y B lleva A nunca se podría planear
  const active = await ctx.db.bom.findMany({ where: { active: true }, include: { lines: { select: { componentId: true } } } });
  const uses = new Map<string, string[]>();
  for (const b of active) if (b.productId !== d.productId) uses.set(b.productId, [...(uses.get(b.productId) ?? []), ...b.lines.map((l) => l.componentId)]);
  const seen = new Set<string>(), queue = [...qty.keys()];
  while (queue.length) {
    const id = queue.pop()!;
    if (id === d.productId) throw new ValidationError({ lines: `Lista circular: uno de los componentes se fabrica a su vez con ${target.name}` });
    if (!seen.has(id)) { seen.add(id); queue.push(...(uses.get(id) ?? [])); }
  }
  const old = active.filter((b) => b.productId === d.productId && b.type === d.type);
  if (old.some((b) => ["KIT", "COMBO"].includes(b.code ?? ""))) throw new ValidationError({ productId: `${target.name} es un kit: cambia lo que lleva desde su ficha en Productos` });
  // Versión vigente única: la anterior se archiva y las órdenes ya creadas conservan sus componentes
  return ctx.db.$transaction(async (tx) => {
    if (old.length) await tx.bom.updateMany({ where: { id: { in: old.map((b) => b.id) } }, data: { active: false } });
    return tx.bom.create({
      data: {
        organizationId: ctx.orgId, productId: d.productId, code: d.code || null, type: d.type, quantity: d.quantity,
        lines: { create: [...qty].map(([componentId, quantity]) => ({ componentId, quantity, scrapPct: scrap.get(componentId) ?? 0 })) },
        operations: { create: d.operations.map((o, i) => ({ ...o, position: i })) },
      },
    });
  });
}

export async function archiveBom(ctx: ExecContext, id: string) {
  const b = await ctx.db.bom.findUniqueOrThrow({ where: { id } });
  if (["KIT", "COMBO"].includes(b.code ?? "")) throw new ValidationError({ id: "Los kits se administran desde su ficha en Productos" });
  await ctx.db.bom.update({ where: { id }, data: { active: false } });
}

export async function findBom(ctx: ExecContext, productId: string, type?: "NORMAL" | "KIT") {
  return ctx.db.bom.findFirst({ where: { productId, active: true, ...(type ? { type } : {}) }, include: { lines: true, operations: { orderBy: { position: "asc" } } }, orderBy: { type: "desc" } });
}

/**
 * `roundUp`: la cantidad la calculó el sistema (faltantes): en unidades que no se fraccionan se pide completa hacia arriba.
 * Si la escribió una persona, en esas unidades debe ser entera.
 */
export async function createProduction(ctx: ExecContext, d: { productId: string; quantity: number; warehouseId?: string; bomId?: string; origin?: string; scheduledAt?: string | Date; salesOrderId?: string; roundUp?: boolean }) {
  if (!Number.isFinite(d.quantity) || !(round3(d.quantity) > 0)) throw new ValidationError({ quantity: "La cantidad debe ser mayor que cero" });
  if (!Number.isInteger(round3(d.quantity))) {
    const unit = (await ctx.db.product.findUnique({ where: { id: d.productId }, select: { unit: true } }))?.unit ?? "";
    if (d.roundUp && !unitAllowsDecimals(unit)) d = { ...d, quantity: Math.ceil(round3(d.quantity)) };
    else await assertWholeQuantities(ctx, [{ productId: d.productId, quantity: round3(d.quantity) }]);
  }
  d = { ...d, quantity: round3(d.quantity) };
  const day = typeof d.scheduledAt === "string" && d.scheduledAt ? parseDateKey(d.scheduledAt.slice(0, 10)) : null;
  if (typeof d.scheduledAt === "string" && d.scheduledAt && !day) throw new ValidationError({ scheduledAt: "La fecha programada no es válida" });
  const bom = d.bomId
    ? await ctx.db.bom.findUnique({ where: { id: d.bomId }, include: { lines: true, operations: { orderBy: { position: "asc" } } } })
    : await findBom(ctx, d.productId, "NORMAL");
  if (!bom || bom.type !== "NORMAL" || bom.productId !== d.productId) throw new ValidationError({ bomId: "El producto no tiene una lista de materiales de fabricación" });
  const wh = d.warehouseId ? await ctx.db.warehouse.findUniqueOrThrow({ where: { id: d.warehouseId } }) : await defaultWarehouse(ctx);
  if (!wh.active || wh.kind === "QUARANTINE" || !wh.stockLocationId) throw new ValidationError({ warehouseId: `En ${wh.name} no se puede fabricar: elige una bodega activa` });
  const factor = d.quantity / num(bom.quantity);
  const wf = await getWorkflow(ctx.db, "production");
  const mo = await ctx.db.productionOrder.create({
    data: {
      organizationId: ctx.orgId, number: await nextNumber(ctx.db, ctx.orgId, "OP"), productId: d.productId, bomId: bom.id,
      quantity: d.quantity, warehouseId: wh.id, srcLocationId: wh.stockLocationId!, destLocationId: wh.stockLocationId!,
      origin: d.origin, salesOrderId: d.salesOrderId || null, scheduledAt: day ? new Date(day) : d.scheduledAt instanceof Date ? d.scheduledAt : new Date(), ownerId: ctx.actorId,
      status: initialState(wf, "draft"),
      // El desperdicio esperado de cada línea se pide de más: 10 con 5 % de desperdicio son 10,5
      components: { create: bom.lines.map((l) => ({ productId: l.componentId, required: Math.round(num(l.quantity) * factor * (1 + num(l.scrapPct) / 100) * 1000) / 1000 })) },
      workOrders: { create: bom.operations.map((o, i) => ({ workCenterId: o.workCenterId, name: o.name, expectedMinutes: Math.max(1, Math.round(o.durationMinutes * factor)), position: i })) },
    },
  });
  await emitEvent(ctx, "ProductionCreated", "production", mo.id, { number: mo.number, quantity: d.quantity });
  return mo;
}

export async function componentAvailability(ctx: ExecContext, productionId: string) {
  const mo = await ctx.db.productionOrder.findUniqueOrThrow({ where: { id: productionId }, include: { components: true } });
  const ids = mo.components.map((c) => c.productId);
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: ids } } })).map((p) => [p.id, p]));
  // Apartado: lo que aún deben consumir las órdenes abiertas programadas antes en la misma planta va primero
  const earlier = OPEN.includes(mo.status) || mo.status === "draft" ? await ctx.db.productionOrder.findMany({
    where: {
      id: { not: mo.id }, srcLocationId: mo.srcLocationId, status: { in: OPEN },
      OR: [{ scheduledAt: { lt: mo.scheduledAt } }, { scheduledAt: mo.scheduledAt, createdAt: { lt: mo.createdAt } }],
      components: { some: { productId: { in: ids } } },
    },
    select: { components: { where: { productId: { in: ids } }, select: { productId: true, required: true, consumed: true } } },
  }) : [];
  const reservedBy = new Map<string, number>();
  for (const c of earlier.flatMap((o) => o.components)) reservedBy.set(c.productId, round3((reservedBy.get(c.productId) ?? 0) + Math.max(0, num(c.required) - num(c.consumed))));
  return Promise.all(mo.components.map(async (c) => {
    const supply = await supplyAt(ctx, c.productId, mo.srcLocationId);
    const reserved = reservedBy.get(c.productId) ?? 0;
    const available = round3(Math.max(0, supply.onHand - supply.outgoing - reserved));
    const pending = round3(num(c.required) - num(c.consumed));
    return { id: c.id, productId: c.productId, name: products.get(c.productId)?.name ?? "", unit: products.get(c.productId)?.unit ?? "", required: num(c.required), consumed: num(c.consumed), pending, available, reserved, incoming: supply.incoming, quoted: supply.quoted, missing: round3(Math.max(0, pending - available)) };
  }));
}

/** Lotes elegidos al registrar producción. */
export type ProduceOpts = {
  /** Lotes de cada componente con seguimiento: productId → [{ lotId, qty }]; deben sumar lo que se consume */
  lots?: Record<string, { lotId: string; qty: number }[]>;
  /** Lote del terminado (productos por lote): si no se escribe se crea uno (SKU-AAAAMMDD-NN) */
  producedLot?: { name?: string; expiresAt?: Date | null };
  /** El formulario exige elegir los lotes de los componentes con seguimiento (sin esto: FEFO automático) */
  requireLots?: boolean;
};

type MoLike = { quantity: unknown; producedQty: unknown; components: { id: string; productId: string; required: unknown }[] };

/**
 * Lo que consume cada componente al producir `q` más: de lo ya producido a `produced`. Las metas se redondean
 * igual siempre, así la suma cuadra exacto con lo requerido al terminar.
 */
export function consumptionFor(mo: MoLike, q: number) {
  const produced = round3(num(mo.producedQty) + q);
  const target = (c: { required: unknown }, p: number) => round3((num(c.required) * p) / num(mo.quantity));
  return mo.components.map((c) => ({ c, qty: round3(target(c, produced) - target(c, num(mo.producedQty))) })).filter((x) => x.qty > 0);
}

/**
 * Para el formulario de producción: por cada componente con lote, los lotes disponibles en la planta (sin vencer)
 * ordenados FEFO (vence primero; si no tienen vencimiento, el más antiguo) y la sugerencia para `qty`;
 * y el lote sugerido para el terminado.
 */
export async function productionLotPlan(ctx: ExecContext, productionId: string, qty?: number) {
  const mo = await ctx.db.productionOrder.findUniqueOrThrow({ where: { id: productionId }, include: { components: true } });
  const remaining = round3(num(mo.quantity) - num(mo.producedQty));
  const q = qty === undefined ? remaining : round3(qty);
  const ids = [...new Set([mo.productId, ...mo.components.map((c) => c.productId)])];
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, sku: true, unit: true, tracking: true } })).map((p) => [p.id, p]));
  const trackedIds = mo.components.map((c) => c.productId).filter((id) => isTracked(products.get(id)?.tracking));
  const quants = trackedIds.length ? await ctx.db.lotQuant.findMany({ where: { productId: { in: trackedIds }, locationId: mo.srcLocationId, quantity: { gt: 0 } }, include: { lot: true } }) : [];
  const usable = quants.filter((x) => !lotExpired(x.lot.expiresAt))
    .sort((a, b) => (a.lot.expiresAt?.getTime() ?? Infinity) - (b.lot.expiresAt?.getTime() ?? Infinity) || a.lot.createdAt.getTime() - b.lot.createdAt.getTime());
  const need = new Map((q > 0 && q <= remaining ? consumptionFor(mo, q) : []).map((x) => [x.c.productId, x.qty]));
  const recorded = trackedIds.length ? await recordedLots(ctx, mo) : new Map<string, { lotId: string; name: string; record: string }[]>();
  const components = mo.components.filter((c) => trackedIds.includes(c.productId)).map((c) => {
    const p = products.get(c.productId)!;
    // Primero los lotes que ya se anotaron en los registros ligados a la orden; el resto, por vencimiento
    const noted = recorded.get(c.productId) ?? [];
    const lots = usable.filter((x) => x.productId === c.productId).map((x) => ({ lotId: x.lotId, name: x.lot.name, expiresAt: x.lot.expiresAt, available: num(x.quantity), recordedIn: noted.find((r) => r.lotId === x.lotId)?.record ?? null }))
      .sort((a, b) => Number(!!b.recordedIn) - Number(!!a.recordedIn));
    let left = need.get(c.productId) ?? 0;
    const suggested = lots.map((l) => { const take = round3(Math.max(0, Math.min(l.available, left))); left = round3(left - take); return { lotId: l.lotId, qty: take }; }).filter((x) => x.qty > 0);
    return { productId: c.productId, name: p.name, sku: p.sku, unit: p.unit, tracking: p.tracking, required: num(c.required), need: need.get(c.productId) ?? 0, lots, suggested, short: left, unavailable: noted.filter((r) => !lots.some((l) => l.lotId === r.lotId)) };
  });
  const fin = products.get(mo.productId)!;
  const minExpiry = components.flatMap((c) => c.suggested.map((s) => c.lots.find((l) => l.lotId === s.lotId)?.expiresAt)).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  return {
    quantity: num(mo.quantity), producedQty: num(mo.producedQty), remaining,
    components,
    finished: { productId: fin.id, name: fin.name, unit: fin.unit, tracking: fin.tracking, suggestedName: fin.tracking === "lot" ? await suggestLotName(ctx.db, fin) : null, suggestedExpiry: minExpiry },
  };
}

/** Lotes de terminado: SKU-AAAAMMDD-NN (día de Colombia), el siguiente que no exista. */
async function suggestLotName(db: ExecContext["db"], p: { id: string; sku: string }, offset = 0) {
  const prefix = `${(p.sku || "LOTE").replace(/[^\w.-]+/g, "").slice(0, 30) || "LOTE"}-${todayKey().replace(/-/g, "")}-`;
  const taken = await db.stockLot.findMany({ where: { productId: p.id, name: { startsWith: prefix } }, select: { name: true } });
  const max = taken.reduce((m, l) => Math.max(m, Number(l.name.slice(prefix.length)) || 0), 0);
  return `${prefix}${String(max + 1 + offset).padStart(2, "0")}`;
}

/** Crea el lote del terminado sin chocar con otro registro al mismo tiempo (si el nombre ya existe, toma el siguiente). */
async function createProducedLot(db: ExecContext["db"], orgId: string, p: { id: string; sku: string }, expiresAt: Date | null) {
  for (let i = 0; i < 20; i++) {
    const name = await suggestLotName(db, p, i);
    const [lot] = await db.stockLot.createManyAndReturn({ data: [{ organizationId: orgId, productId: p.id, name, expiresAt }], skipDuplicates: true });
    if (lot) return lot;
  }
  throw new ValidationError({ producedLot: "No se pudo crear el lote del terminado. Intenta de nuevo." });
}

type MovedLot = { lotId: string; name: string; qty: number };
const lotsOf = (v: unknown) => (Array.isArray(v) ? (v as MovedLot[]) : []);

/** Registra producción (total o parcial): consume componentes proporcionalmente e ingresa el terminado. */
export async function produce(ctx: ExecContext, productionId: string, qty?: number, opts: ProduceOpts = {}) {
  const mo = await ctx.db.productionOrder.findUniqueOrThrow({ where: { id: productionId }, include: { components: true, workOrders: true } });
  if (!OPEN.includes(mo.status)) throw new ValidationError({ status: "La orden debe estar confirmada o en proceso" });
  const remaining = round3(num(mo.quantity) - num(mo.producedQty));
  const q = qty === undefined ? remaining : round3(qty);
  if (!Number.isFinite(q) || q <= 0) throw new ValidationError({ quantity: "Cantidad a producir inválida" });
  if (q > remaining) throw new ValidationError({ quantity: `A esta orden le faltan ${remaining}: registra hasta esa cantidad o crea otra orden por el excedente` });
  // Lo que escribe la persona va entero en unidades que no se fraccionan; cerrar lo que falta siempre se puede
  if (q !== remaining) await assertWholeQuantities(ctx, [{ productId: mo.productId, quantity: q }]);
  const produced = round3(num(mo.producedQty) + q);
  // Terminar puede exigir un registro liberado: se revisa antes de consumir nada (y otra vez al apartar la cantidad)
  const completes = produced >= num(mo.quantity);
  if (completes) await assertProductionReleased(ctx, mo);
  const prodLoc = await virtualLocation(ctx, "PRODUCTION");
  const op = await operationType(ctx, mo.warehouseId, "MANUFACTURING");
  // Consumo de lo que se aparta (de lo ya producido a `produced`), no de `consumed` leído antes: dos registros a la vez no consumen dos veces
  const consume = consumptionFor(mo, q);

  // Lotes: los elegidos se revisan antes de mover nada (existen, son del componente y suman lo que se consume)
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: [mo.productId, ...consume.map((x) => x.c.productId)] } }, select: { id: true, name: true, sku: true, tracking: true } })).map((p) => [p.id, p]));
  const picked = Object.values(opts.lots ?? {}).flat().filter((x) => num(x.qty) > 0);
  const chosenLots = new Map((picked.length ? await ctx.db.stockLot.findMany({ where: { id: { in: [...new Set(picked.map((x) => x.lotId))] } }, select: { id: true, name: true, productId: true, expiresAt: true } }) : []).map((l) => [l.id, l]));
  const lotRequests = new Map<string, LotRequest[]>();
  // Solo se exige elegir si hay lotes vigentes en la planta (los vencidos no pueden ir a producción)
  const withLotStock = opts.requireLots
    ? new Set((await ctx.db.lotQuant.findMany({ where: { productId: { in: consume.map((x) => x.c.productId) }, locationId: mo.srcLocationId, quantity: { gt: 0 } }, select: { productId: true, lot: { select: { expiresAt: true } } } }))
      .filter((x) => !lotExpired(x.lot.expiresAt)).map((x) => x.productId))
    : new Set<string>();
  for (const x of consume) {
    const p = products.get(x.c.productId);
    if (!p || !isTracked(p.tracking)) continue;
    const sel = (opts.lots?.[p.id] ?? []).map((s) => ({ lotId: s.lotId, qty: round3(num(s.qty)) })).filter((s) => s.qty > 0);
    if (!sel.length) {
      if (opts.requireLots && withLotStock.has(p.id)) throw new ValidationError({ lots: `Elige de qué lotes de ${p.name} sale el consumo (${x.qty})` });
      continue; // sin elegir: FEFO automático
    }
    const reqs: LotRequest[] = [];
    for (const s of sel) {
      const lot = chosenLots.get(s.lotId);
      if (!lot || lot.productId !== p.id) throw new ValidationError({ lots: `Uno de los lotes elegidos no es de ${p.name}` });
      const same = reqs.find((r) => r.name === lot.name);
      if (same) same.qty = round3(same.qty + s.qty); else reqs.push({ name: lot.name, qty: s.qty });
    }
    const total = round3(reqs.reduce((s, r) => s + r.qty, 0));
    if (total !== x.qty) throw new ValidationError({ lots: `Los lotes de ${p.name} suman ${total} y se consumen ${x.qty}` });
    lotRequests.set(p.id, reqs);
  }
  const fin = products.get(mo.productId)!;
  const wantName = fin.tracking === "lot" ? opts.producedLot?.name?.trim().slice(0, 80) : undefined;
  const wantExpiry = opts.producedLot?.expiresAt ?? null;

  const after: ((c: ExecContext) => Promise<void>)[] = [];
  await ctx.db.$transaction(async (t) => {
    const tx = t as unknown as ExecContext["db"];
    const inTx: ExecContext = { ...ctx, db: tx };
    // Se aparta la cantidad antes de mover: un doble clic o dos operarios a la vez no producen dos veces
    const claimed = await tx.productionOrder.updateMany({ where: { id: mo.id, status: { in: OPEN }, producedQty: mo.producedQty }, data: { producedQty: produced, ...(mo.startedAt ? {} : { startedAt: new Date() }) } });
    if (claimed.count !== 1) throw new ValidationError({ status: "Otra persona acaba de registrar producción en esta orden. Recarga la página." });
    if (completes) await assertProductionReleased(inTx, mo);
    const doc = { operationTypeId: op.id, origin: mo.number, sourceType: "production", sourceId: mo.id };
    // Todo o nada: componentes, terminado y genealogía en la misma transacción
    let used: { id: string; lines: { productId: string; doneQty: unknown; lots: unknown }[] } | null = null;
    if (consume.length) {
      const m = await moveInTx(inTx, { ...doc, srcLocationId: mo.srcLocationId, destLocationId: prodLoc.id, lines: consume.map((x) => ({ productId: x.c.productId, quantity: x.qty })) },
        (lines) => ({ lots: Object.fromEntries(lines.filter((l) => lotRequests.has(l.productId)).map((l) => [l.id, lotRequests.get(l.productId)!])) })); // falla si faltan componentes
      after.push(m.after);
      used = { id: m.transfer.id, lines: await tx.transferLine.findMany({ where: { transferId: m.transfer.id }, select: { productId: true, doneQty: true, lots: true } }) };
    }
    const consumedLots = used ? used.lines.flatMap((l) => lotsOf(l.lots)) : [];
    // Lote del terminado: el escrito (existente o nuevo) o uno nuevo; vence cuando vence el primero de sus materiales
    let finLot: { name: string } | null = null;
    if (fin.tracking === "lot") {
      const expiry = wantExpiry ?? (consumedLots.length ? (await tx.stockLot.findMany({ where: { id: { in: consumedLots.map((x) => x.lotId) }, expiresAt: { not: null } }, select: { expiresAt: true }, orderBy: { expiresAt: "asc" }, take: 1 }))[0]?.expiresAt ?? null : null);
      if (wantName) {
        const existing = await tx.stockLot.findFirst({ where: { productId: fin.id, name: { equals: wantName, mode: "insensitive" } } });
        if (existing) {
          if (!existing.expiresAt && expiry) await tx.stockLot.updateMany({ where: { id: existing.id, expiresAt: null }, data: { expiresAt: expiry } });
          finLot = existing;
        } else finLot = await tx.stockLot.create({ data: { organizationId: ctx.orgId, productId: fin.id, name: wantName, expiresAt: expiry } });
      } else finLot = await createProducedLot(tx, ctx.orgId, fin, expiry);
    }
    const out = await moveInTx(inTx, { ...doc, srcLocationId: prodLoc.id, destLocationId: mo.destLocationId, lines: [{ productId: mo.productId, quantity: q }] },
      (lines) => (finLot ? { lots: { [lines[0].id]: [{ name: finLot.name, qty: q }] } } : {}));
    after.push(out.after);
    const outLines = await tx.transferLine.findMany({ where: { transferId: out.transfer.id }, select: { lots: true } });
    // Genealogía: cada lote consumido en este registro → cada lote producido en él (en proporción)
    const producedLots = outLines.flatMap((l) => lotsOf(l.lots));
    const outputs = producedLots.length ? producedLots.map((x) => ({ lotId: x.lotId as string | null, qty: x.qty })) : [{ lotId: null, qty: q }];
    const inputs = (used?.lines ?? []).flatMap((l) => {
      const lots = lotsOf(l.lots);
      const rest = round3(num(l.doneQty) - lots.reduce((s, x) => s + x.qty, 0));
      return [...lots.map((x) => ({ productId: l.productId, lotId: x.lotId as string | null, qty: x.qty })), ...(rest > 0 ? [{ productId: l.productId, lotId: null, qty: rest }] : [])];
    });
    if (producedLots.length || consumedLots.length) {
      const rows = inputs.flatMap((i) => outputs.filter((o) => i.lotId || o.lotId).map((o) => ({
        organizationId: ctx.orgId, productionOrderId: mo.id, consumeTransferId: used?.id ?? null, produceTransferId: out.transfer.id,
        consumedLotId: i.lotId, consumedProductId: i.productId, qty: round3((i.qty * o.qty) / q), producedLotId: o.lotId, producedProductId: mo.productId, producedQty: o.qty,
      })));
      if (rows.length) await tx.lotLink.createMany({ data: rows });
    }
    for (const x of consume) await tx.productionComponent.update({ where: { id: x.c.id }, data: { consumed: { increment: x.qty } } });
  }, { timeout: 30_000 });
  for (const f of after) await f(ctx);
  await markStarted(ctx, mo.id, "Producción registrada");

  // Costo real unitario = componentes (a costo) / cantidad
  const comps = await ctx.db.product.findMany({ where: { id: { in: consume.map((x) => x.c.productId) } } });
  const cost = consume.reduce((s, x) => s + x.qty * num(comps.find((p) => p.id === x.c.productId)?.cost), 0) / q;
  await addActivity(ctx, "production", mo.id, `Producidas ${q} unidades · costo de materiales ${Math.round(cost).toLocaleString("es-CO")} c/u`);
  // Costo promedio ponderado del terminado (como en una compra recibida): lo que había a su costo + lo producido
  // al costo de sus materiales. Sin esto el terminado queda en costo 0 y Finanzas, Ventas y Analytics muestran
  // margen del 100 %, y un subensamble se consume a costo 0. La mano de obra no se suma: ya es costo de nómina.
  if (cost > 0) {
    const fin = await ctx.db.product.findUnique({ where: { id: mo.productId }, select: { cost: true, stock: true } });
    const onTheWay = (await (await import("./stock")).transitQty(ctx, [mo.productId])).get(mo.productId) ?? 0;
    const before = Math.max(0, num(fin?.stock) - q + onTheWay), old = num(fin?.cost);
    const avg = Math.round((((before > 0 && old > 0 ? before * old : 0) + q * cost) / ((before > 0 && old > 0 ? before : 0) + q)) * 100) / 100;
    if (fin && avg !== old) await ctx.db.product.update({ where: { id: mo.productId }, data: { cost: avg } });
  }

  if (completes) {
    // Terminada completa: las operaciones sin cronometrar se hicieron; se cargan con su tiempo real o el estándar
    await finishWorkOrders(ctx, mo.id, "standard");
    await applyStatus(ctx, "production", mo.id, "done", "Producción completa").catch((e) => {
      // Otra persona la cerró al tiempo: ya quedó terminada
      if (!(e instanceof ValidationError)) throw e;
    });
  }
  return { produced: q };
}

/** Pasa a «en proceso» solo si sigue confirmada: nunca reabre una orden que otra persona cerró o canceló. */
async function markStarted(ctx: ExecContext, id: string, source: string) {
  await applyStatus(ctx, "production", id, "in_progress", source, "confirmed").catch((e) => {
    if (!(e instanceof ValidationError)) throw e;
  });
}

/**
 * Cierra las operaciones abiertas de una orden que termina. La que estaba en curso carga los minutos
 * transcurridos. La que no empezó: si la orden se completó se hizo (tiempo estándar); si se cerró
 * parcial, no se trabajó (0 minutos) y no carga mano de obra.
 */
async function finishWorkOrders(ctx: ExecContext, productionId: string, pending: "standard" | "zero") {
  const open = await ctx.db.workOrder.findMany({ where: { productionId, status: { not: "done" } } });
  const now = new Date();
  for (const w of open) {
    const realMinutes = w.status === "in_progress" && w.startedAt ? Math.max(1, Math.round((now.getTime() - w.startedAt.getTime()) / 60000))
      : w.realMinutes > 0 ? w.realMinutes : pending === "standard" ? w.expectedMinutes : 0;
    await ctx.db.workOrder.updateMany({ where: { id: w.id, status: w.status }, data: { status: "done", doneAt: now, realMinutes } });
  }
}

/** Termina una orden que no se va a completar: sin producción se cancela; con producción parcial cierra por lo hecho. */
export async function closeProduction(ctx: ExecContext, productionId: string, reason: string) {
  if (!reason.trim()) throw new ValidationError({ reason: "Escribe por qué se cierra la orden" });
  const mo = await ctx.db.productionOrder.findUniqueOrThrow({ where: { id: productionId } });
  if (!OPEN.includes(mo.status)) throw new ValidationError({ status: "Solo se cierran órdenes confirmadas o en proceso" });
  const made = num(mo.producedQty);
  // El cambio solo aplica si la orden sigue como se leyó: si alguien registró producción mientras tanto,
  // no se cancela una orden con unidades hechas (setStatus lo exige con producedQty = 0)
  await applyStatus(ctx, "production", mo.id, made > 0 ? "done" : "canceled", reason.trim().slice(0, 200));
  if (made > 0) {
    await finishWorkOrders(ctx, mo.id, "zero");
    const now = num((await ctx.db.productionOrder.findUniqueOrThrow({ where: { id: mo.id }, select: { producedQty: true } })).producedQty);
    await addActivity(ctx, "production", mo.id, `Cerrada con ${now} de ${num(mo.quantity)}: ${reason.trim().slice(0, 200)}`);
    return { made: now };
  }
  return { made };
}

/**
 * Costo de la orden: materiales (consumidos, o previstos si aún no se consumen) a costo del componente
 * + mano de obra y máquina (minutos reales, o esperados si la operación no ha terminado, × costo por hora del centro).
 */
export async function productionCost(ctx: ExecContext, productionId: string) {
  const mo = await ctx.db.productionOrder.findUniqueOrThrow({ where: { id: productionId }, include: { components: true, workOrders: true } });
  const [products, centers] = await Promise.all([
    ctx.db.product.findMany({ where: { id: { in: mo.components.map((c) => c.productId) } }, select: { id: true, cost: true } }),
    ctx.db.workCenter.findMany({ where: { id: { in: mo.workOrders.flatMap((w) => (w.machineId ? [w.workCenterId, w.machineId] : [w.workCenterId])) } }, select: { id: true, costPerHour: true } }),
  ]);
  const cost = new Map(products.map((p) => [p.id, num(p.cost)]));
  const rate = new Map(centers.map((c) => [c.id, num(c.costPerHour)]));
  // La máquina usada, si tiene su propio costo por hora; si no, el del centro o área
  const rateOf = (w: (typeof mo.workOrders)[number]) => (w.machineId && rate.get(w.machineId)) || (rate.get(w.workCenterId) ?? 0);
  const materialsPlanned = mo.components.reduce((s, c) => s + num(c.required) * (cost.get(c.productId) ?? 0), 0);
  const materialsUsed = mo.components.reduce((s, c) => s + num(c.consumed) * (cost.get(c.productId) ?? 0), 0);
  const laborPlanned = mo.workOrders.reduce((s, w) => s + (w.expectedMinutes / 60) * (rate.get(w.workCenterId) ?? 0), 0);
  const produced = num(mo.producedQty);
  const complete = produced >= num(mo.quantity);
  // Minutos que carga cada operación: terminada, los reales (una de las órdenes viejas, terminada completa sin
  // cronometrar, el estándar); abierta en una orden en curso, el estándar como previsión. Cerrada parcial: solo lo trabajado.
  const minutes = (w: (typeof mo.workOrders)[number]) => w.status === "done" ? (w.realMinutes > 0 ? w.realMinutes : complete ? w.expectedMinutes : 0)
    : mo.status === "done" || mo.status === "canceled" ? 0 : w.expectedMinutes;
  const laborReal = mo.workOrders.reduce((s, w) => s + (minutes(w) / 60) * rateOf(w), 0);
  const planned = materialsPlanned + laborPlanned;
  // Orden terminada: lo hecho carga la mano de obra trabajada; en curso, la parte proporcional a lo producido
  const laborForProduced = mo.status === "done" ? laborReal : laborReal * Math.min(1, produced / num(mo.quantity));
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    materialsPlanned: round(materialsPlanned), materialsUsed: round(materialsUsed), laborPlanned: round(laborPlanned), laborReal: round(laborReal),
    planned: round(planned), unitPlanned: round(planned / num(mo.quantity)),
    unitReal: produced > 0 ? round((materialsUsed + laborForProduced) / produced) : null,
    /** Lo que entra al inventario por unidad: solo materiales (la mano de obra ya es costo de nómina) */
    unitInventory: produced > 0 ? round(materialsUsed / produced) : null,
  };
}

/** Unidades de una orden que ya se desarmaron (transferencias "unbuild" validadas del producto terminado). */
export async function unbuiltQty(ctx: ExecContext, productionId: string, productId: string) {
  const lines = await ctx.db.transferLine.findMany({
    where: { productId, transfer: { sourceType: "unbuild", sourceId: productionId, status: "done" } },
    select: { doneQty: true },
  });
  return lines.reduce((s, l) => s + num(l.doneQty), 0);
}

/**
 * Desarmar (unbuild, como en Odoo): devuelve terminado a producción y reingresa sus componentes
 * en la proporción que consumió la orden. Útil para devoluciones, reprocesos o errores de registro.
 */
export async function unbuild(ctx: ExecContext, productionId: string, qty: number) {
  const mo = await ctx.db.productionOrder.findUniqueOrThrow({ where: { id: productionId }, include: { components: true } });
  qty = round3(qty);
  if (!(qty > 0)) throw new ValidationError({ quantity: "Cantidad a desarmar inválida" });
  const prior = await ctx.db.transfer.findMany({ where: { sourceType: "unbuild", sourceId: mo.id }, select: { status: true } });
  if (prior.some((t) => !["done", "canceled"].includes(t.status))) throw new ValidationError({ status: "Otra persona está desarmando esta orden. Recarga la página." });
  const available = Math.round((num(mo.producedQty) - (await unbuiltQty(ctx, mo.id, mo.productId))) * 1000) / 1000;
  if (qty > available) throw new ValidationError({ quantity: `Solo se pueden desarmar ${available} unidades de esta orden` });
  if (qty !== available) await assertWholeQuantities(ctx, [{ productId: mo.productId, quantity: qty }]);
  const number = await nextNumber(ctx.db, ctx.orgId, "DES");
  const prodLoc = await virtualLocation(ctx, "PRODUCTION");
  const op = await operationType(ctx, mo.warehouseId, "MANUFACTURING");
  const origin = `${number} · desarme ${mo.number}`;
  // Los componentes vuelven en proporción a lo consumido por unidad producida
  const ratio = qty / num(mo.producedQty);
  const back = mo.components.map((c) => ({ productId: c.productId, quantity: Math.round(num(c.consumed) * ratio * 1000) / 1000 })).filter((x) => x.quantity > 0);

  // Genealogía: sale terminado de los lotes que hizo esta orden y los componentes vuelven a los lotes de donde salieron
  const links = await ctx.db.lotLink.findMany({ where: { productionOrderId: mo.id } });
  const madeBy = new Map<string, number>(); // lote producido → lo que queda de él atribuido a esta orden
  const seen = new Set<string>();
  for (const l of links) {
    if (!l.producedLotId) continue;
    const k = `${l.produceTransferId}|${l.producedLotId}`;
    if (seen.has(k)) continue;
    seen.add(k);
    madeBy.set(l.producedLotId, round3((madeBy.get(l.producedLotId) ?? 0) + num(l.producedQty)));
  }
  const outLots: { lotId: string; name: string; qty: number }[] = [];
  if (madeBy.size) {
    const here = await ctx.db.lotQuant.findMany({ where: { lotId: { in: [...madeBy.keys()] }, locationId: mo.destLocationId, quantity: { gt: 0 } }, include: { lot: true } });
    here.sort((a, b) => (a.lot.expiresAt?.getTime() ?? Infinity) - (b.lot.expiresAt?.getTime() ?? Infinity) || a.lot.createdAt.getTime() - b.lot.createdAt.getTime());
    let left = qty;
    for (const h of here) {
      if (left <= 0) break;
      const take = round3(Math.min(left, num(h.quantity), madeBy.get(h.lotId) ?? 0));
      if (take > 0) { outLots.push({ lotId: h.lotId, name: h.lot.name, qty: take }); left = round3(left - take); }
    }
    if (left > 0) throw new ValidationError({ quantity: `De los lotes que produjo esta orden solo quedan ${round3(qty - left)} en la planta: no se pueden desarmar ${qty}` });
  }
  // Fracción desarmada de cada lote producido (terminado sin lote: la de lo que queda por desarmar)
  const frac = (producedLotId: string | null) => producedLotId ? (outLots.find((o) => o.lotId === producedLotId)?.qty ?? 0) / (madeBy.get(producedLotId) || 1) : qty / (available || 1);
  const backLots = new Map<string, LotRequest[]>();
  const lotNames = new Map((links.some((l) => l.consumedLotId) ? await ctx.db.stockLot.findMany({ where: { id: { in: [...new Set(links.map((l) => l.consumedLotId).filter((x): x is string => !!x))] } }, select: { id: true, name: true } }) : []).map((l) => [l.id, l.name]));
  for (const b of back) {
    const per = new Map<string, number>();
    let untracked = 0;
    for (const l of links.filter((x) => x.consumedProductId === b.productId)) {
      const r = num(l.qty) * frac(l.producedLotId);
      if (l.consumedLotId) per.set(l.consumedLotId, (per.get(l.consumedLotId) ?? 0) + r); else untracked += r;
    }
    if (!per.size || untracked > 0.0005) continue; // sin lotes registrados (o con parte sin lote): como antes
    const reqs = [...per].map(([id, q]) => ({ name: lotNames.get(id) ?? "", qty: round3(q) })).filter((r) => r.name && r.qty > 0);
    const diff = round3(b.quantity - reqs.reduce((s, r) => s + r.qty, 0));
    if (reqs.length && Math.abs(diff) <= 0.01) { reqs[reqs.length - 1].qty = round3(reqs[reqs.length - 1].qty + diff); if (reqs.every((r) => r.qty > 0)) backLots.set(b.productId, reqs); }
  }

  const after: ((c: ExecContext) => Promise<void>)[] = [];
  await ctx.db.$transaction(async (t) => {
    const tx = t as unknown as ExecContext["db"];
    const inTx: ExecContext = { ...ctx, db: tx };
    // 1) El terminado sale de existencias (falla y no hace nada si ya no está en la planta)
    //    El número consecutivo por orden es único: dos desarmes a la vez no pueden pasar de lo producido
    const out = await moveInTx(inTx, {
      number: `${mo.number}-DES${prior.length + 1}`, operationTypeId: op.id, srcLocationId: mo.destLocationId, destLocationId: prodLoc.id, origin, sourceType: "unbuild", sourceId: mo.id,
      lines: [{ productId: mo.productId, quantity: qty }],
    }, (lines) => (outLots.length ? { lots: { [lines[0].id]: outLots.map((o) => ({ name: o.name, qty: o.qty })) } } : {}));
    after.push(out.after);
    // 2) Los componentes vuelven (a sus lotes de origen si se conocen)
    if (back.length) {
      const m = await moveInTx(inTx, { operationTypeId: op.id, srcLocationId: prodLoc.id, destLocationId: mo.srcLocationId, origin, sourceType: "unbuild", sourceId: mo.id, lines: back },
        (lines) => ({ lots: Object.fromEntries(lines.filter((l) => backLots.has(l.productId)).map((l) => [l.id, backLots.get(l.productId)!])) }));
      after.push(m.after);
    }
    // 3) La genealogía se reduce en lo desarmado (lo que ya no existe no aparece en un retiro)
    for (const l of links) {
      const keep = 1 - frac(l.producedLotId);
      if (keep >= 0.99999) continue;
      if (keep <= 0.00001 || round3(num(l.producedQty) * keep) <= 0) await tx.lotLink.deleteMany({ where: { id: l.id } });
      else await tx.lotLink.updateMany({ where: { id: l.id }, data: { qty: round3(num(l.qty) * keep), producedQty: round3(num(l.producedQty) * keep) } });
    }
  }, { timeout: 30_000 }).catch((e: Error & { code?: string }) => { throw e.code === "P2002" ? new ValidationError({ status: "Otra persona está desarmando esta orden. Recarga la página." }) : e; });
  for (const f of after) await f(ctx);
  await addActivity(ctx, "production", mo.id, `Desarme ${number}: ${qty} unidades devueltas a componentes`);
  await emitEvent(ctx, "ProductionUnbuilt", "production", mo.id, { number, quantity: qty });
  return { number, qty };
}

export async function workOrderAction(ctx: ExecContext, workOrderId: string, action: "start" | "finish", who: { machineId?: string; operatorId?: string } = {}) {
  const wo = await ctx.db.workOrder.findUniqueOrThrow({ where: { id: workOrderId }, include: { production: true } });
  const mo = await ctx.db.productionOrder.findUniqueOrThrow({ where: { id: wo.productionId } }); // valida tenencia
  if (!OPEN.includes(mo.status)) throw new ValidationError({ status: "La orden de producción no está en curso" });
  // Solo avanza desde el estado esperado: no se reinicia una operación terminada ni se pierde su tiempo real
  const step = async (from: string, data: { status: string; startedAt?: Date; doneAt?: Date; realMinutes?: number; machineId?: string | null; operatorId?: string | null; doneById?: string | null }) => {
    const c = await ctx.db.workOrder.updateMany({ where: { id: wo.id, status: from }, data });
    if (c.count !== 1) throw new ValidationError({ status: "Esta operación ya cambió de estado. Recarga la página." });
  };
  if (action === "start") {
    await step("pending", { status: "in_progress", startedAt: new Date(), ...(await assignment(ctx, wo.workCenterId, who)) });
    await markStarted(ctx, mo.id, `Inicio: ${wo.name}`);
  } else {
    const minutes = wo.startedAt ? Math.max(1, Math.round((Date.now() - wo.startedAt.getTime()) / 60000)) : wo.expectedMinutes;
    await step("in_progress", { status: "done", doneAt: new Date(), realMinutes: minutes, doneById: ctx.actorId });
  }
}

/** Planificación de materiales: faltantes de componentes de las órdenes abiertas. */
export async function materialsPlan(ctx: ExecContext) {
  const orders = await ctx.db.productionOrder.findMany({ where: { status: { in: ["draft", "confirmed", "in_progress"] } }, include: { components: true } });
  const need = new Map<string, { productId: string; locationId: string; required: number; orders: string[] }>();
  for (const o of orders) for (const c of o.components) {
    const k = `${c.productId}:${o.srcLocationId}`;
    const cur = need.get(k) ?? { productId: c.productId, locationId: o.srcLocationId, required: 0, orders: [] };
    cur.required += num(c.required) - num(c.consumed);
    cur.orders.push(o.number);
    need.set(k, cur);
  }
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: [...need.values()].map((n) => n.productId) } } })).map((p) => [p.id, p]));
  const rows = [];
  for (const n of need.values()) {
    const { onHand, receiving, outgoing, quoted, producing } = await supplyAt(ctx, n.productId, n.locationId);
    const p = products.get(n.productId);
    const available = Math.max(0, onHand - outgoing);
    const shortage = Math.max(0, round3(n.required + outgoing - onHand - receiving - quoted - producing));
    rows.push({ ...n, name: p?.name ?? "", sku: p?.sku ?? "", unit: p?.unit ?? "", supplierId: p?.defaultSupplierId ?? null, cost: num(p?.cost), taxRate: num(p?.taxRate), onHand, available, incoming: receiving, quoted, producing, shortage });
  }
  return rows.sort((a, b) => b.shortage - a.shortage);
}

/** Cubre los faltantes: lo que se compra va a solicitudes por proveedor; lo que la planta fabrica, a una orden de producción. */
export async function buyShortages(ctx: ExecContext, opts: { canProduce?: boolean } = {}) {
  const plan = await materialsPlan(ctx);
  const { addToReplenishmentRfq } = await import("./purchasing");
  const out: string[] = [];
  for (const r of plan.filter((x) => x.shortage > 0)) {
    const loc = await ctx.db.location.findUnique({ where: { id: r.locationId } });
    if (opts.canProduce && loc?.warehouseId && !r.supplierId && (await findBom(ctx, r.productId, "NORMAL"))) {
      const mo = await createProduction(ctx, { productId: r.productId, quantity: r.shortage, warehouseId: loc.warehouseId, origin: r.orders.join(", ").slice(0, 120), roundUp: true });
      out.push(`${r.name}: ${Number(mo.quantity)} ${r.unit} → producción ${mo.number}`);
      continue;
    }
    // Sin proveedor por defecto: el de mejor precio en su lista
    const supplierId = r.supplierId ?? (await ctx.db.supplierPrice.findFirst({ where: { productId: r.productId, price: { gt: 0 }, ...validPriceWhere() }, orderBy: { price: "asc" } }))?.supplierId;
    if (!supplierId || !loc?.warehouseId) { out.push(`${r.name}: sin proveedor, asígnalo en su ficha`); continue; }
    const po = await addToReplenishmentRfq(ctx, { supplierId, warehouseId: loc.warehouseId, productId: r.productId, description: r.name, quantity: r.shortage, unitPrice: r.cost, taxRate: r.taxRate });
    out.push(`${r.name}: ${r.shortage} ${r.unit} → ${po.number}`);
  }
  return out;
}
