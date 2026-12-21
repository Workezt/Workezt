import { overdueWhere } from "@/lib/apps/aging";
import type { OrgContext } from "@/lib/core/context";
import { ownerScope } from "@/lib/core/scope";
import { invoiceScope } from "@/lib/apps/crm";
import { foreignNote, invoiced, openReceivableWhere, serviceIds, toCop, toReceive, within, wide } from "./shared";

/** Métricas reutilizables por dashboards configurables. Cada una exige app + permiso. */
export type Metric = {
  key: string; label: string; module: string; permission: string; format: "money" | "number";
  /** Cifra de compras/costos: no se muestra a quien tiene «Ocultar costos» (deny:costs) */
  cost?: boolean;
  /** Pantalla donde se ve el detalle */
  href: string;
  /** Pantalla según lo que la persona puede abrir (si no, `href`) */
  hrefFor?: (ctx: OrgContext) => string;
  compute: (ctx: OrgContext) => Promise<number | { value: number; hint?: string }>;
};

/** Primer día del mes en hora de Colombia (UTC−5, sin horario de verano), sin importar la zona del servidor. */
export const startOfMonth = (now = new Date()) => { const [y, m] = now.toLocaleDateString("en-CA", { timeZone: "America/Bogota" }).split("-").map(Number); return new Date(Date.UTC(y, m - 1, 1, 5)); };

export const METRICS: Metric[] = [
  {
    key: "sales_month", href: "/invoicing", label: "Facturado este mes", module: "invoicing", permission: "invoicing.read", format: "money",
    // Facturas traídas con fecha de calendario (medianoche UTC del día 1) también son de este mes: mismo criterio del tablero
    compute: async (ctx) => {
      const from = startOfMonth();
      const xs = await ctx.db.invoice.findMany({ where: { AND: [{ issuedAt: wide(from), status: { not: "void" } }, await invoiceScope(ctx)] }, select: { type: true, total: true, issuedAt: true } });
      return invoiced(xs.filter((i) => within(i.issuedAt, from)));
    },
  },
  {
    key: "pipeline_value", href: "/crm/opportunities", label: "Pipeline abierto", module: "crm", permission: "crm.opportunities.read", format: "money",
    // Vendedor con «solo lo suyo»: solo sus oportunidades, como en el CRM
    compute: async (ctx) => Number((await ctx.db.opportunity.aggregate({ where: { ...ownerScope(ctx, "sales"), status: { notIn: ["won", "lost"] } }, _sum: { amount: true } }))._sum.amount ?? 0),
  },
  {
    key: "overdue_receivables", href: "/invoicing", label: "Cartera vencida", module: "invoicing", permission: "invoicing.read", format: "money",
    hrefFor: (ctx) => (ctx.can("dashboard.read") ? "/dashboard?board=receivables" : "/invoicing"),
    // Mismo criterio que la cartera por edades: facturas de venta emitidas con saldo, vencidas en días de Colombia
    compute: async (ctx) => Number((await ctx.db.invoice.aggregate({ where: { AND: [openReceivableWhere, { dueDate: overdueWhere() }, await invoiceScope(ctx)] }, _sum: { balance: true } }))._sum.balance ?? 0),
  },
  {
    key: "stock_alerts", href: "/inventory/replenishment", label: "Productos bajo mínimo", module: "inventory", permission: "inventory.read", format: "number",
    compute: async (ctx) => (await ctx.db.product.findMany({ where: { active: true, minStock: { gt: 0 } }, select: { stock: true, minStock: true } })).filter((p) => Number(p.stock) < Number(p.minStock)).length,
  },
  {
    key: "quotes_open", href: "/sales/quotes", label: "Cotizaciones abiertas", module: "sales", permission: "sales.quotes.read", format: "number",
    compute: (ctx) => ctx.db.quote.count({ where: { ...ownerScope(ctx, "sales"), status: { in: ["draft", "sent", "pending_approval", "approved"] } } }),
  },
  {
    key: "open_nonconformities", href: "/quality/nc", label: "No conformidades abiertas", module: "quality", permission: "quality.read", format: "number",
    compute: (ctx) => ctx.db.nonconformity.count({ where: { status: "open" } }),
  },
  {
    key: "orders_to_deliver", href: "/sales/orders", label: "Pedidos por entregar", module: "sales", permission: "sales.quotes.read", format: "number",
    compute: (ctx) => ctx.db.salesOrder.count({ where: { ...ownerScope(ctx, "sales"), status: "confirmed", deliveryStatus: { not: "full" } } }),
  },
  {
    key: "production_open", href: "/manufacturing/orders", label: "Órdenes de producción abiertas", module: "manufacturing", permission: "manufacturing.read", format: "number",
    compute: (ctx) => ctx.db.productionOrder.count({ where: { status: { in: ["draft", "confirmed", "in_progress"] } } }),
  },
  {
    key: "purchases_pending", href: "/purchasing/orders", label: "Compras por recibir", module: "purchasing", permission: "purchasing.read", format: "money", cost: true,
    // Órdenes en otra moneda: a pesos con su TRM; sin TRM no se suman y se avisa
    compute: async (ctx) => {
      const [pos, services] = await Promise.all([
        ctx.db.purchaseOrder.findMany({ where: { status: "purchase", receiptStatus: { not: "full" } }, select: { currency: true, exchangeRate: true, lines: { select: { productId: true, quantity: true, receivedQty: true, unitPrice: true, taxRate: true } } } }),
        serviceIds(ctx),
      ]);
      const values = pos.map((p) => toCop(toReceive(p.lines, services), p.currency, p.exchangeRate));
      return { value: values.reduce<number>((s, v) => s + (v ?? 0), 0), hint: foreignNote(values.filter((v) => v === null).length, "orden", "órdenes") };
    },
  },
  {
    key: "payables", href: "/invoicing/bills", label: "Cuentas por pagar", module: "invoicing", permission: "invoicing.read", format: "money", cost: true,
    compute: async (ctx) => Number((await ctx.db.bill.aggregate({ where: { status: "posted" }, _sum: { balance: true } }))._sum.balance ?? 0),
  },
];

export const METRIC_MAP = new Map(METRICS.map((m) => [m.key, m]));

/** Indicadores que este usuario puede ver, ya calculados. */
export async function metricValues(ctx: OrgContext, keys?: string[]) {
  const ms = [...new Set(keys ? keys.flatMap((k) => METRIC_MAP.get(k) ?? []) : METRICS)]
    .filter((m) => ctx.hasModule(m.module) && ctx.can(m.permission) && !(m.cost && ctx.restricted("deny:costs")));
  // Un indicador que falla no tumba el tablero: se omite y queda en el registro del servidor
  const out = await Promise.all(ms.map(async (m) => {
    try {
      const r = await m.compute(ctx);
      const { value, hint } = typeof r === "number" ? { value: r, hint: undefined } : r;
      return { key: m.key, label: m.label, href: m.hrefFor?.(ctx) ?? m.href, format: m.format, value, hint };
    }
    catch (e) { console.error(`Indicador ${m.key} falló`, e); return null; }
  }));
  return out.filter((x) => x !== null);
}
