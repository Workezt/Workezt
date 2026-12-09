import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { operationalProducts } from "@/lib/apps/operational-products";
import { stockAt, totalOf } from "@/lib/apps/stock-at";
import { btn } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";

export const metadata = { title: "Existencias a una fecha" };
const PAGE = 100;

/** Fin del día `ymd` en la zona horaria de la empresa (p. ej. 2026-06-30 23:59:59.999 en Bogotá). */
function endOfDay(ymd: string, tz: string) {
  const off = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(new Date(`${ymd}T12:00:00Z`)).find((p) => p.type === "timeZoneName")?.value.replace("GMT", "") || "+00:00";
  return new Date(`${ymd}T23:59:59.999${off}`);
}

/**
 * Existencias a una fecha pasada (por ejemplo, el cierre de mes): cuánto había de cada producto
 * en cada almacén ese día, y su valor al costo actual.
 */
export default async function StockAtDate({ searchParams }: PageProps<"/inventory/at">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const tz = "America/Bogota"; // la app formatea fechas en hora de Colombia
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  // Una fecha imposible (2025-13-45) se ignora: rompería el cálculo
  const day = /^\d{4}-\d{2}-\d{2}$/.test(str("d")) && !Number.isNaN(new Date(`${str("d")}T00:00:00Z`).getTime()) && str("d") < today ? str("d") : "";
  const q = str("q").trim().slice(0, 120).toLowerCase();
  const whId = str("wh");
  const page = Math.max(1, Number(str("page")) || 1);
  const showCost = !ctx.restricted("deny:costs");

  // También las archivadas: una bodega cerrada hoy pudo tener existencias ese día
  const allWarehouses = await ctx.db.warehouse.findMany({ orderBy: [{ active: "desc" }, { position: "asc" }], select: { id: true, code: true, name: true, active: true } });
  const warehouses = allWarehouses.filter((w) => w.active);
  const current = warehouses.find((w) => w.id === whId);

  const href = (o: Record<string, string | number>) => {
    const u = new URLSearchParams({ ...(day ? { d: day } : {}), ...(q ? { q } : {}), ...(current ? { wh: current.id } : {}), ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)])) });
    for (const [k, v] of [...u]) if (!v || (k === "page" && v === "1")) u.delete(k);
    const s = u.toString();
    return `/inventory/at${s ? `?${s}` : ""}`;
  };
  const chip = (on: boolean) => `rounded-full border px-3.5 py-1.5 text-sm transition ${on ? "border-transparent bg-[var(--brand)] font-medium text-white" : "border-stone-300 bg-white text-stone-700 hover:border-[var(--ork-violet)] hover:text-[var(--ork-violet)]"}`;

  const header = (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="text-sm text-stone-500"><Link href="/inventory" className="hover:underline">Existencias</Link> ›</p>
        <h1 className="font-display text-4xl uppercase leading-none tracking-tight">Existencias a una fecha</h1>
        <p className="mt-2 text-sm text-stone-600">Cuánto había de cada producto al cierre de un día pasado, por ejemplo para un cierre de mes.</p>
      </div>
      <form className="flex items-end gap-2" action="/inventory/at">
        {current && <input type="hidden" name="wh" value={current.id} />}
        <label className="text-xs text-stone-600">Al cierre del día
          <input type="date" name="d" defaultValue={day} max={today} required className="block rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm" />
        </label>
        <button className={btn.primary}>Ver</button>
      </form>
    </div>
  );
  if (!day) return (
    <>
      {header}
      <div className="rounded-2xl border border-dashed border-stone-300 bg-white px-6 py-14 text-center">
        <p className="font-medium">Elige una fecha para ver las existencias de ese día.</p>
        <p className="mt-2 text-sm text-stone-500">Para hoy usa <Link href="/inventory" className="text-[var(--ork-violet)] underline">Existencias</Link>.</p>
      </div>
    </>
  );

  const at = endOfDay(day, tz);
  const [{ stock, movesAfter }, products] = await Promise.all([
    stockAt(ctx, at, current?.id),
    ctx.db.product.findMany({ where: { ...operationalProducts(ctx.org.slug), kind: "GOODS" }, select: { id: true, sku: true, name: true, unit: true, cost: true, stock: true }, orderBy: [{ name: "asc" }, { id: "asc" }] }),
  ]);
  const held = new Set([...stock.values()].flatMap((m) => [...m].filter(([, q]) => Math.abs(q) > 1e-9).map(([w]) => w)));
  const cols = current ? [current] : allWarehouses.filter((w) => w.active || held.has(w.id));
  const rows = products
    .map((p) => ({ ...p, then: totalOf(stock.get(p.id)), now: current ? null : Number(p.stock) }))
    .filter((p) => Math.abs(p.then) > 1e-9 && (!q || `${p.name} ${p.sku}`.toLowerCase().includes(q)));
  const value = rows.reduce((s, p) => s + p.then * Number(p.cost), 0);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const p = Math.min(page, pages);

  return (
    <>
      {header}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {[{ id: "", code: "", name: "Todas las bodegas" }, ...warehouses].map((w) => (
          <Link key={w.id || "all"} href={href({ wh: w.id, page: 1 })} title={w.name} className={chip(w.id === (current?.id ?? ""))}>
            {w.id ? <><span className="font-mono text-xs opacity-80">{w.code}</span> {w.name}</> : w.name}
          </Link>
        ))}
      </div>
      <form className="mb-4 flex flex-wrap items-center gap-3" action="/inventory/at">
        <input type="hidden" name="d" value={day} />
        {current && <input type="hidden" name="wh" value={current.id} />}
        <input name="q" defaultValue={q} maxLength={120} placeholder="Buscar producto o SKU…" aria-label="Buscar producto" className="w-full max-w-xs rounded-full border border-stone-300 bg-white px-4 py-2 text-sm" />
        <span className="text-sm text-stone-600">
          <b>{num(rows.length)}</b> productos con existencias el {date(at)}
          {showCost && <> · valor {money(value, ctx.org.currency)} <span className="text-stone-500">(al costo actual)</span></>}
        </span>
      </form>

      <div className="overflow-x-auto rounded-2xl border border-[var(--ork-rule)] bg-white">
        <table className="w-full min-w-[640px] text-sm">
          <thead><tr className="border-b border-stone-200 text-left text-[13px] font-semibold text-stone-800">
            <th className="px-4 py-3">Producto</th>
            {cols.length > 1 && cols.map((w) => <th key={w.id} className="px-3 py-3 text-right font-normal text-stone-500" title={w.active ? w.name : `${w.name} (archivada)`}>{w.code}{!w.active && " *"}</th>)}
            <th className="px-3 py-3 text-right">Ese día</th>
            {!current && <th className="px-3 py-3 text-right" title="Existencias de hoy, para comparar">Hoy</th>}
            {showCost && <th className="px-3 py-3 text-right">Valor</th>}
          </tr></thead>
          <tbody>
            {rows.slice((p - 1) * PAGE, p * PAGE).map((r) => (
              <tr key={r.id} className="border-b border-stone-100">
                <td className="px-4 py-2.5"><Link href={`/inventory/moves?product=${r.id}`} className="font-medium hover:underline" title="Ver movimientos">{r.name}</Link><p className="font-mono text-xs text-stone-500">{r.sku}</p></td>
                {cols.length > 1 && cols.map((w) => { const v = stock.get(r.id)?.get(w.id) ?? 0; return <td key={w.id} className={`px-3 py-2.5 text-right tabular-nums ${v ? "text-stone-600" : "text-stone-300"}`}>{num(v)}</td>; })}
                <td className={`px-3 py-2.5 text-right font-semibold tabular-nums ${r.then < 0 ? "text-rose-700" : ""}`}>{num(r.then)} <span className="text-xs font-normal text-stone-500">{r.unit}</span></td>
                {r.now !== null && <td className={`px-3 py-2.5 text-right tabular-nums ${r.now === r.then ? "text-stone-400" : "text-stone-600"}`}>{num(r.now)}</td>}
                {showCost && <td className="px-3 py-2.5 text-right tabular-nums text-stone-600">{money(r.then * Number(r.cost), ctx.org.currency)}</td>}
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={cols.length + 4} className="py-10 text-center text-stone-500">No había existencias{q ? " que coincidan" : ""} ese día.</td></tr>}
          </tbody>
        </table>
        {pages > 1 && (
          <div className="flex items-center justify-between border-t border-stone-100 px-4 py-3 text-sm">
            {p > 1 ? <Link href={href({ page: p - 1 })} className={btn.small}>← Anterior</Link> : <span />}
            <span className="text-stone-500">Página {p} de {pages}</span>
            {p < pages ? <Link href={href({ page: p + 1 })} className={btn.small}>Siguiente →</Link> : <span />}
          </div>
        )}
      </div>
      <p className="mt-3 text-xs text-stone-500">Se calcula desde las existencias de hoy deshaciendo los {num(movesAfter)} movimientos registrados después de esa fecha. Las cantidades cargadas sin movimiento (por ejemplo, una importación inicial) se cuentan como si ya estuvieran.</p>
    </>
  );
}
