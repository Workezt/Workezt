import Link from "@/components/plink";
import { canSeeOwned, ownerScope } from "@/lib/core/scope";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { plain } from "@/lib/core/entities";
import { availableTransitions, getWorkflow } from "@/lib/core/workflow";
import { orgUsers } from "@/lib/core/members";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CustomFieldInputs, CustomFieldValues } from "@/components/custom-fields";
import { RecordTopBar, StatusTrack, type SmartButton } from "@/components/record/top-bar";
import { AppIcon } from "@/components/app-icons";
import { Chatter } from "@/components/record/chatter";
import { termsWithCurrent } from "@/lib/apps/payment-terms";
import { TracePanel } from "@/components/trace/trace-panel";
import { Tabs } from "@/components/record/tabs";
import { StatusPill } from "@/components/list/status-pill";
import { transitionAction } from "../../../entity-actions";
import { saveQuote } from "../../actions";
import { QuoteEditor, type EditorLine } from "../quote-editor";
import { date, dateTime, money, num } from "@/lib/ui/format";
import { editorOptions, editorStock, productTax } from "../editor-data";
import { isQuoteExpired, validDayKey, validDisplay } from "@/lib/ui/quote-validity";
import { belowCost } from "@/lib/apps/sales-controls";
import { creditStatus } from "@/lib/apps/credit";
import { CreditAlert } from "@/components/credit-alert";
import { ShareQuote } from "./share-quote";
import { saveAsTemplate } from "../../actions";
import { btn, input } from "@/components/ui";

const n = (v: unknown) => Number(v ?? 0);
const iso = (d?: Date | null) => validDayKey(d);

