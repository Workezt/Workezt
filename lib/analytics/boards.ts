import { isPastDue } from "@/lib/apps/aging";
import type { OrgContext } from "@/lib/core/context";
import { unitCosts } from "@/lib/apps/unit-cost";
import { getWorkflow } from "@/lib/core/workflow";
import { orgPeople as orgUsers } from "@/lib/core/members";
import { ownerScope } from "@/lib/core/scope";
import { getEntity } from "@/lib/core/entities";
import { invoiceScope, paymentScope, transferScope } from "@/lib/apps/crm";

/**
 * Tableros por área (estilo BI): KPIs con variación vs. periodo anterior,
 * un gráfico principal y dos rankings. Cada tablero exige su app + permiso,
 * y todo se calcula con ctx.db (solo datos de la organización activa).
 */
export type Range = { from: Date; to: Date; prevFrom: Date; prevTo: Date; label: string; period: string; offset: number; granularity: "week" | "month" };
/** prev definido = KPI del periodo (con variación); sin prev = foto actual ("Hoy"). hint = contexto legible. */
export type Kpi = { label: string; value: number; prev?: number; format: "money" | "number" | "percent"; invert?: boolean; hint?: string; /** Calculado sobre el periodo elegido aunque no tenga comparación */ period?: boolean };
/** colors: color por barra (escala secuencial de un tono para magnitud/riesgo). */
export type Series = { name: string; color: string; values: number[]; colors?: string[] };
export type Chart = { title: string; kind: "area" | "bar"; labels: string[]; series: Series[]; format: "money" | "number" };
export type RankTable = { title: string; columns: string[]; rows: { cells: string[]; value: number; href?: string }[]; format: "money" | "number" };
export type BoardData = { kpis: Kpi[]; chart?: Chart; tables: RankTable[] };
export type Board = { key: string; group: string; label: string; module: string; permission: string; snapshot?: boolean; compute: (ctx: OrgContext, r: Range) => Promise<BoardData> };

export const SERIES = { primary: "#6f35b5", secondary: "#e8a33a" };
/** Secuencial violeta (claro → oscuro): más oscuro = más riesgo / magnitud. */
export const SEQ = ["#c9b6f2", "#a585e3", "#8257cf", "#5e2fa8", "#3c1676"];
const DAY = 86400000;
const n = (v: unknown) => Number(v ?? 0);
const inRange = (from: Date, to: Date) => ({ gte: from, lt: to });

export const PERIODS: Record<string, { label: string; days: number }> = {
  "30": { label: "Últimos 30 días", days: 30 }, "90": { label: "Últimos 90 días", days: 90 },
  "180": { label: "Últimos 6 meses", days: 180 }, "365": { label: "Últimos 12 meses", days: 365 },
};

/** Una fecha elegida en un calendario (medianoche UTC) pertenece a ese día, no a la noche anterior en Colombia. */
const at = (d: Date) => (d.getTime() % DAY === 0 ? new Date(d.getTime() + DAY / 2) : d);
/** Lo facturado es neto: las notas crédito restan. */
export const invoiced = (xs: { type: string; total: unknown }[]) => sum(xs, (i) => (i.type === "OUT_REFUND" ? -1 : 1) * n(i.total));
/** Valor que falta por recibir (con IVA) de una orden de compra. */
export const toReceive = (lines: { productId: string | null; quantity: unknown; receivedQty: unknown; unitPrice: unknown; taxRate: unknown }[], services: Set<string>) =>
  sum(lines.filter((l) => l.productId && !services.has(l.productId)), (l) => Math.max(0, n(l.quantity) - n(l.receivedQty)) * n(l.unitPrice) * (1 + n(l.taxRate) / 100));
export const serviceIds = async (ctx: OrgContext) => new Set((await ctx.db.product.findMany({ where: { kind: "SERVICE" }, select: { id: true } })).map((p) => p.id));

/** Colombia está en UTC−5 todo el año: la medianoche de allá son las 05:00 UTC. */
const CO = 5 * 3600000;
const TZ = "America/Bogota";
/** Medianoche (hora de Colombia) del día en que cae `d` en Colombia, sin importar la zona del servidor. */
export const colombiaDayStart = (d = new Date()) => new Date(Date.parse(`${d.toLocaleDateString("en-CA", { timeZone: TZ })}T00:00:00.000Z`) + CO);
/** Para campos que pueden ser fecha de calendario (medianoche UTC): consulta amplia y luego se filtra con `at()`. */
const wide = (from: Date, to: Date) => ({ gte: new Date(from.getTime() - DAY), lt: to });
const within = (d: Date, from: Date, to: Date) => at(d) >= from && at(d) < to;

export function makeRange(period = "90", asked = 0, now = new Date()): Range {
  const offset = Math.min(60, Math.max(0, Math.floor(asked) || 0));
  const p = PERIODS[period] ?? PERIODS["90"];
  // Hasta el final de hoy en Colombia (una venta de las 8 p. m. ya cuenta en el periodo, aunque el servidor esté en UTC)
  const end = new Date(colombiaDayStart(now).getTime() + DAY);
  const to = new Date(end.getTime() - offset * p.days * DAY);
  const from = new Date(to.getTime() - p.days * DAY);
  const fmt = (d: Date) => d.toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric", timeZone: TZ });
  return {
    from, to, prevFrom: new Date(from.getTime() - p.days * DAY), prevTo: from, period: period in PERIODS ? period : "90", offset,
    label: offset === 0 ? p.label : `${fmt(from)} – ${fmt(new Date(to.getTime() - 1))}`, granularity: p.days <= 31 ? "week" : "month",
  };
}

/** Cubetas de tiempo (semanas o meses) del rango. */
function buckets(r: Range) {
  const out: { label: string; from: Date; to: Date }[] = [];
  if (r.granularity === "week") {
    for (let t = r.from.getTime(); t < r.to.getTime(); t += 7 * DAY) {
      const f = new Date(t), e = new Date(Math.min(t + 7 * DAY, r.to.getTime()));
      out.push({ label: f.toLocaleDateString("es-CO", { day: "numeric", month: "short", timeZone: TZ }), from: f, to: e });
    }
  } else {
    // Meses calendario de Colombia: cada uno empieza el día 1 a las 00:00 de allá (05:00 UTC)
    const [y0, m0] = r.from.toLocaleDateString("en-CA", { timeZone: TZ }).split("-").map(Number);
    for (let i = 0; ; i++) {
      const f = new Date(Date.UTC(y0, m0 - 1 + i, 1) + CO), e = new Date(Date.UTC(y0, m0 + i, 1) + CO);
      if (f >= r.to) break;
      out.push({ label: f.toLocaleDateString("es-CO", { month: "short", year: "2-digit", timeZone: TZ }).replace(".", ""), from: f < r.from ? r.from : f, to: e > r.to ? r.to : e });
    }
  }
  return out;
}

function bucketize<T>(r: Range, items: T[], date: (x: T) => Date, value: (x: T) => number) {
  const bs = buckets(r);
  return { labels: bs.map((b) => b.label), values: bs.map((b) => items.filter((x) => at(date(x)) >= b.from && at(date(x)) < b.to).reduce((s, x) => s + value(x), 0)) };
}

