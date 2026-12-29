import { copRate } from "@/lib/core/parse";
import type { ExecContext } from "@/lib/core/context";
import { nextNumber } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { notify } from "@/lib/core/notify";
import { findUnit, unitAllowsDecimals } from "./units";
import { ValidationError } from "./crm";
import { planLots, type LotRequest } from "./lots";

/**
 * Motor de inventario multialmacén.
 *  - Existencias por ubicación (StockQuant). Product.stock es solo un total en caché.
 *  - Toda variación ocurre a través de una Transferencia validada (trazabilidad completa).
 *  - Ubicaciones virtuales por organización: Proveedores, Clientes, Producción, Ajustes.
 *  - Entregas parciales generan backorders automáticamente.
 *  - Reserva: las existencias se asignan a las salidas abiertas por orden de llegada («Listo» = tiene lo suyo apartado).
 *  - Traslado en camino: la mercancía sale a la ubicación «En tránsito» y el destino confirma lo que llegó.
 */
export type VirtualKind = "SUPPLIER" | "CUSTOMER" | "PRODUCTION" | "ADJUSTMENT" | "TRANSIT";
const VIRTUAL_NAMES: Record<VirtualKind, string> = {
  SUPPLIER: "Socios / Proveedores", CUSTOMER: "Socios / Clientes", PRODUCTION: "Virtual / Producción", ADJUSTMENT: "Virtual / Ajustes de inventario", TRANSIT: "Virtual / En tránsito",
};

const num = (v: unknown) => Number(v ?? 0);
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const OPEN = ["draft", "waiting", "ready"];
/** Ubicaciones donde la mercancía es nuestra y se lleva saldo. */
const holdsStock = (kind: string) => kind === "INTERNAL" || kind === "TRANSIT";

export const WAREHOUSE_KINDS = {
  STANDARD: "Bodega", STORE: "Tienda o punto de venta", PLANT: "Planta de producción", VEHICLE: "Vehículo o bodega móvil",
  EXTERNAL: "Bodega de un tercero o consignación", QUARANTINE: "Averías y cuarentena",
} as const;
export type WarehouseKind = keyof typeof WAREHOUSE_KINDS;
export type WarehouseInput = { code?: string; name: string; kind?: string; address?: string; contact?: string; /** Ausente = no se tocan */ receiverIds?: string[] };

/** ¿Puede esta persona recibir en la bodega? Sin responsables, cualquiera con permiso de inventario. */
export const canReceiveAt = (ctx: ExecContext, wh: { receiverIds: string[] } | null | undefined) =>
  !wh || wh.receiverIds.length === 0 || (!!ctx.actorId && wh.receiverIds.includes(ctx.actorId));

/** Nombres de quienes reciben en una bodega («María Pérez o Ana Gómez»). */
export async function receiverNames(ctx: ExecContext, ids: string[]) {
  if (!ids.length) return "";
  const ms = await ctx.db.membership.findMany({ where: { userId: { in: ids } }, select: { user: { select: { name: true } } } });
  const names = ms.map((m) => m.user.name);
  return names.length ? names.join(" o ") : "el responsable de la bodega";
}

/**
 * Cantidades que escribe una persona (cotizaciones, pedidos, compras, caja, traslados, ajustes):
 * en unidades que no se fraccionan (unidad, caja, par…) deben ser enteras. Los procesos internos
 * (consumo de una receta, p. ej. media lámina por unidad) no pasan por aquí.
 */
export async function assertWholeQuantities(ctx: ExecContext, lines: { productId?: string | null; quantity: unknown }[]) {
  const ids = [...new Set(lines.filter((l) => l.productId && !Number.isInteger(Number(l.quantity))).map((l) => l.productId!))];
  if (!ids.length) return;
  const bad = (await ctx.db.product.findMany({ where: { id: { in: ids } }, select: { name: true, unit: true } })).find((p) => !unitAllowsDecimals(p.unit));
  if (bad) throw new ValidationError({ quantity: `${bad.name} se maneja en ${findUnit(bad.unit)?.name.toLowerCase() ?? bad.unit}: la cantidad debe ser entera. Si se vende fraccionado, cambia su unidad de medida en la ficha.` });
}

/** En una bodega con responsables, solo ellos suman o restan existencias a mano (entradas, salidas, conteos). Los procesos automáticos sí. */
export async function assertCanAdjust(ctx: ExecContext, warehouseId: string) {
  if (!ctx.actorId) return;
  const wh = await ctx.db.warehouse.findUniqueOrThrow({ where: { id: warehouseId }, select: { name: true, receiverIds: true } });
  if (!canReceiveAt(ctx, wh)) throw new ValidationError({ warehouse: `Solo ${await receiverNames(ctx, wh.receiverIds)} puede ajustar las existencias de ${wh.name}` });
}

/** Por bodega, quién recibe cuando no es la persona actual (para avisar antes de enviar). Una sola consulta. */
export async function receiversForOthers(ctx: ExecContext, warehouses: { id: string; receiverIds: string[] }[]) {
  const ids = [...new Set(warehouses.flatMap((w) => w.receiverIds))];
  const users = ids.length ? await ctx.db.membership.findMany({ where: { userId: { in: ids } }, select: { userId: true, user: { select: { name: true } } } }) : [];
  const name = new Map(users.map((m) => [m.userId, m.user.name]));
  return new Map(warehouses.filter((w) => !canReceiveAt(ctx, w)).map((w) => [w.id, w.receiverIds.map((u) => name.get(u)).filter(Boolean).join(" o ") || "el responsable de la bodega"]));
}

/** Personas activas de la empresa que se pueden elegir como responsables de recibir. */
export async function receiverOptions(ctx: ExecContext) {
  const ms = await ctx.db.membership.findMany({ where: { status: "ACTIVE" }, select: { userId: true, user: { select: { name: true } } }, orderBy: { user: { name: "asc" } } });
  return ms.map((m) => ({ id: m.userId, name: m.user.name }));
}

/**
 * Quién recibe en una bodega. Al crearla la elige quien la crea; después solo lo cambia quien administra usuarios o quien ya es responsable:
 * si no, quien envía podría ponerse a sí mismo y recibir su propio traslado. Solo personas activas de la empresa.
 */
async function checkedReceivers(ctx: ExecContext, current: string[], wanted: string[] | undefined, creating = false) {
  if (wanted === undefined) return current;
  const next = [...new Set(wanted.filter(Boolean))];
  const same = next.length === current.length && next.every((x) => current.includes(x));
  if (same) return current;
  if (!creating && !(ctx as { can?: (p: string) => boolean }).can?.("org.users.manage") && !(ctx.actorId && current.includes(ctx.actorId))) {
    throw new ValidationError({ receiverIds: "Solo un administrador de usuarios o quien ya recibe en esta bodega puede cambiar quién recibe" });
  }
  const valid = await ctx.db.membership.count({ where: { userId: { in: next }, status: "ACTIVE" } });
  if (valid !== next.length) throw new ValidationError({ receiverIds: "Elige personas activas de la empresa" });
  return next;
}

const details = (d: WarehouseInput) => {
  const kind = d.kind || "STANDARD";
  if (!(kind in WAREHOUSE_KINDS)) throw new ValidationError({ kind: "Tipo de almacén inválido" });
  return { kind, address: d.address?.trim().slice(0, 200) || null, contact: d.contact?.trim().slice(0, 120) || null };
};

export async function virtualLocation(ctx: ExecContext, kind: VirtualKind) {
  const found = await ctx.db.location.findFirst({ where: { kind, warehouseId: null } });
  if (found) return found;
  return ctx.db.location.create({ data: { organizationId: ctx.orgId, kind, name: VIRTUAL_NAMES[kind] } });
}

/** Máximo de almacenes por organización (configurable en settings.maxWarehouses). */
export const DEFAULT_MAX_WAREHOUSES = 10;
export async function warehouseLimit(ctx: ExecContext) {
  const { prisma } = await import("@/lib/core/prisma");
  const o = await prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { settings: true } });
  const v = Number((o?.settings as { maxWarehouses?: number } | null)?.maxWarehouses);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_MAX_WAREHOUSES;
}

/** Código a partir del nombre («Bodega Barranquilla» → BARRAN), sin repetir. */
async function freeCode(ctx: ExecContext, name: string) {
  const words = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const main = words.filter((w) => !["BODEGA", "ALMACEN", "DE", "DEL", "LA", "EL", "LOS", "LAS", "Y"].includes(w));
  const base = ((main.length ? main : words).join("") || "BOD").slice(0, 6);
  const used = new Set((await ctx.db.warehouse.findMany({ select: { code: true } })).map((w) => w.code));
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) { const c = `${base.slice(0, 6 - String(i).length)}${i}`; if (!used.has(c)) return c; }
}

