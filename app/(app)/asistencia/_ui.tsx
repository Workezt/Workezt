import NextLink from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui";
import { requireModule } from "@/lib/core/context";
import { actorOf } from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";

/** Abre una página de Asistencia: jefe (su equipo) o Talento Humano; `decide` exige Talento Humano. */
export async function attendancePage(need?: "decide") {
  const ctx = await requireModule("attendance");
  const actor = await actorOf(ctx);
  if ((need === "decide" && !actor.decide) || (!actor.read && !actor.decide)) redirect(`/forbidden?p=${need === "decide" ? "attendance.decide" : "attendance.read"}`);
  return { ctx, actor };
}

type SP = Record<string, string | string[] | undefined>;
export const one = (sp: SP, key: string) => { const v = sp[key]; return typeof v === "string" ? v : Array.isArray(v) ? v[0] ?? "" : ""; };
/** Enlace que conserva los filtros de la página y cambia/borra algunos. */
export function hrefWith(path: string, sp: SP, change: Record<string, string | null | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (typeof v === "string" && v) q.set(k, v);
  for (const [k, v] of Object.entries(change)) { if (v) q.set(k, v); else q.delete(k); }
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}
export const dayParam = (sp: SP, now = new Date()) => { const d = one(sp, "d"); return R.isKey(d) ? d : R.coKey(now); };
export const periodParam = (sp: SP, now = new Date()) => R.periodById(one(sp, "q")) ?? R.periodOf(R.coKey(now));

export function StatusBadge({ s }: { s: R.DayStatus }) {
  return <Badge tone={R.returned(s) ? "amber" : R.STATUS[s.k].tone}>{R.statusLabel(s)}</Badge>;
}

const initials = (n: string) => n.trim().split(/\s+/).map((x) => x[0]).slice(0, 2).join("").toUpperCase();
export function Avatar({ name, label }: { name: string; label?: string }) {
  return <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[var(--ork-lavender)]/25 text-sm font-semibold text-[var(--ork-purple)]">{label ?? initials(name)}</span>;
}

/** Fila de persona: toca para abrir el panel. */
export function PersonRow({ href, name, sub, right }: { href: string; name: string; sub: ReactNode; right?: ReactNode }) {
  return (
    <li>
      <NextLink href={href} scroll={false} className="grid min-h-[60px] grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-3 px-1 py-2.5 hover:bg-slate-50 max-sm:grid-cols-[40px_minmax(0,1fr)]">
        <Avatar name={name} />
        <span className="min-w-0"><span className="block truncate font-medium text-slate-900">{name}</span><span className="block truncate text-xs text-slate-500">{sub}</span></span>
        {right && <span className="flex flex-wrap justify-end gap-1 max-sm:col-start-2 max-sm:justify-start">{right}</span>}
      </NextLink>
    </li>
  );
}

/** Cuadros del tablero: tocarlos filtra la lista. */
export function Tiles({ items, active, hrefFor }: { items: { key: string; label: string; value: number; color: string }[]; active: string; hrefFor: (key: string) => string }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {items.map((t) => (
        <NextLink key={t.key} href={hrefFor(t.key)} scroll={false} aria-pressed={active === t.key}
          className={`rounded-2xl border bg-white/90 p-3 transition hover:border-[var(--ork-violet)]/50 ${active === t.key ? "border-[var(--ork-violet)] ring-2 ring-[var(--ork-violet)]/25" : "border-[var(--ork-rule)]"}`}>
          <span className="block text-3xl font-semibold tabular-nums text-[var(--ork-ink)]">{t.value}</span>
          <span className="mt-1 flex items-center gap-2 text-sm text-slate-500"><i className={`h-2.5 w-2.5 shrink-0 rounded-full ${t.color}`} />{t.label}</span>
        </NextLink>
      ))}
    </div>
  );
}

export function DayNav({ f, hrefFor, extra }: { f: string; hrefFor: (f: string) => string; extra?: ReactNode }) {
  const today = R.coKey();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <NextLink href={hrefFor(R.addDays(f, -1))} scroll={false} aria-label="Día anterior" className="grid h-10 w-10 place-items-center rounded-full border border-slate-300 bg-white hover:border-[var(--ork-violet)]">‹</NextLink>
      <b className="min-w-44 flex-1 text-lg text-[var(--ork-ink)]">{R.longDay(f)}{f === today ? <span className="ml-2 text-sm font-normal text-slate-500">hoy</span> : null}</b>
      {f !== today && <NextLink href={hrefFor(today)} scroll={false} className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-sm hover:border-[var(--ork-violet)]">Ir a hoy</NextLink>}
      <form className="flex items-center gap-1" action="">
        {extra}
        <input type="date" name="d" defaultValue={f} aria-label="Elegir día" className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" />
        <button className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-sm">Ver</button>
      </form>
      <NextLink href={hrefFor(R.addDays(f, 1))} scroll={false} aria-label="Día siguiente" className="grid h-10 w-10 place-items-center rounded-full border border-slate-300 bg-white hover:border-[var(--ork-violet)]">›</NextLink>
    </div>
  );
}

export function PeriodNav({ p, hrefFor }: { p: R.Period; hrefFor: (id: string) => string }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <NextLink href={hrefFor(R.shiftPeriod(p, -1).id)} aria-label="Quincena anterior" className="grid h-10 w-10 place-items-center rounded-full border border-slate-300 bg-white hover:border-[var(--ork-violet)]">‹</NextLink>
      <b className="flex-1 text-lg text-[var(--ork-ink)]">Quincena del {R.periodLabel(p)}</b>
      <NextLink href={hrefFor(R.shiftPeriod(p, 1).id)} aria-label="Quincena siguiente" className="grid h-10 w-10 place-items-center rounded-full border border-slate-300 bg-white hover:border-[var(--ork-violet)]">›</NextLink>
    </div>
  );
}