const pctOf = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)} % del total` : undefined);
const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);

function topBy<T>(items: T[], key: (x: T) => string, value: (x: T) => number, limit = 8) {
  const m = new Map<string, number>();
  for (const x of items) m.set(key(x), (m.get(key(x)) ?? 0) + value(x));
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

// ─────────────────────────── Tableros ───────────────────────────

export const BOARDS: Board[] = [
  {
    key: "sales", group: "Ventas", label: "Ventas", module: "sales", permission: "sales.quotes.read",
    async compute(ctx, r) {
      const own = ownerScope(ctx, "sales");
      const [quotes, prevQuotes, orders, prevOrders, users] = await Promise.all([
        ctx.db.quote.findMany({ where: { ...own, createdAt: inRange(r.from, r.to) }, include: { customer: true } }),
        ctx.db.quote.count({ where: { ...own, createdAt: inRange(r.prevFrom, r.prevTo) } }),
        ctx.db.salesOrder.findMany({ where: { ...own, createdAt: inRange(r.from, r.to), status: { not: "canceled" } }, include: { customer: true } }),
        ctx.db.salesOrder.findMany({ where: { ...own, createdAt: inRange(r.prevFrom, r.prevTo), status: { not: "canceled" } }, select: { total: true } }),
        orgUsers(ctx),
      ]);
      const um = new Map(users.map((u) => [u.id, u.name]));
      const rev = sum(orders, (o) => n(o.total)), prevRev = sum(prevOrders, (o) => n(o.total));
      const b = bucketize(r, orders, (o) => o.createdAt, (o) => n(o.total));
      const openQuotes = quotes.filter((q) => !["converted", "rejected", "canceled", "expired"].includes(q.status)).sort((a, b) => n(b.total) - n(a.total)).slice(0, 8);
      return {
        kpis: [
          { label: "Cotizaciones", value: quotes.length, prev: prevQuotes, format: "number", hint: `${quotes.filter((q) => q.status === "converted").length} convertidas en pedido` },
          { label: "Pedidos", value: orders.length, prev: prevOrders.length, format: "number" },
          { label: "Ingreso", value: rev, prev: prevRev, format: "money", hint: "Pedidos confirmados, con IVA" },
          { label: "Pedido promedio", value: orders.length ? rev / orders.length : 0, prev: prevOrders.length ? prevRev / prevOrders.length : 0, format: "money", hint: "Ingreso ÷ pedidos" },
        ],
        chart: { title: r.granularity === "week" ? "Ventas por semana" : "Ventas por mes", kind: "area", labels: b.labels, series: [{ name: "Ingreso", color: SERIES.primary, values: b.values }], format: "money" },
        tables: [
          { title: "Mejores cotizaciones abiertas", columns: ["Cliente", "Vendedor", "Total"], format: "money",
            rows: openQuotes.map((q) => ({ cells: [q.customer.name, um.get(q.ownerId ?? "") ?? "—"], value: n(q.total), href: `/sales/quotes/${q.id}` })) },
          { title: "Pedidos de venta principales", columns: ["Cliente", "Vendedor", "Ingreso"], format: "money",
            rows: [...orders].sort((a, b) => n(b.total) - n(a.total)).slice(0, 8).map((o) => ({ cells: [o.customer.name, um.get(o.ownerId ?? "") ?? "—"], value: n(o.total), href: `/sales/orders/${o.id}` })) },
        ],
      };
    },
  },
  {
    key: "products", group: "Ventas", label: "Productos", module: "sales", permission: "sales.quotes.read",
    async compute(ctx, r) {
      const own = ownerScope(ctx, "sales");
      const [lines, prevLines, products] = await Promise.all([
        ctx.db.salesOrderLine.findMany({ where: { order: { ...own, organizationId: ctx.orgId, createdAt: inRange(r.from, r.to), status: { not: "canceled" } } } }),
        ctx.db.salesOrderLine.findMany({ where: { order: { ...own, organizationId: ctx.orgId, createdAt: inRange(r.prevFrom, r.prevTo), status: { not: "canceled" } } } }),
        ctx.db.product.findMany(),
      ]);
      const pm = new Map(products.map((p) => [p.id, p]));
      const costs = await unitCosts(ctx.db, products); // combos: costo de sus componentes, como en Finanzas y Ventas
      // Solo líneas de producto: descuentos, secciones y notas no son unidades ni referencias vendidas
      const sold = (ls: typeof lines) => ls.filter((l) => l.productId && (!l.kind || l.kind === "PRODUCT"));
      const link = (id: string) => (ctx.hasModule("products") && ctx.can("products.read") ? `/products/${id}` : undefined);
      const margin = (ls: typeof lines) => sum(ls, (l) => n(l.total) - n(l.quantity) * (costs.get(l.productId ?? "") ?? 0));
      const byCat = topBy(lines, (l) => pm.get(l.productId ?? "")?.category ?? "Otros", (l) => n(l.total), 8);
      const top = topBy(sold(lines), (l) => l.productId!, (l) => n(l.total), 8);
      const qty = topBy(sold(lines), (l) => l.productId!, (l) => n(l.quantity), 8);
      return {
        kpis: [
          { label: "Unidades vendidas", value: sum(sold(lines), (l) => n(l.quantity)), prev: sum(sold(prevLines), (l) => n(l.quantity)), format: "number" },
          { label: "Referencias vendidas", value: new Set(sold(lines).map((l) => l.productId)).size, prev: new Set(sold(prevLines).map((l) => l.productId)).size, format: "number" },
          { label: "Ingreso", value: sum(lines, (l) => n(l.total)), prev: sum(prevLines, (l) => n(l.total)), format: "money", hint: "Sin IVA, con descuentos" },
          ...(ctx.restricted("deny:costs") ? [] : [{ label: "Margen bruto", value: margin(lines), prev: margin(prevLines), format: "money" as const, hint: "Ingreso sin IVA menos el costo actual" }]),
        ],
        chart: { title: "Ventas por categoría", kind: "bar", labels: byCat.map(([k]) => k), series: [{ name: "Ingreso", color: SERIES.primary, values: byCat.map(([, v]) => v) }], format: "money" },
        tables: [
          { title: "Productos con más ingreso", columns: ["Producto", "Categoría", "Ingreso"], format: "money", rows: top.map(([id, v]) => ({ cells: [pm.get(id)?.name ?? "—", pm.get(id)?.category ?? "—"], value: v, href: link(id) })) },
          { title: "Productos con más unidades", columns: ["Producto", "Unidad", "Cantidad"], format: "number", rows: qty.map(([id, v]) => ({ cells: [pm.get(id)?.name ?? "—", pm.get(id)?.unit ?? ""], value: v, href: link(id) })) },
        ],
      };
    },
  },
  {
    key: "crm", group: "CRM", label: "Oportunidades", module: "crm", permission: "crm.opportunities.read",
    async compute(ctx, r) {
      // Vendedor con «solo lo suyo» (scope:own:sales): solo sus oportunidades, como en el CRM
      const own = ownerScope(ctx, "sales");
      const [all, created, prevCreated, wf, users, closings] = await Promise.all([
        ctx.db.opportunity.findMany({ where: own, include: { customer: true } }),
        ctx.db.opportunity.count({ where: { ...own, createdAt: inRange(r.from, r.to) } }),
        ctx.db.opportunity.count({ where: { ...own, createdAt: inRange(r.prevFrom, r.prevTo) } }),
        getWorkflow(ctx.db, "opportunity"), orgUsers(ctx),
        ctx.db.domainEvent.findMany({ where: { type: { in: ["OpportunityWon", "OpportunityLost"] }, createdAt: { gte: r.prevFrom } }, orderBy: { createdAt: "asc" }, select: { entityId: true, createdAt: true } }),
      ]);
      const um = new Map(users.map((u) => [u.id, u.name]));
      const open = all.filter((o) => !["won", "lost"].includes(o.status));
      const closedAt = new Map(closings.map((e) => [e.entityId, e.createdAt]));
      const closed = (status: string, from: Date, to: Date) => all.filter((o) => { const d = closedAt.get(o.id) ?? o.lastActivityAt; return o.status === status && d >= from && d < to; });
      const won = closed("won", r.from, r.to), lost = closed("lost", r.from, r.to), prevWon = closed("won", r.prevFrom, r.prevTo), prevLost = closed("lost", r.prevFrom, r.prevTo);
      const rate = (w: number, l: number) => (w + l ? (w / (w + l)) * 100 : 0);
      const states = (wf?.states ?? []).filter((s) => !["won", "lost"].includes(s.key));
      const bySeller = topBy(open, (o) => um.get(o.ownerId ?? "") ?? "Sin asignar", (o) => n(o.amount), 8);
      return {
        kpis: [
          { label: "Oportunidades nuevas", value: created, prev: prevCreated, format: "number" },
          { label: "Pipeline abierto", value: sum(open, (o) => n(o.amount)), format: "money", hint: `${open.length} oportunidades abiertas` },
          { label: "Ganadas", value: sum(won, (o) => n(o.amount)), prev: sum(prevWon, (o) => n(o.amount)), format: "money", hint: `${won.length} oportunidades` },
          { label: "Tasa de cierre", value: rate(won.length, lost.length), prev: rate(prevWon.length, prevLost.length), format: "percent", hint: `${won.length} ganadas de ${won.length + lost.length} cerradas` },
        ],
        chart: { title: "Pipeline por etapa", kind: "bar", labels: states.map((s) => s.label), series: [{ name: "Valor", color: SERIES.primary, values: states.map((s) => sum(open.filter((o) => o.status === s.key), (o) => n(o.amount))) }], format: "money" },
        tables: [
          { title: "Oportunidades principales", columns: ["Oportunidad", "Cliente", "Valor"], format: "money", rows: [...open].sort((a, b) => n(b.amount) - n(a.amount)).slice(0, 8).map((o) => ({ cells: [o.title, o.customer?.name ?? "—"], value: n(o.amount), href: getEntity("opportunity").path(o.id) })) },
          { title: "Pipeline por vendedor", columns: ["Vendedor", "", "Valor"], format: "money", rows: bySeller.map(([k, v]) => ({ cells: [k, ""], value: v })) },
        ],
      };
    },
  },
  {
    key: "invoicing", group: "Finanzas", label: "Facturación", module: "invoicing", permission: "invoicing.read",
    async compute(ctx, r) {
      // Vendedor limitado: solo facturas y cobros de sus clientes o de sus pedidos
      const [scope, payScope] = await Promise.all([invoiceScope(ctx), paymentScope(ctx)]);
      const [invs, prevInvs, pays, prevPays, open] = await Promise.all([
        ctx.db.invoice.findMany({ where: { AND: [{ issuedAt: inRange(r.from, r.to), status: { not: "void" } }, scope] } }),
        ctx.db.invoice.findMany({ where: { AND: [{ issuedAt: inRange(r.prevFrom, r.prevTo), status: { not: "void" } }, scope] }, select: { type: true, total: true } }),
        ctx.db.payment.findMany({ where: { AND: [{ direction: "INBOUND", date: wide(r.from, r.to) }, payScope] } }).then((xs) => xs.filter((p) => within(p.date, r.from, r.to))),
        ctx.db.payment.findMany({ where: { AND: [{ direction: "INBOUND", date: wide(r.prevFrom, r.prevTo) }, payScope] }, select: { amount: true, date: true } }).then((xs) => xs.filter((p) => within(p.date, r.prevFrom, r.prevTo))),
        ctx.db.invoice.findMany({ where: { AND: [{ type: { not: "OUT_REFUND" }, status: "issued" }, scope] }, include: { customer: true } }),
      ]);
      const now = new Date();
      const overdue = open.filter((i) => isPastDue(i.dueDate, now));
      const f = bucketize(r, invs, (i) => i.issuedAt, (i) => invoiced([i]));
      const c = bucketize(r, pays, (p) => p.date, (p) => n(p.amount));
      const byCustomer = topBy(open, (i) => i.customer.name, (i) => n(i.balance), 8);
      return {
        kpis: [
          { label: "Facturado", value: invoiced(invs), prev: invoiced(prevInvs), format: "money", hint: "Con IVA, menos notas crédito" },
          { label: "Cobrado", value: sum(pays, (p) => n(p.amount)), prev: sum(prevPays, (p) => n(p.amount)), format: "money" },
          { label: "Cartera", value: sum(open, (i) => n(i.balance)), format: "money", hint: `${open.length} facturas abiertas` },
          { label: "Cartera vencida", value: sum(overdue, (i) => n(i.balance)), format: "money", invert: true, hint: `${overdue.length} facturas · ${pctOf(sum(overdue, (i) => n(i.balance)), sum(open, (i) => n(i.balance))) ?? "0 %"}` },
        ],
        chart: { title: "Facturado vs. cobrado", kind: "area", labels: f.labels, series: [{ name: "Facturado", color: SERIES.primary, values: f.values }, { name: "Cobrado", color: SERIES.secondary, values: c.values }], format: "money" },
        tables: [
          { title: "Clientes con mayor saldo", columns: ["Cliente", "", "Saldo"], format: "money", rows: byCustomer.map(([k, v]) => ({ cells: [k, ""], value: v })) },
          { title: "Facturas vencidas", columns: ["Factura", "Cliente", "Saldo"], format: "money", rows: [...overdue].sort((a, b) => n(b.balance) - n(a.balance)).slice(0, 8).map((i) => ({ cells: [`${i.number} · ${Math.floor((now.getTime() - i.dueDate.getTime()) / DAY)} d`, i.customer.name], value: n(i.balance), href: `/invoicing/${i.id}` })) },
        ],
      };
    },
  },
  {
    key: "receivables", group: "Finanzas", label: "Cartera por edades", module: "invoicing", permission: "invoicing.read", snapshot: true,
    async compute(ctx) {
      const open = await ctx.db.invoice.findMany({ where: { AND: [{ type: { not: "OUT_REFUND" }, status: "issued" }, await invoiceScope(ctx)] }, include: { customer: true } });
      const now = Date.now();
      const age = (d: Date) => Math.floor((now - d.getTime()) / DAY);
      const bucketsDef = [["Al día", (a: number) => a <= 0], ["1–30", (a: number) => a > 0 && a <= 30], ["31–60", (a: number) => a > 30 && a <= 60], ["61–90", (a: number) => a > 60 && a <= 90], ["+90", (a: number) => a > 90]] as const;
      const total = sum(open, (i) => n(i.balance));
      const overdue = sum(open.filter((i) => age(i.dueDate) > 0), (i) => n(i.balance));
      const byCustomer = topBy(open.filter((i) => age(i.dueDate) > 0), (i) => i.customer.name, (i) => n(i.balance), 8);
      return {
        kpis: [
          { label: "Cartera total", value: total, format: "money", hint: `${open.length} facturas abiertas` },
          { label: "Vencida", value: overdue, format: "money", invert: true, hint: `${open.filter((i) => age(i.dueDate) > 0).length} facturas` },
          { label: "% vencida", value: total ? (overdue / total) * 100 : 0, format: "percent", invert: true, hint: "Vencida ÷ cartera total" },
          { label: "Más de 90 días", value: sum(open.filter((i) => age(i.dueDate) > 90), (i) => n(i.balance)), format: "money", invert: true, hint: "Riesgo alto de no pago" },
        ],
        chart: { title: "Cartera por días de vencimiento", kind: "bar", labels: bucketsDef.map(([l]) => l), series: [{ name: "Saldo", color: SERIES.primary, colors: SEQ, values: bucketsDef.map(([, f]) => sum(open.filter((i) => f(age(i.dueDate))), (i) => n(i.balance))) }], format: "money" },
        tables: [
          { title: "Clientes con cartera vencida", columns: ["Cliente", "", "Vencido"], format: "money", rows: byCustomer.map(([k, v]) => ({ cells: [k, ""], value: v })) },
          { title: "Facturas por vencer (próximos 30 días)", columns: ["Factura", "Cliente", "Saldo"], format: "money", rows: open.filter((i) => age(i.dueDate) <= 0 && age(i.dueDate) > -30).sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime()).slice(0, 8).map((i) => ({ cells: [i.number, i.customer.name], value: n(i.balance), href: `/invoicing/${i.id}` })) },
        ],
      };
    },
  },
  {
    key: "purchasing", group: "Logística", label: "Compras", module: "purchasing", permission: "purchasing.read",
    async compute(ctx, r) {
      const confirmed = { status: { in: ["purchase", "received"] } };
      // «Ocultar costos»: lo comprado es costo; se muestran órdenes y unidades, nunca valores
      const hideCost = ctx.restricted("deny:costs");
      const showBills = ctx.hasModule("invoicing") && ctx.can("invoicing.read") && !hideCost;
      const [pos, prevPos, pending, bills, services] = await Promise.all([
        ctx.db.purchaseOrder.findMany({ where: { ...confirmed, createdAt: inRange(r.from, r.to) }, include: { supplier: true, lines: { select: { quantity: true, receivedQty: true } } } }),
        ctx.db.purchaseOrder.findMany({ where: { ...confirmed, createdAt: inRange(r.prevFrom, r.prevTo) }, select: { total: true } }),
        ctx.db.purchaseOrder.findMany({ where: { status: "purchase", receiptStatus: { not: "full" } }, include: { supplier: true, lines: true } }),
        showBills ? ctx.db.bill.findMany({ where: { status: "posted" }, select: { balance: true } }) : [], serviceIds(ctx),
      ]);
      const b = bucketize(r, pos, (p) => p.createdAt, (p) => (hideCost ? 1 : n(p.total)));
      const unitsLeft = (ls: (typeof pending)[number]["lines"]) => sum(ls.filter((l) => l.productId && !services.has(l.productId)), (l) => Math.max(0, n(l.quantity) - n(l.receivedQty)));
      const waiting = pending.map((p) => ({ id: p.id, number: p.number, supplier: p.supplier.name, value: hideCost ? unitsLeft(p.lines) : toReceive(p.lines, services) })).filter((p) => p.value > 0).sort((a, b) => b.value - a.value);
      const bySupplier = topBy(pos, (p) => p.supplier.name, (p) => (hideCost ? 1 : n(p.total)), 8);
      // Entregas a tiempo y días para recibir: última recepción validada de cada orden
      const receipts = pos.length ? await ctx.db.transfer.findMany({ where: { sourceType: "purchase_order", sourceId: { in: pos.map((p) => p.id) }, status: "done" }, select: { sourceId: true, doneAt: true } }) : [];
      const lastReceipt = new Map<string, Date>();
      for (const t of receipts) if (t.doneAt && (!lastReceipt.get(t.sourceId!) || t.doneAt > lastReceipt.get(t.sourceId!)!)) lastReceipt.set(t.sourceId!, t.doneAt);
      const withReceipt = pos.filter((p) => p.receiptStatus === "full" && lastReceipt.has(p.id));
      const timed = withReceipt.filter((p) => p.expectedAt);
      const onTime = timed.filter((p) => lastReceipt.get(p.id)!.getTime() <= p.expectedAt!.getTime() + DAY).length;
      const daysToReceive = withReceipt.length ? sum(withReceipt, (p) => (lastReceipt.get(p.id)!.getTime() - (p.confirmedAt ?? p.createdAt).getTime()) / DAY) / withReceipt.length : 0;
      const daysToConfirm = pos.filter((p) => p.confirmedAt).length ? sum(pos.filter((p) => p.confirmedAt), (p) => (p.confirmedAt!.getTime() - p.createdAt.getTime()) / DAY) / pos.filter((p) => p.confirmedAt).length : 0;
      const ordered = sum(pos.flatMap((p) => p.lines), (l) => n(l.quantity)), received = sum(pos.flatMap((p) => p.lines), (l) => Math.min(n(l.receivedQty), n(l.quantity)));
      return {
        kpis: [
          { label: "Órdenes confirmadas", value: pos.length, prev: prevPos.length, format: "number" },
          ...(hideCost ? [] : [{ label: "Total comprado", value: sum(pos, (p) => n(p.total)), prev: sum(prevPos, (p) => n(p.total)), format: "money" as const }]),
          { label: hideCost ? "Unidades por recibir" : "Por recibir", value: sum(waiting, (p) => p.value), format: hideCost ? "number" as const : "money" as const, hint: `${waiting.length} órdenes con mercancía pendiente` },
          ...(showBills ? [{ label: "Cuentas por pagar", value: sum(bills, (x) => n(x.balance)), format: "money" as const, hint: `${bills.length} facturas de proveedor` }] : []),
          { period: true, label: "Entregas a tiempo", value: timed.length ? (onTime / timed.length) * 100 : 0, format: "percent", hint: timed.length ? `${onTime} de ${timed.length} órdenes recibidas con fecha prevista` : "Sin recepciones con fecha prevista" },
          { period: true, label: "Nivel de servicio del proveedor", value: ordered ? (received / ordered) * 100 : 0, format: "percent", hint: "Unidades recibidas ÷ pedidas" },
          { period: true, label: "Días para recibir", value: Math.round(daysToReceive * 10) / 10, format: "number", invert: true, hint: "Desde la confirmación hasta la última recepción" },
          { period: true, label: "Días para confirmar", value: Math.round(daysToConfirm * 10) / 10, format: "number", invert: true, hint: "Desde la solicitud de cotización" },
        ],
        chart: { title: r.granularity === "week" ? "Compras por semana" : "Compras por mes", kind: "area", labels: b.labels, series: [{ name: hideCost ? "Órdenes" : "Comprado", color: SERIES.primary, values: b.values }], format: hideCost ? "number" : "money" },
        tables: [
          { title: "Principales proveedores", columns: ["Proveedor", "", hideCost ? "Órdenes" : "Comprado"], format: hideCost ? "number" : "money", rows: bySupplier.map(([k, v]) => ({ cells: [k, ""], value: v })) },
          { title: "Órdenes pendientes de recibir", columns: ["Orden", "Proveedor", hideCost ? "Unidades" : "Falta recibir"], format: hideCost ? "number" : "money", rows: waiting.slice(0, 8).map((p) => ({ cells: [p.number, p.supplier], value: p.value, href: `/purchasing/orders/${p.id}` })) },
        ],
      };
    },
  },
  {
    key: "inventory", group: "Logística", label: "Inventario", module: "inventory", permission: "inventory.read",
    async compute(ctx, r) {
      const [products, moves, prevMoves, pendingT] = await Promise.all([
        ctx.db.product.findMany({ where: { kind: "GOODS", active: true } }),
        ctx.db.stockMovement.findMany({ where: { createdAt: inRange(r.from, r.to) } }),
        ctx.db.stockMovement.count({ where: { createdAt: inRange(r.prevFrom, r.prevTo) } }),
        transferScope(ctx).then((scope) => ctx.db.transfer.findMany({ where: { AND: [{ status: { in: ["ready", "waiting"] } }, scope] }, include: { operationType: true } })),
      ]);
      const hideCost = ctx.restricted("deny:costs");
      const worth = (p: (typeof products)[number]) => Math.max(0, n(p.stock)) * (hideCost ? 1 : n(p.cost));
      const link = (id: string) => (ctx.hasModule("products") && ctx.can("products.read") ? `/products/${id}` : undefined);
      const low = products.filter((p) => n(p.minStock) > 0 && n(p.stock) < n(p.minStock));
      const ins = bucketize(r, moves.filter((m) => ["IN", "PRODUCE"].includes(m.type)), (m) => m.createdAt, (m) => n(m.quantity));
      const outs = bucketize(r, moves.filter((m) => ["OUT", "CONSUME"].includes(m.type)), (m) => m.createdAt, (m) => n(m.quantity));
      const byValue = [...products].sort((a, b) => worth(b) - worth(a)).filter((p) => worth(p) > 0).slice(0, 8);
      return {
        kpis: [
          { label: hideCost ? "Unidades en inventario" : "Valor del inventario", value: sum(products, worth), format: hideCost ? "number" : "money", hint: `${products.length} referencias${hideCost ? "" : " a costo"}` },
          { label: "Movimientos", value: moves.length, prev: prevMoves, format: "number", hint: "Líneas de stock movidas" },
          { label: "Transferencias pendientes", value: pendingT.length, format: "number", hint: `${pendingT.filter((t) => t.status === "waiting").length} esperando existencias` },
          { label: "Productos bajo mínimo", value: low.length, format: "number", invert: true, hint: `de ${products.filter((p) => n(p.minStock) > 0).length} con mínimo definido` },
        ],
        chart: { title: "Entradas vs. salidas (unidades)", kind: "bar", labels: ins.labels, series: [{ name: "Entradas", color: SERIES.primary, values: ins.values }, { name: "Salidas", color: SERIES.secondary, values: outs.values }], format: "number" },
        tables: [
          { title: hideCost ? "Mayor existencia" : "Mayor valor en inventario", columns: ["Producto", hideCost ? "Unidad" : "Existencia", hideCost ? "Unidades" : "Valor"], format: hideCost ? "number" : "money", rows: byValue.map((p) => ({ cells: [p.name, hideCost ? p.unit : `${n(p.stock).toLocaleString("es-CO")} ${p.unit}`], value: worth(p), href: link(p.id) })) },
          { title: "Bajo el mínimo", columns: ["Producto", "Mínimo", "Existencia"], format: "number", rows: low.sort((a, b) => n(a.stock) / n(a.minStock) - n(b.stock) / n(b.minStock)).slice(0, 15).map((p) => ({ cells: [p.name, n(p.minStock).toLocaleString("es-CO")], value: n(p.stock), href: "/inventory/replenishment" })) },
        ],
      };
    },
  },
  {
    key: "manufacturing", group: "Producción", label: "Manufactura", module: "manufacturing", permission: "manufacturing.read",
    async compute(ctx, r) {
      const [done, prevDone, open, products] = await Promise.all([
        ctx.db.productionOrder.findMany({ where: { status: "done", doneAt: inRange(r.from, r.to) } }),
        ctx.db.productionOrder.findMany({ where: { status: "done", doneAt: inRange(r.prevFrom, r.prevTo) }, select: { producedQty: true } }),
        ctx.db.productionOrder.findMany({ where: { status: { in: ["draft", "confirmed", "in_progress"] } } }),
        ctx.db.product.findMany({ select: { id: true, name: true } }),
      ]);
      const pm = new Map(products.map((p) => [p.id, p.name]));
      const late = open.filter((o) => o.status !== "draft" && o.scheduledAt.getTime() < Date.now() - DAY);
      const b = bucketize(r, done, (o) => o.doneAt!, (o) => n(o.producedQty));
      const top = topBy(done, (o) => pm.get(o.productId) ?? "—", (o) => n(o.producedQty), 8);
      return {
        kpis: [
          { label: "Órdenes terminadas", value: done.length, prev: prevDone.length, format: "number" },
          { label: "Unidades producidas", value: sum(done, (o) => n(o.producedQty)), prev: sum(prevDone, (o) => n(o.producedQty)), format: "number" },
          { label: "Órdenes abiertas", value: open.length, format: "number", hint: `${open.filter((o) => o.status === "in_progress").length} en proceso` },
          { label: "Atrasadas", value: late.length, format: "number", invert: true, hint: late.length ? `de ${open.length} abiertas` : "Todo a tiempo" },
        ],
        chart: { title: "Unidades producidas", kind: "bar", labels: b.labels, series: [{ name: "Unidades", color: SERIES.primary, values: b.values }], format: "number" },
        tables: [
          { title: "Productos más fabricados", columns: ["Producto", "", "Unidades"], format: "number", rows: top.map(([k, v]) => ({ cells: [k, ""], value: v })) },
          { title: "Órdenes abiertas", columns: ["Orden", "Producto", "Pendiente"], format: "number", rows: open.slice(0, 8).map((o) => ({ cells: [o.number, pm.get(o.productId) ?? "—"], value: n(o.quantity) - n(o.producedQty), href: `/manufacturing/orders/${o.id}` })) },
        ],
      };
    },
  },
  {
    key: "quality", group: "Producción", label: "Calidad", module: "quality", permission: "quality.read",
    async compute(ctx, r) {
      const [ncs, prev, all] = await Promise.all([
        ctx.db.nonconformity.findMany({ where: { createdAt: inRange(r.from, r.to) }, include: { supplier: true } }),
        ctx.db.nonconformity.count({ where: { createdAt: inRange(r.prevFrom, r.prevTo) } }),
        ctx.db.nonconformity.findMany({ include: { supplier: true } }),
      ]);
      const bySup = topBy(all.filter((x) => x.supplier), (x) => x.supplier!.name, () => 1, 8);
      const sev = ["CRITICAL", "HIGH", "MEDIUM", "LOW"], sevL: Record<string, string> = { CRITICAL: "Crítica", HIGH: "Alta", MEDIUM: "Media", LOW: "Baja" };
      return {
        kpis: [
          { label: "No conformidades nuevas", value: ncs.length, prev, format: "number", invert: true, hint: "Registradas en el periodo" },
          { label: "Abiertas", value: all.filter((x) => x.status === "open").length, format: "number", invert: true, hint: `de ${all.length} registradas` },
          { label: "Graves (alta/crítica)", value: all.filter((x) => ["HIGH", "CRITICAL"].includes(x.severity)).length, format: "number", invert: true, hint: pctOf(all.filter((x) => ["HIGH", "CRITICAL"].includes(x.severity)).length, all.length) },
          { label: "Proveedores afectados", value: new Set(all.map((x) => x.supplierId).filter(Boolean)).size, format: "number", hint: `de ${await ctx.db.supplier.count()} proveedores` },
        ],
        chart: { title: "No conformidades por severidad", kind: "bar", labels: sev.map((s) => sevL[s]), series: [{ name: "Cantidad", color: SERIES.primary, colors: [SEQ[4], SEQ[3], SEQ[2], SEQ[0]], values: sev.map((s) => all.filter((x) => x.severity === s).length) }], format: "number" },
        tables: [
          { title: "Proveedores con más no conformidades", columns: ["Proveedor", "", "Cantidad"], format: "number", rows: bySup.map(([k, v]) => ({ cells: [k, ""], value: v })) },
          { title: "Recientes", columns: ["Código", "Descripción", "Días"], format: "number", rows: [...all].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 8).map((x) => ({ cells: [x.code, x.title], value: Math.floor((Date.now() - x.createdAt.getTime()) / DAY), href: "/quality/nc" })) },
        ],
      };
    },
  },
];

// ─────────────────────────── Tableros adicionales (logística diaria, almacén, canales, POS, contabilidad, soporte) ───────────────────────────

const OP_LABEL: Record<string, string> = { RECEIPT: "Recepciones", DELIVERY: "Entregas", INTERNAL: "Internas", MANUFACTURING: "Producción" };
const daysLate = (d: Date) => Math.max(0, Math.floor((Date.now() - d.getTime()) / DAY));

BOARDS.push(
  {
    key: "operations", group: "Logística", label: "Operaciones diarias", module: "inventory", permission: "inventory.read", snapshot: true,
    async compute(ctx) {
      const open = await ctx.db.transfer.findMany({ where: { AND: [{ status: { in: ["draft", "waiting", "ready"] } }, await transferScope(ctx)] }, include: { operationType: { select: { kind: true, name: true } } }, orderBy: { scheduledAt: "asc" } });
      const now = new Date();
      const late = open.filter((t) => t.scheduledAt < now);
      const by = (kind: string, xs = late) => xs.filter((t) => t.operationType.kind === kind);
      // Transferencias abiertas por día programado: 14 días atrás → 7 adelante (lo anterior se acumula en "Antes")
      const start = new Date(colombiaDayStart(now).getTime() - 14 * DAY);
      const days = Array.from({ length: 22 }, (_, i) => new Date(start.getTime() + i * DAY));
      const labels = ["Antes", ...days.map((d) => d.toLocaleDateString("es-CO", { day: "numeric", month: "short", timeZone: TZ }))];
      const slot = (t: (typeof open)[number]) => (t.scheduledAt < start ? 0 : Math.min(days.length, Math.floor((t.scheduledAt.getTime() - start.getTime()) / DAY) + 1));
      const kinds = ["RECEIPT", "DELIVERY", "INTERNAL"];
      const colors = [SERIES.primary, SERIES.secondary, "#1fa3a3"];
      const series = kinds.map((k, i) => {
        const values = labels.map(() => 0);
        for (const t of open.filter((x) => x.operationType.kind === k)) values[slot(t)]++;
        return { name: OP_LABEL[k], color: colors[i], values };
      });
      const row = (t: (typeof open)[number]) => ({ cells: [t.number, t.partnerName || t.origin || "—"], value: daysLate(t.scheduledAt), href: `/inventory/transfers/${t.id}` });
      return {
        kpis: [
          { label: "Entregas atrasadas", value: by("DELIVERY").length, format: "number", invert: true, hint: `de ${by("DELIVERY", open).length} entregas abiertas` },
          { label: "Recepciones atrasadas", value: by("RECEIPT").length, format: "number", invert: true, hint: `de ${by("RECEIPT", open).length} recepciones abiertas` },
          { label: "Internas atrasadas", value: by("INTERNAL").length, format: "number", invert: true, hint: `de ${by("INTERNAL", open).length} traslados abiertos` },
          { label: "Esperando existencias", value: open.filter((t) => t.status === "waiting").length, format: "number", invert: true, hint: "No se pueden despachar todavía" },
        ],
        chart: { title: "Transferencias abiertas por fecha programada", kind: "bar", labels, series, format: "number" },
        tables: [
          { title: "Recepciones atrasadas", columns: ["Transferencia", "Proveedor", "Días de atraso"], format: "number", rows: by("RECEIPT").sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime()).slice(0, 10).map(row) },
          { title: "Entregas atrasadas", columns: ["Transferencia", "Cliente", "Días de atraso"], format: "number", rows: by("DELIVERY").sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime()).slice(0, 10).map(row) },
        ],
      };
    },
  },
  {
    key: "warehouse", group: "Logística", label: "Métricas del almacén", module: "inventory", permission: "inventory.read", snapshot: true,
    async compute(ctx) {
      const [quants, goods] = await Promise.all([
        ctx.db.stockQuant.findMany({ where: { location: { kind: "INTERNAL" }, quantity: { not: 0 } }, include: { product: { select: { id: true, name: true, sku: true, cost: true, unit: true } }, location: { select: { name: true, warehouse: { select: { code: true, name: true } } } } } }),
        ctx.db.product.findMany({ where: { kind: "GOODS", active: true }, select: { id: true, name: true, stock: true, minStock: true, cost: true } }),
      ]);
      const hideCost = ctx.restricted("deny:costs");
      const positive = quants.filter((q) => n(q.quantity) > 0);
      const negative = quants.filter((q) => n(q.quantity) < 0).sort((a, b) => n(a.quantity) - n(b.quantity));
      const value = sum(positive, (q) => n(q.quantity) * n(q.product.cost));
      const byWh = topBy(positive, (q) => q.location.warehouse ? `${q.location.warehouse.code} · ${q.location.warehouse.name}` : q.location.name, (q) => (hideCost ? n(q.quantity) : n(q.quantity) * n(q.product.cost)), 12);
      const empty = goods.filter((p) => n(p.stock) <= 0);
      return {
        kpis: [
          { label: hideCost ? "Unidades en inventario" : "Valor del inventario", value: hideCost ? sum(positive, (q) => n(q.quantity)) : value, format: hideCost ? "number" : "money", hint: `${new Set(positive.map((q) => q.productId)).size} referencias con existencias` },
          { label: "Líneas con inventario negativo", value: negative.length, format: "number", invert: true, hint: negative.length ? "Se despachó sin existencias registradas: revisa recepciones o haz un ajuste" : "Sin negativos" },
          { label: "Productos sin existencias", value: empty.length, format: "number", invert: true, hint: `de ${goods.length} productos almacenables` },
          { label: "Bajo el mínimo", value: goods.filter((p) => n(p.minStock) > 0 && n(p.stock) < n(p.minStock)).length, format: "number", invert: true, hint: "Ver reabastecimiento" },
        ],
        chart: { title: hideCost ? "Unidades por almacén" : "Valor del inventario por almacén", kind: "bar", labels: byWh.map(([k]) => k), series: [{ name: hideCost ? "Unidades" : "Valor", color: SERIES.primary, values: byWh.map(([, v]) => v) }], format: hideCost ? "number" : "money" },
        tables: [
          { title: "Inventario negativo (corregir)", columns: ["Producto", "Ubicación", "Cantidad"], format: "number", rows: negative.slice(0, 12).map((q) => ({ cells: [`[${q.product.sku}] ${q.product.name}`, q.location.warehouse ? `${q.location.warehouse.code} / ${q.location.name}` : q.location.name], value: n(q.quantity), href: `/inventory?q=${encodeURIComponent(q.product.sku)}` })) },
          hideCost
            ? { title: "Mayor existencia", columns: ["Producto", "Ubicación", "Unidades"], format: "number", rows: [...positive].sort((a, b) => n(b.quantity) - n(a.quantity)).slice(0, 10).map((q) => ({ cells: [q.product.name, q.location.name], value: n(q.quantity) })) }
            : { title: "Mayor valor por ubicación", columns: ["Producto", "Ubicación", "Valor"], format: "money", rows: [...positive].sort((a, b) => n(b.quantity) * n(b.product.cost) - n(a.quantity) * n(a.product.cost)).slice(0, 10).map((q) => ({ cells: [q.product.name, q.location.name], value: n(q.quantity) * n(q.product.cost) })) },
        ],
      };
    },
  },
  {
    key: "channels", group: "Ventas", label: "Canales y pauta", module: "sales", permission: "sales.quotes.read",
    async compute(ctx, r) {
      const own = ownerScope(ctx, "sales"), ownPos = ctx.restricted("scope:own:sales"), ownAds = ctx.restricted("scope:own:campaigns") ? { campaign: { sellerId: ctx.user.id } } : {};
      const [orders, prevOrders, pos, prevPos, campaigns] = await Promise.all([
        ctx.db.salesOrder.findMany({ where: { ...own, createdAt: inRange(r.from, r.to), status: { not: "canceled" } }, select: { channel: true, subtotal: true, createdAt: true } }),
        ctx.db.salesOrder.findMany({ where: { ...own, createdAt: inRange(r.prevFrom, r.prevTo), status: { not: "canceled" } }, select: { subtotal: true } }),
        ctx.hasModule("pos") && !ownPos ? ctx.db.posOrder.findMany({ where: { createdAt: inRange(r.from, r.to) }, select: { subtotal: true, createdAt: true } }) : [],
        ctx.hasModule("pos") && !ownPos ? ctx.db.posOrder.findMany({ where: { createdAt: inRange(r.prevFrom, r.prevTo) }, select: { subtotal: true } }) : [],
        ctx.hasModule("campaigns") && ctx.can("campaigns.read") ? ctx.db.campaignDaily.findMany({ where: { fecha: wide(r.from, r.to), ...ownAds }, include: { campaign: { select: { platform: true, name: true } } } }).then((xs) => xs.filter((c) => within(c.fecha, r.from, r.to))) : [],
      ]);
      const sales = [...orders.map((o) => ({ channel: o.channel || "Sin canal", amount: n(o.subtotal), at: o.createdAt })), ...pos.map((o) => ({ channel: "Punto de venta", amount: n(o.subtotal), at: o.createdAt }))];
      const total = sum(sales, (x) => x.amount), prevTotal = sum(prevOrders, (o) => n(o.subtotal)) + sum(prevPos, (o) => n(o.subtotal));
      const byChannel = topBy(sales, (x) => x.channel, (x) => x.amount, 12);
      // Pauta: la inversión diaria está en USD → pesos con la TRM de cada día
      const { getUsdRates } = await import("@/lib/apps/trm");
      const rates = campaigns.length ? await getUsdRates(ctx.org.currency, [...new Set(campaigns.map((c) => c.fecha.toISOString().slice(0, 10)))]) : {};
      const spend = (c: (typeof campaigns)[number]) => c.presupuestoPublicidad * (rates[c.fecha.toISOString().slice(0, 10)] ?? 1);
      const platforms = new Map<string, { spend: number; sales: number }>();
      for (const c of campaigns) {
        const k = c.campaign.platform || "Otro";
        const p = platforms.get(k) ?? { spend: 0, sales: 0 };
        p.spend += spend(c); p.sales += c.ventaDelDia;
        platforms.set(k, p);
      }
      const adSpend = sum(campaigns, spend), adSales = sum(campaigns, (c) => c.ventaDelDia);
      const top = byChannel.slice(0, 5).map(([k]) => k);
      const palette = [SERIES.primary, SERIES.secondary, "#1fa3a3", "#e04f7a", "#7a8699"];
      const bs = buckets(r);
      const series = top.map((ch, i) => ({ name: ch, color: palette[i], values: bs.map((b) => sum(sales.filter((x) => x.channel === ch && within(x.at, b.from, b.to)), (x) => x.amount)) }));
      return {
        kpis: [
          { label: "Ventas sin IVA", value: total, prev: prevTotal, format: "money", hint: "Pedidos confirmados + punto de venta" },
          { period: true, label: "Canales con ventas", value: byChannel.filter(([k]) => k !== "Sin canal").length, format: "number", hint: byChannel.find(([k]) => k === "Sin canal") ? "Hay pedidos sin canal asignado" : undefined },
          { period: true, label: "Inversión en pauta", value: adSpend, format: "money", hint: `${new Set(campaigns.map((c) => c.campaignId)).size} campaña(s) con registro diario` },
          { period: true, label: "ROAS de la pauta", value: adSpend ? adSales / adSpend : 0, format: "number", hint: adSpend ? `Ventas atribuidas ${Math.round(adSales).toLocaleString("es-CO")} ÷ inversión` : "Sin inversión registrada" },
        ],
        chart: { title: "Ventas por canal", kind: "bar", labels: bs.map((b) => b.label), series, format: "money" },
        tables: [
          { title: "Ventas por canal", columns: ["Canal", "", "Ventas sin IVA"], format: "money", rows: byChannel.map(([k, v]) => ({ cells: [k, pctOf(v, total) ?? ""], value: v, href: `/sales/analysis?dim=channel` })) },
          { title: "Pauta por plataforma (ROAS)", columns: ["Plataforma", "Inversión", "ROAS"], format: "number", rows: [...platforms.entries()].sort((a, b) => b[1].spend - a[1].spend).map(([k, v]) => ({ cells: [k, Math.round(v.spend).toLocaleString("es-CO")], value: v.spend ? Math.round((v.sales / v.spend) * 10) / 10 : 0, href: "/campaigns/metrics" })) },
        ],
      };
    },
  },
  {
    key: "pos", group: "Ventas", label: "Punto de venta", module: "pos", permission: "pos.read",
    async compute(ctx, r) {
      const [orders, prev, sessions] = await Promise.all([
        ctx.db.posOrder.findMany({ where: { createdAt: inRange(r.from, r.to) }, include: { lines: { select: { productId: true, description: true, quantity: true, subtotal: true } }, session: { select: { register: { select: { name: true } } } } } }),
        ctx.db.posOrder.findMany({ where: { createdAt: inRange(r.prevFrom, r.prevTo) }, select: { total: true } }),
        ctx.db.posSession.findMany({ where: { status: "closed", closedAt: inRange(r.from, r.to) }, select: { closingCash: true, expectedCash: true } }),
      ]);
      const sales = orders.filter((o) => n(o.total) > 0), refunds = orders.filter((o) => n(o.total) < 0);
      const net = sum(orders, (o) => n(o.total)), prevNet = sum(prev, (o) => n(o.total));
      const b = bucketize(r, orders, (o) => o.createdAt, (o) => n(o.total));
      const lines = orders.flatMap((o) => o.lines).filter((l) => l.productId);
      const diff = sum(sessions, (s) => n(s.closingCash) - n(s.expectedCash));
      return {
        kpis: [
          { label: "Ventas netas", value: net, prev: prevNet, format: "money", hint: "Con IVA, descontando devoluciones" },
          { label: "Transacciones", value: sales.length, prev: prev.filter((o) => n(o.total) > 0).length, format: "number" },
          { period: true, label: "Ticket promedio", value: sales.length ? sum(sales, (o) => n(o.total)) / sales.length : 0, format: "money" },
          { period: true, label: "Diferencias de caja", value: diff, format: "money", invert: true, hint: `${sessions.length} turno(s) cerrados · ${refunds.length} devolución(es)` },
        ],
        chart: { title: "Ventas del punto de venta", kind: "bar", labels: b.labels, series: [{ name: "Ventas", color: SERIES.primary, values: b.values }], format: "money" },
        tables: [
          { title: "Productos más vendidos", columns: ["Producto", "", "Unidades"], format: "number", rows: topBy(lines, (l) => l.description, (l) => n(l.quantity), 10).map(([k, v]) => ({ cells: [k, ""], value: v })) },
          { title: "Ventas por caja", columns: ["Caja", "", "Ventas"], format: "money", rows: topBy(orders, (o) => o.session.register.name, (o) => n(o.total), 10).map(([k, v]) => ({ cells: [k, ""], value: v, href: "/pos/sessions" })) },
        ],
      };
    },
  },
  {
    key: "accounting", group: "Finanzas", label: "Contabilidad", module: "accounting", permission: "accounting.read",
    async compute(ctx, r) {
      const lines = await ctx.db.journalEntryLine.findMany({
        where: { entry: { organizationId: ctx.orgId, date: wide(r.prevFrom, r.to), sourceType: { not: "closing" } }, account: { type: { in: ["INCOME", "EXPENSE"] } } },
        select: { debit: true, credit: true, account: { select: { code: true, name: true, type: true } }, entry: { select: { date: true } } },
      });
      const inP = (l: (typeof lines)[number], from: Date, to: Date) => at(l.entry.date) >= from && at(l.entry.date) < to;
      const amt = (l: (typeof lines)[number]) => (l.account.type === "INCOME" ? n(l.credit) - n(l.debit) : n(l.debit) - n(l.credit));
      const cur = lines.filter((l) => inP(l, r.from, r.to)), prev = lines.filter((l) => inP(l, r.prevFrom, r.prevTo));
      const income = (xs: typeof lines) => sum(xs.filter((l) => l.account.type === "INCOME"), amt);
      const expense = (xs: typeof lines) => sum(xs.filter((l) => l.account.type === "EXPENSE"), amt);
      const cash = await ctx.db.journalEntryLine.aggregate({ where: { entry: { organizationId: ctx.orgId }, account: { code: { startsWith: "11" } } }, _sum: { debit: true, credit: true } });
      const bs = buckets(r);
      const inc = bs.map((b) => income(cur.filter((l) => inP(l, b.from, b.to))));
      const exp = bs.map((b) => expense(cur.filter((l) => inP(l, b.from, b.to))));
      const topExp = topBy(cur.filter((l) => l.account.type === "EXPENSE"), (l) => `${l.account.code} ${l.account.name}`, amt, 8);
      const topInc = topBy(cur.filter((l) => l.account.type === "INCOME"), (l) => `${l.account.code} ${l.account.name}`, amt, 8);
      // «Ocultar costos, márgenes y utilidad»: sin costos, gastos ni resultado
      const hideCost = ctx.restricted("deny:costs");
      return {
        kpis: [
          { label: "Ingresos", value: income(cur), prev: income(prev), format: "money" },
          ...(hideCost ? [] : [
            { label: "Costos y gastos", value: expense(cur), prev: expense(prev), format: "money" as const, invert: true },
            { label: "Resultado", value: income(cur) - expense(cur), prev: income(prev) - expense(prev), format: "money" as const, hint: "Ingresos − costos y gastos contabilizados" },
          ]),
          { label: "Caja y bancos", value: n(cash._sum.debit) - n(cash._sum.credit), format: "money", hint: "Saldo contable de las cuentas 11" },
        ],
        chart: { title: hideCost ? "Ingresos" : "Ingresos vs. costos y gastos", kind: "bar", labels: bs.map((b) => b.label), series: [{ name: "Ingresos", color: SERIES.primary, values: inc }, ...(hideCost ? [] : [{ name: "Costos y gastos", color: SERIES.secondary, values: exp }])], format: "money" },
        tables: [
          ...(hideCost ? [] : [{ title: "Principales gastos", columns: ["Cuenta", "", "Valor"], format: "money" as const, rows: topExp.map(([k, v]) => ({ cells: [k, ""], value: v, href: "/accounting/reports?r=pl" })) }]),
          { title: "Ingresos por cuenta", columns: ["Cuenta", "", "Valor"], format: "money", rows: topInc.map(([k, v]) => ({ cells: [k, ""], value: v, href: "/accounting/reports?r=pl" })) },
        ],
      };
    },
  },
  {
    key: "helpdesk", group: "Servicios", label: "Soporte al cliente", module: "helpdesk", permission: "helpdesk.read",
    async compute(ctx, r) {
      const [created, prevCreated, solved, prevSolved, open, members] = await Promise.all([
        ctx.db.helpdeskTicket.findMany({ where: { createdAt: inRange(r.from, r.to) }, select: { createdAt: true, priority: true } }),
        ctx.db.helpdeskTicket.count({ where: { createdAt: inRange(r.prevFrom, r.prevTo) } }),
        ctx.db.helpdeskTicket.findMany({ where: { stage: "solved", closedAt: inRange(r.from, r.to) }, select: { closedAt: true, createdAt: true, slaDeadline: true, rating: true } }),
        ctx.db.helpdeskTicket.count({ where: { stage: "solved", closedAt: inRange(r.prevFrom, r.prevTo) } }),
        ctx.db.helpdeskTicket.findMany({ where: { stage: { in: ["new", "in_progress", "waiting"] } }, select: { id: true, number: true, subject: true, assigneeId: true, slaDeadline: true } }),
        orgUsers(ctx),
      ]);
      const um = new Map(members.map((u) => [u.id, u.name]));
      const onTime = solved.filter((t) => !t.slaDeadline || t.closedAt! <= t.slaDeadline).length;
      const rated = solved.filter((t) => t.rating);
      const a = bucketize(r, created, (t) => t.createdAt, () => 1), b = bucketize(r, solved, (t) => t.closedAt!, () => 1);
      const overdue = open.filter((t) => t.slaDeadline && t.slaDeadline < new Date()).sort((x, y) => x.slaDeadline!.getTime() - y.slaDeadline!.getTime());
      return {
        kpis: [
          { label: "Tickets nuevos", value: created.length, prev: prevCreated, format: "number" },
          { label: "Resueltos", value: solved.length, prev: prevSolved, format: "number" },
          { period: true, label: "Resueltos a tiempo", value: solved.length ? (onTime / solved.length) * 100 : 0, format: "percent", hint: `${open.length} abiertos · ${overdue.length} vencidos` },
          { period: true, label: "Satisfacción", value: rated.length ? sum(rated, (t) => n(t.rating)) / rated.length : 0, format: "number", hint: `${rated.length} calificación(es) de 1 a 5` },
        ],
        chart: { title: "Tickets nuevos vs. resueltos", kind: "bar", labels: a.labels, series: [{ name: "Nuevos", color: SERIES.secondary, values: a.values }, { name: "Resueltos", color: SERIES.primary, values: b.values }], format: "number" },
        tables: [
          { title: "Abiertos por responsable", columns: ["Responsable", "", "Tickets"], format: "number", rows: topBy(open, (t) => um.get(t.assigneeId ?? "") ?? "Sin asignar", () => 1, 10).map(([k, v]) => ({ cells: [k, ""], value: v, href: "/helpdesk/tickets" })) },
          { title: "Vencidos (SLA)", columns: ["Ticket", "Asunto", "Días"], format: "number", rows: overdue.slice(0, 10).map((t) => ({ cells: [t.number, t.subject], value: daysLate(t.slaDeadline!), href: `/helpdesk/tickets/${t.id}` })) },
        ],
      };
    },
  },
);

export function availableBoards(ctx: OrgContext) {
  return BOARDS.filter((b) => ctx.hasModule(b.module) && ctx.can(b.permission));
}