/** Crea un almacén con su ubicación de existencias y tipos de operación estándar. Sin código, se genera del nombre. */
export async function createWarehouse(ctx: ExecContext, d: WarehouseInput) {
  const name = d.name.trim();
  if (!name) throw new ValidationError({ name: "El nombre es obligatorio" });
  const extra = details(d);
  const typed = (d.code ?? "").trim();
  const code = typed ? typed.toUpperCase().replace(/[^A-Z0-9]/g, "") : await freeCode(ctx, name);
  if (!code) throw new ValidationError({ code: "El código solo admite letras y números" });
  if (code.length > 6) throw new ValidationError({ code: "El código admite máximo 6 caracteres" });
  const limit = await warehouseLimit(ctx);
  const activeCount = await ctx.db.warehouse.count({ where: { active: true } });
  if (activeCount >= limit) throw new ValidationError({ code: `Alcanzaste el máximo de ${limit} almacenes activos. Archiva uno para crear otro.` });
  if (extra.kind === "QUARANTINE" && !(await ctx.db.warehouse.count({ where: { active: true, kind: { not: "QUARANTINE" } } }))) throw new ValidationError({ kind: "Crea primero una bodega normal: la de averías no puede ser la única" });
  if (await ctx.db.warehouse.findFirst({ where: { code } })) throw new ValidationError({ code: `Ya existe el almacén ${code}` });
  const receiverIds = await checkedReceivers(ctx, [], d.receiverIds, true);
  const [supplier, customer, production] = await Promise.all([virtualLocation(ctx, "SUPPLIER"), virtualLocation(ctx, "CUSTOMER"), virtualLocation(ctx, "PRODUCTION")]);
  const last = await ctx.db.warehouse.aggregate({ _max: { position: true } });
  // Todo o nada: nunca queda un almacén a medias, sin ubicación u operaciones
  return ctx.db.$transaction(async (tx) => {
    const wh = await tx.warehouse.create({ data: { organizationId: ctx.orgId, code, name, position: (last._max.position ?? -1) + 1, ...extra, receiverIds } });
    const stock = await tx.location.create({ data: { organizationId: ctx.orgId, warehouseId: wh.id, kind: "INTERNAL", name: `${code} / Existencias` } });
    await tx.warehouse.update({ where: { id: wh.id }, data: { stockLocationId: stock.id } });
    await tx.operationType.createMany({
      data: [
        { organizationId: ctx.orgId, warehouseId: wh.id, kind: "RECEIPT", name: "Recepciones", prefix: `${code}/REC`, defaultSrcId: supplier.id, defaultDestId: stock.id },
        { organizationId: ctx.orgId, warehouseId: wh.id, kind: "INTERNAL", name: "Traslados internos", prefix: `${code}/INT`, defaultSrcId: stock.id, defaultDestId: stock.id },
        { organizationId: ctx.orgId, warehouseId: wh.id, kind: "DELIVERY", name: "Órdenes de entrega", prefix: `${code}/ENT`, defaultSrcId: stock.id, defaultDestId: customer.id },
        { organizationId: ctx.orgId, warehouseId: wh.id, kind: "MANUFACTURING", name: "Fabricación", prefix: `${code}/FAB`, defaultSrcId: stock.id, defaultDestId: production.id },
      ],
    });
    return { ...wh, stockLocationId: stock.id };
  });
}

/** Antes de crear algo con existencia inicial: ¿esta persona puede ajustar el almacén principal? (no deja registros a medias) */
export async function assertCanAdjustDefault(ctx: ExecContext) {
  if (!ctx.actorId || !(await ctx.db.warehouse.count())) return;
  await assertCanAdjust(ctx, (await defaultWarehouse(ctx)).id);
}

export async function defaultWarehouse(ctx: ExecContext) {
  const wh = await ctx.db.warehouse.findFirst({ where: { active: true, kind: { not: "QUARANTINE" } }, orderBy: { position: "asc" } });
  if (!wh) throw new Error("La organización no tiene almacenes. Créalo en Inventario → Almacenes.");
  return wh;
}

export async function operationType(ctx: ExecContext, warehouseId: string, kind: string) {
  const op = await ctx.db.operationType.findFirst({ where: { warehouseId, kind } });
  if (!op) throw new Error(`El almacén no tiene tipo de operación ${kind}`);
  return op;
}

export async function qtyAt(ctx: ExecContext, productId: string, locationId: string) {
  const q = await ctx.db.stockQuant.findFirst({ where: { productId, locationId } });
  return num(q?.quantity);
}


/** Cantidad de cada producto que va en camino entre bodegas (sigue siendo de la empresa: cuenta para el costo promedio). */
export async function transitQty(ctx: ExecContext, productIds: string[]) {
  const transit = await ctx.db.location.findMany({ where: { kind: "TRANSIT" }, select: { id: true } });
  const out = new Map<string, number>();
  if (!transit.length || !productIds.length) return out;
  const rows = await ctx.db.stockQuant.groupBy({ by: ["productId"], where: { productId: { in: productIds }, locationId: { in: transit.map((l) => l.id) } }, _sum: { quantity: true } });
  for (const r of rows) out.set(r.productId, num(r._sum.quantity));
  return out;
}

/** Recalcula Product.stock (suma de ubicaciones internas) y devuelve totales previos/nuevos. */
export async function recomputeProductStock(ctx: ExecContext, productIds: string[]) {
  const internal = await ctx.db.location.findMany({ where: { kind: "INTERNAL" }, select: { id: true } });
  const out = new Map<string, { before: number; after: number; minStock: number; name: string }>();
  for (const id of [...new Set(productIds)]) {
    const p = await ctx.db.product.findUnique({ where: { id } });
    if (!p) continue;
    const agg = await ctx.db.stockQuant.aggregate({ where: { productId: id, locationId: { in: internal.map((l) => l.id) } }, _sum: { quantity: true } });
    const after = num(agg._sum.quantity);
    await ctx.db.product.update({ where: { id }, data: { stock: after } });
    out.set(id, { before: num(p.stock), after, minStock: num(p.minStock), name: p.name });
  }
  return out;
}

type NewLine = { productId: string; quantity: number; description?: string; sourceLineId?: string };

export async function createTransfer(ctx: ExecContext, d: {
  operationTypeId: string; srcLocationId?: string; destLocationId?: string; lines: NewLine[];
  origin?: string; sourceType?: string; sourceId?: string; partnerName?: string; scheduledAt?: Date;
  /** Número fijo (p. ej. la reversión de un movimiento, que solo puede existir una vez) */
  number?: string;
}) {
  const op = await ctx.db.operationType.findUniqueOrThrow({ where: { id: d.operationTypeId } });
  const src = d.srcLocationId ?? op.defaultSrcId, dest = d.destLocationId ?? op.defaultDestId;
  if (!src || !dest) throw new ValidationError({ location: "Origen y destino son obligatorios" });
  if (src === dest) throw new ValidationError({ location: "Origen y destino no pueden ser iguales" });
  // Ubicaciones válidas: de esta organización (ctx.db), activas y de almacenes activos
  const locs = await ctx.db.location.findMany({ where: { id: { in: [src, dest] } }, include: { warehouse: true } });
  if (locs.length !== 2) throw new ValidationError({ location: "Ubicación no encontrada" });
  for (const l of locs) {
    if (!l.active || (l.warehouse && !l.warehouse.active)) throw new ValidationError({ location: `${l.name} pertenece a un almacén archivado o inactivo` });
  }
  const from = locs.find((l) => l.id === src)!, to = locs.find((l) => l.id === dest)!;
  if (!holdsStock(from.kind) && !holdsStock(to.kind)) throw new ValidationError({ location: "El origen o el destino debe ser un almacén" });
  if ((from.kind === "TRANSIT" || to.kind === "TRANSIT") && d.sourceType !== "transit") throw new ValidationError({ location: "La mercancía en tránsito se maneja desde el traslado que la despachó" });
  if (from.warehouse?.kind === "QUARANTINE" && ["CUSTOMER", "PRODUCTION"].includes(to.kind)) throw new ValidationError({ location: `${from.warehouse.name} es de averías y cuarentena: traslada primero la mercancía a otra bodega` });
  // Cantidades: números finitos > 0, redondeadas a 3 decimales; líneas repetidas se consolidan
  const merged = new Map<string, NewLine>();
  for (const l of d.lines) {
    const q = round3(Number(l.quantity));
    if (!Number.isFinite(q) || q <= 0) continue;
    const key = `${l.productId}|${l.sourceLineId ?? ""}`;
    const prev = merged.get(key);
    merged.set(key, prev ? { ...prev, quantity: round3(prev.quantity + q) } : { ...l, quantity: q });
  }
  const lines = [...merged.values()];
  if (lines.length === 0) throw new ValidationError({ lines: "Agrega al menos un producto con cantidad mayor que cero" });
  const prods = await ctx.db.product.findMany({ where: { id: { in: lines.map((l) => l.productId) } } });
  if (prods.length !== new Set(lines.map((l) => l.productId)).size) throw new ValidationError({ lines: "Producto no encontrado" });
  const notStockable = prods.filter((p) => p.kind !== "GOODS");
  if (notStockable.length) throw new ValidationError({ lines: `No se mueve inventario de servicios ni kits: ${notStockable.map((p) => p.name).join(", ")}` });
  const t = await ctx.db.transfer.create({
    data: {
      organizationId: ctx.orgId, number: d.number ?? await nextNumber(ctx.db, ctx.orgId, op.prefix), operationTypeId: op.id,
      srcLocationId: src, destLocationId: dest, origin: d.origin, sourceType: d.sourceType, sourceId: d.sourceId,
      partnerName: d.partnerName, scheduledAt: d.scheduledAt ?? new Date(),
      lines: { create: lines.map((l) => ({ productId: l.productId, quantity: l.quantity, description: l.description, sourceLineId: l.sourceLineId })) },
    },
  });
  await checkAvailability(ctx, t.id);
  return t;
}

