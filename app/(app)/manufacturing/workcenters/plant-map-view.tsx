"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/list/status-pill";
import { btn, input } from "@/components/ui-base";
import { centerLoad, FULL, layoutPlant, MINI, type Route } from "@/lib/apps/plant-map";
import { num } from "@/lib/ui/format";

export type MapJob = { id: string; name: string; orderId: string; order: string; detail: string; who?: string; machine?: string; since?: string; progress?: number };
export type MapArea = {
  id: string; code: string; name: string; kind: string; minutes: number; capacity: number; hoursPerDay: number; alertDays: number | null; cost: string;
  people: string[]; machines: { id: string; name: string; busy: string | null; cost: string; note?: string }[]; running: MapJob[]; next: MapJob[]; waiting: number;
};
type Try = { capacity: number; hoursPerDay: number };

const SHOWN = 3, height = (a: MapArea) => 150 + (a.machines.length ? 14 + Math.min(a.machines.length, SHOWN) * 24 + (a.machines.length > SHOWN ? 18 : 0) : 0);
const TONE = {
  idle: { label: "Sin trabajo", text: "text-slate-500", stroke: "stroke-slate-400", solid: "bg-slate-500", soft: "bg-slate-100" },
  free: { label: "Sin límite", text: "text-blue-700", stroke: "stroke-blue-500", solid: "bg-blue-600", soft: "bg-blue-50" },
  ok: { label: "Con espacio", text: "text-emerald-700", stroke: "stroke-emerald-500", solid: "bg-emerald-600", soft: "bg-emerald-50" },
  near: { label: "Cerca del límite", text: "text-amber-800", stroke: "stroke-amber-500", solid: "bg-amber-600", soft: "bg-amber-50" },
  over: { label: "Saturado", text: "text-rose-700", stroke: "stroke-rose-500", solid: "bg-rose-600", soft: "bg-rose-50" },
};
const ICON: Record<string, string> = {
  "Área": "M12 3 2 8l10 5 10-5zM2 13l10 5 10-5", "Máquina de inyección": "M4 4h16v6H4zM6 10v10h12V10M10 14h4",
  "Estación de ensamble": "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z", General: "M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8",
};
const hours = (m: number) => `${num(Math.round(m / 6) / 10)} h`, days = (d: number) => `${num(d)} ${d === 1 ? "día" : "días"}`;

export function state(a: Pick<MapArea, "minutes" | "capacity" | "hoursPerDay" | "alertDays">, t?: Try) {
  const load = centerLoad({ ...a, ...t }, a.minutes), ratio = a.alertDays ? load.days / a.alertDays : null;
  const tone = !a.minutes ? "idle" : ratio === null ? "free" : load.saturated ? "over" : ratio >= 0.75 ? "near" : "ok";
  return { ...load, ratio, ...TONE[tone] };
}

/** Anillo: cuánto del límite de aviso ya está ocupado. Sin límite configurado queda vacío. */
export function Ring({ s, size = 54 }: { s: ReturnType<typeof state>; size?: number }) {
  const c = 2 * Math.PI * 20;
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} className="shrink-0" aria-hidden="true">
      <circle cx="24" cy="24" r="20" fill="none" strokeWidth="5" className="stroke-slate-200" />
      {s.ratio !== null && s.ratio > 0 && <circle cx="24" cy="24" r="20" fill="none" strokeWidth="5" strokeLinecap="round" transform="rotate(-90 24 24)" strokeDasharray={`${Math.min(1, s.ratio) * c} ${c}`} className={`${s.stroke} transition-[stroke-dasharray] duration-500 motion-reduce:transition-none`} />}
      <text x="24" y="25" textAnchor="middle" className="fill-slate-800 text-[13px] font-bold">{num(s.days)}</text>
      <text x="24" y="34" textAnchor="middle" className="fill-slate-500 text-[8px]">{s.days === 1 ? "día" : "días"}</text>
    </svg>
  );
}

