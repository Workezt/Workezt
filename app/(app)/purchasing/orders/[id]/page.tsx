import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { plain } from "@/lib/core/entities";
import { WorkflowBar } from "@/components/workflow-bar";
import { ActivityTimeline } from "@/components/activity";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { TRANSFER_STATUS } from "@/lib/ui/stock-labels";
import { RECEIPT_STATUS, BILL_STATUS } from "@/lib/ui/purchase-labels";
import { pctOver, priceComparison } from "@/lib/apps/supplier-prices";
import { pendingToBill } from "@/lib/apps/purchasing";
import { poAction } from "../../actions";

export default async function PurchaseOrderDetail({ params }: PageProps<"/purchasing/orders/[id]">) {
  const ctx = await requireModule("purchasing", "purchasing.read");
  const { id } = await params;
  const po = await ctx.db.purchaseOrder.findUnique({ where: { id }, include: { supplier: true, lines: true } });
  if (!po) notFound();
  const [wh, receipts, bills, approvals, req] = await Promise.all([
    ctx.db.warehouse.findUnique({ where: { id: po.warehouseId } }),
    ctx.db.transfer.findMany({ where: { sourceType: { in: ["purchase_order", "purchase_return"] }, sourceId: po.id }, orderBy: { createdAt: "asc" } }),
    ctx.hasModule("invoicing") && ctx.can("invoicing.read") ? ctx.db.bill.findMany({ where: { purchaseOrderId: po.id } }) : [],
    ctx.db.approval.findMany({ where: { entityType: "purchase_order", entityId: po.id }, orderBy: { createdAt: "desc" } }),
    po.requisitionId ? ctx.db.requisition.findUnique({ where: { id: po.requisitionId } }) : null,
  ]);
  const canWrite = ctx.can("purchasing.write");
  // Rol sin costos: ve qué se pidió, recibió y facturó, pero no precios ni totales
  const hideCost = ctx.restricted("deny:costs");
  const toBill = await pendingToBill(ctx, po.lines);
  const goods = new Set((await ctx.db.product.findMany({ where: { id: { in: po.lines.map((l) => l.productId ?? "") }, kind: "GOODS" }, select: { id: true } })).map((p) => p.id));
  const received = po.lines.filter((l) => l.productId && Number(l.receivedQty) > 0);
  const confirmed = ["purchase", "received"].includes(po.status);
  // Comparación de precios: último y mejor precio de los últimos 12 meses (sin contar esta orden)
  const cmp = hideCost ? (new Map() as Awaited<ReturnType<typeof priceComparison>>) : await priceComparison(ctx, po.lines.map((l) => l.productId ?? ""), po.id);
  const over = po.lines.flatMap((l) => {
    const best = l.productId ? cmp.get(l.productId)?.best : null;
    const extra = best ? (Number(l.unitPrice) - best.price) * Number(l.quantity) : 0;
    return best && pctOver(Number(l.unitPrice), best.price) >= 1 ? [{ l, best, extra }] : [];
  });
  const extraTotal = over.reduce((s, x) => s + x.extra, 0);
  return (
    <>
      <PageHeader title={`${confirmed ? "Orden de compra" : "Solicitud de cotización"} ${po.number}`} crumbs={[{ label: "Órdenes de compra", href: "/purchasing/orders" }, { label: po.number }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">{po.supplier.name} · recibir en {wh?.name} · llegada {date(po.expectedAt)}
          <Badge tone={RECEIPT_STATUS[po.receiptStatus].tone}>{RECEIPT_STATUS[po.receiptStatus].label}</Badge>
          <Badge tone={BILL_STATUS[po.billStatus].tone}>{BILL_STATUS[po.billStatus].label}</Badge></span>}
        actions={<>
          {canWrite && !hideCost && ["draft", "sent"].includes(po.status) && <Link href={`/purchasing/orders/${po.id}/edit`} className={btn.secondary}>Editar</Link>}
          <a href={`/print/purchase-orders/${po.id}`} target="_blank" rel="noopener" className={btn.secondary}>Imprimir o PDF</a>
        </>} />
      <div className="mb-6"><WorkflowBar ctx={ctx} entityType="purchase_order" entity={plain(po)} /></div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {over.length > 0 && (
            <div role="status" className="rounded-2xl border border-amber-300 bg-amber-50 px-5 py-3 text-sm text-amber-950">
              <p className="font-semibold">Estás pagando {money(extraTotal, po.currency)} más que el mejor precio de los últimos 12 meses</p>
              <p className="mt-0.5">{over.length === 1 ? "En 1 producto" : `En ${over.length} productos`}: {over.slice(0, 3).map((x) => `${x.l.description} (+${x.best ? pctOver(Number(x.l.unitPrice), x.best.price).toLocaleString("es-CO") : 0} % frente a ${x.best.supplier})`).join(" · ")}{over.length > 3 ? "…" : ""}</p>
            </div>
          )}
          <Card title="Productos" padded={false}>
            <Table head={["Descripción", "Cantidad", "Recibido", "Facturado", ...(hideCost ? [] : ["Precio", "Precio de referencia (12 meses)"]), "IVA", ...(hideCost ? [] : ["Subtotal"])]}>
              {po.lines.map((l) => {
                const c = l.productId ? cmp.get(l.productId) : undefined;
                const diff = c?.best ? pctOver(Number(l.unitPrice), c.best.price) : 0;
                return (
                  <tr key={l.id}>
                    <td className={td}>{l.description}</td><td className={td}>{num(l.quantity)}</td>
                    <td className={`${td} ${Number(l.receivedQty) >= Number(l.quantity) ? "text-emerald-700" : ""}`}>{num(l.receivedQty)}</td>
                    <td className={td}>{num(l.billedQty)}</td>
                    {!hideCost && <td className={td}>{money(l.unitPrice, po.currency)}</td>}
                    {!hideCost && <td className={`${td} text-xs leading-5`}>
                      {!l.productId ? <span className="text-stone-400">—</span> : !c?.best ? <span className="text-stone-500">Primera compra de este producto</span> : (
                        <>
                          <span className={diff >= 1 ? "font-semibold text-rose-700" : diff <= -1 ? "font-semibold text-emerald-700" : "font-semibold text-stone-700"}>
                            {diff >= 1 ? `+${diff.toLocaleString("es-CO")} % más caro` : diff <= -1 ? `${Math.abs(diff).toLocaleString("es-CO")} % más barato` : "Igual al mejor precio"}
                          </span>
                          <span className="block text-stone-600">Mejor: {money(c.best.price, po.currency)} · {c.best.supplier} · {date(c.best.at)}</span>
                          {c.last && c.last.number !== c.best.number && <span className="block text-stone-500">Última: {money(c.last.price, po.currency)} · {c.last.supplier} · {date(c.last.at)}</span>}
                        </>
                      )}
                    </td>}
                    <td className={td}>{num(l.taxRate)}%</td>{!hideCost && <td className={td}>{money(l.total, po.currency)}</td>}
                  </tr>
                );
              })}
            </Table>
            {!hideCost && <div className="ml-auto max-w-xs space-y-1 p-5 text-sm">
              <div className="flex justify-between"><span className="text-slate-500">Subtotal</span>{money(po.subtotal, po.currency)}</div>
              <div className="flex justify-between"><span className="text-slate-500">Impuestos</span>{money(po.tax, po.currency)}</div>
              <div className="flex justify-between border-t pt-1 text-base font-semibold"><span>Total</span>{money(po.total, po.currency)}</div>
            </div>}
          </Card>
          {po.notes && <Card title="Notas"><p className="whitespace-pre-wrap text-sm">{po.notes}</p></Card>}
          {approvals.length > 0 && (
            <Card title="Aprobaciones">
              {approvals.map((a) => <p key={a.id} className="text-sm">{a.reason} · <Badge tone={a.status === "APPROVED" ? "emerald" : a.status === "REJECTED" ? "rose" : "amber"}>{a.status === "APPROVED" ? "Aprobada" : a.status === "REJECTED" ? "Rechazada" : "Pendiente"}</Badge>{a.comment ? ` · ${a.comment}` : ""}</p>)}
            </Card>
          )}
          {confirmed && (
            <Card title="Recepciones y facturación">
              <div className="space-y-2 text-sm">
                {receipts.map((t) => <p key={t.id}><Link href={`/inventory/transfers/${t.id}`} className="font-mono text-xs font-semibold text-[var(--ork-violet)] underline">{t.number}</Link> <Badge tone={TRANSFER_STATUS[t.status].tone}>{TRANSFER_STATUS[t.status].label}</Badge>{t.sourceType === "purchase_return" && " devolución al proveedor"}</p>)}
                {bills.map((b) => <p key={b.id}>Factura de proveedor <b>{b.number}</b>{!hideCost && <> · {money(b.total, po.currency)} · saldo {money(b.balance, po.currency)}</>}</p>)}
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                {po.status === "purchase" && po.receiptStatus !== "full" && goods.size > 0 && canWrite && !receipts.some((t) => !["done", "canceled"].includes(t.status)) && (
                  <ActionForm action={poAction}><input type="hidden" name="id" value={po.id} /><input type="hidden" name="op" value="receipt" /><SubmitButton className={btn.secondary}>Generar recepción</SubmitButton></ActionForm>
                )}
                {ctx.hasModule("invoicing") && ctx.can("invoicing.write") && toBill > 0 && (
                  <ActionForm action={poAction} className="flex items-center gap-2"><input type="hidden" name="id" value={po.id} /><input type="hidden" name="op" value="bill" />
                    <input name="supplierRef" placeholder="N.º factura del proveedor" className="rounded-full border border-slate-300 px-3 py-1.5 text-sm" />
                    <SubmitButton className={btn.primary}>Registrar factura de proveedor</SubmitButton></ActionForm>
                )}
              </div>
              {canWrite && received.length > 0 && (
                <details className="mt-4 border-t border-slate-100 pt-3">
                  <summary className="cursor-pointer text-sm font-medium">Devolver al proveedor</summary>
                  <ActionForm action={poAction} className="mt-3 space-y-3">
                    <input type="hidden" name="id" value={po.id} /><input type="hidden" name="op" value="return" />
                    {received.map((l) => (
                      <label key={l.id} className="flex items-center justify-between gap-3 text-sm">
                        <span>{l.description}<span className="block text-xs text-slate-500">Recibidas {num(l.receivedQty)}</span></span>
                        <input name={`qty:${l.id}`} type="number" min="0" max={Number(l.receivedQty)} step="any" defaultValue={0} className={`${input} !w-28 shrink-0`} />
                      </label>
                    ))}
                    <Field label="Motivo *"><input name="reason" required placeholder="Llegó dañado, referencia equivocada…" className={input} /></Field>
                    <SubmitButton className={btn.secondary} pendingText="Devolviendo…">Registrar devolución</SubmitButton>
                  </ActionForm>
                </details>
              )}
              {canWrite && po.status === "purchase" && (goods.size > 0 || po.billStatus === "none") && (
                <details className="mt-3 border-t border-slate-100 pt-3">
                  <summary className="cursor-pointer text-sm font-medium">{received.length || po.billStatus !== "none" ? "Cerrar lo pendiente" : "Cancelar la orden"}</summary>
                  <ActionForm action={poAction} className="mt-3 space-y-3">
                    <input type="hidden" name="id" value={po.id} /><input type="hidden" name="op" value="close" />
                    <p className="text-sm text-slate-600">{received.length || po.billStatus !== "none" ? "La orden queda por lo que sí llegó y se anula la recepción pendiente." : "Se anula la orden y su recepción. Si vino de una requisición, vuelve a quedar aprobada para comprarla de nuevo."}</p>
                    <Field label="Motivo *"><input name="reason" required placeholder="El proveedor no tiene existencias…" className={input} /></Field>
                    <SubmitButton className={btn.danger} pendingText="Cerrando…">{received.length || po.billStatus !== "none" ? "Cerrar orden" : "Cancelar orden"}</SubmitButton>
                  </ActionForm>
                </details>
              )}
            </Card>
          )}
          {req && <p className="text-sm text-slate-500">Origen: <Link href={`/purchasing/requisitions/${req.id}`} className="text-[var(--ork-violet)] underline">Requisición {req.number}</Link></p>}
        </div>
        <ActivityTimeline ctx={ctx} entityType="purchase_order" entityId={po.id} canWrite={canWrite} />
      </div>
    </>
  );
}
