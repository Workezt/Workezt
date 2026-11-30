import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { dateTime, money } from "@/lib/ui/format";
import { PAY_LABEL, PAY_METHODS } from "@/lib/apps/pos";
import { refund } from "../../actions";

export default async function PosReceipt({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("pos", "pos.read");
  const { id } = await params;
  const o = await ctx.db.posOrder.findUnique({ where: { id }, include: { lines: true, payments: true, session: { include: { register: true } } } });
  if (!o) notFound();
  const [original, refundOrder] = await Promise.all([
    o.refundOfId ? ctx.db.posOrder.findUnique({ where: { id: o.refundOfId }, select: { id: true, number: true } }) : null,
    o.status === "refunded" ? ctx.db.posOrder.findFirst({ where: { refundOfId: o.id }, select: { id: true, number: true } }) : null,
  ]);
  const cur = ctx.org.currency;
  const canRefund = ctx.can("pos.manage") && o.status === "paid" && Number(o.total) > 0;

  return (
    <>
      <PageHeader
        title={`${o.refundOfId ? "Devolución" : "Venta"} ${o.number}`}
        crumbs={[{ label: "Punto de venta", href: "/pos" }, { label: "Ventas", href: "/pos/orders" }, { label: o.number }]}
        actions={<span className="text-xs text-slate-400">Imprime el recibo con Ctrl/⌘ + P</span>}
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <section className="mx-auto w-full max-w-md rounded-2xl border border-dashed border-slate-300 bg-white p-6 font-mono text-sm">
          <p className="text-center text-base font-bold">{ctx.org.name}</p>
          <p className="text-center text-xs text-slate-500">{o.session.register.name} · {dateTime(o.createdAt)}</p>
          <p className="mt-1 text-center text-xs">{o.number} · {o.customerName}</p>
          {o.status === "refunded" && <p className="mt-2 text-center"><Badge tone="rose">Devuelta{refundOrder ? ` (${refundOrder.number})` : ""}</Badge></p>}
          {original && <p className="mt-2 text-center text-xs">Devolución de <Link href={`/pos/orders/${original.id}`} className="underline">{original.number}</Link></p>}
          <hr className="my-3 border-dashed" />
          {o.lines.map((l) => (
            <div key={l.id} className="mb-1.5">
              <div className="flex justify-between gap-2"><span>{l.description}</span><span>{money(l.total, cur)}</span></div>
              <p className="text-xs text-slate-500">{Number(l.quantity).toLocaleString("es-CO")} × {money(l.unitPrice, cur)}{Number(l.discountPct) ? ` −${Number(l.discountPct)}%` : ""}{Number(l.taxRate) ? ` · IVA ${Number(l.taxRate)}%` : ""}</p>
            </div>
          ))}
          <hr className="my-3 border-dashed" />
          <div className="flex justify-between"><span>Subtotal</span><span>{money(o.subtotal, cur)}</span></div>
          <div className="flex justify-between"><span>IVA</span><span>{money(o.tax, cur)}</span></div>
          <div className="flex justify-between text-base font-bold"><span>Total</span><span>{money(o.total, cur)}</span></div>
          <hr className="my-3 border-dashed" />
          {o.payments.map((p) => <div key={p.id} className="flex justify-between text-xs"><span>{PAY_LABEL[p.method] ?? p.method}</span><span>{money(p.amount, cur)}</span></div>)}
          <p className="mt-4 text-center text-xs text-slate-400">Gracias por su compra</p>
        </section>
        {canRefund && (
          <Card title="Devolución">
            <p className="mb-3 text-sm text-slate-500">Devuelve toda la venta: reingresa el inventario y saca el dinero del turno abierto de {o.session.register.name}.</p>
            <ActionForm action={refund} className="space-y-3">
              <input type="hidden" name="orderId" value={o.id} />
              <Field label="Se devuelve en"><select name="method" className={input}>{PAY_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></Field>
              <SubmitButton className={btn.danger} pendingText="Registrando…">Registrar devolución</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
