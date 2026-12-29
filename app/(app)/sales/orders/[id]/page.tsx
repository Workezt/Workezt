import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { plain } from "@/lib/core/entities";
import { WorkflowBar } from "@/components/workflow-bar";
import { ActivityTimeline } from "@/components/activity";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, input, PageHeader, Table, td } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { TRANSFER_STATUS } from "@/lib/ui/stock-labels";
import { DELIVERY_STATUS, INVOICE_STATUS } from "@/lib/ui/sales-labels";
import { produceShortagesAction, saveSalesOrderFields, soAction } from "../../order-actions";
import { OrderRecords } from "@/components/order-records";
import { TracePanel } from "@/components/trace/trace-panel";
import { PaymentPlanBar, PaymentPlanTable } from "@/components/payment-plan";
import { effectiveTerm } from "@/lib/apps/payment-terms";
import { buildPlan, upfrontPercent } from "@/lib/ui/payment-plan";
import { orderShortages } from "@/lib/apps/order-production";
import { CustomFieldInputs, CustomFieldValues } from "@/components/custom-fields";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { orgPeople } from "@/lib/core/members";
import { canSeeOwned } from "@/lib/core/scope";
import { PAYMENT_METHODS, SALES_CHANNELS } from "@/lib/apps/sales-extras";
import { creditStatus, orderPendingAmount } from "@/lib/apps/credit";
import { CreditAlert } from "@/components/credit-alert";
import { belowCost } from "@/lib/apps/sales-controls";

