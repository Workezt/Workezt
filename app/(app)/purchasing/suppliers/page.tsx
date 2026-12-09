import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import type { Prisma } from "@/lib/generated/prisma/client";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CustomFieldInputs } from "@/components/custom-fields";
import { btn, Field, input, PageHeader } from "@/components/ui";
import { Kpi, Pager, since, ViewChips } from "@/components/partner-ui";
import { emptySupplierStats, onTimePct, supplierStats } from "@/lib/apps/partners";
import { compactCop, money, num } from "@/lib/ui/format";
import { saveSupplier } from "../../ops-actions";

export const metadata = { title: "Proveedores" };
const PAGE = 50;

/**
 * App Proveedores: a quién le compro, cuánto, qué tengo pendiente de recibir y cuánto le debo.
 */
export default async function Suppliers({ searchParams }: PageProps<"/purchasing/suppliers">) {
  const ctx = await requireModule("purchasing", "purchasing.read");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const q = str("q").trim().slice(0, 80);
  const view = str("view");
  const sort = ["bought", "debt", "recent"].includes(str("sort")) && !(str("sort") === "bought" && ctx.restricted("deny:costs")) ? str("sort") : "name";
  const page = Math.max(1, Number(str("page")) || 1);
  const canWrite = ctx.can("purchasing.write");
  const invoicing = ctx.hasModule("invoicing") && ctx.can("invoicing.read");
  // Rol sin costos: no ve cuánto se le compra a cada proveedor
  const hideCost = ctx.restricted("deny:costs");

  const [stats, defs] = await Promise.all([supplierStats(ctx, undefined, { invoicing }), getFieldDefs(ctx.db, "supplier")]);
  const st = (id: string) => stats.get(id) ?? emptySupplierStats();
  const all = [...stats.entries()];
  const receiveIds = all.filter(([, s]) => s.toReceive > 0).map(([id]) => id);
  const overdueIds = all.filter(([, s]) => s.overdue > 0).map(([id]) => id);
  const activeIds = all.filter(([, s]) => s.orders12m > 0).map(([id]) => id);

  // Los archivados solo aparecen en su vista
  const where: Prisma.SupplierWhereInput = { active: view !== "archived" };
  if (q) where.OR = [{ name: { contains: q, mode: "insensitive" } }, { taxId: { contains: q } }, { email: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }];
  if (view === "receive") where.id = { in: receiveIds };
  if (view === "overdue") where.id = { in: overdueIds };
  if (view === "idle") where.id = { notIn: activeIds };

  const [total, count, archived] = await Promise.all([ctx.db.supplier.count({ where }), ctx.db.supplier.count({ where: { active: true } }), ctx.db.supplier.count({ where: { active: false } })]);
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const p = Math.min(page, pages);
  const select = { id: true, name: true, email: true, phone: true, taxId: true } as const;
  let suppliers;
  if (sort === "name") {
    suppliers = await ctx.db.supplier.findMany({ where, select, orderBy: { name: "asc" }, skip: (p - 1) * PAGE, take: PAGE });
  } else {
    const ids = (await ctx.db.supplier.findMany({ where, select: { id: true, name: true } }))
      .sort((a, b) => {
        const x = st(a.id), y = st(b.id);
        const d = sort === "bought" ? y.purchased12m - x.purchased12m : sort === "debt" ? y.payable - x.payable : (y.lastPurchase?.getTime() ?? 0) - (x.lastPurchase?.getTime() ?? 0);
        return d || a.name.localeCompare(b.name);
      })
      .slice((p - 1) * PAGE, p * PAGE).map((s) => s.id);
    const rows = await ctx.db.supplier.findMany({ where: { id: { in: ids } }, select });
    suppliers = ids.map((id) => rows.find((r) => r.id === id)!).filter(Boolean);
  }

  const sum = (f: (s: ReturnType<typeof st>) => number) => all.reduce((a, [, s]) => a + f(s), 0);
  const cur = ctx.org.currency;
  const href = (o: Record<string, string | number>) => {
    const u = new URLSearchParams({ ...(q ? { q } : {}), ...(view ? { view } : {}), ...(sort !== "name" ? { sort } : {}), ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)])) });
    for (const [k, v] of [...u]) if (!v || (k === "page" && v === "1")) u.delete(k);
    const s = u.toString();
    return `/purchasing/suppliers${s ? `?${s}` : ""}`;
  };
  const th = "px-4 py-3 text-left text-[13px] font-semibold";
  const sortLink = (key: string, label: string, right = false) => (
    <th className={`${th} ${right ? "text-right" : ""}`}><Link href={href({ sort: key === "name" ? "" : key, page: 1 })} className={sort === key ? "text-[var(--ork-violet)]" : "hover:underline"}>{label}{sort === key ? " ↓" : ""}</Link></th>
  );

  return (
    <>
      <PageHeader title="Proveedores" subtitle="A quién le compras, cuánto, qué falta por llegar y cuánto le debes." actions={
        <>
          {ctx.can("import.run") && <Link href="/import?entity=supplier" className={btn.secondary}>Importar</Link>}
          {canWrite && <Link href="/purchasing/orders/new" className={btn.secondary}>Nueva orden de compra</Link>}
        </>
      } />

      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Proveedores" value={num(count)} hint={`${num(activeIds.length)} con compras este año`} />
        {hideCost
          ? <Kpi label="Órdenes 12 meses" value={num(sum((s) => s.orders12m))} hint="Órdenes confirmadas" />
          : <Kpi label="Compras 12 meses" value={compactCop(sum((s) => s.purchased12m))} hint="Órdenes confirmadas" href={href({ view: "", sort: "bought", page: 1 })} />}
        <Kpi label="Por recibir" value={num(sum((s) => s.toReceive))} tone={receiveIds.length ? "warn" : ""} hint={receiveIds.length ? `Órdenes de ${num(receiveIds.length)} proveedor${receiveIds.length === 1 ? "" : "es"}` : "Nada pendiente"} href={href({ view: "receive", page: 1 })} />
        {invoicing
          ? <Kpi label="Por pagar" value={compactCop(sum((s) => s.payable))} tone={overdueIds.length ? "bad" : ""} hint={overdueIds.length ? `${compactCop(sum((s) => s.overdue))} vencido` : "Al día"} href={href({ view: overdueIds.length ? "overdue" : "", sort: "debt", page: 1 })} />
          : <Kpi label="Órdenes abiertas" value={num(sum((s) => s.openOrders))} hint="Borradores, enviadas y confirmadas" />}
      </div>

      {canWrite && (
        <details className="group mb-4 rounded-2xl border border-[var(--ork-rule)] bg-white" open={count === 0}>
          <summary className="cursor-pointer list-none px-5 py-3 text-sm font-semibold text-[var(--ork-violet)]"><span className="group-open:hidden">+ Nuevo proveedor</span><span className="hidden group-open:inline">Nuevo proveedor</span></summary>
          <ActionForm action={saveSupplier} className="border-t border-stone-100 px-5 py-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Nombre *"><input name="name" required minLength={2} className={input} placeholder="Razón social" /></Field>
            <Field label="NIT"><input name="taxId" className={input} placeholder="900123456-7" /></Field>
            <Field label="Correo"><input name="email" type="email" className={input} /></Field>
            <Field label="Teléfono"><input name="phone" className={input} /></Field>
            {defs.length > 0 && <div className="sm:col-span-2 lg:col-span-4"><CustomFieldInputs defs={defs} /></div>}
            <div className="sm:col-span-2 lg:col-span-4"><SubmitButton className={btn.primary} pendingText="Creando…">Crear y abrir ficha</SubmitButton></div>
            </div>
          </ActionForm>
        </details>
      )}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <ViewChips label="Vistas de proveedores" current={view} href={(v) => href({ view: v, page: 1 })} views={[
          ["", "Todos"],
          ["receive", "Con pedidos por recibir", receiveIds.length],
          ...(invoicing ? [["overdue", "Con pagos vencidos", overdueIds.length] as [string, string, number]] : []),
          ["idle", "Sin compras este año", count - activeIds.length],
          ...(archived ? [["archived", "Archivados", archived] as [string, string, number]] : []),
        ]} />
        <form className="flex items-center gap-2">
          {view && <input type="hidden" name="view" value={view} />}
          {sort !== "name" && <input type="hidden" name="sort" value={sort} />}
          <input name="q" defaultValue={q} placeholder="Buscar por nombre, NIT, correo o teléfono…" aria-label="Buscar proveedores" className="w-80 max-w-full rounded-full border border-stone-300 bg-white px-4 py-2 text-sm" />
        </form>
      </div>

      {suppliers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white px-6 py-14 text-center">
          <p className="font-medium">{q || view ? "Ningún proveedor coincide con este filtro." : "Aún no tienes proveedores."}</p>
          {!q && !view && canWrite && <p className="mt-2 text-sm text-stone-500">Crea el primero arriba o impórtalos desde Excel.</p>}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-[var(--ork-rule)] bg-white">
          <table className="w-full min-w-[840px] text-sm">
            <thead><tr className="border-b border-stone-200">
              {sortLink("name", "Proveedor")}
              <th className={th}>NIT</th>
              {hideCost ? <th className={`${th} text-right`}>Órdenes 12 meses</th> : sortLink("bought", "Compras 12 meses", true)}
              {sortLink("recent", "Última compra")}
              <th className={`${th} text-right`}>Por recibir</th>
              <th className={`${th} text-right`} title="Órdenes de los últimos 12 meses que llegaron a más tardar un día después de la fecha prevista">A tiempo</th>
              {invoicing && sortLink("debt", "Por pagar", true)}
            </tr></thead>
            <tbody>{suppliers.map((s) => {
              const x = st(s.id);
              return (
                <tr key={s.id} className="border-b border-stone-100 hover:bg-stone-50">
                  <td className="px-4 py-2.5"><Link href={`/purchasing/suppliers/${s.id}`} className="font-medium hover:underline">{s.name}</Link><p className="text-xs text-stone-500">{s.email || s.phone || "Sin datos de contacto"}</p></td>
                  <td className="px-4 py-2.5 text-stone-600">{s.taxId || "—"}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{hideCost ? (x.orders12m ? null : <span className="text-stone-400">—</span>) : x.purchased12m ? money(x.purchased12m, cur) : <span className="text-stone-400">—</span>}{x.orders12m > 0 && <p className={hideCost ? "" : "text-xs text-stone-500"}>{num(x.orders12m)} {x.orders12m === 1 ? "orden" : "órdenes"}</p>}</td>
                  <td className="px-4 py-2.5 text-stone-600">{since(x.lastPurchase)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{x.toReceive ? <span className="font-medium text-amber-700">{x.toReceive} {x.toReceive === 1 ? "orden" : "órdenes"}</span> : <span className="text-stone-400">—</span>}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{(() => { const pct = onTimePct(x); return pct === null ? <span className="text-stone-400">—</span> : <><span className={`font-medium ${pct >= 90 ? "text-emerald-700" : pct >= 70 ? "text-amber-700" : "text-rose-700"}`}>{pct}%</span><p className="text-xs text-stone-500">de {num(x.measured)}</p></>; })()}</td>
                  {invoicing && <td className="px-4 py-2.5 text-right tabular-nums">{x.payable ? money(x.payable, cur) : <span className="text-stone-400">—</span>}{x.overdue > 0 && <p className="text-xs font-medium text-rose-700">{money(x.overdue, cur)} vencido</p>}</td>}
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-center text-xs text-stone-500">{num(total)} proveedor{total === 1 ? "" : "es"}{q && ` para «${q}»`}</p>
      <Pager page={p} pages={pages} href={(n) => href({ page: n })} />
    </>
  );
}
