import type { ExecContext } from "@/lib/core/context";
import type { TenantDb } from "@/lib/core/db";
import { prisma } from "@/lib/core/prisma";
import { evaluate, type ConditionGroup } from "@/lib/core/conditions";
import { getWorkflow, type TransitionApproval } from "@/lib/core/workflow";
import { money } from "@/lib/ui/format";
import { ValidationError } from "./crm";
import { sumLines } from "./invoicing";
import { isPastDue } from "./aging";

/**
 * Controles comerciales de Ventas (cotizaciones y pedidos):
 * - precios resueltos en el servidor (lista de precios vigente → precio del producto) e IVA del producto;
 * - totales con el mismo redondeo de la factura (`sumLines`), así cotización = pedido = facturas;
 * - precio mínimo: bajo la lista, descuento por encima del máximo o bajo el costo → requiere aprobación;
 * - cupo de crédito: supera el cupo o está en mora → el pedido requiere aprobación.
 */

const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;
/** Tarifas de IVA permitidas en líneas libres (sin producto). */
export const FREE_LINE_TAX = [0, 5, 19];
export const DEFAULT_MAX_DISCOUNT = 10;
/** Clave del navegador contra doble clic (mismo formato que el POS). */
export const CLIENT_KEY = /^[A-Za-z0-9_-]{16,64}$/;

// ───────── Ajustes de ventas (Organization.settings.sales) ─────────

export type SalesSettings = { maxDiscountPct: number };

export async function salesSettings(orgId: string): Promise<SalesSettings> {
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  const s = ((org?.settings ?? {}) as { sales?: { maxDiscountPct?: unknown } }).sales;
  const max = Number(s?.maxDiscountPct);
  return { maxDiscountPct: Number.isFinite(max) && max >= 0 && max <= 100 ? max : DEFAULT_MAX_DISCOUNT };
}

/** Guarda solo la llave «sales» de los ajustes (jsonb_set: no pisa lo que otra pantalla guarde a la vez). */
export async function saveSalesSettings(ctx: ExecContext, d: { maxDiscountPct: number }) {
  const max = Number(d.maxDiscountPct);
  if (!Number.isFinite(max) || max < 0 || max > 100) throw new ValidationError({ maxDiscountPct: "El descuento máximo va de 0 a 100 %" });
  const value = JSON.stringify({ maxDiscountPct: r2(max) });
  await prisma.$executeRaw`UPDATE "Organization" SET "settings" = jsonb_set(COALESCE("settings", '{}'::jsonb), '{sales}', COALESCE("settings"->'sales', '{}'::jsonb) || ${value}::jsonb) WHERE "id" = ${ctx.orgId}`;
  return { maxDiscountPct: r2(max) };
}

// ───────── Listas de precios ─────────

type PricelistWithItems = { id: string; isDefault: boolean; validFrom: Date | null; validTo: Date | null; items: { productId: string | null; category: string | null; minQty: unknown; fixedPrice: unknown; discountPct: unknown }[] };

export const pricelistValid = (pl: { validFrom: Date | null; validTo: Date | null }, at = new Date()) =>
  (!pl.validFrom || pl.validFrom <= at) && (!pl.validTo || pl.validTo >= at);

/**
 * Lista de precios que rige: la elegida (o la del cliente) si está vigente; si no, la lista por defecto vigente.
 * Sin ninguna, rige el precio del producto.
 */
export async function activePricelist(db: TenantDb, ids: (string | null | undefined)[], at = new Date()): Promise<PricelistWithItems | null> {
  for (const id of ids) {
    if (!id) continue;
    const pl = await db.pricelist.findUnique({ where: { id }, include: { items: true } });
    if (pl && pricelistValid(pl, at)) return pl;
  }
  const def = await db.pricelist.findFirst({ where: { isDefault: true }, include: { items: true }, orderBy: { name: "asc" } });
  return def && pricelistValid(def, at) ? def : null;
}