export default async function QuoteDetail({ params }: PageProps<"/sales/quotes/[id]">) {
  const ctx = await requireModule("sales", "sales.quotes.read");
  const { id } = await params;
  const q = await ctx.db.quote.findUnique({ where: { id }, include: { customer: true, lines: { orderBy: { position: "asc" } } } });
  if (!q || !canSeeOwned(ctx, "sales", q.ownerId)) notFound();

  const [wf, { transitions }, users, defs, approvals, so, order, products, terms, pricelists, opts] = await Promise.all([
    getWorkflow(ctx.db, "quote"), availableTransitions(ctx, "quote", plain(q)), orgUsers(ctx), getFieldDefs(ctx.db, "quote"),
    ctx.db.approval.findMany({ where: { entityType: "quote", entityId: id }, orderBy: { createdAt: "desc" } }),
    ctx.db.salesOrder.findFirst({ where: { quoteId: id }, include: { lines: true } }),
    ctx.db.quote.findMany({ where: ownerScope(ctx, "sales"), select: { id: true }, orderBy: { createdAt: "desc" } }),
    ctx.db.product.findMany({ where: { active: true, canBeSold: true }, orderBy: { name: "asc" } }),
    termsWithCurrent(ctx, q.paymentTermId),
    ctx.db.pricelist.findMany({ select: { id: true, name: true } }),
    editorOptions(ctx),
  ]);
  const [deliveries, invoices] = so ? await Promise.all([
    ctx.db.transfer.count({ where: { sourceType: "sales_order", sourceId: so.id } }),
    ctx.db.invoice.findMany({ where: { salesOrderId: so.id }, select: { id: true, total: true } }),
  ]) : [0, []];

  const um = new Map(users.map((u) => [u.id, u.name]));
  const state = wf?.states.find((s) => s.key === q.status);
  // Lo que el cliente firmó en línea queda fijo
  const editable = ["draft", "sent"].includes(q.status) && !q.signedAt && ctx.can("sales.quotes.write");
  const stock = editable ? await editorStock(ctx, products) : {};
  const credit = !so && !["rejected", "converted", "lost", "canceled"].includes(q.status) ? await creditStatus(ctx, q.customerId, { adding: n(q.total) }) : null;
  const idx = order.findIndex((o) => o.id === id);
  const cost = new Map(ctx.restricted("deny:costs") ? [] : products.map((p) => [p.id, n(p.cost)]));
  const margin = n(q.subtotal) - q.lines.reduce((s, l) => s + n(l.quantity) * (cost.get(l.productId ?? "") ?? 0), 0);
  // Línea del pedido que salió de cada línea de la cotización: por posición (un producto repetido en dos líneas no se mezcla)
  const soLine = (ql: (typeof q.lines)[number]) => {
    if (!so) return undefined;
    const same = so.lines.find((l) => l.position === ql.position && l.productId === ql.productId && l.kind === ql.kind);
    if (same) return same;
    const nth = q.lines.filter((x) => x.productId === ql.productId && x.kind === ql.kind && x.position < ql.position).length;
    return so.lines.filter((l) => l.productId === ql.productId && l.kind === ql.kind).sort((a, b) => a.position - b.position)[nth];
  };
  const hideCost = ctx.restricted("deny:costs");
  const reasons = (q.approvalReasons ?? "").split("\n").filter(Boolean);
  const underCost = !hideCost && reasons.length ? belowCost(q.lines, cost, n(q.globalDiscountPct)) : [];

  const smart: SmartButton[] = [];
  if (so) smart.push({ label: "Pedido", value: so.number, href: `/sales/orders/${so.id}`, icon: "🧾" });
  if (so && deliveries) smart.push({ label: "Entregas", value: deliveries, href: `/inventory/transfers?q=${so.number}`, icon: "🚚" });
  if (invoices.length) smart.push({ label: "Facturado", value: money(invoices.reduce((s, i) => s + n(i.total), 0)), href: `/invoicing?q=${so?.number ?? ""}`, icon: "💳" });

  const readOnlyLines = (
    <div className="space-y-5">
      <div className="overflow-x-auto rounded-xl border border-stone-200">
        <table className="w-full min-w-[820px] text-sm">
          <thead className="bg-stone-50 text-left text-[13px] font-semibold text-stone-800">
            <tr><th className="px-3 py-2">Producto</th><th className="px-3 py-2 text-right">Cantidad</th>{so && <th className="px-3 py-2 text-right">Entregado</th>}{so && <th className="px-3 py-2 text-right">Facturado</th>}<th className="px-3 py-2 text-right">Precio unit.</th><th className="px-3 py-2 text-right">Desc.</th><th className="px-3 py-2 text-right">IVA</th><th className="px-3 py-2 text-right">Subtotal</th></tr>
          </thead>
          <tbody>
            {q.lines.map((l) => l.kind === "DISCOUNT" ? (
              <tr key={l.id} className="border-t border-stone-100 bg-emerald-50/60 text-emerald-800">
                <td className="px-3 py-2 font-medium" colSpan={so ? 7 : 5}>🏷 {l.description}</td>
                <td className="px-3 py-2 text-right font-medium tabular-nums">{money(l.total)}</td>
              </tr>
            ) : l.kind === "PRODUCT" ? (
              <tr key={l.id} className="border-t border-stone-100">
                <td className="px-3 py-2 font-medium text-[var(--ork-purple)]">{l.description}</td>
                <td className="px-3 py-2 text-right tabular-nums">{num(l.quantity)}</td>
                {so && <td className="px-3 py-2 text-right tabular-nums">{num(soLine(l)?.deliveredQty)}</td>}
                {so && <td className="px-3 py-2 text-right tabular-nums">{num(soLine(l)?.invoicedQty)}</td>}
                <td className="px-3 py-2 text-right tabular-nums">{money(l.unitPrice)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{n(l.discountPct) ? `${num(l.discountPct)} %` : "—"}</td>
                <td className="px-3 py-2 text-right tabular-nums">{num(l.taxRate)} %</td>
                <td className="px-3 py-2 text-right font-medium tabular-nums">{money(l.total)}</td>
              </tr>
            ) : (
              <tr key={l.id} className={`border-t border-stone-100 ${l.kind === "SECTION" ? "bg-stone-100 font-semibold" : "italic text-stone-700"}`}><td colSpan={so ? 8 : 6} className="px-3 py-2">{l.description}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid gap-6 md:grid-cols-[1fr_320px]">
        <p className="whitespace-pre-wrap text-sm text-stone-600">{q.terms || <span className="text-stone-400">Sin condiciones comerciales.</span>}</p>
        <dl className="space-y-1.5 text-sm">
          {n(q.globalDiscountPct) > 0 && <div className="flex justify-between text-xs text-stone-500"><dt>Descuento global</dt><dd>{num(q.globalDiscountPct)} % (incluido en cada línea)</dd></div>}
          <div className="flex justify-between"><dt className="text-stone-600">Subtotal</dt><dd className="tabular-nums">{money(q.subtotal)}</dd></div>
          <div className="flex justify-between"><dt className="text-stone-600">Impuestos</dt><dd className="tabular-nums">{money(q.tax)}</dd></div>
          <div className="flex items-baseline justify-between border-t border-stone-200 pt-2"><dt className="font-semibold">Total</dt><dd className="text-2xl font-semibold tabular-nums tracking-tight text-[var(--ork-ink)]">{money(q.total)}</dd></div>
          {!ctx.restricted("deny:costs") && <div className="flex justify-between pt-2 text-stone-600"><dt>Margen</dt><dd className="tabular-nums">{money(margin)} ({n(q.subtotal) ? Math.round((margin / n(q.subtotal)) * 100) : 0} %)</dd></div>}
        </dl>
      </div>
    </div>
  );

  const editor = (
    <QuoteEditor {...opts} stock={stock} templates={[]} showMargin={!ctx.restricted("deny:costs")} key={q.updatedAt.toISOString()} action={saveQuote}
      initial={{ id: q.id, customerId: q.customerId, validUntil: iso(q.validUntil), paymentTermId: q.paymentTermId ?? "", pricelistId: q.pricelistId ?? "", terms: q.terms ?? "", notes: q.notes ?? "",
        teamId: q.teamId ?? "", paymentMethod: q.paymentMethod ?? "", channel: q.channel ?? "",
        customerPoRef: q.customerPoRef ?? "", deliveryPlace: q.deliveryPlace ?? "", deliveryTime: q.deliveryTime ?? "", globalDiscountPct: n(q.globalDiscountPct), commissionPct: q.commissionPct === null ? null : n(q.commissionPct),
        lines: q.lines.map((l): EditorLine => ({ kind: l.kind as EditorLine["kind"], productId: l.productId ?? "", description: l.description, quantity: n(l.quantity), unitPrice: n(l.unitPrice), discountPct: n(l.discountPct), taxRate: n(l.taxRate), rewardCardId: l.rewardCardId, rewardPoints: l.rewardPoints === null ? null : n(l.rewardPoints) })) }}
      products={products.map((p) => ({ id: p.id, sku: p.sku, name: p.name, price: n(p.price), cost: ctx.restricted("deny:costs") ? 0 : n(p.cost), taxRate: productTax(p), unit: p.unit, salesDescription: p.salesDescription }))}
      extra={defs.length > 0 && <CustomFieldInputs defs={defs} values={q.customFields as Record<string, unknown>} legend="Despacho y facturación" wide />}
      customer={{ id: q.customer.id, name: q.customer.name }} canCreateCustomer={ctx.can("crm.customers.write")} terms={terms} customerTermId={q.customer.paymentTermId} pricelists={pricelists} />
  );

  return (
    <>
      <RecordTopBar listLabel="Cotizaciones" listHref="/sales/quotes" title={q.number} newHref={ctx.can("sales.quotes.write") ? "/sales/quotes/new" : undefined} smart={smart}
        pager={{ index: idx + 1, total: order.length, prevHref: idx > 0 ? `/sales/quotes/${order[idx - 1].id}` : undefined, nextHref: idx < order.length - 1 ? `/sales/quotes/${order[idx + 1].id}` : undefined }} />

      <div className="mx-auto max-w-[1180px] space-y-6">
        {credit && <CreditAlert status={credit} customerId={q.customerId} what="esta cotización" />}
        {reasons.length > 0 && ["draft", "sent", "pending_approval"].includes(q.status) && (
          <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p className="font-semibold">{q.status === "pending_approval" ? "Esperando aprobación por precio o descuento" : "Al registrar la aceptación, esta cotización requerirá aprobación"}</p>
            <ul className="mt-1 list-disc pl-5">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>
            {underCost.length > 0 && <p className="mt-2 text-xs">Bajo el costo: {underCost.map((u) => `${u.description} (neto ${money(u.net)} · costo ${money(u.cost)})`).join(" · ")}</p>}
          </div>
        )}
        {/* Encabezado del documento */}
        <section className="rounded-2xl border border-[var(--ork-rule)] bg-white p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-5">
            <div className="flex min-w-0 items-start gap-4">
              <AppIcon name="sales" size={48} />
              <div className="min-w-0">
                <p className="text-xs font-medium uppercase tracking-wide text-stone-500">Cotización</p>
                <h1 className="font-display text-3xl font-bold leading-tight">{q.number}</h1>
                <p className="mt-1 text-sm"><Link href={`/crm/customers/${q.customerId}`} className="font-medium text-[var(--ork-violet)] hover:underline">{q.customer.name}</Link>
                  <span className="text-stone-500">{[q.customer.taxId && ` · NIT ${q.customer.taxId}`, q.customer.city && ` · ${q.customer.city}`, q.customer.email && ` · ${q.customer.email}`].filter(Boolean).join("")}</span></p>
                <p className="mt-1 text-xs text-stone-500">Creada {date(q.createdAt)} por {um.get(q.ownerId ?? "") ?? "—"}{q.validUntil && <> · <span className={isQuoteExpired(q.validUntil) && editable ? "font-semibold text-rose-700" : ""}>{isQuoteExpired(q.validUntil) && editable ? "venció el" : "válida hasta"} {date(validDisplay(q.validUntil))}</span></>}</p>
              </div>
            </div>
            <div className="flex flex-col items-end gap-3">
              <StatusPill label={state?.label ?? q.status} tone={state?.color} />
              <div className="flex flex-wrap justify-end gap-2">
                {ctx.can("sales.quotes.write") && !["rejected", "converted"].includes(q.status) && <ShareQuote quoteId={q.id} />}
                <Link href={`/sales/quotes/${q.id}/print`} target="_blank" className="rounded-full border border-[var(--ork-rule)] px-4 py-1.5 text-sm font-medium text-stone-700 hover:border-[var(--ork-violet)]/50">Ver documento</Link>
                {[...transitions].reverse().map((t, ri) => {
                  const primary = ri === transitions.length - 1 && !["rejected", "lost"].includes(t.toKey);
                  return (
                    <ActionForm key={t.id} action={transitionAction}>
                      <input type="hidden" name="entityType" value="quote" /><input type="hidden" name="entityId" value={q.id} /><input type="hidden" name="transitionId" value={t.id} />
                      <SubmitButton pendingText="…" className={`rounded-full px-4 py-1.5 text-sm font-medium ${primary ? "bg-[var(--ork-purple)] text-white shadow-sm hover:bg-[var(--ork-violet)]" : "border border-[var(--ork-rule)] text-stone-700 hover:border-[var(--ork-violet)]/50"}`}>
                        {t.label}{t.requiresApproval ? " · requiere aprobación" : ""}
                      </SubmitButton>
                    </ActionForm>
                  );
                })}
              </div>
            </div>
          </div>
          {wf && <div className="mt-6 border-t border-stone-100 pt-5"><StatusTrack states={wf.states} current={q.status} /></div>}
          {q.signedAt && (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
              <div className="text-sm text-emerald-900">
                <p className="font-semibold">✍️ Aceptada y firmada en línea por {q.signedName}</p>
                <p className="text-xs">{dateTime(q.signedAt)}{["sent", "draft"].includes(q.status) ? " · Registra la aceptación para convertirla en pedido." : ""}</p>
              </div>
              {/* eslint-disable-next-line @next/next/no-img-element -- firma del cliente (data URL) */}
              {q.signatureData && <img src={q.signatureData} alt={`Firma de ${q.signedName}`} className="h-14 rounded bg-white px-2" />}
            </div>
          )}
          {q.declinedAt && (
            <div className="mt-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              <p className="font-semibold">El cliente rechazó la cotización en línea · {dateTime(q.declinedAt)}</p>
              {q.declineReason && <p className="mt-1">Motivo: {q.declineReason}</p>}
            </div>
          )}
          {q.viewedAt && !q.signedAt && !q.declinedAt && <p className="mt-3 text-xs text-stone-500">👁 El cliente abrió la cotización el {dateTime(q.viewedAt)}</p>}
        </section>

        {/* Contenido */}
        <section className="rounded-2xl border border-[var(--ork-rule)] bg-white p-5 sm:p-7">
            <Tabs tabs={[
              { key: "lines", label: "Detalle", content: editable ? editor : readOnlyLines },
              { key: "other", label: "Condiciones y datos", content: (
                <div className="grid gap-6 md:grid-cols-2">
                  <dl className="space-y-2 text-sm">
                    {[["Vendedor", um.get(q.ownerId ?? "") ?? "—"], ["Equipo", opts.teams.find((t) => t.id === q.teamId)?.name ?? "—"], ["Método de pago", q.paymentMethod ?? "—"], ["Canal", q.channel ?? "—"], ["Plazo de pago", terms.find((t) => t.id === q.paymentTermId)?.name ?? "—"], ["Lista de precios", pricelists.find((p) => p.id === q.pricelistId)?.name ?? "Precio base"], ["Moneda", q.currency],
                      ["OC del cliente", q.customerPoRef ?? "—"], ["Lugar de entrega", q.deliveryPlace ?? "—"], ["Tiempo de entrega", q.deliveryTime ?? "—"],
                      ["Descuento global", n(q.globalDiscountPct) ? `${num(q.globalDiscountPct)} %` : "—"], ["Comisión", q.commissionPct === null ? "—" : `${num(q.commissionPct)} %`]].map(([k, v]) => (
                      <div key={k} className="grid grid-cols-[140px_1fr]"><dt className="font-semibold text-stone-800">{k}</dt><dd className="text-stone-700">{v}</dd></div>
                    ))}
                  </dl>
                  <div className="space-y-4">
                    {defs.length > 0 && <CustomFieldValues defs={defs} values={q.customFields as Record<string, unknown>} users={um} />}
                    {ctx.can("sales.quotes.write") && (
                      <ActionForm action={saveAsTemplate} className="flex flex-wrap items-end gap-2">
                        <input type="hidden" name="id" value={q.id} />
                        <label className="text-sm"><span className="mb-1 block text-xs font-medium text-stone-600">Guardar como plantilla</span><input name="name" placeholder={`Plantilla de ${q.number}`} className={`${input} max-w-64`} /></label>
                        <SubmitButton className={btn.small}>Guardar plantilla</SubmitButton>
                      </ActionForm>
                    )}
                    {approvals.length > 0 && (
                      <div><p className="mb-1 text-sm font-semibold">Aprobaciones</p>
                        {approvals.map((a) => <p key={a.id} className="text-sm text-stone-700">{a.reason} · <b>{a.status === "APPROVED" ? "Aprobada" : a.status === "REJECTED" ? "Rechazada" : "Pendiente"}</b>{a.decidedById ? ` por ${um.get(a.decidedById)}` : ""}</p>)}
                      </div>
                    )}
                  </div>
                </div>
              ) },
            ]} />
        </section>

        <div className="space-y-6">
          <TracePanel ctx={ctx} kind="quote" id={q.id} />
          <Chatter ctx={ctx} entityType="quote" entityId={q.id} canWrite={ctx.can("sales.quotes.write")} />
        </div>
      </div>
    </>
  );
}
