import { headers } from "next/headers";
import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";
import { agents, CHANNELS, fillCanned, firstResponseFailed, helpdeskSettings, PRIORITIES, PRIORITY_LABEL, PRIORITY_TONE, slaFailed, STAGES, STAGE_LABEL, STAGE_TONE } from "@/lib/apps/helpdesk";
import { changeTicket } from "../../actions";
import { Composer } from "./composer";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("helpdesk", "helpdesk.read");
  const t = await ctx.db.helpdeskTicket.findUnique({ where: { id: (await params).id }, select: { number: true, subject: true } });
  return { title: t ? `${t.number} · ${t.subject}` : "Ticket" };
}

export default async function TicketDetail({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("helpdesk", "helpdesk.read");
  const { id } = await params;
  const t = await ctx.db.helpdeskTicket.findUnique({ where: { id }, include: { team: true, messages: { orderBy: { createdAt: "asc" } } } });
  if (!t) notFound();
  const [users, teams, customer, cannedRaw, settings, history] = await Promise.all([
    agents(ctx),
    ctx.db.helpdeskTeam.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    t.customerId ? ctx.db.customer.findUnique({ where: { id: t.customerId }, select: { id: true, name: true } }) : null,
    ctx.db.helpdeskCanned.findMany({ where: { OR: [{ teamId: null }, { teamId: t.teamId }] }, orderBy: [{ uses: "desc" }, { name: "asc" }] }),
    helpdeskSettings(ctx),
    ctx.db.helpdeskTicket.findMany({
      where: { id: { not: t.id }, OR: [...(t.customerId ? [{ customerId: t.customerId }] : []), ...(t.contactEmail ? [{ contactEmail: t.contactEmail }] : [])] },
      orderBy: { createdAt: "desc" }, take: 6, select: { id: true, number: true, subject: true, stage: true, createdAt: true },
    }).then((r) => (t.customerId || t.contactEmail ? r : [])),
  ]);
  const canWrite = ctx.can("helpdesk.write");
  const late = slaFailed(t);
  const firstLate = firstResponseFailed(t);
  const portal = `/f/t/${t.accessToken}`;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const portalUrl = `${h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")}://${host}${portal}`;
  const agentName = users.find((u) => u.id === t.assigneeId)?.name ?? ctx.user.name;
  const vars = { cliente: (t.contactName || customer?.name || "").split(" ")[0] || "cliente", ticket: t.number, asunto: t.subject, agente: agentName, enlace: portalUrl };
  const canned = cannedRaw.map((c) => ({ id: c.id, name: c.name, body: fillCanned(c.body, vars) }));
  const phone = t.contactPhone.replace(/\D/g, "");
  const waText = encodeURIComponent(`Hola ${vars.cliente}, sobre tu solicitud ${t.number} (${t.subject}) puedes ver el avance y respondernos aquí: ${portalUrl}`);
  const mailHref = t.contactEmail ? `mailto:${t.contactEmail}?subject=${encodeURIComponent(`[${t.number}] ${t.subject}`)}&body=${waText}` : null;
  const categories = settings.categories.includes(t.category) || !t.category ? settings.categories : [t.category, ...settings.categories];

  return (
    <>
      <PageHeader
        title={`${t.number} · ${t.subject}`}
        crumbs={[{ label: "Soporte al cliente", href: "/helpdesk" }, { label: "Tickets", href: "/helpdesk/tickets" }, { label: t.number }]}
        actions={<><Badge tone={STAGE_TONE[t.stage]}>{STAGE_LABEL[t.stage]}</Badge><Badge tone={PRIORITY_TONE[t.priority]}>{PRIORITY_LABEL[t.priority]}</Badge>{late && <Badge tone="rose">SLA vencido</Badge>}{!late && firstLate && <Badge tone="amber">Primera respuesta tarde</Badge>}</>}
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
            {t.messages.length === 0 && !t.description && <p className="text-sm text-slate-500">Aún no hay mensajes.</p>}
            {canWrite && <Composer ticketId={t.id} canned={canned} solvedHint={false} />}
            {canWrite && (
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500">
                <span>El cliente ve las respuestas en su enlace. Avísale:</span>
                {phone && <a href={`https://wa.me/${phone.length === 10 ? `57${phone}` : phone}?text=${waText}`} target="_blank" rel="noreferrer" className={btn.small}>WhatsApp</a>}
                {mailHref && <a href={mailHref} className={btn.small}>Correo</a>}
                {!phone && !mailHref && <span>no hay teléfono ni correo de contacto.</span>}
              </div>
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
              <div><dt className="text-xs text-slate-500">Primera respuesta</dt><dd className={firstLate ? "font-semibold text-amber-700" : ""}>{t.firstResponseAt ? dateTime(t.firstResponseAt) : `Pendiente${t.firstResponseDeadline ? ` · límite ${dateTime(t.firstResponseDeadline)}` : ""}`}</dd></div>
              {t.category && <div><dt className="text-xs text-slate-500">Categoría</dt><dd>{t.category}</dd></div>}
              {t.tags.length > 0 && <div><dt className="text-xs text-slate-500">Etiquetas</dt><dd className="flex flex-wrap gap-1">{t.tags.map((g) => <Badge key={g}>{g}</Badge>)}</dd></div>}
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
                <Field label="Categoría"><select name="category" defaultValue={t.category} className={input}><option value="">Sin categoría</option>{categories.map((c) => <option key={c} value={c}>{c}</option>)}</select></Field>
                <Field label="Etiquetas" hint="Separadas por coma"><input name="tags" defaultValue={t.tags.join(", ")} className={input} /></Field>
                <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
              </ActionForm>
            </Card>
          )}
          {history.length > 0 && (
            <Card title="Otros tickets de este cliente">
              <ul className="space-y-2 text-sm">
                {history.map((h) => <li key={h.id} className="flex items-center justify-between gap-2"><Link href={`/helpdesk/tickets/${h.id}`} className="min-w-0 truncate hover:underline"><span className="font-medium">{h.number}</span> · {h.subject}</Link><Badge tone={STAGE_TONE[h.stage]}>{STAGE_LABEL[h.stage]}</Badge></li>)}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
