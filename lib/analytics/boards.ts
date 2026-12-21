import { AGING_BUCKETS, agingReport, isPastDue, overdueDays } from "@/lib/apps/aging";
import type { OrgContext } from "@/lib/core/context";
import { unitCosts } from "@/lib/apps/unit-cost";
import { getWorkflow } from "@/lib/core/workflow";
import { orgPeople as orgUsers } from "@/lib/core/members";
import { ownerScope } from "@/lib/core/scope";
import { getEntity } from "@/lib/core/entities";
import { invoiceScope, paymentScope, transferScope } from "@/lib/apps/crm";
import { ticketScope } from "@/lib/apps/helpdesk";
import {
  bucketize, buckets, civilBound, colombiaDayStart, DAY, foreignNote, inRange, INVENTORY_VALUE_HINT, INVENTORY_VALUE_LABEL, inventoryValue,
  invoiced, joinHints, n, openReceivableWhere, pctOf, SEQ, SERIES, serviceIds, soldWhere, sum, toCop, topBy, toReceive, TZ, wide, within,
  type Board, type BoardData, type Range,
} from "./shared";
import { managementBoard } from "./management";

export * from "./shared";

/**
 * Tableros por área (estilo BI): KPIs con variación vs. periodo anterior,
 * un gráfico principal y dos rankings. Cada tablero exige su app + permiso,
 * cada dato de otra app exige también esa app + su permiso de lectura,
 * y todo se calcula con ctx.db (solo datos de la organización activa), agregando en la base de datos.
 */

/** Vínculo a la ficha del producto solo para quien puede abrirla. */
const productLink = (ctx: OrgContext) => (id: string) => (ctx.hasModule("products") && ctx.can("products.read") ? `/products/${id}` : undefined);
const CLOSED_QUOTES = ["converted", "rejected", "canceled", "expired"];

// ─────────────────────────── Tableros ───────────────────────────