/** Regla de la lista: producto > categoría > general, y la mayor cantidad mínima aplicable. */
export function ruleprice(pl: PricelistWithItems | null, p: { id: string; price: unknown; category: string | null }, qty: number) {
  const base = n(p.price);
  if (!pl) return base;
  const rule = pl.items
    .filter((i) => n(i.minQty) <= qty && (i.productId === p.id || (!i.productId && i.category && i.category === p.category) || (!i.productId && !i.category)))
    .sort((a, b) => (a.productId ? 0 : a.category ? 1 : 2) - (b.productId ? 0 : b.category ? 1 : 2) || n(b.minQty) - n(a.minQty))[0];
  if (!rule) return base;
  if (rule.fixedPrice !== null && rule.fixedPrice !== undefined) return n(rule.fixedPrice);
  return r2(base * (1 - n(rule.discountPct) / 100));
}

// ───────── Líneas: precio, IVA y validación en el servidor ─────────

export type RawLine = {
  kind?: string; productId?: string | null; description: string; quantity: number; unitPrice?: number | null; discountPct?: number | null; taxRate?: number | null;
  rewardCardId?: string | null; rewardPoints?: number | null; listPrice?: number | null;
};
export type PricedLine = {
  kind: string; position: number; productId: string | null; description: string; quantity: number; unitPrice: number; discountPct: number; taxRate: number;
  rewardCardId: string | null; rewardPoints: number | null; listPrice: number | null;
  /** Solo para el control de costo: nunca se guarda ni se muestra a quien tiene los costos ocultos */
  cost: number | null;
};

const finite = (v: unknown) => typeof v === "number" ? Number.isFinite(v) : v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));

/**
 * Toma las líneas del navegador y las deja listas para guardar:
 * - productos de esta empresa con su IVA (exento/excluido = 0 %, el del cliente no cuenta);
 * - precio de lista resuelto aquí; si la línea no trae precio, o trae el precio base del producto, se usa el de la lista;
 *   un precio distinto se respeta, pero dispara el control de precio mínimo;
 * - descuento entre 0 y 100; cantidades y precios negativos solo en líneas de descuento;
 * - líneas libres solo con IVA 0, 5 o 19 %.
 */
