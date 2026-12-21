import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, Card, Field, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { Bars } from "@/components/bars";
import { helpdeskReport } from "@/lib/apps/helpdesk-reports";
import { ticketScope } from "@/lib/apps/helpdesk";

export const metadata = { title: "Reportes · Soporte al cliente" };
const TZ = "America/Bogota";
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const startOf = (ymd: string) => new Date(`${ymd}T05:00:00Z`); // medianoche en Colombia (UTC−5)
const addDays = (ymd: string, d: number) => new Date(startOf(ymd).getTime() + d * 86_400_000).toLocaleDateString("en-CA", { timeZone: TZ });
const hours = (h: number | null) => (h === null ? "—" : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${h.toLocaleString("es-CO", { maximumFractionDigits: 1 })} h` : `${(h / 24).toLocaleString("es-CO", { maximumFractionDigits: 1 })} días`);
const pctTxt = (p: number | null) => (p === null ? "—" : `${p} %`);

/** Desempeño del soporte en el periodo. */
export default async function HelpdeskReports({ searchParams }: PageProps<"/helpdesk/reports">) {
  const ctx = await requireModule("helpdesk", "helpdesk.read");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const t = today();
  const preset = str("periodo") || (str("desde") ? "custom" : "30");
  const presets: Record<string, [string, string, string]> = {
    "7": ["Últimos 7 días", addDays(t, -6), t], "30": ["Últimos 30 días", addDays(t, -29), t], mes: ["Este mes", `${t.slice(0, 8)}01`, t], "90": ["Últimos 90 días", addDays(t, -89), t],
  };
  const [, from, to] = preset === "custom" ? ["", str("desde") || t, str("hasta") || t] : presets[preset] ?? presets["30"];
  const teamId = str("equipo");
  const [teams, r] = await Promise.all([
    ctx.db.helpdeskTeam.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    helpdeskReport(ctx, { from: startOf(from), to: startOf(addDays(to, 1)), teamId: teamId || undefined, scope: ticketScope(ctx) }),
  ]);
  const maxDay = Math.max(1, ...r.byDay.map((d) => Math.max(d.created, d.solved)));

  return (
    <>
      <PageHeader title="Reportes de soporte" subtitle={`Del ${from} al ${to}${teamId ? ` · ${teams.find((x) => x.id === teamId)?.name}` : " · todos los equipos"}`} crumbs={[{ label: "Soporte al cliente", href: "/helpdesk" }, { label: "Reportes" }]} />
      <div className="mb-4 flex flex-wrap items-end gap-2">
        {Object.entries(presets).map(([k, [l]]) => <Link key={k} href={`/helpdesk/reports?periodo=${k}${teamId ? `&equipo=${teamId}` : ""}`} className={`rounded-full border px-3 py-1 text-sm ${preset === k ? "border-[var(--ork-purple)] bg-[var(--ork-purple)] text-white" : "border-[var(--ork-rule)]"}`}>{l}</Link>)}
        <form className="ml-auto flex flex-wrap items-end gap-2">
          <Field label="Desde"><input type="date" name="desde" defaultValue={from} className={input} /></Field>
          <Field label="Hasta"><input type="date" name="hasta" defaultValue={to} className={input} /></Field>
          <Field label="Equipo"><select name="equipo" defaultValue={teamId} className={input}><option value="">Todos</option>{teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          <button className={btn.secondary}>Ver</button>
        </form>
      </div>

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Tickets recibidos" value={r.created} hint={`${r.solved} resueltos en el periodo`} />
        <Stat label="Primera respuesta (promedio)" value={hours(r.firstResponseHours)} hint={`${pctTxt(r.firstOnTime)} a tiempo · ${r.unanswered} sin responder`} />
        <Stat label="Resolución (promedio)" value={hours(r.resolveHours)} hint={`${pctTxt(r.solvedOnTime)} dentro del SLA`} />
        <Stat label="Satisfacción" value={r.rating === null ? "—" : `${r.rating.toFixed(1)} / 5`} hint={`${r.ratings} calificación(es)`} />
      </div>

      {r.created === 0 && r.solved === 0 && r.open === 0 ? (
        <Card><p className="py-8 text-center text-sm text-slate-500">No hay tickets en este periodo. Cuando lleguen, aquí verás tiempos de respuesta, cumplimiento y carga por agente.</p></Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title="Recibidos vs. resueltos por día" className="lg:col-span-2">
            <div className="flex h-40 items-end gap-1 overflow-x-auto" role="img" aria-label="Tickets recibidos y resueltos por día">
              {r.byDay.map((d) => (
                <div key={d.day} className="flex min-w-3 flex-1 flex-col items-center gap-0.5" title={`${d.day}: ${d.created} recibidos, ${d.solved} resueltos`}>
                  <div className="flex h-32 w-full items-end justify-center gap-px">
                    <div className="w-1/2 rounded-t bg-[var(--ork-violet)]" style={{ height: `${(d.created / maxDay) * 100}%` }} />
                    <div className="w-1/2 rounded-t bg-emerald-500" style={{ height: `${(d.solved / maxDay) * 100}%` }} />
                  </div>
                  {r.byDay.length <= 31 && <span className="text-[9px] text-slate-400">{d.day.slice(8)}</span>}
                </div>
              ))}
            </div>
            <p className="mt-2 flex gap-4 text-xs text-slate-500"><span><span className="mr-1 inline-block h-2 w-2 rounded-sm bg-[var(--ork-violet)]" />Recibidos</span><span><span className="mr-1 inline-block h-2 w-2 rounded-sm bg-emerald-500" />Resueltos</span></p>
          </Card>

          <Card title="Por agente" padded={false} className="lg:col-span-2">
            <Table head={["Agente", "Resueltos", "Abiertos hoy", "Resolución promedio", "Dentro del SLA", "Satisfacción"]} right={[1, 2, 3, 4, 5]} empty={r.byAgent.length === 0}>
              {r.byAgent.map((a) => (
                <tr key={a.name}>
                  <td className={td}>{a.name}</td><td className={`${td} text-right tabular-nums`}>{a.solved}</td><td className={`${td} text-right tabular-nums`}>{a.open}</td>
                  <td className={`${td} text-right`}>{hours(a.avgHours)}</td><td className={`${td} text-right`}>{pctTxt(a.onTime)}</td>
                  <td className={`${td} text-right`}>{a.rating === null ? "—" : `${a.rating.toFixed(1)} (${a.ratings})`}</td>
                </tr>
              ))}
            </Table>
          </Card>

          <Card title="Por categoría"><Bars rows={r.byCategory} /></Card>
          <Card title="Por canal"><Bars rows={r.byChannel} /></Card>
          <Card title="Por prioridad"><Bars rows={r.byPriority} /></Card>
          <Card title="Por equipo"><Bars rows={r.byTeam} /></Card>
          <Card title={`Antigüedad de los abiertos (${r.open} · ${r.overdue} vencidos)`}><Bars rows={r.aging.map((a, i) => ({ ...a, tone: i === 3 ? "rose" as const : "violet" as const }))} /></Card>
          <Card title="Calificaciones"><Bars rows={r.ratingDist.map((x) => ({ ...x, tone: "emerald" as const }))} /></Card>
        </div>
      )}
    </>
  );
}
