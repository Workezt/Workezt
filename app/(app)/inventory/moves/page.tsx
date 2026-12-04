import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn } from "@/components/ui";
import type { Prisma } from "@/lib/generated/prisma/client";
import { dateTime, num } from "@/lib/ui/format";
import { nowMs } from "@/lib/ui/clock";

export const metadata = { title: "Movimientos" };
const PAGE = 100;
const KARDEX_MAX = 500;
const PERIODS = [["1", "Hoy"], ["7", "7 días"], ["30", "30 días"], ["90", "90 días"], ["all", "Todo"]] as const;
const KINDS = [["", "Todos"], ["in", "Entradas"], ["out", "Salidas"], ["move", "Traslados"]] as const;
const TYPE_LABEL: Record<string, string> = { IN: "Recepción", OUT: "Despacho", ADJUST: "Ajuste", INTERNAL: "Traslado", PRODUCE: "Producción", CONSUME: "Consumo" };

/**
 * Movimientos de inventario (Kardex): qué entró, qué salió y qué se trasladó, con su documento de origen.
 * Con un producto elegido muestra su Kardex con el saldo después de cada movimiento.
 */
export default async function Moves({ searchParams }: PageProps<"/inventory/moves">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const productId = str("product");
  const whId = str("wh");
  const kind = KINDS.some(([k]) => k === str("t")) ? str("t") : "";
  const period = PERIODS.some(([k]) => k === str("d")) ? str("d") : productId ? "all" : "30";
  const q = str("q").trim().slice(0, 120);

  const [warehouses, locations, product] = await Promise.all([
    ctx.db.warehouse.findMany({ where: { active: true }, orderBy: { position: "asc" } }),
    ctx.db.location.findMany({ select: { id: true, name: true, kind: true, warehouseId: true } }),
    productId ? ctx.db.product.findUnique({ where: { id: productId }, select: { id: true, sku: true, name: true, unit: true, stock: true } }) : null,
  ]);
  const loc = new Map(locations.map((l) => [l.id, l]));
  const wh = warehouses.find((w) => w.id === whId);
  // Ubicaciones "propias": internas (de la bodega elegida, si hay una)
  const own = new Set(locations.filter((l) => l.kind === "INTERNAL" && (!wh || l.warehouseId === wh.id)).map((l) => l.id));
  const ownIds = [...own];

  const where: Prisma.StockMovementWhereInput = {};
  if (product) where.productId = product.id;
  else if (q) where.product = { OR: [{ name: { contains: q, mode: "insensitive" } }, { sku: { contains: q, mode: "insensitive" } }] };
  const dayStart = new Date(nowMs()); dayStart.setHours(0, 0, 0, 0);
  if (period !== "all") where.createdAt = { gte: period === "1" ? dayStart : new Date(nowMs() - Number(period) * 86400000) };
  // Entrada = llega a una ubicación propia desde fuera; salida = sale de una propia hacia fuera; traslado = entre propias
  const into = { toLocationId: { in: ownIds }, NOT: { fromLocationId: { in: ownIds } } };
  const outOf = { fromLocationId: { in: ownIds }, NOT: { toLocationId: { in: ownIds } } };
  const between = { fromLocationId: { in: ownIds }, toLocationId: { in: ownIds } };
  const scope: Prisma.StockMovementWhereInput = kind === "in" ? into : kind === "out" ? outOf : kind === "move" ? between : { OR: [{ fromLocationId: { in: ownIds } }, { toLocationId: { in: ownIds } }] };
  const fullWhere: Prisma.StockMovementWhereInput = { AND: [where, scope] };

  const requestedPage = Math.max(1, Number(str("page")) || 1);
  const [total, today] = await Promise.all([
    ctx.db.stockMovement.count({ where: fullWhere }),
    Promise.all([into, outOf, between].map((w) => ctx.db.stockMovement.aggregate({ where: { createdAt: { gte: dayStart }, ...(product ? { productId: product.id } : {}), ...w }, _count: { _all: true }, _sum: { quantity: true } }))),
  ]);
  const kardex = !!product;
  const pages = kardex ? 1 : Math.max(1, Math.ceil(total / PAGE));
  const page = Math.min(pages, requestedPage);
  const include = { product: { select: { id: true, sku: true, name: true, unit: true } } } as const;
  const anyOwn: Prisma.StockMovementWhereInput = { OR: [{ fromLocationId: { in: ownIds } }, { toLocationId: { in: ownIds } }] };
  // Kardex: se traen todos los movimientos del producto (para que el saldo sea correcto) y luego se filtra lo que se ve
  const all = kardex
    ? await ctx.db.stockMovement.findMany({ where: { productId: product!.id, ...anyOwn }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: KARDEX_MAX, include })
    : await ctx.db.stockMovement.findMany({ where: fullWhere, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE, take: PAGE, include });

  const delta = (m: { quantity: unknown; fromLocationId: string | null; toLocationId: string | null }) => {
    const fromOwn = !!m.fromLocationId && own.has(m.fromLocationId), toOwn = !!m.toLocationId && own.has(m.toLocationId);
    const qty = Number(m.quantity);
    return (toOwn ? qty : 0) - (fromOwn ? qty : 0);
  };
  const balances = new Map<string, number>();
  let moves = all;
  if (product) {
    let bal = wh
      ? Number((await ctx.db.stockQuant.aggregate({ where: { productId: product.id, locationId: { in: ownIds } }, _sum: { quantity: true } }))._sum.quantity ?? 0)
      : Number(product.stock);
    for (const m of all) { balances.set(m.id, bal); bal -= delta(m); }
    const since = where.createdAt ? (where.createdAt as { gte: Date }).gte.getTime() : 0;
    moves = all.filter((m) => {
      const d = delta(m);
      return m.createdAt.getTime() >= since && (!kind || (kind === "in" ? d > 0 : kind === "out" ? d < 0 : d === 0));
    });
  }
  const users = await ctx.db.membership.findMany({ where: { userId: { in: [...new Set(moves.map((m) => m.userId).filter((u): u is string => !!u))] } }, select: { userId: true, user: { select: { name: true } } } });
  const userName = new Map(users.map((u) => [u.userId, u.user.name]));

  const href = (o: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams();
    const cur: Record<string, string> = { product: productId, wh: whId, t: kind, d: str("d"), q };
    for (const [k, v] of Object.entries({ ...cur, ...o })) if (v !== undefined && v !== "") p.set(k, String(v));
    return p.size ? `/inventory/moves?${p}` : "/inventory/moves";
  };
  const chip = (on: boolean) => `rounded-full border px-3 py-1 text-sm transition ${on ? "border-transparent bg-[var(--brand)] font-medium text-white" : "border-stone-300 bg-white text-stone-700 hover:border-[var(--ork-violet)]"}`;
  const place = (id: string | null) => {
    const l = id ? loc.get(id) : undefined;
    if (!l) return "—";
    if (l.kind === "INTERNAL") return warehouses.find((w) => w.id === l.warehouseId)?.code ?? l.name;
    return { SUPPLIER: "Proveedor", CUSTOMER: "Cliente", PRODUCTION: "Producción", ADJUSTMENT: "Ajuste", TRANSIT: "En tránsito" }[l.kind] ?? l.name;
  };

  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl uppercase leading-none tracking-tight">{product ? "Kardex" : "Movimientos"}{wh && <span className="text-stone-400"> · {wh.name}</span>}</h1>
          <p className="mt-2 text-sm text-stone-600">
            {product
              ? <><Link href={`/products/${product.id}`} className="font-semibold hover:underline">{product.name}</Link> <span className="font-mono text-xs">{product.sku}</span> · existencia actual {num(product.stock)} {product.unit} · <Link href={href({ product: undefined, page: undefined })} className="underline">ver todos los productos</Link></>
              : "Todo lo que entró, salió o se trasladó, con el documento que lo originó. Elige un producto para ver su Kardex con saldo."}
          </p>
        </div>
      </div>

      {/* Resumen del día */}
      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        {([["Entradas hoy", today[0], "in", "text-emerald-700"], ["Salidas hoy", today[1], "out", "text-rose-700"], ["Traslados hoy", today[2], "move", "text-[var(--ork-purple)]"]] as const).map(([label, a, t, tone]) => (
          <Link key={label} href={href({ t, d: "1", page: undefined })} className="rounded-2xl border border-[var(--ork-rule)] bg-white p-4 transition hover:border-[var(--ork-violet)]">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-stone-500">{label}</p>
            <p className={`mt-1 text-2xl font-bold tabular-nums ${tone}`}>{num(a._count._all)} <span className="text-sm font-medium text-stone-500">movimientos</span></p>
            {product && <p className="text-xs text-stone-500">{num(a._sum.quantity)} {product.unit}</p>}
          </Link>
        ))}
      </div>

      {/* Filtros */}
      <div className="mb-4 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          {!product && (
            <form className="mr-2 flex items-center gap-2">
              {Object.entries({ wh: whId, t: kind, d: str("d") }).filter(([, v]) => v).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
              <input name="q" defaultValue={q} maxLength={120} aria-label="Buscar producto o SKU" placeholder="Buscar producto o SKU…" className="w-64 rounded-full border border-stone-300 bg-white px-4 py-1.5 text-sm" />
            </form>
          )}
          {KINDS.map(([k, l]) => <Link key={k || "all"} href={href({ t: k, page: undefined })} className={chip(kind === k)}>{l}</Link>)}
          <span className="mx-1 h-5 w-px bg-stone-200" />
          {PERIODS.map(([k, l]) => <Link key={k} href={href({ d: k, page: undefined })} className={chip(period === k)}>{l}</Link>)}
        </div>
        {warehouses.length > 1 && (
          <div className="flex flex-wrap items-center gap-2">
            {[{ id: "", code: "", name: "Todas las bodegas" }, ...warehouses].map((w) => (
              <Link key={w.id || "all"} href={href({ wh: w.id, page: undefined })} title={w.name} className={chip(whId === w.id)}>{w.code ? <><span className="font-mono text-xs opacity-80">{w.code}</span> {w.name}</> : w.name}</Link>
            ))}
          </div>
        )}
      </div>

      <div className="overflow-x-auto rounded-2xl border border-[var(--ork-rule)] bg-white">
        <table className="w-full min-w-[760px] text-sm">
          <thead>
            <tr className="border-b border-stone-200 text-left text-[13px] font-semibold text-stone-800">
              <th className="px-4 py-3">Fecha</th>{!product && <th className="px-3 py-3">Producto</th>}<th className="px-3 py-3">Movimiento</th><th className="px-3 py-3">Desde → Hacia</th>
              <th className="px-3 py-3 text-right">Cantidad</th>{product && <th className="px-3 py-3 text-right">Saldo</th>}<th className="px-3 py-3">Documento</th><th className="px-3 py-3">Responsable</th>
            </tr>
          </thead>
          <tbody>
            {moves.map((m) => {
              const d = delta(m);
              return (
                <tr key={m.id} className="border-b border-stone-100">
                  <td className="whitespace-nowrap px-4 py-2 text-stone-600">{dateTime(m.createdAt)}</td>
                  {!product && <td className="px-3 py-2"><Link href={href({ product: m.product.id, q: undefined, page: undefined })} className="font-medium hover:underline" title="Ver Kardex">{m.product.name}</Link> <span className="font-mono text-xs text-stone-500">{m.product.sku}</span></td>}
                  <td className="px-3 py-2">{d > 0 ? "Entrada" : d < 0 ? "Salida" : "Traslado"} <span className="text-xs text-stone-500">· {TYPE_LABEL[m.type] ?? m.type}</span></td>
                  <td className="whitespace-nowrap px-3 py-2 text-stone-600">{place(m.fromLocationId)} → {place(m.toLocationId)}</td>
                  <td className={`whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums ${d > 0 ? "text-emerald-700" : d < 0 ? "text-rose-700" : ""}`}>{d > 0 ? "+" : d < 0 ? "−" : ""}{num(Number(m.quantity))} <span className="text-xs font-normal text-stone-500">{m.product.unit}</span></td>
                  {product && <td className="px-3 py-2 text-right tabular-nums">{num(balances.get(m.id) ?? 0)}</td>}
                  <td className="px-3 py-2">{m.transferId ? <Link href={`/inventory/transfers/${m.transferId}`} className="text-[var(--ork-violet)] hover:underline">{m.reference ?? "Ver"}</Link> : m.reference ?? "—"}</td>
                  <td className="px-3 py-2 text-stone-600">{m.userId ? userName.get(m.userId) ?? "—" : "Sistema"}</td>
                </tr>
              );
            })}
            {moves.length === 0 && <tr><td colSpan={8} className="py-12 text-center text-stone-500">No hay movimientos con estos filtros.</td></tr>}
          </tbody>
        </table>
        {kardex && all.length >= KARDEX_MAX && <p className="border-t border-stone-100 px-4 py-3 text-sm text-stone-500">Se muestran los {KARDEX_MAX} movimientos más recientes.</p>}
        {!kardex && pages > 1 && (
          <div className="flex items-center justify-between border-t border-stone-100 px-4 py-3 text-sm">
            {page > 1 ? <Link href={href({ page: page - 1 })} className={btn.small}>← Anterior</Link> : <span />}
            <span className="text-stone-500">Página {page} de {pages} · {num(total)} movimientos</span>
            {page < pages ? <Link href={href({ page: page + 1 })} className={btn.small}>Siguiente →</Link> : <span />}
          </div>
        )}
      </div>
    </>
  );
}
