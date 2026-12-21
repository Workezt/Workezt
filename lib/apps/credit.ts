import { creditExposure } from "@/lib/apps/sales-controls";
import type { OrgContext } from "@/lib/core/context";

/**
 * Cupo de crédito del cliente. Lo usado = facturas y notas débito abiertas + lo que falta por facturar de sus pedidos
 * confirmados, por aprobar o en borrador. Aquí solo informa; al confirmar un pedido, superar el cupo o estar en mora
 * exige aprobación (ver sales-controls).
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
  // Misma cuenta que la regla de aprobación de pedidos (incluye los pedidos por aprobar)
  const e = await creditExposure(ctx.db, customerId, { excludeOrderId: opts.excludeOrderId, invoicing: ctx.hasModule("invoicing") });
  const adding = Math.max(0, opts.adding ?? 0);
  return {
    ...e, adding,
    free: e.limit === null ? null : r2(e.limit - e.used),
    exceeds: e.limit !== null && e.used + adding > e.limit + 0.005,
    inArrears: e.overdue > 0,
  };
}
