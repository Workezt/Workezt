import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { canSeeTransfer } from "@/lib/apps/crm";
import { dateTime, num } from "@/lib/ui/format";
import { OP_KIND, TRANSFER_STATUS } from "@/lib/ui/stock-labels";
import { PrintButton } from "../../production-runs/print-button";

export const metadata = { title: "Remisión" };

/** Remisión de una transferencia para acompañar la mercancía: productos, lotes y firmas de quien entrega y recibe. */
export default async function PrintTransfer({ params }: PageProps<"/print/transfers/[id]">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const { id } = await params;
  const t = await ctx.db.transfer.findUnique({ where: { id }, include: { lines: true, operationType: true } });
  if (!t || !(await canSeeTransfer(ctx, t.id))) notFound();
  const arrival = await ctx.db.transfer.findFirst({ where: { sourceType: "transit", sourceId: t.id }, orderBy: { createdAt: "asc" } });
  const sent = t.sourceType === "transit" && t.sourceId ? await ctx.db.transfer.findUnique({ where: { id: t.sourceId }, include: { lines: true } }) : null;
  const [locations, products] = await Promise.all([
    ctx.db.location.findMany({ where: { id: { in: [(sent ?? t).srcLocationId, (arrival ?? t).destLocationId] } }, include: { warehouse: true } }),
    ctx.db.product.findMany({ where: { id: { in: t.lines.map((l) => l.productId) } }, select: { id: true, sku: true, name: true, unit: true } }),
  ]);
  const prod = new Map(products.map((p) => [p.id, p]));
  const place = (locId: string) => {
    const l = locations.find((x) => x.id === locId);
    return (
      <>
        <p className="text-sm font-semibold">{l?.warehouse ? `${l.warehouse.code} · ${l.warehouse.name}` : t.partnerName ?? l?.name}</p>
        {l?.warehouse?.address && <p>{l.warehouse.address}</p>}
        {l?.warehouse?.contact && <p>{l.warehouse.contact}</p>}
      </>
    );
  };
  const lots = (v: unknown) => (Array.isArray(v) && v.length ? <LotList items={v as { name: string | null; qty: number }[]} /> : null);
  const th = "border border-stone-400 px-2 py-1.5 text-left font-semibold";
  const tc = "border border-stone-300 px-2 py-1.5 align-top";
  return (
    <main className="mx-auto max-w-[900px] bg-white p-8 text-xs text-stone-900 print:p-0">
      <header className="mb-5 flex items-end justify-between border-b-2 border-stone-800 pb-2">
        <div>
          <p className="text-xs uppercase tracking-widest text-stone-500">{ctx.org.name}</p>
          <h1 className="font-display text-3xl leading-none">Remisión {t.number}</h1>
          <p className="mt-1">{OP_KIND[t.operationType.kind]} · {sent && !["done", "canceled"].includes(t.status) ? "En camino" : TRANSFER_STATUS[t.status]?.label} · {dateTime(t.doneAt ?? t.scheduledAt)}</p>
        </div>
        <PrintButton />
      </header>
      <section className="mb-5 grid grid-cols-2 gap-6">
        <div><p className="text-stone-500">Sale de</p>{place((sent ?? t).srcLocationId)}</div>
        <div><p className="text-stone-500">Llega a</p>{place((arrival ?? t).destLocationId)}</div>
      </section>
      {t.origin && <p className="mb-4">Referencia: {t.origin}</p>}
      <table className="w-full border-collapse">
        <thead className="bg-stone-100"><tr>{["#", "Referencia", "Producto", "Lotes o series", "Cantidad", "Recibido"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
        <tbody>{t.lines.map((l, i) => {
          const p = prod.get(l.productId);
          return (
            <tr key={l.id} className="break-inside-avoid">
              <td className={tc}>{i + 1}</td><td className={`${tc} font-mono`}>{p?.sku}</td><td className={tc}>{p?.name}</td><td className={`${tc} font-mono`}>{lots(l.lots) ?? lots(sent?.lines.find((x) => x.id === l.sourceLineId)?.lots)}</td>
              <td className={`${tc} text-right tabular-nums`}>{num(l.quantity)} {p?.unit}</td><td className={`${tc} w-24`} />
            </tr>
          );
        })}</tbody>
      </table>
      <footer className="mt-20 grid grid-cols-3 gap-10">{["Entrega", "Transporta", "Recibe"].map((x) => <div key={x} className="border-t border-stone-500 pt-1">{x}: nombre, firma y fecha</div>)}</footer>
    </main>
  );
}

/**
 * Lotes y series legibles en papel: las series consecutivas de una unidad (…-0001, …-0002, …) se agrupan
 * en un rango «…-0001 a 0050 · 50 series»; los lotes muestran su cantidad. Un renglón por grupo.
 */
function LotList({ items }: { items: { name: string | null; qty: number }[] }) {
  type Run = { prefix: string; width: number; from: number; to: number; first: string };
  const out: (Run | { name: string; qty: number })[] = [];
  for (const it of items) {
    const name = it.name ?? "Sin lote";
    const m = Number(it.qty) === 1 ? /^(.*?)(\d+)$/.exec(name) : null;
    const last = out[out.length - 1];
    if (m && last && "prefix" in last && last.prefix === m[1] && last.width === m[2].length && Number(m[2]) === last.to + 1) { last.to += 1; continue; }
    out.push(m ? { prefix: m[1], width: m[2].length, from: Number(m[2]), to: Number(m[2]), first: name } : { name, qty: Number(it.qty) });
  }
  return (
    <ul className="space-y-0.5">
      {out.map((g, i) => (
        <li key={i}>
          {"prefix" in g
            ? g.to > g.from
              ? <>{g.first} a {String(g.to).padStart(g.width, "0")} <span className="font-sans text-stone-500">· {num(g.to - g.from + 1)} series</span></>
              : g.first
            : <>{g.name} <span className="font-sans text-stone-500">· {num(g.qty)}</span></>}
        </li>
      ))}
    </ul>
  );
}
