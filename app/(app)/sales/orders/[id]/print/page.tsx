import { PaymentPlanTable } from "@/components/payment-plan";
import { readLines } from "@/lib/ui/payment-plan";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { canSeeOwned } from "@/lib/core/scope";
import { prisma } from "@/lib/core/prisma";
import { date, money, num } from "@/lib/ui/format";

export const metadata = { title: "Vista previa" };

/** Documento imprimible del pedido de venta con la marca de la organización. */
export default async function SalesOrderPrint({ params }: PageProps<"/sales/orders/[id]/print">) {
  const ctx = await requireModule("sales", "sales.quotes.read");
  const { id } = await params;
  const so = await ctx.db.salesOrder.findUnique({ where: { id }, include: { customer: true, lines: { orderBy: { position: "asc" } } } });
  if (!so || !canSeeOwned(ctx, "sales", so.ownerId)) notFound();
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { name: true, legalName: true, taxId: true } });
  const [term, quote] = await Promise.all([
    so.paymentTermId ? ctx.db.paymentTerm.findUnique({ where: { id: so.paymentTermId } }) : null,
    so.quoteId ? ctx.db.quote.findUnique({ where: { id: so.quoteId }, select: { number: true } }) : null,
  ]);
  const brand = ctx.org.branding.primaryColor ?? "#32125e";
  return (
    <div className="mx-auto max-w-3xl bg-white p-10 text-[13px] text-stone-900 shadow-sm print:p-0 print:shadow-none">
      <div className="flex items-start justify-between border-b-4 pb-5" style={{ borderColor: brand }}>
        <div>
          <p className="font-display text-3xl uppercase tracking-tight" style={{ color: brand }}>{ctx.org.branding.displayName ?? org.name}</p>
          <p className="text-stone-600">{org.legalName ?? org.name}{org.taxId ? ` · NIT ${org.taxId}` : ""}</p>
        </div>
        <div className="text-right">
          <p className="font-display text-2xl uppercase">Pedido de venta</p>
          {so.status === "to_approve" && <p className="font-semibold text-amber-700">Por aprobar</p>}
          <p className="font-semibold">{so.number}</p>
          <p className="text-stone-600">Fecha {date(so.createdAt)}</p>
          {so.commitmentAt && <p className="text-stone-600">Entrega comprometida {date(so.commitmentAt)}</p>}
          {quote && <p className="text-stone-600">Cotización {quote.number}</p>}
          {so.customerPoRef && <p className="text-stone-600">OC del cliente {so.customerPoRef}</p>}
        </div>
      </div>
      <div className="my-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">Cliente</p>
        <p className="text-base font-semibold">{so.customer.name}</p>
        <p className="text-stone-600">{[so.customer.taxId && `NIT ${so.customer.taxId}`, so.customer.city, so.customer.email, so.customer.phone].filter(Boolean).join(" · ")}</p>
      </div>
      <table className="w-full">
        <thead><tr className="border-b-2 border-stone-300 text-left"><th className="py-2">Descripción</th><th className="py-2 text-right">Cant.</th><th className="py-2 text-right">Precio</th><th className="py-2 text-right">Desc.</th><th className="py-2 text-right">IVA</th><th className="py-2 text-right">Subtotal</th></tr></thead>
        <tbody>
          {so.lines.map((l) => l.kind === "DISCOUNT" ? (
            <tr key={l.id} className="border-b border-stone-100"><td colSpan={5} className="py-2 pr-2">{l.description}</td><td className="py-2 text-right">{money(l.total, so.currency)}</td></tr>
          ) : l.kind === "PRODUCT" ? (
            <tr key={l.id} className="border-b border-stone-100"><td className="py-2 pr-2">{l.description}</td><td className="py-2 text-right">{num(l.quantity)}</td><td className="py-2 text-right">{money(l.unitPrice, so.currency)}</td><td className="py-2 text-right">{Number(l.discountPct) ? `${num(l.discountPct)} %` : ""}</td><td className="py-2 text-right">{num(l.taxRate)} %</td><td className="py-2 text-right">{money(l.total, so.currency)}</td></tr>
          ) : <tr key={l.id}><td colSpan={6} className={`py-2 ${l.kind === "SECTION" ? "pt-4 font-semibold" : "italic text-stone-600"}`}>{l.description}</td></tr>)}
        </tbody>
      </table>
      <div className="ml-auto mt-4 w-64 space-y-1">
        {Number(so.globalDiscountPct) > 0 && <div className="flex justify-between text-stone-600"><span>Descuento global</span><span>{num(so.globalDiscountPct)} % (incluido)</span></div>}
        <div className="flex justify-between"><span>Subtotal</span><span>{money(so.subtotal, so.currency)}</span></div>
        <div className="flex justify-between"><span>IVA{so.taxExempt ? " (exento)" : ""}</span><span>{money(so.tax, so.currency)}</span></div>
        <div className="flex justify-between border-t-2 pt-1 text-base font-bold" style={{ borderColor: brand }}><span>Total</span><span>{money(so.total, so.currency)}</span></div>
      </div>
      {(so.deliveryPlace || so.deliveryTime) && (
        <div className="mt-6 text-stone-600">
          {so.deliveryPlace && <p><b>Lugar de entrega:</b> {so.deliveryPlace}</p>}
          {so.deliveryTime && <p><b>Tiempo de entrega:</b> {so.deliveryTime}</p>}
        </div>
      )}
      {(term || so.paymentMethod) && (
        <div className="mt-8 border-t border-stone-200 pt-4 text-stone-600">
          {so.paymentMethod && <p><b>Método de pago:</b> {so.paymentMethod}</p>}
          {term && (
            <div className="mt-2">
              <p><b>Plan de pagos:</b> {term.name}</p>
              <div className="mt-2 max-w-xl"><PaymentPlanTable lines={readLines(term.lines)} total={Number(so.total)} currency={so.currency} compact /></div>
            </div>
          )}
        </div>
      )}
      <p className="mt-10 text-center text-[11px] text-stone-400 print:fixed print:bottom-4 print:left-0 print:right-0">Documento generado con Workezt</p>
    </div>
  );
}