/**
 * Reparte las existencias de una ubicación entre sus salidas abiertas, por orden de creación.
 * «Listo» significa que esa salida tiene todo apartado; lo que no alcanza queda «En espera».
 */
export async function reserveAt(ctx: ExecContext, locationId: string) {
  const open = await ctx.db.transfer.findMany({ where: { srcLocationId: locationId, status: { in: OPEN } }, include: { lines: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  if (!open.length) return;
  const loc = await ctx.db.location.findUniqueOrThrow({ where: { id: locationId } });
  const free = new Map<string, number>();
  if (loc.kind === "INTERNAL") {
    const ids = [...new Set(open.flatMap((t) => t.lines.map((l) => l.productId)))];
    for (const q of await ctx.db.stockQuant.findMany({ where: { locationId, productId: { in: ids } } })) free.set(q.productId, num(q.quantity));
  }
  const change: Record<"ready" | "waiting", string[]> = { ready: [], waiting: [] };
  for (const t of open) {
    let status: "ready" | "waiting" = "ready";
    if (loc.kind === "INTERNAL") {
      const need = new Map<string, number>();
      for (const l of t.lines) need.set(l.productId, round3((need.get(l.productId) ?? 0) + num(l.quantity) - num(l.doneQty)));
      if ([...need].every(([id, q]) => (free.get(id) ?? 0) >= q)) for (const [id, q] of need) free.set(id, round3((free.get(id) ?? 0) - q));
      else status = "waiting";
    }
    if (t.status !== status) change[status].push(t.id);
  }
  // Solo toca las que siguen abiertas: otra persona pudo validarlas o cancelarlas mientras tanto
  for (const s of ["ready", "waiting"] as const) if (change[s].length) await ctx.db.transfer.updateMany({ where: { id: { in: change[s] }, status: { in: OPEN } }, data: { status: s } });
}

/** Cantidad apartada para salidas listas de una ubicación. */
export async function reservedQty(ctx: ExecContext, productIds: string[], locationId: string) {
  const ts = await ctx.db.transfer.findMany({ where: { srcLocationId: locationId, status: "ready" }, select: { lines: { where: { productId: { in: productIds } } } } });
  const out = new Map<string, number>();
  for (const l of ts.flatMap((t) => t.lines)) out.set(l.productId, round3((out.get(l.productId) ?? 0) + num(l.quantity) - num(l.doneQty)));
  return out;
}

/** ready si el origen tiene existencias libres suficientes (o es una ubicación virtual); si no, waiting. */
export async function checkAvailability(ctx: ExecContext, transferId: string) {
  const t = await ctx.db.transfer.findUniqueOrThrow({ where: { id: transferId } });
  if (!OPEN.includes(t.status)) return t.status;
  await reserveAt(ctx, t.srcLocationId);
  return (await ctx.db.transfer.findUniqueOrThrow({ where: { id: transferId } })).status;
}

/** Lotes que salieron en el despacho de un traslado en camino y aún no se han recibido, por línea. */
async function lotsInTransit(ctx: ExecContext, t: { sourceId: string | null; lines: { id: string; sourceLineId: string | null }[] }) {
  type L = { lotId: string; name: string; qty: number };
  const lotsOf = (v: unknown) => (Array.isArray(v) ? (v as L[]) : []);
  const [sent, received] = await Promise.all([
    ctx.db.transfer.findUniqueOrThrow({ where: { id: t.sourceId ?? "" }, include: { lines: true } }),
    ctx.db.transfer.findMany({ where: { sourceType: "transit", sourceId: t.sourceId, status: "done" }, include: { lines: true } }),
  ]);
  const out = new Map<string, { lotId: string; qty: number }[]>();
  for (const l of t.lines) {
    const left = new Map<string, number>();
    for (const x of lotsOf(sent.lines.find((s) => s.id === l.sourceLineId)?.lots)) left.set(x.lotId, round3((left.get(x.lotId) ?? 0) + x.qty));
    for (const r of received.flatMap((x) => x.lines).filter((x) => x.sourceLineId === l.sourceLineId)) for (const x of lotsOf(r.lots)) left.set(x.lotId, round3((left.get(x.lotId) ?? 0) - x.qty));
    out.set(l.id, [...left].filter(([, q]) => q > 0).map(([lotId, qty]) => ({ lotId, qty })));
  }
  return out;
}

export type ValidateOpts = {
  allowNegative?: boolean; scannedDelivery?: boolean;
  /** Despacha a «En tránsito»: el destino confirma la llegada */ viaTransit?: boolean;
  /** Quien llama ya revisó quién puede recibir (p. ej. devolución al origen) */ receiverChecked?: boolean;
  /** Lotes/series por línea (si no, FEFO o lote automático) */ lots?: Record<string, LotRequest[]>;
  /** Existencia esperada por producto en la ubicación interna del movimiento (ajustes y conteos): si cambió, no se aplica nada */
  expect?: Map<string, number>;
};
type Prepared = Awaited<ReturnType<typeof prepareTransfer>>;

/** Revisa y planea una validación (permisos, cantidades, lotes) sin mover nada. */
async function prepareTransfer(ctx: ExecContext, transferId: string, done: Record<string, number> | undefined, opts: ValidateOpts) {
  const t = await ctx.db.transfer.findUniqueOrThrow({ where: { id: transferId }, include: { lines: true, operationType: true } });
  if (t.status === "done") throw new ValidationError({ status: "La transferencia ya fue validada" });
  if (t.status === "canceled") throw new ValidationError({ status: "La transferencia está cancelada" });
  if (opts.scannedDelivery && t.operationType.kind !== "DELIVERY") {
    throw new ValidationError({ status: "El escaneo solo se puede confirmar en un despacho" });
  }
  // Consultas en serie: esto también corre dentro de una transacción (moveInTx), que no admite consultas en paralelo
  const src = await ctx.db.location.findUniqueOrThrow({ where: { id: t.srcLocationId } });
  const finalDest = await ctx.db.location.findUniqueOrThrow({ where: { id: t.destLocationId } });
  // Bodega con responsables: lo que llega de otra bodega solo lo confirman ellos. Si lo valida otra persona, sale en camino.
  const destWh = finalDest.kind === "INTERNAL" && finalDest.warehouseId && ["INTERNAL", "TRANSIT"].includes(src.kind) && !opts.receiverChecked
    ? await ctx.db.warehouse.findUnique({ where: { id: finalDest.warehouseId }, select: { name: true, receiverIds: true } }) : null;
  if (destWh && !canReceiveAt(ctx, destWh)) {
    if (src.kind === "TRANSIT" || t.sourceType === "reversal") throw new ValidationError({ status: `Solo ${await receiverNames(ctx, destWh.receiverIds)} puede recibir en ${destWh.name}` });
    opts = { ...opts, viaTransit: true };
  }
  // Lo que sale de una bodega con responsables (traslado, despacho a cliente, devolución a proveedor) lo despachan ellos.
  // Automático sin persona, caja y consumo de producción no pasan por aquí.
  if (ctx.actorId && !opts.receiverChecked && src.kind === "INTERNAL" && src.warehouseId && finalDest.kind !== "PRODUCTION" && t.sourceType !== "pos_order") {
    const wh = await ctx.db.warehouse.findUnique({ where: { id: src.warehouseId }, select: { name: true, receiverIds: true } });
    if (wh && !canReceiveAt(ctx, wh)) throw new ValidationError({ status: `Solo ${await receiverNames(ctx, wh.receiverIds)} puede despachar desde ${wh.name}` });
  }
  // Lo que entra de afuera (compra, devolución de cliente, entrada manual) a una bodega con responsables también lo confirman ellos.
  // Los procesos automáticos (sin persona) y la caja no pasan por aquí.
  if (ctx.actorId && !opts.receiverChecked && finalDest.kind === "INTERNAL" && finalDest.warehouseId && ["SUPPLIER", "CUSTOMER", "ADJUSTMENT"].includes(src.kind) && t.sourceType !== "pos_order") {
    const wh = await ctx.db.warehouse.findUnique({ where: { id: finalDest.warehouseId }, select: { name: true, receiverIds: true } });
    if (wh && !canReceiveAt(ctx, wh)) throw new ValidationError({ status: `Solo ${await receiverNames(ctx, wh.receiverIds)} puede recibir en ${wh.name}` });
  }
  if (opts.viaTransit && (src.kind !== "INTERNAL" || finalDest.kind !== "INTERNAL" || !finalDest.warehouseId)) throw new ValidationError({ status: "Solo los traslados entre almacenes se despachan en camino" });
  const dest = opts.viaTransit ? await virtualLocation(ctx, "TRANSIT") : finalDest;
  const arrivalOp = opts.viaTransit ? await operationType(ctx, finalDest.warehouseId!, "INTERNAL") : null;
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: t.lines.map((l) => l.productId) } } })).map((p) => [p.id, p]));

  const plan = t.lines.map((l) => {
    const pending = round3(num(l.quantity) - num(l.doneQty));
    const asked = done?.[l.id];
    if (opts.scannedDelivery && (!Number.isFinite(asked) || round3(asked!) !== pending)) {
      throw new ValidationError({ quantity: `Completa el escaneo de ${products.get(l.productId)?.name ?? "cada producto"} antes de confirmar` });
    }
    if (asked !== undefined && (!Number.isFinite(Number(asked)) || Number(asked) < 0)) {
      throw new ValidationError({ quantity: `Cantidad inválida para ${products.get(l.productId)?.name ?? "el producto"}` });
    }
    const qty = asked !== undefined ? round3(Math.min(pending, Number(asked))) : pending;
    return { line: l, qty, remaining: round3(pending - qty) };
  });
  if (plan.every((p) => p.qty === 0)) throw new ValidationError({ quantity: "Indica al menos una cantidad a mover" });
  // Despacho de un pedido: puede exigir un registro liberado (objetos del Builder conectados con ventas)
  if (t.operationType.kind === "DELIVERY" && t.sourceType === "sales_order" && t.sourceId) {
    const { assertDeliveryReleased } = await import("./custom-chain");
    await assertDeliveryReleased(ctx, t.sourceId, plan.filter((p) => p.qty > 0).map((p) => p.line));
  }
  if (done) {
    // Se exige entero solo en lo que la persona escribió: mover todo lo pendiente o todo lo que hay en el origen
    // (p. ej. 2,5 que dejó un consumo de receta) sigue siendo válido aunque tenga decimales.
    const typed = plan.filter((p) => done[p.line.id] !== undefined && p.remaining > 0 && !Number.isInteger(p.qty));
    const have = typed.length && holdsStock(src.kind)
      ? new Map((await ctx.db.stockQuant.findMany({ where: { locationId: src.id, productId: { in: typed.map((p) => p.line.productId) } } })).map((q) => [q.productId, round3(num(q.quantity))]))
      : new Map<string, number>();
    await assertWholeQuantities(ctx, typed.filter((p) => have.get(p.line.productId) !== p.qty).map((p) => ({ productId: p.line.productId, quantity: p.qty })));
  }

  const type = t.operationType.kind === "RECEIPT" ? "IN" : t.operationType.kind === "DELIVERY" ? "OUT" : src.kind === "ADJUSTMENT" || dest.kind === "ADJUSTMENT" ? "ADJUST" : src.kind === "PRODUCTION" ? "PRODUCE" : dest.kind === "PRODUCTION" ? "CONSUME" : "INTERNAL";
  const need = new Map<string, number>();
  for (const p of plan) if (p.qty > 0) need.set(p.line.productId, round3((need.get(p.line.productId) ?? 0) + p.qty));

  // Lotes y series de los productos con seguimiento (se valida todo antes de mover)
  const lotPlan = await planLots(ctx, {
    transferNumber: t.number, srcId: src.id, srcInternal: holdsStock(src.kind), destInternal: holdsStock(dest.kind), destKind: dest.kind,
    requireLotExpiry: src.kind === "SUPPLIER",
    only: src.kind === "TRANSIT" ? await lotsInTransit(ctx, t) : undefined,
    products: new Map([...products].map(([id, p]) => [id, { name: p.name, tracking: p.tracking, lotExpiry: !!p.requiresLotExpiry }])),
  }, plan.map((p) => ({ lineId: p.line.id, productId: p.line.productId, qty: p.qty })), opts.lots);

  // Costo unitario de cada movimiento (Kardex valorizado): en compras, el precio neto de la orden (con descuento); si no, el costo del producto
  const poPrice = new Map<string, number>();
  if (t.sourceType === "purchase_order" && t.sourceId) {
    const ids = t.lines.map((l) => l.sourceLineId).filter((x): x is string => !!x);
    if (ids.length) for (const l of await ctx.db.purchaseOrderLine.findMany({ where: { id: { in: ids }, purchaseOrderId: t.sourceId }, select: { id: true, unitPrice: true, discountPct: true, order: { select: { currency: true, exchangeRate: true } } } })) poPrice.set(l.id, Math.round(Math.round(num(l.unitPrice) * (1 - num(l.discountPct) / 100) * 100) * copRate(l.order)) / 100);
  }
  const unitCost = (l: { productId: string; sourceLineId: string | null }) => (l.sourceLineId && poPrice.has(l.sourceLineId) ? poPrice.get(l.sourceLineId)! : num(products.get(l.productId)?.cost));
  return { t, src, dest, finalDest, arrivalOp, products, plan, type, need, lotPlan, opts, unitCost };
}

