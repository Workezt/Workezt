import Link from "@/components/plink";
import { AppIcon } from "@/components/app-icons";
import { Badge } from "@/components/ui";
import { paletteOf } from "@/lib/launcher-categories";
import { buildTrace, type Trace, type TraceKind, type TraceNode, type TraceStage } from "@/lib/apps/traceability";
import type { OrgContext } from "@/lib/core/context";
import { date, money } from "@/lib/ui/format";

/** Días entre dos fechas, en texto corto ("mismo día", "+3 d"). */
export function gap(from: Date | null | undefined, to: Date | null | undefined) {
  if (!from || !to) return null;
  const d = Math.round((to.getTime() - from.getTime()) / 864e5);
  if (d <= 0) return "mismo día";
  return `+${d} ${d === 1 ? "día" : "días"}`;
}

/** Para cada etapa, cuándo terminó la etapa anterior con documentos (base de los "+N días"). */
export function previousEnds(stages: TraceStage[]): (Date | null)[] {
  const out: (Date | null)[] = [];
  let prev: Date | null = null;
  for (const s of stages) {
    out.push(prev);
    const ends = s.nodes.map((x) => (x.completedAt ?? x.date).getTime());
    if (ends.length) prev = new Date(Math.max(...ends));
  }
  return out;
}

export const STATE_LABEL: Record<TraceStage["state"], string> = { done: "Completa", active: "En curso", pending: "Pendiente", skipped: "No aplica", hidden: "" };

/** Ícono de etapa con su estado: check si está completa, punto que late si está en curso, punteado si falta. */
export function StageIcon({ stage, size = 34 }: { stage: TraceStage; size?: number }) {
  const dim = stage.state === "pending" || stage.state === "skipped";
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <span className={dim ? "opacity-35 grayscale" : ""}><AppIcon name={stage.icon} size={size} pack="area" palette={paletteOf(stage.icon)} /></span>
      {stage.state === "done" && (
        <span className="absolute -bottom-1 -right-1 grid h-4 w-4 place-items-center rounded-full border-2 border-white bg-emerald-500 text-white [html[data-mode=dark]_&]:border-[var(--ork-paper)]">
          <svg aria-hidden="true" viewBox="0 0 20 20" className="h-2.5 w-2.5" fill="currentColor"><path d="M16.7 5.3a1 1 0 0 1 0 1.4l-8 8a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.4L8 12.6l7.3-7.3a1 1 0 0 1 1.4 0z" /></svg>
        </span>
      )}
      {stage.state === "active" && (
        <span className="absolute -bottom-0.5 -right-0.5 flex h-3 w-3">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75 motion-reduce:animate-none" />
          <span className="relative inline-flex h-3 w-3 rounded-full border-2 border-white bg-amber-500" />
        </span>
      )}
    </span>
  );
}

function NodeRow({ node, prevEnd }: { node: TraceNode; prevEnd: Date | null }) {
  const g = gap(prevEnd, node.date);
  return (
    <li className={`group/node relative rounded-xl border px-3 py-2 transition ${node.canceled && !node.current ? "opacity-60 " : ""}${node.current ? "border-[var(--ork-violet)] bg-[var(--ork-violet)]/[0.06] shadow-[0_0_0_3px_rgba(124,58,237,0.12)]" : "border-[var(--ork-rule)] bg-white hover:border-[var(--ork-violet)]/40 hover:shadow-sm [html[data-mode=dark]_&]:bg-white/[0.03]"}`}>
      <div className="flex items-center gap-2">
        <Link href={node.href} className={`font-mono text-[13px] font-semibold text-[var(--ork-ink)] hover:text-[var(--ork-violet)] hover:underline ${node.canceled ? "line-through decoration-slate-400" : ""}`}>{node.number}</Link>
        <Badge tone={node.status.tone}>{node.status.label}</Badge>
        {node.current && <span className="rounded-full bg-[var(--ork-violet)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">Estás aquí</span>}
        <Link href={node.href} aria-label={`Abrir ${node.number}`} className="ml-auto rounded-md p-1 text-slate-400 opacity-60 transition group-hover/node:opacity-100 hover:bg-[var(--ork-violet)]/10 hover:text-[var(--ork-violet)]">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10 14a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-.5.5M14 10a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l.5-.5" /></svg>
        </Link>
      </div>
      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500">
        <span>{date(node.date)}</span>
        {g && <span className="rounded bg-slate-100 px-1 font-medium text-slate-600 [html[data-mode=dark]_&]:bg-white/10 [html[data-mode=dark]_&]:text-slate-300">{g}</span>}
        {node.amount !== undefined && <span className="font-semibold text-slate-700 [html[data-mode=dark]_&]:text-slate-200">{money(node.amount)}</span>}
        {node.detail && <span className="truncate">{node.detail}</span>}
      </p>
    </li>
  );
}

