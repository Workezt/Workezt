import type { ExecContext } from "@/lib/core/context";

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
    mods.invoicing ? ctx.db.invoice.groupBy({ by: ["customerId"], where: { ...(ids ? { customerId: { in: ids } } : {}), status: "issued", balance: { gt: 0 }, dueDate: { lt: now } }, _sum: { balance: true } }) : [],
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

export type SupplierStats = { purchased12m: number; orders12m: number; lastPurchase: Date | null; openOrders: number; toReceive: number; payable: number; overdue: number };
export const emptySupplierStats = (): SupplierStats => ({ purchased12m: 0, orders12m: 0, lastPurchase: null, openOrders: 0, toReceive: 0, payable: 0, overdue: 0 });

const CONFIRMED = ["purchase", "received"];
const OPEN = ["draft", "sent", "to_approve", "purchase"];

/** Compras de 12 meses, última compra, órdenes abiertas, pendientes de recibir, por pagar y vencido por proveedor. */
export async function supplierStats(ctx: ExecContext, ids?: string[], mods: { invoicing?: boolean } = {}) {
  const only = ids ? { supplierId: { in: ids } } : {};
  const now = new Date();
  const [bought, open, receive, pay, over] = await Promise.all([
    ctx.db.purchaseOrder.groupBy({ by: ["supplierId"], where: { ...only, status: { in: CONFIRMED }, createdAt: { gte: yearAgo() } }, _sum: { total: true }, _count: { _all: true }, _max: { createdAt: true } }),
    ctx.db.purchaseOrder.groupBy({ by: ["supplierId"], where: { ...only, status: { in: OPEN } }, _count: { _all: true } }),
    ctx.db.purchaseOrder.groupBy({ by: ["supplierId"], where: { ...only, status: "purchase", receiptStatus: { not: "full" } }, _count: { _all: true } }),
    mods.invoicing ? ctx.db.bill.groupBy({ by: ["supplierId"], where: { ...only, status: "posted", balance: { gt: 0 } }, _sum: { balance: true } }) : [],
    mods.invoicing ? ctx.db.bill.groupBy({ by: ["supplierId"], where: { ...only, status: "posted", balance: { gt: 0 }, dueDate: { lt: now } }, _sum: { balance: true } }) : [],
  ]);
  const map = new Map<string, SupplierStats>();
  const get = (id: string) => { let s = map.get(id); if (!s) map.set(id, (s = emptySupplierStats())); return s; };
  for (const o of bought) { const s = get(o.supplierId); s.purchased12m = n(o._sum.total); s.orders12m = o._count._all; s.lastPurchase = o._max.createdAt; }
  for (const o of open) get(o.supplierId).openOrders = o._count._all;
  for (const o of receive) get(o.supplierId).toReceive = o._count._all;
  for (const b of pay) get(b.supplierId).payable = n(b._sum.balance);
  for (const b of over) get(b.supplierId).overdue = n(b._sum.balance);
  return map;
}

/** Productos que suministra un proveedor: los que lo tienen por defecto y los que se le han comprado, con el último precio. */
export async function suppliedProducts(ctx: ExecContext, supplierId: string) {
  const lines = await ctx.db.purchaseOrderLine.findMany({
    where: { productId: { not: null }, order: { supplierId, status: { in: CONFIRMED } } },
    select: { productId: true, unitPrice: true, quantity: true, order: { select: { createdAt: true } } },
    orderBy: { order: { createdAt: "desc" } }, take: 2000,
  });
  const last = new Map<string, { price: number; at: Date; qty: number }>();
  for (const l of lines) {
    const cur = last.get(l.productId!);
    if (!cur) last.set(l.productId!, { price: n(l.unitPrice), at: l.order.createdAt, qty: n(l.quantity) });
    else cur.qty += n(l.quantity);
  }
  const products = await ctx.db.product.findMany({
    where: { OR: [{ defaultSupplierId: supplierId }, { id: { in: [...last.keys()] } }] },
    select: { id: true, sku: true, name: true, unit: true, stock: true, cost: true, defaultSupplierId: true, active: true },
    orderBy: { name: "asc" }, take: 500,
  });
  return products.map((p) => ({ ...p, stock: n(p.stock), cost: n(p.cost), isDefault: p.defaultSupplierId === supplierId, last: last.get(p.id) ?? null }));
}