/** Aplica una validación ya planeada dentro de una transacción: existencias, lotes, Kardex, backorder y recepción de compra. */
async function applyTransfer(ctx: ExecContext, tx: ExecContext["db"], P: Prepared) {
  const { t, src, dest, finalDest, arrivalOp, products, plan, type, need, lotPlan, opts } = P;
  let backorderId = null as string | null, arrivalId = null as string | null;
  const claimed = await tx.transfer.updateMany({ where: { id: t.id, status: { in: OPEN } }, data: { status: "done", doneAt: new Date(), destLocationId: dest.id } });
  if (claimed.count !== 1) throw new ValidationError({ status: "La transferencia ya fue validada o está siendo procesada por otra persona" });
  // Ajustes y conteos: la existencia debe seguir siendo la que se vio. La actualización bloquea la fila hasta el final,
  // así dos ajustes al mismo tiempo no se pisan (el segundo encuentra otra cantidad y se detiene).
  if (opts.expect) {
    const at = holdsStock(src.kind) ? src : dest;
    for (const [productId, q] of opts.expect) {
      const c = await tx.stockQuant.updateMany({ where: { productId, locationId: at.id, quantity: q }, data: { quantity: { increment: 0 } } });
      if (c.count !== 1) {
        const now = num((await tx.stockQuant.findFirst({ where: { productId, locationId: at.id } }))?.quantity);
        throw new ValidationError({ stale: `La existencia de ${products.get(productId)?.name ?? "un producto"} en ${at.name} cambió mientras ajustabas (había ${q}, ahora hay ${now}). No se aplicó nada: revisa la cantidad y vuelve a intentarlo.` });
      }
    }
  }
  for (const [productId, qty] of need) {
    if (holdsStock(src.kind)) {
      if (opts.allowNegative) {
        await tx.stockQuant.upsert({ where: { productId_locationId: { productId, locationId: src.id } }, create: { organizationId: ctx.orgId, productId, locationId: src.id, quantity: -qty }, update: { quantity: { decrement: qty } } });
      } else {
        const dec = await tx.stockQuant.updateMany({ where: { productId, locationId: src.id, quantity: { gte: qty } }, data: { quantity: { decrement: qty } } });
        if (dec.count !== 1) {
          const have = num((await tx.stockQuant.findFirst({ where: { productId, locationId: src.id } }))?.quantity);
          throw new ValidationError({ stock: `Stock insuficiente de ${products.get(productId)?.name} en ${src.name}: hay ${have}, se requieren ${qty}` });
        }
      }
    }
    if (holdsStock(dest.kind)) {
      await tx.stockQuant.upsert({ where: { productId_locationId: { productId, locationId: dest.id } }, create: { organizationId: ctx.orgId, productId, locationId: dest.id, quantity: qty }, update: { quantity: { increment: qty } } });
    }
  }
  const reference = t.origin ? `${t.number} · ${t.origin}` : t.number;
  // Series: una unidad no puede estar dos veces en inventario (se revisa dentro de la transacción, con el lote bloqueado)
  const hasSerial = plan.some((p) => lotPlan.has(p.line.id) && products.get(p.line.productId)?.tracking === "serial");
  const ownLocs = hasSerial && holdsStock(dest.kind)
    ? (await tx.location.findMany({ where: { kind: { in: ["INTERNAL", "TRANSIT"] } }, select: { id: true } })).map((l) => l.id) : [];
  for (const p of plan.filter((x) => x.qty > 0)) {
    const productId = p.line.productId;
    const unitCost = P.unitCost(p.line);
    const assigns = lotPlan.get(p.line.id);
    if (!assigns) {
      await tx.stockMovement.create({ data: { organizationId: ctx.orgId, productId, type, quantity: p.qty, fromLocationId: src.id, toLocationId: dest.id, transferId: t.id, reference, userId: ctx.actorId, unitCost } });
      continue;
    }
    const serial = products.get(productId)?.tracking === "serial";
    const moved: { lotId: string; name: string; qty: number }[] = [];
    for (const a of assigns) {
      let lotId = a.lotId;
      if (!lotId && a.create && a.name) {
        const lot = await tx.stockLot.upsert({
          where: { organizationId_productId_name: { organizationId: ctx.orgId, productId, name: a.name } },
          create: { organizationId: ctx.orgId, productId, name: a.name, expiresAt: a.expiresAt ?? null }, update: {},
        });
        lotId = lot.id;
      }
      if (lotId) {
        // Recepción en un lote que ya existía sin vencimiento: se le pone el que se escribió
        if (a.expiresAt && holdsStock(dest.kind)) await tx.stockLot.updateMany({ where: { id: lotId, expiresAt: null }, data: { expiresAt: a.expiresAt } });
        if (serial && holdsStock(dest.kind)) await tx.stockLot.updateMany({ where: { id: lotId }, data: { productId } }); // bloquea la serie
        if (holdsStock(src.kind)) {
          const dec = await tx.lotQuant.updateMany({ where: { lotId, locationId: src.id, quantity: { gte: a.qty } }, data: { quantity: { decrement: a.qty } } });
          if (dec.count !== 1) throw new ValidationError({ lots: `La existencia del lote ${a.name} cambió mientras validabas. Intenta de nuevo.` });
        }
        if (holdsStock(dest.kind)) {
          await tx.lotQuant.upsert({ where: { lotId_locationId: { lotId, locationId: dest.id } }, create: { organizationId: ctx.orgId, lotId, productId, locationId: dest.id, quantity: a.qty }, update: { quantity: { increment: a.qty } } });
          if (serial) {
            const held = await tx.lotQuant.aggregate({ where: { lotId, locationId: { in: ownLocs } }, _sum: { quantity: true } });
            if (num(held._sum.quantity) > 1) throw new ValidationError({ lots: `La serie ${a.name} de ${products.get(productId)?.name} ya está en inventario` });
          }
        }
        moved.push({ lotId, name: a.name ?? "", qty: a.qty });
      }
      await tx.stockMovement.create({ data: { organizationId: ctx.orgId, productId, type, quantity: a.qty, fromLocationId: src.id, toLocationId: dest.id, transferId: t.id, reference, userId: ctx.actorId, lotId, unitCost } });
    }
    if (moved.length) await tx.transferLine.update({ where: { id: p.line.id }, data: { lots: [...(Array.isArray(p.line.lots) ? p.line.lots : []), ...moved] as object[] } });
  }
  // Cierra las líneas con lo movido (lo pendiente pasa a un backorder)
  for (const p of plan) await tx.transferLine.update({ where: { id: p.line.id }, data: { quantity: round3(num(p.line.doneQty) + p.qty), doneQty: round3(num(p.line.doneQty) + p.qty) } });

  // En la misma transacción: lo pendiente y la llegada nunca se pierden si algo falla
  const inTx = { ...ctx, db: tx };
  const pendingLines = plan.filter((p) => p.remaining > 0);
  if (pendingLines.length) {
    const bo = await createTransfer(inTx, {
      operationTypeId: t.operationTypeId, srcLocationId: t.srcLocationId, destLocationId: finalDest.id,
      origin: t.origin ?? undefined, sourceType: t.sourceType ?? undefined, sourceId: t.sourceId ?? undefined, partnerName: t.partnerName ?? undefined,
      lines: pendingLines.map((p) => ({ productId: p.line.productId, quantity: p.remaining, description: p.line.description ?? undefined, sourceLineId: p.line.sourceLineId ?? undefined })),
    });
    backorderId = bo.id;
  }
  if (arrivalOp) {
    const arrival = await createTransfer(inTx, {
      operationTypeId: arrivalOp.id, srcLocationId: dest.id, destLocationId: finalDest.id, origin: t.origin ? `${t.number} · ${t.origin}` : t.number,
      sourceType: "transit", sourceId: t.id, partnerName: t.partnerName ?? undefined,
      lines: plan.filter((p) => p.qty > 0).map((p) => ({ productId: p.line.productId, quantity: p.qty, description: p.line.description ?? undefined, sourceLineId: p.line.id })),
    });
    arrivalId = arrival.id;
  }
  // Recepción de compra: cantidades recibidas, estado de la orden y costo promedio en la misma transacción.
  // Si algo falla no queda la mercancía adentro con la orden «por recibir» (y una nueva recepción no la duplica).
  if (t.sourceType === "purchase_order" && t.sourceId) {
    const { onReceiptDone } = await import("./purchasing");
    await onReceiptDone(inTx, t.sourceId, plan.filter((p) => p.qty > 0).map((p) => ({ sourceLineId: p.line.sourceLineId, qty: p.qty })), { finish: false });
  }
  return { backorderId, arrivalId };
}

