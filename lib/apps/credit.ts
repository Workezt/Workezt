import { isPastDue } from "@/lib/apps/aging";
import type { OrgContext } from "@/lib/core/context";

/**
 * Cupo de crédito del cliente. Lo usado = facturas y notas débito abiertas + lo que falta por facturar de sus pedidos confirmados.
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
const r2 = (v: number) => Math.round(v * 100) / 100;

type PendingLine = { kind: string; quantity: unknown; invoicedQty: unknown; total: unknown; taxRate: unknown };

/**
 * Lo que falta por facturar de un pedido, con IVA: la parte pendiente de cada línea de producto y de descuento
 * (los descuentos restan: se facturan con la primera factura), cada una con su propia tarifa.
 */
export function orderPendingAmount(lines: PendingLine[]) {
  const v = lines.reduce((s, l) => {
    if (l.kind !== "PRODUCT" && l.kind !== "DISCOUNT") return s;
    const q = n(l.quantity);
    if (!(q > 0)) return s;
    const share = Math.max(0, q - n(l.invoicedQty)) / q;
    return s + n(l.total) * share * (1 + n(l.taxRate) / 100);
  }, 0);
  return Math.max(0, r2(v));
}

export async function creditStatus(ctx: OrgContext, customerId: string, opts: { adding?: number; excludeOrderId?: string } = {}): Promise<CreditStatus> {
  const now = new Date();
  const [customer, invoices, orders] = await Promise.all([
    ctx.db.customer.findUnique({ where: { id: customerId }, select: { creditLimit: true } }),
    ctx.hasModule("invoicing") ? ctx.db.invoice.findMany({ where: { customerId, type: { in: ["OUT_INVOICE", "OUT_DEBIT"] }, status: "issued", balance: { gt: 0 } }, select: { balance: true, dueDate: true } }) : [],
    ctx.db.salesOrder.findMany({
      where: { customerId, status: "confirmed", invoiceStatus: { not: "invoiced" }, ...(opts.excludeOrderId ? { id: { not: opts.excludeOrderId } } : {}) },
      select: { lines: { where: { kind: { in: ["PRODUCT", "DISCOUNT"] } }, select: { kind: true, quantity: true, invoicedQty: true, total: true, taxRate: true } } },
    }),
  ]);
  const receivable = r2(invoices.reduce((s, i) => s + n(i.balance), 0));
  const overdue = r2(invoices.filter((i) => isPastDue(i.dueDate, now)).reduce((s, i) => s + n(i.balance), 0));
  const pendingOrders = r2(orders.reduce((s, o) => s + orderPendingAmount(o.lines), 0));
  const limit = customer?.creditLimit == null ? null : n(customer.creditLimit);
  const used = r2(receivable + pendingOrders);
  const adding = Math.max(0, opts.adding ?? 0);
  return {
    limit, receivable, overdue, pendingOrders, used, adding,
    free: limit === null ? null : r2(limit - used),
    exceeds: limit !== null && used + adding > limit + 0.005,
    inArrears: overdue > 0,
  };
}
