import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { operationalProducts } from "@/lib/apps/operational-products";
import { availabilityFor, emptyAvailability } from "@/lib/apps/availability";
import { BarChart } from "@/components/charts";
import { Badge } from "@/components/ui";
import { date, dateTime, money, num } from "@/lib/ui/format";
import { nowMs } from "@/lib/ui/clock";

export const metadata = { title: "Resumen · Inventario" };
const DAY = 86400000;

/** Indicador del resumen: valor grande, explicación corta y enlace al detalle. */
function Kpi({ label, value, hint, href, tone = "" }: { label: string; value: string; hint?: string; href: string; tone?: string }) {
  return (
    <Link href={href} className="rounded-2xl border border-[var(--ork-rule)] bg-white p-4 transition hover:border-[var(--ork-violet)] hover:shadow-sm">
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-stone-500">{label}</p>
      <p className={`mt-2 text-2xl font-semibold leading-none tracking-tight tabular-nums ${tone}`}>{value}</p>
      {hint && <p className="mt-1.5 text-xs text-stone-500">{hint}</p>}
    </Link>
  );
}

/**
 * Resumen de inventario: responde de un vistazo qué hay, cuánto vale, cuánto se puede vender,
 * qué está prometido, qué viene en camino y qué necesita atención hoy.
 */