/** Después de la transacción: totales, eventos, avisos, ganchos del documento y reabastecimiento. */
async function finishTransfer(ctx: ExecContext, P: Prepared, r: { backorderId: string | null; arrivalId: string | null }) {
  const { t, src, finalDest, plan, type } = P;
  const { backorderId, arrivalId } = r;
  // Eventos: StockMoved / InventoryBelowMinimum por producto + TransferDone
  const totals = await recomputeProductStock(ctx, plan.map((p) => p.line.productId));
  for (const [productId, x] of totals) {
    await emitEvent(ctx, "StockMoved", "product", productId, { before: x.before, after: x.after, type, transfer: t.number });
    // Entre bodegas propias (o en camino) la empresa no pierde existencias: no es una alerta de mínimo
    if (type !== "INTERNAL" && x.minStock > 0 && x.before >= x.minStock && x.after < x.minStock) {
      await emitEvent(ctx, "InventoryBelowMinimum", "product", productId, { stock: x.after, minStock: x.minStock });
    }
  }
  await emitEvent(ctx, "TransferDone", "transfer", t.id, { number: t.number, kind: t.operationType.kind, origin: t.origin, backorderId });
  if (arrivalId && finalDest.warehouseId) {
    const to = await ctx.db.warehouse.findUnique({ where: { id: finalDest.warehouseId }, select: { name: true, receiverIds: true } });
    if (to?.receiverIds.length) await notify(ctx, to.receiverIds.filter((u) => u !== ctx.actorId), { title: `Mercancía en camino a ${to.name}`, body: `${t.number}: confírmala cuando llegue.`, link: `/inventory/transfers/${arrivalId}` });
  }
  if (t.operationType.kind === "RECEIPT") {
    for (const p of plan.filter((x) => x.qty > 0)) await emitEvent(ctx, "GoodsReceived", "product", p.line.productId, { quantity: p.qty, transfer: t.number });
  }

  // Ganchos del documento origen
  const moved = plan.filter((p) => p.qty > 0).map((p) => ({ sourceLineId: p.line.sourceLineId, productId: p.line.productId, qty: p.qty }));
  if (t.sourceType === "purchase_order" && t.sourceId) {
    // Las cantidades y el costo ya quedaron en la transacción: aquí solo se cierra la orden si llegó completa
    const { finishReceipt } = await import("./purchasing");
    await finishReceipt(ctx, t.sourceId);
  } else if (t.sourceType === "sales_order" && t.sourceId) {
    // Recalcula lo entregado desde las entregas hechas (idempotente: repetirlo no duplica nada)
    const { onDeliveryDone } = await import("./sales-orders");
    await onDeliveryDone(ctx, t.sourceId, moved);
  }

  // Lo que entró o salió cambia qué salidas están listas
  for (const l of new Set([src, finalDest])) if (l.kind === "INTERNAL") await reserveAt(ctx, l.id);

  // Reabastecimiento automático (reglas AUTO). El movimiento ya quedó hecho: un problema en una regla no puede mostrarlo como fallido.
  try {
    const { runReplenishment } = await import("./replenishment");
    await runReplenishment(ctx, { productIds: [...totals.keys()] });
  } catch (e) {
    console.error("[ORKEST] Reabastecimiento automático tras", t.number, e);
  }
}

