import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { PayForm } from "@/components/pay-form";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { Badge, btn, Card, input, PageHeader, Table, td } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { KIND_LABEL, proposeForBill } from "@/lib/apps/tax/withholding";
import { STATUS_LABEL, STATUS_TONE } from "@/lib/apps/tax/einvoice";
import { billWithholdingsAction, emitSupportDocAction } from "@/app/(app)/tax/actions";
import { reversePaymentAction, voidBillAction } from "../../actions";
import { crmOwnId } from "@/lib/apps/crm";
import { BillCreditsCard, SupplierCreditView } from "./supplier-credit";

export const metadata = { title: "Factura de proveedor" };

export default async function BillDetail({ params }: PageProps<"/invoicing/bills/[id]">) {
  const ctx = await requireModule("invoicing", "invoicing.read");
  const { id } = await params;
  if (ctx.restricted("deny:costs")) return <><PageHeader title="Factura de proveedor" crumbs={[{ label: "Facturas de proveedor", href: "/invoicing/bills" }]} /><Card><p className="text-sm text-slate-500">Tu rol no ve costos de compra: las facturas de proveedor no están disponibles para ti.</p></Card></>;
  if (crmOwnId(ctx)) notFound();
  const bill = await ctx.db.bill.findUnique({ where: { id }, include: { supplier: true, lines: true } });
  if (!bill) notFound();
  // Nota crédito del proveedor: su propia vista (valores en negativo, saldo a favor y aplicaciones)
  if (bill.type === "IN_REFUND") return <SupplierCreditView ctx={ctx} bill={bill} />;
  const tax = ctx.hasModule("tax");
  const [payments, journals, withholdings, support, proposal, concepts] = await Promise.all([
    ctx.db.payment.findMany({ where: { billId: id }, orderBy: { date: "asc" } }),
    ctx.db.journal.findMany({ where: { type: { in: ["BANK", "CASH"] }, active: true } }),
    ctx.db.withholding.findMany({ where: { sourceType: "bill", sourceId: id } }),
    tax ? ctx.db.eDocument.findFirst({ where: { docType: "SUPPORT_DOC", sourceType: "bill", sourceId: id } }) : null,
    tax ? proposeForBill(ctx, id) : null,
    tax ? ctx.db.withholdingConcept.findMany({ where: { active: true }, orderBy: [{ kind: "asc" }, { sort: "asc" }] }) : [],
  ]);
  const whTotal = withholdings.reduce((s, w) => s + Number(w.amount), 0);
  const canWrite = ctx.can("invoicing.write");
  const livePayments = payments.filter((p) => Number(p.amount) > 0);
  const editable = bill.status === "posted" && livePayments.length === 0 && canWrite;
  const needsSupport = proposal && !proposal.seller.invoiceObligated;
  // Anular: sin pagos vigentes ni documento soporte transmitido (el resto lo valida el servidor: periodo cerrado, retenciones declaradas)
  const canVoid = canWrite && bill.status !== "void" && livePayments.length === 0 && !(support && ["accepted", "sent", "sending"].includes(support.status));
  return (
    <>
      <PageHeader title={`Factura de proveedor ${bill.number}`} crumbs={[{ label: "Facturas de proveedor", href: "/invoicing/bills" }, { label: bill.number }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">{bill.supplier.name}{bill.supplierRef ? ` · factura ${bill.supplierRef}` : ""} · {bill.supplierInvoiceDate ? `fecha de la factura ${date(bill.supplierInvoiceDate)}` : date(bill.issuedAt)} · vence {date(bill.dueDate)}
          <Badge tone={bill.status === "paid" ? "emerald" : bill.status === "void" ? "slate" : "amber"}>{bill.status === "paid" ? "Pagada" : bill.status === "void" ? "Anulada" : "Por pagar"}</Badge></span>}
        actions={<>{bill.purchaseOrderId && <Link href={`/purchasing/orders/${bill.purchaseOrderId}`} className={btn.secondary}>Orden de compra</Link>}{tax && <Link href={`/tax/partners/supplier/${bill.supplierId}`} className={btn.secondary}>Datos tributarios del proveedor</Link>}</>} />
      {bill.status === "void" && (
        <div role="status" className="mb-6 rounded-2xl border border-slate-300 bg-slate-50 px-5 py-4 text-sm text-slate-700">
          <p className="font-semibold">Factura anulada{bill.voidedAt ? ` el ${date(bill.voidedAt)}` : ""}</p>
          {bill.voidReason && <p className="mt-0.5">Motivo: {bill.voidReason}</p>}
          <p className="mt-0.5 text-xs text-slate-500">No cuenta en cuentas por pagar ni en retenciones; su asiento quedó reversado y lo facturado volvió a quedar pendiente en la orden de compra.</p>
        </div>
      )}
      {/* Proveedor no obligado a facturar: la compra solo queda soportada con el documento soporte que emite la empresa */}
      {needsSupport && !support && bill.status !== "void" && (
        <div role="alert" className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-950">
          <div>
            <p className="font-semibold">Este proveedor no factura: emite el documento soporte</p>
            <p className="mt-0.5">Sin él la compra no tiene soporte ante la DIAN (no se puede deducir el costo ni descontar el IVA). Debe transmitirse el mismo día de la operación.</p>
          </div>
          {ctx.can("invoicing.write") && (
            <ActionForm action={emitSupportDocAction}><input type="hidden" name="billId" value={bill.id} /><SubmitButton className={btn.primary} pendingText="Transmitiendo…">Emitir documento soporte</SubmitButton></ActionForm>
          )}
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card padded={false}>
            <Table head={["Descripción", "Cantidad", "Precio", "IVA", "Subtotal"]} empty={bill.lines.length === 0}>
              {bill.lines.map((l) => <tr key={l.id}><td className={td}>{l.description}</td><td className={td}>{num(l.quantity)}</td><td className={td}>{money(l.unitPrice)}</td><td className={td}>{num(l.taxRate)}%</td><td className={td}>{money(l.subtotal)}</td></tr>)}
            </Table>
            <div className="ml-auto max-w-xs space-y-1 p-5 text-sm">
              <div className="flex justify-between"><span className="text-slate-500">Subtotal</span>{money(bill.subtotal)}</div>
              <div className="flex justify-between"><span className="text-slate-500">IVA</span>{money(bill.tax)}</div>
              <div className="flex justify-between border-t pt-1 font-semibold"><span>Total</span>{money(bill.total)}</div>
              {withholdings.map((w) => <div key={w.id} className="flex justify-between text-slate-500"><span>{KIND_LABEL[w.kind]} {num(w.rate)}%</span>-{money(w.amount)}</div>)}
              <div className="flex justify-between font-semibold text-[var(--ork-purple)]"><span>Saldo a pagar</span>{money(bill.balance)}</div>
            </div>
          </Card>
          {tax && proposal && (
            <Card title="Retenciones" actions={whTotal > 0 ? <span className="text-sm">Retenido: <b>{money(whTotal)}</b></span> : undefined}>
              {proposal.gaps.map((g) => <p key={g} className="mb-2 text-xs text-amber-700">{g}</p>)}
              {withholdings.length > 0 ? (
                <Table head={["Tipo", "Concepto", "Base", "Tarifa", "Valor"]}>
                  {withholdings.map((w) => <tr key={w.id}><td className={td}>{KIND_LABEL[w.kind]}</td><td className={td}>{w.conceptName}</td><td className={td}>{money(w.base)}</td><td className={td}>{num(w.rate)}%</td><td className={td}>{money(w.amount)}</td></tr>)}
                </Table>
              ) : <p className="text-sm text-slate-500">Sin retenciones aplicadas.</p>}
              {editable && (
                <div className="mt-4 space-y-4 border-t border-slate-100 pt-4">
                  <div>
                    <p className="mb-1 text-sm font-medium">Cálculo automático</p>
                    {proposal.proposed.length === 0 ? <p className="mb-2 text-sm text-slate-500">Con los datos del RUT y las bases vigentes no corresponde retener.</p>
                      : <ul className="mb-2 text-sm text-slate-600">{proposal.proposed.map((w) => <li key={w.conceptId + w.kind}>{w.conceptName}: {money(w.base)} × {num(w.rate)}% = <b>{money(w.amount)}</b></li>)}</ul>}
                    <div className="flex gap-2">
                      <ActionForm action={billWithholdingsAction}><input type="hidden" name="billId" value={bill.id} /><SubmitButton className={btn.primary}>Aplicar cálculo automático</SubmitButton></ActionForm>
                      {withholdings.length > 0 && <ActionForm action={billWithholdingsAction}><input type="hidden" name="billId" value={bill.id} /><input type="hidden" name="mode" value="none" /><SubmitButton className={btn.secondary}>Quitar retenciones</SubmitButton></ActionForm>}
                    </div>
                  </div>
                  <details>
                    <summary className="cursor-pointer text-sm font-medium text-[var(--ork-violet)]">Fijar retenciones a mano</summary>
                    <ActionForm action={billWithholdingsAction} className="mt-2 space-y-2">
                      <input type="hidden" name="billId" value={bill.id} /><input type="hidden" name="mode" value="manual" />
                      {[0, 1, 2].map((i) => (
                        <div key={i} className="flex gap-2">
                          <select name="conceptId" className={input} defaultValue={withholdings[i]?.conceptId ?? ""} aria-label="Concepto"><option value="">—</option>{concepts.map((c) => <option key={c.id} value={c.id}>{c.name} ({num(c.rate)}%)</option>)}</select>
                          <input name="base" type="number" step="any" min="0" defaultValue={withholdings[i] ? Number(withholdings[i].base) : ""} placeholder="Base" className={`${input} w-40`} aria-label="Base" />
                        </div>
                      ))}
                      <p className="text-xs text-slate-400">La ReteIVA va sobre el valor del IVA, no sobre el subtotal.</p>
                      <SubmitButton className={btn.secondary}>Guardar retenciones</SubmitButton>
                    </ActionForm>
                  </details>
                </div>
              )}
              {!editable && bill.status === "posted" && livePayments.length > 0 && <p className="mt-2 text-xs text-slate-400">Ya tiene pagos: las retenciones no se pueden cambiar.</p>}
            </Card>
          )}
        </div>
        <div className="space-y-6">
          <Card title="Pagos">
            {payments.length === 0 ? <p className="text-sm text-slate-400">Sin pagos.</p> : payments.map((p) => Number(p.amount) > 0 ? (
              <div key={p.id} className="text-sm">
                <p>{p.number} · {money(p.amount)} · {date(p.date)}{p.reference ? ` · ${p.reference}` : ""}</p>
                {canWrite && bill.status !== "void" && (
                  <details className="ml-1 text-xs">
                    <summary className="cursor-pointer text-rose-600">Reversar pago</summary>
                    <ActionForm action={reversePaymentAction} className="mt-1 flex gap-2">
                      <input type="hidden" name="paymentId" value={p.id} />
                      <input name="reason" required minLength={3} placeholder="Motivo" className={input} aria-label="Motivo de la reversión" />
                      <SubmitButton className={btn.danger} pendingText="…">Reversar</SubmitButton>
                    </ActionForm>
                  </details>
                )}
              </div>
            ) : <p key={p.id} className="text-sm text-slate-400 line-through" title={p.reference ?? ""}>{p.number} · {p.reference ?? "Reversado"}</p>)}
            {bill.status === "posted" && canWrite && <div className="mt-3 border-t border-slate-100 pt-3"><PayForm billId={bill.id} balance={Number(bill.balance)} journals={journals} /></div>}
          </Card>
          <BillCreditsCard ctx={ctx} bill={bill} canWrite={canWrite} />
          {canVoid && (
            <Card title="Anular factura de proveedor">
              <details>
                <summary className="cursor-pointer text-sm font-medium text-rose-700">Anular esta factura…</summary>
                <p className="mt-2 text-xs text-slate-500">Para una factura registrada por error o que el proveedor anuló. Se reversa su asiento y sus retenciones dejan de contar; la orden de compra vuelve a quedar por facturar. No se puede deshacer.</p>
                <ActionForm action={voidBillAction} className="mt-2 space-y-2">
                  <input type="hidden" name="billId" value={bill.id} />
                  <input name="reason" required minLength={5} maxLength={250} placeholder="Motivo (registrada dos veces, el proveedor la anuló…)" className={input} aria-label="Motivo de la anulación" />
                  <ConfirmSubmit className={btn.danger} pendingText="Anulando…" message={`¿Anular la factura ${bill.number}${bill.supplierRef ? ` (${bill.supplierRef})` : ""} de ${bill.supplier.name}? No se puede deshacer.`}>Anular factura</ConfirmSubmit>
                </ActionForm>
              </details>
            </Card>
          )}
          {tax && (needsSupport || support) && (
            <Card title="Documento soporte electrónico">
              <p className="mb-3 text-xs text-slate-500">El proveedor no está obligado a facturar: la compra se soporta con un documento electrónico que emite la empresa (Res. DIAN 000167 de 2021). Se transmite el mismo día de la operación.</p>
              {support ? <Link href={`/tax/einvoicing/${support.id}`} className="flex items-center gap-2 text-sm"><b>{support.number}</b><Badge tone={STATUS_TONE[support.status]}>{STATUS_LABEL[support.status]}</Badge></Link> : null}
              {ctx.can("invoicing.write") && support?.status !== "accepted" && bill.status !== "void" && (
                <ActionForm action={emitSupportDocAction} className="mt-3"><input type="hidden" name="billId" value={bill.id} /><SubmitButton className={btn.primary} pendingText="Transmitiendo…">{support ? "Reenviar" : "Emitir documento soporte"}</SubmitButton></ActionForm>
              )}
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
