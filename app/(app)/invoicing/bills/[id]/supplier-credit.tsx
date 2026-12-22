import Link from "@/components/plink";
import type { OrgContext } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { KIND_LABEL } from "@/lib/apps/tax/withholding";
import { applySupplierCreditAction, supplierCreditAction } from "../../actions";

type Bill = { id: string; number: string; supplierId: string; supplierRef: string | null; status: string; total: unknown; balance: unknown; refundOfId: string | null; issuedAt: Date; supplier: { name: string }; purchaseOrderId: string | null; lines: { id: string; description: string; quantity: unknown; unitPrice: unknown; taxRate: unknown; subtotal: unknown }[]; subtotal: unknown; tax: unknown };

const abs = (v: unknown) => Math.abs(Number(v ?? 0));
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });

/** Formulario para aplicar un saldo a favor a una factura (elige la nota o la factura según desde dónde se abre). */
function ApplyForm({ credits, bills }: { credits: { id: string; label: string; available: number }[]; bills: { id: string; label: string; balance: number }[] }) {
  return (
    <ActionForm action={applySupplierCreditAction} className="space-y-2">
      {credits.length === 1 ? <input type="hidden" name="creditBillId" value={credits[0].id} /> : (
        <Field label="Saldo a favor"><select name="creditBillId" className={input}>{credits.map((c) => <option key={c.id} value={c.id}>{c.label} · {money(c.available)}</option>)}</select></Field>
      )}
      {bills.length === 1 ? <input type="hidden" name="billId" value={bills[0].id} /> : (
        <Field label="Factura a la que se aplica"><select name="billId" className={input}>{bills.map((b) => <option key={b.id} value={b.id}>{b.label} · debe {money(b.balance)}</option>)}</select></Field>
      )}
      <Field label="Valor" hint="En blanco: lo que alcance"><input name="amount" type="number" min="0" step="any" className={input} /></Field>
      <SubmitButton className={btn.secondary} pendingText="Aplicando…">Aplicar saldo a favor</SubmitButton>
    </ActionForm>
  );
}