/**
 * Valida una transferencia. `done` permite cantidades parciales por línea:
 * lo no entregado queda en un backorder con el mismo origen.
 */
export async function validateTransfer(ctx: ExecContext, transferId: string, done?: Record<string, number>, opts: ValidateOpts = {}) {
  const P = await prepareTransfer(ctx, transferId, done, opts);
  // Movimiento atómico: reserva la transferencia, descuenta solo si alcanza (por producto), ingresa y registra.
  const r = await ctx.db.$transaction((tx) => applyTransfer(ctx, tx as unknown as ExecContext["db"], P), { timeout: 30_000 }); // recepciones con muchas series hacen varias escrituras por unidad
  await finishTransfer(ctx, P, r);
  return r;
}

/** Valida varias transferencias todo o nada (p. ej. las entradas y salidas de un mismo conteo). */
export async function validateTransfers(ctx: ExecContext, items: { transferId: string; opts?: ValidateOpts }[]) {
  const prepared: Prepared[] = [];
  for (const i of items) prepared.push(await prepareTransfer(ctx, i.transferId, undefined, i.opts ?? {}));
  const results = await ctx.db.$transaction(async (tx) => {
    const out: { backorderId: string | null; arrivalId: string | null }[] = [];
    for (const P of prepared) out.push(await applyTransfer(ctx, tx as unknown as ExecContext["db"], P));
    return out;
  }, { timeout: 30_000 });
  for (let i = 0; i < prepared.length; i++) await finishTransfer(ctx, prepared[i], results[i]);
  return results;
}

/**
 * Crea y valida un movimiento DENTRO de una transacción que ya abrió quien llama (p. ej. crear un producto con su
 * existencia inicial: todo o nada). `inTx` es el contexto con la transacción como base de datos.
 * Devuelve lo que hay que correr después de confirmar la transacción (totales, eventos, reabastecimiento).
 */
export async function moveInTx(inTx: ExecContext, d: Parameters<typeof createTransfer>[1], opts: ValidateOpts | ((lines: { id: string; productId: string }[]) => ValidateOpts) = {}) {
  const t = await createTransfer(inTx, d);
  // Como en moveNow: las opciones pueden depender de las líneas creadas (lotes por línea)
  const o = typeof opts === "function" ? opts(await inTx.db.transferLine.findMany({ where: { transferId: t.id } })) : opts;
  const P = await prepareTransfer(inTx, t.id, undefined, o);
  const r = await applyTransfer(inTx, inTx.db, P);
  return { transfer: t, after: (ctx: ExecContext) => finishTransfer(ctx, P, r) };
}

type MoveOpts = Parameters<typeof validateTransfer>[3];

/** Crea y valida de inmediato; si la validación falla, la transferencia se cancela (no deja demanda fantasma). */
export async function moveNow(ctx: ExecContext, d: Parameters<typeof createTransfer>[1], opts: MoveOpts | ((lines: { id: string; productId: string }[]) => MoveOpts) = {}) {
  const t = await createTransfer(ctx, d);
  try {
    const o = typeof opts === "function" ? opts(await ctx.db.transferLine.findMany({ where: { transferId: t.id } })) : opts;
    const r = await validateTransfer(ctx, t.id, undefined, o);
    return { ...t, ...r };
  } catch (e) {
    // Si alcanzó a moverse, se respeta: solo se cancela lo que sigue abierto
    const c = await ctx.db.transfer.updateMany({ where: { id: t.id, status: { in: OPEN } }, data: { status: "canceled" } });
    if (c.count) await reserveAt(ctx, t.srcLocationId);
    throw e;
  }
}

export async function updateWarehouse(ctx: ExecContext, id: string, d: WarehouseInput) {
  if (!d.name.trim()) throw new ValidationError({ name: "El nombre es obligatorio" });
  const extra = details(d);
  const wh = await ctx.db.warehouse.findUniqueOrThrow({ where: { id } });
  if (extra.kind === "QUARANTINE" && wh.kind !== "QUARANTINE") {
    if (wh.active && (await defaultWarehouse(ctx)).id === id) throw new ValidationError({ kind: "Es la bodega principal: elige otra como principal antes de usarla para averías" });
    const out = wh.stockLocationId ? await ctx.db.transfer.count({ where: { srcLocationId: wh.stockLocationId, status: { in: OPEN }, operationType: { kind: { in: ["DELIVERY", "MANUFACTURING"] } } } }) : 0;
    if (out) throw new ValidationError({ kind: `Tiene ${out} ${out === 1 ? "entrega pendiente" : "entregas pendientes"}: complétalas antes de usarla para averías` });
  }
  const receiverIds = await checkedReceivers(ctx, wh.receiverIds, d.receiverIds);
  await ctx.db.warehouse.update({ where: { id }, data: { name: d.name.trim(), ...extra, receiverIds } });
}

/** Bodega principal: la que se usa cuando un documento no indica almacén. */
export async function setMainWarehouse(ctx: ExecContext, id: string) {
  const all = await ctx.db.warehouse.findMany({ orderBy: { position: "asc" } });
  const wh = all.find((w) => w.id === id);
  if (!wh) throw new ValidationError({ warehouse: "Almacén no encontrado" });
  if (!wh.active) throw new ValidationError({ warehouse: "Restaura el almacén antes de hacerlo principal" });
  if (wh.kind === "QUARANTINE") throw new ValidationError({ warehouse: "La bodega de averías no puede ser la principal" });
  const order = [wh, ...all.filter((w) => w.id !== id)];
  await ctx.db.$transaction(order.map((w, position) => ctx.db.warehouse.update({ where: { id: w.id }, data: { position } })));
}

/** Archiva un almacén solo si está vacío y sin transferencias abiertas. */
export async function archiveWarehouse(ctx: ExecContext, id: string) {
  const wh = await ctx.db.warehouse.findUniqueOrThrow({ where: { id } });
  const locs = (await ctx.db.location.findMany({ where: { warehouseId: id }, select: { id: true } })).map((l) => l.id);
  const stock = await ctx.db.stockQuant.aggregate({ where: { locationId: { in: locs }, quantity: { not: 0 } }, _count: true });
  if (stock._count) throw new ValidationError({ warehouse: `${wh.name} todavía tiene existencias. Trasládalas antes de archivarlo.` });
  const open = await ctx.db.transfer.count({ where: { status: { notIn: ["done", "canceled"] }, OR: [{ srcLocationId: { in: locs } }, { destLocationId: { in: locs } }] } });
  if (open) throw new ValidationError({ warehouse: `${wh.name} tiene ${open} transferencia(s) abiertas.` });
  if (!(await ctx.db.warehouse.count({ where: { active: true, kind: { not: "QUARANTINE" }, id: { not: id } } }))) throw new ValidationError({ warehouse: "Debe quedar al menos una bodega activa para operar" });
  // Documentos que todavía van a usar este almacén
  const [sales, purchases, productions, registers] = await Promise.all([
    ctx.db.salesOrder.count({ where: { warehouseId: id, status: "confirmed", deliveryStatus: { not: "full" } } }),
    ctx.db.purchaseOrder.count({ where: { warehouseId: id, status: { in: ["draft", "sent", "to_approve", "purchase"] }, receiptStatus: { not: "full" } } }),
    ctx.db.productionOrder.count({ where: { warehouseId: id, status: { in: ["draft", "confirmed", "in_progress"] } } }),
    ctx.db.posRegister.count({ where: { warehouseId: id, active: true } }),
  ]);
  const uses = [[sales, "pedidos de venta por entregar"], [purchases, "compras por recibir"], [productions, "órdenes de producción abiertas"], [registers, "cajas del punto de venta"]].filter(([n]) => n).map(([n, l]) => `${l}: ${n}`);
  if (uses.length) throw new ValidationError({ warehouse: `${wh.name} todavía está en uso (${uses.join(", ")}).` });
  await ctx.db.warehouse.update({ where: { id }, data: { active: false } });
}