export async function priceLines(ctx: ExecContext, lines: RawLine[], opts: { pricelist: PricelistWithItems | null; taxExempt?: boolean; keepPrices?: boolean }): Promise<PricedLine[]> {
  const ids = [...new Set(lines.filter((l) => (l.kind ?? "PRODUCT") === "PRODUCT" && l.productId).map((l) => l.productId!))];
  const products = new Map((ids.length ? await ctx.db.product.findMany({ where: { id: { in: ids } }, select: { id: true, price: true, cost: true, vatType: true, taxRate: true, category: true } }) : []).map((p) => [p.id, p]));
  if (products.size !== ids.length) throw new ValidationError({ lines: "Hay productos que no existen en esta empresa" });
  return lines.map((l, position): PricedLine => {
    const kind = l.kind ?? "PRODUCT";
    const description = String(l.description ?? "").trim();
    const base = { kind, position, description, rewardCardId: null, rewardPoints: null, listPrice: null, cost: null, productId: null };
    if (kind === "SECTION" || kind === "NOTE") return { ...base, quantity: 0, unitPrice: 0, discountPct: 0, taxRate: 0 };
    if (!["PRODUCT", "DISCOUNT"].includes(kind)) throw new ValidationError({ [`lines.${position}`]: "Tipo de línea inválido" });
    if (kind === "DISCOUNT") {
      const price = n(l.unitPrice);
      if (!finite(l.unitPrice) || price > 0) throw new ValidationError({ [`lines.${position}`]: `El descuento "${description}" debe ser negativo` });
      const rate = opts.taxExempt ? 0 : n(l.taxRate);
      if (!(rate >= 0 && rate <= 100)) throw new ValidationError({ [`lines.${position}`]: `IVA inválido en "${description}"` });
      return { ...base, quantity: 1, unitPrice: r2(price), discountPct: 0, taxRate: rate, rewardCardId: l.rewardCardId || null, rewardPoints: l.rewardCardId ? (l.rewardPoints === null || l.rewardPoints === undefined ? null : n(l.rewardPoints)) : null };
    }
    const qty = n(l.quantity);
    if (!finite(l.quantity) || !(qty > 0)) throw new ValidationError({ [`lines.${position}`]: `Cantidad inválida en "${description || "línea " + (position + 1)}"` });
    if (l.unitPrice !== undefined && l.unitPrice !== null && (!finite(l.unitPrice) || n(l.unitPrice) < 0)) throw new ValidationError({ [`lines.${position}`]: `Precio inválido en "${description}"` });
    const discountPct = Math.min(100, Math.max(0, finite(l.discountPct) ? n(l.discountPct) : 0));
    const p = l.productId ? products.get(l.productId) : undefined;
    if (!p) {
      if (!description) throw new ValidationError({ [`lines.${position}`]: "Descripción requerida" });
      const rate = opts.taxExempt ? 0 : finite(l.taxRate) ? n(l.taxRate) : 19;
      if (!FREE_LINE_TAX.includes(rate)) throw new ValidationError({ [`lines.${position}`]: `"${description}": el IVA de una línea libre solo puede ser 0, 5 o 19 %` });
      return { ...base, quantity: qty, unitPrice: r2(n(l.unitPrice)), discountPct, taxRate: rate };
    }
    const list = opts.keepPrices && finite(l.listPrice) ? n(l.listPrice) : ruleprice(opts.pricelist, p, qty);
    const sent = l.unitPrice === undefined || l.unitPrice === null ? null : n(l.unitPrice);
    // El editor muestra el precio base del producto: si llega ese, rige la lista; uno distinto es un precio pactado
    const unitPrice = opts.keepPrices ? n(sent) : sent === null || sent === n(p.price) ? list : sent;
    const rate = opts.taxExempt || p.vatType !== "TAXED" ? 0 : n(p.taxRate);
    return { ...base, productId: p.id, description: description || "Producto", quantity: qty, unitPrice: r2(unitPrice), discountPct, taxRate: rate, listPrice: r2(list), cost: n(p.cost) };
  });
}

/** Precio unitario neto (con descuento de línea y global), igual que lo calcula la factura. */
export const netUnit = (l: { kind: string; unitPrice: number; discountPct: number }, globalPct: number) =>
  l.kind === "PRODUCT" ? l.unitPrice * (1 - l.discountPct / 100) * (1 - globalPct / 100) : l.unitPrice;

/** Totales con `sumLines` (precio redondeado después del descuento e IVA por línea): cotización = pedido = facturas. */
export function computeTotals<T extends PricedLine>(rows: T[], globalPct = 0) {
  const g = Math.min(100, Math.max(0, n(globalPct)));
  const money_ = rows.filter((l) => l.kind === "PRODUCT" || l.kind === "DISCOUNT");
  const t = sumLines(money_.map((l) => ({ quantity: l.quantity, unitPrice: netUnit(l, g), taxRate: l.taxRate })));
  const totals = new Map(money_.map((l, i) => [l, t.rows[i].subtotal]));
  if (t.total < 0) throw new ValidationError({ lines: "Los descuentos no pueden superar el total" });
  return { rows: rows.map((l) => ({ ...l, total: totals.get(l) ?? 0 })), subtotal: t.subtotal, tax: t.tax, total: t.total, globalDiscountPct: g };
}

/** Lo que se guarda de cada línea (sin el costo). */
export const lineData = (l: PricedLine & { total: number }) => ({
  kind: l.kind, position: l.position, productId: l.productId, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice,
  discountPct: l.discountPct, taxRate: l.taxRate, total: l.total, rewardCardId: l.rewardCardId, rewardPoints: l.rewardPoints, listPrice: l.listPrice,
});

