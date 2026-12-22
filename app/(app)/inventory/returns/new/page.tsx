import { randomUUID } from "node:crypto";
import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money, num } from "@/lib/ui/format";
import { crmOwnId } from "@/lib/apps/crm";
import { isTracked } from "@/lib/apps/lots";
import { customerReturnable, orderVisible, purchaseReturnable } from "@/lib/apps/returns";
import { customerReturnAction, purchaseReturnAction } from "../actions";

export const metadata = { title: "Registrar devolución" };

const lotHint = (lots: Map<string, { name: string; qty: number }>) => [...lots.values()].filter((l) => l.qty > 0).map((l) => `${l.name}: ${num(l.qty)}`).join(", ");
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });

/**
 * Registrar una devolución que mueve el inventario: del cliente (?so=pedido[&invoice=factura]) o al proveedor
 * (?po=orden[&bill=factura]). Cantidades por línea hasta lo entregado o recibido, lotes y bodega.
 */
export default async function NewReturn({ searchParams }: PageProps<"/inventory/returns/new">) {
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  if (str("po")) return <SupplierReturn poId={str("po")} billId={str("bill")} />;
  if (!str("so")) notFound();
  const ctx = await requireModule("inventory", "inventory.write");
  if (!(await orderVisible(ctx, str("so")))) notFound();
  const { so, lines } = await customerReturnable(ctx, str("so")).catch(() => notFound());
  const [warehouses, invoices] = await Promise.all([
    ctx.db.warehouse.findMany({ where: { active: true }, orderBy: { position: "asc" } }),
    ctx.hasModule("invoicing") ? ctx.db.invoice.findMany({ where: { salesOrderId: so.id, type: "OUT_INVOICE", status: { in: ["issued", "paid"] } }, select: { id: true, number: true } }) : [],
  ]);
  const invoice = invoices.find((i) => i.id === str("invoice"));
  const canCredit = ctx.hasModule("invoicing") && ctx.can("invoicing.write");
  const hasQuarantine = warehouses.some((w) => w.kind === "QUARANTINE");
  const open = lines.filter((l) => l.returnable > 0);
  return (
    <>
      <PageHeader title="Devolución del cliente" crumbs={[{ label: "Devoluciones", href: "/inventory/returns" }, { label: so.number, href: `/sales/orders/${so.id}` }, { label: "Registrar" }]}
        subtitle={`${so.customer.name} · pedido ${so.number}${invoice ? ` · factura ${invoice.number}` : ""}`} />
      {open.length === 0 ? (
        <Card><p className="text-sm text-slate-500">Este pedido no tiene mercancía entregada por devolver.</p><Link href={`/sales/orders/${so.id}`} className={`${btn.secondary} mt-3`}>Volver al pedido</Link></Card>
      ) : (
        <ActionForm action={customerReturnAction} className="space-y-6">
          <input type="hidden" name="salesOrderId" value={so.id} />
          <input type="hidden" name="token" value={randomUUID()} />
          {invoice && <input type="hidden" name="invoiceId" value={invoice.id} />}
          <Card padded={false} title="¿Qué devuelve?">
            <Table head={["Producto", "Entregado", "Ya devuelto", "Devuelve", "Lote o serie"]}>
              {open.map((l) => (
                <tr key={l.line.id}>
                  <td className={td}>{l.line.description}</td>
                  <td className={td}>{num(l.delivered)}</td>
                  <td className={td}>{num(l.returned)}</td>
                  <td className={td}><input name={`qty:${l.line.id}`} type="number" min="0" max={l.returnable} step="any" defaultValue={0} aria-label={`Cantidad que devuelve, ${l.line.description}`} className={`${input} !w-28`} /><span className="mt-1 block text-xs text-slate-400">Hasta {num(l.returnable)}</span></td>
                  <td className={td}>{l.product && isTracked(l.product.tracking)
                    ? <><input name={`lots:${l.line.id}`} placeholder={l.product.tracking === "serial" ? "Una serie por línea" : "L-001:2, L-002:1"} aria-label={`Lotes, ${l.line.description}`} className={input} />{lotHint(l.lots) && <span className="mt-1 block text-xs text-slate-500">Despachados: {lotHint(l.lots)}</span>}</>
                    : <span className="text-xs text-slate-400">Sin seguimiento</span>}</td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card title="¿En qué estado llega y a dónde entra?">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Estado *">
                <select name="condition" className={input} defaultValue="good">
                  <option value="good">Buen estado: vuelve a existencias</option>
                  <option value="damaged">Dañado: a la bodega de averías</option>
                </select>
              </Field>
              <Field label="Bodega" hint={hasQuarantine ? "Automática: la del pedido; si está dañado, la de averías" : "Automática: la del pedido. Para dañados crea una bodega de «Averías y cuarentena»"}>
                <select name="warehouseId" className={input} defaultValue="">
                  <option value="">Automática</option>
                  {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}{w.kind === "QUARANTINE" ? " (averías)" : ""}</option>)}
                </select>
              </Field>
              <Field label="Motivo *" className="sm:col-span-2"><input name="reason" required minLength={3} maxLength={250} placeholder="No lo usó, llegó roto, referencia equivocada…" className={input} /></Field>
            </div>
            <div className="mt-4 space-y-2 text-sm">
              {canCredit && invoices.length > 0 && (
                <label className="flex items-start gap-2"><input type="checkbox" name="creditNote" defaultChecked className="mt-1" />
                  <span>Emitir la nota crédito de lo devuelto que ya estaba facturado<span className="block text-xs text-slate-500">Por líneas (devolución parcial) o anulación si vuelve todo lo de una factura. Lo que no se había facturado ya no se facturará.</span></span></label>
              )}
              {!canCredit && invoices.length > 0 && <p className="text-xs text-slate-500">La nota crédito la emite alguien de Facturación desde la devolución.</p>}
              {ctx.hasModule("quality") && (
                <label className="flex items-start gap-2"><input type="checkbox" name="nonconformity" className="mt-1" />
                  <span>Si llega dañado, abrir una no conformidad en Calidad<span className="block text-xs text-slate-500">Queda como «Queja o reclamo de un cliente» con el número de la devolución.</span></span></label>
              )}
            </div>
          </Card>
          <div className="flex justify-end gap-2">
            <Link href={`/sales/orders/${so.id}`} className={btn.secondary}>Cancelar</Link>
            <SubmitButton className={btn.primary} pendingText="Registrando…">Registrar devolución</SubmitButton>
          </div>
        </ActionForm>
      )}
    </>
  );
}

async function SupplierReturn({ poId, billId }: { poId: string; billId: string }) {
  const ctx = await requireModule("purchasing", "purchasing.write");
  if (!ctx.hasModule("inventory")) notFound();
  const { po, lines } = await purchaseReturnable(ctx, poId).catch(() => notFound());
  const hideCost = ctx.restricted("deny:costs");
  const canCredit = ctx.hasModule("invoicing") && ctx.can("invoicing.write") && !hideCost && !crmOwnId(ctx);
  const [warehouses, bills] = await Promise.all([
    ctx.db.warehouse.findMany({ where: { active: true }, orderBy: { position: "asc" } }),
    canCredit ? ctx.db.bill.findMany({ where: { purchaseOrderId: po.id, type: "IN_INVOICE", status: { in: ["posted", "paid"] } }, select: { id: true, number: true, supplierRef: true, total: true }, orderBy: { issuedAt: "desc" } }) : [],
  ]);
  const open = lines.filter((l) => l.returnable > 0);
  return (
    <>
      <PageHeader title="Devolución al proveedor" crumbs={[{ label: "Devoluciones", href: "/inventory/returns?kind=SUPPLIER" }, { label: po.number, href: `/purchasing/orders/${po.id}` }, { label: "Registrar" }]}
        subtitle={`${po.supplier.name} · orden ${po.number}`} />
      {!["purchase", "received"].includes(po.status) || open.length === 0 ? (
        <Card><p className="text-sm text-slate-500">Esta orden no tiene mercancía recibida por devolver.</p><Link href={`/purchasing/orders/${po.id}`} className={`${btn.secondary} mt-3`}>Volver a la orden</Link></Card>
      ) : (
        <ActionForm action={purchaseReturnAction} className="space-y-6">
          <input type="hidden" name="purchaseOrderId" value={po.id} />
          <input type="hidden" name="token" value={randomUUID()} />
          <Card padded={false} title="¿Qué le devuelves?">
            <Table head={["Producto", "Recibido", ...(hideCost ? [] : ["Precio"]), "Devuelves", "Lote o serie"]}>
              {open.map((l) => (
                <tr key={l.line.id}>
                  <td className={td}>{l.line.description}</td>
                  <td className={td}>{num(l.received)}</td>
                  {!hideCost && <td className={td}>{money(Number(l.line.unitPrice) * (1 - Number(l.line.discountPct) / 100), po.currency)}</td>}
                  <td className={td}><input name={`qty:${l.line.id}`} type="number" min="0" max={l.returnable} step="any" defaultValue={0} aria-label={`Cantidad que devuelves, ${l.line.description}`} className={`${input} !w-28`} /></td>
                  <td className={td}>{l.product && isTracked(l.product.tracking)
                    ? <><input name={`lots:${l.line.id}`} placeholder={l.product.tracking === "serial" ? "Una serie por línea" : "L-001:2"} aria-label={`Lotes, ${l.line.description}`} className={input} />{lotHint(l.lots) && <span className="mt-1 block text-xs text-slate-500">Llegaron: {lotHint(l.lots)}</span>}</>
                    : <span className="text-xs text-slate-400">Sin seguimiento</span>}</td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card title="¿Cómo se resuelve?">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="El proveedor *">
                <select name="resolution" className={input} defaultValue="credit">
                  <option value="credit">Da nota crédito (no repone): la orden queda por lo recibido</option>
                  <option value="replacement">Repone la mercancía: la orden vuelve a quedar pendiente</option>
                </select>
              </Field>
              <Field label="Sale de la bodega" hint="Automática: la de la orden">
                <select name="warehouseId" className={input} defaultValue="">
                  <option value="">Automática</option>
                  {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}
                </select>
              </Field>
              <Field label="Motivo *" className="sm:col-span-2"><input name="reason" required minLength={3} maxLength={250} placeholder="Llegó dañado, vencido, referencia equivocada…" className={input} /></Field>
            </div>
            {canCredit && bills.length > 0 && (
              <div className="mt-4 grid gap-4 border-t border-slate-100 pt-4 sm:grid-cols-3">
                <p className="text-xs text-slate-500 sm:col-span-3">Nota crédito del proveedor (si ya la tienes). Reversa en proporción las retenciones y baja el saldo de su factura; si ya la pagaste, queda como saldo a favor. Si aún no llega, déjala en blanco y regístrala después desde la devolución.</p>
                <Field label="Factura que acredita">
                  <select name="billId" className={input} defaultValue={bills.some((b) => b.id === billId) ? billId : bills.length === 1 ? bills[0].id : ""}>
                    {bills.length > 1 && <option value="">Elige la factura</option>}
                    {bills.map((b) => <option key={b.id} value={b.id}>{b.number}{b.supplierRef ? ` (${b.supplierRef})` : ""} · {money(b.total)}</option>)}
                  </select>
                </Field>
                <Field label="N.º de la nota crédito del proveedor"><input name="supplierRef" maxLength={60} placeholder="NC-123" className={input} /></Field>
                <Field label="Fecha de la nota"><input name="creditDate" type="date" max={today()} defaultValue={today()} className={input} /></Field>
              </div>
            )}
          </Card>
          <div className="flex justify-end gap-2">
            <Link href={`/purchasing/orders/${po.id}`} className={btn.secondary}>Cancelar</Link>
            <SubmitButton className={btn.primary} pendingText="Registrando…">Registrar devolución</SubmitButton>
          </div>
        </ActionForm>
      )}
    </>
  );
}
