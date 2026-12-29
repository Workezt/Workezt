"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type DragEvent, type ReactNode } from "react";
import type { ActionResult } from "@/components/action-form";
import { Avatar } from "@/components/list/status-pill";
import { btn, input } from "@/components/ui-base";
import { num } from "@/lib/ui/format";
import { Ring, state } from "../workcenters/plant-map-view";

type Choice = { id: string; name: string };
export type Job = {
  id: string; name: string; orderId: string; order: string; what: string; client: string | null; expected: number; real: number;
  who: string | null; place: string | null; due: string; late: boolean; waiting: string[]; startedAt: number | null; ended: string | null; machines: Choice[]; team: Choice[]; /** Quién sale elegido al iniciar; vacío: hay que escoger */ suggest: string;
};
export type AreaTab = { id: string; name: string; minutes: number; capacity: number; hoursPerDay: number; alertDays: number | null; running: number; waiting: number };
type Stage = "next" | "run" | "done";

/** 45 min, 2 h, 2,5 h */
const time = (m: number) => (m < 90 ? `${m} min` : `${num(Math.round(m / 6) / 10)} h`);
const plain = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Áreas con su carga: se toca una y se ve su tablero. */
export function AreaStrip({ areas, current }: { areas: AreaTab[]; current: string }) {
  const on = useRef<HTMLAnchorElement>(null);
  useEffect(() => { const a = on.current, box = a?.parentElement; if (a && box) box.scrollLeft = a.offsetLeft - (box.clientWidth - a.clientWidth) / 2; }, [current]);
  return (
    <nav aria-label="Áreas" className="mb-5 flex gap-3 overflow-x-auto p-1">
      {areas.map((a) => { const s = state(a), me = a.id === current; return (
        <Link key={a.id} ref={me ? on : undefined} href={`/manufacturing/queue?area=${a.id}`} aria-current={me ? "page" : undefined} className={`flex w-52 shrink-0 items-center gap-3 rounded-2xl border-2 bg-white p-2.5 transition hover:shadow-md ${me ? "border-[var(--ork-violet)]" : "border-slate-200"}`}>
          <Ring s={s} size={46} />
          <span className="min-w-0"><span className="line-clamp-2 text-sm font-semibold leading-tight text-slate-900">{a.name}</span><span className="mt-0.5 block text-[11px] text-slate-600">{a.running} en curso · {a.waiting} en cola</span>{s.saturated && <span className={`text-[11px] font-semibold ${s.text}`}>Saturado</span>}</span>
        </Link>
      ); })}
    </nav>
  );
}

