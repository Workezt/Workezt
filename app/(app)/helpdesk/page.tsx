import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Stat } from "@/components/ui";
import { ensureHelpdesk, helpdeskStats, STAGES, STAGE_TONE } from "@/lib/apps/helpdesk";

export const metadata = { title: "Soporte al cliente" };

const hours = (h: number) => (h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${h.toLocaleString("es-CO", { maximumFractionDigits: 1 })} h` : `${(h / 24).toLocaleString("es-CO", { maximumFractionDigits: 1 })} días`);

export default async function HelpdeskHome() {
  const ctx = await requireModule("helpdesk", "helpdesk.read");
  await ensureHelpdesk(ctx);
  const st = await helpdeskStats(ctx);
  const mine = await ctx.db.helpdeskTicket.count({ where: { assigneeId: ctx.user.id, stage: { in: ["new", "in_progress", "waiting"] } } });

  return (
    <>
      <PageHeader
        title="Soporte al cliente"
        subtitle="Tickets de clientes con prioridad, responsable y tiempo límite de resolución."
        actions={<>
          <Link href={`/f/${ctx.org.slug}/soporte`} target="_blank" className={btn.secondary}>Formulario público ↗</Link>
          {ctx.can("helpdesk.write") && <Link href="/helpdesk/tickets/new" className={btn.primary}>Nuevo ticket</Link>}
        </>}
      />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Mis tickets abiertos" value={mine} href={`/helpdesk/tickets?assignee=${ctx.user.id}`} />
        <Stat label="Abiertos" value={st.open} hint={`${st.unassigned} sin asignar`} href="/helpdesk/tickets" />
        <Stat label="Alta prioridad / urgentes" value={st.urgent} href="/helpdesk/tickets?priority=2" />
        <Stat label="Vencidos (SLA)" value={<span className={st.overdue ? "text-rose-600" : ""}>{st.overdue}</span>} href="/helpdesk/tickets?overdue=1" />
      </div>
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Resueltos (30 días)" value={st.solved30} />
        <Stat label="Tiempo promedio de resolución" value={st.solved30 ? hours(st.avgHours) : "—"} />
        <Stat label="Resueltos a tiempo" value={st.solved30 ? `${Math.round(st.onTime * 100)} %` : "—"} hint={st.solved30 ? `Primera respuesta: ${hours(st.firstResponse)}` : undefined} />
        <Stat label="Satisfacción" value={st.rating ? `${st.rating.toFixed(1)} / 5` : "—"} hint={`${st.ratings} calificación(es)`} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Por etapa">
          <ul className="space-y-2">
            {STAGES.map((s) => (
              <li key={s.id}><Link href={`/helpdesk/tickets?stage=${s.id}`} className="flex items-center justify-between rounded-lg px-2 py-1.5 hover:bg-slate-50"><Badge tone={STAGE_TONE[s.id]}>{s.label}</Badge><span className="tabular-nums">{st.byStage[s.id] ?? 0}</span></Link></li>
            ))}
          </ul>
        </Card>
        <Card title="Equipos" actions={ctx.can("helpdesk.manage") ? <Link href="/helpdesk/teams" className={btn.small}>Configurar</Link> : undefined}>
          <ul className="space-y-2">
            {st.teams.map((t) => (
              <li key={t.id}><Link href={`/helpdesk/tickets?team=${t.id}`} className="flex items-center justify-between rounded-lg px-2 py-1.5 hover:bg-slate-50"><span>{t.name}</span><span className="text-sm text-slate-500">{t.open} abierto(s)</span></Link></li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
