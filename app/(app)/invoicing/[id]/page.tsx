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
import { RowAction } from "@/components/row-action";
import { DOC_LABEL, STATUS_LABEL, STATUS_TONE } from "@/lib/apps/tax/einvoice";
import { KIND_LABEL } from "@/lib/apps/tax/withholding";
import { customerWithholdingAction, debitNoteAction, emitInvoiceAction, removeCustomerWithholdingAction } from "@/app/(app)/tax/actions";

export default async function InvoiceDetail({ params }: PageProps<"/invoicing/[id]">) {
  const ctx = await requireModule("invoicing", "invoicing.read");
  const { id } = await params;
  const inv = await ctx.db.invoice.findUnique({ where: { id }, include: { customer: true, lines: true } });
  if (!inv || !(await canSeeInvoice(ctx, inv.id))) notFound();
  const [payments, refunds, journals, term, so, origin] = await Promise.all([
    ctx.db.payment.findMany({ where: { invoiceId: inv.id }, orderBy: { date: "asc" } }),
    ctx.db.invoice.findMany({ where: { refundOfId: inv.id } }),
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
  const statusBadge = inv.status === "void" ? <Badge tone="slate">Anulada</Badge>
    : inv.type === "OUT_REFUND" ? <Badge tone="violet">Aplicada</Badge>
    : inv.status === "paid" ? <Badge tone="emerald">Pagada</Badge> : <Badge tone="blue">Abierta</Badge>;
  return (
    <>
      <PageHeader title={`${docLabel} ${inv.number}`} crumbs={[{ label: "Facturas", href: "/invoicing" }, { label: inv.number }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">{inv.customer.name} · emitida {date(inv.issuedAt)} · vence {date(inv.dueDate)}{term ? ` · ${term.name}` : ""}
          {statusBadge}</span>}
        actions={<Link href={`/invoicing/${inv.id}/print`} target="_blank" className={btn.small}>Imprimir / PDF</Link>} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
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
            {refunds.map((r) => <p key={r.id} className="text-sm"><Link href={`/invoicing/${r.id}`} className="underline">{r.number}</Link> · nota crédito {money(r.total)}</p>)}
            {open && <div className="mt-3 border-t border-slate-100 pt-3"><PayForm invoiceId={inv.id} balance={Number(inv.balance)} journals={journals.filter((j) => ["BANK", "CASH"].includes(j.type))} /></div>}
          </Card>
          {tax && inv.status !== "void" && (
            <Card title={DOC_LABEL[inv.type === "OUT_REFUND" ? "CREDIT_NOTE" : inv.type === "OUT_DEBIT" ? "DEBIT_NOTE" : "INVOICE"]}>
              {edoc ? (
                <div className="space-y-1 text-sm">
                  <Link href={`/tax/einvoicing/${edoc.id}`} className="flex items-center gap-2"><b>{edoc.number}</b><Badge tone={STATUS_TONE[edoc.status]}>{STATUS_LABEL[edoc.status]}</Badge></Link>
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
          {open && inv.type === "OUT_INVOICE" && (
            <Card title="Nota crédito">
              <ActionForm action={creditNoteAction} className="space-y-2">
                <input type="hidden" name="invoiceId" value={inv.id} />
                <input name="amount" type="number" min="1" max={Number(inv.balance)} step="any" placeholder={`Hasta ${money(inv.balance)} (vacío = todo el saldo)`} className={input} aria-label="Valor" />
                <input name="reason" placeholder="Motivo (devolución, descuento…)" className={input} aria-label="Motivo" />
                <SubmitButton className={btn.danger}>Emitir nota crédito</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
