import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date, dateTime, money, num } from "@/lib/ui/format";
import { crmOwnId } from "@/lib/apps/crm";
import { CREDIT_NOTE_CODES } from "@/lib/apps/invoicing";
import { CREDIT_STATUS, RETURN_CONDITION, RETURN_RESOLUTION, orderVisible, returnDetail } from "@/lib/apps/returns";
import { returnCreditAction } from "../actions";

export const metadata = { title: "Devolución" };

type Lot = { name: string; qty: number };
const lotsText = (v: unknown) => (Array.isArray(v) ? (v as Lot[]).map((l) => `${l.name}: ${num(l.qty)}`).join(", ") : "");

export default async function ReturnDetail({ params }: PageProps<"/inventory/returns/[id]">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const { id } = await params;
  const d = await returnDetail(ctx, id);
  if (!d) notFound();
  const { ret, transfer, warehouse, location, so, po, notes, bills, products } = d;
  // Vendedor limitado: solo las de sus pedidos; las de proveedor no
  if (crmOwnId(ctx) && (ret.kind !== "CUSTOMER" || !(await orderVisible(ctx, ret.salesOrderId ?? "")))) notFound();
  const hideCost = ctx.restricted("deny:costs");
  const st = CREDIT_STATUS[ret.creditStatus] ?? CREDIT_STATUS.none;
  const customer = ret.kind === "CUSTOMER";
  const canInvoice = ctx.hasModule("invoicing") && ctx.can("invoicing.write");
  const canRetry = canInvoice && ["pending", "failed"].includes(ret.creditStatus) && (customer || (!hideCost && !crmOwnId(ctx)));
  const uncredited = ret.lines.some((l) => Number(l.quantity) > Number(l.creditedQty));
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
  const poBills = !customer && canRetry && po ? await ctx.db.bill.findMany({ where: { purchaseOrderId: po.id, type: "IN_INVOICE", status: { in: ["posted", "paid"] } }, select: { id: true, number: true, supplierRef: true } }) : [];
  return (
    <>
      <PageHeader title={`Devolución ${ret.number}`} crumbs={[{ label: "Devoluciones", href: "/inventory/returns" }, { label: ret.number }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">{customer ? "Del cliente" : "Al proveedor"} {ret.partnerName} · {dateTime(ret.createdAt)}<Badge tone={st.tone}>{st.label}</Badge></span>}
        actions={<Link href={`/print/returns/${ret.id}`} target="_blank" className={btn.secondary}>Comprobante</Link>} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card padded={false}>
            <Table head={["Producto", "Cantidad", "Lotes o series", ...(hideCost ? [] : ["Costo unitario"]), ...(customer ? ["Acreditado"] : [])]}>
              {ret.lines.map((l) => (
                <tr key={l.id}>
                  <td className={td}>{products.get(l.productId)?.name ?? l.description}<span className="block text-xs text-slate-400">{products.get(l.productId)?.sku}</span></td>
                  <td className={td}>{num(l.quantity)} {products.get(l.productId)?.unit}</td>
                  <td className={`${td} font-mono text-xs`}>{lotsText(l.lots) || "—"}</td>
                  {!hideCost && <td className={td}>{money(l.unitCost)}</td>}
                  {customer && <td className={td}>{num(l.creditedQty)}</td>}
                </tr>
              ))}
            </Table>
            {!hideCost && <p className="p-4 text-right text-sm">Valor a costo: <b>{money(ret.costValue)}</b></p>}
          </Card>
          <Card title="Nota crédito">
            {customer ? (
              notes.length ? (
                <ul className="space-y-1 text-sm">{notes.map((n) => <li key={n.id}><Link href={`/invoicing/${n.id}`} className="font-semibold text-[var(--ork-violet)] underline">{n.number}</Link> · {money(n.total)} · {CREDIT_NOTE_CODES[n.correctionCode ?? ""] ?? "Nota crédito"}</li>)}</ul>
              ) : <p className="text-sm text-slate-500">{ret.creditStatus === "none" ? "Sin nota crédito (no se pidió, o lo devuelto no estaba facturado: ya no se facturará)." : "Aún no se emite."}</p>
            ) : (
              bills.filter((b) => b.type === "IN_REFUND").length ? (
                <ul className="space-y-1 text-sm">{bills.filter((b) => b.type === "IN_REFUND").map((b) => <li key={b.id}><Link href={`/invoicing/bills/${b.id}`} className="font-semibold text-[var(--ork-violet)] underline">{b.number}</Link>{b.supplierRef ? ` (${b.supplierRef})` : ""}{!hideCost && <> · {money(Math.abs(Number(b.total)))}{Number(b.balance) < 0 ? ` · saldo a favor ${money(-Number(b.balance))}` : ""}</>}</li>)}</ul>
              ) : <p className="text-sm text-slate-500">{ret.resolution === "replacement" ? "El proveedor repone: no lleva nota crédito." : "Aún no se registra la nota crédito del proveedor."}</p>
            )}
            {ret.creditError && <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{ret.creditError}</p>}
            {canRetry && uncredited && (
              <ActionForm action={returnCreditAction} className="mt-4 space-y-3 border-t border-slate-100 pt-4">
                <input type="hidden" name="returnId" value={ret.id} />
                {!customer && (
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label="Factura que acredita">
                      <select name="billId" className={input} defaultValue={ret.billId ?? ""}>
                        <option value="">Elige la factura</option>
                        {poBills.map((b) => <option key={b.id} value={b.id}>{b.number}{b.supplierRef ? ` (${b.supplierRef})` : ""}</option>)}
                      </select>
                    </Field>
                    <Field label="N.º de la nota del proveedor *"><input name="supplierRef" required maxLength={60} placeholder="NC-123" className={input} /></Field>
                    <Field label="Fecha de la nota"><input name="creditDate" type="date" max={today} defaultValue={today} className={input} /></Field>
                  </div>
                )}
                <SubmitButton className={btn.primary} pendingText="Emitiendo…">{customer ? "Emitir nota crédito" : "Registrar nota crédito del proveedor"}</SubmitButton>
              </ActionForm>
            )}
          </Card>
        </div>
        <div className="space-y-6">
          <Card title="Detalle">
            <dl className="space-y-2 text-sm">
              <div><dt className="text-xs text-slate-500">Motivo</dt><dd>{ret.reason}</dd></div>
              {customer ? <div><dt className="text-xs text-slate-500">Estado de la mercancía</dt><dd>{RETURN_CONDITION[ret.condition]}</dd></div>
                : <div><dt className="text-xs text-slate-500">Resolución</dt><dd>{RETURN_RESOLUTION[ret.resolution]}</dd></div>}
              <div><dt className="text-xs text-slate-500">{customer ? "Entró a" : "Salió de"}</dt><dd>{warehouse ? `${warehouse.code} · ${warehouse.name}` : "—"}{location ? <span className="block text-xs text-slate-400">{location.name}</span> : null}</dd></div>
              {transfer && <div><dt className="text-xs text-slate-500">Movimiento de inventario</dt><dd><Link href={`/inventory/transfers/${transfer.id}`} className="font-mono text-xs font-semibold text-[var(--ork-violet)] underline">{transfer.number}</Link> · {date(transfer.doneAt)}</dd></div>}
              {so && <div><dt className="text-xs text-slate-500">Pedido</dt><dd><Link href={`/sales/orders/${so.id}`} className="text-[var(--ork-violet)] underline">{so.number}</Link></dd></div>}
              {po && <div><dt className="text-xs text-slate-500">Orden de compra</dt><dd><Link href={`/purchasing/orders/${po.id}`} className="text-[var(--ork-violet)] underline">{po.number}</Link></dd></div>}
              {ret.nonconformityId && <div><dt className="text-xs text-slate-500">No conformidad</dt><dd><Link href={`/quality/${ret.nonconformityId}`} className="text-[var(--ork-violet)] underline">Ver en Calidad</Link></dd></div>}
            </dl>
          </Card>
        </div>
      </div>
    </>
  );
}
