import Link from "@/components/plink";
import { isPastDue, overdueDays, overdueWhere } from "@/lib/apps/aging";
import { requireModule } from "@/lib/core/context";
import { PayForm } from "@/components/pay-form";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { date, money } from "@/lib/ui/format";
import { customerPaymentAction } from "./actions";
import { invoiceScope } from "@/lib/apps/crm";
import { einvoiceBadge } from "@/lib/apps/invoicing";
import { todayKey } from "@/lib/apps/ops-shared";

export const metadata = { title: "Facturas" };

/** Documentos que el cliente debe pagar: facturas y notas débito. */
const RECEIVABLE = { in: ["OUT_INVOICE", "OUT_DEBIT"] };

export default async function Invoicing({ searchParams }: PageProps<"/invoicing">) {
  const ctx = await requireModule("invoicing", "invoicing.read");
  const { filter } = await searchParams;
  const now = new Date();
  const where = filter === "overdue" ? { type: RECEIVABLE, status: "issued", dueDate: overdueWhere(now) }
    : filter === "refunds" ? { type: "OUT_REFUND" }
    : filter === "debits" ? { type: "OUT_DEBIT" }
    : filter === "open" ? { type: RECEIVABLE, status: "issued" } : {};
  // Vendedor limitado: solo las facturas de sus clientes o de sus pedidos (también en los totales)
  const scope = await invoiceScope(ctx);
  const [invoices, journals, open] = await Promise.all([
    ctx.db.invoice.findMany({ where: { AND: [where, scope] }, include: { customer: true }, orderBy: { issuedAt: "desc" }, take: 300 }),
    ctx.db.journal.findMany({ where: { type: { in: ["BANK", "CASH"] }, active: true } }),
    ctx.db.invoice.findMany({ where: { AND: [{ type: RECEIVABLE, status: "issued" }, scope] }, select: { balance: true, dueDate: true, customerId: true, customer: { select: { name: true } } } }),
  ]);
  // Estado ante la DIAN de cada documento de la lista (solo con el módulo de impuestos)
  const tax = ctx.hasModule("tax");
  const edocs = tax && invoices.length ? await ctx.db.eDocument.findMany({ where: { sourceType: "invoice", sourceId: { in: invoices.map((i) => i.id) } }, select: { sourceId: true, status: true, provider: true, number: true } }) : [];
  const edocOf = new Map(edocs.map((d) => [d.sourceId, d]));
  const sum = (xs: { balance: unknown }[]) => xs.reduce((s, i) => s + Number(i.balance), 0);
  const overdue = open.filter((i) => isPastDue(i.dueDate, now));
  const canWrite = ctx.can("invoicing.write");
  const debtors = [...new Map(open.filter((i) => Number(i.balance) > 0).map((i) => [i.customerId, i.customer.name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const kindLabel = (t: string) => (t === "OUT_REFUND" ? "Nota crédito" : t === "OUT_DEBIT" ? "Nota débito" : null);
  return (
    <>
      <PageHeader title="Facturas de cliente" subtitle="Se emiten desde los pedidos de venta según la política de facturación de cada producto (lo pedido o lo entregado)." />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Stat label="Cartera total" value={money(sum(open), ctx.org.currency)} hint={`${open.length} documentos abiertos`} href="/invoicing?filter=open" />
        <Stat label="Cartera vencida" value={money(sum(overdue), ctx.org.currency)} hint={`${overdue.length} documentos`} href="/invoicing?filter=overdue" />
        <Stat label="Al día" value={money(sum(open) - sum(overdue), ctx.org.currency)} hint="Ver cartera por antigüedad →" href="/invoicing/aging" />
      </div>
      {canWrite && debtors.length > 0 && journals.length > 0 && (
        <details className="mb-4 rounded-2xl border border-[var(--ork-rule)] bg-white px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium text-[var(--ork-violet)]">Registrar un cobro que cubre varias facturas</summary>
          <p className="mt-2 text-xs text-slate-500">Se aplica a las facturas abiertas del cliente, de la más antigua a la más nueva. No acepta más de lo que el cliente debe.</p>
          <ActionForm action={customerPaymentAction} className="mt-2 grid gap-2 sm:grid-cols-5">
            <select name="customerId" required className={`${input} sm:col-span-2`} aria-label="Cliente">{debtors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
            <input name="amount" type="number" min="1" step="any" required placeholder="Valor recibido" className={input} aria-label="Valor" />
            <select name="journalId" className={input} aria-label="Diario">{journals.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}</select>
            <input name="reference" placeholder="Referencia (consignación…)" className={input} aria-label="Referencia" />
            <input name="date" type="date" defaultValue={todayKey()} max={todayKey()} required className={input} aria-label="Fecha del cobro" />
            <SubmitButton className={`${btn.primary} sm:col-span-4 sm:justify-self-start`}>Aplicar cobro</SubmitButton>
          </ActionForm>
        </details>
      )}
      <div className="mb-4 flex gap-1.5 text-sm">
        {[["", "Todas"], ["open", "Abiertas"], ["overdue", "Vencidas"], ["refunds", "Notas crédito"], ["debits", "Notas débito"]].map(([k, l]) => <Link key={k} href={k ? `/invoicing?filter=${k}` : "/invoicing"} className={`rounded-full border px-3 py-1 text-xs hover:border-[var(--ork-violet)] ${(filter ?? "") === k ? "border-[var(--ork-violet)] bg-violet-50" : "border-slate-300 bg-white"}`}>{l}</Link>)}
      </div>
      <Card padded={false}>
        <Table head={["Número", "Cliente", "Total", "Saldo", "Vence", "Estado", ...(tax ? ["DIAN"] : []), ""]} empty={invoices.length === 0}>
          {invoices.map((i) => {
            const days = overdueDays(i.dueDate, now);
            return (
              <tr key={i.id}>
                <td className={td}><Link href={`/invoicing/${i.id}`} className="font-medium hover:underline">{i.number}</Link>{kindLabel(i.type) && <p className="text-xs text-slate-400">{kindLabel(i.type)}</p>}</td>
                <td className={td}><Link href={`/crm/customers/${i.customerId}`} className="hover:underline">{i.customer.name}</Link></td>
                <td className={td}>{money(i.total, ctx.org.currency)}</td>
                <td className={td}>{money(i.balance, ctx.org.currency)}</td>
                <td className={td}>{date(i.dueDate)}</td>
                <td className={td}>{i.status === "void" ? <Badge tone="slate">Anulada</Badge> : i.type === "OUT_REFUND" ? <Badge tone="violet">Aplicada</Badge> : i.status === "paid" ? <Badge tone="emerald">Pagada</Badge> : days > 0 ? <Badge tone="rose">Vencida {days} d</Badge> : <Badge tone="blue">Vigente</Badge>}</td>
                {tax && <td className={td}>{i.status === "void" ? "—" : (() => { const d = edocOf.get(i.id); const b = einvoiceBadge(d); return <span title={b.warn ?? d?.number ?? ""} className="inline-flex items-center gap-1"><Badge tone={b.tone}>{b.label}</Badge>{b.warn && d && <span aria-label={b.warn} className="text-rose-600">⚠</span>}</span>; })()}</td>}
                <td className={td}>{i.status === "issued" && i.type !== "OUT_REFUND" && canWrite && <PayForm invoiceId={i.id} balance={Number(i.balance)} journals={journals} />}</td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </>
  );
}
