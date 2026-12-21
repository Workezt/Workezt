import { headers } from "next/headers";
import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";
import { agents, CHANNELS, fillCanned, firstResponseFailed, helpdeskSettings, PRIORITIES, PRIORITY_LABEL, PRIORITY_TONE, slaFailed, STAGES, STAGE_LABEL, STAGE_TONE, ticketScope } from "@/lib/apps/helpdesk";
import { changeTicket, confirmCustomerAction, linkDocsAction } from "../../actions";
import { Composer } from "./composer";
import { addAttachmentAction } from "@/app/(app)/entity-actions";
import { fileUrl } from "@/lib/core/files";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("helpdesk", "helpdesk.read");
  const t = await ctx.db.helpdeskTicket.findFirst({ where: { id: (await params).id, ...ticketScope(ctx) }, select: { number: true, subject: true } });
  return { title: t ? `${t.number} · ${t.subject}` : "Ticket" };
}

export default async function TicketDetail({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("helpdesk", "helpdesk.read");
  const { id } = await params;
  // Con «solo mis tickets», un ticket ajeno no existe para esta persona
  const t = await ctx.db.helpdeskTicket.findFirst({ where: { id, ...ticketScope(ctx) }, include: { team: true, messages: { orderBy: { createdAt: "asc" } } } });
  if (!t) notFound();
  const salesOn = ctx.hasModule("sales") && ctx.can("sales.quotes.read");
  const [suggested, linkedOrder, linkedInvoice, orderOptions, invoiceOptions] = await Promise.all([
    t.suggestedCustomerId && !t.customerId ? ctx.db.customer.findUnique({ where: { id: t.suggestedCustomerId }, select: { id: true, name: true } }) : null,
    t.salesOrderId ? ctx.db.salesOrder.findUnique({ where: { id: t.salesOrderId }, select: { id: true, number: true } }) : null,
    t.invoiceId ? ctx.db.invoice.findUnique({ where: { id: t.invoiceId }, select: { id: true, number: true } }) : null,
    t.customerId ? ctx.db.salesOrder.findMany({ where: { customerId: t.customerId }, orderBy: { createdAt: "desc" }, take: 30, select: { number: true } }) : [],
    t.customerId ? ctx.db.invoice.findMany({ where: { customerId: t.customerId }, orderBy: { issuedAt: "desc" }, take: 30, select: { number: true } }) : [],
  ]);
  const [users, teams, customer, cannedRaw, settings, history] = await Promise.all([
    agents(ctx),
    ctx.db.helpdeskTeam.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    t.customerId ? ctx.db.customer.findUnique({ where: { id: t.customerId }, select: { id: true, name: true } }) : null,
    ctx.db.helpdeskCanned.findMany({ where: { OR: [{ teamId: null }, { teamId: t.teamId }] }, orderBy: [{ uses: "desc" }, { name: "asc" }] }),
    helpdeskSettings(ctx),
    ctx.db.helpdeskTicket.findMany({
      where: { id: { not: t.id }, AND: [ticketScope(ctx)], OR: [...(t.customerId ? [{ customerId: t.customerId }] : []), ...(t.contactEmail ? [{ contactEmail: t.contactEmail }] : [])] },
      orderBy: { createdAt: "desc" }, take: 6, select: { id: true, number: true, subject: true, stage: true, createdAt: true },
    }).then((r) => (t.customerId || t.contactEmail ? r : [])),
  ]);
  const canWrite = ctx.can("helpdesk.write");
  const files = await ctx.db.fileObject.findMany({ where: { entityType: "att:helpdesk_ticket", entityId: t.id }, orderBy: { createdAt: "desc" }, select: { id: true, name: true, size: true } });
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
                <span>Las respuestas no se envían por correo automáticamente: el cliente las ve en su enlace. Avísale:</span>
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
              {suggested && (
                <div className="rounded-lg bg-amber-50 p-2">
                  <p className="text-xs text-amber-900">El correo coincide con un cliente, pero no está verificado. ¿Es de <strong>{suggested.name}</strong>?</p>
                  {canWrite && (
                    <div className="mt-1.5 flex gap-2">
                      <ActionForm action={confirmCustomerAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="accept" value="1" /><SubmitButton className={btn.small}>Vincular</SubmitButton></ActionForm>
                      <ActionForm action={confirmCustomerAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="accept" value="0" /><SubmitButton className={btn.small}>No es</SubmitButton></ActionForm>
                    </div>
                  )}
                </div>
              )}
              {(linkedOrder || linkedInvoice) && <div><dt className="text-xs text-slate-500">Relacionado con</dt><dd className="flex flex-wrap gap-2">
                {linkedOrder && (salesOn ? <Link href={`/sales/orders/${linkedOrder.id}`} className="text-[var(--ork-violet)] hover:underline">Pedido {linkedOrder.number}</Link> : <span>Pedido {linkedOrder.number}</span>)}
                {linkedInvoice && (ctx.hasModule("invoicing") && ctx.can("invoicing.read") ? <Link href={`/invoicing/${linkedInvoice.id}`} className="text-[var(--ork-violet)] hover:underline">Factura {linkedInvoice.number}</Link> : <span>Factura {linkedInvoice.number}</span>)}
              </dd></div>}
              <div><dt className="text-xs text-slate-500">Contacto</dt><dd>{[t.contactEmail, t.contactPhone].filter(Boolean).join(" · ") || "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Creado</dt><dd>{dateTime(t.createdAt)} · {CHANNELS[t.channel]}</dd></div>
              <div><dt className="text-xs text-slate-500">Vence (SLA)</dt><dd className={late ? "font-semibold text-rose-600" : ""}>{t.slaDeadline ? dateTime(t.slaDeadline) : "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Primera respuesta</dt><dd className={firstLate ? "font-semibold text-amber-700" : ""}>{t.firstResponseAt ? dateTime(t.firstResponseAt) : `Pendiente${t.firstResponseDeadline ? ` · límite ${dateTime(t.firstResponseDeadline)}` : ""}`}</dd></div>
              {t.category && <div><dt className="text-xs text-slate-500">Categoría</dt><dd>{t.category}</dd></div>}
              {t.tags.length > 0 && <div><dt className="text-xs text-slate-500">Etiquetas</dt><dd className="flex flex-wrap gap-1">{t.tags.map((g) => <Badge key={g}>{g}</Badge>)}</dd></div>}
              {t.closedAt && <div><dt className="text-xs text-slate-500">Cerrado</dt><dd>{dateTime(t.closedAt)}</dd></div>}
              {t.reopenedAt && <div><dt className="text-xs text-slate-500">Reabierto</dt><dd>{dateTime(t.reopenedAt)}</dd></div>}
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
          {canWrite && (
            <Card title="Pedido o factura relacionados">
              <ActionForm action={linkDocsAction} className="space-y-3">
                <input type="hidden" name="id" value={t.id} />
                <Field label="Pedido de venta" hint="Número del pedido; vacío para quitarlo">
                  <input name="salesOrder" list="ticket-orders" defaultValue={linkedOrder?.number ?? ""} className={input} placeholder="Ej. SO-00012" />
                </Field>
                <datalist id="ticket-orders">{orderOptions.map((o) => <option key={o.number} value={o.number} />)}</datalist>
                <Field label="Factura" hint="Número de la factura; vacío para quitarla">
                  <input name="invoice" list="ticket-invoices" defaultValue={linkedInvoice?.number ?? ""} className={input} placeholder="Ej. FV-00034" />
                </Field>
                <datalist id="ticket-invoices">{invoiceOptions.map((o) => <option key={o.number} value={o.number} />)}</datalist>
                <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
              </ActionForm>
            </Card>
          )}
          <Card title={`Adjuntos${files.length ? ` (${files.length})` : ""}`}>
            {files.length > 0 ? (
              <ul className="mb-3 space-y-1 text-sm">
                {files.map((f) => (
                  <li key={f.id} className="flex justify-between gap-2">
                    <a href={fileUrl(f.id)} target="_blank" rel="noopener" className="truncate text-[var(--ork-violet)] hover:underline">📎 {f.name}</a>
                    <span className="shrink-0 text-xs text-slate-400">{f.size < 1048576 ? `${Math.ceil(f.size / 1024)} KB` : `${(f.size / 1048576).toFixed(1)} MB`}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="mb-3 text-sm text-slate-400">Sin archivos. Adjunta fotos, capturas o documentos del caso (uso interno: el cliente no los ve).</p>}
            {canWrite && (
              <ActionForm action={addAttachmentAction} className="flex flex-wrap items-center gap-2">
                <input type="hidden" name="entityType" value="helpdesk_ticket" />
                <input type="hidden" name="entityId" value={t.id} />
                <input type="file" name="files" multiple aria-label="Archivos a adjuntar" className="min-w-0 flex-1 text-xs file:mr-2 file:rounded-full file:border-0 file:bg-slate-100 file:px-3 file:py-1 file:text-xs" />
                <SubmitButton className={btn.small}>Adjuntar</SubmitButton>
              </ActionForm>
            )}
          </Card>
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
