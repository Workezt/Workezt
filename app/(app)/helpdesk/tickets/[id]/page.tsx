import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";
import { agents, CHANNELS, PRIORITIES, PRIORITY_LABEL, PRIORITY_TONE, slaFailed, STAGES, STAGE_LABEL, STAGE_TONE } from "@/lib/apps/helpdesk";
import { changeTicket, reply } from "../../actions";

export default async function TicketDetail({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("helpdesk", "helpdesk.read");
  const { id } = await params;
  const t = await ctx.db.helpdeskTicket.findUnique({ where: { id }, include: { team: true, messages: { orderBy: { createdAt: "asc" } } } });
  if (!t) notFound();
  const [users, teams, customer] = await Promise.all([
    agents(ctx),
    ctx.db.helpdeskTeam.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    t.customerId ? ctx.db.customer.findUnique({ where: { id: t.customerId }, select: { id: true, name: true } }) : null,
  ]);
  const canWrite = ctx.can("helpdesk.write");
  const late = slaFailed(t);
  const portal = `/f/t/${t.accessToken}`;

  return (
    <>
      <PageHeader
        title={`${t.number} · ${t.subject}`}
        crumbs={[{ label: "Soporte al cliente", href: "/helpdesk" }, { label: "Tickets", href: "/helpdesk/tickets" }, { label: t.number }]}
        actions={<><Badge tone={STAGE_TONE[t.stage]}>{STAGE_LABEL[t.stage]}</Badge><Badge tone={PRIORITY_TONE[t.priority]}>{PRIORITY_LABEL[t.priority]}</Badge>{late && <Badge tone="rose">SLA vencido</Badge>}</>}
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Conversación">
            {t.description && (
              <div className="mb-4 rounded-xl bg-slate-50 p-3 text-sm">
                <p className="mb-1 text-xs text-slate-500">{t.contactName || "Cliente"} · {dateTime(t.createdAt)} · {CHANNELS[t.channel]}</p>
                <p className="whitespace-pre-wrap">{t.description}</p>
              </div>
            )}
            <ul className="space-y-3">
              {t.messages.map((m) => (
                <li key={m.id} className={`rounded-xl p-3 text-sm ${m.internal ? "border border-amber-200 bg-amber-50" : m.fromCustomer ? "bg-slate-50" : "ml-8 bg-violet-50"}`}>
                  <p className="mb-1 text-xs text-slate-500">{m.authorName} · {dateTime(m.createdAt)}{m.internal && " · nota interna"}{m.fromCustomer && " · cliente"}</p>
                  <p className="whitespace-pre-wrap">{m.body}</p>
                </li>
              ))}
            </ul>
            {canWrite && (
              <ActionForm action={reply} className="mt-4 space-y-2">
                <input type="hidden" name="id" value={t.id} />
                <textarea name="body" required rows={4} className={input} placeholder="Escribe la respuesta o una nota interna…" aria-label="Mensaje" />
                <div className="flex flex-wrap items-center gap-2">
                  <select name="kind" className={`${input} max-w-52`} aria-label="Tipo de mensaje"><option value="public">Respuesta al cliente</option><option value="internal">Nota interna</option></select>
                  <select name="then" className={`${input} max-w-56`} aria-label="Después de responder"><option value="">Sin cambiar etapa</option><option value="waiting">y esperar al cliente</option><option value="solved">y marcar resuelto</option></select>
                  <SubmitButton className={btn.primary} pendingText="Enviando…">Enviar</SubmitButton>
                </div>
                <p className="text-xs text-slate-400">El cliente ve las respuestas en su enlace de seguimiento. Comparte el enlace por correo o WhatsApp.</p>
              </ActionForm>
            )}
          </Card>
        </div>
        <div className="space-y-6">
          <Card title="Detalle">
            <dl className="space-y-2 text-sm">
              <div><dt className="text-xs text-slate-500">Cliente</dt><dd>{customer ? <Link href={`/crm/customers/${customer.id}`} className="text-[var(--ork-violet)] hover:underline">{customer.name}</Link> : t.contactName || "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Contacto</dt><dd>{[t.contactEmail, t.contactPhone].filter(Boolean).join(" · ") || "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Creado</dt><dd>{dateTime(t.createdAt)} · {CHANNELS[t.channel]}</dd></div>
              <div><dt className="text-xs text-slate-500">Vence (SLA)</dt><dd className={late ? "font-semibold text-rose-600" : ""}>{t.slaDeadline ? dateTime(t.slaDeadline) : "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Primera respuesta</dt><dd>{t.firstResponseAt ? dateTime(t.firstResponseAt) : "Pendiente"}</dd></div>
              {t.closedAt && <div><dt className="text-xs text-slate-500">Cerrado</dt><dd>{dateTime(t.closedAt)}</dd></div>}
              {t.rating && <div><dt className="text-xs text-slate-500">Calificación del cliente</dt><dd>{"★".repeat(t.rating)}{"☆".repeat(5 - t.rating)} {t.ratingComment && <span className="text-slate-500">· {t.ratingComment}</span>}</dd></div>}
              <div><dt className="text-xs text-slate-500">Enlace de seguimiento del cliente</dt><dd><Link href={portal} target="_blank" className="break-all text-xs text-[var(--ork-violet)] hover:underline">{portal}</Link></dd></div>
            </dl>
          </Card>
          {canWrite && (
            <Card title="Gestionar">
              <ActionForm action={changeTicket} className="space-y-3">
                <input type="hidden" name="id" value={t.id} />
                <Field label="Etapa"><select name="stage" defaultValue={t.stage} className={input}>{STAGES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></Field>
                <Field label="Prioridad" hint="Cambiarla recalcula la fecha límite"><select name="priority" defaultValue={t.priority} className={input}>{PRIORITIES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></Field>
                <Field label="Responsable"><select name="assigneeId" defaultValue={t.assigneeId ?? ""} className={input}><option value="">Sin asignar</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
                <Field label="Equipo"><select name="teamId" defaultValue={t.teamId} className={input}>{teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
                <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
