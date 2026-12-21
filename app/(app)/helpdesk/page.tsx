import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Stat } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";
import { ensureHelpdesk, helpdeskStats, OPEN_STAGES, PRIORITY_LABEL, PRIORITY_TONE, STAGES, STAGE_TONE, ticketScope } from "@/lib/apps/helpdesk";

export const metadata = { title: "Soporte al cliente" };

const hours = (h: number) => (h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${h.toLocaleString("es-CO", { maximumFractionDigits: 1 })} h` : `${(h / 24).toLocaleString("es-CO", { maximumFractionDigits: 1 })} días`);

export default async function HelpdeskHome() {
  const ctx = await requireModule("helpdesk", "helpdesk.read");
  await ensureHelpdesk(ctx);
  const scope = ticketScope(ctx);
  const sc = { AND: [scope] };
  const st = await helpdeskStats(ctx, scope);
  const now = new Date();
  const [mine, total, attention, noReply, canned] = await Promise.all([
    ctx.db.helpdeskTicket.count({ where: { assigneeId: ctx.user.id, stage: { in: OPEN_STAGES } } }),
    ctx.db.helpdeskTicket.count({ where: sc }),
    ctx.db.helpdeskTicket.findMany({
      where: { ...sc, stage: { in: OPEN_STAGES }, OR: [{ slaDeadline: { lt: now } }, { firstResponseAt: null, firstResponseDeadline: { lt: now } }, { firstResponseAt: null, priority: { gte: 2 } }] },
      orderBy: [{ priority: "desc" }, { slaDeadline: "asc" }], take: 8, select: { id: true, number: true, subject: true, contactName: true, priority: true, slaDeadline: true, firstResponseAt: true },
    }),
    ctx.db.helpdeskTicket.count({ where: { ...sc, stage: { in: OPEN_STAGES }, firstResponseAt: null } }),
    ctx.db.helpdeskCanned.count(),
  ]);
  const manage = ctx.can("helpdesk.manage");

  return (
    <>
      <PageHeader
        title="Soporte al cliente"
        subtitle="Tickets de clientes con prioridad, responsable y tiempo límite de resolución."
        actions={<>
          <Link href={`/f/${ctx.org.slug}/soporte`} target="_blank" className={btn.secondary}>Formulario público ↗</Link>
          <Link href="/helpdesk/tickets?view=kanban" className={btn.secondary}>Tablero</Link>
          {ctx.can("helpdesk.write") && <Link href="/helpdesk/tickets/new" className={btn.primary}>Nuevo ticket</Link>}
        </>}
      />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Mis tickets abiertos" value={mine} href={`/helpdesk/tickets?assignee=${ctx.user.id}`} />
        <Stat label="Abiertos" value={st.open} hint={`${st.unassigned} sin asignar`} href="/helpdesk/tickets" />
        <Stat label="Sin primera respuesta" value={<span className={noReply ? "text-amber-700" : ""}>{noReply}</span>} hint={`${st.urgent} de prioridad alta o urgente`} href="/helpdesk/tickets?f=noreply" />
        <Stat label="Vencidos (SLA)" value={<span className={st.overdue ? "text-rose-600" : ""}>{st.overdue}</span>} href="/helpdesk/tickets?overdue=1" />
      </div>
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Resueltos (30 días)" value={st.solved30} />
        <Stat label="Tiempo promedio de resolución" value={st.solved30 ? hours(st.avgHours) : "—"} />
        <Stat label="Resueltos a tiempo" value={st.solved30 ? `${Math.round(st.onTime * 100)} %` : "—"} hint={st.solved30 ? `Primera respuesta: ${hours(st.firstResponse)}` : undefined} />
        <Stat label="Satisfacción" value={st.rating ? `${st.rating.toFixed(1)} / 5` : "—"} hint={`${st.ratings} calificación(es)`} />
      </div>
      {total === 0 && (
        <Card title="Cómo empezar con soporte" className="mb-6">
          <ol className="grid gap-4 text-sm text-stone-700 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["1. Equipos y tiempos", <>Define en <Link href="/helpdesk/teams" className="underline">Equipos</Link> cuántas horas tienes para responder y resolver según la prioridad, y quiénes reciben los tickets.</>],
              ["2. Respuestas rápidas", <>Guarda en <Link href="/helpdesk/settings" className="underline">Configuración</Link> las respuestas que más repites y las categorías (garantía, reclamo…).</>],
              ["3. Recibe solicitudes", <>Comparte el <Link href={`/f/${ctx.org.slug}/soporte`} target="_blank" className="underline">formulario público</Link> o crea tickets cuando te llamen o escriban por WhatsApp.</>],
              ["4. Responde y mide", "El cliente sigue su caso con un enlace privado, responde y califica. En Reportes ves tiempos, cumplimiento y satisfacción."],
            ].map(([t, d]) => <li key={String(t)} className="rounded-xl bg-stone-50 p-3"><p className="mb-1 font-semibold text-stone-900">{t}</p><p>{d}</p></li>)}
          </ol>
        </Card>
      )}
      {attention.length > 0 && (
        <Card title="Requieren atención" className="mb-6" actions={<Link href="/helpdesk/tickets?overdue=1" className={btn.small}>Ver vencidos</Link>}>
          <ul className="divide-y divide-slate-100">
            {attention.map((t) => {
              const late = t.slaDeadline && t.slaDeadline < now;
              return (
                <li key={t.id}><Link href={`/helpdesk/tickets/${t.id}`} className="flex flex-wrap items-center gap-2 px-1 py-2 hover:bg-slate-50">
                  <Badge tone={PRIORITY_TONE[t.priority]}>{PRIORITY_LABEL[t.priority]}</Badge>
                  <span className="font-medium">{t.number}</span><span className="min-w-0 flex-1 truncate text-sm text-slate-600">{t.subject} · {t.contactName || "—"}</span>
                  <span className={`text-xs ${late ? "font-semibold text-rose-600" : "text-amber-700"}`}>{late ? `Venció ${dateTime(t.slaDeadline!)}` : "Sin primera respuesta"}</span>
                </Link></li>
              );
            })}
          </ul>
        </Card>
      )}
      {total > 0 && manage && canned === 0 && <p className="mb-6 rounded-xl border border-violet-200 bg-violet-50 px-4 py-2 text-sm text-violet-900">Consejo: crea <Link href="/helpdesk/settings" className="font-medium underline">respuestas rápidas</Link> para contestar en segundos las preguntas que más se repiten.</p>}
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
