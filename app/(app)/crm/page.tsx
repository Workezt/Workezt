import Link from "@/components/plink";
import { nowMs } from "@/lib/ui/clock";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader, Stat } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { CLOSED, crmConfig, crmStats } from "@/lib/apps/crm-pipeline";
import { nextActivities, orgDay } from "./_ui/data";
import { redirect } from "next/navigation";
import { opportunityScope } from "@/lib/apps/crm";

export const metadata = { title: "CRM" };
const DAY = 86_400_000;

/** Resumen del día del vendedor: lo que vence hoy, lo estancado y cómo va el mes. */
export default async function CrmHome() {
  const ctx = await requireModule("crm", "crm.customers.read");
  if (!ctx.can("crm.opportunities.read")) redirect("/crm/customers");
  // «Hoy» según el calendario de la empresa, no la hora del servidor
  const day = await orgDay(ctx);
  const [cfg, opps, myTasks] = await Promise.all([
    crmConfig(ctx),
    ctx.db.opportunity.findMany({ where: { ...opportunityScope(ctx), OR: [{ status: { notIn: CLOSED } }, { wonAt: { gte: new Date(nowMs() - 90 * DAY) } }, { lostAt: { gte: new Date(nowMs() - 90 * DAY) } }, { createdAt: { gte: new Date(nowMs() - 90 * DAY) } }] }, take: 5000 }),
    ctx.db.task.findMany({ where: { sourceType: "opportunity", status: "OPEN", assigneeId: ctx.user.id, dueDate: { lt: day.end } }, orderBy: { dueDate: "asc" }, take: 10 }),
  ]);
  const st = crmStats(opps, cfg);
  const cur = (v: number) => money(v, ctx.org.currency);
  const mine = opps.filter((o) => o.ownerId === ctx.user.id && !CLOSED.includes(o.status));
  const next = await nextActivities(ctx, mine.map((o) => o.id));
  const noFollow = mine.filter((o) => !next.has(o.id));
  const byId = new Map(opps.map((o) => [o.id, o]));
  const unassigned = opps.filter((o) => !o.ownerId && !CLOSED.includes(o.status)).length;
  const empty = opps.length === 0;

  return (
    <>
      <PageHeader title="CRM" subtitle="Tu día comercial: qué hacer hoy, qué se está enfriando y cómo va el mes."
        actions={ctx.can("crm.opportunities.write") ? <div className="flex gap-2"><Link href="/crm/leads" className={btn.secondary}>+ Prospecto</Link><Link href="/crm/opportunities" className={btn.primary}>Ver pipeline</Link></div> : undefined} />
      {empty ? (
        <Card title="Empieza en 3 pasos">
          <ol className="list-decimal space-y-2 pl-5 text-sm text-stone-700">
            <li>Ajusta <Link href="/crm/settings" className="underline">probabilidades, orígenes y motivos de pérdida</Link> (vienen listos para usar).</li>
            <li>Registra tus <Link href="/crm/leads" className="underline">prospectos</Link> o crea oportunidades en el <Link href="/crm/opportunities" className="underline">pipeline</Link>. Los formularios del sitio web también llegan aquí.</li>
            <li>En cada ficha programa el próximo seguimiento; cotiza desde la oportunidad y, al convertir la cotización en pedido, queda ganada.</li>
          </ol>
        </Card>
      ) : (
        <>
          <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Ganado este mes" value={cur(st.wonMonth)} hint={`${st.wonMonthCount} negocios`} href="/crm/analysis" />
            <Stat label="Pipeline abierto" value={cur(st.pipeline)} hint={`ponderado ${cur(st.weighted)}`} href="/crm/opportunities" />
            <Stat label="Prospectos por calificar" value={st.leads} hint={unassigned ? `${unassigned} sin responsable` : undefined} href="/crm/leads" />
            <Stat label="Tasa de cierre (90 días)" value={st.winRate == null ? "—" : `${st.winRate} %`} hint={st.avgCycleDays == null ? undefined : `ciclo ${st.avgCycleDays} días`} href="/crm/analysis" />
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Mis actividades de hoy y vencidas" actions={<Link href="/crm/activities" className="text-sm underline">Todas</Link>}>
              {myTasks.length === 0 ? <p className="text-sm text-stone-500">Nada pendiente para hoy. ✔</p> : (
                <ul className="divide-y divide-stone-100 text-sm">
                  {myTasks.map((t) => { const o = byId.get(t.sourceId ?? ""); const late = t.dueDate && t.dueDate < day.start; return (
                    <li key={t.id} className="flex justify-between gap-3 py-2">
                      <span>{t.description && <b>{t.description}: </b>}{t.title}{o && <> · <Link href={`/crm/opportunities/${o.id}`} className="text-[var(--ork-violet)] hover:underline">{o.title}</Link></>}</span>
                      <span className={`shrink-0 ${late ? "text-rose-600" : "text-stone-500"}`}>{late ? "Vencida" : "Hoy"}</span>
                    </li>
                  ); })}
                </ul>
              )}
            </Card>
            <Card title="Mis oportunidades sin seguimiento">
              {noFollow.length === 0 ? <p className="text-sm text-stone-500">Todas tus oportunidades abiertas tienen una próxima actividad.</p> : (
                <ul className="divide-y divide-stone-100 text-sm">
                  {noFollow.slice(0, 10).map((o) => (
                    <li key={o.id} className="flex justify-between gap-3 py-2"><Link href={`/crm/opportunities/${o.id}`} className="hover:underline">{o.title}</Link><span className="shrink-0 tabular-nums text-stone-600">{cur(Number(o.amount))}</span></li>
                  ))}
                </ul>
              )}
            </Card>
            {st.stale.length > 0 && (
              <Card title={`Estancadas (más de ${cfg.staleDays} días sin actividad)`} className="lg:col-span-2">
                <ul className="divide-y divide-stone-100 text-sm">
                  {st.stale.slice(0, 10).map((o) => (
                    <li key={o.id} className="flex justify-between gap-3 py-2"><Link href={`/crm/opportunities/${o.id}`} className="hover:underline">{o.title}</Link><span className="shrink-0 text-amber-700">{Math.floor((nowMs() - o.lastActivityAt.getTime()) / DAY)} días</span></li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
        </>
      )}
    </>
  );
}
