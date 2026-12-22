import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { canSeeInvoice } from "@/lib/apps/crm";
import { TracePanel } from "@/components/trace/trace-panel";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { PayForm } from "@/components/pay-form";
import { Badge, btn, Card, input, PageHeader, Table, td } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { creditNoteAction, reversePaymentAction } from "../actions";
import { CREDIT_NOTE_CODES, DEBIT_NOTE_CODES, einvoiceBadge } from "@/lib/apps/invoicing";
import { RowAction } from "@/components/row-action";
import { DOC_LABEL } from "@/lib/apps/tax/einvoice";
import { KIND_LABEL } from "@/lib/apps/tax/withholding";
import { customerWithholdingAction, debitNoteAction, emitInvoiceAction, removeCustomerWithholdingAction } from "@/app/(app)/tax/actions";

export default async function InvoiceDetail({ params }: PageProps<"/invoicing/[id]">) {
  const ctx = await requireModule("invoicing", "invoicing.read");
  const { id } = await params;
  const inv = await ctx.db.invoice.findUnique({ where: { id }, include: { customer: true, lines: true } });
  if (!inv || !(await canSeeInvoice(ctx, inv.id))) notFound();
  const [payments, refunds, journals, term, so, origin] = await Promise.all([
    ctx.db.payment.findMany({ where: { invoiceId: inv.id }, orderBy: { date: "asc" } }),
    ctx.db.invoice.findMany({ where: { refundOfId: inv.id }, include: { lines: true } }),
    ctx.db.journal.findMany({ where: { active: true } }),
    inv.paymentTermId ? ctx.db.paymentTerm.findUnique({ where: { id: inv.paymentTermId } }) : null,
    inv.salesOrderId ? ctx.db.salesOrder.findUnique({ where: { id: inv.salesOrderId } }) : null,
    inv.refundOfId ? ctx.db.invoice.findUnique({ where: { id: inv.refundOfId } }) : null,
  ]);
  const tax = ctx.hasModule("tax");
  const [edoc, withholdings] = tax
    ? await Promise.all([ctx.db.eDocument.findFirst({ where: { sourceType: "invoice", sourceId: inv.id } }), ctx.db.withholding.findMany({ where: { sourceType: "invoice", sourceId: inv.id } })])
    : [null, []];
  const jmap = new Map(journals.map((j) => [j.id, j.name]));
  const docLabel = inv.type === "OUT_REFUND" ? "Nota crédito" : inv.type === "OUT_DEBIT" ? "Nota débito" : "Factura";
  const canWrite = ctx.can("invoicing.write");
  // Se cobran facturas y notas débito; las notas crédito no tienen saldo
  const open = inv.status === "issued" && (inv.type === "OUT_INVOICE" || inv.type === "OUT_DEBIT") && canWrite;
  // Nota crédito: tope = total − notas crédito anteriores (no el saldo); las devoluciones por cantidad, por línea del pedido
  const credits = refunds.filter((r) => r.type === "OUT_REFUND" && r.status !== "void");
  const creditable = Math.max(0, Math.round((Number(inv.total) - credits.reduce((s, r) => s + Number(r.total), 0)) * 100) / 100);
  const returnable = inv.lines.filter((l) => l.salesOrderLineId && Number(l.quantity) > 0).map((l) => ({
    l, left: Math.round((Number(l.quantity) - credits.flatMap((r) => r.lines).filter((x) => x.salesOrderLineId === l.salesOrderLineId).reduce((s, x) => s + Number(x.quantity), 0)) * 1000) / 1000,
  })).filter((x) => x.left > 0);
  const canCredit = canWrite && inv.type === "OUT_INVOICE" && ["issued", "paid"].includes(inv.status) && creditable > 0;
  const eBadge = einvoiceBadge(edoc);
  const correction = inv.correctionCode ? (inv.type === "OUT_DEBIT" ? DEBIT_NOTE_CODES : CREDIT_NOTE_CODES)[inv.correctionCode] : null;
  const statusBadge = inv.status === "void" ? <Badge tone="slate">Anulada</Badge>
    : inv.type === "OUT_REFUND" ? <Badge tone="violet">Aplicada</Badge>
    : inv.status === "paid" ? <Badge tone="emerald">Pagada</Badge> : <Badge tone="blue">Abierta</Badge>;
  return (
    <>
      <PageHeader title={`${docLabel} ${inv.number}`} crumbs={[{ label: "Facturas", href: "/invoicing" }, { label: inv.number }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">{inv.customer.name} · emitida {date(inv.issuedAt)} · vence {date(inv.dueDate)}{term ? ` · ${term.name}` : ""}
          {statusBadge}{tax && inv.status !== "void" && <Badge tone={eBadge.tone}>DIAN: {eBadge.label}</Badge>}</span>}
        actions={<>
          {/* Devolución que mueve el inventario (y emite la nota crédito por lo devuelto) */}
          {inv.type === "OUT_INVOICE" && inv.salesOrderId && ["issued", "paid"].includes(inv.status) && ctx.hasModule("inventory") && ctx.can("inventory.write") && returnable.length > 0 && (
            <Link href={`/inventory/returns/new?so=${inv.salesOrderId}&invoice=${inv.id}`} className={btn.small}>Registrar devolución</Link>
          )}
          <Link href={`/invoicing/${inv.id}/print`} target="_blank" className={btn.small}>Imprimir / PDF</Link>
        </>} />
      {tax && inv.status !== "void" && edoc && eBadge.warn && (
        <div role="alert" className="mb-6 rounded-2xl border border-rose-300 bg-rose-50 px-5 py-4 text-sm text-rose-900">
          <p className="font-semibold">Documento electrónico {edoc.number}: {eBadge.label}</p>
          <p className="mt-0.5">{eBadge.warn}</p>
        </div>
      )}
      {tax && inv.status !== "void" && edoc?.status === "accepted" && edoc.provider === "simulated" && (
        <p className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-900">Emitido con el proveedor simulado: sirve para pruebas y no tiene validez fiscal ante la DIAN.</p>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {(inv.customerPoRef || inv.paymentMethod || inv.notes || correction) && (
            <Card>
              <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                {correction && <div><dt className="text-xs text-slate-500">Concepto de corrección</dt><dd>{inv.correctionCode} · {correction}</dd></div>}
                {inv.customerPoRef && <div><dt className="text-xs text-slate-500">Orden de compra del cliente</dt><dd>{inv.customerPoRef}</dd></div>}
                {inv.paymentMethod && <div><dt className="text-xs text-slate-500">Medio de pago</dt><dd>{inv.paymentMethod}</dd></div>}
                {inv.notes && <div className="sm:col-span-2"><dt className="text-xs text-slate-500">Notas</dt><dd>{inv.notes}</dd></div>}
              </dl>
            </Card>
          )}
          <Card padded={false}>
            <Table head={["Descripción", "Cantidad", "Precio", "IVA", "Subtotal"]} empty={inv.lines.length === 0}>
              {inv.lines.map((l) => <tr key={l.id}><td className={td}>{l.description}</td><td className={td}>{num(l.quantity)}</td><td className={td}>{money(l.unitPrice)}</td><td className={td}>{num(l.taxRate)}%</td><td className={td}>{money(l.subtotal)}</td></tr>)}
            </Table>
            <div className="ml-auto max-w-xs space-y-1 p-5 text-sm">
              <div className="flex justify-between"><span className="text-slate-500">Subtotal</span>{money(inv.subtotal)}</div>
              <div className="flex justify-between"><span className="text-slate-500">Impuestos</span>{money(inv.tax)}</div>
              <div className="flex justify-between border-t pt-1 text-base font-semibold"><span>Total</span>{money(inv.total)}</div>
              {withholdings.map((w) => <div key={w.id} className="flex justify-between text-slate-500"><span>{KIND_LABEL[w.kind]} {Number(w.rate)}%</span>-{money(w.amount)}</div>)}
              <div className="flex justify-between font-semibold text-[var(--ork-purple)]"><span>Saldo</span>{money(inv.balance)}</div>
            </div>
          </Card>
          {so && <p className="text-sm text-slate-500">Origen: <Link href={`/sales/orders/${so.id}`} className="text-[var(--ork-violet)] underline">Pedido {so.number}</Link></p>}
          {origin && <p className="text-sm text-slate-500">{inv.type === "OUT_DEBIT" ? "Ajusta" : "Acredita"}: <Link href={`/invoicing/${origin.id}`} className="text-[var(--ork-violet)] underline">Factura {origin.number}</Link></p>}
        </div>
        <div className="space-y-6">
          {(inv.type === "OUT_INVOICE" || inv.type === "OUT_REFUND") && <TracePanel ctx={ctx} kind="invoice" id={inv.id} />}
          <Card title="Pagos">
            {payments.length === 0 ? <p className="text-sm text-slate-400">Sin pagos.</p> : payments.map((p) => Number(p.amount) > 0 ? (
              <div key={p.id} className="text-sm">
                <p>{p.number} · {money(p.amount)} · {jmap.get(p.journalId)} · {date(p.date)}{p.reference ? ` · ${p.reference}` : ""}</p>
                {canWrite && inv.status !== "void" && (
                  <details className="ml-1 text-xs">
                    <summary className="cursor-pointer text-rose-600">Reversar pago</summary>
                    <ActionForm action={reversePaymentAction} className="mt-1 flex gap-2">
                      <input type="hidden" name="paymentId" value={p.id} />
                      <input name="reason" required minLength={3} placeholder="Motivo (pago duplicado, cheque devuelto…)" className={input} aria-label="Motivo de la reversión" />
                      <SubmitButton className={btn.danger} pendingText="…">Reversar</SubmitButton>
                    </ActionForm>
                  </details>
                )}
              </div>
            ) : <p key={p.id} className="text-sm text-slate-400 line-through" title={p.reference ?? ""}>{p.number} · {p.reference ?? "Reversado"}</p>)}
            {refunds.map((r) => <p key={r.id} className="text-sm"><Link href={`/invoicing/${r.id}`} className="underline">{r.number}</Link> · {r.type === "OUT_DEBIT" ? "nota débito" : "nota crédito"} {money(r.total)}</p>)}
            {open && <div className="mt-3 border-t border-slate-100 pt-3"><PayForm invoiceId={inv.id} balance={Number(inv.balance)} journals={journals.filter((j) => ["BANK", "CASH"].includes(j.type))} /></div>}
          </Card>
          {tax && inv.status !== "void" && (
            <Card title={DOC_LABEL[inv.type === "OUT_REFUND" ? "CREDIT_NOTE" : inv.type === "OUT_DEBIT" ? "DEBIT_NOTE" : "INVOICE"]}>
              {edoc ? (
                <div className="space-y-1 text-sm">
                  <Link href={`/tax/einvoicing/${edoc.id}`} className="flex items-center gap-2"><b>{edoc.number}</b><Badge tone={eBadge.tone}>{eBadge.label}</Badge></Link>
                  <p className="break-all font-mono text-[11px] text-slate-500">{edoc.uuid}</p>
                  <Link href={`/print/tax/edoc/${edoc.id}`} target="_blank" className={btn.small}>Representación gráfica</Link>
                </div>
              ) : <p className="text-sm text-slate-500">Aún no se ha emitido ante la DIAN.</p>}
              {canWrite && edoc?.status !== "accepted" && (
                <ActionForm action={emitInvoiceAction} className="mt-3"><input type="hidden" name="invoiceId" value={inv.id} /><SubmitButton className={btn.primary} pendingText="Transmitiendo…">{edoc ? "Reenviar" : "Emitir electrónicamente"}</SubmitButton></ActionForm>
              )}
            </Card>
          )}
          {tax && (open || withholdings.length > 0) && (
            <Card title="Retenciones del cliente">
              <p className="mb-2 text-xs text-slate-500">Lo que el cliente descontó del pago (según su certificado). Reduce la cartera y queda como anticipo de impuestos.</p>
              {withholdings.map((w) => <div key={w.id} className="flex items-center justify-between text-sm"><span>{w.conceptName} · {money(w.amount)}</span>{open && <RowAction action={removeCustomerWithholdingAction} fields={{ id: w.id, invoiceId: inv.id }} label="Quitar" tone="danger" />}</div>)}
              {open && (
                <ActionForm action={customerWithholdingAction} className="mt-2 grid grid-cols-2 gap-2">
                  <input type="hidden" name="invoiceId" value={inv.id} />
                  <select name="kind" className={`${input} col-span-2`} aria-label="Tipo"><option value="RTEFTE">Retención en la fuente</option><option value="RTEIVA">Retención de IVA</option><option value="RTEICA">Retención de ICA</option></select>
                  <input name="base" type="number" step="any" min="0" defaultValue={Number(inv.subtotal)} className={input} aria-label="Base" />
                  <input name="rate" type="number" step="any" min="0" placeholder="Tarifa %" className={input} aria-label="Tarifa %" />
                  <SubmitButton className={`${btn.secondary} col-span-2`}>Registrar retención</SubmitButton>
                </ActionForm>
              )}
            </Card>
          )}
          {tax && inv.type === "OUT_INVOICE" && inv.status !== "void" && canWrite && (
            <Card title="Nota débito">
              <ActionForm action={debitNoteAction} className="space-y-2">
                <input type="hidden" name="invoiceId" value={inv.id} />
                <div className="flex gap-2">
                  <input name="amount" type="number" min="1" step="any" placeholder="Valor antes de IVA" className={input} aria-label="Valor" required />
                  <select name="taxRate" className={`${input} w-24`} aria-label="IVA"><option value="19">19%</option><option value="5">5%</option><option value="0">0%</option></select>
                </div>
                <input name="reason" placeholder="Motivo (intereses, mayor valor, gastos…)" className={input} aria-label="Motivo" required />
                <SubmitButton className={btn.secondary}>Crear nota débito</SubmitButton>
              </ActionForm>
            </Card>
          )}
          {canCredit && (
            <Card title="Nota crédito">
              <ActionForm action={creditNoteAction} className="space-y-2">
                <input type="hidden" name="invoiceId" value={inv.id} />
                <select name="correctionCode" required defaultValue="" className={input} aria-label="Concepto de la nota crédito">
                  <option value="" disabled>Concepto (DIAN)…</option>
                  {Object.entries(CREDIT_NOTE_CODES).map(([k, v]) => <option key={k} value={k}>{k} · {v}</option>)}
                </select>
                <input name="amount" type="number" min="1" max={creditable} step="any" placeholder={`Valor con IVA, hasta ${money(creditable)} (vacío = todo)`} className={input} aria-label="Valor" />
                <input name="reason" required minLength={3} placeholder="Motivo (devolución, descuento, error en el precio…)" className={input} aria-label="Motivo" />
                {returnable.length > 0 && (
                  <details className="text-xs">
                    <summary className="cursor-pointer text-[var(--ork-violet)]">Devolución por cantidades (concepto 1)</summary>
                    <p className="my-1 text-slate-500">Con el concepto 1, indica cuánto devuelve de cada producto: el valor sale de la factura y el pedido vuelve a quedar por facturar en esa cantidad. El reingreso de la mercancía al inventario se registra aparte, en Inventario.</p>
                    {returnable.map(({ l, left }) => (
                      <label key={l.id} className="mt-1 flex items-center justify-between gap-2"><span className="truncate">{l.description} <span className="text-slate-400">(hasta {num(left)})</span></span>
                        <input name={`qty:${l.id}`} type="number" min="0" max={left} step="any" className={`${input} w-24`} aria-label={`Cantidad devuelta de ${l.description}`} /></label>
                    ))}
                  </details>
                )}
                <p className="text-xs text-slate-500">Se calcula sobre el valor de la factura con IVA, por tarifa. Si supera el saldo pendiente porque la factura ya tiene cobros, reversa primero el cobro (reembolso). Las retenciones del cliente se ajustan aparte.</p>
                <SubmitButton className={btn.danger}>Emitir nota crédito</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
