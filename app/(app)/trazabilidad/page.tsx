import Link from "@/components/plink";
import { redirect } from "next/navigation";
import { Badge, PageHeader } from "@/components/ui";
import { PrintButton } from "@/components/print-button";
import { gap, previousEnds, ProgressBar, StageIcon, STATE_LABEL, TraceTimeline } from "@/components/trace/trace-panel";
import { buildTrace, findDocument, type Trace, type TraceKind } from "@/lib/apps/traceability";
import { requireContext } from "@/lib/core/context";
import { ownerScope } from "@/lib/core/scope";
import { date, dateTime, money } from "@/lib/ui/format";

export const metadata = { title: "Trazabilidad" };

const KINDS: TraceKind[] = ["quote", "sales_order", "production", "invoice", "delivery", "proof", "payment"];

/**
 * Trazabilidad completa de un negocio: busca cualquier documento (COT, OV, OP, FAC, remisión, ENT, pago)
 * y muestra la cadena entera con flujo visual, indicadores, embudo de dinero y línea de tiempo.
 */
export default async function TraceabilityPage({ searchParams }: { searchParams: Promise<{ q?: string; doc?: string }> }) {
  const ctx = await requireContext();
  const allowed = (ctx.hasModule("sales") && ctx.can("sales.quotes.read")) || (ctx.hasModule("inventory") && ctx.can("inventory.read"))
    || (ctx.hasModule("manufacturing") && ctx.can("manufacturing.read")) || (ctx.hasModule("invoicing") && ctx.can("invoicing.read"));
  if (!allowed) redirect("/forbidden?p=sales.quotes.read");
  const { q = "", doc } = await searchParams;

  let target: { kind: TraceKind; id: string } | null = null;
  let notice: string | null = null;
  if (doc) {
    // El tipo puede traer «:» (objetos del Builder: x:clave)
    const cut = doc.lastIndexOf(":"), kind = doc.slice(0, cut), id = doc.slice(cut + 1);
    if ((KINDS.includes(kind as TraceKind) || kind.startsWith("x:")) && id) target = { kind: kind as TraceKind, id };
  } else if (q.trim()) {
    const found = await findDocument(ctx, q);
    if (found?.kind) target = { kind: found.kind, id: found.id };
    else if (found) notice = found.message;
  }
  const trace = target ? await buildTrace(ctx, target.kind, target.id) : null;

  return (
    <>
      <PageHeader title="Trazabilidad" subtitle="Sigue un negocio de punta a punta: cotización, pedido, producción, factura, remisión, entrega firmada y pago." actions={<span className="flex gap-2 print:hidden">{ctx.hasModule("inventory") && ctx.can("inventory.read") && <Link href="/trazabilidad/lotes" className="rounded-full border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50">Rastrear un lote</Link>}{trace && <PrintButton />}</span>} />

      <form className="mb-6 flex max-w-2xl gap-2 print:hidden" role="search">
        <label htmlFor="traza-q" className="sr-only">Número de documento</label>
        <div className="relative flex-1">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <input id="traza-q" name="q" defaultValue={q} placeholder="Escribe un número: COT-00001, PV-00012, FAC-00034, ENT-00002…" autoComplete="off"
            className="w-full rounded-full border border-slate-300 bg-white py-2.5 pl-9 pr-4 font-mono text-sm outline-none focus:border-[var(--ork-violet)] focus:ring-2 focus:ring-[var(--ork-violet)]/20" />
        </div>
        <button className="rounded-full bg-[var(--ork-violet)] px-5 text-sm font-semibold text-white hover:bg-[var(--ork-purple)]">Rastrear</button>
      </form>

      {target && !trace && <p role="alert" className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">No encontramos una cadena para ese documento. Revisa el número.</p>}
      {notice && <p role="alert" className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{notice}</p>}
      {!target && !notice && q.trim() && <p role="alert" className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">No hay ningún documento con el número <span className="font-mono font-semibold">{q}</span>.</p>}

      {trace ? <TraceDetail trace={trace} /> : <RecentChains />}
    </>
  );
}

function Kpi({ label, value, hint, pct, tone = "violet" }: { label: string; value: string; hint?: string; pct?: number | null; tone?: "violet" | "emerald" | "amber" | "rose" }) {
  const bar = { violet: "bg-[var(--ork-violet)]", emerald: "bg-emerald-500", amber: "bg-amber-500", rose: "bg-rose-500" }[tone];
  return (
    <div className="rounded-2xl border border-[var(--ork-rule)] bg-white p-4 [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">{label}</p>
      <p className="mt-1 font-display text-2xl font-bold text-[var(--ork-ink)]">{value}</p>
      {pct !== undefined && pct !== null && (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100 [html[data-mode=dark]_&]:bg-white/10" role="img" aria-label={`${pct}%`}>
          <div className={`h-full rounded-full ${bar}`} style={{ width: `${Math.min(100, pct)}%` }} />
        </div>
      )}
      {hint && <p className="mt-1.5 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

function TraceDetail({ trace }: { trace: Trace }) {
  const m = trace.metrics;
  const stages = trace.stages.filter((s) => s.state !== "hidden");
  const funnel = [
    ...(m.quoted ? [{ label: "Cotizado", value: m.quoted, color: "#a78bfa" }] : []),
    { label: "Pedido", value: m.ordered, color: "#7c3aed" },
    { label: "Facturado", value: m.invoiced, color: "#1a6fe6" },
    { label: "Pagado", value: m.paid, color: "#10b981" },
  ];
  const maxFunnel = Math.max(1, ...funnel.map((f) => f.value));
  const starts = previousEnds(stages);

  return (
    <div className="space-y-6">
      {/* Encabezado del negocio */}
      <section className="relative overflow-hidden rounded-3xl p-6 text-white sm:p-8" style={{ background: "linear-gradient(135deg, #1b0b45 0%, #4c1d95 55%, #7c3aed 100%)" }}>
        <div aria-hidden="true" className="pointer-events-none absolute -right-20 -top-24 h-72 w-72 rounded-full bg-white/10 blur-3xl" />
        <div className="relative flex flex-wrap items-end justify-between gap-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-white/60">Negocio</p>
            <h2 className="mt-1 font-mono text-3xl font-bold sm:text-4xl">{trace.title}</h2>
            {trace.customer && <p className="mt-1 text-white/80">{trace.customer.name}</p>}
            <p className="mt-3 text-sm text-white/70">
              {m.startedAt && <>Inició el {date(m.startedAt)}</>}
              {m.finishedAt ? <> · cerró el {date(m.finishedAt)}</> : <> · sigue abierto</>}
            </p>
          </div>
          <div className="flex items-center gap-5">
            <div className="relative grid h-24 w-24 place-items-center" role="img" aria-label={`Avance ${m.progress}%`}>
              <svg viewBox="0 0 36 36" className="absolute inset-0 -rotate-90" aria-hidden="true">
                <circle cx="18" cy="18" r="15.5" fill="none" stroke="rgba(255,255,255,.18)" strokeWidth="3" />
                <circle cx="18" cy="18" r="15.5" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeDasharray={`${(m.progress / 100) * 97.4} 97.4`} />
              </svg>
              <span className="font-display text-2xl font-bold">{m.progress}%</span>
            </div>
            <div className="text-sm">
              <p><span className="font-display text-3xl font-bold">{m.cycleDays ?? "—"}</span> {m.cycleDays === 1 ? "día" : "días"}</p>
              <p className="text-white/70">{m.finishedAt ? "de ciclo total" : "desde que inició"}</p>
              <p className="mt-1 text-white/70">{m.stagesDone}/{m.stagesTotal} etapas</p>
            </div>
          </div>
        </div>
      </section>

      {/* Indicadores */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi label="Cotizado" value={m.quoted ? money(m.quoted) : "—"} hint={m.quoted ? undefined : "Pedido directo"} />
        <Kpi label="Pedido" value={money(m.ordered)} hint={m.quoted ? `${Math.round((m.ordered / m.quoted) * 100)}% de lo cotizado` : undefined} />
        <Kpi label="Entregado" value={m.deliveredPct === null ? "—" : `${m.deliveredPct}%`} pct={m.deliveredPct} tone="violet" hint="De las unidades pedidas" />
        <Kpi label="Facturado" value={money(m.invoiced)} pct={m.invoicedPct} tone="amber" hint={m.invoicedPct !== null ? `${m.invoicedPct}% del pedido` : undefined} />
        <Kpi label="Pagado" value={money(m.paid)} pct={m.paidPct} tone="emerald" hint={m.balance > 0 ? `Saldo por cobrar ${money(m.balance)}` : m.invoiced ? "Sin saldo pendiente" : undefined} />
      </div>

      {/* Flujo horizontal */}
      <section aria-labelledby="h-flujo" className="rounded-2xl border border-[var(--ork-rule)] bg-white p-5 [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="h-flujo" className="font-display text-xl font-bold">Flujo del negocio</h2>
          <div className="w-full max-w-sm"><ProgressBar trace={trace} /></div>
        </div>
        <div className="-mx-5 mt-5 overflow-x-auto px-5 pb-2">
          <ol className="flex min-w-max items-stretch">
            {stages.map((s, i) => {
              const startRef = starts[i];
              const firstDate = s.nodes.length ? new Date(Math.min(...s.nodes.map((x) => x.date.getTime()))) : null;
              const g = gap(startRef, firstDate);
              return (
                <li key={s.key} className="flex items-stretch">
                  {i > 0 && (
                    <div className="flex w-14 flex-col items-center justify-center" aria-hidden="true">
                      {g && <span className="mb-1 whitespace-nowrap rounded-full bg-slate-100 px-1.5 text-[10px] font-semibold text-slate-600 [html[data-mode=dark]_&]:bg-white/10 [html[data-mode=dark]_&]:text-slate-300">{g}</span>}
                      <span className={`h-0.5 w-full ${s.state === "done" || s.state === "active" || s.state === "skipped" ? "bg-[var(--ork-violet)]" : "border-t-2 border-dashed border-slate-300"}`} />
                    </div>
                  )}
                  <div className={`flex w-52 flex-col rounded-2xl border p-3 ${s.state === "done" ? "border-[var(--ork-violet)]/30 bg-[var(--ork-violet)]/[0.04]" : s.state === "active" ? "border-amber-300 bg-amber-50/60 [html[data-mode=dark]_&]:bg-amber-500/10" : "border-dashed border-slate-300"}`}>
                    <div className="flex items-center gap-2">
                      <StageIcon stage={s} size={30} />
                      <div className="min-w-0">
                        <p className={`truncate text-[13px] font-bold ${s.state === "pending" || s.state === "skipped" ? "text-slate-400" : "text-[var(--ork-ink)]"}`}>{s.label}</p>
                        <p className={`text-[10px] font-semibold uppercase tracking-wider ${s.state === "done" ? "text-emerald-600" : s.state === "active" ? "text-amber-600" : "text-slate-400"}`}>{STATE_LABEL[s.state]}</p>
                      </div>
                    </div>
                    <ul className="mt-2.5 space-y-1">
                      {s.nodes.slice(0, 4).map((x) => (
                        <li key={x.id}>
                          <Link href={x.href} className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs hover:bg-white [html[data-mode=dark]_&]:hover:bg-white/5 ${x.current ? "bg-white ring-2 ring-[var(--ork-violet)]" : ""}`}>
                            <span className="font-mono font-semibold">{x.number}</span>
                            <Badge tone={x.status.tone}>{x.status.label}</Badge>
                          </Link>
                        </li>
                      ))}
                      {s.nodes.length > 4 && <li className="px-2 text-[11px] text-slate-500">+{s.nodes.length - 4} más</li>}
                      {s.nodes.length === 0 && <li className="px-1 text-[11px] italic leading-snug text-slate-400">{s.hint}</li>}
                    </ul>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        {/* Detalle por etapa */}
        <section aria-labelledby="h-detalle" className="rounded-2xl border border-[var(--ork-rule)] bg-white p-5 [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
          <h2 id="h-detalle" className="mb-4 font-display text-xl font-bold">Detalle por etapa</h2>
          <TraceTimeline trace={trace} />
        </section>

        <div className="space-y-6">
          {/* Embudo de dinero */}
          <section aria-labelledby="h-embudo" className="rounded-2xl border border-[var(--ork-rule)] bg-white p-5 [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
            <h2 id="h-embudo" className="font-display text-xl font-bold">Del valor cotizado al pagado</h2>
            <ul className="mt-4 space-y-3">
              {funnel.map((f) => (
                <li key={f.label}>
                  <div className="flex justify-between text-xs"><span className="font-semibold text-slate-600">{f.label}</span><span className="font-semibold text-[var(--ork-ink)]">{money(f.value)}</span></div>
                  <div className="mt-1 h-3 overflow-hidden rounded-full bg-slate-100 [html[data-mode=dark]_&]:bg-white/10" role="img" aria-label={`${f.label}: ${money(f.value)}`}>
                    <div className="h-full rounded-full" style={{ width: `${(f.value / maxFunnel) * 100}%`, background: f.color }} />
                  </div>
                </li>
              ))}
            </ul>
            {m.balance > 0 && <p className="mt-4 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">Saldo por cobrar: <strong>{money(m.balance)}</strong></p>}
          </section>

          {/* Línea de tiempo */}
          <section aria-labelledby="h-tiempo" className="rounded-2xl border border-[var(--ork-rule)] bg-white p-5 [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
            <h2 id="h-tiempo" className="font-display text-xl font-bold">Línea de tiempo</h2>
            <ol className="mt-4 space-y-0">
              {trace.events.map((e, i) => (
                <li key={`${e.kind}-${e.id}`} className="relative flex gap-3 pb-4 last:pb-0">
                  {i < trace.events.length - 1 && <span aria-hidden="true" className="absolute left-[5px] top-4 bottom-0 w-px bg-slate-200 [html[data-mode=dark]_&]:bg-white/10" />}
                  <span aria-hidden="true" className={`mt-1.5 h-[11px] w-[11px] shrink-0 rounded-full border-2 ${e.complete ? "border-[var(--ork-violet)] bg-[var(--ork-violet)]" : "border-slate-300 bg-white"}`} />
                  <div className="min-w-0 text-sm">
                    <p className="text-[11px] text-slate-500">{dateTime(e.date)}</p>
                    <p><span className="text-slate-500">{e.stage}</span> <Link href={e.href} className="font-mono font-semibold text-[var(--ork-ink)] hover:text-[var(--ork-violet)] hover:underline">{e.number}</Link> <Badge tone={e.status.tone}>{e.status.label}</Badge></p>
                    {(e.amount !== undefined || e.detail) && <p className="text-xs text-slate-500">{e.amount !== undefined && <span className="font-semibold">{money(e.amount)}</span>}{e.amount !== undefined && e.detail && " · "}{e.detail}</p>}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </div>
    </div>
  );
}

/** Sin búsqueda: los pedidos más recientes con su avance, para entrar con un clic. */
async function RecentChains() {
  const ctx = await requireContext();
  if (!ctx.hasModule("sales") || !ctx.can("sales.quotes.read")) {
    return <p className="rounded-2xl border border-dashed border-[var(--ork-rule)] p-8 text-center text-sm text-slate-500">Escribe el número de un documento para ver su cadena completa.</p>;
  }
  const orders = await ctx.db.salesOrder.findMany({ where: { status: { not: "canceled" }, ...ownerScope(ctx, "sales") }, orderBy: { createdAt: "desc" }, take: 12, select: { id: true } });
  const traces = (await Promise.all(orders.map(async (o) => ({ id: o.id, trace: await buildTrace(ctx, "sales_order", o.id) })))).filter((x): x is { id: string; trace: Trace } => !!x.trace);
  if (!traces.length) return <p className="rounded-2xl border border-dashed border-[var(--ork-rule)] p-8 text-center text-sm text-slate-500">Aún no hay pedidos. Cuando confirmes una cotización, su cadena aparecerá aquí.</p>;
  return (
    <section aria-labelledby="h-recientes">
      <h2 id="h-recientes" className="mb-3 font-display text-xl font-bold">Pedidos recientes</h2>
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {traces.map(({ id, trace }) => (
          <li key={id}>
            <Link href={`/trazabilidad?doc=sales_order:${id}`} className="block rounded-2xl border border-[var(--ork-rule)] bg-white p-4 transition hover:-translate-y-0.5 hover:border-[var(--ork-violet)]/40 hover:shadow-md [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-base font-bold text-[var(--ork-ink)]">{trace.title}</span>
                <span className="text-xs font-semibold text-slate-500">{money(trace.metrics.ordered)}</span>
              </div>
              <p className="truncate text-xs text-slate-500">{trace.customer?.name ?? "—"}</p>
              <div className="mt-3 flex items-center gap-1.5">
                {trace.stages.filter((s) => s.state !== "hidden").map((s) => (
                  <span key={s.key} title={`${s.label}: ${STATE_LABEL[s.state]}`}><StageIcon stage={s} size={22} /></span>
                ))}
              </div>
              <div className="mt-3"><ProgressBar trace={trace} /></div>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
