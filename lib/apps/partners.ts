import { copRate } from "@/lib/core/parse";
import { overdueWhere } from "@/lib/apps/aging";
import type { ExecContext } from "@/lib/core/context";
import { ValidationError } from "./crm";
import { nitDv } from "./tax/nit";

/**
 * Indicadores de clientes y proveedores para las apps «Clientes» y «Proveedores».
 * Todo se calcula con agregados (sin traer documentos completos) para listas grandes.
 */
const n = (v: unknown) => Number(v ?? 0);
const yearAgo = () => new Date(Date.now() - 365 * 864e5);
const maxDate = (a: Date | null | undefined, b: Date | null | undefined) => (!a ? b ?? null : !b ? a : a > b ? a : b);

export type CustomerStats = { sales12m: number; orders12m: number; lastPurchase: Date | null; receivable: number; overdue: number; openTickets: number };
export const emptyCustomerStats = (): CustomerStats => ({ sales12m: 0, orders12m: 0, lastPurchase: null, receivable: 0, overdue: 0, openTickets: 0 });

/** Ventas de 12 meses (pedidos + punto de venta), última compra, cartera, vencido y tickets abiertos por cliente. */
export async function customerStats(ctx: ExecContext, ids?: string[], mods: { sales?: boolean; pos?: boolean; invoicing?: boolean; helpdesk?: boolean } = {}) {
  const only = ids ? { customerId: { in: ids } } : { customerId: { not: null } };
  const since = yearAgo();
  const now = new Date();
  const [orders, pos, recv, over, tickets] = await Promise.all([
    mods.sales ? ctx.db.salesOrder.groupBy({ by: ["customerId"], where: { ...(ids ? { customerId: { in: ids } } : {}), status: { not: "canceled" }, createdAt: { gte: since } }, _sum: { total: true }, _count: { _all: true }, _max: { createdAt: true } }) : [],
    mods.pos ? ctx.db.posOrder.groupBy({ by: ["customerId"], where: { ...only, status: "paid", createdAt: { gte: since } }, _sum: { total: true }, _count: { _all: true }, _max: { createdAt: true } }) : [],
    mods.invoicing ? ctx.db.invoice.groupBy({ by: ["customerId"], where: { ...(ids ? { customerId: { in: ids } } : {}), status: "issued", balance: { gt: 0 } }, _sum: { balance: true } }) : [],
    mods.invoicing ? ctx.db.invoice.groupBy({ by: ["customerId"], where: { ...(ids ? { customerId: { in: ids } } : {}), status: "issued", balance: { gt: 0 }, dueDate: overdueWhere(now) }, _sum: { balance: true } }) : [],
    mods.helpdesk ? ctx.db.helpdeskTicket.groupBy({ by: ["customerId"], where: { ...only, stage: { notIn: ["solved", "cancelled"] } }, _count: { _all: true } }) : [],
  ]);
  const map = new Map<string, CustomerStats>();
  const get = (id: string | null) => { if (!id) return null; let s = map.get(id); if (!s) map.set(id, (s = emptyCustomerStats())); return s; };
  for (const o of orders) { const s = get(o.customerId)!; s.sales12m += n(o._sum.total); s.orders12m += o._count._all; s.lastPurchase = maxDate(s.lastPurchase, o._max.createdAt); }
  for (const o of pos) { const s = get(o.customerId); if (!s) continue; s.sales12m += n(o._sum.total); s.orders12m += o._count._all; s.lastPurchase = maxDate(s.lastPurchase, o._max.createdAt); }
  for (const r of recv) get(r.customerId)!.receivable = n(r._sum.balance);
  for (const r of over) get(r.customerId)!.overdue = n(r._sum.balance);
  for (const t of tickets) { const s = get(t.customerId); if (s) s.openTickets = t._count._all; }
  return map;
}

