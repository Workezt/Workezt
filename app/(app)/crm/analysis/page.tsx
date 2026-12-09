import Link from "@/components/plink";
import { nowMs } from "@/lib/ui/clock";
import { requireModule } from "@/lib/core/context";
import { orgUsers } from "@/lib/core/members";
import { getWorkflow } from "@/lib/core/workflow";
import { Card, Empty, PageHeader, Stat, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { CLOSED, crmConfig, crmStats, weightedOf } from "@/lib/apps/crm-pipeline";
import { Bars } from "@/components/bars";
import { opportunityScope } from "@/lib/apps/crm";

export const metadata = { title: "Análisis del CRM" };
const DAY = 86_400_000;
const PERIODS: Record<string, [string, number]> = { "30": ["Últimos 30 días", 30], "90": ["Últimos 90 días", 90], "180": ["Últimos 6 meses", 180], "365": ["Último año", 365] };

/** Pronóstico de ventas, embudo por etapa, desempeño por vendedor, orígenes y motivos de pérdida. */
export default async function CrmAnalysis({ searchParams }: PageProps<"/crm/analysis">) {
  const ctx = await requireModule("crm", "crm.opportunities.read");
  const p = (await searchParams).periodo;
  const period = typeof p === "string" && PERIODS[p] ? p : "90";
  const from = new Date(nowMs() - PERIODS[period][1] * DAY);
  const [opps, cfg, users, wf] = await Promise.all([
    ctx.db.opportunity.findMany({ where: { ...opportunityScope(ctx), OR: [{ status: { notIn: CLOSED } }, { createdAt: { gte: from } }, { wonAt: { gte: from } }, { lostAt: { gte: from } }] }, take: 5000 }),
    crmConfig(ctx), orgUsers(ctx), getWorkflow(ctx.db, "opportunity"),
  ]);
  const cur = (v: number) => money(v, ctx.org.currency);
  if (!opps.length) return (<><PageHeader title="Análisis" /><Empty title="Aún no hay datos para analizar">Cuando registres prospectos y oportunidades verás aquí el pronóstico, la tasa de cierre, el ciclo de venta y por qué se pierden negocios.</Empty></>);
  const st = crmStats(opps, cfg, new Date(), from);
  const um = new Map(users.map((u) => [u.id, u.name]));
  const open = opps.filter((o) => o.kind === "OPPORTUNITY" && !CLOSED.includes(o.status));
  const funnel = (wf?.states ?? []).filter((s) => !CLOSED.includes(s.key)).map((s) => {
    const list = open.filter((o) => o.status === s.key);
    return { label: s.label, value: list.reduce((a, o) => a + Number(o.amount), 0), hint: `${list.length} · pond. ${cur(list.reduce((a, o) => a + weightedOf(o, cfg), 0))}` };
  });

  return (
    <>
      <PageHeader title="Análisis" subtitle="Pronóstico con el valor ponderado por probabilidad. Tasas y ciclo calculados sobre el periodo elegido."
        actions={<div className="flex flex-wrap gap-1 rounded-full border border-[var(--ork-rule)] p-0.5 text-sm">{Object.entries(PERIODS).map(([k, [l]]) => <Link key={k} href={`/crm/analysis?periodo=${k}`} className={`rounded-full px-3 py-1 ${k === period ? "bg-[var(--ork-purple)] text-white" : ""}`}>{l}</Link>)}</div>} />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Pipeline abierto" value={cur(st.pipeline)} hint={`${st.openCount} oportunidades · ponderado ${cur(st.weighted)}`} href="/crm/opportunities" />
        <Stat label="Ganado en el periodo" value={cur(st.wonAmount)} hint={`${st.won} negocios${st.avgDeal ? ` · promedio ${cur(st.avgDeal)}` : ""}`} />
        <Stat label="Tasa de cierre" value={st.winRate == null ? "—" : `${st.winRate} %`} hint={`${st.won} ganadas · ${st.lost} perdidas`} />
        <Stat label="Ciclo de venta" value={st.avgCycleDays == null ? "—" : `${st.avgCycleDays} días`} hint={`Conversión de prospectos: ${st.conversion == null ? "—" : `${st.conversion} %`}`} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Pronóstico por mes de cierre">
          <Table head={["Mes", "Oport.", "Valor", "Ponderado"]} right={[1, 2, 3]}>
            {st.forecast.map((m) => (
              <tr key={m.key} className={`border-t border-stone-100 ${m.key === "late" ? "text-rose-700" : ""}`}>
                <td className={td}>{m.label}</td><td className={`${td} text-right`}>{m.count}</td>
                <td className={`${td} text-right tabular-nums`}>{cur(m.amount)}</td><td className={`${td} text-right font-medium tabular-nums`}>{cur(m.weighted)}</td>
              </tr>
            ))}
          </Table>
          <p className="mt-2 text-xs text-stone-500">«Atrasadas»: su cierre estimado ya pasó y siguen abiertas. «Sin fecha»: ponles cierre estimado para que cuenten en el mes.</p>
        </Card>
        <Card title="Embudo por etapa (abiertas)">{funnel.length ? <Bars rows={funnel} format={cur} /> : <p className="text-sm text-stone-500">Sin etapas abiertas.</p>}</Card>

        <Card title="Por vendedor" className="lg:col-span-2">
          <Table head={["Vendedor", "Abiertas", "Pipeline", "Ponderado", "Ganadas", "Valor ganado", "Tasa de cierre"]} right={[1, 2, 3, 4, 5, 6]}>
            {st.byOwner.map((r) => (
              <tr key={r.owner} className="border-t border-stone-100">
                <td className={td}>{r.owner ? um.get(r.owner) ?? "—" : "Sin asignar"}</td><td className={`${td} text-right`}>{r.open}</td>
                <td className={`${td} text-right tabular-nums`}>{cur(r.pipeline)}</td><td className={`${td} text-right tabular-nums`}>{cur(r.weighted)}</td>
                <td className={`${td} text-right`}>{r.won}</td><td className={`${td} text-right tabular-nums`}>{cur(r.wonAmount)}</td>
                <td className={`${td} text-right`}>{r.winRate == null ? "—" : `${r.winRate} %`}</td>
              </tr>
            ))}
          </Table>
        </Card>

        <Card title="Origen de los negocios (creados en el periodo)">
          {st.bySource.length ? (
            <Table head={["Origen", "Entraron", "A pipeline", "Ganados", "Valor ganado"]} right={[1, 2, 3, 4]}>
              {st.bySource.map((r) => (
                <tr key={r.source} className="border-t border-stone-100">
                  <td className={td}>{r.source}</td><td className={`${td} text-right`}>{r.total}</td><td className={`${td} text-right`}>{r.opportunities}</td>
                  <td className={`${td} text-right`}>{r.won}</td><td className={`${td} text-right tabular-nums`}>{cur(r.wonAmount)}</td>
                </tr>
              ))}
            </Table>
          ) : <p className="text-sm text-stone-500">No se creó nada en el periodo.</p>}
        </Card>
        <Card title="¿Por qué perdemos?">
          {st.lostReasons.length ? <Bars rows={st.lostReasons.map((r) => ({ label: r.reason, value: r.count, hint: cur(r.amount), tone: "rose" as const }))} /> : <p className="text-sm text-stone-500">No se perdió nada en el periodo. 🎉</p>}
        </Card>

        {(st.stale.length > 0 || st.overdueClose.length > 0) && (
          <Card title="Necesitan atención" className="lg:col-span-2">
            <Table head={["Oportunidad", "Problema", "Valor", "Responsable"]} right={[2]}>
              {[...st.overdueClose.map((o) => [o, "Cierre estimado vencido"] as const), ...st.stale.filter((o) => !st.overdueClose.includes(o)).map((o) => [o, `Sin actividad hace ${Math.floor((nowMs() - o.lastActivityAt.getTime()) / DAY)} días`] as const)].slice(0, 30).map(([o, why]) => (
                <tr key={o.id} className="border-t border-stone-100">
                  <td className={td}><Link href={`/crm/opportunities/${o.id}`} className="hover:underline">{o.title}</Link></td>
                  <td className={`${td} text-amber-700`}>{why}</td><td className={`${td} text-right tabular-nums`}>{cur(Number(o.amount))}</td>
                  <td className={td}>{o.ownerId ? um.get(o.ownerId) ?? "—" : "Sin asignar"}</td>
                </tr>
              ))}
            </Table>
          </Card>
        )}
      </div>
    </>
  );
}