/** Línea vertical de etapas (la usan el panel de cada documento y la página completa). */
export function TraceTimeline({ trace, compact = false }: { trace: Trace; compact?: boolean }) {
  const stages = trace.stages.filter((s) => s.state !== "hidden");
  const starts = previousEnds(stages);
  return (
    <ol className="relative">
      {stages.map((s, i) => {
        const last = i === stages.length - 1;
        const doneLine = s.state === "done" || s.state === "skipped";
        const startRef = starts[i];
        return (
          <li key={s.key} className="relative flex gap-3 pb-4 last:pb-0">
            {!last && <span aria-hidden="true" className={`absolute left-[16px] top-10 bottom-0 w-0.5 ${doneLine ? "bg-gradient-to-b from-[var(--ork-violet)] to-[var(--ork-violet)]/40" : "border-l-2 border-dashed border-slate-300 bg-transparent"}`} />}
            <StageIcon stage={s} />
            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <h3 className={`text-sm font-bold ${s.state === "pending" || s.state === "skipped" ? "text-slate-400" : "text-[var(--ork-ink)]"}`}>{s.label}</h3>
                <span className="font-mono text-[10px] font-semibold tracking-wider text-slate-400">{s.code}</span>
                {s.nodes.length > 1 && <span className="text-[11px] text-slate-500">· {s.nodes.length} documentos</span>}
                <span className={`ml-auto text-[10px] font-semibold uppercase tracking-wider ${s.state === "done" ? "text-emerald-600" : s.state === "active" ? "text-amber-600" : "text-slate-400"}`}>{STATE_LABEL[s.state]}</span>
              </div>
              {s.nodes.length > 0 ? (
                <ul className="mt-1.5 space-y-1.5">
                  {(compact ? s.nodes.slice(0, 3) : s.nodes).map((node) => <NodeRow key={node.id} node={node} prevEnd={startRef} />)}
                  {compact && s.nodes.length > 3 && <li className="pl-1 text-[11px] text-slate-500">y {s.nodes.length - 3} más…</li>}
                </ul>
              ) : (
                <p className="mt-0.5 text-xs italic text-slate-400">{s.hint}</p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function ProgressBar({ trace }: { trace: Trace }) {
  const stages = trace.stages.filter((s) => s.state !== "hidden" && !s.extra);
  return (
    <div>
      <div className="flex gap-1" aria-hidden="true">
        {stages.map((s) => (
          <span key={s.key} title={`${s.label}: ${STATE_LABEL[s.state]}`}
            className={`h-1.5 flex-1 rounded-full ${s.state === "done" ? "bg-[var(--ork-violet)]" : s.state === "active" ? "bg-amber-400" : s.state === "skipped" ? "bg-slate-200 [html[data-mode=dark]_&]:bg-white/10" : "bg-slate-200/70 [html[data-mode=dark]_&]:bg-white/10"}`} />
        ))}
      </div>
      <p className="mt-1.5 text-[11px] text-slate-500">
        <span className="font-semibold text-[var(--ork-ink)]">{trace.metrics.stagesDone} de {trace.metrics.stagesTotal}</span> etapas completas
        {trace.metrics.cycleDays !== null && <> · {trace.metrics.finishedAt ? "cerrado en" : "abierto hace"} <span className="font-semibold text-[var(--ork-ink)]">{trace.metrics.cycleDays} {trace.metrics.cycleDays === 1 ? "día" : "días"}</span></>}
      </p>
    </div>
  );
}

/**
 * Panel de trazabilidad para la pantalla de un documento: toda la cadena del negocio con enlaces,
 * estados, fechas, montos y días entre etapas; el documento actual resaltado.
 */
export async function TracePanel({ ctx, kind, id, className = "" }: { ctx: OrgContext; kind: TraceKind; id: string; className?: string }) {
  const trace = await buildTrace(ctx, kind, id);
  if (!trace) return null;
  return (
    <section aria-labelledby={`traza-${id}`} className={`overflow-hidden rounded-2xl border border-[var(--ork-rule)] bg-white [html[data-mode=dark]_&]:bg-[var(--ork-paper)] ${className}`}>
      <header className="border-b border-[var(--ork-rule)] bg-gradient-to-br from-[var(--ork-violet)]/[0.07] to-transparent px-4 py-3">
        <div className="flex items-center gap-2">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 text-[var(--ork-violet)]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="18" r="2.5" /><path d="M8.5 6H15a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h6.5" /></svg>
          <h2 id={`traza-${id}`} className="text-sm font-bold text-[var(--ork-ink)]">Trazabilidad</h2>
          {trace.customer && <span className="truncate text-xs text-slate-500">· {trace.customer.name}</span>}
          <Link href={`/trazabilidad?doc=${kind}:${id}`} className="ml-auto shrink-0 text-xs font-semibold text-[var(--ork-violet)] hover:underline">Ver completa →</Link>
        </div>
        <div className="mt-2.5"><ProgressBar trace={trace} /></div>
      </header>
      <div className="px-4 py-4"><TraceTimeline trace={trace} compact /></div>
    </section>
  );
}
