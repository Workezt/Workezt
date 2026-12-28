import type { ExecContext } from "@/lib/core/context";
import { copRate, parseDateKey } from "@/lib/core/parse";
import { ValidationError } from "./crm";
import { civil, todayKey } from "./ops-shared";

/**
 * Precios por proveedor (lista de precios del proveedor) y comparación de precios de compra.
 * - La lista se llena sola al confirmar una orden de compra (último precio pactado) y se puede editar a mano.
 * - La comparación mira las compras confirmadas de los últimos 12 meses: último precio y mejor precio, con proveedor.
 */
const n = (v: unknown) => Number(v ?? 0);
/** Los precios se guardan y se comparan en pesos, aunque la orden sea en otra moneda. */
const inCop = (price: unknown, order: { currency: string; exchangeRate: unknown }) => Math.round(n(price) * copRate(order) * 100) / 100;
const CONFIRMED = ["purchase", "received"];
type Db = ExecContext["db"];

/** Filtro de precios vigentes hoy (sin vencimiento o con fecha de hoy en adelante) y de proveedores activos. */
export const validPriceWhere = () => ({ OR: [{ validUntil: null }, { validUntil: { gte: civil(todayKey()) } }], supplier: { active: true } });

/** Último precio confirmado (12 meses) por proveedor y producto: completa la lista cuando aún no hay precio guardado. */
async function recentPrices(ctx: ExecContext, productIds?: string[]) {
  const lines = await ctx.db.purchaseOrderLine.findMany({
    // Las líneas no llevan empresa: se filtra por la de la orden (si no, el libro traería compras de otras empresas)
    where: { productId: productIds ? { in: productIds } : { not: null }, unitPrice: { gt: 0 }, order: { organizationId: ctx.orgId, status: { in: CONFIRMED }, createdAt: { gte: new Date(Date.now() - 365 * 864e5) } } },
    select: { productId: true, unitPrice: true, order: { select: { supplierId: true, currency: true, exchangeRate: true, createdAt: true, confirmedAt: true, supplier: { select: { name: true } } } } },
  });
  const last = new Map<string, { productId: string; supplierId: string; supplier: string; price: number; at: Date }>();
  for (const l of lines) {
    const at = l.order.confirmedAt ?? l.order.createdAt;
    const key = `${l.order.supplierId}:${l.productId}`;
    const cur = last.get(key);
    if (!cur || at > cur.at) last.set(key, { productId: l.productId!, supplierId: l.order.supplierId, supplier: l.order.supplier.name, price: inCop(l.unitPrice, l.order), at });
  }
  return [...last.values()];
}

export type SupplierPriceRow = { id: string; supplierId: string; supplier: string; price: number; minQty: number; leadDays: number; updatedAt: Date; fromHistory: boolean; validUntil: Date | null; expired: boolean };

export async function listSupplierPrices(ctx: ExecContext, productId: string): Promise<SupplierPriceRow[]> {
  const [rows, recent] = await Promise.all([
    ctx.db.supplierPrice.findMany({ where: { productId }, include: { supplier: { select: { name: true, active: true } } } }),
    recentPrices(ctx, [productId]),
  ]);
  const saved = new Set(rows.map((r) => r.supplierId));
  const today = civil(todayKey());
  // Vencidos o de proveedores archivados al final: no compiten por «más barato»
  return [
    ...rows.map((r) => ({ id: r.id, supplierId: r.supplierId, supplier: r.supplier.name, price: n(r.price), minQty: n(r.minQty), leadDays: r.leadDays, updatedAt: r.updatedAt, fromHistory: false, validUntil: r.validUntil, expired: !r.supplier.active || (!!r.validUntil && r.validUntil < today) })),
    ...recent.filter((r) => !saved.has(r.supplierId)).map((r) => ({ id: `h:${r.supplierId}`, supplierId: r.supplierId, supplier: r.supplier, price: r.price, minQty: 0, leadDays: 0, updatedAt: r.at, fromHistory: true, validUntil: null, expired: false })),
  ].sort((a, b) => Number(a.expired) - Number(b.expired) || a.price - b.price || a.supplier.localeCompare(b.supplier));
}

/** Crea o actualiza el precio de un proveedor para un producto. */
export async function saveSupplierPrice(ctx: ExecContext, d: { productId: string; supplierId: string; price: unknown; minQty?: unknown; leadDays?: unknown; validUntil?: string }) {
  const errors: Record<string, string> = {};
  const parse = (v: unknown) => (v === "" || v === null || v === undefined ? 0 : Number(String(v).replace(",", ".")));
  const price = parse(d.price), minQty = parse(d.minQty), leadDays = parse(d.leadDays);
  if (!d.supplierId) errors.supplierId = "Elige el proveedor";
  if (d.price === "" || d.price === null || d.price === undefined) errors.price = "Escribe el precio";
  else if (!Number.isFinite(price) || price < 0) errors.price = "El precio no es válido";
  if (!Number.isFinite(minQty) || minQty < 0) errors.minQty = "La compra mínima no es válida";
  if (!Number.isInteger(leadDays) || leadDays < 0 || leadDays > 365) errors.leadDays = "Los días de entrega van de 0 a 365";
  const untilKey = d.validUntil?.trim() ? parseDateKey(d.validUntil) : null;
  if (d.validUntil?.trim() && !untilKey) errors.validUntil = "La fecha de vigencia no es válida";
  else if (untilKey && untilKey < todayKey()) errors.validUntil = "La vigencia no puede ser una fecha pasada";
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const validUntil = untilKey ? civil(untilKey) : null;
  const [product, supplier] = await Promise.all([
    ctx.db.product.findUnique({ where: { id: d.productId }, select: { id: true } }),
    ctx.db.supplier.findUnique({ where: { id: d.supplierId }, select: { id: true, active: true } }),
  ]);
  if (!product) throw new ValidationError({ productId: "Producto no encontrado" });
  if (!supplier) throw new ValidationError({ supplierId: "Proveedor no encontrado" });
  if (!supplier.active) throw new ValidationError({ supplierId: "Ese proveedor está archivado" });
  return ctx.db.supplierPrice.upsert({
    where: { organizationId_productId_supplierId: { organizationId: ctx.orgId, productId: d.productId, supplierId: d.supplierId } },
    create: { organizationId: ctx.orgId, productId: d.productId, supplierId: d.supplierId, price, minQty, leadDays, validUntil },
    update: { price, minQty, leadDays, validUntil },
  });
}

