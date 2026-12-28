import { packOf, packText } from "@/lib/apps/units";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { date, money, num } from "@/lib/ui/format";
import { PrintButton } from "../../production-runs/print-button";

export const metadata = { title: "Orden de compra" };

/** Documento para el proveedor: solicitud de cotización (sin precios) o la orden confirmada con valores. */
export default async function PrintPurchaseOrder({ params }: PageProps<"/print/purchase-orders/[id]">) {
  const ctx = await requireModule("purchasing", "purchasing.read");
  const { id } = await params;
  const po = await ctx.db.purchaseOrder.findUnique({ where: { id }, include: { lines: true, supplier: true } });
  if (!po) notFound();
  const [people, wh, products, term] = await Promise.all([
    orgPeople(ctx),
    ctx.db.warehouse.findUnique({ where: { id: po.warehouseId } }),
    ctx.db.product.findMany({ where: { id: { in: po.lines.map((l) => l.productId ?? "") } }, select: { id: true, sku: true, unit: true, purchaseUnit: true, purchaseFactor: true } }),
    (po.paymentTermId ?? po.supplier.paymentTermId) ? ctx.db.paymentTerm.findUnique({ where: { id: (po.paymentTermId ?? po.supplier.paymentTermId)! }, select: { name: true } }) : null,
  ]);
  const hasDiscount = po.lines.some((l) => Number(l.discountPct) > 0);
  const prod = new Map(products.map((p) => [p.id, p]));
  const order = ["purchase", "received"].includes(po.status);
  // Rol sin costos: imprime cantidades sin valores
  const prices = order && !ctx.restricted("deny:costs");
  const title = po.status === "canceled" ? "Orden cancelada" : order ? "Orden de compra" : "Solicitud de cotización";
  const th = "border border-stone-400 px-2 py-1.5 text-left font-semibold";
  const tc = "border border-stone-300 px-2 py-1.5 align-top";
  const right = `${tc} text-right tabular-nums`;
  const kv = (k: string, v: React.ReactNode) => <div><dt className="text-stone-500">{k}</dt><dd className="font-medium">{v || "—"}</dd></div>;
  return (
    <main className="mx-auto max-w-[900px] bg-white p-8 text-xs text-stone-900 print:p-0">
      <header className="mb-5 flex items-end justify-between border-b-2 border-stone-800 pb-2">
        <div>
          <p className="text-xs uppercase tracking-widest text-stone-500">{ctx.org.name}</p>
          <h1 className="font-display text-3xl leading-none">{title} {po.number}</h1>
          <p className="mt-1">{date(po.confirmedAt ?? po.createdAt)}</p>
        </div>
        <PrintButton />
      </header>
      <dl className="mb-6 grid grid-cols-3 gap-x-6 gap-y-3">
        {kv("Proveedor", <>{po.supplier.name}{po.supplier.taxId && <span className="block font-normal">NIT {po.supplier.taxId}</span>}</>)}
        {kv("Entregar en", po.deliveryAddress ? <>{po.deliveryAddress}<span className="block font-normal">Bodega {wh?.name}</span></> : <>{wh?.name}{wh?.address && <span className="block font-normal">{wh.address}</span>}</>)}
        {kv("Fecha de entrega", po.expectedAt ? date(po.expectedAt) : "")}
        {kv("Plazo de pago", term?.name ?? "")}
        {kv("Moneda", po.currency === "COP" ? "Pesos colombianos (COP)" : <>{po.currency}{po.exchangeRate && <span className="block font-normal">TRM {Number(po.exchangeRate).toLocaleString("es-CO")}</span>}</>)}
      </dl>
      <div className="overflow-x-auto"><table className="w-full border-collapse">
        <thead className="bg-stone-100"><tr>{["#", "Referencia", "Descripción", "Cantidad", "Precio unitario", ...(hasDiscount ? ["Desc."] : []), "IVA", "Subtotal"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
        <tbody>
          {po.lines.map((l, i) => {
            const p = l.productId ? prod.get(l.productId) : undefined;
            return (
              <tr key={l.id} className="break-inside-avoid">
                <td className={tc}>{i + 1}</td><td className={`${tc} font-mono`}>{p?.sku ?? "—"}</td><td className={tc}>{l.description}</td>
                <td className={right}>{num(l.quantity)} {p?.unit}{p && packText(Number(l.quantity), p.unit, packOf(p)) && <span className="block text-xs text-stone-500">{packText(Number(l.quantity), p.unit, packOf(p))}</span>}</td>
                <td className={right}>{prices ? money(l.unitPrice, po.currency) : ""}</td>
                {hasDiscount && <td className={right}>{prices && Number(l.discountPct) > 0 ? `${num(l.discountPct)} %` : ""}</td>}
                <td className={right}>{order ? `${num(l.taxRate)} %` : ""}</td><td className={right}>{prices ? money(l.total, po.currency) : ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table></div>
      {prices && (
        <dl className="ml-auto mt-4 max-w-64 space-y-1 text-sm">
          {([["Subtotal", po.subtotal], ["Impuestos", po.tax], ["Total", po.total]] as const).map(([k, v]) => <div key={k} className={`flex justify-between ${k === "Total" ? "border-t border-stone-400 pt-1 font-semibold" : ""}`}><dt>{k}</dt><dd className="tabular-nums">{money(v, po.currency)}</dd></div>)}
        </dl>
      )}
      {!order && po.status !== "canceled" && <p className="mt-4">Por favor indica precio, IVA y fecha de entrega de cada producto.</p>}
      {po.terms && <section className="mt-5"><h2 className="text-stone-500">Condiciones</h2><p className="mt-1 whitespace-pre-line">{po.terms}</p></section>}
      {po.notes && <section className="mt-5"><h2 className="text-stone-500">Notas</h2><p className="mt-1 whitespace-pre-line">{po.notes}</p></section>}
      <footer className="mt-16 grid grid-cols-2 gap-16">
        <div className="border-t border-stone-500 pt-1">Solicita: {people.find((p) => p.id === po.ownerId)?.name}</div>
        <div className="border-t border-stone-500 pt-1">Acepta el proveedor</div>
      </footer>
    </main>
  );
}