function Node({ a, t, on, pick }: { a: MapArea; t?: Try; on: boolean; pick: () => void }) {
  const s = state(a, t), trial = !!t && (t.capacity !== a.capacity || t.hoursPerDay !== a.hoursPerDay);
  return (
    <div className="relative" style={{ width: FULL.w }}>
      <div className="pointer-events-none absolute inset-x-0 flex flex-col items-center" style={{ top: -FULL.top, height: FULL.top }}>
        {a.people.length > 0 && <><span className="flex -space-x-2 pt-1">{a.people.slice(0, 4).map((p, i) => <span key={i} title={p} className="rounded-full ring-2 ring-[var(--ork-paper-light)]"><Avatar name={p} size={30} label={false} /></span>)}{a.people.length > 4 && <span className="grid h-[30px] w-[30px] place-items-center rounded-full bg-slate-200 text-[10px] font-bold text-slate-700">+{a.people.length - 4}</span>}</span>
          <span className="mt-1 w-0 flex-1 border-l-2 border-dotted border-slate-300" /></>}
      </div>
      <button type="button" onClick={pick} aria-pressed={on} aria-label={`${a.name}${trial ? " (prueba, sin guardar)" : ""}: ${s.label}, ${hours(a.minutes)} pendientes, ${days(s.days)}`} style={{ height: height(a) }}
        className={`flex w-full flex-col rounded-2xl border-2 bg-white p-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md motion-reduce:transform-none ${on ? "border-[var(--ork-violet)]" : "border-slate-200 hover:border-slate-300"}`}>
        <span className="flex items-start justify-between gap-2">
          <span className="min-w-0"><span className="mb-1.5 flex items-center gap-1.5"><span className={`grid h-7 w-7 place-items-center rounded-lg text-white ${s.solid}`}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d={ICON[a.kind] ?? ICON.General} /></svg></span><span className="font-mono text-[10px] text-slate-500">{a.code}</span>{trial && <span className="rounded bg-violet-50 px-1 text-[10px] font-semibold text-violet-700">Prueba</span>}</span><span className="line-clamp-2 text-sm font-semibold leading-tight text-slate-900">{a.name}</span></span>
          <Ring s={s} />
        </span>
        <span className="mt-auto block text-[11px]">
          <span className="flex items-center justify-between gap-2"><span className={`rounded-md px-1.5 py-0.5 font-semibold ${s.soft} ${s.text}`}>{s.label}</span><span className="text-slate-600">{hours(a.minutes)}</span></span>
          <span className="mt-1.5 flex items-center gap-1 text-slate-600">{a.running.length > 0 && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500 motion-reduce:animate-none" />}{a.running.length} en curso · {a.waiting} en cola</span>
        </span>
        {a.machines.length > 0 && <span className="mt-2 block border-t border-slate-100 pt-1.5">{a.machines.slice(0, SHOWN).map((m) => <span key={m.id} className="flex h-6 items-center gap-1.5 text-xs text-slate-600"><span className={`h-2 w-2 shrink-0 rounded-sm ${m.busy ? "bg-emerald-500" : "bg-slate-300"}`} /><span className="truncate">{m.name}</span><span className="ml-auto text-[10px] text-slate-500">{m.busy ? "En uso" : "Libre"}</span></span>)}{a.machines.length > SHOWN && <span className="text-[10px] text-slate-500">y {a.machines.length - SHOWN} más</span>}</span>}
      </button>
    </div>
  );
}

/** Tarjeta resumida: color, anillo y nombre. El resto está en el detalle. */
const MINI_H = 88;
function Mini({ a, t, on, pick }: { a: MapArea; t?: Try; on: boolean; pick: () => void }) {
  const s = state(a, t), trial = !!t && (t.capacity !== a.capacity || t.hoursPerDay !== a.hoursPerDay);
  return (
    <button type="button" onClick={pick} aria-pressed={on} title={`${a.name}: ${s.label}`} aria-label={`${a.name}${trial ? " (prueba, sin guardar)" : ""}: ${s.label}, ${hours(a.minutes)} pendientes, ${a.running.length} en curso, ${days(s.days)}`} style={{ width: MINI.w, height: MINI_H }}
      className={`relative flex flex-col overflow-hidden rounded-xl border-2 bg-white px-2 pb-1.5 pt-2.5 text-left shadow-sm transition hover:shadow-md ${on ? "border-[var(--ork-violet)]" : trial ? "border-dashed border-violet-300" : "border-slate-200 hover:border-slate-300"}`}>
      <span className={`absolute inset-x-0 top-0 h-1 ${s.solid}`} />
      <span className="flex items-center justify-between gap-1"><Ring s={s} size={38} /><span className="text-right text-[10px] leading-tight text-slate-600">{a.running.length > 0 && <span className="flex items-center justify-end gap-1"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /><b>{a.running.length}</b></span>}<span className="block whitespace-nowrap">{a.waiting} en cola</span></span></span>
      <span className="mt-auto line-clamp-2 text-[11.5px] font-semibold leading-tight text-slate-900">{a.name}</span>
    </button>
  );
}

function Slider({ label, value, min, max, step, onChange, show }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; show: string }) {
  return <label className="block text-sm text-slate-700"><span className="flex justify-between gap-2"><span>{label}</span><b>{show}</b></span><input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="mt-1 w-full accent-[var(--ork-violet)]" /></label>;
}

