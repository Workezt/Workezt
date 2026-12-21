"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { moveStageAction } from "../pipeline-actions";

export type BoardColumn = { key: string; label: string; probability: number; closed: boolean };
export type BoardCard = {
  id: string; title: string; customer: string; amount: number; weighted: number; probability: number; /** Probabilidad escrita a mano (no la de la etapa) */ manual?: boolean; owner: string; priority: number;
  tags: string[]; status: string; next: { label: string; when: string; late: boolean } | null; stale: boolean; closeLabel: string; closeLate: boolean;
};

const fmt = (v: number) => `$${Math.round(v).toLocaleString("es-CO")}`;

/** Pipeline tipo kanban: arrastrar entre etapas (o «Mover a…» con teclado/celular). Perder pide el motivo. */
export function PipelineBoard({ columns, cards: initial, allowed, lostReasons, canWrite }: {
  columns: BoardColumn[]; cards: BoardCard[]; allowed: Record<string, string[]>; lostReasons: string[]; canWrite: boolean;
}) {
  const router = useRouter();
  const [cards, setCards] = useState(initial);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [lost, setLost] = useState<{ id: string; reason: string; note: string } | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  const move = (id: string, to: string, extra: Record<string, string> = {}) => {
    const card = cards.find((c) => c.id === id);
    if (!card || card.status === to) return;
    if (!(allowed[card.status] ?? []).includes(to)) { setError(`No se puede pasar de «${columns.find((c) => c.key === card.status)?.label}» a «${columns.find((c) => c.key === to)?.label}» según el flujo configurado.`); return; }
    if (to === "lost" && !extra.reason) { setLost({ id, reason: lostReasons[0] ?? "", note: "" }); return; }
    setError("");
    const prev = cards;
    setCards(cards.map((c) => (c.id === id ? { ...c, status: to } : c)));
    start(async () => {
      const fd = new FormData();
      fd.set("id", id); fd.set("to", to);
      for (const [k, v] of Object.entries(extra)) fd.set(k, v);
      const r = await moveStageAction(undefined, fd);
      if (r?.error) { setCards(prev); setError(r.error); }
      router.refresh();
    });
  };

  return (
    <>
      {error && <p role="alert" className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">{error}</p>}
      <div className={`flex gap-3 overflow-x-auto pb-4 ${pending ? "opacity-80" : ""}`}>
        {columns.map((col) => {
          const items = cards.filter((c) => c.status === col.key);
          const total = items.reduce((s, c) => s + c.amount, 0);
          const canDrop = dragId ? (allowed[cards.find((c) => c.id === dragId)?.status ?? ""] ?? []).includes(col.key) : false;
          return (
            <section key={col.key} aria-label={col.label}
              onDragOver={(e) => { if (canDrop) { e.preventDefault(); setOver(col.key); } }}
              onDragLeave={() => setOver((o) => (o === col.key ? null : o))}
              onDrop={(e) => { e.preventDefault(); setOver(null); if (dragId) move(dragId, col.key); setDragId(null); }}
              className={`flex w-72 shrink-0 flex-col rounded-xl p-2 transition ${over === col.key ? "bg-[var(--ork-violet)]/10 ring-2 ring-[var(--ork-violet)]/40" : dragId && canDrop ? "bg-slate-100 ring-1 ring-dashed ring-slate-300" : "bg-slate-100/70"}`}>
              <header className="px-2 py-1.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-700">{col.label} <span className="font-normal text-slate-400">{items.length}</span></h3>
                  {!col.closed && <span className="text-[11px] text-slate-400">{col.probability} %</span>}
                </div>
                <p className="text-xs text-slate-500">{fmt(total)}</p>
                {!col.closed && total > 0 && <div className="mt-1 h-1 rounded-full bg-slate-200"><div className="h-1 rounded-full bg-[var(--ork-violet)]" style={{ width: `${col.probability}%` }} /></div>}
              </header>
              <div className="min-h-16 space-y-2">
                {items.map((c) => (
                  <article key={c.id} draggable={canWrite} onDragStart={(e) => { setDragId(c.id); e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => { setDragId(null); setOver(null); }}
                    className={`group rounded-lg border bg-white p-3 shadow-sm ${canWrite ? "cursor-grab active:cursor-grabbing" : ""} ${dragId === c.id ? "opacity-40" : ""} ${c.stale ? "border-amber-300" : "border-slate-200"}`}>
                    <div className="flex items-start justify-between gap-2">
                      <Link href={`/crm/opportunities/${c.id}`} className="text-sm font-medium text-slate-800 hover:text-[var(--ork-violet)]">{c.title}</Link>
                      {c.priority > 0 && <span className="shrink-0 text-xs text-amber-500" aria-label={`Prioridad ${c.priority} de 3`}>{"★".repeat(c.priority)}</span>}
                    </div>
                    <p className="text-xs text-slate-500">{c.customer}</p>
                    <div className="mt-1 flex items-baseline justify-between">
                      <p className="text-sm font-semibold">{fmt(c.amount)}</p>
                      {!["won", "lost"].includes(c.status) && <p className="text-[11px] text-slate-400" title="Valor ponderado por probabilidad">≈ {fmt(c.weighted)}</p>}
                    </div>
                    {c.tags.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{c.tags.slice(0, 3).map((t) => <span key={t} className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-600">{t}</span>)}</div>}
                    <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate text-slate-400">{c.owner}</span>
                      {c.next ? <span className={`shrink-0 rounded-full px-2 py-0.5 ${c.next.late ? "bg-rose-50 text-rose-600" : "bg-slate-100 text-slate-600"}`} title={c.next.label}>📅 {c.next.when}</span>
                        : !["won", "lost"].includes(c.status) && <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-amber-700" title="Sin actividad programada">Sin seguimiento</span>}
                    </div>
                    {c.closeLabel && <p className={`mt-1 text-[11px] ${c.closeLate ? "text-rose-600" : "text-slate-400"}`}>Cierre {c.closeLabel}</p>}
                    {canWrite && (allowed[c.status] ?? []).length > 0 && (
                      <label className="mt-2 block">
                        <span className="sr-only">Mover a</span>
                        <select value="" onChange={(e) => e.target.value && move(c.id, e.target.value)} className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-600 opacity-70 group-hover:opacity-100 focus:opacity-100">
                          <option value="">Mover a…</option>
                          {(allowed[c.status] ?? []).map((k) => <option key={k} value={k}>{columns.find((x) => x.key === k)?.label ?? k}</option>)}
                        </select>
                      </label>
                    )}
                  </article>
                ))}
              </div>
            </section>
          );
        })}
      </div>

      {lost && (
        <div role="dialog" aria-modal="true" aria-labelledby="lost-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={() => setLost(null)}>
          <form onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); const l = lost; setLost(null); move(l.id, "lost", { reason: l.reason, note: l.note }); }} className="w-full max-w-sm space-y-3 rounded-2xl bg-white p-5 shadow-xl">
            <h2 id="lost-title" className="font-display text-lg font-semibold">¿Por qué se perdió?</h2>
            <select value={lost.reason} onChange={(e) => setLost({ ...lost, reason: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" aria-label="Motivo" autoFocus>
              {lostReasons.map((r) => <option key={r}>{r}</option>)}
            </select>
            <textarea value={lost.note} onChange={(e) => setLost({ ...lost, note: e.target.value })} rows={2} placeholder="Comentario (opcional): a quién le compró, precio de la competencia…" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setLost(null)} className="rounded-full border border-slate-300 px-4 py-1.5 text-sm">Cancelar</button>
              <button className="rounded-full bg-rose-600 px-4 py-1.5 text-sm font-medium text-white">Marcar perdida</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
