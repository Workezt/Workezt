import type { ExecContext } from "@/lib/core/context";
import { ValidationError } from "./crm";
import { todayKey } from "./ops-shared";

/**
 * Lotes y números de serie (trazabilidad, como stock.lot de Odoo).
 *
 * - Product.tracking: none | lot | serial.
 * - LotQuant desglosa StockQuant por lote; lo que no está en ningún lote es existencia "sin lote".
 * - Salidas: si no se indican lotes, se toman primero los que vencen antes (FEFO) y luego los más antiguos;
 *   si no alcanzan, el resto sale de la existencia "sin lote".
 * - Al cliente o a producción nunca sale un lote vencido (ni elegido ni automático); a averías o de baja sí.
 * - Entradas: si no se indican, se crea un lote con el número de la transferencia (series: una por unidad).
 */
export type Tracking = "none" | "lot" | "serial";
export const TRACKING_LABEL: Record<string, string> = { none: "Sin seguimiento", lot: "Por lotes", serial: "Por número de serie" };

export type LotRequest = { name: string; qty: number; expiresAt?: Date | null };
/** Lo que se mueve de una línea: un lote existente (lotId), uno por crear (name) o existencia sin lote (ambos null). */
export type LotAssign = { lotId: string | null; name: string | null; qty: number; expiresAt?: Date | null; create?: boolean };

const round3 = (v: number) => Math.round(v * 1000) / 1000;
/** Día civil en Bogotá (AAAA-MM-DD) de una fecha de vencimiento. */
const bogotaDay = (d: Date) => new Date(d.getTime() - 5 * 3600_000).toISOString().slice(0, 10);
/** ¿Ya venció? Un lote sirve hasta el final del día de su vencimiento (hora de Colombia). */
export const lotExpired = (expiresAt: Date | null | undefined, today = todayKey()) => !!expiresAt && bogotaDay(expiresAt) < today;
const dmy = (d: Date) => bogotaDay(d).split("-").reverse().join("/");
const num = (v: unknown) => Number(v ?? 0);
export const isTracked = (t: string | null | undefined) => t === "lot" || t === "serial";

/**
 * Interpreta lo que escribe el usuario: "L001:5, L002:3" o una serie por línea / separadas por coma.
 * Sin ":cantidad", cada serie vale 1; un único lote sin cantidad toma toda la cantidad de la línea.
 */
export function parseLotText(text: string, tracking: string, lineQty: number): LotRequest[] {
  // "L1:1,5" es 1,5 (coma decimal después de la cantidad), no dos lotes
  const parts = text.replace(/([:=×]\s*\d+),(\d)/g, "$1.$2").replace(/(\sx\s*\d+),(\d)/gi, "$1.$2").split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
  if (parts.length === 0) return [];
  const out = parts.map((p) => {
    // Cantidad tras ":" "=" "×" o una "x" separada por espacio ("L1 x5"); una x dentro del nombre ("Ax5", "SN-x2") es parte del nombre
    const m = p.match(/^(.+?)\s*(?:[:=×]|\s[xX])\s*([\d.,]+)$/);
    const name = (m ? m[1] : p).trim().slice(0, 80);
    const qty = m ? Number(m[2].replace(",", ".")) : tracking === "serial" ? 1 : parts.length === 1 ? lineQty : NaN;
    if (!name) throw new ValidationError({ lots: "Hay un lote sin nombre" });
    if (!Number.isFinite(qty) || qty <= 0) throw new ValidationError({ lots: `Indica la cantidad del lote ${name} (ej. ${name}:5)` });
    return { name, qty: round3(qty) };
  });
  return out;
}

type PlanLine = { lineId: string; productId: string; qty: number };
type Ctx = {
  transferNumber: string;
  srcId: string; srcInternal: boolean;
  destInternal: boolean;
  /** Tipo de ubicación destino: al cliente o a producción no sale ningún lote vencido */
  destKind?: string;
  /** Recepción de proveedor: los productos con «lote y vencimiento obligatorios» deben traerlos */
  requireLotExpiry?: boolean;
  products: Map<string, { name: string; tracking: string; /** Exige lote y vencimiento al recibir */ lotExpiry?: boolean }>;
  /** Mercancía en tránsito: cada línea solo puede recibir los lotes que salieron en su despacho */
  only?: Map<string, { lotId: string; qty: number }[]>;
};