/** En la factura de proveedor: sus notas crédito, registrar una nueva y aplicar saldos a favor del proveedor. */
export async function BillCreditsCard({ ctx, bill, canWrite }: { ctx: OrgContext; bill: Bill; canWrite: boolean }) {
  const [notes, applied, credits] = await Promise.all([
    ctx.db.bill.findMany({ where: { type: "IN_REFUND", refundOfId: bill.id, status: { not: "void" } }, orderBy: { issuedAt: "asc" } }),
    ctx.db.billCreditApplication.findMany({ where: { billId: bill.id }, orderBy: { createdAt: "asc" } }),
    ctx.db.bill.findMany({ where: { type: "IN_REFUND", supplierId: bill.supplierId, status: "credit" }, orderBy: { issuedAt: "asc" } }),
  ]);
  const creditNumbers = new Map((await ctx.db.bill.findMany({ where: { id: { in: applied.map((a) => a.creditBillId) } }, select: { id: true, number: true, supplierRef: true } })).map((b) => [b.id, b]));
  const creditable = Math.max(0, Math.round((Number(bill.total) - notes.reduce((s, n) => s + abs(n.total), 0)) * 100) / 100);
  const canCredit = canWrite && ["posted", "paid"].includes(bill.status) && creditable > 0;
  const canApply = canWrite && bill.status === "posted" && Number(bill.balance) > 0 && credits.length > 0;
  if (!notes.length && !applied.length && !canCredit && !canApply) return null;
  return (
    <Card title="Notas crédito del proveedor">
      {notes.length > 0 && <ul className="mb-3 space-y-1 text-sm">{notes.map((n) => <li key={n.id}><Link href={`/invoicing/bills/${n.id}`} className="font-semibold text-[var(--ork-violet)] underline">{n.number}</Link>{n.supplierRef ? ` (${n.supplierRef})` : ""} · {money(abs(n.total))} · {date(n.issuedAt)}</li>)}</ul>}
      {applied.length > 0 && (
        <div className="mb-3 text-sm">
          <p className="text-xs font-medium text-slate-500">Aplicado a esta factura</p>
          {applied.map((a) => { const c = creditNumbers.get(a.creditBillId); return <p key={a.id}>{c ? <Link href={`/invoicing/bills/${c.id}`} className="underline">{c.number}</Link> : "Nota crédito"}{c?.supplierRef ? ` (${c.supplierRef})` : ""} · −{money(a.amount)} · {date(a.createdAt)}</p>; })}
        </div>
      )}
      {canApply && (
        <details className="mb-3 border-t border-slate-100 pt-3" open>
          <summary className="cursor-pointer text-sm font-medium">El proveedor tiene saldo a favor ({money(credits.reduce((s, c) => s + abs(c.balance), 0))})</summary>
          <div className="mt-2"><ApplyForm credits={credits.map((c) => ({ id: c.id, label: `${c.number}${c.supplierRef ? ` (${c.supplierRef})` : ""}`, available: abs(c.balance) }))} bills={[{ id: bill.id, label: bill.number, balance: Number(bill.balance) }]} /></div>
        </details>
      )}
      {canCredit && (
        <div className="space-y-3 border-t border-slate-100 pt-3">
          {bill.purchaseOrderId && ctx.hasModule("inventory") && ctx.can("purchasing.write") && (
            <p className="text-sm"><Link href={`/inventory/returns/new?po=${bill.purchaseOrderId}&bill=${bill.id}`} className={btn.secondary}>Registrar devolución</Link><span className="mt-1 block text-xs text-slate-500">Si la mercancía vuelve al proveedor: sale del inventario y la nota crédito va por lo devuelto.</span></p>
          )}
          <details>
            <summary className="cursor-pointer text-sm font-medium">Nota crédito sin devolución (descuento, rebaja, error de precio)</summary>
            <ActionForm action={supplierCreditAction} className="mt-2 space-y-2">
              <input type="hidden" name="billId" value={bill.id} />
              <div className="grid gap-2 sm:grid-cols-2">
                <Field label="N.º de la nota del proveedor *"><input name="supplierRef" required maxLength={60} placeholder="NC-123" className={input} /></Field>
                <Field label="Fecha de la nota"><input name="date" type="date" max={today()} defaultValue={today()} className={input} /></Field>
                <Field label="Valor con IVA" hint={`Queda por acreditar ${money(creditable)}`}><input name="amount" type="number" min="0" max={creditable} step="any" className={input} /></Field>
                <Field label="¿Todo lo que queda?"><select name="mode" className={input} defaultValue="amount"><option value="amount">Solo el valor escrito</option><option value="total">Acreditar todo lo que queda</option></select></Field>
              </div>
              <Field label="Motivo *"><input name="reason" required minLength={3} maxLength={200} placeholder="Descuento por pronto pago, error de precio…" className={input} /></Field>
              <p className="text-xs text-slate-400">Reversa en proporción las retenciones. Si la factura ya está pagada, queda como saldo a favor del proveedor.</p>
              <SubmitButton className={btn.secondary} pendingText="Registrando…">Registrar nota crédito</SubmitButton>
            </ActionForm>
          </details>
        </div>
      )}
    </Card>
  );
}