export async function restoreWarehouse(ctx: ExecContext, id: string) {
  const limit = await warehouseLimit(ctx);
  if ((await ctx.db.warehouse.count({ where: { active: true } })) >= limit) throw new ValidationError({ warehouse: `Ya tienes ${limit} almacenes activos` });
  // Vuelve al final: restaurar una bodega no le quita en silencio el puesto de principal a la actual
  const last = await ctx.db.warehouse.aggregate({ where: { active: true }, _max: { position: true } });
  await ctx.db.warehouse.update({ where: { id }, data: { active: true, position: (last._max.position ?? -1) + 1 } });
}

export type TransferMode = "now" | "transit" | "pending";

/**
 * Traslado entre almacenes.
 *  now: se mueve ya · transit: sale ya y el destino confirma la llegada · pending: bodega lo prepara después.
 * No toma lo apartado para otras salidas listas, salvo con `force`.
 */
export async function transferProducts(ctx: ExecContext, d: { fromWarehouseId: string; toWarehouseId: string; lines: { productId: string; quantity: number }[]; mode: TransferMode; note?: string; scheduledAt?: Date; force?: boolean }) {
  if (d.fromWarehouseId === d.toWarehouseId) throw new ValidationError({ warehouse: "El origen y el destino deben ser almacenes distintos" });
  if (d.lines.some((l) => !(l.quantity > 0))) throw new ValidationError({ quantity: "La cantidad debe ser mayor que cero" });
  await assertWholeQuantities(ctx, d.lines);
  const [from, to] = await Promise.all([
    ctx.db.warehouse.findUniqueOrThrow({ where: { id: d.fromWarehouseId } }),
    ctx.db.warehouse.findUniqueOrThrow({ where: { id: d.toWarehouseId } }),
  ]);
  if (!from.active || !to.active) throw new ValidationError({ warehouse: "Ambos almacenes deben estar activos" });
  const op = await operationType(ctx, to.id, "INTERNAL");
  const data = {
    operationTypeId: op.id, srcLocationId: from.stockLocationId!, destLocationId: to.stockLocationId!,
    lines: d.lines, origin: d.note || `Traslado ${from.code} → ${to.code}`, scheduledAt: d.scheduledAt,
  };
  if (d.mode === "pending" || (ctx.actorId && !canReceiveAt(ctx, from))) {
    const t = await createTransfer(ctx, data);
    const dispatcher = canReceiveAt(ctx, from) ? "" : await receiverNames(ctx, from.receiverIds);
    if (dispatcher) await notify(ctx, from.receiverIds.filter((u) => u !== ctx.actorId), { title: `Despacho pedido desde ${from.name}`, body: `${t.number}: ${d.lines.length} producto${d.lines.length === 1 ? "" : "s"} hacia ${to.name}. Despáchalo cuando esté listo.`, link: `/inventory/transfers/${t.id}` });
    return { ...t, backorderId: null, arrivalId: null, dispatcher };
  }
  if (!d.force) {
    const want = new Map<string, number>();
    for (const l of d.lines) want.set(l.productId, round3((want.get(l.productId) ?? 0) + l.quantity));
    const reserved = await reservedQty(ctx, [...want.keys()], from.stockLocationId!);
    for (const [productId, qty] of want) {
      const held = reserved.get(productId) ?? 0;
      const have = await qtyAt(ctx, productId, from.stockLocationId!);
      if (held > 0 && qty <= have && qty > round3(have - held)) {
        const p = await ctx.db.product.findUnique({ where: { id: productId }, select: { name: true } });
        throw new ValidationError({ reserved: `${p?.name}: hay ${have} en ${from.code}, pero ${held} ya están apartadas para otras salidas (libres: ${Math.max(0, round3(have - held))}). Para moverlas igual, marca «Usar también lo apartado».` });
      }
    }
  }
  return { ...(await moveNow(ctx, data, { viaTransit: d.mode === "transit" })), dispatcher: "" };
}

/** Traslado de un solo producto (movido de inmediato o pendiente). */
export function transferBetweenWarehouses(ctx: ExecContext, d: { productId: string; fromWarehouseId: string; toWarehouseId: string; quantity: number; validate: boolean; note?: string }) {
  return transferProducts(ctx, { fromWarehouseId: d.fromWarehouseId, toWarehouseId: d.toWarehouseId, lines: [{ productId: d.productId, quantity: d.quantity }], mode: d.validate ? "now" : "pending", note: d.note });
}

export async function cancelTransfer(ctx: ExecContext, transferId: string) {
  const t = await ctx.db.transfer.findUniqueOrThrow({ where: { id: transferId } });
  if (t.sourceType === "transit") throw new ValidationError({ status: "La mercancía ya salió: recíbela, devuélvela al origen o repórtala como perdida" });
  const c = await ctx.db.transfer.updateMany({ where: { id: t.id, status: { in: OPEN } }, data: { status: "canceled" } });
  if (!c.count) throw new ValidationError({ status: t.status === "canceled" ? "La transferencia ya estaba cancelada" : "No se puede cancelar una transferencia validada" });
  await reserveAt(ctx, t.srcLocationId);
}

/** Cancela las transferencias abiertas de un documento (p. ej. la entrega de un pedido cancelado). */
export async function cancelTransfersOf(ctx: ExecContext, sourceType: string, sourceId: string) {
  for (const t of await ctx.db.transfer.findMany({ where: { sourceType, sourceId, status: { in: OPEN } }, select: { id: true } })) await cancelTransfer(ctx, t.id);
}

/** Cierra lo que sigue en camino: vuelve al almacén de origen o se da de baja como perdido. */
export async function closeTransit(ctx: ExecContext, transferId: string, how: "return" | "lost", note?: string) {
  const t = await ctx.db.transfer.findUniqueOrThrow({ where: { id: transferId } });
  if (t.sourceType !== "transit" || !OPEN.includes(t.status)) throw new ValidationError({ status: "Este traslado no tiene mercancía en camino" });
  const sent = await ctx.db.transfer.findUniqueOrThrow({ where: { id: t.sourceId! } });
  // Lo que no llegó lo cierra quien debía recibirlo (si la bodega tiene responsables)
  const to = await ctx.db.location.findUniqueOrThrow({ where: { id: t.destLocationId }, include: { warehouse: { select: { name: true, receiverIds: true } } } });
  if (!canReceiveAt(ctx, to.warehouse)) throw new ValidationError({ status: `Solo ${await receiverNames(ctx, to.warehouse!.receiverIds)} puede cerrar lo que va en camino a ${to.warehouse!.name}` });
  const dest = how === "return" ? await ctx.db.location.findUniqueOrThrow({ where: { id: sent.srcLocationId }, include: { warehouse: true } }) : { ...(await virtualLocation(ctx, "ADJUSTMENT")), warehouse: null };
  if (dest.warehouse && !dest.warehouse.active) throw new ValidationError({ warehouse: `${dest.warehouse.name} está archivado: restáuralo para devolver la mercancía` });
  const origin = `${sent.number} · ${how === "return" ? "Devuelto al origen" : "Perdido en el camino"}${note?.trim() ? `: ${note.trim().slice(0, 120)}` : ""}`;
  const c = await ctx.db.transfer.updateMany({ where: { id: t.id, status: { in: OPEN } }, data: { destLocationId: dest.id, origin } });
  if (!c.count) throw new ValidationError({ status: "Otra persona ya cerró este traslado" });
  try {
    await validateTransfer(ctx, t.id, undefined, { receiverChecked: true });
  } catch (e) {
    await ctx.db.transfer.updateMany({ where: { id: t.id, status: { in: OPEN } }, data: { destLocationId: t.destLocationId, origin: t.origin } });
    throw e;
  }
}

/** ¿Se puede deshacer? Solo traslados directos y ajustes: ventas, compras y producción tienen su propio proceso. */
export const isReversible = (t: { status: string; sourceType: string | null }, src: string, dest: string) =>
  t.status === "done" && !["transit", "reversal", "production", "sales_order", "purchase_order", "pos_order"].includes(t.sourceType ?? "")
  && [src, dest].every((k) => k === "INTERNAL" || k === "ADJUSTMENT");

