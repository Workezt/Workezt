import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import type { Prisma } from "@/lib/generated/prisma/client";
import { Badge, Card, PageHeader, Table, td } from "@/components/ui";
import { date, num } from "@/lib/ui/format";
import { nowMs } from "@/lib/ui/clock";

export const metadata = { title: "Lotes y series" };
const VIEWS = [["", "Con existencia"], ["expiring", "Vencen en 30 días"], ["expired", "Vencidos con existencia"], ["all", "Todos"]] as const;

/** Lotes y números de serie: existencia por ubicación, vencimientos y acceso a la trazabilidad de cada uno. */
export default async function Lots({ searchParams }: PageProps<"/inventory/lots">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const q = str("q").trim().slice(0, 80);
  const view = VIEWS.some(([k]) => k === str("view")) ? str("view") : "";
  const productId = str("product");
  const now = new Date(nowMs());
  const soon = new Date(nowMs() + 30 * 864e5);

  const internal = (await ctx.db.location.findMany({ where: { kind: "INTERNAL" }, select: { id: true, name: true } }));
  const locName = new Map(internal.map((l) => [l.id, l.name]));
  const where: Prisma.StockLotWhereInput = {
    ...(productId ? { productId } : {}),
    ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { product: { OR: [{ name: { contains: q, mode: "insensitive" } }, { sku: { contains: q, mode: "insensitive" } }] } }] } : {}),
    ...(view === "expiring" ? { expiresAt: { gte: now, lte: soon } } : view === "expired" ? { expiresAt: { lt: now } } : {}),
    ...(view !== "all" ? { quants: { some: { quantity: { gt: 0 }, locationId: { in: internal.map((l) => l.id) } } } } : {}),
  };
  const [lots, tracked, total] = await Promise.all([
    ctx.db.stockLot.findMany({ where, include: { product: { select: { id: true, sku: true, name: true, unit: true, tracking: true } }, quants: { where: { quantity: { not: 0 } } } }, orderBy: [{ expiresAt: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }], take: 300 }),
    ctx.db.product.count({ where: { tracking: { in: ["lot", "serial"] } } }),
    ctx.db.stockLot.count({ where }),
  ]);
  const product = productId ? await ctx.db.product.findUnique({ where: { id: productId }, select: { name: true, sku: true } }) : null;
  const href = (o: Record<string, string>) => {
    const u = new URLSearchParams({ ...(q ? { q } : {}), ...(view ? { view } : {}), ...(productId ? { product: productId } : {}), ...o });
    for (const [k, v] of [...u]) if (!v) u.delete(k);
    return `/inventory/lots${u.size ? `?${u}` : ""}`;
  };

  return (
    <>
      <PageHeader title="Lotes y series" subtitle={`Trazabilidad de los productos con seguimiento (${num(tracked)} producto${tracked === 1 ? "" : "s"}). Actívalo en la ficha del producto → Trazabilidad.`} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {VIEWS.map(([k, label]) => <Link key={k} href={href({ view: k })} className={`rounded-full border px-3 py-1 text-xs ${view === k ? "border-[var(--ork-violet)] bg-[var(--ork-violet)] text-white" : "border-stone-300 bg-white hover:border-[var(--ork-violet)]"}`}>{label}</Link>)}
        {product && <Link href={href({ product: "" })} className="rounded-full bg-slate-100 px-3 py-1 text-xs">{product.sku} · {product.name} ✕</Link>}
        <form className="ml-auto">
          {view && <input type="hidden" name="view" value={view} />}
          {productId && <input type="hidden" name="product" value={productId} />}
          <input name="q" defaultValue={q} placeholder="Lote, serie, producto o SKU…" aria-label="Buscar lotes" className="w-72 rounded-full border border-stone-300 bg-white px-4 py-2 text-sm" />
        </form>
      </div>
      <Card padded={false}>
        <Table head={["Lote / serie", "Producto", "Existencia por ubicación", "Total", "Vence", "Creado"]} empty={lots.length === 0}>
          {lots.map((l) => {
            const inStock = l.quants.filter((x) => locName.has(x.locationId));
            const qty = inStock.reduce((s, x) => s + Number(x.quantity), 0);
            const expired = l.expiresAt && l.expiresAt < now;
            return (
              <tr key={l.id}>
                <td className={td}><Link href={`/inventory/lots/${l.id}`} className="font-mono text-sm font-semibold text-[var(--ork-violet)] hover:underline">{l.name}</Link>
                  <p className="text-[11px] text-slate-400">{l.product.tracking === "serial" ? "Serie" : "Lote"}</p></td>
                <td className={td}><Link href={href({ product: l.product.id })} className="hover:underline">{l.product.name}</Link><p className="font-mono text-xs text-slate-400">{l.product.sku}</p></td>
                <td className={`${td} text-xs`}>{inStock.length ? inStock.map((x) => <p key={x.id}>{locName.get(x.locationId)}: {num(x.quantity)}</p>) : <span className="text-slate-400">Sin existencia</span>}</td>
                <td className={`${td} tabular-nums font-medium`}>{num(qty)} {l.product.unit}</td>
                <td className={td}>{l.expiresAt ? <Badge tone={expired ? "rose" : l.expiresAt < soon ? "amber" : "slate"}>{expired ? "Vencido " : ""}{date(l.expiresAt)}</Badge> : <span className="text-slate-400">—</span>}</td>
                <td className={`${td} text-xs text-slate-500`}>{date(l.createdAt)}</td>
              </tr>
            );
          })}
        </Table>
        {total > lots.length && <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">Mostrando {lots.length} de {num(total)}. Busca o filtra para ver otros.</p>}
      </Card>
    </>
  );
}