/** Decide qué lotes mueve cada línea (antes de la transacción). Lanza ValidationError si algo no cuadra. */
export async function planLots(ctx: ExecContext, c: Ctx, lines: PlanLine[], requested?: Record<string, LotRequest[]>) {
  const result = new Map<string, LotAssign[]>();
  if (!c.srcInternal && !c.destInternal) return result;
  const tracked = lines.filter((l) => l.qty > 0 && isTracked(c.products.get(l.productId)?.tracking));
  if (tracked.length === 0) return result;

  const productIds = [...new Set(tracked.map((l) => l.productId))];
  const lots = await ctx.db.stockLot.findMany({ where: { productId: { in: productIds } } });
  const byName = new Map(lots.map((l) => [`${l.productId}\u0000${l.name.toLowerCase()}`, l]));
  // Existencia por lote en el origen (se va descontando a medida que se asigna dentro de esta transferencia)
  const atSrc = new Map<string, number>();
  if (c.srcInternal) {
    const q = await ctx.db.lotQuant.findMany({ where: { productId: { in: productIds }, locationId: c.srcId, quantity: { gt: 0 } } });
    for (const x of q) atSrc.set(x.lotId, num(x.quantity));
  }
  // Series que ya están en alguna ubicación interna (no pueden volver a entrar)
  const serialProducts = productIds.filter((id) => c.products.get(id)?.tracking === "serial");
  const serialInStock = new Set<string>();
  if (c.destInternal && serialProducts.length) {
    const q = await ctx.db.lotQuant.findMany({ where: { productId: { in: serialProducts }, quantity: { gt: 0 } }, select: { lotId: true, locationId: true } });
    const internal = new Set((await ctx.db.location.findMany({ where: { id: { in: [...new Set(q.map((x) => x.locationId))] }, kind: { in: ["INTERNAL", "TRANSIT"] } }, select: { id: true } })).map((l) => l.id));
    for (const x of q) if (internal.has(x.locationId) && !(c.srcInternal && x.locationId === c.srcId)) serialInStock.add(x.lotId);
  }
  // FEFO: vence primero, sale primero. Hacia el cliente o producción un lote vencido nunca sale
  // (ni elegido ni automático); una baja o un traslado a averías sí lo toma.
  const today = todayKey();
  const blockExpired = c.srcInternal && (c.destKind === "CUSTOMER" || c.destKind === "PRODUCTION");
  const where = c.destKind === "CUSTOMER" ? "al cliente" : "a producción";
  const isExpired = (l: { expiresAt: Date | null }) => blockExpired && lotExpired(l.expiresAt, today);
  const fefo = lots.slice().sort((a, b) => (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity) || a.createdAt.getTime() - b.createdAt.getTime());
  // Existencia «sin lote» en el origen (para saber si lo que falta puede salir de ahí cuando solo quedan vencidos)
  const untracked = new Map<string, number>();
  let untrackedLoaded = false;
  const untrackedAt = async (productId: string) => {
    if (!untrackedLoaded) {
      untrackedLoaded = true;
      const quants = await ctx.db.stockQuant.findMany({ where: { productId: { in: productIds }, locationId: c.srcId }, select: { productId: true, quantity: true } });
      const inLots = await ctx.db.lotQuant.groupBy({ by: ["productId"], where: { productId: { in: productIds }, locationId: c.srcId }, _sum: { quantity: true } });
      for (const q of quants) untracked.set(q.productId, num(q.quantity));
      for (const g of inLots) untracked.set(g.productId, round3((untracked.get(g.productId) ?? 0) - num(g._sum.quantity)));
    }
    return Math.max(0, untracked.get(productId) ?? 0);
  };
  const newSerials = new Set<string>();

  // Series automáticas: un solo consecutivo por producto en toda la transferencia (dos líneas del mismo producto no repiten serie)
  const nextSerial = new Map<string, number>();
  for (const l of tracked) {
    const p = c.products.get(l.productId)!;
    const serial = p.tracking === "serial";
    if (serial && !Number.isInteger(l.qty)) throw new ValidationError({ lots: `${p.name} se controla por número de serie: la cantidad debe ser entera` });
    const req = requested?.[l.lineId]?.filter((r) => r.qty > 0) ?? [];
    const assigns: LotAssign[] = [];
    const only = c.only && new Map((c.only.get(l.lineId) ?? []).map((x) => [x.lotId, x.qty]));

    // Recepción de proveedor de un producto con lote y vencimiento obligatorios
    if (c.requireLotExpiry && p.lotExpiry && !c.srcInternal) {
      if (!req.length) throw new ValidationError({ lots: `${p.name} exige lote y fecha de vencimiento: escribe el lote y su vencimiento al recibir` });
      const noDate = req.find((r) => !r.expiresAt && !byName.get(`${l.productId}\u0000${r.name.toLowerCase()}`)?.expiresAt);
      if (noDate) throw new ValidationError({ lots: `${p.name} exige fecha de vencimiento: escríbela para el lote ${noDate.name}` });
    }
    if (req.length) {
      const total = round3(req.reduce((s, r) => s + r.qty, 0));
      if (total !== l.qty) throw new ValidationError({ lots: `Los lotes de ${p.name} suman ${total} y se mueven ${l.qty}` });
      const seen = new Set<string>();
      for (const r of req) {
        const key = r.name.toLowerCase();
        if (seen.has(key)) throw new ValidationError({ lots: `El lote/serie ${r.name} está repetido en ${p.name}` });
        seen.add(key);
        if (serial && r.qty !== 1) throw new ValidationError({ lots: `Cada número de serie es una unidad (${r.name})` });
        const lot = byName.get(`${l.productId}\u0000${key}`);
        if (c.srcInternal) {
          if (!lot) throw new ValidationError({ lots: `El lote ${r.name} de ${p.name} no existe` });
          if (isExpired(lot)) throw new ValidationError({ lots: `El lote ${lot.name} de ${p.name} venció el ${dmy(lot.expiresAt!)}: no puede salir ${where}. Trasládalo a averías o dale de baja.` });
          if (only && (only.get(lot.id) ?? 0) < r.qty) throw new ValidationError({ lots: `En este despacho vienen ${only.get(lot.id) ?? 0} del lote ${r.name}, no ${r.qty}` });
          const have = atSrc.get(lot.id) ?? 0;
          if (have < r.qty) throw new ValidationError({ lots: `El lote ${r.name} de ${p.name} tiene ${have} en el origen, se piden ${r.qty}` });
          atSrc.set(lot.id, round3(have - r.qty));
          assigns.push({ lotId: lot.id, name: lot.name, qty: r.qty });
        } else {
          if (serial && ((lot && serialInStock.has(lot.id)) || newSerials.has(`${l.productId}\u0000${key}`))) throw new ValidationError({ lots: `La serie ${r.name} de ${p.name} ya está en inventario` });
          if (serial) newSerials.add(`${l.productId}\u0000${key}`);
          // Lote existente sin vencimiento: toma el que se escribió al recibir
          assigns.push(lot ? { lotId: lot.id, name: lot.name, qty: r.qty, expiresAt: !lot.expiresAt ? r.expiresAt ?? null : null } : { lotId: null, name: r.name, qty: r.qty, expiresAt: r.expiresAt ?? null, create: true });
        }
      }
    } else if (c.srcInternal) {
      // FEFO automático; lo que falte sale de la existencia "sin lote"
      let left = l.qty;
      const skipped: typeof lots = [];
      for (const lot of fefo) {
        if (left <= 0) break;
        if (lot.productId !== l.productId) continue;
        if (isExpired(lot)) { if ((atSrc.get(lot.id) ?? 0) > 0) skipped.push(lot); continue; }
        const have = atSrc.get(lot.id) ?? 0;
        const max = only ? Math.min(have, only.get(lot.id) ?? 0) : have;
        if (max <= 0) continue;
        const take = round3(Math.min(max, left));
        atSrc.set(lot.id, round3(have - take));
        assigns.push({ lotId: lot.id, name: lot.name, qty: take });
        left = round3(left - take);
      }
      if (left > 0 && skipped.length) {
        // Lo que falta solo podría salir de lotes vencidos: no se despacha
        const free = await untrackedAt(l.productId);
        if (left > free) {
          const list = skipped.slice(0, 3).map((x) => `${x.name} (venció el ${dmy(x.expiresAt!)})`).join(", ");
          throw new ValidationError({ lots: `De ${p.name} solo queda existencia vencida: lote ${list}. No puede salir ${where}; trasládalo a averías o dale de baja.` });
        }
        untracked.set(l.productId, round3(free - left));
      }
      if (left > 0) assigns.push({ lotId: null, name: null, qty: left });
    } else if (serial) {
      // Entrada sin series indicadas: una serie por unidad con el número de la transferencia
      const start = nextSerial.get(l.productId) ?? 1;
      nextSerial.set(l.productId, start + l.qty);
      for (let i = start; i < start + l.qty; i++) {
        const name = `${c.transferNumber}-${String(i).padStart(4, "0")}`;
        const lot = byName.get(`${l.productId}\u0000${name.toLowerCase()}`);
        if (lot && serialInStock.has(lot.id)) throw new ValidationError({ lots: `La serie ${name} de ${p.name} ya está en inventario` });
        assigns.push(lot ? { lotId: lot.id, name, qty: 1 } : { lotId: null, name, qty: 1, create: true });
      }
    } else {
      const name = c.transferNumber;
      const lot = byName.get(`${l.productId}\u0000${name.toLowerCase()}`);
      assigns.push(lot ? { lotId: lot.id, name, qty: l.qty } : { lotId: null, name, qty: l.qty, create: true });
    }
    result.set(l.lineId, assigns);
  }
  return result;
}

/** Existencia por lote de un producto en ubicaciones internas, con la parte "sin lote". */
export async function lotStock(ctx: ExecContext, productId: string, locationId?: string) {
  const internal = await ctx.db.location.findMany({ where: { kind: "INTERNAL", ...(locationId ? { id: locationId } : {}) }, select: { id: true, name: true } });
  const ids = internal.map((l) => l.id);
  const [lotQ, quants] = await Promise.all([
    ctx.db.lotQuant.findMany({ where: { productId, locationId: { in: ids }, quantity: { not: 0 } }, include: { lot: true } }),
    ctx.db.stockQuant.findMany({ where: { productId, locationId: { in: ids } } }),
  ]);
  const inLots = lotQ.reduce((s, q) => s + num(q.quantity), 0);
  const total = quants.reduce((s, q) => s + num(q.quantity), 0);
  return { lots: lotQ, untracked: round3(total - inLots), total: round3(total) };
}