/** Deshace un traslado o ajuste con el movimiento contrario (los mismos lotes). Una sola vez por documento. */
export async function reverseTransfer(ctx: ExecContext, transferId: string) {
  const t = await ctx.db.transfer.findUniqueOrThrow({ where: { id: transferId } });
  const kind = async (id: string) => (await ctx.db.location.findUniqueOrThrow({ where: { id } })).kind;
  const [srcKind, destKind] = [await kind(t.srcLocationId), await kind(t.destLocationId)];
  if (!isReversible(t, srcKind, destKind)) throw new ValidationError({ status: "Solo se deshacen traslados entre almacenes y ajustes ya hechos" });
  // Deshacer un ajuste es otro ajuste: en una bodega con responsables solo lo hacen ellos
  if (srcKind === "ADJUSTMENT" || destKind === "ADJUSTMENT") {
    const inside = await ctx.db.location.findUniqueOrThrow({ where: { id: srcKind === "ADJUSTMENT" ? t.destLocationId : t.srcLocationId } });
    if (inside.warehouseId) await assertCanAdjust(ctx, inside.warehouseId);
  }
  return undoTransfer(ctx, t.id);
}

/** Movimiento contrario de una transferencia hecha. Quien llama decide si su proceso permite deshacerla. */
export async function undoTransfer(ctx: ExecContext, transferId: string) {
  const t = await ctx.db.transfer.findUniqueOrThrow({ where: { id: transferId }, include: { lines: true } });
  const number = `${t.number}-DEV`; // número único: dos personas no pueden deshacer lo mismo
  await ctx.db.transfer.deleteMany({ where: { number, status: "canceled" } });
  if (await ctx.db.transfer.findFirst({ where: { number } })) throw new ValidationError({ status: "Este movimiento ya se deshizo" });
  const lots = new Map<string, LotRequest[]>(), qty = new Map<string, number>();
  for (const l of t.lines) {
    qty.set(l.productId, round3((qty.get(l.productId) ?? 0) + num(l.doneQty)));
    for (const x of Array.isArray(l.lots) ? (l.lots as { name: string; qty: number }[]) : []) {
      const list = lots.get(l.productId) ?? [];
      const same = list.find((y) => y.name === x.name);
      if (same) same.qty = round3(same.qty + x.qty); else list.push({ name: x.name, qty: x.qty });
      lots.set(l.productId, list);
    }
  }
  return moveNow(ctx, {
    number, operationTypeId: t.operationTypeId, srcLocationId: t.destLocationId, destLocationId: t.srcLocationId, origin: `Deshace ${t.number}`, sourceType: "reversal", sourceId: t.id,
    lines: [...qty].map(([productId, quantity]) => ({ productId, quantity })),
  }, (lines) => ({ lots: Object.fromEntries(lines.filter((l) => round3((lots.get(l.productId) ?? []).reduce((s, x) => s + x.qty, 0)) === qty.get(l.productId)).map((l) => [l.id, lots.get(l.productId)!])) }));
}

/** Entrada o salida puntual con motivo (avería, vencido, consumo interno, sobrante…). */
export async function registerInOut(ctx: ExecContext, d: { productId: string; warehouseId: string; direction: "in" | "out"; quantity: number; reason: string }) {
  if (!(Number.isFinite(d.quantity) && d.quantity > 0)) throw new ValidationError({ quantity: "La cantidad debe ser mayor que cero" });
  if (!d.reason.trim()) throw new ValidationError({ reason: "Indica el motivo" });
  const wh = await ctx.db.warehouse.findUniqueOrThrow({ where: { id: d.warehouseId } });
  await assertCanAdjust(ctx, wh.id);
  await assertWholeQuantities(ctx, [{ productId: d.productId, quantity: d.quantity }]);
  const [adj, op] = await Promise.all([virtualLocation(ctx, "ADJUSTMENT"), operationType(ctx, wh.id, "INTERNAL")]);
  const into = d.direction === "in";
  return moveNow(ctx, {
    operationTypeId: op.id, srcLocationId: into ? adj.id : wh.stockLocationId!, destLocationId: into ? wh.stockLocationId! : adj.id,
    lines: [{ productId: d.productId, quantity: d.quantity }], origin: `${into ? "Entrada" : "Salida"}: ${d.reason.trim().slice(0, 120)}`, sourceType: "adjustment",
  });
}

/**
 * Ajuste de inventario de varias existencias de una ubicación, todo o nada (conteos y ajustes).
 * `expected`: lo que había cuando se empezó a contar. Dentro de la transacción se vuelve a revisar cada existencia:
 * si algo se movió mientras tanto, no se aplica nada (el ajuste no borra el movimiento de otra persona).
 */
export async function adjustMany(ctx: ExecContext, locationId: string, items: { productId: string; newQty: number; expected?: number }[], reason = "Ajuste de inventario") {
  if (items.some((i) => !Number.isFinite(i.newQty) || i.newQty < 0)) throw new ValidationError({ quantity: "La existencia contada debe ser un número mayor o igual a cero" });
  if (new Set(items.map((i) => i.productId)).size !== items.length) throw new ValidationError({ lines: "Un producto aparece dos veces en el ajuste" });
  const loc = await ctx.db.location.findUniqueOrThrow({ where: { id: locationId } });
  if (loc.kind !== "INTERNAL" || !loc.warehouseId) throw new ValidationError({ location: "Solo se ajustan ubicaciones internas" });
  await assertCanAdjust(ctx, loc.warehouseId);
  const quants = new Map((await ctx.db.stockQuant.findMany({ where: { locationId, productId: { in: items.map((i) => i.productId) } } })).map((q) => [q.productId, round3(num(q.quantity))]));
  const changes = items.map((i) => {
    const before = quants.get(i.productId) ?? 0;
    // Lo que se vio al empezar manda: si ya cambió, la revisión dentro de la transacción lo detiene
    const seen = i.expected !== undefined ? round3(i.expected) : before;
    return { productId: i.productId, newQty: round3(i.newQty), before: seen, delta: round3(i.newQty - seen) };
  }).filter((c) => c.delta !== 0);
  if (!changes.length) return { transfers: [] as Awaited<ReturnType<typeof createTransfer>>[], changes };
  await assertWholeQuantities(ctx, changes.map((c) => ({ productId: c.productId, quantity: c.newQty })));
  // La existencia debe tener su fila para poder bloquearla en la transacción (un producto nuevo en la bodega arranca en 0)
  for (const c of changes) if (!quants.has(c.productId)) {
    await ctx.db.stockQuant.upsert({ where: { productId_locationId: { productId: c.productId, locationId } }, create: { organizationId: ctx.orgId, productId: c.productId, locationId, quantity: 0 }, update: {} });
  }
  const adj = await virtualLocation(ctx, "ADJUSTMENT");
  const op = await operationType(ctx, loc.warehouseId, "INTERNAL");
  const groups = [changes.filter((c) => c.delta > 0), changes.filter((c) => c.delta < 0)].filter((g) => g.length);
  const created: { t: Awaited<ReturnType<typeof createTransfer>>; expect: Map<string, number> }[] = [];
  try {
    for (const g of groups) {
      const up = g[0].delta > 0;
      const t = await createTransfer(ctx, {
        operationTypeId: op.id, srcLocationId: up ? adj.id : loc.id, destLocationId: up ? loc.id : adj.id,
        lines: g.map((c) => ({ productId: c.productId, quantity: Math.abs(c.delta) })), origin: reason, sourceType: "adjustment",
      });
      created.push({ t, expect: new Map(g.map((c) => [c.productId, c.before])) });
    }
    await validateTransfers(ctx, created.map((c) => ({ transferId: c.t.id, opts: { expect: c.expect } })));
  } catch (e) {
    // Nada quedó aplicado: se cancelan los documentos abiertos para no dejar demanda fantasma
    if (created.length) {
      const c = await ctx.db.transfer.updateMany({ where: { id: { in: created.map((x) => x.t.id) }, status: { in: OPEN } }, data: { status: "canceled" } });
      if (c.count) await reserveAt(ctx, loc.id);
    }
    throw e;
  }
  return { transfers: created.map((c) => c.t), changes };
}

/** Ajuste de inventario: deja la existencia de una ubicación en `newQty`. */
export async function adjustStock(ctx: ExecContext, productId: string, locationId: string, newQty: number, reason = "Ajuste de inventario") {
  const r = await adjustMany(ctx, locationId, [{ productId, newQty }], reason);
  return r.transfers[0] ?? null;
}

/** Atajo de compatibilidad: movimiento rápido en el almacén principal. */
export async function quickMove(ctx: ExecContext, productId: string, type: "IN" | "OUT" | "ADJUST", quantity: number, reference?: string) {
  const wh = await defaultWarehouse(ctx);
  if (type === "ADJUST") return adjustStock(ctx, productId, wh.stockLocationId!, quantity, reference ?? "Ajuste");
  const kind = type === "IN" ? "RECEIPT" : "DELIVERY";
  const op = await operationType(ctx, wh.id, kind);
  return moveNow(ctx, { operationTypeId: op.id, lines: [{ productId, quantity: Math.abs(quantity) }], origin: reference });
}