export default async function SalesOrderDetail({ params }: PageProps<"/sales/orders/[id]">) {
  const ctx = await requireModule("sales", "sales.quotes.read");
  const { id } = await params;
  const so = await ctx.db.salesOrder.findUnique({ where: { id }, include: { customer: true, lines: { orderBy: { position: "asc" } } } });
  if (!so || !canSeeOwned(ctx, "sales", so.ownerId)) notFound();
  const [deliveries, invoices, term, pricelist, quote, defs, people, returns] = await Promise.all([
    ctx.db.transfer.findMany({ where: { sourceType: "sales_order", sourceId: so.id }, orderBy: { createdAt: "asc" } }),
    ctx.hasModule("invoicing") ? ctx.db.invoice.findMany({ where: { salesOrderId: so.id }, orderBy: { issuedAt: "asc" } }) : [],
    so.paymentTermId ? ctx.db.paymentTerm.findUnique({ where: { id: so.paymentTermId } }) : null,
    so.pricelistId ? ctx.db.pricelist.findUnique({ where: { id: so.pricelistId } }) : null,
    so.quoteId ? ctx.db.quote.findUnique({ where: { id: so.quoteId } }) : null,
    getFieldDefs(ctx.db, "sales_order"), orgPeople(ctx),
    ctx.hasModule("inventory") ? ctx.db.stockReturn.findMany({ where: { kind: "CUSTOMER", salesOrderId: so.id }, orderBy: { createdAt: "asc" }, select: { id: true, number: true, condition: true } }) : [],
  ]);
  const campaigns = !ctx.hasModule("campaigns") ? [] : await ctx.db.campaign.findMany({ where: { OR: [{ status: "ACTIVE" }, { id: so.campaignId ?? "" }] }, orderBy: { name: "asc" }, select: { id: true, name: true, platform: true } });
  const teams = await ctx.db.salesTeam.findMany({ where: { OR: [{ active: true }, { id: so.teamId ?? "" }] }, orderBy: { name: "asc" }, select: { id: true, name: true } });
  const owner = people.find((p) => p.id === so.ownerId);
  const cfValues = (so.customFields ?? {}) as Record<string, unknown>;
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: so.lines.map((l) => l.productId ?? "") } } })).map((p) => [p.id, p]));
  const open = so.status === "confirmed";
  // Cupo: lo usado sin este pedido + lo que le falta por facturar a este pedido
  // Faltantes (solo pedidos abiertos con manufactura activa): base de «Producir faltantes»
  const shortages = ctx.hasModule("manufacturing") && ctx.hasModule("inventory") && ["draft", "confirmed"].includes(so.status) && so.deliveryStatus !== "full"
    ? (await orderShortages(ctx, so.id)).filter((r) => r.shortage > 0 || r.producing > 0)
    : [];
  // Plan de pagos: escenario del pedido (o el del cliente) sobre el total; lo cobrado sale de las facturas
  const plan = await effectiveTerm(ctx, so.paymentTermId, so.customerId);
  const liveInvoices = invoices.filter((i) => i.type === "OUT_INVOICE" && i.status !== "void" && i.status !== "draft");
  const collected = liveInvoices.reduce((a, i) => a + Number(i.total) - Number(i.balance), 0);
  const doneDeliveries = deliveries.filter((t) => t.status === "done" && t.doneAt);
  const planRefs = { approvedAt: so.createdAt, deliveredAt: doneDeliveries[0]?.doneAt ?? null, invoicedAt: liveInvoices[0]?.issuedAt ?? null };
  const upfront = plan ? buildPlan(plan.lines, Number(so.total)).filter((r) => r.trigger === "order").reduce((a, r) => a + r.amount, 0) : 0;
  const upfrontMissing = plan && upfrontPercent(plan.lines) > 0 && so.status !== "canceled" && collected + 0.5 < upfront ? upfront - collected : 0;
  const reasons = (so.approvalReasons ?? "").split("\n").filter(Boolean);
  const pendingApproval = so.status === "to_approve" ? await ctx.db.approval.findFirst({ where: { entityType: "sales_order", entityId: so.id, status: "PENDING" }, select: { id: true } }) : null;
  const underCost = so.status === "to_approve" && !ctx.restricted("deny:costs") ? belowCost(so.lines, new Map([...products.values()].map((p) => [p.id, Number(p.cost)])), Number(so.globalDiscountPct)) : [];
  const credit = ["draft", "confirmed", "to_approve"].includes(so.status) && so.invoiceStatus !== "invoiced"
    ? await creditStatus(ctx, so.customerId, { excludeOrderId: so.id, adding: orderPendingAmount(so.lines) })
    : null;
  return (
    <>
      <PageHeader title={`Pedido ${so.number}`} crumbs={[{ label: "Pedidos", href: "/sales/orders" }, { label: so.number }]}
        actions={<Link href={`/sales/orders/${so.id}/print`} target="_blank" className={btn.secondary}>Ver documento</Link>}
        subtitle={<span className="flex flex-wrap items-center gap-2"><Link href={`/crm/customers/${so.customerId}`} className="hover:underline">{so.customer.name}</Link> · vendedor {owner?.name ?? "—"}{so.teamId ? ` (${teams.find((t) => t.id === so.teamId)?.name ?? "equipo"})` : ""} · {so.paymentMethod ?? "pago sin definir"}{so.campaignId ? ` · campaña ${campaigns.find((c) => c.id === so.campaignId)?.name ?? ""}` : ""} · {term?.name ?? "sin plazo"} · {pricelist?.name ?? "precio base"} · compromiso {date(so.commitmentAt)}
          <Badge tone={DELIVERY_STATUS[so.deliveryStatus].tone}>{DELIVERY_STATUS[so.deliveryStatus].label}</Badge>
          <Badge tone={INVOICE_STATUS[so.invoiceStatus].tone}>{INVOICE_STATUS[so.invoiceStatus].label}</Badge>
          {so.taxExempt && <Badge tone="amber">Sin IVA (exento)</Badge>}</span>} />
      {credit && <CreditAlert status={credit} customerId={so.customerId} currency={so.currency} what="este pedido" />}
      {so.status === "to_approve" && (
        <div role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p className="font-semibold">Pedido por aprobar: no aparta inventario ni genera entrega hasta que lo aprueben</p>
          {reasons.length > 0 && <ul className="mt-1 list-disc pl-5">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
          {underCost.length > 0 && <p className="mt-2 text-xs">Bajo el costo: {underCost.map((u) => `${u.description} (neto ${money(u.net, so.currency)} · costo ${money(u.cost, so.currency)})`).join(" · ")}</p>}
          {pendingApproval && ctx.can("approvals.write") && <p className="mt-2"><Link href="/approvals" className="font-semibold text-[var(--ork-violet)] underline">Ir a aprobaciones</Link></p>}
        </div>
      )}
      <div className="mb-6"><WorkflowBar ctx={ctx} entityType="sales_order" entity={plain(so)} /></div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {(defs.length > 0 || ctx.can("sales.quotes.write")) && (
            <Card title="Despacho y facturación">
              {ctx.can("sales.quotes.write") && so.status !== "canceled" ? (
                <ActionForm action={saveSalesOrderFields} className="space-y-4">
                  <input type="hidden" name="id" value={so.id} />
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    <label className="text-sm"><span className="mb-1 block text-xs font-medium text-stone-600">Vendedor</span>
                      <select name="ownerId" defaultValue={so.ownerId ?? ""} className={input}><option value="">—</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? "" : " (sin acceso)"}</option>)}</select></label>
                    <label className="text-sm"><span className="mb-1 block text-xs font-medium text-stone-600">Equipo de ventas</span>
                      <select name="teamId" defaultValue={so.teamId ?? ""} className={input}><option value="">—</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
                    <label className="text-sm"><span className="mb-1 block text-xs font-medium text-stone-600">Método de pago</span>
                      <select name="paymentMethod" defaultValue={so.paymentMethod ?? ""} className={input}><option value="">Sin definir</option>{PAYMENT_METHODS.map((m) => <option key={m}>{m}</option>)}</select></label>
                    <label className="text-sm"><span className="mb-1 block text-xs font-medium text-stone-600">Canal</span>
                      <select name="channel" defaultValue={so.channel ?? ""} className={input}><option value="">Sin definir</option>{SALES_CHANNELS.map((m) => <option key={m}>{m}</option>)}</select></label>
                    <label className="text-sm"><span className="mb-1 block text-xs font-medium text-stone-600">OC del cliente</span>
                      <input name="customerPoRef" maxLength={60} defaultValue={so.customerPoRef ?? ""} className={input} /></label>
                    <label className="text-sm"><span className="mb-1 block text-xs font-medium text-stone-600">Lugar de entrega</span>
                      <input name="deliveryPlace" maxLength={200} defaultValue={so.deliveryPlace ?? ""} className={input} /></label>
                    <label className="text-sm"><span className="mb-1 block text-xs font-medium text-stone-600">Tiempo de entrega</span>
                      <input name="deliveryTime" maxLength={120} defaultValue={so.deliveryTime ?? ""} className={input} /></label>
                    {ctx.can("sales.settings") && <label className="text-sm"><span className="mb-1 block text-xs font-medium text-stone-600">Comisión del vendedor %</span>
                      <input name="commissionPct" type="number" min="0" max="100" step="any" defaultValue={so.commissionPct === null ? "" : Number(so.commissionPct)} className={input} /></label>}
                    {campaigns.length > 0 && <label className="text-sm"><span className="mb-1 block text-xs font-medium text-stone-600">Campaña</span>
                      <select name="campaignId" defaultValue={so.campaignId ?? ""} className={input}><option value="">Ninguna</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.platform}</option>)}</select></label>}
                  </div>
                  <CustomFieldInputs defs={defs} values={cfValues} legend={null} wide />
                  <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
                </ActionForm>
              ) : (
                <div className="space-y-2 text-sm">
                  {[["OC del cliente", so.customerPoRef], ["Lugar de entrega", so.deliveryPlace], ["Tiempo de entrega", so.deliveryTime], ["Comisión", so.commissionPct === null ? null : `${num(so.commissionPct)} %`]].filter(([, v]) => v).map(([k, v]) => <p key={k}><b>{k}:</b> {v}</p>)}
                  <CustomFieldValues defs={defs} values={cfValues} />
                </div>
              )}
            </Card>
          )}
          <Card title="Productos" padded={false}>
            <Table head={["Descripción", "Cantidad", "Entregado", "Facturado", "Precio", "Desc.", "Subtotal", "Factura por"]}>
              {so.lines.map((l) => {
                const p = l.productId ? products.get(l.productId) : undefined;
                if (l.kind === "SECTION" || l.kind === "NOTE") return <tr key={l.id} className={l.kind === "SECTION" ? "bg-stone-100 font-semibold" : "italic text-stone-700"}><td className={td} colSpan={8}>{l.description}</td></tr>;
                if (l.kind === "DISCOUNT") return <tr key={l.id} className="bg-emerald-50/60 text-emerald-800"><td className={`${td} font-medium`} colSpan={6}>🏷 {l.description}</td><td className={td}>{money(l.total, so.currency)}</td><td className={td} /></tr>;
                return (
                  <tr key={l.id}>
                    <td className={td}>{l.description}</td><td className={td}>{num(l.quantity)}</td>
                    <td className={td}>{p?.kind === "SERVICE" ? "—" : num(l.deliveredQty)}{Number(l.returnedQty) > 0 && <span className="block text-xs text-amber-700">Devuelto {num(l.returnedQty)}</span>}</td><td className={td}>{num(l.invoicedQty)}</td>
                    <td className={td}>{money(l.unitPrice, so.currency)}</td><td className={td}>{Number(l.discountPct) ? `${num(l.discountPct)}%` : "—"}</td>
                    <td className={td}>{money(l.total, so.currency)}</td>
                    <td className={`${td} text-xs`}>{p?.invoicePolicy === "DELIVERY" ? "Lo entregado" : "Lo pedido"}</td>
                  </tr>
                );
              })}
            </Table>
            <div className="ml-auto max-w-xs space-y-1 p-5 text-sm">
              {Number(so.globalDiscountPct) > 0 && <div className="flex justify-between text-xs text-slate-500"><span>Descuento global</span>{num(so.globalDiscountPct)} % (incluido en cada línea)</div>}
              <div className="flex justify-between"><span className="text-slate-500">Subtotal</span>{money(so.subtotal, so.currency)}</div>
              <div className="flex justify-between"><span className="text-slate-500">Impuestos{so.taxExempt && " (exento)"}</span>{money(so.tax, so.currency)}</div>
              <div className="flex justify-between border-t pt-1 text-base font-semibold"><span>Total</span>{money(so.total, so.currency)}</div>
            </div>
          </Card>
          {plan && (
            <Card title="Plan de pagos" actions={<span className="text-xs text-slate-500">{plan.name}{plan.inherited && " · del cliente"}</span>}>
              <PaymentPlanBar lines={plan.lines} />
              <div className="mt-3"><PaymentPlanTable lines={plan.lines} total={Number(so.total)} currency={so.currency} paid={ctx.hasModule("invoicing") ? collected : undefined} refs={planRefs} /></div>
              {upfrontMissing > 0 && (
                <p role="status" className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  Falta el anticipo: <strong>{money(upfrontMissing, so.currency)}</strong>. Según el acuerdo, se cobra antes de producir o despachar.
                </p>
              )}
              {ctx.hasModule("invoicing") && <p className="mt-2 text-xs text-slate-500">Cobrado: {money(collected, so.currency)} de {money(so.total, so.currency)} (pagos registrados en las facturas del pedido).</p>}
            </Card>
          )}
          <Card title="Entregas y facturas">
            <div className="space-y-2 text-sm">
              {deliveries.map((t) => <p key={t.id}><Link href={`/inventory/transfers/${t.id}`} className="font-mono text-xs font-semibold text-[var(--ork-violet)] underline">{t.number}</Link> <Badge tone={TRANSFER_STATUS[t.status].tone}>{TRANSFER_STATUS[t.status].label}</Badge></p>)}
              {invoices.map((i) => <p key={i.id}><Link href={`/invoicing/${i.id}`} className="font-medium text-[var(--ork-violet)] underline">{i.number}</Link> · {money(i.total)} · saldo {money(i.balance)} · vence {date(i.dueDate)}</p>)}
              {returns.map((r) => <p key={r.id}><Link href={`/inventory/returns/${r.id}`} className="font-mono text-xs font-semibold text-[var(--ork-violet)] underline">{r.number}</Link> devolución del cliente{r.condition === "damaged" ? " (dañado)" : ""}</p>)}
              {deliveries.length + invoices.length === 0 && <p className="text-slate-400">Sin entregas ni facturas.</p>}
            </div>
            {/* Devolución con entrada al inventario: lo entregado que el cliente regresa (y su nota crédito) */}
            {ctx.hasModule("inventory") && ctx.can("inventory.write") && ["confirmed", "done"].includes(so.status) && so.lines.some((l) => Number(l.deliveredQty) > Number(l.returnedQty)) && (
              <div className="mt-4"><Link href={`/inventory/returns/new?so=${so.id}`} className={btn.secondary}>Registrar devolución</Link></div>
            )}
            {open && (
              <div className="mt-4 flex flex-wrap gap-2">
                {so.deliveryStatus !== "full" && ctx.can("sales.quotes.write") && !deliveries.some((t) => !["done", "canceled"].includes(t.status)) && (
                  <ActionForm action={soAction}><input type="hidden" name="id" value={so.id} /><input type="hidden" name="op" value="delivery" /><SubmitButton className={btn.secondary}>Generar entrega</SubmitButton></ActionForm>
                )}
                {so.invoiceStatus === "to_invoice" && ctx.hasModule("invoicing") && ctx.can("invoicing.write") && (
                  <ActionForm action={soAction}><input type="hidden" name="id" value={so.id} /><input type="hidden" name="op" value="invoice" /><SubmitButton className={btn.primary}>Crear factura</SubmitButton></ActionForm>
                )}
              </div>
            )}
          </Card>
          <OrderRecords ctx={ctx} order={so} />
          {quote && <p className="text-sm text-slate-500">Origen: <Link href={`/sales/quotes/${quote.id}`} className="text-[var(--ork-violet)] underline">Cotización {quote.number}</Link></p>}
          {shortages.length > 0 && (
            <Card title={shortages.some((r) => r.shortage > 0) ? "Faltantes para entregar" : "Producción para este pedido"} padded={false}>
              <Table head={["Producto", "Pendiente", "Disponible", "En producción", "Falta"]} right={[1, 2, 3, 4]}>
                {shortages.map((r) => (
                  <tr key={r.productId}>
                    <td className={td}><span className="font-mono text-xs text-slate-500">{r.sku}</span> {r.name}{!r.canProduce && <span className="ml-1 text-[11px] text-amber-700">· sin lista de materiales</span>}</td>
                    <td className={`${td} text-right`}>{num(r.pending)}</td>
                    <td className={`${td} text-right`}>{num(r.available)}</td>
                    <td className={`${td} text-right`}>{num(r.producing)}</td>
                    <td className={`${td} text-right font-semibold ${r.shortage > 0 ? "text-rose-600" : "text-emerald-600"}`}>{r.shortage > 0 ? `${num(r.shortage)} ${r.unit}` : "Cubierto"}</td>
                  </tr>
                ))}
              </Table>
              {ctx.can("manufacturing.write") && (shortages.some((r) => r.canProduce) || shortages.some((r) => r.producing > 0)) && (
                <div className="border-t border-[var(--ork-rule)] p-4">
                  <ActionForm action={produceShortagesAction}><input type="hidden" name="id" value={so.id} />{shortages.some((r) => r.shortage > 0 && r.canProduce) && <SubmitButton className={btn.primary} pendingText="Creando órdenes…">Producir faltantes</SubmitButton>}</ActionForm>
                  <p className="mt-2 text-xs text-slate-500">{shortages.some((r) => r.shortage > 0 && r.canProduce) ? "Crea una orden de producción ligada a este pedido por cada producto que la planta fabrica." : "Todo lo pendiente está disponible o en producción. Sigue el avance en la trazabilidad."}</p>
                </div>
              )}
            </Card>
          )}
        </div>
        <div className="space-y-6">
          <TracePanel ctx={ctx} kind="sales_order" id={so.id} />
          <ActivityTimeline ctx={ctx} entityType="sales_order" entityId={so.id} canWrite={ctx.can("sales.quotes.write")} />
        </div>
      </div>
    </>
  );
}
