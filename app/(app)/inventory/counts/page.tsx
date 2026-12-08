import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { operationalProducts } from "@/lib/apps/operational-products";
import type { Prisma } from "@/lib/generated/prisma/client";
import { num } from "@/lib/ui/format";
import { canReceiveAt, receiverNames } from "@/lib/apps/stock";
import { CountSheet } from "./count-sheet";

export const metadata = { title: "Conteo físico · Inventario" };
const MAX = 300;

/** Conteo físico guiado por almacén: buscar, contar, ver diferencias y aplicar solo los ajustes necesarios. */
export default async function Counts({ searchParams }: PageProps<"/inventory/counts">) {
  const ctx = await requireModule("inventory", "inventory.write");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 80) : "";
  const all = sp.all === "1";
  const warehouses = await ctx.db.warehouse.findMany({ where: { active: true }, orderBy: { position: "asc" } });
  // Sin almacén elegido: abre en el que tiene más productos con existencias (no en uno vacío)
  let wh = warehouses.find((w) => w.id === sp.wh);
  if (!wh && warehouses.length > 1) {
    const used = await ctx.db.stockQuant.groupBy({ by: ["locationId"], where: { locationId: { in: warehouses.map((w) => w.stockLocationId!).filter(Boolean) }, quantity: { not: 0 } }, _count: { _all: true } });
    const busiest = used.sort((a, b) => b._count._all - a._count._all)[0];
    wh = warehouses.find((w) => w.stockLocationId === busiest?.locationId);
  }
  wh ??= warehouses[0];
  if (!wh) return <p className="py-16 text-center text-stone-500">Crea un almacén antes de contar.</p>;

  // Por defecto: lo que tiene existencias en el almacén. «Todos» incluye lo que debería estar y no aparece.
  const where: Prisma.ProductWhereInput = { ...operationalProducts(ctx.org.slug), active: true, kind: "GOODS" };
  const and: Prisma.ProductWhereInput[] = [];
  if (!all && !q) and.push({ quants: { some: { locationId: wh.stockLocationId!, quantity: { not: 0 } } } });
  if (q) and.push({ OR: [{ name: { contains: q, mode: "insensitive" } }, { sku: { contains: q, mode: "insensitive" } }, { barcode: { contains: q, mode: "insensitive" } }, { category: { contains: q, mode: "insensitive" } }] });
  if (and.length) where.AND = and;
  const [total, products] = await Promise.all([
    ctx.db.product.count({ where }),
    ctx.db.product.findMany({ where, orderBy: { name: "asc" }, take: MAX, select: { id: true, sku: true, name: true, unit: true, cost: true } }),
  ]);
  const quants = await ctx.db.stockQuant.findMany({ where: { locationId: wh.stockLocationId!, productId: { in: products.map((p) => p.id) } }, select: { productId: true, quantity: true } });
  const qty = new Map(quants.map((x) => [x.productId, Number(x.quantity)]));
  const showCost = !ctx.restricted("deny:costs");
  const owner = canReceiveAt(ctx, wh) ? "" : await receiverNames(ctx, wh.receiverIds);
  const href = (o: Record<string, string>) => { const p = new URLSearchParams({ wh: wh.id, ...(q ? { q } : {}), ...(all ? { all: "1" } : {}), ...o }); for (const [k, v] of [...p]) if (!v) p.delete(k); return `/inventory/counts?${p}`; };
  const chip = (on: boolean) => `rounded-full border px-3.5 py-1.5 text-sm transition ${on ? "border-transparent bg-[var(--brand)] font-medium text-white" : "border-stone-300 bg-white text-stone-700 hover:border-[var(--ork-violet)]"}`;

  return (
    <>
      <div className="mb-5">
        <p className="text-sm text-stone-500"><Link href="/inventory" className="hover:underline">Existencias</Link> /</p>
        <h1 className="font-display text-4xl uppercase leading-none tracking-tight">Conteo físico</h1>
        <p className="mt-2 max-w-3xl text-sm text-stone-600">Elige el almacén, escribe lo que encuentras y revisa las diferencias antes de aplicar. Deja en blanco lo que no contaste: no se toca.</p>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {warehouses.map((w) => <Link key={w.id} href={href({ wh: w.id })} className={chip(w.id === wh.id)}><span className="font-mono text-xs opacity-80">{w.code}</span> {w.name}</Link>)}
      </div>
      <form className="mb-4 flex flex-wrap items-center gap-2">
        <input type="hidden" name="wh" value={wh.id} />
        <input name="q" defaultValue={q} placeholder="Buscar o escanear código…" aria-label="Buscar producto para contar" autoFocus className="w-full max-w-xs rounded-full border border-stone-300 bg-white px-4 py-2 text-sm" />
        <Link href={href({ all: "" , q: "" })} className={chip(!all && !q)}>Con existencias aquí</Link>
        <Link href={href({ all: "1", q: "" })} className={chip(all && !q)}>Todos los productos</Link>
        <span className="text-sm text-stone-500">{num(total)} productos{total > MAX && ` · se muestran ${MAX}: busca para acotar`}</span>
      </form>
      {owner ? <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{wh.name} la maneja <b>{owner}</b>: solo esa persona puede contar y ajustar sus existencias.</p> : products.length === 0 ? <p className="py-12 text-center text-stone-500">No hay productos para contar con este filtro.</p> : (
        <CountSheet key={`${wh.id}-${q}-${all}`} warehouseId={wh.id} showCost={showCost} currency={ctx.org.currency}
          rows={products.map((p) => ({ id: p.id, sku: p.sku, name: p.name, unit: p.unit, system: qty.get(p.id) ?? 0, cost: showCost ? Number(p.cost) : 0 }))} />
      )}
    </>
  );
}
