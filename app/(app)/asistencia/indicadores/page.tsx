import { Card, PageHeader, Stat } from "@/components/ui";
import { loadWorld, people } from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";
import { Bars } from "../../hr/_ui";
import { attendancePage, Chips, hrefWith, one, PeriodNav, periodParam } from "../_ui";

export const metadata = { title: "Indicadores de asistencia" };

/** Dónde y por qué se concentran las faltas en la quincena. */
export default async function Indicators({ searchParams }: PageProps<"/asistencia/indicadores">) {
  const { ctx, actor } = await attendancePage("decide");
  const sp = await searchParams;
  const now = new Date(), today = R.coKey(now), p = periodParam(sp, now), site = one(sp, "s");
  const all = await people(ctx, actor, { since: p.a });
  const sites = [...new Set(all.map((x) => x.site).filter(Boolean))].sort();
  const list = site ? all.filter((x) => x.site === site) : all;
  const w = await loadWorld(ctx, list.map((x) => x.id), p.a, p.b);
  const N = R.summarize(w, list, p.a, p.b, now);
  const L = R.absences(w, list, p.a, p.b, now);
  const tally = (key: (x: (typeof L)[number]) => string) => {
    const o = new Map<string, number>();
    for (const x of L) o.set(key(x), (o.get(key(x)) ?? 0) + 1);
    return [...o.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([label, total]) => ({ label, total }));
  };
  const scheduled = N.reduce((t, r) => t + r.scheduled, 0);
  const live = !!w.cfg.startDate && w.cfg.startDate <= p.a && today >= p.a;
  const repeat = tally((x) => x.p.name).filter((x) => x.total > 1);
  const H = (c: Record<string, string | null>) => hrefWith("/asistencia/indicadores", sp, c);
  const block = (title: string, rows: { label: string; total: number }[]) => (
    <Card key={title} title={title}>{rows.length ? <Bars rows={rows} /> : <p className="py-4 text-center text-sm text-slate-500">Sin faltas en esta quincena.</p>}</Card>
  );
  return (
    <div className="space-y-5">
      <PageHeader title="Indicadores" subtitle="Dónde y por qué se concentran las faltas." crumbs={[{ label: "Administración" }, { label: "Asistencia" }]} />
      <PeriodNav p={p} hrefFor={(id) => H({ q: id })} />
      {sites.length > 1 && <Chips active={site} items={[{ key: "", label: "Todas las sedes", href: H({ s: null }) }, ...sites.map((x) => ({ key: x, label: x, href: H({ s: x }) }))]} />}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Faltas en la quincena" value={L.length} />
        <Stat label="Ausentismo sobre turnos" value={live && scheduled ? `${((L.length / scheduled) * 100).toLocaleString("es-CO", { maximumFractionDigits: 1 })} %` : "—"} hint={live ? `${scheduled} turnos programados` : "Aparece cuando la quincena completa se marca en Workezt"} />
        <Stat label="Llegadas tarde" value={N.reduce((t, r) => t + r.lateCount, 0)} hint={R.duration(N.reduce((t, r) => t + r.lateMin, 0))} />
        <Stat label="Salidas sin marcar" value={N.reduce((t, r) => t + r.noExit, 0)} />
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {block("Faltas por área", tally((x) => x.p.area || "Sin área"))}
        {block("Faltas por jefe", tally((x) => x.p.managerName || "Sin jefe"))}
        {block("Faltas por motivo", tally((x) => x.s.case?.motive || "Sin motivo registrado"))}
        {repeat.length > 0 && block("Personas con más de una falta", repeat)}
      </div>
    </div>
  );
}