export type SupplierStats = {
  purchased12m: number; orders12m: number; lastPurchase: Date | null; openOrders: number; toReceive: number; payable: number; overdue: number;
  /** Cumplimiento (12 meses): órdenes medidas (con fecha prevista), cuántas llegaron a tiempo y días promedio de retraso de las tardías. */
  measured: number; onTime: number; avgDelay: number;
};
export const emptySupplierStats = (): SupplierStats => ({ purchased12m: 0, orders12m: 0, lastPurchase: null, openOrders: 0, toReceive: 0, payable: 0, overdue: 0, measured: 0, onTime: 0, avgDelay: 0 });
/** Porcentaje de entregas a tiempo, o null si aún no hay órdenes con fecha prevista para medir. */
export const onTimePct = (s: SupplierStats) => (s.measured ? Math.round((s.onTime / s.measured) * 100) : null);
const DAY = 864e5;

/**
 * Entregas a tiempo por proveedor (OC confirmadas de 12 meses con fecha prevista):
 * - recibida completa: a tiempo si la última recepción fue a más tardar un día después de la fecha prevista;
 * - aún sin recibir completa y ya pasó la fecha (+1 día): cuenta como tardía, con el retraso hasta hoy.
 */
async function deliveryStats(ctx: ExecContext, only: object) {
  const pos = await ctx.db.purchaseOrder.findMany({
    where: { ...only, status: { in: CONFIRMED }, expectedAt: { not: null }, createdAt: { gte: yearAgo() } },
    select: { id: true, supplierId: true, expectedAt: true, receiptStatus: true },
  });
  const receipts = pos.length ? await ctx.db.transfer.findMany({ where: { sourceType: "purchase_order", sourceId: { in: pos.map((p) => p.id) }, status: "done" }, select: { sourceId: true, doneAt: true } }) : [];
  const last = new Map<string, Date>();
  for (const t of receipts) if (t.doneAt && t.sourceId && (!last.get(t.sourceId) || t.doneAt > last.get(t.sourceId)!)) last.set(t.sourceId, t.doneAt);
  const now = Date.now();
  const out = new Map<string, { measured: number; onTime: number; delay: number; late: number }>();
  for (const p of pos) {
    const due = p.expectedAt!.getTime() + DAY;
    const done = p.receiptStatus === "full" ? last.get(p.id)?.getTime() : undefined;
    if (done === undefined && (p.receiptStatus === "full" || due > now)) continue; // recibida sin fecha registrada, o aún a tiempo
    const s = out.get(p.supplierId) ?? { measured: 0, onTime: 0, delay: 0, late: 0 };
    s.measured++;
    const at = done ?? now;
    if (at <= due) s.onTime++;
    else { s.late++; s.delay += (at - p.expectedAt!.getTime()) / DAY; }
    out.set(p.supplierId, s);
  }
  return out;
}

const CONFIRMED = ["purchase", "received"];
const OPEN = ["draft", "sent", "to_approve", "purchase"];

/** Compras de 12 meses, última compra, órdenes abiertas, pendientes de recibir, por pagar y vencido por proveedor. */
export async function supplierStats(ctx: ExecContext, ids?: string[], mods: { invoicing?: boolean } = {}) {
  const only = ids ? { supplierId: { in: ids } } : {};
  const now = new Date();
  const [bought, open, receive, pay, over, delivery] = await Promise.all([
    ctx.db.purchaseOrder.groupBy({ by: ["supplierId"], where: { ...only, status: { in: CONFIRMED }, createdAt: { gte: yearAgo() } }, _sum: { total: true }, _count: { _all: true }, _max: { createdAt: true } }),
    ctx.db.purchaseOrder.groupBy({ by: ["supplierId"], where: { ...only, status: { in: OPEN } }, _count: { _all: true } }),
    ctx.db.purchaseOrder.groupBy({ by: ["supplierId"], where: { ...only, status: "purchase", receiptStatus: { not: "full" } }, _count: { _all: true } }),
    mods.invoicing ? ctx.db.bill.groupBy({ by: ["supplierId"], where: { ...only, status: "posted", balance: { gt: 0 } }, _sum: { balance: true } }) : [],
    mods.invoicing ? ctx.db.bill.groupBy({ by: ["supplierId"], where: { ...only, status: "posted", balance: { gt: 0 }, dueDate: overdueWhere(now) }, _sum: { balance: true } }) : [],
    deliveryStats(ctx, only),
  ]);
  const map = new Map<string, SupplierStats>();
  const get = (id: string) => { let s = map.get(id); if (!s) map.set(id, (s = emptySupplierStats())); return s; };
  for (const o of bought) { const s = get(o.supplierId); s.purchased12m = n(o._sum.total); s.orders12m = o._count._all; s.lastPurchase = o._max.createdAt; }
  for (const o of open) get(o.supplierId).openOrders = o._count._all;
  for (const o of receive) get(o.supplierId).toReceive = o._count._all;
  for (const b of pay) get(b.supplierId).payable = n(b._sum.balance);
  for (const b of over) get(b.supplierId).overdue = n(b._sum.balance);
  for (const [id, d] of delivery) { const s = get(id); s.measured = d.measured; s.onTime = d.onTime; s.avgDelay = d.late ? Math.round((d.delay / d.late) * 10) / 10 : 0; }
  return map;
}