export async function deleteSupplierPrice(ctx: ExecContext, id: string) {
  const r = await ctx.db.supplierPrice.findUnique({ where: { id } });
  if (!r) throw Object.assign(new ValidationError({ id: "Ese precio ya no existe" }), { gone: true });
  await ctx.db.supplierPrice.delete({ where: { id } });
  return r;
}

/** Al confirmar una OC: guarda el precio pactado de cada producto con ese proveedor (sin tocar mínimos ni días). */
export async function learnSupplierPrices(db: Db, poId: string) {
  const po = await db.purchaseOrder.findUnique({ where: { id: poId }, select: { organizationId: true, supplierId: true, currency: true, exchangeRate: true, lines: { select: { productId: true, unitPrice: true } } } });
  if (!po) return;
  const seen = new Set<string>();
  for (const l of po.lines) {
    if (!l.productId || seen.has(l.productId) || !(n(l.unitPrice) > 0)) continue;
    seen.add(l.productId);
    await db.supplierPrice.upsert({
      where: { organizationId_productId_supplierId: { organizationId: po.organizationId, productId: l.productId, supplierId: po.supplierId } },
      create: { organizationId: po.organizationId, productId: l.productId, supplierId: po.supplierId, price: inCop(l.unitPrice, po) },
      update: { price: inCop(l.unitPrice, po), validUntil: null }, // un precio recién pactado vuelve a estar vigente
    });
  }
}

/** Para el formulario de compra: precio y días de entrega por proveedor y producto. */
export async function supplierPriceBook(ctx: ExecContext) {
  const [rows, recent] = await Promise.all([
    ctx.db.supplierPrice.findMany({ where: validPriceWhere(), select: { supplierId: true, productId: true, price: true, minQty: true, leadDays: true } }),
    recentPrices(ctx),
  ]);
  const book: Record<string, Record<string, { price: number; minQty: number; leadDays: number }>> = {};
  for (const r of recent) (book[r.supplierId] ??= {})[r.productId] = { price: r.price, minQty: 0, leadDays: 0 };
  for (const r of rows) (book[r.supplierId] ??= {})[r.productId] = { price: n(r.price), minQty: n(r.minQty), leadDays: r.leadDays };
  return book;
}

export type PriceRef = { price: number; supplier: string; supplierId: string; at: Date; number: string };
export type PriceComparison = { last: PriceRef | null; best: PriceRef | null; count: number };

/** Último y mejor precio de compra (12 meses, OC confirmadas) por producto, sin contar la OC indicada. */
export async function priceComparison(ctx: ExecContext, productIds: string[], excludeOrderId?: string) {
  const ids = [...new Set(productIds.filter(Boolean))];
  const out = new Map<string, PriceComparison>();
  if (!ids.length) return out;
  const lines = await ctx.db.purchaseOrderLine.findMany({
    where: {
      productId: { in: ids }, unitPrice: { gt: 0 },
      order: { organizationId: ctx.orgId, status: { in: CONFIRMED }, createdAt: { gte: new Date(Date.now() - 365 * 864e5) }, ...(excludeOrderId ? { id: { not: excludeOrderId } } : {}) },
    },
    select: { productId: true, unitPrice: true, order: { select: { number: true, currency: true, exchangeRate: true, createdAt: true, confirmedAt: true, supplierId: true, supplier: { select: { name: true } } } } },
  });
  for (const l of lines) {
    const ref: PriceRef = { price: inCop(l.unitPrice, l.order), supplier: l.order.supplier.name, supplierId: l.order.supplierId, at: l.order.confirmedAt ?? l.order.createdAt, number: l.order.number };
    const c = out.get(l.productId!) ?? { last: null, best: null, count: 0 };
    c.count++;
    if (!c.last || ref.at > c.last.at) c.last = ref;
    if (!c.best || ref.price < c.best.price || (ref.price === c.best.price && ref.at > c.best.at)) c.best = ref;
    out.set(l.productId!, c);
  }
  return out;
}

/** Diferencia porcentual de un precio frente a una referencia (positivo = más caro). */
export const pctOver = (price: number, ref: number) => (ref > 0 ? Math.round(((price - ref) / ref) * 1000) / 10 : 0);