export const BOARDS: Board[] = [
  {
    key: "sales", group: "Ventas", label: "Ventas", module: "sales", permission: "sales.quotes.read",
    async compute(ctx, r) {
      const own = ownerScope(ctx, "sales");
      const sold = { ...own, ...soldWhere };
      const [quotes, converted, prevQuotes, openQuotes, orders, prevOrders, topOrders, users] = await Promise.all([
        ctx.db.quote.count({ where: { ...own, createdAt: inRange(r.from, r.to) } }),
        ctx.db.quote.count({ where: { ...own, createdAt: inRange(r.from, r.to), status: "converted" } }),
        ctx.db.quote.count({ where: { ...own, createdAt: inRange(r.prevFrom, r.prevTo) } }),
        ctx.db.quote.findMany({ where: { ...own, createdAt: inRange(r.from, r.to), status: { notIn: CLOSED_QUOTES }, currency: "COP" }, orderBy: { total: "desc" }, take: 8, select: { id: true, total: true, ownerId: true, customer: { select: { name: true } } } }),
        ctx.db.salesOrder.findMany({ where: { ...sold, createdAt: inRange(r.from, r.to) }, select: { total: true, subtotal: true, currency: true, createdAt: true } }),
        ctx.db.salesOrder.findMany({ where: { ...sold, createdAt: inRange(r.prevFrom, r.prevTo) }, select: { total: true, subtotal: true, currency: true } }),
        ctx.db.salesOrder.findMany({ where: { ...sold, createdAt: inRange(r.from, r.to), currency: "COP" }, orderBy: { total: "desc" }, take: 8, select: { id: true, total: true, ownerId: true, customer: { select: { name: true } } } }),
        orgUsers(ctx),
      ]);
      const um = new Map(users.map((u) => [u.id, u.name]));
      // Pedidos en otra moneda no tienen TRM guardada: no se suman a los pesos
      const cop = <T extends { currency: string }>(xs: T[]) => xs.filter((o) => toCop(1, o.currency) !== null);
      const cur = cop(orders), prev = cop(prevOrders);
      const rev = sum(cur, (o) => n(o.total)), prevRev = sum(prev, (o) => n(o.total));
      const b = bucketize(r, cur, (o) => o.createdAt, (o) => n(o.total));
      const foreign = foreignNote(orders.length - cur.length, "pedido", "pedidos");
      return {
        kpis: [
          { label: "Cotizaciones", value: quotes, prev: prevQuotes, format: "number", hint: `${converted} convertidas en pedido` },
          { label: "Pedidos", value: orders.length, prev: prevOrders.length, format: "number", hint: "Confirmados; no cuenta los que esperan aprobación" },
          { label: "Pedidos (con IVA)", value: rev, prev: prevRev, format: "money", hint: joinHints("Total de los pedidos confirmados", foreign) },
          { label: "Ventas sin IVA", value: sum(cur, (o) => n(o.subtotal)), prev: sum(prev, (o) => n(o.subtotal)), format: "money", hint: "Pedidos confirmados antes de IVA" },
          { label: "Pedido promedio", value: cur.length ? rev / cur.length : 0, prev: prev.length ? prevRev / prev.length : 0, format: "money", hint: "Pedidos (con IVA) ÷ número de pedidos" },
        ],
        chart: { title: r.granularity === "week" ? "Pedidos por semana (con IVA)" : "Pedidos por mes (con IVA)", kind: "area", labels: b.labels, series: [{ name: "Pedidos (con IVA)", color: SERIES.primary, values: b.values }], format: "money" },
        tables: [
          { title: "Mejores cotizaciones abiertas", columns: ["Cliente", "Vendedor", "Total"], format: "money",
            rows: openQuotes.map((q) => ({ cells: [q.customer.name, um.get(q.ownerId ?? "") ?? "—"], value: n(q.total), href: `/sales/quotes/${q.id}` })) },
          { title: "Pedidos de venta principales", columns: ["Cliente", "Vendedor", "Con IVA"], format: "money",
            rows: topOrders.map((o) => ({ cells: [o.customer.name, um.get(o.ownerId ?? "") ?? "—"], value: n(o.total), href: `/sales/orders/${o.id}` })) },
        ],
      };
    },
  },
  {
    key: "products", group: "Ventas", label: "Productos", module: "sales", permission: "sales.quotes.read",
    async compute(ctx, r) {
      const own = ownerScope(ctx, "sales");
      const orderIn = (from: Date, to: Date) => ({ ...own, organizationId: ctx.orgId, createdAt: inRange(from, to), ...soldWhere });
      const group = (from: Date, to: Date) => ctx.db.salesOrderLine.groupBy({ by: ["productId", "kind"], where: { order: { ...orderIn(from, to), currency: "COP" } }, _sum: { quantity: true, total: true } });
      const [lines, prevLines, foreign] = await Promise.all([
        group(r.from, r.to), group(r.prevFrom, r.prevTo),
        ctx.db.salesOrder.count({ where: { ...own, createdAt: inRange(r.from, r.to), ...soldWhere, currency: { not: "COP" } } }),
      ]);
      const ids = [...new Set([...lines, ...prevLines].map((l) => l.productId).filter((x): x is string => !!x))];
      const products = ids.length ? await ctx.db.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, category: true, unit: true, cost: true, kind: true } }) : [];
      const pm = new Map(products.map((p) => [p.id, p]));
      const costs = await unitCosts(ctx.db, products); // combos: costo de sus componentes, como en Finanzas y Ventas
      type G = (typeof lines)[number];
      // Solo líneas de producto: descuentos, secciones y notas no son unidades ni referencias vendidas
      const sold = (ls: G[]) => ls.filter((l) => l.productId && (!l.kind || l.kind === "PRODUCT"));
      const link = productLink(ctx);
      const qty = (l: G) => n(l._sum.quantity), tot = (l: G) => n(l._sum.total);
      const margin = (ls: G[]) => sum(ls, (l) => tot(l) - qty(l) * (costs.get(l.productId ?? "") ?? 0));
      const byCat = topBy(lines, (l) => pm.get(l.productId ?? "")?.category ?? "Otros", tot, 8);
      const top = topBy(sold(lines), (l) => l.productId!, tot, 8);
      const units = topBy(sold(lines), (l) => l.productId!, qty, 8);
      return {
        kpis: [
          { label: "Unidades vendidas", value: sum(sold(lines), qty), prev: sum(sold(prevLines), qty), format: "number" },
          { label: "Referencias vendidas", value: new Set(sold(lines).map((l) => l.productId)).size, prev: new Set(sold(prevLines).map((l) => l.productId)).size, format: "number" },
          { label: "Ventas sin IVA", value: sum(lines, tot), prev: sum(prevLines, tot), format: "money", hint: joinHints("Pedidos confirmados, con descuentos", foreignNote(foreign, "pedido", "pedidos")) },
          ...(ctx.restricted("deny:costs") ? [] : [{ label: "Margen bruto", value: margin(lines), prev: margin(prevLines), format: "money" as const, hint: "Ventas sin IVA menos el costo actual" }]),
        ],
        chart: { title: "Ventas sin IVA por categoría", kind: "bar", labels: byCat.map(([k]) => k), series: [{ name: "Ventas sin IVA", color: SERIES.primary, values: byCat.map(([, v]) => v) }], format: "money" },
        tables: [
          { title: "Productos con más ventas", columns: ["Producto", "Categoría", "Sin IVA"], format: "money", rows: top.map(([id, v]) => ({ cells: [pm.get(id)?.name ?? "—", pm.get(id)?.category ?? "—"], value: v, href: link(id) })) },
          { title: "Productos con más unidades", columns: ["Producto", "Unidad", "Cantidad"], format: "number", rows: units.map(([id, v]) => ({ cells: [pm.get(id)?.name ?? "—", pm.get(id)?.unit ?? ""], value: v, href: link(id) })) },
        ],
      };
    },
  },
  {
    key: "crm", group: "CRM", label: "Oportunidades", module: "crm", permission: "crm.opportunities.read",
    async compute(ctx, r) {
      // Vendedor con «solo lo suyo» (scope:own:sales): solo sus oportunidades, como en el CRM
      const own = ownerScope(ctx, "sales");
      const openWhere = { ...own, status: { notIn: ["won", "lost"] } };
      const [byStage, bySellerG, top, created, prevCreated, wf, users, closings] = await Promise.all([
        ctx.db.opportunity.groupBy({ by: ["status"], where: openWhere, _sum: { amount: true }, _count: { _all: true } }),
        ctx.db.opportunity.groupBy({ by: ["ownerId"], where: openWhere, _sum: { amount: true } }),
        ctx.db.opportunity.findMany({ where: openWhere, orderBy: { amount: "desc" }, take: 8, select: { id: true, title: true, amount: true, customer: { select: { name: true } } } }),
        ctx.db.opportunity.count({ where: { ...own, createdAt: inRange(r.from, r.to) } }),
        ctx.db.opportunity.count({ where: { ...own, createdAt: inRange(r.prevFrom, r.prevTo) } }),
        getWorkflow(ctx.db, "opportunity"), orgUsers(ctx),
        ctx.db.domainEvent.findMany({ where: { type: { in: ["OpportunityWon", "OpportunityLost"] }, createdAt: { gte: r.prevFrom } }, orderBy: { createdAt: "asc" }, select: { entityId: true, createdAt: true } }),
      ]);
      const closedAt = new Map(closings.map((e) => [e.entityId, e.createdAt]));
      const closedOpps = await ctx.db.opportunity.findMany({
        where: { ...own, status: { in: ["won", "lost"] }, OR: [{ id: { in: [...closedAt.keys()] } }, { lastActivityAt: { gte: r.prevFrom } }] },
        select: { id: true, status: true, amount: true, lastActivityAt: true },
      });
      const um = new Map(users.map((u) => [u.id, u.name]));
      const closed = (status: string, from: Date, to: Date) => closedOpps.filter((o) => { const d = closedAt.get(o.id) ?? o.lastActivityAt; return o.status === status && d >= from && d < to; });
      const won = closed("won", r.from, r.to), lost = closed("lost", r.from, r.to), prevWon = closed("won", r.prevFrom, r.prevTo), prevLost = closed("lost", r.prevFrom, r.prevTo);
      const rate = (w: number, l: number) => (w + l ? (w / (w + l)) * 100 : 0);
      const states = (wf?.states ?? []).filter((s) => !["won", "lost"].includes(s.key));
      const openCount = sum(byStage, (g) => g._count._all), pipeline = sum(byStage, (g) => n(g._sum.amount));
      const bySeller = topBy(bySellerG, (g) => um.get(g.ownerId ?? "") ?? "Sin asignar", (g) => n(g._sum.amount), 8);
      return {
        kpis: [
          { label: "Oportunidades nuevas", value: created, prev: prevCreated, format: "number" },
          { label: "Pipeline abierto", value: pipeline, format: "money", hint: `${openCount} oportunidades abiertas` },
          { label: "Ganadas", value: sum(won, (o) => n(o.amount)), prev: sum(prevWon, (o) => n(o.amount)), format: "money", hint: `${won.length} oportunidades` },
          { label: "Tasa de cierre", value: rate(won.length, lost.length), prev: rate(prevWon.length, prevLost.length), format: "percent", hint: `${won.length} ganadas de ${won.length + lost.length} cerradas` },
        ],
        chart: { title: "Pipeline por etapa", kind: "bar", labels: states.map((s) => s.label), series: [{ name: "Valor", color: SERIES.primary, values: states.map((s) => n(byStage.find((g) => g.status === s.key)?._sum.amount)) }], format: "money" },
        tables: [
          { title: "Oportunidades principales", columns: ["Oportunidad", "Cliente", "Valor"], format: "money", rows: top.map((o) => ({ cells: [o.title, o.customer?.name ?? "—"], value: n(o.amount), href: getEntity("opportunity").path(o.id) })) },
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
      // Facturas traídas de Odoo llegan con fecha de calendario (medianoche UTC): consulta amplia y filtro por día de Colombia
      const invIn = (from: Date, to: Date) => ctx.db.invoice.findMany({ where: { AND: [{ issuedAt: wide(from, to), status: { not: "void" } }, scope] }, select: { type: true, total: true, issuedAt: true } }).then((xs) => xs.filter((i) => within(i.issuedAt, from, to)));
      const [invs, prevInvs, pays, prevPays, open] = await Promise.all([
        invIn(r.from, r.to), invIn(r.prevFrom, r.prevTo),
        ctx.db.payment.findMany({ where: { AND: [{ direction: "INBOUND", date: wide(r.from, r.to) }, payScope] }, select: { amount: true, date: true } }).then((xs) => xs.filter((p) => within(p.date, r.from, r.to))),
        ctx.db.payment.findMany({ where: { AND: [{ direction: "INBOUND", date: wide(r.prevFrom, r.prevTo) }, payScope] }, select: { amount: true, date: true } }).then((xs) => xs.filter((p) => within(p.date, r.prevFrom, r.prevTo))),
        ctx.db.invoice.findMany({ where: { AND: [openReceivableWhere, scope] }, select: { id: true, number: true, balance: true, dueDate: true, customer: { select: { name: true } } } }),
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
          { title: "Facturas vencidas", columns: ["Factura", "Cliente", "Saldo"], format: "money", rows: [...overdue].sort((a, b) => n(b.balance) - n(a.balance)).slice(0, 8).map((i) => ({ cells: [`${i.number} · ${overdueDays(i.dueDate, now)} d`, i.customer.name], value: n(i.balance), href: `/invoicing/${i.id}` })) },
        ],
      };
    },
  },
  {
    key: "receivables", group: "Finanzas", label: "Cartera por edades", module: "invoicing", permission: "invoicing.read", snapshot: true,
    async compute(ctx) {
      const now = new Date();
      // Mismo cálculo que el informe de cartera de Facturación y «Cartera vencida» (días de calendario en Colombia)
      const [{ rows, totals }, soon] = await Promise.all([
        agingReport(ctx, "customers", now),
        invoiceScope(ctx).then((scope) => ctx.db.invoice.findMany({
          where: { AND: [openReceivableWhere, { dueDate: { gte: new Date(now.getTime() - 2 * DAY), lt: new Date(now.getTime() + 31 * DAY) } }, scope] },
          orderBy: { dueDate: "asc" }, select: { id: true, number: true, balance: true, dueDate: true, customer: { select: { name: true } } },
        })),
      ]);
      const upcoming = soon.filter((i) => { const d = overdueDays(i.dueDate, now); return d <= 0 && d > -30; }).slice(0, 8);
      const late = rows.filter((x) => x.overdue > 0);
      return {
        kpis: [
          { label: "Cartera total", value: totals.total, format: "money", hint: `${totals.docs} facturas abiertas` },
          { label: "Vencida", value: totals.overdue, format: "money", invert: true, hint: `${late.length} cliente(s) con saldo vencido` },
          { label: "% vencida", value: totals.total ? (totals.overdue / totals.total) * 100 : 0, format: "percent", invert: true, hint: "Vencida ÷ cartera total" },
          { label: "Más de 90 días", value: totals.older, format: "money", invert: true, hint: "Riesgo alto de no pago" },
        ],
        chart: { title: "Cartera por días de vencimiento", kind: "bar", labels: AGING_BUCKETS.map((b) => b.label), series: [{ name: "Saldo", color: SERIES.primary, colors: SEQ, values: AGING_BUCKETS.map((b) => totals[b.key]) }], format: "money" },
        tables: [
          { title: "Clientes con cartera vencida", columns: ["Cliente", "", "Vencido"], format: "money", rows: late.sort((a, b) => b.overdue - a.overdue).slice(0, 8).map((x) => ({ cells: [x.name, ""], value: x.overdue })) },
          { title: "Facturas por vencer (próximos 30 días)", columns: ["Factura", "Cliente", "Saldo"], format: "money", rows: upcoming.map((i) => ({ cells: [i.number, i.customer.name], value: n(i.balance), href: `/invoicing/${i.id}` })) },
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
        ctx.db.purchaseOrder.findMany({ where: { ...confirmed, createdAt: inRange(r.from, r.to) }, select: { id: true, total: true, currency: true, exchangeRate: true, createdAt: true, confirmedAt: true, expectedAt: true, receiptStatus: true, supplier: { select: { name: true } }, lines: { select: { quantity: true, receivedQty: true } } } }),
        ctx.db.purchaseOrder.findMany({ where: { ...confirmed, createdAt: inRange(r.prevFrom, r.prevTo) }, select: { total: true, currency: true, exchangeRate: true } }),
        ctx.db.purchaseOrder.findMany({ where: { status: "purchase", receiptStatus: { not: "full" } }, select: { id: true, number: true, currency: true, exchangeRate: true, supplier: { select: { name: true } }, lines: { select: { productId: true, quantity: true, receivedQty: true, unitPrice: true, taxRate: true } } } }),
        showBills ? ctx.db.bill.aggregate({ where: { status: "posted" }, _sum: { balance: true }, _count: { _all: true } }) : null, serviceIds(ctx),
      ]);
      // Órdenes en dólares u otra moneda: a pesos con su TRM; sin TRM no se suman
      const cop = (p: { total: unknown; currency: string; exchangeRate: unknown }) => toCop(p.total, p.currency, p.exchangeRate);
      const priced = pos.filter((p) => cop(p) !== null), prevPriced = prevPos.filter((p) => cop(p) !== null);
      const b = bucketize(r, hideCost ? pos : priced, (p) => p.createdAt, (p) => (hideCost ? 1 : cop(p)!));
      const unitsLeft = (ls: (typeof pending)[number]["lines"]) => sum(ls.filter((l) => l.productId && !services.has(l.productId)), (l) => Math.max(0, n(l.quantity) - n(l.receivedQty)));
      const waitingAll = pending.map((p) => ({ id: p.id, number: p.number, supplier: p.supplier.name, value: hideCost ? unitsLeft(p.lines) : toCop(toReceive(p.lines, services), p.currency, p.exchangeRate) }));
      const waiting = waitingAll.filter((p): p is typeof p & { value: number } => p.value !== null && p.value > 0).sort((a, b) => b.value - a.value);
      const pendingForeign = waitingAll.filter((p) => p.value === null).length;
      const bySupplier = topBy(hideCost ? pos : priced, (p) => p.supplier.name, (p) => (hideCost ? 1 : cop(p)!), 8);
      // Entregas a tiempo y días para recibir: última recepción validada de cada orden
      const receipts = pos.length ? await ctx.db.transfer.findMany({ where: { sourceType: "purchase_order", sourceId: { in: pos.map((p) => p.id) }, status: "done" }, select: { sourceId: true, doneAt: true } }) : [];
      const lastReceipt = new Map<string, Date>();
      for (const t of receipts) if (t.doneAt && (!lastReceipt.get(t.sourceId!) || t.doneAt > lastReceipt.get(t.sourceId!)!)) lastReceipt.set(t.sourceId!, t.doneAt);
      const withReceipt = pos.filter((p) => p.receiptStatus === "full" && lastReceipt.has(p.id));
      const timed = withReceipt.filter((p) => p.expectedAt);
      const onTime = timed.filter((p) => lastReceipt.get(p.id)!.getTime() <= p.expectedAt!.getTime() + DAY).length;
      const daysToReceive = withReceipt.length ? sum(withReceipt, (p) => (lastReceipt.get(p.id)!.getTime() - (p.confirmedAt ?? p.createdAt).getTime()) / DAY) / withReceipt.length : 0;
      const confirmedPos = pos.filter((p) => p.confirmedAt);
      const daysToConfirm = confirmedPos.length ? sum(confirmedPos, (p) => (p.confirmedAt!.getTime() - p.createdAt.getTime()) / DAY) / confirmedPos.length : 0;
      const ordered = sum(pos.flatMap((p) => p.lines), (l) => n(l.quantity)), received = sum(pos.flatMap((p) => p.lines), (l) => Math.min(n(l.receivedQty), n(l.quantity)));
      return {
        kpis: [
          { label: "Órdenes confirmadas", value: pos.length, prev: prevPos.length, format: "number" },
          ...(hideCost ? [] : [{ label: "Total comprado", value: sum(priced, (p) => cop(p)!), prev: sum(prevPriced, (p) => cop(p)!), format: "money" as const, hint: joinHints("Con IVA, en pesos", foreignNote(pos.length - priced.length, "orden", "órdenes")) }]),
          { label: hideCost ? "Unidades por recibir" : "Por recibir", value: sum(waiting, (p) => p.value), format: hideCost ? "number" as const : "money" as const, hint: joinHints(`${waiting.length} órdenes con mercancía pendiente`, hideCost ? undefined : foreignNote(pendingForeign, "orden", "órdenes")) },
          ...(showBills && bills ? [{ label: "Cuentas por pagar", value: n(bills._sum.balance), format: "money" as const, hint: `${bills._count._all} facturas de proveedor` }] : []),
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
      const bs = buckets(r);
      // Entradas y salidas por cubeta, sumadas en la base de datos
      const flow = (from: Date, to: Date) => ctx.db.stockMovement.groupBy({ by: ["type"], where: { createdAt: inRange(from, to) }, _sum: { quantity: true }, _count: { _all: true } });
      const [stock, withMin, perBucket, prevMoves, pendingT] = await Promise.all([
        inventoryValue(ctx),
        ctx.db.product.findMany({ where: { kind: "GOODS", active: true, minStock: { gt: 0 } }, select: { id: true, name: true, stock: true, minStock: true } }),
        Promise.all(bs.map((b) => flow(b.from, b.to))),
        ctx.db.stockMovement.count({ where: { createdAt: inRange(r.prevFrom, r.prevTo) } }),
        transferScope(ctx).then((scope) => ctx.db.transfer.groupBy({ by: ["status"], where: { AND: [{ status: { in: ["ready", "waiting"] } }, scope] }, _count: { _all: true } })),
      ]);
      const hideCost = ctx.restricted("deny:costs");
      const link = productLink(ctx);
      const low = withMin.filter((p) => n(p.stock) < n(p.minStock));
      const of = (g: (typeof perBucket)[number], types: string[]) => sum(g.filter((x) => types.includes(x.type)), (x) => n(x._sum.quantity));
      const moves = sum(perBucket.flat(), (x) => x._count._all);
      const worth = (p: { qty: number; value: number }) => (hideCost ? p.qty : p.value);
      const byValue = [...stock.byProduct.entries()].sort((a, b) => worth(b[1]) - worth(a[1])).slice(0, 8);
      const pendingCount = sum(pendingT, (g) => g._count._all);
      return {
        kpis: [
          { label: hideCost ? "Unidades en inventario" : INVENTORY_VALUE_LABEL, value: hideCost ? stock.units : stock.value, format: hideCost ? "number" : "money", hint: hideCost ? `${stock.refs} referencias con existencias` : INVENTORY_VALUE_HINT(stock.refs) },
          { label: "Movimientos", value: moves, prev: prevMoves, format: "number", hint: "Líneas de stock movidas" },
          { label: "Transferencias pendientes", value: pendingCount, format: "number", hint: `${n(pendingT.find((g) => g.status === "waiting")?._count._all)} esperando existencias` },
          { label: "Productos bajo mínimo", value: low.length, format: "number", invert: true, hint: `de ${withMin.length} con mínimo definido` },
        ],
        chart: { title: "Entradas vs. salidas (unidades)", kind: "bar", labels: bs.map((b) => b.label), series: [{ name: "Entradas", color: SERIES.primary, values: perBucket.map((g) => of(g, ["IN", "PRODUCE"])) }, { name: "Salidas", color: SERIES.secondary, values: perBucket.map((g) => of(g, ["OUT", "CONSUME"])) }], format: "number" },
        tables: [
          { title: hideCost ? "Mayor existencia" : "Mayor valor en inventario", columns: ["Producto", hideCost ? "Unidad" : "Existencia", hideCost ? "Unidades" : "Valor"], format: hideCost ? "number" : "money", rows: byValue.map(([id, p]) => ({ cells: [p.name, hideCost ? p.unit : `${p.qty.toLocaleString("es-CO")} ${p.unit}`], value: worth(p), href: link(id) })) },
          { title: "Bajo el mínimo", columns: ["Producto", "Mínimo", "Existencia"], format: "number", rows: low.sort((a, b) => n(a.stock) / n(a.minStock) - n(b.stock) / n(b.minStock)).slice(0, 15).map((p) => ({ cells: [p.name, n(p.minStock).toLocaleString("es-CO")], value: n(p.stock), href: "/inventory/replenishment" })) },
        ],
      };
    },
  },
  {
    key: "manufacturing", group: "Producción", label: "Manufactura", module: "manufacturing", permission: "manufacturing.read",
    async compute(ctx, r) {
      const [done, prevDone, open] = await Promise.all([
        ctx.db.productionOrder.findMany({ where: { status: "done", doneAt: inRange(r.from, r.to) }, select: { productId: true, producedQty: true, doneAt: true } }),
        ctx.db.productionOrder.aggregate({ where: { status: "done", doneAt: inRange(r.prevFrom, r.prevTo) }, _sum: { producedQty: true }, _count: { _all: true } }),
        ctx.db.productionOrder.findMany({ where: { status: { in: ["draft", "confirmed", "in_progress"] } }, select: { id: true, number: true, productId: true, status: true, scheduledAt: true, quantity: true, producedQty: true } }),
      ]);
      const ids = [...new Set([...done, ...open].map((o) => o.productId))];
      const pm = new Map((ids.length ? await ctx.db.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : []).map((p) => [p.id, p.name]));
      const late = open.filter((o) => o.status !== "draft" && o.scheduledAt.getTime() < Date.now() - DAY);
      const b = bucketize(r, done, (o) => o.doneAt!, (o) => n(o.producedQty));
      const top = topBy(done, (o) => pm.get(o.productId) ?? "—", (o) => n(o.producedQty), 8);
      return {
        kpis: [
          { label: "Órdenes terminadas", value: done.length, prev: prevDone._count._all, format: "number" },
          { label: "Unidades producidas", value: sum(done, (o) => n(o.producedQty)), prev: n(prevDone._sum.producedQty), format: "number" },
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
      const [created, prev, byStatus, bySev, bySupG, recent, suppliers] = await Promise.all([
        ctx.db.nonconformity.count({ where: { createdAt: inRange(r.from, r.to) } }),
        ctx.db.nonconformity.count({ where: { createdAt: inRange(r.prevFrom, r.prevTo) } }),
        ctx.db.nonconformity.groupBy({ by: ["status"], _count: { _all: true } }),
        ctx.db.nonconformity.groupBy({ by: ["severity"], _count: { _all: true } }),
        ctx.db.nonconformity.groupBy({ by: ["supplierId"], where: { supplierId: { not: null } }, _count: { _all: true } }),
        ctx.db.nonconformity.findMany({ orderBy: { createdAt: "desc" }, take: 8, select: { code: true, title: true, createdAt: true } }),
        ctx.db.supplier.count(),
      ]);
      const topSup = [...bySupG].sort((a, b) => b._count._all - a._count._all).slice(0, 8);
      const names = new Map((topSup.length ? await ctx.db.supplier.findMany({ where: { id: { in: topSup.map((g) => g.supplierId!) } }, select: { id: true, name: true } }) : []).map((s) => [s.id, s.name]));
      const total = sum(byStatus, (g) => g._count._all);
      const sevCount = (s: string) => n(bySev.find((g) => g.severity === s)?._count._all);
      const grave = sevCount("HIGH") + sevCount("CRITICAL");
      const sev = ["CRITICAL", "HIGH", "MEDIUM", "LOW"], sevL: Record<string, string> = { CRITICAL: "Crítica", HIGH: "Alta", MEDIUM: "Media", LOW: "Baja" };
      return {
        kpis: [
          { label: "No conformidades nuevas", value: created, prev, format: "number", invert: true, hint: "Registradas en el periodo" },
          { label: "Abiertas", value: n(byStatus.find((g) => g.status === "open")?._count._all), format: "number", invert: true, hint: `de ${total} registradas` },
          { label: "Graves (alta/crítica)", value: grave, format: "number", invert: true, hint: pctOf(grave, total) },
          { label: "Proveedores afectados", value: bySupG.length, format: "number", hint: `de ${suppliers} proveedores` },
        ],
        chart: { title: "No conformidades por severidad", kind: "bar", labels: sev.map((s) => sevL[s]), series: [{ name: "Cantidad", color: SERIES.primary, colors: [SEQ[4], SEQ[3], SEQ[2], SEQ[0]], values: sev.map(sevCount) }], format: "number" },
        tables: [
          { title: "Proveedores con más no conformidades", columns: ["Proveedor", "", "Cantidad"], format: "number", rows: topSup.map((g) => ({ cells: [names.get(g.supplierId!) ?? "—", ""], value: g._count._all })) },
          { title: "Recientes", columns: ["Código", "Descripción", "Días"], format: "number", rows: recent.map((x) => ({ cells: [x.code, x.title], value: Math.floor((Date.now() - x.createdAt.getTime()) / DAY), href: "/quality/nc" })) },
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
      const open = await ctx.db.transfer.findMany({ where: { AND: [{ status: { in: ["draft", "waiting", "ready"] } }, await transferScope(ctx)] }, select: { id: true, number: true, status: true, scheduledAt: true, partnerName: true, origin: true, operationType: { select: { kind: true, name: true } } }, orderBy: { scheduledAt: "asc" } });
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
      const [stock, negative, goods] = await Promise.all([
        inventoryValue(ctx),
        ctx.db.stockQuant.findMany({ where: { location: { kind: "INTERNAL" }, quantity: { lt: 0 } }, orderBy: { quantity: "asc" }, take: 200, select: { quantity: true, product: { select: { name: true, sku: true } }, location: { select: { name: true, warehouse: { select: { code: true } } } } } }),
        ctx.db.product.findMany({ where: { kind: "GOODS", active: true }, select: { stock: true, minStock: true } }),
      ]);
      const hideCost = ctx.restricted("deny:costs");
      const byWh = topBy(stock.rows, (q) => q.warehouse, (q) => (hideCost ? q.qty : q.value), 12);
      const empty = goods.filter((p) => n(p.stock) <= 0);
      return {
        kpis: [
          { label: hideCost ? "Unidades en inventario" : INVENTORY_VALUE_LABEL, value: hideCost ? stock.units : stock.value, format: hideCost ? "number" : "money", hint: hideCost ? `${stock.refs} referencias con existencias` : INVENTORY_VALUE_HINT(stock.refs) },
          { label: "Líneas con inventario negativo", value: negative.length, format: "number", invert: true, hint: negative.length ? "Se despachó sin existencias registradas: revisa recepciones o haz un ajuste" : "Sin negativos" },
          { label: "Productos sin existencias", value: empty.length, format: "number", invert: true, hint: `de ${goods.length} productos almacenables` },
          { label: "Bajo el mínimo", value: goods.filter((p) => n(p.minStock) > 0 && n(p.stock) < n(p.minStock)).length, format: "number", invert: true, hint: "Ver reabastecimiento" },
        ],
        chart: { title: hideCost ? "Unidades por almacén" : "Valor del inventario por almacén", kind: "bar", labels: byWh.map(([k]) => k), series: [{ name: hideCost ? "Unidades" : "Valor", color: SERIES.primary, values: byWh.map(([, v]) => v) }], format: hideCost ? "number" : "money" },
        tables: [
          { title: "Inventario negativo (corregir)", columns: ["Producto", "Ubicación", "Cantidad"], format: "number", rows: negative.slice(0, 12).map((q) => ({ cells: [`[${q.product.sku}] ${q.product.name}`, q.location.warehouse ? `${q.location.warehouse.code} / ${q.location.name}` : q.location.name], value: n(q.quantity), href: `/inventory?q=${encodeURIComponent(q.product.sku)}` })) },
          hideCost
            ? { title: "Mayor existencia", columns: ["Producto", "Ubicación", "Unidades"], format: "number", rows: [...stock.rows].sort((a, b) => b.qty - a.qty).slice(0, 10).map((q) => ({ cells: [q.product, q.location], value: q.qty })) }
            : { title: "Mayor valor por ubicación", columns: ["Producto", "Ubicación", "Valor"], format: "money", rows: [...stock.rows].sort((a, b) => b.value - a.value).slice(0, 10).map((q) => ({ cells: [q.product, q.location], value: q.value })) },
        ],
      };
    },
  },
  {
    key: "channels", group: "Ventas", label: "Canales y pauta", module: "sales", permission: "sales.quotes.read",
    async compute(ctx, r) {
      const own = ownerScope(ctx, "sales"), ownAds = ctx.restricted("scope:own:campaigns") ? { campaign: { sellerId: ctx.user.id } } : {};
      // Punto de venta: su app activa, su permiso de lectura y sin «solo lo suyo» en ventas (la caja no tiene vendedor)
      const withPos = ctx.hasModule("pos") && ctx.can("pos.read") && !ctx.restricted("scope:own:sales");
      const withAds = ctx.hasModule("campaigns") && ctx.can("campaigns.read");
      const sold = { ...own, ...soldWhere, currency: "COP" };
      const [orders, prevOrders, foreign, pos, prevPos, campaigns] = await Promise.all([
        ctx.db.salesOrder.findMany({ where: { ...sold, createdAt: inRange(r.from, r.to) }, select: { channel: true, subtotal: true, createdAt: true } }),
        ctx.db.salesOrder.aggregate({ where: { ...sold, createdAt: inRange(r.prevFrom, r.prevTo) }, _sum: { subtotal: true } }),
        ctx.db.salesOrder.count({ where: { ...own, ...soldWhere, currency: { not: "COP" }, createdAt: inRange(r.from, r.to) } }),
        withPos ? ctx.db.posOrder.findMany({ where: { createdAt: inRange(r.from, r.to) }, select: { subtotal: true, createdAt: true } }) : [],
        withPos ? ctx.db.posOrder.aggregate({ where: { createdAt: inRange(r.prevFrom, r.prevTo) }, _sum: { subtotal: true } }) : null,
        withAds ? ctx.db.campaignDaily.findMany({ where: { fecha: wide(r.from, r.to), ...ownAds }, select: { fecha: true, campaignId: true, presupuestoPublicidad: true, ventaDelDia: true, campaign: { select: { platform: true } } } }).then((xs) => xs.filter((c) => within(c.fecha, r.from, r.to))) : [],
      ]);
      const sales = [...orders.map((o) => ({ channel: o.channel || "Sin canal", amount: n(o.subtotal), at: o.createdAt })), ...pos.map((o) => ({ channel: "Punto de venta", amount: n(o.subtotal), at: o.createdAt }))];
      const total = sum(sales, (x) => x.amount), prevTotal = n(prevOrders._sum.subtotal) + n(prevPos?._sum.subtotal);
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
          { label: "Ventas sin IVA", value: total, prev: prevTotal, format: "money", hint: joinHints(withPos ? "Pedidos confirmados + punto de venta" : "Pedidos confirmados", foreignNote(foreign, "pedido", "pedidos")) },
          { period: true, label: "Canales con ventas", value: byChannel.filter(([k]) => k !== "Sin canal").length, format: "number", hint: byChannel.find(([k]) => k === "Sin canal") ? "Hay pedidos sin canal asignado" : undefined },
          ...(withAds ? [
            { period: true, label: "Inversión en pauta", value: adSpend, format: "money" as const, hint: `${new Set(campaigns.map((c) => c.campaignId)).size} campaña(s) con registro diario` },
            { period: true, label: "ROAS de la pauta", value: adSpend ? adSales / adSpend : 0, format: "number" as const, hint: adSpend ? `Ventas atribuidas ${Math.round(adSales).toLocaleString("es-CO")} ÷ inversión` : "Sin inversión registrada" },
          ] : []),
        ],
        chart: { title: "Ventas sin IVA por canal", kind: "bar", labels: bs.map((b) => b.label), series, format: "money" },
        tables: [
          { title: "Ventas por canal", columns: ["Canal", "", "Ventas sin IVA"], format: "money", rows: byChannel.map(([k, v]) => ({ cells: [k, pctOf(v, total) ?? ""], value: v, href: `/sales/analysis?dim=channel` })) },
          ...(withAds ? [{ title: "Pauta por plataforma (ROAS)", columns: ["Plataforma", "Inversión", "ROAS"], format: "number" as const, rows: [...platforms.entries()].sort((a, b) => b[1].spend - a[1].spend).map(([k, v]) => ({ cells: [k, Math.round(v.spend).toLocaleString("es-CO")], value: v.spend ? Math.round((v.sales / v.spend) * 10) / 10 : 0, href: "/campaigns/metrics" })) }] : []),
        ],
      };
    },
  },
  {
    key: "pos", group: "Ventas", label: "Punto de venta", module: "pos", permission: "pos.read",
    async compute(ctx, r) {
      const [orders, prev, sessions] = await Promise.all([
        ctx.db.posOrder.findMany({ where: { createdAt: inRange(r.from, r.to) }, select: { total: true, createdAt: true, lines: { select: { productId: true, description: true, quantity: true } }, session: { select: { register: { select: { name: true } } } } } }),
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
      const bs = buckets(r);
      // Asientos con fecha de calendario: los límites del periodo se pasan a días de Colombia; se suma por cuenta en la base de datos
      const byAccount = (from: Date, to: Date) => ctx.db.journalEntryLine.groupBy({
        by: ["accountId"],
        where: { entry: { organizationId: ctx.orgId, date: { gte: civilBound(from), lt: civilBound(to) }, sourceType: { not: "closing" } }, account: { type: { in: ["INCOME", "EXPENSE"] } } },
        _sum: { debit: true, credit: true },
      });
      const [perBucket, prevG, cash] = await Promise.all([
        Promise.all(bs.map((b) => byAccount(b.from, b.to))),
        byAccount(r.prevFrom, r.prevTo),
        ctx.db.journalEntryLine.aggregate({ where: { entry: { organizationId: ctx.orgId }, account: { code: { startsWith: "11" } } }, _sum: { debit: true, credit: true } }),
      ]);
      const ids = [...new Set([...perBucket.flat(), ...prevG].map((g) => g.accountId))];
      const accounts = new Map((ids.length ? await ctx.db.account.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true, type: true } }) : []).map((a) => [a.id, a]));
      type G = (typeof prevG)[number];
      const typeOf = (g: G) => accounts.get(g.accountId)?.type;
      const amt = (g: G) => (typeOf(g) === "INCOME" ? n(g._sum.credit) - n(g._sum.debit) : n(g._sum.debit) - n(g._sum.credit));
      const income = (xs: G[]) => sum(xs.filter((g) => typeOf(g) === "INCOME"), amt);
      const expense = (xs: G[]) => sum(xs.filter((g) => typeOf(g) === "EXPENSE"), amt);
      const cur = perBucket.flat();
      const label = (g: G) => { const a = accounts.get(g.accountId); return a ? `${a.code} ${a.name}` : "—"; };
      const topExp = topBy(cur.filter((g) => typeOf(g) === "EXPENSE"), label, amt, 8);
      const topInc = topBy(cur.filter((g) => typeOf(g) === "INCOME"), label, amt, 8);
      // «Ocultar costos, márgenes y utilidad»: sin costos, gastos ni resultado
      const hideCost = ctx.restricted("deny:costs");
      return {
        kpis: [
          { label: "Ingresos", value: income(cur), prev: income(prevG), format: "money" },
          ...(hideCost ? [] : [
            { label: "Costos y gastos", value: expense(cur), prev: expense(prevG), format: "money" as const, invert: true },
            { label: "Resultado", value: income(cur) - expense(cur), prev: income(prevG) - expense(prevG), format: "money" as const, hint: "Ingresos − costos y gastos contabilizados" },
          ]),
          { label: "Caja y bancos", value: n(cash._sum.debit) - n(cash._sum.credit), format: "money", hint: "Saldo contable de las cuentas 11" },
        ],
        chart: { title: hideCost ? "Ingresos" : "Ingresos vs. costos y gastos", kind: "bar", labels: bs.map((b) => b.label), series: [{ name: "Ingresos", color: SERIES.primary, values: perBucket.map(income) }, ...(hideCost ? [] : [{ name: "Costos y gastos", color: SERIES.secondary, values: perBucket.map(expense) }])], format: "money" },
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
      // «Solo tickets asignados o de mis equipos»: el mismo alcance de la mesa de ayuda en cada cifra y lista
      const scope = ticketScope(ctx);
      const [created, prevCreated, solved, prevSolved, open, members] = await Promise.all([
        ctx.db.helpdeskTicket.findMany({ where: { ...scope, createdAt: inRange(r.from, r.to) }, select: { createdAt: true } }),
        ctx.db.helpdeskTicket.count({ where: { ...scope, createdAt: inRange(r.prevFrom, r.prevTo) } }),
        ctx.db.helpdeskTicket.findMany({ where: { ...scope, stage: "solved", closedAt: inRange(r.from, r.to) }, select: { closedAt: true, slaDeadline: true, rating: true } }),
        ctx.db.helpdeskTicket.count({ where: { ...scope, stage: "solved", closedAt: inRange(r.prevFrom, r.prevTo) } }),
        ctx.db.helpdeskTicket.findMany({ where: { ...scope, stage: { in: ["new", "in_progress", "waiting"] } }, select: { id: true, number: true, subject: true, assigneeId: true, slaDeadline: true } }),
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
  managementBoard,
);

export function availableBoards(ctx: OrgContext) {
  return BOARDS.filter((b) => ctx.hasModule(b.module) && ctx.can(b.permission) && (!b.visible || b.visible(ctx)));
}

/** Para pruebas y para quien necesite el cálculo sin caché. */
export async function computeBoard(ctx: OrgContext, key: string, r: Range): Promise<BoardData | null> {
  const b = availableBoards(ctx).find((x) => x.key === key);
  return b ? b.compute(ctx, r) : null;
}