/** Tablero del área. Se arrastra o se usan los botones (en tablet y celular). La hora la pone el servidor. */
export function QueueBoard({ next, run, done, total, canWrite, now, action }: {
  next: Job[]; run: Job[]; done: Job[]; total: number; canWrite: boolean; now: number; action: (prev: ActionResult, form: FormData) => Promise<ActionResult>;
}) {
  const router = useRouter(), [busy, startMove] = useTransition(), [moving, setMoving] = useState<string>(), [open, setOpen] = useState<string>(), [error, setError] = useState<{ id: string; text: string }>();
  const [drag, setDrag] = useState<{ id: string; from: Stage }>(), [over, setOver] = useState<Stage>(), [find, setFind] = useState(""), [clock, setClock] = useState(now);
  const idle = !open && !busy && !drag;
  useEffect(() => { const t = setInterval(() => setClock(Date.now()), 15_000); return () => clearInterval(t); }, []);
  // La pantalla de la planta se queda abierta: trae lo que otros movieron, sin interrumpir a quien está eligiendo
  useEffect(() => { if (!idle) return; const t = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, 60_000); return () => clearInterval(t); }, [idle, router]);

  const send = (j: Job, op: "start" | "finish", form = new FormData()) => {
    form.set("id", j.id); form.set("productionId", j.orderId); form.set("op", op);
    setError(undefined); setMoving(j.id);
    startMove(async () => { const r = await action(undefined, form); if (r?.error) setError({ id: j.id, text: [r.error, ...Object.values(r.errors ?? {})].join(" ") }); else setOpen(undefined); });
  };
  // Solo pregunta si hay algo que elegir; soltar en «Terminado» siempre se confirma, porque no se puede deshacer
  const begin = (j: Job) => (j.machines.length || j.team.length ? setOpen(j.id) : send(j, "start"));
  const allowed = (to: Stage) => canWrite && !busy && !!drag && ((drag.from === "next" && to === "run") || (drag.from === "run" && to === "done"));
  const drop = (to: Stage) => (e: DragEvent) => {
    e.preventDefault(); setOver(undefined);
    if (!drag || !allowed(to)) return;
    if (to === "run") { const j = next.find((x) => x.id === drag.id); if (j) begin(j); } else setOpen(drag.id);
    setDrag(undefined);
  };
  const text = plain(find.trim()), match = (j: Job) => !text || [j.name, j.order, j.what, j.client, j.who, j.place].some((v) => v && plain(v).includes(text));

  const card = (j: Job, stage: Stage) => {
    const spent = j.startedAt ? Math.max(0, Math.floor((clock - j.startedAt) / 60_000)) : 0, pct = Math.round((spent / Math.max(1, j.expected)) * 100), asking = open === j.id, wait = busy && moving === j.id;
    return (
      <li key={j.id} draggable={canWrite && stage !== "done" && !asking && !busy} onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", j.order); setDrag({ id: j.id, from: stage }); setOpen(undefined); }} onDragEnd={() => { setDrag(undefined); setOver(undefined); }}
        className={`rounded-2xl border bg-white p-4 shadow-sm transition ${asking ? "border-[var(--ork-violet)]" : "border-slate-200"} ${canWrite && stage !== "done" && !asking ? "cursor-grab active:cursor-grabbing" : ""} ${drag?.id === j.id || wait ? "opacity-50" : ""}`}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0"><p className="font-semibold leading-tight text-slate-900">{j.name}</p><Link href={`/manufacturing/orders/${j.orderId}`} draggable={false} className="font-mono text-xs font-semibold text-[var(--ork-violet)] underline">{j.order}</Link></div>
          {stage === "next" && <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${j.late ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-700"}`}>{j.late ? `Atrasada · ${j.due}` : j.due}</span>}
          {stage === "done" && <span className="shrink-0 text-[11px] text-slate-500">{j.ended}</span>}
        </div>
        <p className="mt-1.5 text-sm text-slate-700">{j.what}</p>{j.client && <p className="text-xs text-slate-500">{j.client}</p>}
        {stage === "next" && <p className="mt-2 text-xs text-slate-500">Previsto {time(j.expected)}{j.place ? ` · ${j.place}` : ""}</p>}
        {stage === "next" && j.waiting.length > 0 && <p className="mt-2 rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-800">Antes falta: {j.waiting.join(", ")}</p>}
        {stage !== "next" && (j.who || j.place) && <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">{j.who && <Avatar name={j.who} size={22} />}{j.place && <span>{j.place}</span>}</p>}
        {stage === "run" && <div className="mt-3"><div className="h-2 overflow-hidden rounded-full bg-slate-200"><div className={`h-full rounded-full transition-[width] ${pct > 100 ? "bg-rose-500" : pct >= 80 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(100, pct)}%` }} /></div><p className={`mt-1 text-xs ${pct > 100 ? "font-semibold text-rose-700" : "text-slate-600"}`}>{pct > 100 ? `Lleva ${time(spent)}: ${time(spent - j.expected)} más de lo previsto` : `Lleva ${time(spent)} de ${time(j.expected)}`}</p></div>}
        {stage === "done" && <p className={`mt-2 text-xs font-medium ${j.real > j.expected ? "text-rose-700" : "text-emerald-700"}`}>Tardó {time(j.real)} (previsto {time(j.expected)})</p>}

        {canWrite && stage === "next" && (asking ? (
          <form className="mt-3 space-y-2 border-t border-slate-100 pt-3" onSubmit={(e) => { e.preventDefault(); send(j, "start", new FormData(e.currentTarget)); }}>
            {j.team.length > 0 && <label className="block text-xs text-slate-600">Quién lo hace<select name="operatorId" required autoFocus defaultValue={j.suggest} className={`${input} mt-1 min-h-11`}><option value="" disabled>Elige a la persona…</option>{j.team.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
            {j.machines.length > 0 && <label className="block text-xs text-slate-600">Máquina<select name="machineId" defaultValue={j.machines.length === 1 ? j.machines[0].id : ""} className={`${input} mt-1 min-h-11`}><option value="">Sin máquina</option>{j.machines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>}
            <div className="flex gap-2"><button type="submit" disabled={busy} className={`${btn.primary} min-h-11 flex-1`}>{wait ? "Iniciando…" : "Iniciar"}</button><button type="button" onClick={() => setOpen(undefined)} className={`${btn.secondary} min-h-11`}>Cancelar</button></div>
          </form>
        ) : <button type="button" disabled={busy} onClick={() => begin(j)} className={`${btn.secondary} mt-3 min-h-11 w-full`}>{wait ? "Iniciando…" : "Iniciar"}</button>)}
        {canWrite && stage === "run" && (asking ? (
          <div className="mt-3 border-t border-slate-100 pt-3"><p className="mb-2 text-sm text-slate-700">¿Terminar con {time(Math.max(1, spent))} de trabajo? No se puede deshacer.</p><div className="flex gap-2"><button type="button" autoFocus disabled={busy} onClick={() => send(j, "finish")} className={`${btn.primary} min-h-11 flex-1`}>{wait ? "Terminando…" : "Sí, terminar"}</button><button type="button" onClick={() => setOpen(undefined)} className={`${btn.secondary} min-h-11`}>Todavía no</button></div></div>
        ) : <button type="button" disabled={busy} onClick={() => setOpen(j.id)} className={`${btn.primary} mt-3 min-h-11 w-full`}>Terminar</button>)}
        {error?.id === j.id && <p role="alert" className="mt-2 text-xs text-rose-600">{error.text}</p>}
      </li>
    );
  };
  const column = (stage: Stage, title: string, count: number, dot: string, items: Job[], empty: ReactNode) => (
    <section aria-label={title} onDragOver={(e) => { if (allowed(stage)) { e.preventDefault(); setOver(stage); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(undefined); }} onDrop={drop(stage)}
      className={`rounded-2xl border-2 p-3 transition ${over === stage ? "border-[var(--ork-violet)] bg-violet-50" : allowed(stage) ? "border-dashed border-violet-300 bg-slate-50" : "border-transparent bg-slate-100/70"}`}>
      <h2 className="mb-3 flex items-center gap-2 px-1 text-sm font-semibold text-slate-800"><span className={`h-2.5 w-2.5 rounded-full ${dot}`} />{title}<span className="ml-auto rounded-full bg-white px-2 py-0.5 text-xs tabular-nums text-slate-600">{count}</span></h2>
      <ul className="space-y-3">{items.filter(match).map((j) => card(j, stage))}{!items.some(match) && <li className="rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500">{text && items.length ? "Nada coincide con la búsqueda." : empty}</li>}</ul>
      {stage === "next" && total > next.length && <p className="mt-3 px-1 text-xs text-slate-500">Se muestran las {next.length} primeras de {total}.</p>}
    </section>
  );
  return (
    <>
      {next.length + run.length + done.length > 6 && <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Buscar orden, producto, cliente o persona" aria-label="Buscar en el tablero" className={`${input} mb-4 max-w-sm`} />}
      <div className="grid items-start gap-4 lg:grid-cols-3">
        {column("next", "Sigue", total, "bg-slate-400", next, "No hay trabajos por iniciar en órdenes confirmadas.")}
        {column("run", "En curso", run.length, "bg-emerald-500", run, canWrite ? "Nadie está trabajando. Inicia un trabajo de la columna Sigue." : "Nadie está trabajando.")}
        {column("done", "Terminado hoy", done.length, "bg-blue-500", done, "Aquí aparece lo que se termine hoy.")}
      </div>
    </>
  );
}