const Jobs = ({ items, empty }: { items: MapJob[]; empty: string }) => (
  <ul className="space-y-3">{items.map((j) => (
    <li key={j.id} className="text-sm">
      <p className="font-medium text-slate-900">{j.name} · <Link href={`/manufacturing/orders/${j.orderId}`} className="font-mono text-xs font-semibold text-[var(--ork-violet)] underline">{j.order}</Link></p>
      <p className="text-xs text-slate-500">{[j.detail, j.who, j.machine, j.since && `desde ${j.since}`].filter(Boolean).join(" · ")}</p>
      {j.progress !== undefined && <div className="mt-1.5 flex items-center gap-2"><div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200"><div className={`h-full rounded-full ${j.progress > 100 ? "bg-rose-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(100, j.progress)}%` }} /></div><span className="text-[11px] text-slate-600">{j.progress > 100 ? "Pasó del tiempo previsto" : `${j.progress} % del tiempo previsto`}</span></div>}
    </li>
  ))}{!items.length && <li className="text-sm text-slate-500">{empty}</li>}</ul>
);

const H = "mb-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500";

const plain = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** Desde cuántas áreas el mapa abre resumido */
const BIG = 8;

/** Mapa de la planta: áreas en el orden de la ruta. Al tocar una se ve su detalle y se prueba qué pasa con más gente u horas (sin guardar). */
export function PlantMap({ areas, links, rank, canWrite, selected }: { areas: MapArea[]; links: Route[]; rank: [string, number][]; canWrite: boolean; selected?: string }) {
  const heaviest = [...areas].sort((a, b) => (state(b).ratio ?? 0) - (state(a).ratio ?? 0) || state(b).days - state(a).days)[0];
  const [id, setId] = useState(selected ?? heaviest?.id), [tries, setTries] = useState<Record<string, Try>>({});
  const linked = new Set(links.flatMap((l) => [l.from, l.to])), flow = areas.filter((a) => linked.has(a.id)), loose = areas.filter((a) => !linked.has(a.id));
  const [mini, setMini] = useState(areas.length > BIG), [zoom, setZoom] = useState<number | null>(null), [only, setOnly] = useState<"all" | "over" | "live">("all"), [find, setFind] = useState("");
  const box = useRef<HTMLDivElement>(null), [room, setRoom] = useState(0);
  useEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(([e]) => setRoom(e.contentRect.width)); watch.observe(box.current);
    return () => watch.disconnect();
  }, []);
  const map = layoutPlant(flow.map((a) => ({ id: a.id, h: mini ? MINI_H : height(a) })), links, new Map(rank), mini ? MINI : FULL), byId = new Map(areas.map((a) => [a.id, a]));
  const a = byId.get(id ?? "") ?? heaviest;
  if (!a) return null;
  // Sin zoom elegido se ajusta al ancho, sin encoger tanto que no se pueda leer
  const scale = zoom ?? (room && map.width ? Math.min(1, Math.max(0.7, room / map.width)) : 1), step = (d: number) => setZoom(Math.min(1.5, Math.max(0.4, Math.round((scale + d) * 10) / 10)));
  const over = areas.filter((x) => state(x).saturated), live = areas.filter((x) => x.running.length > 0), text = plain(find.trim());
  const hit = (x: MapArea) => (only === "all" || (only === "over" ? over : live).includes(x)) && (!text || [x.name, x.code, ...x.people, ...x.machines.map((m) => m.name), ...[...x.running, ...x.next].map((j) => `${j.order} ${j.detail}`)].some((v) => plain(v).includes(text)));
  const found = areas.filter(hit).sort((x, y) => state(y).days - state(x).days), filtered = only !== "all" || !!text;
  const go = (x: MapArea) => { setId(x.id); document.getElementById(`area-${x.id}`)?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" }); };
  const card = (n: MapArea) => { const p = { a: n, t: tries[n.id], on: n.id === a.id, pick: () => setId(n.id) }; return <div id={`area-${n.id}`} className={`transition-opacity ${hit(n) ? "" : "opacity-25"}`}>{mini ? <Mini {...p} /> : <Node {...p} />}</div>; };
  const now = { capacity: a.capacity, hoursPerDay: a.hoursPerDay }, t = tries[a.id] ?? now, changed = t.capacity !== now.capacity || t.hoursPerDay !== now.hoursPerDay;
  const before = state(a), after = state(a, t), change = (d: Partial<Try>) => setTries({ ...tries, [a.id]: { ...t, ...d } });
  const names = (ids: string[]) => ids.map((x) => byId.get(x)?.name).filter(Boolean).join(", ");
  const from = names(links.filter((l) => l.to === a.id).map((l) => l.from)), to = names(links.filter((l) => l.from === a.id).map((l) => l.to));
  return (
    <div className="space-y-6">
      <section aria-label="Mapa de la planta" className="rounded-2xl border border-[var(--ork-rule)] bg-white/50">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-3">
          {([["all", `Todas (${areas.length})`], ["over", `Saturadas (${over.length})`], ["live", `Trabajando ahora (${live.length})`]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={only === k} onClick={() => setOnly(k)} className={`rounded-full px-3 py-1.5 text-xs font-medium ${only === k ? "bg-[var(--brand)] text-white" : "bg-slate-100 text-slate-700"}`}>{l}</button>)}
          {areas.length > BIG && <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Buscar área, persona, máquina u orden" aria-label="Buscar en el mapa" className={`${input} max-w-72 py-1.5!`} />}
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            <button type="button" aria-pressed={mini} onClick={() => { setMini(!mini); setZoom(null); }} className={btn.small}>{mini ? "Ver con personas y máquinas" : "Ver resumido"}</button>
            <button type="button" aria-label="Alejar" onClick={() => step(-0.1)} className={btn.small}>−</button><span className="w-10 text-center text-xs tabular-nums text-slate-600">{Math.round(scale * 100)} %</span><button type="button" aria-label="Acercar" onClick={() => step(0.1)} className={btn.small}>+</button>
            {zoom !== null && <button type="button" onClick={() => setZoom(null)} className={btn.small}>Ajustar</button>}
          </span>
          {filtered && <p role="status" className="flex basis-full flex-wrap items-center gap-1.5 text-xs text-slate-600">{found.length ? "Ir a:" : "Ningún área coincide."}{found.slice(0, 12).map((x) => <button key={x.id} type="button" onClick={() => go(x)} className={btn.small}>{x.name} · {days(state(x).days)}</button>)}{found.length > 12 && `y ${found.length - 12} más`}</p>}
        </div>
        {flow.length > 0 && (
          <div className="overflow-x-auto p-5">
            <div ref={box}>
              <div className="mx-auto" style={{ width: map.width * scale, height: map.height * scale }}>
                <div className="relative origin-top-left" style={{ width: map.width, height: map.height, transform: `scale(${scale})` }}>
                  <svg width={map.width} height={map.height} className="absolute inset-0" fill="none" aria-hidden="true">
                    {[...map.paths].sort((p, q) => Number(p.from === a.id || p.to === a.id) - Number(q.from === a.id || q.to === a.id)).map((p) => {
                      const on = p.from === a.id || p.to === a.id, moving = byId.get(p.from)!.running.length > 0 && (on || !mini);
                      return <g key={`${p.from}>${p.to}`}><path d={p.d} strokeWidth={(on ? 4 : 3) - (mini ? 1 : 0)} className={on ? "stroke-[var(--ork-violet)]" : "stroke-slate-300"} />{moving && <path d={p.d} strokeWidth="3" strokeLinecap="round" strokeDasharray="2 14" className={`plant-flow ${on ? "stroke-emerald-300" : "stroke-emerald-500"}`} />}</g>;
                    })}
                  </svg>
                  {flow.map((n) => { const p = map.at.get(n.id)!; return <div key={n.id} className="absolute" style={{ left: p.x, top: p.y }}>{card(n)}</div>; })}
                </div>
              </div>
            </div>
          </div>
        )}
        {loose.length > 0 && (
          <div className={`p-5 ${flow.length ? "border-t border-slate-100" : ""}`}>
            <p className="text-xs text-slate-500">Sin conexión con otras áreas: se unen al mapa cuando sus operaciones están en una ruta de Listas de materiales.</p>
            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-3">{loose.map((n) => <div key={n.id} style={{ paddingTop: mini ? 0 : FULL.top }}>{card(n)}</div>)}</div>
          </div>
        )}
        <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">El anillo muestra cuánto del límite de días está ocupado. {mini ? "El punto verde es cuántos trabajos hay en curso. Toca un área para ver de dónde recibe y a quién entrega." : "Los puntos verdes en movimiento salen de las áreas que están trabajando ahora."}</p>
      </section>

      <section aria-label={`Detalle de ${a.name}`} className="rounded-2xl border border-[var(--ork-rule)] bg-white/90">
        <header className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-slate-100 px-5 py-4">
          <Ring s={after} size={60} />
          <div className="min-w-0 flex-1 basis-60">
            <h2 className="font-display text-xl font-bold text-slate-900">{a.name} <span className={`ml-1 inline-block rounded-md px-2 py-0.5 align-middle font-sans text-xs font-semibold ${after.soft} ${after.text}`}>{after.label}</span></h2>
            <p className="text-sm text-slate-500">{[a.kind, `${hours(a.minutes)} pendientes`, `${a.cost} por hora`, from && `Recibe de ${from}`, to && `Entrega a ${to}`].filter(Boolean).join(" · ")}</p>
          </div>
          <div className="flex gap-2"><Link href={`/manufacturing/queue?area=${a.id}`} className={btn.primary}>Ir a su cola</Link>{canWrite && <Link href={`/manufacturing/workcenters?editar=${a.id}`} className={btn.secondary}>Editar</Link>}</div>
        </header>
        <div className="grid gap-6 p-5 md:grid-cols-2 xl:grid-cols-4">
          <div><h3 className={H}>En curso ({a.running.length})</h3><Jobs items={a.running} empty="Nadie está trabajando aquí ahora." /></div>
          <div><h3 className={H}>Sigue ({a.waiting})</h3><Jobs items={a.next} empty="No hay trabajos en cola." />{a.waiting > a.next.length && <p className="mt-3 text-xs text-slate-500">y {a.waiting - a.next.length} más en la cola</p>}</div>
          <div><h3 className={H}>Personas y máquinas</h3>
            <ul className="max-h-64 space-y-2 overflow-y-auto text-sm text-slate-700">
              {a.people.map((p, i) => <li key={i}><Avatar name={p} size={24} /></li>)}
              {a.machines.map((m) => <li key={m.id} className="flex items-start gap-2"><span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-sm ${m.busy ? "bg-emerald-500" : "bg-slate-300"}`} /><span className="min-w-0">{canWrite ? <Link href={`/manufacturing/workcenters?editar=${m.id}`} className="underline decoration-slate-300 underline-offset-2">{m.name}</Link> : m.name}<span className="block text-xs text-slate-500">{[m.busy ? `En uso: ${m.busy}` : "Libre", `${m.cost} por hora`, m.note].filter(Boolean).join(" · ")}</span></span></li>)}
              {!a.people.length && !a.machines.length && <li className="text-slate-500">Sin personas ni máquinas asignadas.</li>}
            </ul>
          </div>
          <div className="rounded-xl bg-slate-50 p-4"><h3 className={H}>¿Y si…?</h3>
            <div className="space-y-3">
              <Slider label="Trabajos a la vez" value={t.capacity} min={1} max={Math.max(6, a.capacity * 2)} step={1} show={String(t.capacity)} onChange={(capacity) => change({ capacity })} />
              <Slider label="Horas al día" value={t.hoursPerDay} min={0.5} max={24} step={0.5} show={num(t.hoursPerDay)} onChange={(hoursPerDay) => change({ hoursPerDay })} />
              <p aria-live="polite" className="text-sm text-slate-700">{!a.minutes ? "No tiene trabajo pendiente." : changed ? <>Pasaría de {days(before.days)} a <b>{days(after.days)}</b>{a.alertDays ? ` (límite: ${days(a.alertDays)})` : ""}.</> : <>Hoy tarda <b>{days(before.days)}</b> en ponerse al día{a.alertDays ? ` (límite: ${days(a.alertDays)})` : ""}. Mueve los controles para probar.</>}</p>
              {changed && <p className="flex flex-wrap items-center gap-2 text-xs text-slate-500"><button type="button" className={btn.small} onClick={() => change(now)}>Volver a lo real</button>Es una prueba: no se guarda.</p>}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
