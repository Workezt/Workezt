import type { OrgContext } from "@/lib/core/context";

/**
 * Cupo de crédito del cliente. Lo usado = facturas abiertas + lo que falta por facturar de sus pedidos confirmados.
 * Solo avisa (no bloquea): «supera el cupo» si lo usado + el documento nuevo pasa el cupo, y «en mora» si tiene facturas vencidas.
 */
export type CreditStatus = {
  limit: number | null; receivable: number; overdue: number; pendingOrders: number; used: number;
  /** Lo que queda libre del cupo antes del documento nuevo (null = sin cupo) */
  free: number | null;
  /** Monto del documento nuevo que se está evaluando */
  adding: number;
  exceeds: boolean; inArrears: boolean;
};

const n = (v: unknown) => Number(v ?? 0);

export async function creditStatus(ctx: OrgContext, customerId: string, opts: { adding?: number; excludeOrderId?: string } = {}): Promise<CreditStatus> {
  const now = new Date();
  const [customer, invoices, orders] = await Promise.all([
    ctx.db.customer.findUnique({ where: { id: customerId }, select: { creditLimit: true } }),
    ctx.hasModule("invoicing") ? ctx.db.invoice.findMany({ where: { customerId, type: "OUT_INVOICE", status: "issued", balance: { gt: 0 } }, select: { balance: true, dueDate: true } }) : [],
    ctx.db.salesOrder.findMany({
      where: { customerId, status: "confirmed", invoiceStatus: { not: "invoiced" }, ...(opts.excludeOrderId ? { id: { not: opts.excludeOrderId } } : {}) },
      select: { subtotal: true, total: true, lines: { where: { kind: "PRODUCT" }, select: { quantity: true, invoicedQty: true, total: true } } },
    }),
  ]);
  const receivable = invoices.reduce((s, i) => s + n(i.balance), 0);
  const overdue = invoices.filter((i) => i.dueDate < now).reduce((s, i) => s + n(i.balance), 0);
  // Por facturar de cada pedido: proporción pendiente de cada línea, llevada a total con impuestos
  const pendingOrders = orders.reduce((s, o) => {
    const sub = o.lines.reduce((a, l) => a + (n(l.quantity) > 0 ? n(l.total) * Math.max(0, n(l.quantity) - n(l.invoicedQty)) / n(l.quantity) : 0), 0);
    return s + (n(o.subtotal) > 0 ? sub * (n(o.total) / n(o.subtotal)) : sub);
  }, 0);
  const limit = customer?.creditLimit == null ? null : n(customer.creditLimit);
  const used = receivable + pendingOrders;
  const adding = Math.max(0, opts.adding ?? 0);
  return {
    limit, receivable, overdue, pendingOrders, used, adding,
    free: limit === null ? null : limit - used,
    exceeds: limit !== null && used + adding > limit + 0.005,
    inArrears: overdue > 0,
  };
}
