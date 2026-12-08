import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { operationalProducts } from "@/lib/apps/operational-products";
import { WAREHOUSE_KINDS, receiverOptions, receiversForOthers, warehouseLimit } from "@/lib/apps/stock";
import { availabilityFor, emptyAvailability } from "@/lib/apps/availability";
import { Badge, btn } from "@/components/ui";
import type { Prisma } from "@/lib/generated/prisma/client";
import { date, money, num } from "@/lib/ui/format";
import { StockPanel } from "./stock-panel";

export const metadata = { title: "Existencias" };

const PAGE = 100;
const VIEWS = [["", "Todos"], ["low", "Bajo el mínimo"], ["out", "Sin disponible"], ["committed", "Comprometidos"], ["incoming", "Por llegar"]] as const;

/**
 * Existencias: cuánto hay (físico), cuánto ya está prometido (comprometido), cuánto se puede vender (disponible)
 * y cuánto viene en camino, por producto y almacén. Paginado desde la base de datos.
 */
export default async function Inventory({ searchParams }: PageProps<"/inventory">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const { q, move, wh, page, v } = await searchParams;
  const query = typeof q === "string" ? q.trim().slice(0, 120) : "";
  const whId = typeof wh === "string" ? wh : "";
  const view = VIEWS.some(([k]) => k === v) ? (v as string) : "";
  const requestedPage = typeof page === "string" && /^\d+$/.test(page) ? Number(page) : 1;
  const showCost = !ctx.restricted("deny:costs");
  const canWrite = ctx.can("inventory.write");
  const canCreateProduct = ctx.hasModule("products") && ctx.can("products.write");
  const newProductHref = "/products/new?kind=GOODS&back=inventory";

  const [warehouses, limit, pending, inTransit] = await Promise.all([
    ctx.db.warehouse.findMany({ where: { active: true }, orderBy: { position: "asc" } }),
    warehouseLimit(ctx),
    ctx.db.transfer.count({ where: { status: { in: ["ready", "waiting"] } } }),
    ctx.db.transfer.count({ where: { status: { in: ["ready", "waiting"] }, sourceType: "transit" } }),
  ]);
  const [receivers, people] = canWrite ? await Promise.all([receiversForOthers(ctx, warehouses), receiverOptions(ctx)]) : [new Map<string, string>(), []];
  const current = warehouses.find((w) => w.id === whId);
  const cols = current ? [current] : warehouses;
  const avail = await availabilityFor(ctx, { warehouseId: current?.id });
  const a = (id: string) => avail.get(id) ?? emptyAvailability;

  // Filtro en la base de datos (paginación real)
  const base: Prisma.ProductWhereInput = { ...operationalProducts(ctx.org.slug), active: true, kind: "GOODS" };
  const where: Prisma.ProductWhereInput = { ...base };
  const and: Prisma.ProductWhereInput[] = [];
  if (query) and.push({ OR: [{ name: { contains: query, mode: "insensitive" } }, { sku: { contains: query, mode: "insensitive" } }, { barcode: { contains: query, mode: "insensitive" } }] });
  if (current) and.push({ quants: { some: { location: { warehouseId: current.id, kind: "INTERNAL" }, quantity: { not: 0 } } } });
  const idsWhere = (pred: (x: ReturnType<typeof a>) => boolean) => [...avail.entries()].filter(([, x]) => pred(x)).map(([id]) => id);
  if (view === "low") {
    // La misma cuenta que muestra la columna «Estado»: disponible por debajo del mínimo
    const mins = await ctx.db.product.findMany({ where: { ...base, minStock: { gt: 0 } }, select: { id: true, minStock: true } });
    and.push({ id: { in: mins.filter((p) => a(p.id).available < Number(p.minStock)).map((p) => p.id) } });
  }
  if (view === "out") and.push({ id: { notIn: idsWhere((x) => x.available > 0) } });
  if (view === "committed") and.push({ id: { in: idsWhere((x) => x.committed > 0) } });
  if (view === "incoming") and.push({ id: { in: idsWhere((x) => x.incoming > 0) } });
  if (and.length) where.AND = and;

  const total = await ctx.db.product.count({ where });
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const pageN = Math.min(pages, Math.max(1, requestedPage));
  const [products, quants, panelProducts, valuation] = await Promise.all([
    ctx.db.product.findMany({ where, orderBy: [{ name: "asc" }, { id: "asc" }], skip: (pageN - 1) * PAGE, take: PAGE }),
    ctx.db.stockQuant.findMany({ where: { location: { kind: "INTERNAL" } }, select: { productId: true, quantity: true, location: { select: { warehouseId: true } } } }),
    canWrite ? ctx.db.product.findMany({ where: base, orderBy: { name: "asc" }, select: { id: true, sku: true, name: true, unit: true } }) : [],
    ctx.db.product.findMany({ where: base, select: { id: true, cost: true, stock: true } }),
  ]);
  const qty: Record<string, Record<string, number>> = {};
  for (const x of quants) {
    if (!x.location.warehouseId) continue;
    (qty[x.productId] ??= {})[x.location.warehouseId] = (qty[x.productId]?.[x.location.warehouseId] ?? 0) + Number(x.quantity);
  }
  const onHand = (p: { id: string; stock: unknown }) => (current ? a(p.id).physical : Number(p.stock));
  const value = valuation.reduce((s, p) => s + onHand(p) * Number(p.cost), 0);
  const noCost = valuation.filter((p) => onHand(p) > 0 && !(Number(p.cost) > 0)).length;

  const href = (o: { wh?: string; page?: number; v?: string }) => {
    const sp = new URLSearchParams();
    if (query) sp.set("q", query);
    const w = "wh" in o ? o.wh : whId;
    if (w) sp.set("wh", w);
    const vv = "v" in o ? o.v : view;
    if (vv) sp.set("v", vv);
    if (o.page && o.page > 1) sp.set("page", String(o.page));
    const s = sp.toString();
    return s ? `/inventory?${s}` : "/inventory";
  };
  const chip = (on: boolean) => `rounded-full border px-3.5 py-1.5 text-sm transition ${on ? "border-transparent bg-[var(--brand)] font-medium text-white" : "border-stone-300 bg-white text-stone-700 hover:border-[var(--ork-violet)] hover:text-[var(--ork-violet)]"}`;

  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl uppercase leading-none tracking-tight">Existencias{current && <span className="text-stone-400"> · {current.name}</span>}</h1>
          <p className="mt-2 text-sm text-stone-600">
            {showCost && <>{current ? "Valor a costo de la bodega" : "Valor a costo"} {money(value, ctx.org.currency)}{noCost > 0 && <span className="font-medium text-amber-700" title="Estos productos tienen existencias pero su costo es cero, así que no suman al valor."> (parcial: {num(noCost)} {noCost === 1 ? "producto" : "productos"} sin costo)</span>} · </>}
            {warehouses.length} de {limit} almacenes · <Link href="/inventory/transfers?f=status%3Aready%2Cstatus%3Awaiting" className="underline">{pending} transferencias pendientes</Link>{inTransit > 0 && <> · <Link href="/inventory/transfers?f=transit" className="font-medium text-amber-700 underline">{inTransit} en camino por recibir</Link></>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canWrite && <Link href={`/inventory/counts${current ? `?wh=${current.id}` : ""}`} className={btn.secondary}>Conteo físico</Link>}
          <Link href={`/inventory/at${current ? `?wh=${current.id}` : ""}`} className={btn.secondary}>A una fecha</Link>
          <Link href="/inventory/warehouses" className={btn.secondary}>Administrar almacenes</Link>
          {canWrite && <Link href="/inventory/transfers/new" className={btn.secondary}>Transferencia de varios productos</Link>}
          {canCreateProduct && <Link href={newProductHref} className={btn.primary}>+ Nuevo producto</Link>}
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {[{ id: "", code: "Todas", name: "Todas las bodegas" }, ...warehouses].map((w) => (
          <Link key={w.id || "all"} href={href({ wh: w.id, page: 1 })} title={w.name} className={chip(w.id === (current?.id ?? ""))}>
            {w.id ? <><span className="font-mono text-xs opacity-80">{w.code}</span> {w.name}</> : w.name}
          </Link>
        ))}
      </div>
      <form className="mb-4 flex flex-wrap items-center gap-2">
        {whId && <input type="hidden" name="wh" value={whId} />}
        {view && <input type="hidden" name="v" value={view} />}
        <input name="q" aria-label="Buscar producto, SKU o código de barras" maxLength={120} defaultValue={query} placeholder="Buscar producto, SKU o código…" className="w-full max-w-xs rounded-full border border-stone-300 bg-white px-4 py-2 text-sm" />
        {VIEWS.map(([k, l]) => <Link key={k || "all"} href={href({ v: k, page: 1 })} className={chip(view === k)}>{l}</Link>)}
        <span className="text-sm text-stone-500">{num(total)} productos{pages > 1 && <> · página {pageN} de {pages}</>}</span>
      </form>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="overflow-x-auto rounded-2xl border border-[var(--ork-rule)] bg-white">
          <table className="w-full min-w-[820px] text-sm">
            <thead>
              <tr className="border-b border-stone-200 text-left text-[13px] font-semibold text-stone-800">
                <th className="px-4 py-3">Producto</th>
                {cols.length > 1 && cols.map((w) => <th key={w.id} className="px-3 py-3 text-right font-normal text-stone-500" title={w.name}>{w.code}</th>)}
                <th className="px-3 py-3 text-right" title="Lo que hay en los almacenes">Físico</th>
                <th className="px-3 py-3 text-right" title="Ya prometido: pedidos confirmados y otras salidas pendientes">Comprometido</th>
                <th className="px-3 py-3 text-right" title="Físico menos averías y comprometido: lo que se puede vender hoy">Disponible</th>
                <th className="px-3 py-3 text-right" title="Compras, producción y traslados en camino pendientes de recibir">Por llegar</th>
                <th className="px-3 py-3 text-right">Mínimo</th><th className="px-3 py-3">Estado</th>{canWrite && <th />}
              </tr>
            </thead>
            <tbody>
              {products.map((p) => {
                const x = a(p.id);
                const phys = current ? x.physical : Number(p.stock);
                const available = phys - x.blocked - x.committed;
                const min = Number(p.minStock);
                const status = available <= 0 && phys <= 0 ? ["rose", "Agotado"] : available <= 0 ? (x.blocked >= phys ? ["amber", "En averías"] : ["rose", "Todo comprometido"]) : min > 0 && available < min ? ["amber", x.incoming > 0 && available + x.incoming >= min ? "Bajo mínimo · en camino" : "Bajo mínimo"] : ["emerald", "OK"];
                return (
                  <tr key={p.id} className="border-b border-stone-100 hover:bg-[var(--ork-lavender)]/10">
                    <td className="px-4 py-2.5"><Link href={`/products/${p.id}`} className="font-medium hover:underline">{p.name}</Link><p className="font-mono text-xs text-stone-500">{p.sku}</p></td>
                    {cols.length > 1 && cols.map((w) => { const val = qty[p.id]?.[w.id] ?? 0; return <td key={w.id} className={`px-3 py-2.5 text-right tabular-nums ${val ? "text-stone-600" : "text-stone-300"}`}>{num(val)}</td>; })}
                    <td className="px-3 py-2.5 text-right tabular-nums">{num(phys)} <span className="text-xs text-stone-500">{p.unit}</span>{x.blocked > 0 && <span className="block text-[11px] text-amber-700">{num(x.blocked)} en averías</span>}</td>
                    <td className={`px-3 py-2.5 text-right tabular-nums ${x.committed ? "text-amber-700" : "text-stone-300"}`}>{x.committed ? `−${num(x.committed)}` : "—"}</td>
                    <td className={`px-3 py-2.5 text-right font-semibold tabular-nums ${available < 0 ? "text-rose-700" : ""}`}>{num(available)}</td>
                    <td className={`px-3 py-2.5 text-right tabular-nums ${x.incoming ? "text-emerald-700" : "text-stone-300"}`} title={x.nextArrival ? `Próxima llegada: ${date(x.nextArrival)}` : undefined}>
                      {x.incoming ? <>+{num(x.incoming)}{x.nextArrival && <span className="block text-[11px] font-normal text-stone-500">{date(x.nextArrival)}</span>}</> : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-stone-600">{min ? num(min) : "—"}</td>
                    <td className="px-3 py-2.5"><Badge tone={status[0]}>{status[1]}</Badge></td>
                    {canWrite && (
                      <td className="whitespace-nowrap pr-3 text-right">
                        <Link href={`/inventory/moves?product=${p.id}`} title="Ver Kardex (movimientos)" aria-label={`Movimientos de ${p.name}`} className="mr-1.5 inline-grid h-8 w-8 place-items-center rounded-full border border-stone-300 text-xs hover:border-[var(--ork-violet)] hover:text-[var(--ork-violet)]">☰</Link>
                        <Link href={`${href({ page: pageN })}${href({ page: pageN }).includes("?") ? "&" : "?"}move=${p.id}`} scroll={false} title="Trasladar entre almacenes" aria-label={`Trasladar ${p.name}`} className="inline-grid h-8 w-8 place-items-center rounded-full border border-stone-300 hover:border-[var(--ork-violet)] hover:text-[var(--ork-violet)]">⇄</Link>
                      </td>
                    )}
                  </tr>
                );
              })}
              {products.length === 0 && (
                <tr><td colSpan={cols.length + 8} className="px-6 py-12 text-center">
                  {valuation.length === 0 ? (
                    <div className="mx-auto max-w-md">
                      <p className="text-3xl" aria-hidden="true">📦</p>
                      <p className="mt-2 text-base font-semibold text-stone-800">Aún no tienes productos físicos</p>
                      <p className="mt-1 text-stone-600">Crea tu primer producto y, si ya tienes unidades, escribe cuántas en «Existencia inicial». Aparecerá aquí listo para mover o ajustar.</p>
                      {canCreateProduct
                        ? <Link href={newProductHref} className={`${btn.primary} mt-4 inline-flex`}>+ Crear mi primer producto</Link>
                        : <p className="mt-3 text-xs text-stone-500">Pide a un administrador que los cree o que te dé permiso para crear productos.</p>}
                    </div>
                  ) : (
                    <p className="text-stone-500">Sin productos con estos filtros.{canCreateProduct && <> ¿No está? <Link href={newProductHref} className="font-medium text-[var(--brand)] underline">Créalo aquí</Link>.</>}</p>
                  )}
                </td></tr>
              )}
            </tbody>
          </table>
          {pages > 1 && (
            <div className="flex items-center justify-between border-t border-stone-100 px-4 py-3 text-sm">
              {pageN > 1 ? <Link href={href({ page: pageN - 1 })} className={btn.small}>← Anterior</Link> : <span />}
              <span className="text-stone-500">Página {pageN} de {pages}</span>
              {pageN < pages ? <Link href={href({ page: pageN + 1 })} className={btn.small}>Siguiente →</Link> : <span />}
            </div>
          )}
        </div>
        {canWrite && (
          <div className="xl:sticky xl:top-20 xl:self-start">
            <StockPanel key={typeof move === "string" ? move : "x"} products={panelProducts}
              warehouses={warehouses.map((w) => ({ id: w.id, code: w.code, name: w.name, locationId: w.stockLocationId!, receiver: receivers.get(w.id) }))} people={people}
              qty={qty} defaultProductId={typeof move === "string" ? move : undefined} limit={limit} canCreate={canWrite} kinds={WAREHOUSE_KINDS} newProductHref={canCreateProduct ? newProductHref : undefined} />
          </div>
        )}
      </div>
    </>
  );
}