// ───────── Regla B: precio mínimo y descuentos ─────────

/**
 * Motivos de aprobación por precio. Los textos no llevan el costo: los ve también quien tiene los costos ocultos
 * (para él, un precio bajo el costo solo dice «este precio requiere aprobación»).
 */
export function priceReasons(rows: PricedLine[], globalPct: number, maxPct: number) {
  const reasons: string[] = [];
  const g = Math.min(100, Math.max(0, n(globalPct)));
  const eps = 0.005;
  const products = rows.filter((l) => l.kind === "PRODUCT");
  const prodNet = products.reduce((s, l) => s + l.quantity * netUnit(l, g), 0);
  // Descuentos manuales del documento (no cupones ni puntos ni tarjetas regalo, que valida su programa)
  const manual = rows.filter((l) => l.kind === "DISCOUNT" && !l.rewardCardId).reduce((s, l) => s + Math.abs(l.unitPrice), 0);
  const docPct = prodNet > 0 ? Math.min(100, (manual / prodNet) * 100) : 0;
  if (g > maxPct + 1e-9) reasons.push(`Descuento global del ${fmtPct(g)} supera el máximo permitido (${fmtPct(maxPct)})`);
  if (docPct > 0 && 100 * (1 - (1 - g / 100) * (1 - docPct / 100)) > maxPct + 1e-9) reasons.push(`Descuento total del documento (${fmtPct(100 * (1 - (1 - g / 100) * (1 - docPct / 100)))}) supera el máximo permitido (${fmtPct(maxPct)})`);
  for (const l of products) {
    const name = `«${l.description.slice(0, 60)}»`;
    if (l.listPrice !== null && l.unitPrice < l.listPrice - eps) reasons.push(`${name}: precio ${money(l.unitPrice)} por debajo de la lista (${money(l.listPrice)})`);
    const combined = 100 * (1 - (1 - l.discountPct / 100) * (1 - g / 100));
    if (l.discountPct > 0 && combined > maxPct + 1e-9) reasons.push(`${name}: descuento del ${fmtPct(combined)} supera el máximo permitido (${fmtPct(maxPct)})`);
    const net = netUnit(l, g) * (1 - docPct / 100);
    if (l.cost !== null && l.cost > 0 && net < l.cost - eps) reasons.push(`${name}: este precio requiere aprobación`);
  }
  return [...new Set(reasons)];
}

const fmtPct = (v: number) => `${Math.round(v * 100) / 100} %`.replace(".", ",");

/** Para quien sí ve costos: líneas vendidas por debajo del costo (pantalla del aprobador). */
export function belowCost(rows: { kind: string; description: string; productId: string | null; unitPrice: unknown; discountPct: unknown; quantity: unknown }[], costs: Map<string, number>, globalPct: number) {
  return rows.filter((l) => l.kind === "PRODUCT" && l.productId && (costs.get(l.productId) ?? 0) > 0)
    .map((l) => ({ description: l.description, cost: costs.get(l.productId!)!, net: r2(netUnit({ kind: "PRODUCT", unitPrice: n(l.unitPrice), discountPct: n(l.discountPct) }, n(globalPct))) }))
    .filter((r) => r.net < r.cost - 0.005);
}

// ───────── Regla A: cupo de crédito y mora ─────────

type CreditDb = Pick<TenantDb, "customer" | "invoice" | "salesOrder">;
type PendingLine = { kind: string; quantity: unknown; invoicedQty: unknown; total: unknown; taxRate: unknown };

/** Lo que falta por facturar de un pedido, con IVA. Sin nada facturado es su total (mismo redondeo de la factura). */
export function orderOpenAmount(o: { total: unknown; lines: PendingLine[] }) {
  if (!o.lines.some((l) => n(l.invoicedQty) > 0)) return Math.max(0, r2(n(o.total)));
  const v = o.lines.reduce((s, l) => {
    if (l.kind !== "PRODUCT" && l.kind !== "DISCOUNT") return s;
    const q = n(l.quantity);
    if (!(q > 0)) return s;
    return s + n(l.total) * (Math.max(0, q - n(l.invoicedQty)) / q) * (1 + n(l.taxRate) / 100);
  }, 0);
  return Math.max(0, r2(v));
}