const SEG: Record<R.Group, string> = { pres: "bg-emerald-600", falta: "bg-rose-600", retraso: "bg-amber-500", rev: "bg-violet-500", noini: "bg-slate-400", prog: "bg-blue-500", otro: "bg-slate-300" };

/** Turnos de la jornada en una línea de tiempo (5 a. m. a 6 a. m. del día siguiente) con la hora actual encima. */
export function Timeline({ rows, f, active, hrefFor, now = new Date() }: { rows: { p: R.Person; s: R.DayStatus }[]; f: string; active: string; hrefFor: (shift: string) => string; now?: Date }) {
  const groups = new Map<string, { p: R.Person; s: R.DayStatus }[]>();
  for (const x of rows) {
    if (!x.s.shift || ["descanso", "nodato", "exento"].includes(x.s.k)) continue;
    const key = `${x.p.shiftStart}-${x.p.shiftEnd}`;
    groups.set(key, [...(groups.get(key) ?? []), x]);
  }
  if (!groups.size) return null;
  const keys = [...groups.keys()].sort((a, b) => groups.get(a)![0].s.shift![0] - groups.get(b)![0].s.shift![0] || a.localeCompare(b));
  const A = 300, Z = 1800, X = (v: number) => Math.max(0, Math.min(100, ((v - A) / (Z - A)) * 100));
  const n = R.minOf(f, now), show = n >= A && n <= Z;
  return (
    <section className="rounded-2xl border border-[var(--ork-rule)] bg-white/90 p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-700">Turnos de la jornada</h2>
        {active && <NextLink href={hrefFor("")} scroll={false} className="text-sm text-[var(--ork-violet)] hover:underline">Ver todos los turnos</NextLink>}
      </div>
      <div className="grid grid-cols-[96px_minmax(0,1fr)_32px] items-center gap-2 text-xs text-slate-500">
        <span />
        <div className="relative h-5">
          {[360, 720, 1080, 1440, 1800].filter((v) => !show || Math.abs(v - n) > 120).map((v) => (
            <span key={v} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${X(v)}%`, ...(v === 1800 ? { transform: "translateX(-100%)" } : {}) }}>{R.h12(v).replace(":00", "")}</span>
          ))}
          {show && <span className="absolute z-10 -translate-x-1/2 whitespace-nowrap rounded bg-white px-1 font-bold text-[var(--ork-ink)]" style={{ left: `${Math.max(8, Math.min(92, X(n)))}%` }}>{R.h12(n)}</span>}
        </div>
        <span />
      </div>
      <ul>
        {keys.map((key) => {
          const g = groups.get(key)!, T = g[0].s.shift!, count = new Map<R.Group, number>();
          for (const x of g) { const grp = R.STATUS[x.s.k].group; count.set(grp, (count.get(grp) ?? 0) + 1); }
          return (
            <li key={key}>
              <NextLink href={hrefFor(active === key ? "" : key)} scroll={false} aria-label={`Turno ${R.shiftText(g[0].p.shiftStart, g[0].p.shiftEnd)}, ${g.length} personas`}
                className={`grid min-h-[40px] grid-cols-[96px_minmax(0,1fr)_32px] items-center gap-2 rounded-lg px-1 text-sm font-medium ${active === key ? "bg-[var(--ork-lavender)]/20" : "hover:bg-slate-50"}`}>
                <span className="tabular-nums">{key.replace("-", "–")}</span>
                <span className="relative h-6 rounded-md bg-slate-100">
                  <span className="absolute inset-y-0 flex overflow-hidden rounded-md" style={{ left: `${X(T[0])}%`, width: `${Math.max(1, X(T[1]) - X(T[0]))}%` }}>
                    {(["pres", "falta", "retraso", "rev", "noini", "prog", "otro"] as R.Group[]).filter((x) => count.get(x)).map((x) => <span key={x} className={SEG[x]} style={{ flex: count.get(x) }} />)}
                  </span>
                  {show && <span className="absolute -inset-y-2 w-0.5 bg-[var(--ork-ink)]" style={{ left: `${X(n)}%` }} />}
                </span>
                <b className="text-right tabular-nums">{g.length}</b>
              </NextLink>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function Note({ title, children, tone = "warn" }: { title: string; children?: ReactNode; tone?: "warn" | "info" | "bad" }) {
  const c = tone === "warn" ? "border-amber-200 bg-amber-50 text-amber-900" : tone === "bad" ? "border-rose-200 bg-rose-50 text-rose-800" : "border-violet-200 bg-violet-50 text-slate-800";
  return <div className={`rounded-2xl border px-4 py-3 text-sm ${c}`}><b className="block text-base">{title}</b>{children && <div className="mt-1">{children}</div>}</div>;
}

export function KV({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-2xl border border-[var(--ork-rule)] bg-white p-4 text-sm">
      {items.map(([k, v]) => <div key={k}><dt className="text-xs font-medium text-slate-500">{k}</dt><dd className="text-slate-900">{v || "—"}</dd></div>)}
    </dl>
  );
}

export function Chips({ items, active }: { items: { key: string; label: string; href: string }[]; active: string }) {
  return (
    <div className="flex gap-1.5 overflow-x-auto pb-1">
      {items.map((c) => (
        <NextLink key={c.key} href={c.href} scroll={false} className={`shrink-0 rounded-full border px-3.5 py-2 text-sm font-medium ${active === c.key ? "border-[var(--brand)] bg-[var(--brand)] text-white" : "border-slate-300 bg-white text-slate-700 hover:border-[var(--ork-violet)]"}`}>{c.label}</NextLink>
      ))}
    </div>
  );
}
