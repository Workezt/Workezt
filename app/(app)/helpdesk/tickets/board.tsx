"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { moveTicketAction } from "../actions";

export type TicketCard = { id: string; number: string; subject: string; contact: string; stage: string; priority: number; priorityLabel: string; priorityTone: string; assignee: string; due: string; late: boolean; noReply: boolean; category: string };

const TONE: Record<string, string> = { slate: "bg-slate-100 text-slate-700", sky: "bg-sky-100 text-sky-800", blue: "bg-blue-100 text-blue-800", amber: "bg-amber-100 text-amber-800", rose: "bg-rose-100 text-rose-700", emerald: "bg-emerald-100 text-emerald-800", violet: "bg-violet-100 text-violet-800" };

/** Tablero de tickets por etapa: arrastrar (o «Mover a…») cambia la etapa. */
export function TicketBoard({ columns, cards: initial, canWrite }: { columns: { key: string; label: string }[]; cards: TicketCard[]; canWrite: boolean }) {
  const router = useRouter();
  const [cards, setCards] = useState(initial);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  const move = (id: string, to: string) => {
    const card = cards.find((c) => c.id === id);
    if (!card || card.stage === to) return;
    setError("");
    const prev = cards;
    setCards(cards.map((c) => (c.id === id ? { ...c, stage: to } : c)));
    start(async () => {
      const fd = new FormData();
      fd.set("id", id); fd.set("to", to);
      const r = await moveTicketAction(undefined, fd);
      if (r?.error) { setCards(prev); setError(r.error); }
      router.refresh();
    });
  };

  return (
    <>
      {error && <p role="alert" className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-700">{error}</p>}
      <div className={`flex gap-3 overflow-x-auto pb-4 ${pending ? "opacity-80" : ""}`}>
        {columns.map((col) => {
          const items = cards.filter((c) => c.stage === col.key);
          return (
            <section key={col.key} aria-label={col.label}
              onDragOver={(e) => { if (dragId) { e.preventDefault(); setOver(col.key); } }}
              onDragLeave={() => setOver((o) => (o === col.key ? null : o))}
              onDrop={(e) => { e.preventDefault(); setOver(null); if (dragId) move(dragId, col.key); setDragId(null); }}
              className={`flex w-72 shrink-0 flex-col rounded-xl p-2 transition ${over === col.key ? "bg-[var(--ork-violet)]/10 ring-2 ring-[var(--ork-violet)]/40" : "bg-slate-100/70"}`}>
              <h3 className="px-2 py-1.5 text-sm font-semibold text-slate-700">{col.label} <span className="font-normal text-slate-400">{items.length}</span></h3>
              <div className="min-h-16 space-y-2">
                {items.map((c) => (
                  <article key={c.id} draggable={canWrite} onDragStart={(e) => { setDragId(c.id); e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => { setDragId(null); setOver(null); }}
                    className={`rounded-lg border bg-white p-3 shadow-sm ${canWrite ? "cursor-grab active:cursor-grabbing" : ""} ${dragId === c.id ? "opacity-40" : ""} ${c.late ? "border-rose-300" : "border-slate-200"}`}>
                    <div className="flex items-start justify-between gap-2">
                      <Link href={`/helpdesk/tickets/${c.id}`} className="text-sm font-medium text-slate-800 hover:text-[var(--ork-violet)]"><span className="text-slate-400">{c.number}</span> {c.subject}</Link>
                    </div>
                    <p className="text-xs text-slate-500">{c.contact}{c.category && ` · ${c.category}`}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className={`rounded-full px-2 py-0.5 ${TONE[c.priorityTone] ?? TONE.slate}`}>{c.priorityLabel}</span>
                      {c.noReply && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-800">Sin responder</span>}
                      <span className={c.late ? "font-semibold text-rose-600" : "text-slate-400"}>{c.due}</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between text-xs">
                      <span className={c.assignee ? "text-slate-600" : "text-amber-700"}>{c.assignee || "Sin asignar"}</span>
                      {canWrite && (
                        <select value="" onChange={(e) => e.target.value && move(c.id, e.target.value)} className="rounded border border-slate-200 px-1 py-0.5 text-[11px] text-slate-500" aria-label={`Mover ${c.number} a otra etapa`}>
                          <option value="">Mover a…</option>
                          {columns.filter((x) => x.key !== c.stage).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                        </select>
                      )}
                    </div>
                  </article>
                ))}
                {items.length === 0 && <p className="px-2 py-4 text-center text-xs text-slate-400">Sin tickets</p>}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}
