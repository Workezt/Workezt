import Link from "@/components/plink";
import { expiredWhere } from "@/lib/ui/quote-validity";
import { requireModule } from "@/lib/core/context";
import { getWorkflow } from "@/lib/core/workflow";
import { orgPeople } from "@/lib/core/members";
import { ControlPanel } from "@/components/list/control-panel";
import { DataTable, type Column, type Group, type Row } from "@/components/list/data-table";
import { Avatar, StatusPill } from "@/components/list/status-pill";
import { BarChart } from "@/components/charts";
import { money } from "@/lib/ui/format";
import { customCondition, dateWhere, parseList, ruleGroupsWhere, type ListField, type Rule } from "@/lib/ui/list-query";
import { PAYMENT_METHODS, SALES_CHANNELS } from "@/lib/apps/sales-extras";
import { applyDefaultFavorite, listFavorites } from "@/lib/ui/favorites";
import { ownerScope } from "@/lib/core/scope";
import { nowMs } from "@/lib/ui/clock";

export const metadata = { title: "Cotizaciones" };
const PAGE = 80;
const DAY = 86400000;
const n = (v: unknown) => Number(v ?? 0);
const when = (d: Date) => d.toLocaleString("es-CO", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const monthKey = (d: Date) => d.toLocaleDateString("es-CO", { month: "long", year: "numeric" });

export default async function Quotes({ searchParams }: PageProps<"/sales/quotes">) {
  const ctx = await requireModule("sales", "sales.quotes.read");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const active = str("f").split(",").filter(Boolean);
  const view = str("view") || "list";

  const [wf, users, favorites, teams, terms, pricelists] = await Promise.all([
    getWorkflow(ctx.db, "quote"), orgPeople(ctx), listFavorites(ctx, "quote"),
    ctx.db.salesTeam.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    ctx.db.paymentTerm.findMany({ select: { id: true, name: true } }),
    ctx.db.pricelist.findMany({ select: { id: true, name: true } }),
  ]);
  applyDefaultFavorite(favorites, Object.keys(sp).length === 0, "/sales/quotes");
  const L = parseList(sp, "number");
  const states = wf?.states ?? [];
  const stateOf = new Map(states.map((s) => [s.key, s]));
  const um = new Map(users.map((u) => [u.id, u.name]));
  const tm = new Map(teams.map((t) => [t.id, t.name]));
  const termName = new Map(terms.map((t) => [t.id, t.name]));
  const plName = new Map(pricelists.map((p) => [p.id, p.name]));

  // ── Campos para "Condición avanzada" y "Agrupar por otro campo" (como el filtro personalizado de Odoo) ──
  const fields: ListField[] = [
    { key: "number", label: "Número", kind: "text" },
    { key: "customer", label: "Cliente", kind: "text", groupable: true },
    { key: "customerCity", label: "Ciudad del cliente", kind: "text", groupable: true },
    { key: "ownerId", label: "Vendedor", kind: "select", options: users.map((u) => ({ value: u.id, label: u.name })), groupable: true },
    { key: "teamId", label: "Equipo de ventas", kind: "select", options: teams.map((t) => ({ value: t.id, label: t.name })), groupable: true },
    { key: "status", label: "Estado", kind: "select", options: states.map((st) => ({ value: st.key, label: st.label })), groupable: true },
    { key: "paymentMethod", label: "Método de pago", kind: "select", options: PAYMENT_METHODS.map((m) => ({ value: m, label: m })), groupable: true },
    { key: "channel", label: "Canal", kind: "select", options: SALES_CHANNELS.map((m) => ({ value: m, label: m })), groupable: true },
    { key: "paymentTermId", label: "Plazo de pago", kind: "select", options: terms.map((t) => ({ value: t.id, label: t.name })), groupable: true },
    { key: "pricelistId", label: "Lista de precios", kind: "select", options: pricelists.map((p) => ({ value: p.id, label: p.name })), groupable: true },
    { key: "total", label: "Total", kind: "number" },
    { key: "subtotal", label: "Base (sin IVA)", kind: "number" },
    { key: "createdAt", label: "Fecha de creación", kind: "date" },
    { key: "validUntil", label: "Vigencia", kind: "date" },
    { key: "signedAt", label: "Firmada en línea", kind: "date" },
    { key: "viewedAt", label: "Vista por el cliente", kind: "date" },
    { key: "declinedAt", label: "Rechazada en línea", kind: "date" },
  ];
  // ── Filtros (todos combinables; los de estado se suman con O) ──
  const statusKeys = active.filter((k) => k.startsWith("status:")).map((k) => k.slice(7));
  const where: Record<string, unknown> = { ...ownerScope(ctx, "sales") };
  if (statusKeys.length) where.status = { in: statusKeys };
  if (active.includes("mine")) where.ownerId = ctx.user.id;
  if (active.includes("open")) where.status = { in: statusKeys.length ? statusKeys : ["draft", "sent", "pending_approval", "approved"] };
  if (active.includes("month")) { const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0); where.createdAt = { gte: d }; }
  if (active.includes("30d")) where.createdAt = { gte: new Date(nowMs() - 30 * DAY) };
  // Respuesta del cliente en línea (mismo grupo → O)
  const online = [
    active.includes("signed") && { signedAt: { not: null } },
    active.includes("viewed") && { viewedAt: { not: null }, signedAt: null, declinedAt: null },
    // Vence al terminar su día en Bogotá (no a la medianoche UTC)
    active.includes("expired") && { validUntil: expiredWhere(nowMs()), status: { in: ["draft", "sent", "pending_approval", "approved"] } },
  ].filter(Boolean) as Record<string, unknown>[];
  // Búsqueda por campo (valores del mismo campo → O) y fechas
  const ci = (v: string) => ({ contains: v, mode: "insensitive" as const });
  const searchBy: Record<string, (v: string) => Record<string, unknown>> = {
    number: (v) => ({ number: ci(v) }), customer: (v) => ({ customer: { name: ci(v) } }),
    owner: (v) => ({ ownerId: { in: users.filter((u) => u.name.toLowerCase().includes(v.toLowerCase())).map((u) => u.id) } }),
  };
  const and: Record<string, unknown>[] = [...dateWhere(L.dates, (f) => (["createdAt", "validUntil"].includes(f) ? f : null))];
  for (const [k, values] of L.search) if (searchBy[k]) and.push({ OR: values.map(searchBy[k]) });
  // Condiciones avanzadas (se combinan con Y)
  const ruleWhere = (c: Rule): Record<string, unknown> | undefined => {
    const f = fields.find((x) => x.key === c.field);
    if (!f) return undefined;
    const cond = customCondition(f.kind, c.op, c.value);
    if (cond === undefined) return undefined;
    return f.key === "customer" ? { customer: { name: cond } } : f.key === "customerCity" ? { customer: { city: cond } } : { [f.key]: cond };
  };
  for (const c of L.custom) { const w = ruleWhere(c); if (w) and.push(w); }
  // Filtro personalizado de varias reglas (todas / cualquiera)
  and.push(...ruleGroupsWhere(L.customGroups, ruleWhere));
  if (online.length) and.push({ OR: online });
  if (and.length) where.AND = and;

  const quotes = await ctx.db.quote.findMany({ where, include: { customer: true, lines: true }, orderBy: { createdAt: "desc" }, take: 2000 });
  const [products, tasks] = await Promise.all([
    ctx.db.product.findMany({ where: { id: { in: [...new Set(quotes.flatMap((x) => x.lines.map((l) => l.productId ?? "")))] } }, select: { id: true, cost: true } }),
    ctx.db.task.groupBy({ by: ["sourceId"], where: { sourceType: "quote", status: "OPEN", sourceId: { in: quotes.map((x) => x.id) } }, _count: true }),
  ]);
  // Con costos ocultos no se calcula margen: ningún costo llega al navegador
  const cost = new Map(ctx.restricted("deny:costs") ? [] : products.map((p) => [p.id, n(p.cost)]));
  const taskCount = new Map(tasks.map((t) => [t.sourceId, t._count]));

  const data = quotes.map((x) => {
    const margin = n(x.subtotal) - x.lines.reduce((s, l) => s + n(l.quantity) * (cost.get(l.productId ?? "") ?? 0), 0);
    return { x, margin, marginPct: n(x.subtotal) ? (margin / n(x.subtotal)) * 100 : 0, owner: um.get(x.ownerId ?? "") ?? "" };
  });

  // ── Orden ──
  const sort = str("sort") || "createdAt", dir = str("dir") === "asc" ? 1 : -1;
  const keyOf: Record<string, (d: (typeof data)[number]) => string | number> = {
    number: (d) => d.x.number, createdAt: (d) => d.x.createdAt.getTime(), customer: (d) => d.x.customer.name, owner: (d) => d.owner,
    total: (d) => n(d.x.total), status: (d) => stateOf.get(d.x.status)?.position ?? 0, margin: (d) => d.margin, marginPct: (d) => d.marginPct,
  };
  const kf = keyOf[sort] ?? keyOf.createdAt;
  data.sort((a, b) => (kf(a) > kf(b) ? dir : kf(a) < kf(b) ? -dir : 0));

  const page = Math.max(1, Number(str("page")) || 1);
  const group = str("group");
  const paged = group ? data : data.slice((page - 1) * PAGE, page * PAGE);

  const toRow = (d: (typeof data)[number]): Row => {
    const st = stateOf.get(d.x.status);
    const t = taskCount.get(d.x.id) ?? 0;
    return {
      id: d.x.id, href: `/sales/quotes/${d.x.id}`,
      raw: { number: d.x.number, createdAt: d.x.createdAt.toISOString(), customer: d.x.customer.name, owner: d.owner, activities: t, total: n(d.x.total), status: st?.label ?? d.x.status, margin: Math.round(d.margin), marginPct: Math.round(d.marginPct * 10) / 10, subtotal: n(d.x.subtotal) },
      cells: {
        number: <span className="font-semibold">{d.x.number}</span>,
        createdAt: when(d.x.createdAt),
        customer: d.x.customer.name,
        owner: <Avatar name={d.owner} />,
        activities: t ? <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">◷ {t}</span> : <span className="text-stone-400" aria-label="Sin actividades">◷</span>,
        subtotal: money(d.x.subtotal),
        total: <span className="font-medium">{money(d.x.total)}</span>,
        status: <StatusPill label={st?.label ?? d.x.status} tone={st?.color} />,
        margin: <span className={d.margin < 0 ? "font-semibold text-rose-700" : ""}>{money(d.margin)}</span>,
        marginPct: <span className={d.marginPct < 15 ? "font-semibold text-rose-700" : ""}>{d.marginPct.toLocaleString("es-CO", { maximumFractionDigits: 1 })} %</span>,
      },
    };
  };

  const columns: Column[] = [
    { key: "number", label: "Número", sortable: true, width: "110px" },
    { key: "createdAt", label: "Fecha de creación", sortable: true, width: "150px" },
    { key: "customer", label: "Cliente", sortable: true },
    { key: "owner", label: "Vendedor", sortable: true, width: "150px" },
    { key: "activities", label: "Actividades", align: "center", optional: true, width: "112px" },
    { key: "subtotal", label: "Base", align: "right", optional: true, hidden: true, sum: true, width: "140px" },
    { key: "total", label: "Total", align: "right", sortable: true, sum: true, width: "140px" },
    { key: "status", label: "Estado", sortable: true, width: "180px" },
    ...(ctx.restricted("deny:costs") ? [] : ([
      { key: "margin", label: "Margen", align: "right", sortable: true, optional: true, sum: true, width: "130px" },
      { key: "marginPct", label: "Margen (%)", align: "right", sortable: true, optional: true, width: "104px" },
    ] as Column[])),
  ];

  let groups: Group[] | undefined;
  if (group) {
    const gk: Record<string, (d: (typeof data)[number]) => string> = {
      customer: (d) => d.x.customer.name, owner: (d) => d.owner || "Sin vendedor",
      status: (d) => stateOf.get(d.x.status)?.label ?? d.x.status, month: (d) => monthKey(d.x.createdAt),
      ownerId: (d) => d.owner || "Sin vendedor", customerCity: (d) => d.x.customer.city || "Sin ciudad",
      teamId: (d) => tm.get(d.x.teamId ?? "") ?? "Sin equipo", paymentMethod: (d) => d.x.paymentMethod || "Sin método de pago", channel: (d) => d.x.channel || "Sin canal",
      paymentTermId: (d) => termName.get(d.x.paymentTermId ?? "") ?? "Sin plazo", pricelistId: (d) => plName.get(d.x.pricelistId ?? "") ?? "Precio base",
    };
    const f = (d: (typeof data)[number]) => L.groups.map((g) => (gk[g] ?? gk.status)(d)).join("  ›  ");
    const map = new Map<string, typeof data>();
    for (const d of data) map.set(f(d), [...(map.get(f(d)) ?? []), d]);
    groups = [...map.entries()].map(([label, ds]) => ({ key: label, label, rows: ds.map(toRow) }));
  }

  // Vista gráfico: total por mes
  const months: string[] = [];
  for (let i = 11; i >= 0; i--) { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i); months.push(d.toLocaleDateString("es-CO", { month: "short", year: "2-digit" }).replace(".", "")); }
  const byMonth = months.map((m) => data.filter((d) => d.x.createdAt.toLocaleDateString("es-CO", { month: "short", year: "2-digit" }).replace(".", "") === m).reduce((s, d) => s + n(d.x.total), 0));

  return (
    <>
      <ControlPanel
        entityType="quote" favorites={favorites} fields={fields}
        searchFields={[{ key: "number", label: "Número" }, { key: "customer", label: "Cliente" }, { key: "owner", label: "Vendedor" }]}
        dateFields={[{ key: "createdAt", label: "Fecha de creación" }, { key: "validUntil", label: "Vigencia" }]}
        title="Cotizaciones" newHref={ctx.can("sales.quotes.write") ? "/sales/quotes/new" : undefined}
        filters={[
          { group: "propias", options: [{ key: "mine", label: "Mis cotizaciones" }, { key: "open", label: "Presupuestos abiertos" }] },
          { group: "estado", options: states.map((s) => ({ key: `status:${s.key}`, label: s.label })) },
          { group: "fecha", options: [{ key: "month", label: "Este mes" }, { key: "30d", label: "Últimos 30 días" }] },
          { group: "cliente", options: [{ key: "signed", label: "Firmadas por el cliente" }, { key: "viewed", label: "Vistas sin responder" }, { key: "expired", label: "Vencidas sin cerrar" }] },
        ]}
        groupBys={[{ key: "owner", label: "Vendedor" }, { key: "customer", label: "Cliente" }, { key: "status", label: "Estado" }, { key: "teamId", label: "Equipo de ventas" }, { key: "paymentMethod", label: "Método de pago" }, { key: "channel", label: "Canal" }, { key: "month", label: "Mes de creación" }]}
        views={[{ key: "list", label: "Lista", icon: "list" }, { key: "kanban", label: "Tablero", icon: "kanban" }, { key: "graph", label: "Gráfico", icon: "graph" }]}
        pager={view === "list" && !group ? { from: data.length ? (page - 1) * PAGE + 1 : 0, to: Math.min(page * PAGE, data.length), total: data.length } : undefined}
      />

      {view === "kanban" ? (
        <div className="flex gap-3 overflow-x-auto pb-4">
          {states.map((s) => {
            const items = data.filter((d) => d.x.status === s.key);
            return (
              <div key={s.key} className="w-72 shrink-0">
                <div className="mb-2 flex items-center justify-between px-1">
                  <p className="text-sm font-semibold">{s.label} <span className="font-normal text-stone-500">{items.length}</span></p>
                  <p className="text-xs font-medium text-stone-600">{money(items.reduce((a, d) => a + n(d.x.total), 0))}</p>
                </div>
                <div className="space-y-2">
                  {items.slice(0, 40).map((d) => (
                    <Link key={d.x.id} href={`/sales/quotes/${d.x.id}`} className="block rounded-xl border border-[var(--ork-rule)] bg-white p-3 hover:border-[var(--ork-violet)]">
                      <div className="flex items-start justify-between gap-2"><p className="truncate text-sm font-semibold">{d.x.customer.name}</p><span className="shrink-0 whitespace-nowrap text-xs text-stone-500">{d.x.number}</span></div>
                      <p className="mt-1 text-sm font-medium">{money(d.x.total)}</p>
                      <div className="mt-2 flex items-center justify-between text-xs text-stone-600"><Avatar name={d.owner} size={18} /><span>{d.x.createdAt.toLocaleDateString("es-CO", { day: "numeric", month: "short" })}</span></div>
                    </Link>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      ) : view === "graph" ? (
        <section className="rounded-2xl border border-[var(--ork-rule)] bg-white p-5">
          <h2 className="mb-3 font-display text-2xl uppercase tracking-tight text-[var(--ork-purple)]">Total cotizado por mes</h2>
          <BarChart labels={months} series={[{ name: "Total", color: "#6f35b5", values: byMonth }]} format="money" />
        </section>
      ) : (
        <DataTable canExport={!ctx.restricted("deny:export")} storageKey="quotes" columns={columns} rows={paged.map(toRow)} groups={groups} moneyColumns={["total", "margin", "subtotal"]} />
      )}
    </>
  );
}
