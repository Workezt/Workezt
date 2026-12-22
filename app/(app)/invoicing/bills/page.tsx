import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { PayForm } from "@/components/pay-form";
import { Badge, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { date, money } from "@/lib/ui/format";
import { crmOwnId } from "@/lib/apps/crm";
import { isPastDue } from "@/lib/apps/aging";

export const metadata = { title: "Facturas de proveedor" };

export default async function Bills() {
  const ctx = await requireModule("invoicing", "invoicing.read");
  if (ctx.restricted("deny:costs")) return <><PageHeader title="Facturas de proveedor" /><Card><p className="text-sm text-slate-500">Tu rol no ve costos de compra: las facturas de proveedor no están disponibles para ti.</p></Card></>;
  // Vendedor limitado a sus clientes: las compras no son suyas
  if (crmOwnId(ctx)) return <><PageHeader title="Facturas de proveedor" /><Card><p className="text-sm text-slate-500">Tu rol solo ve las facturas de tus clientes: las facturas de proveedor no están disponibles para ti.</p></Card></>;
  const [bills, journals] = await Promise.all([
    ctx.db.bill.findMany({ include: { supplier: true }, orderBy: { issuedAt: "desc" }, take: 300 }),
    ctx.db.journal.findMany({ where: { type: { in: ["BANK", "CASH"] }, active: true } }),
      ]);
  const pos = await ctx.db.purchaseOrder.findMany({ where: { id: { in: bills.map((b) => b.purchaseOrderId).filter((x): x is string => !!x) } }, select: { id: true, number: true } });
  const pmap = new Map(pos.map((p) => [p.id, p.number]));
  const open = bills.filter((b) => b.status === "posted");
  // Mismo criterio que la cartera por antigüedad: vence hoy = aún no vencida (días de Colombia)
  const now = new Date();
  const due = open.filter((b) => isPastDue(b.dueDate, now));
  return (
    <>
      <PageHeader title="Facturas de proveedor" subtitle="Se registran desde la orden de compra por lo recibido (bienes) o lo pedido (servicios)." />
      <div className="mb-6 grid grid-cols-2 gap-3">
        <Stat label="Cuentas por pagar" value={money(open.reduce((s, b) => s + Number(b.balance), 0), ctx.org.currency)} hint={`${open.length} facturas (sin las anuladas)`} />
        <Stat label="Vencidas" value={money(due.reduce((s, b) => s + Number(b.balance), 0), ctx.org.currency)} hint={`${due.length} facturas · ver por antigüedad →`} href="/invoicing/aging?side=suppliers" />
      </div>
      <Card padded={false}>
        <Table head={["Número", "Proveedor", "Ref. proveedor", "OC", "Total", "Saldo", "Vence", "Estado", ""]} empty={bills.length === 0}>
          {bills.map((b) => (
            <tr key={b.id}>
              <td className={`${td} font-medium`}><Link href={`/invoicing/bills/${b.id}`} className="hover:text-[var(--ork-violet)]">{b.number}</Link></td><td className={td}>{b.supplier.name}</td><td className={td}>{b.supplierRef ?? "—"}</td>
              <td className={td}>{b.purchaseOrderId ? <Link href={`/purchasing/orders/${b.purchaseOrderId}`} className="underline">{pmap.get(b.purchaseOrderId)}</Link> : "—"}</td>
              <td className={td}>{money(b.total)}</td><td className={td}>{money(b.balance)}</td><td className={td}>{date(b.dueDate)}</td>
              <td className={td}>{b.type === "IN_REFUND"
                ? <Badge tone={b.status === "credit" ? "amber" : b.status === "void" ? "slate" : "violet"}>{b.status === "credit" ? "Nota crédito · saldo a favor" : b.status === "void" ? "Anulada" : "Nota crédito aplicada"}</Badge>
                : <Badge tone={b.status === "paid" ? "emerald" : b.status === "void" ? "slate" : isPastDue(b.dueDate, now) ? "rose" : "amber"}>{b.status === "paid" ? "Pagada" : b.status === "void" ? "Anulada" : isPastDue(b.dueDate, now) ? "Vencida" : "Por pagar"}</Badge>}</td>
              <td className={td}>{b.status === "posted" && ctx.can("invoicing.write") && <PayForm billId={b.id} balance={Number(b.balance)} journals={journals} />}</td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
