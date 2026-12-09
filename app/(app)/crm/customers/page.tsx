import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { nowMs } from "@/lib/ui/clock";
import type { Prisma } from "@/lib/generated/prisma/client";
import { btn, PageHeader } from "@/components/ui";
import { Kpi, Pager, since, ViewChips } from "@/components/partner-ui";
import { customerStats, emptyCustomerStats } from "@/lib/apps/partners";
import { crmOwnId, customerScope, customerTags } from "@/lib/apps/crm";
import { compactCop, money, num } from "@/lib/ui/format";

export const metadata = { title: "Clientes" };
const PAGE = 50;

/**
 * App Clientes: a quién le vendo, cuánto, cuándo compró por última vez y cuánto me debe.
 * Vistas rápidas para lo que requiere acción (cartera vencida, clientes por recuperar).
 */
export default async function Customers({ searchParams }: PageProps<"/crm/customers">) {
  const ctx = await requireModule("crm", "crm.customers.read");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const q = str("q").trim().slice(0, 80);
  const view = str("view");
  const tag = str("tag").slice(0, 40);
  const sort = ["sales", "debt", "recent"].includes(str("sort")) ? str("sort") : "name";
  const page = Math.max(1, Number(str("page")) || 1);

  const mods = {
    sales: ctx.hasModule("sales") && ctx.can("sales.quotes.read"),
    pos: ctx.hasModule("pos") && ctx.can("pos.read"),
    invoicing: ctx.hasModule("invoicing") && ctx.can("invoicing.read"),
    helpdesk: ctx.hasModule("helpdesk") && ctx.can("helpdesk.read"),
  };
  const showSales = mods.sales || mods.pos;
  const stats = await customerStats(ctx, undefined, mods);
  const st = (id: string) => stats.get(id) ?? emptyCustomerStats();
  // Vendedor limitado a lo suyo: solo sus clientes y los sin responsable (también en los totales)
  const scope = customerScope(ctx);
  const visible = crmOwnId(ctx) ? new Set((await ctx.db.customer.findMany({ where: scope, select: { id: true } })).map((c) => c.id)) : null;

  // Vistas: se resuelven con los indicadores (ids) y se combinan con la búsqueda
  const day = 864e5;
  const all = [...stats.entries()].filter(([id]) => !visible || visible.has(id));
  const overdueIds = all.filter(([, s]) => s.overdue > 0).map(([id]) => id);
  const activeIds = all.filter(([, s]) => s.orders12m > 0).map(([id]) => id);
  const lostIds = all.filter(([, s]) => s.lastPurchase && nowMs() - s.lastPurchase.getTime() > 90 * day).map(([id]) => id);
  // Los archivados solo aparecen en su vista
  const where: Prisma.CustomerWhereInput = { ...scope, status: view === "archived" ? "ARCHIVED" : { not: "ARCHIVED" } };
  if (q) where.AND = [{ OR: [{ name: { contains: q, mode: "insensitive" } }, { taxId: { contains: q } }, { city: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }] }];
  if (view === "overdue") where.id = { in: overdueIds };
  if (view === "active") where.id = { in: activeIds };
  if (view === "lost") where.id = { in: lostIds };
  if (view === "new") where.createdAt = { gte: new Date(nowMs() - 30 * day) };
  if (tag) where.tags = { has: tag };
  const tags = await customerTags(ctx);

  const active = { ...scope, status: { not: "ARCHIVED" } };
  const [total, newCount, activeCount, archivedCount] = await Promise.all([
    ctx.db.customer.count({ where }),
    ctx.db.customer.count({ where: { ...active, createdAt: { gte: new Date(nowMs() - 30 * day) } } }),
    ctx.db.customer.count({ where: active }),
    ctx.db.customer.count({ where: { ...scope, status: "ARCHIVED" } }),
  ]);
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const p = Math.min(page, pages);
  const select = { id: true, name: true, email: true, phone: true, taxId: true, city: true, tags: true, createdAt: true } as const;
  let customers;
  if (sort === "name") {
    customers = await ctx.db.customer.findMany({ where, select, orderBy: { name: "asc" }, skip: (p - 1) * PAGE, take: PAGE });
  } else {
    // Orden por indicador: se ordenan los ids y se trae solo la página
    const ids = (await ctx.db.customer.findMany({ where, select: { id: true, name: true } }))
      .sort((a, b) => {
        const x = st(a.id), y = st(b.id);
        const d = sort === "sales" ? y.sales12m - x.sales12m : sort === "debt" ? y.receivable - x.receivable : (y.lastPurchase?.getTime() ?? 0) - (x.lastPurchase?.getTime() ?? 0);
        return d || a.name.localeCompare(b.name);
      })
      .slice((p - 1) * PAGE, p * PAGE).map((c) => c.id);
    const rows = await ctx.db.customer.findMany({ where: { id: { in: ids } }, select });
    customers = ids.map((id) => rows.find((r) => r.id === id)!).filter(Boolean);
  }

  const sum = (f: (s: ReturnType<typeof st>) => number) => all.reduce((a, [, s]) => a + f(s), 0);
  const cur = ctx.org.currency;
  const href = (o: Record<string, string | number>) => {
    const u = new URLSearchParams({ ...(q ? { q } : {}), ...(view ? { view } : {}), ...(tag ? { tag } : {}), ...(sort !== "name" ? { sort } : {}), ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)])) });
    for (const [k, v] of [...u]) if (!v || (k === "page" && v === "1")) u.delete(k);
    const s = u.toString();
    return `/crm/customers${s ? `?${s}` : ""}`;
  };
  const th = "px-4 py-3 text-left text-[13px] font-semibold";
  const sortLink = (key: string, label: string, right = false) => (
    <th className={`${th} ${right ? "text-right" : ""}`}><Link href={href({ sort: key === "name" ? "" : key, page: 1 })} className={sort === key ? "text-[var(--ork-violet)]" : "hover:underline"}>{label}{sort === key ? " ↓" : ""}</Link></th>
  );

  return (
    <>
      <PageHeader title="Clientes" subtitle="A quién le vendes, cuánto, cuándo compró por última vez y cuánto te debe." actions={
        <>
          {ctx.can("import.run") && <Link href="/import?entity=customer" className={btn.secondary}>Importar</Link>}
          {ctx.can("crm.customers.write") && <Link href="/crm/customers/new" className={btn.primary}>Nuevo cliente</Link>}
        </>
      } />

      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Clientes" value={num(activeCount)} hint={`${num(newCount)} nuevos en 30 días`} />
        {showSales && <Kpi label="Ventas 12 meses" value={compactCop(sum((s) => s.sales12m))} hint={`${num(activeIds.length)} clientes compraron`} href={href({ view: "active", sort: "sales", page: 1 })} />}
        {mods.invoicing && <Kpi label="Por cobrar" value={compactCop(sum((s) => s.receivable))} hint="Facturas con saldo" href={href({ view: "", sort: "debt", page: 1 })} />}
        {mods.invoicing && <Kpi label="Vencido" value={compactCop(sum((s) => s.overdue))} tone={overdueIds.length ? "bad" : "good"} hint={overdueIds.length ? `${num(overdueIds.length)} clientes con facturas vencidas` : "Nadie está en mora"} href={href({ view: "overdue", sort: "debt", page: 1 })} />}
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <ViewChips label="Vistas de clientes" current={view} href={(v) => href({ view: v, page: 1 })} views={[
          ["", "Todos"],
          ...(mods.invoicing ? [["overdue", "Con saldo vencido", overdueIds.length] as [string, string, number]] : []),
          ...(showSales ? [["active", "Compraron este año", activeIds.length] as [string, string, number], ["lost", "Por recuperar (+90 días)", lostIds.length] as [string, string, number]] : []),
          ["new", "Nuevos", newCount],
          ...(archivedCount ? [["archived", "Archivados", archivedCount] as [string, string, number]] : []),
        ]} />
        <form className="flex items-center gap-2">
          {view && <input type="hidden" name="view" value={view} />}
          {sort !== "name" && <input type="hidden" name="sort" value={sort} />}
          {tag && <input type="hidden" name="tag" value={tag} />}
          <input name="q" defaultValue={q} placeholder="Buscar por nombre, NIT, ciudad, correo o teléfono…" aria-label="Buscar clientes" className="w-80 max-w-full rounded-full border border-stone-300 bg-white px-4 py-2 text-sm" />
        </form>
      </div>

      {tags.length > 0 && (
        <nav aria-label="Filtrar por etiqueta" className="-mt-1 mb-4 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-stone-500">Etiquetas:</span>
          {tags.slice(0, 20).map((t) => (
            <Link key={t.tag} href={href({ tag: tag === t.tag ? "" : t.tag, page: 1 })} aria-current={tag === t.tag ? "true" : undefined}
              className={`rounded-full border px-2.5 py-0.5 ${tag === t.tag ? "border-[var(--ork-violet)] bg-[var(--ork-violet)] text-white" : "border-stone-300 bg-white text-stone-700 hover:border-[var(--ork-violet)]"}`}>
              {t.tag} <span className="opacity-60">{t.n}</span>
            </Link>
          ))}
        </nav>
      )}

      {customers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white px-6 py-14 text-center">
          <p className="font-medium">{q || view || tag ? "Ningún cliente coincide con este filtro." : "Aún no tienes clientes."}</p>
          {!q && !view && ctx.can("crm.customers.write") && <p className="mt-2 text-sm text-stone-500">Crea el primero o impórtalos desde Excel.</p>}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-[var(--ork-rule)] bg-white">
          <table className="w-full min-w-[760px] text-sm">
            <thead><tr className="border-b border-stone-200">
              {sortLink("name", "Cliente")}
              <th className={th}>NIT · Ciudad</th>
              {showSales && sortLink("sales", "Ventas 12 meses", true)}
              {showSales && sortLink("recent", "Última compra")}
              {mods.invoicing && sortLink("debt", "Por cobrar", true)}
              {mods.helpdesk && <th className={`${th} text-right`}>Tickets</th>}
            </tr></thead>
            <tbody>{customers.map((c) => {
              const s = st(c.id);
              const stale = s.lastPurchase && nowMs() - s.lastPurchase.getTime() > 90 * day;
              return (
                <tr key={c.id} className="border-b border-stone-100 hover:bg-stone-50">
                  <td className="px-4 py-2.5"><Link href={`/crm/customers/${c.id}`} className="font-medium hover:underline">{c.name}</Link><p className="text-xs text-stone-500">{c.email || c.phone || "Sin datos de contacto"}</p>
                    {c.tags.length > 0 && <p className="mt-1 flex flex-wrap gap-1">{c.tags.map((t) => <span key={t} className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] text-stone-600">{t}</span>)}</p>}</td>
                  <td className="px-4 py-2.5 text-stone-600">{[c.taxId, c.city].filter(Boolean).join(" · ") || "—"}</td>
                  {showSales && <td className="px-4 py-2.5 text-right tabular-nums">{s.sales12m ? money(s.sales12m, cur) : <span className="text-stone-400">—</span>}{s.orders12m > 0 && <p className="text-xs text-stone-500">{num(s.orders12m)} compra{s.orders12m === 1 ? "" : "s"}</p>}</td>}
                  {showSales && <td className={`px-4 py-2.5 ${stale ? "text-amber-700" : "text-stone-600"}`}>{since(s.lastPurchase)}</td>}
                  {mods.invoicing && <td className="px-4 py-2.5 text-right tabular-nums">{s.receivable ? money(s.receivable, cur) : <span className="text-stone-400">—</span>}{s.overdue > 0 && <p className="text-xs font-medium text-rose-700">{money(s.overdue, cur)} vencido</p>}</td>}
                  {mods.helpdesk && <td className="px-4 py-2.5 text-right tabular-nums">{s.openTickets ? <span className="font-medium text-amber-700">{s.openTickets} abiertos</span> : <span className="text-stone-400">—</span>}</td>}
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-center text-xs text-stone-500">{num(total)} cliente{total === 1 ? "" : "s"}{q && ` para «${q}»`}</p>
      <Pager page={p} pages={pages} href={(n) => href({ page: n })} />
    </>
  );
}