export default async function InventorySummary() {
  const ctx = await requireModule("inventory", "inventory.read");
  const showCost = !ctx.restricted("deny:costs");
  const cur = ctx.org.currency;
  const now = nowMs();
  const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
  const since = new Date(dayStart.getTime() - 13 * DAY);

  const [products, avail, warehouses, locations, quants, moves, arrivals] = await Promise.all([
    ctx.db.product.findMany({ where: { ...operationalProducts(ctx.org.slug), active: true, kind: "GOODS" }, select: { id: true, sku: true, name: true, unit: true, cost: true, price: true, stock: true, minStock: true, canBeSold: true } }),
    availabilityFor(ctx),
    ctx.db.warehouse.findMany({ where: { active: true }, orderBy: { position: "asc" } }),
    ctx.db.location.findMany({ select: { id: true, kind: true, warehouseId: true } }),
    ctx.db.stockQuant.findMany({ where: { location: { kind: { in: ["INTERNAL", "TRANSIT"] } }, quantity: { not: 0 } }, select: { productId: true, quantity: true, location: { select: { warehouseId: true, kind: true } } } }),
    ctx.db.stockMovement.findMany({ where: { createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, select: { id: true, quantity: true, fromLocationId: true, toLocationId: true, createdAt: true, reference: true, transferId: true, product: { select: { id: true, name: true, unit: true } } } }),
    ctx.db.transfer.findMany({ where: { status: { in: ["draft", "waiting", "ready"] }, operationType: { kind: { in: ["RECEIPT", "MANUFACTURING"] } } }, orderBy: { scheduledAt: "asc" }, take: 6, include: { lines: { select: { quantity: true, doneQty: true } } } }),
  ]);
  // Propias: bodegas y «en camino» (despachar a otra bodega es un traslado, no una salida)
  const internal = new Set(locations.filter((l) => l.kind === "INTERNAL" || l.kind === "TRANSIT").map((l) => l.id));
  const a = (id: string) => avail.get(id) ?? emptyAvailability;
  const n = (v: unknown) => Number(v ?? 0);

  // ── Indicadores ──
  let costValue = 0, saleValue = 0, committedValue = 0, incomingValue = 0, withStock = 0, noCost = 0;
  for (const p of products) {
    const x = a(p.id), stock = n(p.stock);
    if (stock > 0) withStock++;
    if (stock > 0 && !(n(p.cost) > 0)) noCost++;
    costValue += stock * n(p.cost);
    if (p.canBeSold) saleValue += Math.max(0, stock - x.committed) * n(p.price);
    committedValue += x.committed * n(p.price);
    incomingValue += x.incoming * n(p.cost);
  }
  // Lo que va en camino entre bodegas sigue siendo de la empresa: suma al valor aunque no esté en ninguna bodega
  const costOf = new Map(products.map((p) => [p.id, n(p.cost)]));
  const transitValue = quants.filter((q) => q.location.kind === "TRANSIT").reduce((s, q) => s + n(q.quantity) * (costOf.get(q.productId) ?? 0), 0);
  costValue += transitValue;
  const committedUnits = [...avail.values()].reduce((s, x) => s + x.committed, 0);
  const incomingUnits = [...avail.values()].reduce((s, x) => s + x.incoming, 0);
  const nextArrival = [...avail.values()].map((x) => x.nextArrival).filter((d): d is Date => !!d).sort((x, y) => x.getTime() - y.getTime())[0];

  // ── Necesita atención (lo más urgente primero) ──
  type Alert = { tone: string; label: string; product: (typeof products)[number]; detail: string; href: string; rank: number };
  const alerts: Alert[] = [];
  for (const p of products) {
    const x = a(p.id), stock = n(p.stock), min = n(p.minStock);
    if (x.committed > 0 && x.committed > stock) alerts.push({ rank: 0, tone: "rose", label: "No alcanza para despachar", product: p, detail: `Prometido ${num(x.committed)} · hay ${num(stock)}${x.incoming ? ` · llegan ${num(x.incoming)}` : ""}`, href: `/inventory?q=${encodeURIComponent(p.sku)}` });
    else if (stock < 0) alerts.push({ rank: 1, tone: "rose", label: "Existencia negativa", product: p, detail: `${num(stock)} ${p.unit}: revisa los últimos movimientos`, href: `/inventory/moves?product=${p.id}` });
    else if (min > 0 && x.available < min && x.available + x.incoming < min) alerts.push({ rank: 2, tone: "amber", label: "Bajo el mínimo, nada en camino", product: p, detail: `Disponible ${num(x.available)} · mínimo ${num(min)}`, href: "/inventory/replenishment" });
    else if (showCost && stock > 0 && !(n(p.cost) > 0)) alerts.push({ rank: 3, tone: "slate", label: "Sin costo", product: p, detail: `${num(stock)} ${p.unit} que no suman al valor del inventario`, href: `/products/${p.id}` });
  }
  alerts.sort((x, y) => x.rank - y.rank || x.product.name.localeCompare(y.product.name));

  // ── Movimientos de los últimos 14 días ──
  const days = Array.from({ length: 14 }, (_, i) => new Date(since.getTime() + i * DAY));
  const ins = days.map(() => 0), outs = days.map(() => 0);
  let todayIn = 0, todayOut = 0, todayMoves = 0;
  for (const m of moves) {
    const i = Math.floor((m.createdAt.getTime() - since.getTime()) / DAY);
    const toIn = !!m.toLocationId && internal.has(m.toLocationId), fromIn = !!m.fromLocationId && internal.has(m.fromLocationId);
    if (i < 0 || i > 13 || toIn === fromIn) { if (m.createdAt >= dayStart) todayMoves++; continue; }
    if (toIn) ins[i] += n(m.quantity); else outs[i] += n(m.quantity);
    if (m.createdAt >= dayStart) { todayMoves++; if (toIn) todayIn++; else todayOut++; }
  }

  // ── Valor por almacén ──
  const byWh = new Map<string, number>();
  for (const q of quants) if (q.location.warehouseId && q.location.kind === "INTERNAL") byWh.set(q.location.warehouseId, (byWh.get(q.location.warehouseId) ?? 0) + n(q.quantity) * (costOf.get(q.productId) ?? 0));
  const maxWh = Math.max(1, ...byWh.values());

  const card = "rounded-2xl border border-[var(--ork-rule)] bg-white p-5";
  const h2 = "text-sm font-semibold uppercase tracking-[0.12em] text-stone-700";

  return (
    <>
      <div className="mb-5">
        <h1 className="font-display text-4xl uppercase leading-none tracking-tight">Resumen</h1>
        <p className="mt-2 text-sm text-stone-600">{num(products.length)} productos con inventario · {num(withStock)} con existencias · {warehouses.length} almacenes · hoy {num(todayMoves)} movimientos ({num(todayIn)} entradas, {num(todayOut)} salidas)</p>
      </div>

      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {showCost && <Kpi label="Valor del inventario" value={money(costValue, cur)} hint={`A costo${transitValue ? ` · ${money(transitValue, cur)} en camino` : ""}${noCost ? ` · parcial: ${num(noCost)} sin costo` : ""}`} href="/inventory" />}
        <Kpi label="Disponible para vender" value={money(saleValue, cur)} hint="A precio de venta, sin lo comprometido" href="/inventory" tone="text-emerald-700" />
        <Kpi label="Comprometido" value={`${num(committedUnits)} und`} hint={committedUnits ? `${money(committedValue, cur)} en pedidos por despachar` : "Nada pendiente por despachar"} href="/inventory?v=committed" tone="text-amber-700" />
        <Kpi label="Por llegar" value={`${num(incomingUnits)} und`} hint={nextArrival ? `Próxima llegada ${date(nextArrival)}${showCost ? ` · ${money(incomingValue, cur)}` : ""}` : "Sin recepciones pendientes"} href="/inventory?v=incoming" tone="text-[var(--ork-purple)]" />
        <Kpi label="Necesitan atención" value={num(alerts.length)} hint={alerts.length ? `${alerts.filter((x) => x.rank === 0).length} no alcanzan para despachar` : "Todo en orden"} href="#atencion" tone={alerts.some((x) => x.rank <= 1) ? "text-rose-700" : ""} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-6">
          <section id="atencion" className={card}>
            <div className="flex items-baseline justify-between gap-2">
              <h2 className={h2}>Necesita atención</h2>
              {alerts.length > 8 && <span className="text-xs text-stone-500">Mostrando 8 de {num(alerts.length)}</span>}
            </div>
            {alerts.length === 0 ? <p className="mt-3 text-sm text-stone-500">Nada urgente: todo lo prometido alcanza y los mínimos están cubiertos. 🎉</p> : (
              <ul className="mt-3 divide-y divide-stone-100">
                {alerts.slice(0, 8).map((x) => (
                  <li key={`${x.rank}-${x.product.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
                    <Badge tone={x.tone}>{x.label}</Badge>
                    <Link href={`/products/${x.product.id}`} className="min-w-0 flex-1 truncate font-medium hover:underline" title={x.product.name}>{x.product.name}</Link>
                    <span className="text-xs text-stone-500">{x.detail}</span>
                    <Link href={x.href} className="text-xs font-semibold text-[var(--ork-violet)] hover:underline">Resolver →</Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={card}>
            <div className="flex items-baseline justify-between gap-2">
              <h2 className={h2}>Entradas y salidas · 14 días</h2>
              <Link href="/inventory/moves?d=30" className="text-xs font-semibold text-[var(--ork-violet)] hover:underline">Ver movimientos →</Link>
            </div>
            <div className="mt-3">
              <BarChart format="number" height={220} labels={days.map((d) => d.toLocaleDateString("es-CO", { day: "2-digit", month: "short" }))}
                series={[{ name: "Entradas", color: "#16a34a", values: ins }, { name: "Salidas", color: "#e31572", values: outs }]} />
            </div>
          </section>
        </div>

        <div className="space-y-6">
          <section className={card}>
            <h2 className={h2}>Por llegar</h2>
            {arrivals.length === 0 ? <p className="mt-3 text-sm text-stone-500">No hay recepciones pendientes.</p> : (
              <ul className="mt-3 space-y-2">
                {arrivals.map((t) => {
                  const late = t.scheduledAt.getTime() < dayStart.getTime();
                  const units = t.lines.reduce((s, l) => s + Math.max(0, n(l.quantity) - n(l.doneQty)), 0);
                  return (
                    <li key={t.id}>
                      <Link href={`/inventory/transfers/${t.id}`} className="flex items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-sm hover:bg-[var(--ork-violet)]/5">
                        <span className="min-w-0"><span className="font-medium">{t.number}</span> <span className="text-xs text-stone-500">{t.partnerName ?? t.origin ?? ""}</span></span>
                        <span className="shrink-0 text-right text-xs"><span className={late ? "font-semibold text-rose-700" : "text-stone-600"}>{late ? "Atrasada · " : ""}{date(t.scheduledAt)}</span><span className="block text-stone-500">{num(units)} und</span></span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {showCost && warehouses.length > 0 && (
            <section className={card}>
              <h2 className={h2}>Valor por almacén</h2>
              <ul className="mt-3 space-y-2.5">
                {warehouses.map((w) => {
                  const v = byWh.get(w.id) ?? 0;
                  return (
                    <li key={w.id}>
                      <Link href={`/inventory?wh=${w.id}`} className="block text-sm hover:opacity-80">
                        <span className="flex justify-between gap-2"><span><span className="font-mono text-xs text-stone-500">{w.code}</span> {w.name}</span><span className="tabular-nums">{money(v, cur)}</span></span>
                        <span className="mt-1 block h-1.5 rounded-full bg-stone-100"><span className="block h-1.5 rounded-full bg-[var(--brand)]" style={{ width: `${Math.max(2, (v / maxWh) * 100)}%` }} /></span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <section className={card}>
            <div className="flex items-baseline justify-between gap-2">
              <h2 className={h2}>Actividad reciente</h2>
              <Link href="/inventory/moves" className="text-xs font-semibold text-[var(--ork-violet)] hover:underline">Todo →</Link>
            </div>
            {moves.length === 0 ? <p className="mt-3 text-sm text-stone-500">Sin movimientos en los últimos 14 días.</p> : (
              <ul className="mt-3 space-y-2 text-sm">
                {moves.slice(0, 6).map((m) => {
                  const toIn = !!m.toLocationId && internal.has(m.toLocationId), fromIn = !!m.fromLocationId && internal.has(m.fromLocationId);
                  const sign = toIn && !fromIn ? "+" : fromIn && !toIn ? "−" : "⇄ ";
                  return (
                    <li key={m.id} className="flex items-start justify-between gap-2">
                      <span className="min-w-0"><Link href={`/inventory/moves?product=${m.product.id}`} className="block truncate hover:underline">{m.product.name}</Link><span className="text-xs text-stone-500">{dateTime(m.createdAt)}{m.reference ? ` · ${m.reference}` : ""}</span></span>
                      <span className={`shrink-0 font-semibold tabular-nums ${sign === "+" ? "text-emerald-700" : sign === "−" ? "text-rose-700" : "text-stone-600"}`}>{sign}{num(n(m.quantity))}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
