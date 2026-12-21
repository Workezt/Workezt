import Link from "@/components/plink";
import { nowMs } from "@/lib/ui/clock";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { plain } from "@/lib/core/entities";
import { availableTransitions, getWorkflow } from "@/lib/core/workflow";
import { orgUsers } from "@/lib/core/members";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RecordPicker } from "@/components/record-picker";
import { RecordTopBar, StatusTrack, type SmartButton } from "@/components/record/top-bar";
import { AppIcon } from "@/components/app-icons";
import { Chatter } from "@/components/record/chatter";
import { Tabs } from "@/components/record/tabs";
import { StatusPill } from "@/components/list/status-pill";
import { btn, Field, input, Table, td } from "@/components/ui";
import { date, dateTime, money } from "@/lib/ui/format";
import { lookupCustomers } from "../../../lookup-actions";
import { transitionAction } from "../../../entity-actions";
import { CLOSED, crmConfig, findDuplicates, PRIORITY_LABEL, probabilityOf, QUALIFICATIONS, weightedOf } from "@/lib/apps/crm-pipeline";
import { convertLeadAction, setPriorityAction, updateOpportunityAction } from "../../pipeline-actions";
import { CloseButtons } from "./close-buttons";
import { canSeeOpportunity, CONSENT_CHANNELS, crmOwnId } from "@/lib/apps/crm";
import { ownerScope } from "@/lib/core/scope";

const iso = (d?: Date | null) => (d ? d.toISOString().slice(0, 10) : "");
const DAY = 86_400_000;

export async function generateMetadata({ params }: PageProps<"/crm/opportunities/[id]">) {
  const ctx = await requireModule("crm", "crm.opportunities.read");
  const o = await ctx.db.opportunity.findUnique({ where: { id: (await params).id }, select: { title: true, ownerId: true } });
  return { title: o && canSeeOpportunity(ctx, o) ? o.title : "Oportunidad" };
}

