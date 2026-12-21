import { ActionForm, SubmitButton } from "@/components/action-form";
import { ContactFields } from "../contact-fields";
import { archiveCustomerAction, saveCustomerContact } from "../../actions";
import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { nowMs } from "@/lib/ui/clock";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { orgUsers } from "@/lib/core/members";
import { CustomFieldValues } from "@/components/custom-fields";
import { ActivityTimeline } from "@/components/activity";
import { CustomerPaymentTerms } from "@/components/customer-payment-terms";
import { stateLabel } from "@/components/workflow-bar";
import { Badge, btn, Card, PageHeader, Table, td } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { customerStats, emptyCustomerStats } from "@/lib/apps/partners";
import { Kpi, since } from "@/components/partner-ui";
import { creditStatus } from "@/lib/apps/credit";
import { canSeeCustomer, CONSENT_CHANNELS, crmOwnId } from "@/lib/apps/crm";
import { ownerScope } from "@/lib/core/scope";
import { RowAction } from "@/components/row-action";
import { InfoList } from "@/components/partner-fields";
import { getProfile, ID_TYPE_LABEL, VAT_REGIMES } from "@/lib/apps/tax/fiscal";

export default async function CustomerDetail({ params }: PageProps<"/crm/customers/[id]">) {
  const ctx = await requireModule("crm", "crm.customers.read");
  const { id } = await params;
  const c = await ctx.db.customer.findUnique({
    where: { id },
    include: {
      contacts: { where: { organizationId: ctx.orgId }, orderBy: { name: "asc" } },
      // Vendedor limitado a lo suyo: solo sus oportunidades y cotizaciones
      opportunities: { where: crmOwnId(ctx) ? { ownerId: ctx.user.id } : {}, orderBy: { createdAt: "desc" }, take: 20 },
      quotes: { where: ownerScope(ctx, "sales"), orderBy: { createdAt: "desc" }, take: 20 },
      invoices: { orderBy: { issuedAt: "desc" }, take: 20 },
    },
  });
  if (!c || !canSeeCustomer(ctx, c)) notFound();
  const archived = c.status === "ARCHIVED";
  const [defs, users, rut] = await Promise.all([getFieldDefs(ctx.db, "customer"), orgUsers(ctx), getProfile(ctx, "customer", c.id)]);
  const userMap = new Map(users.map((u) => [u.id, u.name]));
  const quoteState = await stateLabel(ctx, "quote");
  const oppState = await stateLabel(ctx, "opportunity");
  const canEdit = ctx.can("crm.customers.write");
  const showQuotes = ctx.hasModule("sales") && ctx.can("sales.quotes.read");
  const showInvoices = ctx.hasModule("invoicing") && ctx.can("invoicing.read");
  const mods = { sales: showQuotes, pos: ctx.hasModule("pos") && ctx.can("pos.read"), invoicing: showInvoices, helpdesk: ctx.hasModule("helpdesk") && ctx.can("helpdesk.read") };
  const st = (await customerStats(ctx, [c.id], mods)).get(c.id) ?? emptyCustomerStats();
  const [orders, topLines, tickets] = await Promise.all([
    mods.sales ? ctx.db.salesOrder.findMany({ where: { customerId: c.id, ...ownerScope(ctx, "sales") }, orderBy: { createdAt: "desc" }, take: 8, select: { id: true, number: true, status: true, deliveryStatus: true, total: true, createdAt: true } }) : [],
    mods.sales ? ctx.db.salesOrderLine.groupBy({ by: ["productId", "description"], where: { order: { organizationId: ctx.orgId, customerId: c.id, status: { not: "canceled" } } }, _sum: { quantity: true, total: true }, orderBy: { _sum: { total: "desc" } }, take: 6 }) : [],
    mods.helpdesk ? ctx.db.helpdeskTicket.findMany({ where: { customerId: c.id }, orderBy: { createdAt: "desc" }, take: 6, select: { id: true, number: true, subject: true, stage: true, createdAt: true } }) : [],
  ]);
  const showSales = mods.sales || mods.pos;
  const credit = c.creditLimit != null && (mods.sales || mods.invoicing) ? await creditStatus(ctx, c.id) : null;
  const cur = ctx.org.currency;
  const STAGE: Record<string, [string, string]> = { new: ["Nuevo", "blue"], in_progress: ["En curso", "amber"], waiting: ["En espera", "slate"], solved: ["Resuelto", "emerald"], cancelled: ["Cancelado", "slate"] };
  const DELIVERY: Record<string, string> = { none: "Por despachar", partial: "Despacho parcial", full: "Entregado" };

  return (
    <>
      <PageHeader title={c.name} subtitle={<span className="flex flex-wrap items-center gap-2">{[c.taxId, c.city, c.ownerId && `Responsable: ${userMap.get(c.ownerId)}`].filter(Boolean).join(" · ")}
          {archived && <Badge tone="slate">Archivado</Badge>}
          {c.tags.map((t) => <Link key={t} href={`/crm/customers?tag=${encodeURIComponent(t)}`}><Badge tone="violet">{t}</Badge></Link>)}</span>}
        crumbs={[{ label: "Clientes", href: "/crm/customers" }, { label: c.name }]}
        actions={<>
          {ctx.hasModule("tax") && ctx.can("tax.read") && <Link href={`/tax/partners/customer/${c.id}`} className={btn.secondary}>Datos tributarios</Link>}
          {showQuotes && ctx.can("sales.quotes.write") && <Link href={`/sales/quotes/new?customerId=${c.id}`} className={btn.secondary}>Nueva cotización</Link>}
          {canEdit && <RowAction action={archiveCustomerAction} fields={{ id: c.id, archive: archived ? "0" : "1" }} label={archived ? "Restaurar" : "Archivar"} />}
          {canEdit && <Link href={`/crm/customers/${c.id}/edit`} className={btn.primary}>Editar</Link>}
        </>} />
      {(showSales || mods.invoicing || mods.helpdesk) && (
        <div className={`mb-6 grid gap-3 sm:grid-cols-2 ${credit && mods.helpdesk ? "lg:grid-cols-5" : "lg:grid-cols-4"}`}>
          {showSales && <Kpi label="Compras 12 meses" value={money(st.sales12m, cur)} hint={st.orders12m ? `${num(st.orders12m)} compra${st.orders12m === 1 ? "" : "s"} · ticket ${money(st.sales12m / st.orders12m, cur)}` : "Sin compras este año"} />}
          {showSales && <Kpi label="Última compra" value={since(st.lastPurchase)} tone={st.lastPurchase && nowMs() - st.lastPurchase.getTime() > 90 * 864e5 ? "warn" : ""} hint={st.lastPurchase ? date(st.lastPurchase) : "Nunca ha comprado"} />}
          {mods.invoicing && <Kpi label="Te debe" value={money(st.receivable, cur)} tone={st.overdue > 0 ? "bad" : ""} hint={st.overdue > 0 ? `${money(st.overdue, cur)} vencido` : st.receivable ? "Al día" : "Sin saldo"} />}
          {credit && credit.limit !== null && <Kpi label="Cupo disponible" value={money(Math.max(0, credit.free ?? 0), cur)} tone={(credit.free ?? 0) <= 0 ? "bad" : (credit.free ?? 0) < credit.limit * 0.2 ? "warn" : "good"}
            hint={`Cupo ${money(credit.limit, cur)} · usado ${money(credit.used, cur)}${(credit.free ?? 0) < 0 ? ` · excedido en ${money(-(credit.free ?? 0), cur)}` : ""}`} />}
          {mods.helpdesk && <Kpi label="Soporte" value={st.openTickets ? `${st.openTickets} abiertos` : "Sin pendientes"} tone={st.openTickets ? "warn" : "good"} hint={`${tickets.length ? `Último: ${date(tickets[0].createdAt)}` : "Sin tickets"}`} />}
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Información">
            <div className="mb-5"><InfoList items={[
              ["Razón social", rut?.legalName],
              ["Documento", rut ? `${ID_TYPE_LABEL[rut.idType] ?? "Documento"} ${rut.idNumber}${rut.dv ? `-${rut.dv}` : ""}` : c.taxId],
              ["Tipo de persona", rut && (rut.personType === "NATURAL" ? "Natural" : "Jurídica")],
              ["Régimen de IVA", rut && VAT_REGIMES.find((r) => r.code === rut.vatRegime)?.label],
              ["Representante legal", [c.legalRepName, c.legalRepId && `C.C. ${c.legalRepId}`].filter(Boolean).join(" · ")],
              ["Correo", c.email && <a href={`mailto:${c.email}`} className="underline">{c.email}</a>],
              ["Correo factura electrónica", rut?.einvoiceEmail && rut.einvoiceEmail !== c.email ? rut.einvoiceEmail : null],
              ["Teléfono", c.phone],
              ["Celular / WhatsApp", c.mobile && <a href={`https://wa.me/${c.mobile.replace(/\D/g, "").replace(/^(3\d{9})$/, "57$1")}`} target="_blank" rel="noreferrer" className="underline">{c.mobile}</a>],
              ["Dirección", [rut?.address || c.address, c.city, rut?.department].filter(Boolean).join(", ")],
              ["Sitio web", c.website && <a href={/^https?:\/\//.test(c.website) ? c.website : `https://${c.website}`} target="_blank" rel="noreferrer" className="underline">{c.website}</a>],
              ["Sector", c.industry],
              ["Cómo nos conoció", c.source],
              ["Autorización de datos", c.dataConsent ? `Sí${c.dataConsentAt ? ` · desde ${date(c.dataConsentAt)}` : ""}${c.dataConsentChannel ? ` · ${CONSENT_CHANNELS[c.dataConsentChannel] ?? c.dataConsentChannel}` : ""}` : null],
              ["Cliente desde", date(c.createdAt)],
            ]} /></div>
            {!c.dataConsent && (
              <p className="mb-5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                No hay autorización de tratamiento de datos registrada (Ley 1581). Pídela antes de enviarle comunicaciones comerciales{canEdit ? <> y márcala en <Link href={`/crm/customers/${c.id}/edit`} className="underline">Editar</Link></> : null}.
              </p>
            )}
            {c.notes && <p className="mb-5 whitespace-pre-line rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">{c.notes}</p>}
            <CustomFieldValues defs={defs} values={c.customFields as Record<string, unknown>} users={userMap} />
          </Card>
          <CustomerPaymentTerms ctx={ctx} customer={{ id: c.id, name: c.name, paymentTermId: c.paymentTermId }} />
          <section id="contactos">
            <Card title={`Contactos · ${c.contacts.length}`}>
              {c.contacts.length === 0 && <p className="text-sm text-slate-600">Todavía no hay personas de contacto registradas.</p>}
              <ul className="divide-y divide-[var(--ork-rule)]">
                {c.contacts.map((contact) => (
                  <li key={contact.id} className="py-3 first:pt-0">
                    <p className="font-semibold">{contact.name}</p>
                    {contact.position && <p className="text-sm text-slate-600">{contact.position}</p>}
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                      {contact.email && <a href={`mailto:${contact.email}`} className="underline">{contact.email}</a>}
                      {contact.phone && <a href={`tel:${contact.phone.replace(/[^+\d]/g, "")}`} className="underline">{contact.phone}</a>}
                    </div>
                    {canEdit && <details className="mt-2">
                      <summary className="cursor-pointer text-sm font-medium text-[var(--ork-purple)]">Editar contacto</summary>
                      <ActionForm action={saveCustomerContact} className="mt-3 space-y-3">
                        <input type="hidden" name="customerId" value={c.id} />
                        <input type="hidden" name="contactId" value={contact.id} />
                        <ContactFields contact={contact} required />
                        <SubmitButton className={btn.secondary}>Guardar contacto</SubmitButton>
                      </ActionForm>
                    </details>}
                  </li>
                ))}
              </ul>
              {canEdit && <details className="mt-4 border-t border-[var(--ork-rule)] pt-4">
                <summary className="cursor-pointer text-sm font-semibold text-[var(--ork-purple)]">Agregar contacto</summary>
                <ActionForm action={saveCustomerContact} className="mt-4 space-y-3">
                  <input type="hidden" name="customerId" value={c.id} />
                  <ContactFields required />
                  <SubmitButton className={btn.primary}>Agregar contacto</SubmitButton>
                </ActionForm>
              </details>}
            </Card>
          </section>
          {mods.sales && (
            <Card title="Pedidos" padded={false} actions={orders.length ? <Link href={`/sales/orders?s=${encodeURIComponent(`customer:${c.name}`)}`} className="text-sm font-medium text-[var(--ork-violet)] hover:underline">Ver todos</Link> : undefined}>
              <Table head={["Número", "Despacho", "Total", "Fecha"]} empty={orders.length === 0}>
                {orders.map((o) => (
                  <tr key={o.id}><td className={td}><Link className="font-medium hover:underline" href={`/sales/orders/${o.id}`}>{o.number}</Link></td><td className={td}>{o.status === "canceled" ? <Badge tone="slate">Cancelado</Badge> : <Badge tone={o.deliveryStatus === "full" ? "emerald" : "amber"}>{DELIVERY[o.deliveryStatus] ?? o.deliveryStatus}</Badge>}</td><td className={td}>{money(o.total, cur)}</td><td className={td}>{date(o.createdAt)}</td></tr>
                ))}
              </Table>
            </Card>
          )}
          {topLines.length > 0 && (
            <Card title="Lo que más compra">
              <ul className="divide-y divide-[var(--ork-rule)]">
                {topLines.map((l, i) => (
                  <li key={i} className="flex items-center justify-between gap-3 py-2 text-sm first:pt-0 last:pb-0">
                    {l.productId ? <Link href={`/products/${l.productId}`} className="min-w-0 truncate font-medium hover:underline">{l.description}</Link> : <span className="min-w-0 truncate font-medium">{l.description}</span>}
                    <span className="shrink-0 text-right tabular-nums text-stone-600">{num(l._sum.quantity)} und · {money(l._sum.total, cur)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {mods.helpdesk && (tickets.length > 0 || ctx.can("helpdesk.write")) && (
            <Card title="Soporte" padded={false} actions={ctx.can("helpdesk.write") ? <Link href={`/helpdesk/tickets/new?customer=${c.id}`} className={btn.small}>Nuevo ticket</Link> : undefined}>
              <Table head={["Ticket", "Asunto", "Estado", "Fecha"]} empty={tickets.length === 0 ? "Este cliente no tiene tickets de soporte." : false}>
                {tickets.map((t) => (
                  <tr key={t.id}><td className={td}><Link className="font-medium hover:underline" href={`/helpdesk/tickets/${t.id}`}>{t.number}</Link></td><td className={td}>{t.subject}</td><td className={td}><Badge tone={STAGE[t.stage]?.[1] ?? "slate"}>{STAGE[t.stage]?.[0] ?? t.stage}</Badge></td><td className={td}>{date(t.createdAt)}</td></tr>
                ))}
              </Table>
            </Card>
          )}
          <Card title="Oportunidades" padded={false}>
            <Table head={["Oportunidad", "Etapa", "Valor"]} empty={c.opportunities.length === 0}>
              {c.opportunities.map((o) => { const s = oppState(o.status); return (
                <tr key={o.id}><td className={td}><Link className="font-medium hover:underline" href={`/crm/opportunities/${o.id}`}>{o.title}</Link></td><td className={td}><Badge tone={s.color}>{s.label}</Badge></td><td className={td}>{money(o.amount, ctx.org.currency)}</td></tr>
              ); })}
            </Table>
          </Card>
          {showQuotes && (
            <Card title="Cotizaciones" padded={false}>
              <Table head={["Número", "Estado", "Total", "Fecha"]} empty={c.quotes.length === 0}>
                {c.quotes.map((q) => { const s = quoteState(q.status); return (
                  <tr key={q.id}><td className={td}><Link className="font-medium hover:underline" href={`/sales/quotes/${q.id}`}>{q.number}</Link></td><td className={td}><Badge tone={s.color}>{s.label}</Badge></td><td className={td}>{money(q.total, ctx.org.currency)}</td><td className={td}>{date(q.createdAt)}</td></tr>
                ); })}
              </Table>
            </Card>
          )}
          {showInvoices && (
            <Card title="Facturas" padded={false}>
              <Table head={["Número", "Total", "Saldo", "Vence"]} empty={c.invoices.length === 0}>
                {c.invoices.map((i) => (
                  <tr key={i.id}><td className={td}>{i.number}</td><td className={td}>{money(i.total, ctx.org.currency)}</td><td className={td}>{money(i.balance, ctx.org.currency)}</td><td className={`${td} ${Number(i.balance) > 0 && i.status === "issued" && new Date(i.dueDate) < new Date() ? "font-medium text-rose-700" : ""}`}>{date(i.dueDate)}{Number(i.balance) > 0 && i.status === "issued" && new Date(i.dueDate) < new Date() ? " · vencida" : ""}</td></tr>
                ))}
              </Table>
            </Card>
          )}
        </div>
        <ActivityTimeline ctx={ctx} entityType="customer" entityId={c.id} canWrite={canEdit} />
      </div>
    </>
  );
}
