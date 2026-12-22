import NextLink from "next/link";
import { Card, PageHeader, btn, input } from "@/components/ui";
import { CopyButton } from "@/components/copy-button";
import { alertsOf, loadWorld, people } from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";
import { PersonPanel } from "./_person";
import { attendancePage, Chips, DayNav, dayParam, hrefWith, Note, one, PersonRow, StatusBadge, Tiles, Timeline } from "./_ui";

export const metadata = { title: "Asistencia" };

const ORDER: R.StatusKey[] = ["falta", "injust", "retraso", "rev", "sinsalida", "esperado", "noini", "tarde", "atiempo", "salio", "just", "prog", "sinturno"];
const rank = (k: R.StatusKey) => { const i = ORDER.indexOf(k); return i < 0 ? 99 : i; };
const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Hoy: quién llegó, quién llega tarde, quién falta y quién aún no empieza su turno. */
export default async function AttendanceToday({ searchParams }: PageProps<"/asistencia">) {
  const { ctx, actor } = await attendancePage();
  const sp = await searchParams;
  const now = new Date(), today = R.coKey(now), f = dayParam(sp, now);
  const g = one(sp, "g"), t = one(sp, "t"), q = one(sp, "q"), site = one(sp, "s");
  const all = await people(ctx, actor);
  const sites = [...new Set(all.map((p) => p.site).filter(Boolean))].sort();
  const list = site ? all.filter((p) => p.site === site) : all;
  const w = await loadWorld(ctx, list.map((p) => p.id), f, f);
  const rows = list.map((p) => ({ p, s: R.dayStatus(w, p, f, now) }));
  const live = R.liveOn(w.cfg, f);
  const count = (grp: R.Group) => rows.filter((x) => R.STATUS[x.s.k].group === grp).length;
  const visible = rows
    .filter((x) => x.s.k !== "nodato" && (!t || `${x.p.shiftStart}-${x.p.shiftEnd}` === t))
    .filter((x) => (g ? R.STATUS[x.s.k].group === g : R.STATUS[x.s.k].group !== "otro" || x.s.k === "sinturno"))
    .filter((x) => !q || norm(`${x.p.name} ${x.p.position} ${x.p.area} ${x.p.managerName}`).includes(norm(q)))
    .sort((a, b) => rank(a.s.k) - rank(b.s.k) || a.p.name.localeCompare(b.p.name));
  const H = (c: Record<string, string | null>) => hrefWith("/asistencia", sp, c);

  // Avisos para jefes (solo hoy) y pendientes de Talento Humano
  const alerts = f === today ? [...alertsOf(await loadWorld(ctx, list.map((p) => p.id), R.addDays(today, -1), today), list, now)] : [];
  const [toDecide, toApprove] = actor.decide
    ? await Promise.all([
      ctx.db.attendanceCase.count({ where: { decision: null, motive: { not: null }, employeeId: { in: all.map((p) => p.id) } } }),
      ctx.db.timeOffRequest.count({ where: { status: "PENDING", employeeId: { in: all.map((p) => p.id) } } }),
    ])
    : [0, 0];
  const review = all.filter((p) => !p.exempt && (!p.shiftStart || !p.managerId || !p.documentNumber)).length;

  return (
    <div className="space-y-5">
      <PageHeader title={f === today ? "Asistencia de hoy" : "Asistencia del día"} subtitle="Quién llegó, quién llega tarde, quién falta y quién aún no empieza su turno."
        crumbs={[{ label: "Administración" }, { label: "Asistencia" }]}
        actions={<>
          {(actor.kiosk || actor.decide) && <NextLink href="/kiosco/asistencia" className={btn.primary}>Abrir kiosco de marcación</NextLink>}
          {actor.employeeId && <NextLink href="/empleado/asistencia" className={btn.secondary}>Marcar desde mi celular</NextLink>}
        </>} />
      <DayNav f={f} hrefFor={(d) => H({ d: d === today ? null : d, p: null })} />
      {sites.length > 1 && <Chips active={site} items={[{ key: "", label: "Todas las sedes", href: H({ s: null }) }, ...sites.map((x) => ({ key: x, label: x, href: H({ s: x }) }))]} />}

      {(toDecide > 0 || toApprove > 0) && (
        <div className="flex flex-wrap gap-2">
          {toDecide > 0 && <NextLink href="/asistencia/justificar?tab=decidir" className={btn.primary}>{toDecide} {toDecide === 1 ? "caso espera" : "casos esperan"} tu decisión</NextLink>}
          {toApprove > 0 && <NextLink href="/asistencia/permisos" className={btn.secondary}>{toApprove} {toApprove === 1 ? "solicitud" : "solicitudes"} por aprobar</NextLink>}
        </div>
      )}

      {all.length === 0 ? (
        <Note tone="info" title="Aún no hay personas">{actor.decide ? <>Importa el Excel del personal en <NextLink href="/asistencia/personas" className="font-medium underline">Personas y turnos</NextLink> para empezar.</> : "Todavía no tienes personas a cargo. Talento Humano te asigna como jefe en la ficha de cada colaborador."}</Note>
      ) : !live ? (
        <Note tone="info" title="Este día no tiene control de asistencia">{w.cfg.startDate ? `La marcación en Workezt empieza el ${R.longDay(w.cfg.startDate).toLowerCase()}.` : "La marcación en Workezt aún no tiene fecha de inicio."}</Note>
      ) : (
        <>
          <Tiles active={g} hrefFor={(key) => H({ g: g === key ? null : key })} items={R.GROUPS.map((x) => ({ key: x.key, label: x.label, value: count(x.key), color: x.color }))} />
          <Timeline rows={rows} f={f} active={t} hrefFor={(k) => H({ t: k || null })} now={now} />

          {alerts.length > 0 && (
            <Card title="Avisos para jefes: no han marcado">
              <div className="space-y-4">
                {alerts.sort((a, b) => b[1].length - a[1].length).map(([boss, items]) => (
                  <div key={boss}>
                    <div className="mb-1 flex items-center justify-between gap-2"><b className="text-sm">{boss} · {items.length}</b><CopyButton text={R.alertText(boss, items)} label="Copiar aviso" /></div>
                    <ul className="divide-y divide-slate-100">{items.map((x) => <PersonRow key={x.p.id + x.f} href={H({ p: x.p.id, pd: x.f })} name={x.p.name} sub={`${x.p.position || "Sin cargo"} · ${R.shiftText(x.p.shiftStart, x.p.shiftEnd)}${x.f !== today ? " · turno de ayer" : ""}`} right={<StatusBadge s={x.s} />} />)}</ul>
                  </div>
                ))}
              </div>
              <p className="mt-3 text-xs text-slate-500">Copia el aviso y pégalo en WhatsApp o en un correo.</p>
            </Card>
          )}

          <Card title="Personas" actions={(g || t) ? <NextLink href={H({ g: null, t: null })} scroll={false} className="text-sm text-[var(--ork-violet)] hover:underline">Quitar filtros</NextLink> : undefined}>
            <form className="mb-3 flex gap-2" action="/asistencia">
              {Object.entries({ d: one(sp, "d"), g, t, s: site }).filter(([, v]) => v).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
              <input type="search" name="q" defaultValue={q} placeholder="Buscar por nombre, cargo, área o jefe" aria-label="Buscar persona" className={input} />
              <button className={btn.secondary}>Buscar</button>
            </form>
            <p className="mb-1 text-sm text-slate-500">{visible.length} {visible.length === 1 ? "persona" : "personas"}</p>
            <ul className="divide-y divide-slate-100">
              {visible.map((x) => <PersonRow key={x.p.id} href={H({ p: x.p.id, pd: null, view: null })} name={x.p.name} sub={`${x.p.position || "Sin cargo"} · ${R.shiftText(x.p.shiftStart, x.p.shiftEnd)}${x.s.punch?.in ? ` · entró ${R.clock12(x.s.punch.in)}` : ""}`}
                right={<>{(x.s.punch?.inGeo?.out || x.s.punch?.outGeo?.out) && <span className="rounded-md bg-amber-50 px-2 py-0.5 text-xs text-amber-800 ring-1 ring-amber-200">Fuera del sitio</span>}{w.covers.has(R.k(x.p.id, f)) && <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700 ring-1 ring-emerald-200">Cubierto</span>}<StatusBadge s={x.s} /></>} />)}
            </ul>
            {!visible.length && <p className="py-6 text-center text-sm text-slate-500">Nadie en este grupo.</p>}
          </Card>
        </>
      )}

      {actor.decide && !w.cfg.startDate && (
        <Card title="Para empezar a marcar">
          <ol className="grid gap-3 md:grid-cols-3">
            <li><NextLink href="/asistencia/personas" className="block rounded-2xl border border-[var(--ork-rule)] bg-white p-4 hover:border-[var(--ork-violet)]"><b className="block">1. Importar la plantilla</b><span className="text-sm text-slate-500">Hoy hay {all.length} personas activas. Sube el Excel con turnos y supervisores.</span></NextLink></li>
            <li><NextLink href="/asistencia/personas?f=rev" className="block rounded-2xl border border-[var(--ork-rule)] bg-white p-4 hover:border-[var(--ork-violet)]"><b className="block">2. Revisar {review} {review === 1 ? "ficha" : "fichas"}</b><span className="text-sm text-slate-500">Turnos, jefes o documentos por corregir, y directivos que no marcan.</span></NextLink></li>
            <li><NextLink href="/asistencia/configuracion" className="block rounded-2xl border border-[var(--ork-rule)] bg-white p-4 hover:border-[var(--ork-violet)]"><b className="block">3. Elegir la fecha de inicio</b><span className="text-sm text-slate-500">Desde ese día, quien no marque aparece como retraso y luego como falta.</span></NextLink></li>
          </ol>
        </Card>
      )}

      {one(sp, "p") && <PersonPanel ctx={ctx} actor={actor} employeeId={one(sp, "p")} f={R.isKey(one(sp, "pd")) ? one(sp, "pd") : f} view={one(sp, "view")}
        closeHref={H({ p: null, pd: null, view: null })} hrefFor={(c) => H(c)} />}
    </div>
  );
}