/** Pedidos que comprometen cupo: confirmados, por aprobar o en borrador, aún no facturados del todo. */
export const EXPOSURE_STATES = ["confirmed", "to_approve", "draft"];

export async function creditExposure(db: CreditDb, customerId: string, opts: { excludeOrderId?: string; invoicing?: boolean; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const [customer, invoices, orders] = await Promise.all([
    db.customer.findUnique({ where: { id: customerId }, select: { creditLimit: true } }),
    opts.invoicing === false ? [] : db.invoice.findMany({ where: { customerId, type: { in: ["OUT_INVOICE", "OUT_DEBIT"] }, status: "issued", balance: { gt: 0 } }, select: { balance: true, dueDate: true } }),
    db.salesOrder.findMany({
      where: { customerId, status: { in: EXPOSURE_STATES }, invoiceStatus: { not: "invoiced" }, ...(opts.excludeOrderId ? { id: { not: opts.excludeOrderId } } : {}) },
      select: { total: true, lines: { where: { kind: { in: ["PRODUCT", "DISCOUNT"] } }, select: { kind: true, quantity: true, invoicedQty: true, total: true, taxRate: true } } },
    }),
  ]);
  const receivable = r2(invoices.reduce((s, i) => s + n(i.balance), 0));
  const overdue = r2(invoices.filter((i) => isPastDue(i.dueDate, now)).reduce((s, i) => s + n(i.balance), 0));
  const pendingOrders = r2(orders.reduce((s, o) => s + orderOpenAmount(o), 0));
  const limit = customer?.creditLimit == null ? null : n(customer.creditLimit);
  return { limit, receivable, overdue, pendingOrders, used: r2(receivable + pendingOrders) };
}

/** Motivos de aprobación por cupo. Llamar dentro de la transacción, con el candado del cliente tomado. */
export async function creditReasons(db: CreditDb, customerId: string, adding: number, opts: { excludeOrderId?: string } = {}) {
  const e = await creditExposure(db, customerId, opts);
  const reasons: string[] = [];
  if (e.limit !== null && e.used + adding > e.limit + 0.005) reasons.push(`Supera el cupo en ${money(r2(e.used + adding - e.limit))} (cupo ${money(e.limit)}, usado ${money(e.used)}, este pedido ${money(adding)})`);
  if (e.overdue > 0) reasons.push(`Tiene facturas vencidas por ${money(e.overdue)}`);
  return reasons;
}

/** Candado por cliente: dos pedidos del mismo cliente no se evalúan contra el cupo a la vez. */
export const creditLock = (tx: { $queryRaw: TenantDb["$queryRaw"] }, orgId: string, customerId: string) =>
  tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`credit:${orgId}:${customerId}`}))::text`;

// ───────── Monto que exige aprobación (el mismo de las cotizaciones) ─────────

/** Aprobación por monto configurada en «Registrar aceptación» de la cotización: aplica igual al pedido directo. */
export async function amountApproval(db: TenantDb, total: number): Promise<{ role: string; reason: string } | null> {
  const wf = await getWorkflow(db, "quote");
  for (const t of wf?.transitions ?? []) {
    const ap = t.approval as TransitionApproval | null;
    if (t.toKey !== "approved" || !ap) continue;
    if (evaluate(ap.when as ConditionGroup | undefined, { total })) return { role: ap.role, reason: `Pedido directo por ${money(total)}: supera el monto que requiere aprobación` };
  }
  return null;
}

export const APPROVAL_ROLE = "MANAGEMENT";
export const joinReasons = (r: string[]) => (r.length ? r.join("\n") : null);