/** Productos que suministra un proveedor: los que lo tienen por defecto y los que se le han comprado, con el último precio. */
export async function suppliedProducts(ctx: ExecContext, supplierId: string) {
  const lines = await ctx.db.purchaseOrderLine.findMany({
    where: { productId: { not: null }, order: { organizationId: ctx.orgId, supplierId, status: { in: CONFIRMED } } },
    select: { productId: true, unitPrice: true, quantity: true, order: { select: { createdAt: true, currency: true, exchangeRate: true } } },
    orderBy: { order: { createdAt: "desc" } }, take: 2000,
  });
  const last = new Map<string, { price: number; at: Date; qty: number }>();
  for (const l of lines) {
    const cur = last.get(l.productId!);
    if (!cur) last.set(l.productId!, { price: Math.round(n(l.unitPrice) * copRate(l.order) * 100) / 100, at: l.order.createdAt, qty: n(l.quantity) });
    else cur.qty += n(l.quantity);
  }
  const products = await ctx.db.product.findMany({
    where: { OR: [{ defaultSupplierId: supplierId }, { id: { in: [...last.keys()] } }] },
    select: { id: true, sku: true, name: true, unit: true, stock: true, cost: true, defaultSupplierId: true, active: true },
    orderBy: { name: "asc" }, take: 500,
  });
  return products.map((p) => ({ ...p, stock: n(p.stock), cost: n(p.cost), isDefault: p.defaultSupplierId === supplierId, last: last.get(p.id) ?? null }));
}

/**
 * NIT del proveedor listo para guardar: sin espacios ni puntos, con el dígito de verificación correcto
 * (si se escribe con guion) y sin repetir el de otro proveedor, aunque uno lo tenga con DV y el otro sin él.
 * Devuelve null si viene vacío. Lanza ValidationError({ taxId }) con un mensaje claro.
 */
export async function checkSupplierTaxId(ctx: ExecContext, raw: string, exceptId?: string) {
  const taxId = raw.replace(/[\s.]/g, "").toUpperCase();
  if (!taxId) return null;
  const withDv = /^(\d{5,15})-(\d)$/.exec(taxId);
  if (withDv && nitDv(withDv[1]) !== withDv[2]) throw new ValidationError({ taxId: `El dígito de verificación de ese NIT es ${nitDv(withDv[1])} (${withDv[1]}-${nitDv(withDv[1])})` });
  if (!withDv && !/^[0-9A-Z-]{3,20}$/.test(taxId)) throw new ValidationError({ taxId: "Escribe el NIT con números, por ejemplo 900123456-7" });
  const base = (v: string) => v.replace(/-\d$/, "").replace(/[^0-9A-Z]/gi, "").toUpperCase();
  const mine = base(taxId);
  const others = await ctx.db.supplier.findMany({ where: { taxId: { not: null }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { name: true, taxId: true } });
  const dup = others.find((o) => {
    const theirs = o.taxId!.replace(/[\s.]/g, "").toUpperCase();
    if (base(theirs) === mine) return true;
    // Uno escrito con guion y el otro con el DV pegado al final: 900123456-7 = 9001234567
    const dash = /^(\d+)-(\d)$/.exec(theirs);
    return (!!dash && !withDv && mine === dash[1] + dash[2]) || (!!withDv && /^\d+$/.test(theirs) && theirs === withDv[1] + withDv[2]);
  });
  if (dup) throw new ValidationError({ taxId: `Ya existe un proveedor con ese NIT: ${dup.name}` });
  return taxId;
}
