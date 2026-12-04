import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { catalogHealth } from "@/lib/apps/catalog-health";
import { Badge } from "@/components/ui";
import { num } from "@/lib/ui/format";

export const metadata = { title: "Salud del catálogo · Productos" };

/** Lista corta de productos con enlace a su ficha. */
function List({ items, detail }: { items: { id: string; sku: string; name: string }[]; detail?: (p: { id: string }) => string }) {
  return (
    <ul className="mt-3 divide-y divide-stone-100 text-sm">
      {items.slice(0, 12).map((p) => (
        <li key={p.id} className="flex items-center justify-between gap-3 py-2">
          <Link href={`/products/${p.id}`} className="min-w-0 truncate hover:underline" title={p.name}>{p.name} <span className="font-mono text-xs text-stone-500">{p.sku}</span></Link>
          {detail && <span className="shrink-0 text-xs text-stone-500">{detail(p)}</span>}
        </li>
      ))}
      {items.length > 12 && <li className="py-2 text-xs text-stone-500">y {num(items.length - 12)} más…</li>}
    </ul>
  );
}

/** Salud del catálogo: qué arreglar para que el catálogo sea confiable, con el paso concreto para cada caso. */
export default async function CatalogHealth() {
  const ctx = await requireModule("products", "products.read");
  const h = await catalogHealth(ctx, ctx.org.slug);
  const showCost = !ctx.restricted("deny:costs");
  const tone = h.score >= 90 ? "text-emerald-600" : h.score >= 70 ? "text-amber-600" : "text-rose-600";
  const card = "rounded-2xl border border-[var(--ork-rule)] bg-white p-5";
  const h2 = "text-sm font-semibold uppercase tracking-[0.12em] text-stone-700";
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center gap-6">
        <div role="img" aria-label={`Salud del catálogo: ${h.score} %`} className={`grid h-28 w-28 shrink-0 place-items-center rounded-full ${tone}`} style={{ background: `conic-gradient(currentColor ${h.score * 3.6}deg, color-mix(in srgb, currentColor 14%, transparent) 0)` }}>
          <span className="grid h-[88px] w-[88px] place-items-center rounded-full bg-white text-2xl font-bold tabular-nums text-stone-900">{h.score}%</span>
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-stone-500"><Link href="/products" className="hover:underline">Productos</Link> /</p>
          <h1 className="font-display text-4xl uppercase leading-none tracking-tight">Salud del catálogo</h1>
          <p className="mt-2 max-w-2xl text-sm text-stone-600">
            {h.issues === 0 ? `Tus ${num(h.total)} productos están en orden.` : `${num(h.total)} productos revisados. Arregla lo de abajo, empezando por arriba: cada punto dice qué hacer y te lleva al lugar exacto.`}
          </p>
        </div>
      </div>

      <div className="space-y-6">
        <section className={card}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className={h2}>1 · Productos repetidos que deberían ser variantes</h2>
            <Badge tone={h.variantGroups.length ? "amber" : "emerald"}>{h.variantGroups.length ? `${h.variantGroups.length} grupos` : "Nada que agrupar"}</Badge>
          </div>
          <p className="mt-1 text-sm text-stone-500">El mismo producto en otra medida, talla o color está creado como producto aparte. Agrúpalos: conservan su SKU, existencias e historial, y en la lista verás uno solo con sus variantes.</p>
          {h.variantGroups.length > 0 && (
            <ul className="mt-3 grid gap-3 md:grid-cols-2">
              {h.variantGroups.slice(0, 12).map((g) => (
                <li key={g.items[0].id} className="rounded-xl border border-stone-200 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 font-medium">{g.root} <span className="text-xs font-normal text-stone-500">· {g.items.length} productos</span></p>
                    {ctx.can("products.write") && <Link href={`/products/${g.items[0].id}#variantes`} className="shrink-0 rounded-full bg-[var(--brand)] px-3 py-1 text-xs font-medium text-white hover:bg-[var(--ork-violet)]">Agrupar</Link>}
                  </div>
                  <p className="mt-1 truncate text-xs text-stone-500" title={g.items.map((i) => i.name).join(" · ")}>{g.items.map((i) => i.sku).join(" · ")}</p>
                </li>
              ))}
            </ul>
          )}
          {h.variantGroups.length > 12 && <p className="mt-2 text-xs text-stone-500">y {h.variantGroups.length - 12} grupos más…</p>}
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className={card}>
            <div className="flex items-baseline justify-between gap-2"><h2 className={h2}>2 · Se venden sin precio</h2><Badge tone={h.noPrice.length ? "rose" : "emerald"}>{num(h.noPrice.length)}</Badge></div>
            <p className="mt-1 text-sm text-stone-500">Están marcados para venta pero su precio es cero: saldrían gratis en una cotización.</p>
            {h.noPrice.length > 0 && <List items={h.noPrice} />}
          </section>
          {showCost && (
            <section className={card}>
              <div className="flex items-baseline justify-between gap-2"><h2 className={h2}>3 · Con existencias y sin costo</h2><Badge tone={h.noCost.length ? "amber" : "emerald"}>{num(h.noCost.length)}</Badge></div>
              <p className="mt-1 text-sm text-stone-500">Su inventario vale $0 en los informes y el margen sale en 100 %. Registra el costo en la ficha.</p>
              {h.noCost.length > 0 && <List items={h.noCost} detail={(p) => `${num(h.noCost.find((x) => x.id === p.id)?.stock)} und`} />}
            </section>
          )}
          {h.negative.length > 0 && (
            <section className={card}>
              <div className="flex items-baseline justify-between gap-2"><h2 className={h2}>Existencias negativas</h2><Badge tone="rose">{num(h.negative.length)}</Badge></div>
              <p className="mt-1 text-sm text-stone-500">Salió más de lo que había registrado. Revisa su Kardex y haz un ajuste con el conteo real.</p>
              <ul className="mt-3 divide-y divide-stone-100 text-sm">{h.negative.slice(0, 12).map((p) => <li key={p.id} className="flex justify-between gap-3 py-2"><Link href={`/products/${p.id}`} className="truncate hover:underline">{p.name}</Link><Link href={`/inventory/moves?product=${p.id}`} className="shrink-0 text-xs font-semibold text-[var(--ork-violet)] hover:underline">Ver Kardex →</Link></li>)}</ul>
            </section>
          )}
          <section className={card}>
            <div className="flex items-baseline justify-between gap-2"><h2 className={h2}>4 · Categorías por revisar</h2><Badge tone={h.badCategories.length ? "amber" : "emerald"}>{num(h.badCategories.length)}</Badge></div>
            <p className="mt-1 text-sm text-stone-500">La categoría debe decir <i>qué es</i> el producto. «Materia prima» o «Repuesto» dicen <i>para qué se usa</i>, y conviene un solo idioma.</p>
            {h.badCategories.length > 0 && (
              <ul className="mt-3 divide-y divide-stone-100 text-sm">
                {h.badCategories.map((c) => (
                  <li key={c.name} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <Link href={`/products?view=list&q=${encodeURIComponent(c.name)}`} className="font-medium hover:underline">{c.name} <span className="text-xs font-normal text-stone-500">· {num(c.count)} productos</span></Link>
                    <span className="text-xs text-stone-500">{c.issue}</span>
                  </li>
                ))}
              </ul>
            )}
            {h.uncategorized.length > 0 && <p className="mt-3 text-xs text-stone-500">Además, {num(h.uncategorized.length)} productos no tienen categoría.</p>}
          </section>
        </div>
      </div>
    </>
  );
}