export default async function OpportunityDetail({ params }: PageProps<"/crm/opportunities/[id]">) {
  const ctx = await requireModule("crm", "crm.opportunities.read");
  const { id } = await params;
  const o = await ctx.db.opportunity.findUnique({ where: { id }, include: { customer: true } });
  if (!o || !canSeeOpportunity(ctx, o)) notFound();
  const own = crmOwnId(ctx);
  const isLead = o.kind === "LEAD";
  const canWrite = ctx.can("crm.opportunities.write");
  const [wf, cfg, users, quotes, contacts, { transitions }, dups] = await Promise.all([
    getWorkflow(ctx.db, "opportunity"), crmConfig(ctx), orgUsers(ctx),
    ctx.can("sales.quotes.read") && ctx.hasModule("sales") ? ctx.db.quote.findMany({ where: { opportunityId: id, ...ownerScope(ctx, "sales") }, orderBy: { createdAt: "desc" }, select: { id: true, number: true, status: true, total: true, createdAt: true } }) : [],
    o.customerId ? ctx.db.contact.findMany({ where: { customerId: o.customerId }, orderBy: { name: "asc" }, select: { id: true, name: true, email: true, phone: true } }) : [],
    canWrite && !CLOSED.includes(o.status) ? availableTransitions(ctx, "opportunity", plain(o)) : { transitions: [] },
    !CLOSED.includes(o.status) ? findDuplicates(ctx, { email: o.email, phone: o.phone, companyName: o.companyName, taxId: o.taxId, excludeId: o.id, ownerId: own }) : { opportunities: [], customers: [] },
  ]);
  const um = new Map(users.map((u) => [u.id, u.name]));
  const state = wf?.states.find((s) => s.key === o.status);
  const contact = contacts.find((c) => c.id === o.contactId);
  const prob = probabilityOf(o, cfg);
  const stale = !CLOSED.includes(o.status) && nowMs() - o.lastActivityAt.getTime() > cfg.staleDays * DAY;
  const closedStates = wf?.states.filter((s) => !CLOSED.includes(s.key) || s.key === o.status) ?? [];
  const stageTransitions = transitions.filter((t) => !CLOSED.includes(t.toKey));

  const smart: SmartButton[] = [];
  if (o.customer) smart.push({ label: "Cliente", value: o.customer.name, href: `/crm/customers/${o.customer.id}`, icon: "👤" });
  if (quotes.length) smart.push({ label: "Cotizaciones", value: quotes.length, href: `/sales/quotes?q=${encodeURIComponent(o.customer?.name ?? "")}`, icon: "📄" });
  const quoted = quotes.filter((q) => !["rejected", "canceled", "lost"].includes(q.status)).reduce((s, q) => s + Number(q.total), 0);
  if (quoted) smart.push({ label: "Cotizado", value: money(quoted, ctx.org.currency), href: "#cotizaciones", icon: "💲" });

  const dataTab = (
    <ActionForm action={updateOpportunityAction} className="grid gap-4 md:grid-cols-2">
      <fieldset disabled={!canWrite} className="contents">
        <input type="hidden" name="id" value={o.id} />
        <Field label="Título"><input name="title" defaultValue={o.title} required className={input} /></Field>
        <Field label="Cliente">
          <RecordPicker name="customerId" label="Cliente" search={lookupCustomers} initial={o.customer ? { id: o.customer.id, name: o.customer.name } : null} />
        </Field>
        <Field label="Valor esperado"><input name="amount" type="number" min="0" step="1" defaultValue={Number(o.amount)} className={input} /></Field>
        <Field label={`Probabilidad (vacío = la de la etapa: ${cfg.stageProbability[o.status] ?? 10} %)`} hint={o.probability != null && !CLOSED.includes(o.status) ? "Escrita a mano para esta etapa: al pasar a otra etapa vuelve a la de la etapa." : undefined}><input name="probability" type="number" min="0" max="100" defaultValue={o.probability ?? ""} className={input} /></Field>
        <Field label="Cierre estimado"><input name="expectedClose" type="date" defaultValue={iso(o.expectedClose)} className={input} /></Field>
        <Field label="Responsable"><select name="ownerId" defaultValue={o.ownerId ?? ""} className={input}>{!own && <option value="">Sin asignar</option>}{users.filter((u) => !own || u.id === own || u.id === o.ownerId).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        {contacts.length > 0 && <Field label="Contacto del cliente"><select name="contactId" defaultValue={o.contactId ?? ""} className={input}><option value="">—</option>{contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
        <Field label="Origen"><select name="source" defaultValue={o.source} className={input}><option value="">—</option>{[...new Set([...cfg.sources, o.source].filter(Boolean))].map((s) => <option key={s}>{s}</option>)}</select></Field>
        <Field label="Etiquetas (separadas por coma)"><input name="tags" defaultValue={o.tags.join(", ")} className={input} /></Field>
        <Field label="Empresa"><input name="companyName" defaultValue={o.companyName} className={input} /></Field>
        <Field label="Persona de contacto"><input name="contactName" defaultValue={o.contactName} className={input} /></Field>
        <Field label="Correo"><input name="email" type="email" defaultValue={o.email} className={input} /></Field>
        <Field label="Teléfono / WhatsApp"><input name="phone" defaultValue={o.phone} className={input} /></Field>
        <Field label="NIT o cédula"><input name="taxId" defaultValue={o.taxId} placeholder="900123456-7" className={input} /></Field>
        <Field label="Ciudad"><input name="city" defaultValue={o.city} maxLength={80} className={input} /></Field>
        <Field label="Campaña"><input name="campaign" defaultValue={o.campaign} maxLength={120} className={input} /></Field>
        <Field label="Producto o servicio de interés"><input name="productInterest" defaultValue={o.productInterest} maxLength={160} className={input} /></Field>
        <Field label="Calificación"><select name="qualification" defaultValue={o.qualification} className={input}><option value="">Sin calificar</option>{Object.entries(QUALIFICATIONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <div className="flex flex-col justify-end gap-1 text-sm">
          <input type="hidden" name="dataConsentField" value="1" />
          <label className="flex items-center gap-2"><input type="checkbox" name="dataConsent" defaultChecked={o.dataConsent} className="h-4 w-4" /> Autorizó el tratamiento de sus datos (Ley 1581)</label>
          <select name="dataConsentChannel" aria-label="Cómo autorizó" defaultValue={o.dataConsentChannel ?? ""} className={`${input} py-1`}><option value="">¿Cómo autorizó?</option>{Object.entries(CONSENT_CHANNELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {o.dataConsent && o.dataConsentAt ? <span className="text-xs text-stone-500">Desde {dateTime(o.dataConsentAt)}</span> : <span className="text-xs text-amber-700">Sin autorización registrada: pídela antes de enviarle comunicaciones.</span>}
        </div>
        <label className="md:col-span-2"><span className="mb-1 block text-xs font-medium text-stone-600">Descripción / necesidad</span><textarea name="description" rows={4} defaultValue={o.description} className={input} /></label>
        {canWrite && <div className="md:col-span-2"><SubmitButton className={btn.primary}>Guardar cambios</SubmitButton></div>}
      </fieldset>
    </ActionForm>
  );

  const quotesTab = (
    <div id="cotizaciones" className="space-y-3">
      {ctx.hasModule("sales") && ctx.can("sales.quotes.write") && !CLOSED.includes(o.status) && (
        o.customerId
          ? <Link href={`/sales/quotes/new?customerId=${o.customerId}&opportunityId=${o.id}`} className={btn.primary}>+ Nueva cotización</Link>
          : <p className="text-sm text-stone-600">Para cotizar, primero {isLead ? "convierte el prospecto (crea o elige el cliente)" : "elige el cliente en la pestaña Datos"}.</p>
      )}
      {quotes.length === 0 ? <p className="text-sm text-stone-500">Aún no hay cotizaciones de esta oportunidad.{cfg.winOnOrder ? " Cuando una se convierta en pedido, la oportunidad queda ganada sola." : ""}</p> : (
        <Table head={["Número", "Fecha", "Estado", "Total"]} right={[3]}>
          {quotes.map((q) => (
            <tr key={q.id} className="border-t border-stone-100">
              <td className={td}><Link href={`/sales/quotes/${q.id}`} className="font-medium hover:underline">{q.number}</Link></td>
              <td className={td}>{date(q.createdAt)}</td><td className={td}>{q.status}</td>
              <td className={`${td} text-right tabular-nums`}>{money(q.total, ctx.org.currency)}</td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );

  return (
    <>
      <RecordTopBar listLabel={isLead ? "Prospectos" : "Pipeline"} listHref={isLead ? "/crm/leads" : "/crm/opportunities"} title={o.title} smart={smart} />
      <div className="mx-auto max-w-[1180px] space-y-6">
        <section className="rounded-2xl border border-[var(--ork-rule)] bg-white p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-5">
            <div className="flex min-w-0 items-start gap-4">
              <AppIcon name="crm" size={48} />
              <div className="min-w-0">
                <p className="text-xs font-medium uppercase tracking-wide text-stone-500">{isLead ? "Prospecto" : "Oportunidad"}{o.source && ` · ${o.source}`}</p>
                <h1 className="font-display text-3xl font-bold leading-tight">{o.title}</h1>
                <p className="mt-1 text-sm">
                  {o.customer ? <Link href={`/crm/customers/${o.customer.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{o.customer.name}</Link> : <span className="font-medium">{o.companyName || "Sin empresa"}</span>}
                  <span className="text-stone-500">{[contact?.name ?? o.contactName, contact?.email ?? o.email, contact?.phone ?? o.phone].filter(Boolean).map((x) => ` · ${x}`).join("")}</span>
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  <span><b className="text-lg">{money(o.amount, ctx.org.currency)}</b> <span className="text-stone-500">· {prob} %{o.probability != null && !CLOSED.includes(o.status) ? " (manual)" : ""}{o.qualification ? ` · ${QUALIFICATIONS[o.qualification] ?? o.qualification}` : ""} · ponderado {money(weightedOf(o, cfg), ctx.org.currency)}</span></span>
                  {o.expectedClose && <span className={o.expectedClose < new Date() && !CLOSED.includes(o.status) ? "text-rose-600" : "text-stone-600"}>Cierre {date(o.expectedClose)}</span>}
                  <span className="text-stone-600">{o.ownerId ? um.get(o.ownerId) ?? "—" : "Sin asignar"}</span>
                  {canWrite ? (
                    <span className="flex items-center" aria-label={`Prioridad: ${PRIORITY_LABEL[o.priority]}`}>
                      {[1, 2, 3].map((p) => (
                        <ActionForm key={p} action={setPriorityAction} className="inline"><input type="hidden" name="id" value={o.id} /><input type="hidden" name="priority" value={o.priority === p ? p - 1 : p} />
                          <button title={PRIORITY_LABEL[p]} className={`px-0.5 text-lg leading-none ${o.priority >= p ? "text-amber-500" : "text-stone-300 hover:text-amber-300"}`}>★</button>
                        </ActionForm>
                      ))}
                    </span>
                  ) : o.priority > 0 && <span className="text-amber-500">{"★".repeat(o.priority)}</span>}
                </div>
                {o.tags.length > 0 && <div className="mt-2 flex flex-wrap gap-1">{o.tags.map((t) => <span key={t} className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-600">{t}</span>)}</div>}
              </div>
            </div>
            <div className="flex flex-col items-end gap-3">
              <StatusPill label={o.status === "lost" && isLead ? "Descartado" : state?.label ?? o.status} tone={state?.color} />
              {canWrite && (
                <div className="flex flex-wrap justify-end gap-2">
                  {!isLead && stageTransitions.map((t) => (
                    <ActionForm key={t.id} action={transitionAction}>
                      <input type="hidden" name="entityType" value="opportunity" /><input type="hidden" name="entityId" value={o.id} /><input type="hidden" name="transitionId" value={t.id} />
                      <SubmitButton pendingText="…" className="rounded-full bg-[var(--ork-purple)] px-4 py-1.5 text-sm font-medium text-white hover:bg-[var(--ork-violet)]">{t.label}{t.requiresApproval ? " · requiere aprobación" : ""}</SubmitButton>
                    </ActionForm>
                  ))}
                  <CloseButtons id={o.id} status={o.status} lostReasons={cfg.lostReasons} isLead={isLead} />
                </div>
              )}
            </div>
          </div>
          {!isLead && wf && <div className="mt-6 border-t border-stone-100 pt-5"><StatusTrack states={closedStates} current={o.status} /></div>}
          {o.status === "won" && o.wonAt && <p className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">🏆 Ganada el {dateTime(o.wonAt)}</p>}
          {o.status === "lost" && (
            <div className="mt-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              <p className="font-semibold">{isLead ? "Descartado" : "Perdida"}{o.lostAt && ` el ${dateTime(o.lostAt)}`} · {o.lostReason || "sin motivo"}</p>
              {o.lostNote && <p className="mt-1">{o.lostNote}</p>}
            </div>
          )}
          {stale && <p className="mt-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Sin movimiento desde hace {Math.floor((nowMs() - o.lastActivityAt.getTime()) / DAY)} días. Programa un seguimiento abajo.</p>}
          {(dups.opportunities.length > 0 || dups.customers.length > 0) && (
            <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <p className="font-semibold">Posibles duplicados (mismo correo, teléfono o empresa)</p>
              <ul className="mt-1 list-disc pl-5">
                {dups.customers.map((c) => <li key={c.id}>Cliente <Link href={`/crm/customers/${c.id}`} className="underline">{c.name}</Link></li>)}
                {dups.opportunities.map((d) => <li key={d.id}>{d.kind === "LEAD" ? "Prospecto" : "Oportunidad"} <Link href={`/crm/opportunities/${d.id}`} className="underline">{d.title}</Link></li>)}
              </ul>
            </div>
          )}
        </section>

        {isLead && canWrite && o.status !== "lost" && (
          <section className="rounded-2xl border-2 border-[var(--ork-violet)]/30 bg-white p-5 sm:p-7">
            <h2 className="font-display text-lg font-semibold">Convertir en oportunidad</h2>
            <p className="mb-4 text-sm text-stone-600">Cuando el prospecto tenga una necesidad real, pásalo al pipeline. Enlázalo a un cliente existente o créalo con sus datos.</p>
            <ActionForm action={convertLeadAction} className="grid items-end gap-3 md:grid-cols-4">
              <input type="hidden" name="id" value={o.id} />
              {o.customer ? <p className="text-sm md:col-span-2">Cliente: <b>{o.customer.name}</b><input type="hidden" name="customerMode" value="keep" /></p> : <>
                <Field label="Cliente">
                  <select name="customerMode" defaultValue={dups.customers.length ? "existing" : "create"} className={input}>
                    <option value="create">Crear cliente «{o.companyName || o.contactName || "—"}»</option>
                    <option value="existing">Elegir cliente existente →</option>
                    <option value="none">Sin cliente por ahora</option>
                  </select>
                </Field>
                <Field label="Cliente existente"><RecordPicker name="customerId" label="Cliente existente" search={lookupCustomers} initial={dups.customers[0] ?? null} /></Field>
              </>}
              <Field label="Valor esperado"><input name="amount" type="number" min="0" defaultValue={Number(o.amount) || ""} className={input} /></Field>
              <Field label="Cierre estimado"><input name="expectedClose" type="date" className={input} /></Field>
              <SubmitButton className={btn.primary}>Convertir</SubmitButton>
            </ActionForm>
          </section>
        )}

        <section className="rounded-2xl border border-[var(--ork-rule)] bg-white p-5 sm:p-7">
          <Tabs tabs={[
            { key: "data", label: "Datos", content: dataTab },
            ...(ctx.hasModule("sales") ? [{ key: "quotes", label: `Cotizaciones${quotes.length ? ` (${quotes.length})` : ""}`, content: quotesTab }] : []),
          ]} />
          <p className="mt-4 text-xs text-stone-400">Creada {dateTime(o.createdAt)}{o.convertedAt && isLead === false && o.convertedAt.getTime() - o.createdAt.getTime() > 60_000 ? ` · convertida ${date(o.convertedAt)}` : ""} · última actividad {dateTime(o.lastActivityAt)}</p>
        </section>

        <Chatter ctx={ctx} entityType="opportunity" entityId={o.id} canWrite={canWrite} />
      </div>
    </>
  );
}