/** Página de una nota crédito de proveedor (Bill IN_REFUND): valores, retenciones reversadas, a qué se aplicó y su saldo a favor. */
export async function SupplierCreditView({ ctx, bill }: { ctx: OrgContext; bill: Bill }) {
  const [orig, withholdings, applications, openBills, ret] = await Promise.all([
    bill.refundOfId ? ctx.db.bill.findUnique({ where: { id: bill.refundOfId }, select: { id: true, number: true, supplierRef: true } }) : null,
    ctx.db.withholding.findMany({ where: { sourceType: "bill", sourceId: bill.id } }),
    ctx.db.billCreditApplication.findMany({ where: { creditBillId: bill.id }, orderBy: { createdAt: "asc" } }),
    ctx.db.bill.findMany({ where: { type: "IN_INVOICE", supplierId: bill.supplierId, status: "posted", balance: { gt: 0 } }, orderBy: { dueDate: "asc" }, select: { id: true, number: true, supplierRef: true, balance: true } }),
    ctx.db.stockReturn.findFirst({ where: { creditNoteIds: { has: bill.id } }, select: { id: true, number: true } }),
  ]);
  const billNumbers = new Map((await ctx.db.bill.findMany({ where: { id: { in: applications.map((a) => a.billId) } }, select: { id: true, number: true } })).map((b) => [b.id, b.number]));
  const available = abs(bill.balance);
  const wh = withholdings.reduce((s, w) => s + abs(w.amount), 0);
  const canApply = ctx.can("invoicing.write") && bill.status === "credit" && available > 0 && openBills.length > 0;
  return (
    <>
      <PageHeader title={`Nota crédito de proveedor ${bill.number}`} crumbs={[{ label: "Facturas de proveedor", href: "/invoicing/bills" }, { label: bill.number }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">{bill.supplier.name}{bill.supplierRef ? ` · nota ${bill.supplierRef}` : ""} · {date(bill.issuedAt)}{orig ? <> · acredita <Link href={`/invoicing/bills/${orig.id}`} className="underline">{orig.number}</Link></> : null}
          <Badge tone={bill.status === "credit" ? "amber" : bill.status === "void" ? "slate" : "emerald"}>{bill.status === "credit" ? "Con saldo a favor" : bill.status === "void" ? "Anulada" : "Aplicada"}</Badge></span>}
        actions={ret ? <Link href={`/inventory/returns/${ret.id}`} className={btn.secondary}>Devolución {ret.number}</Link> : undefined} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card padded={false}>
            <Table head={["Descripción", "Cantidad", "Precio", "IVA", "Subtotal"]}>
              {bill.lines.map((l) => <tr key={l.id}><td className={td}>{l.description}</td><td className={td}>{num(abs(l.quantity))}</td><td className={td}>{money(l.unitPrice)}</td><td className={td}>{num(l.taxRate)}%</td><td className={td}>{money(abs(l.subtotal))}</td></tr>)}
            </Table>
            <div className="ml-auto max-w-xs space-y-1 p-5 text-sm">
              <div className="flex justify-between"><span className="text-slate-500">Subtotal</span>{money(abs(bill.subtotal))}</div>
              <div className="flex justify-between"><span className="text-slate-500">IVA</span>{money(abs(bill.tax))}</div>
              <div className="flex justify-between border-t pt-1 font-semibold"><span>Total acreditado</span>{money(abs(bill.total))}</div>
              {withholdings.map((w) => <div key={w.id} className="flex justify-between text-slate-500"><span>{KIND_LABEL[w.kind]} reversada</span>-{money(abs(w.amount))}</div>)}
              <div className="flex justify-between font-semibold"><span>Neto a favor de la empresa</span>{money(abs(bill.total) - wh)}</div>
              <div className="flex justify-between font-semibold text-[var(--ork-purple)]"><span>Saldo a favor por aplicar</span>{money(available)}</div>
            </div>
          </Card>
          <p className="text-xs text-slate-400">La nota de ajuste al documento soporte (proveedores no obligados a facturar) todavía no se transmite desde aquí.</p>
        </div>
        <div className="space-y-6">
          <Card title="Aplicaciones">
            {applications.length === 0 ? <p className="text-sm text-slate-400">Aún no se aplica.</p> : applications.map((a) => <p key={a.id} className="text-sm"><Link href={`/invoicing/bills/${a.billId}`} className="underline">{billNumbers.get(a.billId) ?? "Factura"}</Link> · {money(a.amount)} · {date(a.createdAt)}</p>)}
            {canApply && <div className="mt-3 border-t border-slate-100 pt-3"><ApplyForm credits={[{ id: bill.id, label: bill.number, available }]} bills={openBills.map((b) => ({ id: b.id, label: `${b.number}${b.supplierRef ? ` (${b.supplierRef})` : ""}`, balance: Number(b.balance) }))} /></div>}
            {bill.status === "credit" && available > 0 && !openBills.length && <p className="mt-2 text-xs text-slate-500">El proveedor no tiene facturas por pagar: el saldo queda a favor para la próxima.</p>}
          </Card>
        </div>
      </div>
    </>
  );
}
