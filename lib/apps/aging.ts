import type { ExecContext, OrgContext } from "@/lib/core/context";
import { invoiceScope } from "./crm";

/**
 * Cartera por antigüedad: saldo abierto de cada cliente (facturas emitidas) o proveedor (facturas de proveedor),
 * repartido por días de vencimiento. Un saldo «por vencer» aún no vence; el resto cuenta días desde el vencimiento.
 */
export const AGING_BUCKETS = [
  { key: "current", label: "Por vencer", test: (d: number) => d <= 0 },
  { key: "d30", label: "1–30 días", test: (d: number) => d > 0 && d <= 30 },
  { key: "d60", label: "31–60 días", test: (d: number) => d > 30 && d <= 60 },
  { key: "d90", label: "61–90 días", test: (d: number) => d > 60 && d <= 90 },
  { key: "older", label: "Más de 90", test: (d: number) => d > 90 },
] as const;
export type AgingKey = (typeof AGING_BUCKETS)[number]["key"];
export type AgingRow = { id: string; name: string; docs: number; total: number; overdue: number; oldestDays: number; dueThisWeek: number } & Record<AgingKey, number>;

const DAY = 864e5;
const bogota = (d: Date) => (d.getTime() % DAY === 0 ? d.toISOString().slice(0, 10) : d.toLocaleDateString("en-CA", { timeZone: "America/Bogota" }));
/** Días de mora en calendario de Colombia (0 = vence hoy; una fecha a medianoche UTC es un día de calendario). */
/**
 * Filtro "vencido" en días de Colombia: el que vence hoy aún no está vencido. Sirve para vencimientos con hora (los de Workezt)
 * y para fechas civiles a medianoche UTC (las que vienen de Odoo): la de hoy, exactamente 00:00 UTC, se excluye.
 */
export const overdueWhere = (now = new Date()) => {
  const today = Date.parse(bogota(now));
  return { lt: new Date(today + 5 * 3600_000), not: new Date(today) };
};
/** El mismo criterio para un documento ya cargado. */
export const isPastDue = (due: Date, now = new Date()) => overdueDays(due, now) > 0;
export const overdueDays = (due: Date, now = new Date()) => Math.round((Date.parse(bogota(now)) - Date.parse(bogota(due))) / DAY);
const blank = (id: string, name: string): AgingRow => ({ id, name, docs: 0, total: 0, overdue: 0, oldestDays: 0, dueThisWeek: 0, current: 0, d30: 0, d60: 0, d90: 0, older: 0 });

/** Vendedor limitado (scope:own:sales): solo la cartera de sus clientes o de sus pedidos. Sin usuario (cron, API) no filtra. */
const scopeOf = (ctx: ExecContext & Partial<Pick<OrgContext, "restricted" | "user">>) =>
  (ctx.restricted && ctx.user ? invoiceScope({ ...ctx, restricted: ctx.restricted, user: ctx.user }) : Promise.resolve({}));

export async function agingReport(ctx: ExecContext & Partial<Pick<OrgContext, "restricted" | "user">>, side: "customers" | "suppliers", now = new Date()) {
  const docs = side === "customers"
    ? (await ctx.db.invoice.findMany({ where: { AND: [{ type: { in: ["OUT_INVOICE", "OUT_DEBIT"] }, status: "issued", balance: { gt: 0 } }, await scopeOf(ctx)] }, select: { balance: true, dueDate: true, customer: { select: { id: true, name: true } } } }))
        .map((i) => ({ balance: Number(i.balance), dueDate: i.dueDate, partner: i.customer }))
    : (await ctx.db.bill.findMany({ where: { status: "posted", balance: { gt: 0 } }, select: { balance: true, dueDate: true, supplier: { select: { id: true, name: true } } } }))
        .map((b) => ({ balance: Number(b.balance), dueDate: b.dueDate, partner: b.supplier }));
  const rows = new Map<string, AgingRow>();
  const totals = blank("", "Total");
  const weekEnd = now.getTime() + 7 * DAY;
  for (const d of docs) {
    const days = overdueDays(d.dueDate, now);
    const b = AGING_BUCKETS.find((x) => x.test(days))!.key;
    const r = rows.get(d.partner.id) ?? blank(d.partner.id, d.partner.name);
    for (const t of [r, totals]) {
      t[b] += d.balance; t.total += d.balance; t.docs++;
      if (days > 0) { t.overdue += d.balance; t.oldestDays = Math.max(t.oldestDays, days); }
      else if (d.dueDate.getTime() <= weekEnd) t.dueThisWeek += d.balance;
    }
    rows.set(d.partner.id, r);
  }
  return { rows: [...rows.values()], totals };
}
