import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { dateTime, money } from "@/lib/ui/format";
import { canSeeSession, PAY_LABEL, PAY_METHODS } from "@/lib/apps/pos";
import { refund } from "../../actions";

export async function generateMetadata({ params }: PageProps<"/pos/orders/[id]">) {
  const ctx = await requireModule("pos", "pos.read");
  const o = await ctx.db.posOrder.findUnique({ where: { id: (await params).id }, select: { number: true, session: { select: { openedById: true } } } });
  return { title: o && canSeeSession(ctx, o.session) ? `Venta ${o.number}` : "Venta" };
}

export default async function PosReceipt({ params }: PageProps<"/pos/orders/[id]">) {
  const ctx = await requireModule("pos", "pos.read");
  const { id } = await params;
  const o = await ctx.db.posOrder.findUnique({ where: { id }, include: { lines: true, payments: true, session: { include: { register: true } } } });
  if (!o || !canSeeSession(ctx, o.session)) notFound();
  const [original, refunds, cashier] = await Promise.all([
    o.refundOfId ? ctx.db.posOrder.findUnique({ where: { id: o.refundOfId }, select: { id: true, number: true } }) : null,
    ctx.db.posOrder.findMany({ where: { refundOfId: o.id }, select: { id: true, number: true, total: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    o.createdById ? ctx.db.membership.findFirst({ where: { userId: o.createdById }, select: { user: { select: { name: true } } } }) : null,
  ]);
  const cur = ctx.org.currency;
  const canRefund = ctx.can("pos.manage") && ["paid", "partial"].includes(o.status) && Number(o.total) > 0;
  const returnable = o.lines.filter((l) => l.productId && Number(l.quantity) - Number(l.refundedQty) > 0);

  return (
    <>
      <PageHeader
        title={`${o.refundOfId ? "Devolución" : "Venta"} ${o.number}`}
        crumbs={[{ label: "Punto de venta", href: "/pos" }, { label: "Ventas", href: "/pos/orders" }, { label: o.number }]}
        actions={<a href={`/print/pos/order/${o.id}?auto=1`} target="_blank" rel="noreferrer" className={btn.primary}>Imprimir tiquete</a>}
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_400px]">
        <section className="mx-auto w-full max-w-md rounded-2xl border border-dashed border-slate-300 bg-white p-6 font-mono text-sm">
          <p className="text-center text-base font-bold">{ctx.org.name}</p>
          {o.session.register.receiptHeader && <p className="whitespace-pre-line text-center text-xs text-slate-500">{o.session.register.receiptHeader}</p>}
          <p className="mt-1 text-center text-xs text-slate-500">{o.session.register.name} · <Link href={`/pos/session/${o.sessionId}`} className="underline">{o.session.number}</Link> · {dateTime(o.createdAt)}</p>
          <p className="mt-1 text-center text-xs">{o.number} · {o.customerId ? <Link href={`/crm/customers/${o.customerId}`} className="underline">{o.customerName}</Link> : o.customerName} · {cashier?.user.name ?? "—"}</p>
          {o.customerDoc && <p className="text-center text-xs text-slate-500">{o.customerDocType ?? "Doc."} {o.customerDoc}{o.customerEmail ? ` · ${o.customerEmail}` : ""}</p>}
          {o.stockPending && <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-center text-xs text-amber-800">Inventario pendiente: {o.stockError}. Reintenta desde el turno.</p>}
          {o.status === "refunded" && <p className="mt-2 text-center"><Badge tone="rose">Devuelta</Badge></p>}
          {o.status === "partial" && <p className="mt-2 text-center"><Badge tone="amber">Devuelta en parte</Badge></p>}
          {original && <p className="mt-2 text-center text-xs">Devolución de <Link href={`/pos/orders/${original.id}`} className="underline">{original.number}</Link></p>}
          <hr className="my-3 border-dashed" />
          {o.lines.map((l) => (
            <div key={l.id} className="mb-1.5">
              <div className="flex justify-between gap-2"><span>{l.description}</span><span>{money(l.total, cur)}</span></div>
              <p className="text-xs text-slate-500">{Number(l.quantity).toLocaleString("es-CO")} × {money(Number(l.unitPrice) * (1 + Number(l.taxRate) / 100), cur)}{Number(l.discountPct) ? ` −${Number(l.discountPct)}%` : ""}{Number(l.taxRate) ? ` · IVA ${Number(l.taxRate)}%` : ""}{Number(l.refundedQty) > 0 ? ` · devueltas ${Number(l.refundedQty)}` : ""}</p>
            </div>
          ))}
          <hr className="my-3 border-dashed" />
          <div className="flex justify-between"><span>Subtotal</span><span>{money(o.subtotal, cur)}</span></div>
          <div className="flex justify-between"><span>IVA</span><span>{money(o.tax, cur)}</span></div>
          <div className="flex justify-between text-base font-bold"><span>Total</span><span>{money(o.total, cur)}</span></div>
          <hr className="my-3 border-dashed" />
          {o.payments.map((p) => <div key={p.id} className="flex justify-between text-xs"><span>{PAY_LABEL[p.method] ?? p.method}{p.cardType ? ` ${p.cardType === "credit" ? "crédito" : "débito"}` : ""}{p.reference ? ` · aprob. ${p.reference}` : ""}</span><span>{money(p.amount, cur)}</span></div>)}
          {o.tendered && Number(o.tendered) - Number(o.total) > 0.5 && <><div className="flex justify-between text-xs"><span>Recibido</span><span>{money(o.tendered, cur)}</span></div><div className="flex justify-between text-xs"><span>Cambio</span><span>{money(Number(o.tendered) - Number(o.total), cur)}</span></div></>}
          {o.note && <p className="mt-3 text-xs">Nota: {o.note}</p>}
          <p className="mt-4 whitespace-pre-line text-center text-xs text-slate-400">{o.session.register.receiptFooter}</p>
        </section>
        <div className="space-y-6">
          {refunds.length > 0 && (
            <Card title="Devoluciones">
              <ul className="space-y-1 text-sm">{refunds.map((r) => <li key={r.id} className="flex justify-between"><Link href={`/pos/orders/${r.id}`} className="underline">{r.number}</Link><span className="tabular-nums text-rose-600">{money(r.total, cur)}</span></li>)}</ul>
            </Card>
          )}
          {canRefund && (
            <Card title="Devolución">
              <p className="mb-3 text-sm text-slate-500">Reingresa el inventario y saca el dinero del turno abierto de {o.session.register.name}.</p>
              <ActionForm action={refund} className="space-y-3">
                <input type="hidden" name="orderId" value={o.id} />
                <fieldset className="space-y-2 text-sm">
                  <label className="flex items-center gap-2"><input type="radio" name="mode" value="full" defaultChecked /> Todo lo que queda</label>
                  <label className="flex items-center gap-2"><input type="radio" name="mode" value="partial" /> Solo algunos productos:</label>
                  <div className="space-y-1.5 pl-6 pr-1">
                    {returnable.map((l) => {
                      const left = Number(l.quantity) - Number(l.refundedQty);
                      return (
                        <label key={l.id} className="flex items-center justify-between gap-2">
                          <span className="min-w-0 truncate">{l.description} <span className="text-xs text-slate-400">(máx. {left.toLocaleString("es-CO")})</span></span>
                          <input name={`qty_${l.id}`} type="number" min={0} max={left} step="any" defaultValue={0} className="w-16 shrink-0 rounded border border-slate-300 px-2 py-1 text-right" aria-label={`Cantidad a devolver de ${l.description}`} />
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
                <Field label="Se devuelve en"><select name="method" className={input}>{PAY_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></Field>
                <SubmitButton className={btn.danger} pendingText="Registrando…">Registrar devolución</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
