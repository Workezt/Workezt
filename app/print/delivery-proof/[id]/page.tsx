import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { canSeeTransfer } from "@/lib/apps/crm";
import { dateTime, num } from "@/lib/ui/format";
import { PrintButton } from "../../production-runs/print-button";

export const metadata = { title: "Comprobante de entrega" };

/** Comprobante de entrega firmado: qué se entregó, a quién, cuándo y su firma. */
export default async function PrintDeliveryProof({ params }: PageProps<"/print/delivery-proof/[id]">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const { id } = await params;
  const proof = await ctx.db.deliveryProof.findUnique({ where: { id } });
  if (!proof) notFound();
  const t = await ctx.db.transfer.findUnique({ where: { id: proof.transferId }, include: { lines: true } });
  if (!t || !(await canSeeTransfer(ctx, t.id))) notFound();
  const [products, so] = await Promise.all([
    ctx.db.product.findMany({ where: { id: { in: t.lines.map((l) => l.productId) } }, select: { id: true, sku: true, name: true, unit: true } }),
    t.sourceType === "sales_order" && t.sourceId ? ctx.db.salesOrder.findUnique({ where: { id: t.sourceId }, include: { customer: { select: { name: true, taxId: true } } } }) : null,
  ]);
  const prod = new Map(products.map((p) => [p.id, p]));
  const th = "border border-stone-400 px-2 py-1.5 text-left font-semibold";
  const tc = "border border-stone-300 px-2 py-1.5 align-top";
  return (
    <main className="mx-auto max-w-[900px] bg-white p-8 text-xs text-stone-900 print:p-0">
      <header className="mb-5 flex items-end justify-between border-b-2 border-stone-800 pb-2">
        <div>
          <p className="text-xs uppercase tracking-widest text-stone-500">{ctx.org.name}</p>
          <h1 className="font-display text-3xl leading-none">Comprobante de entrega {proof.number}</h1>
        </div>
        <PrintButton />
      </header>
      <section className="mb-5 grid grid-cols-2 gap-6">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-widest text-stone-500">Cliente</p>
          <p className="text-sm font-semibold">{so?.customer.name ?? t.partnerName ?? "—"}</p>
          {so?.customer.taxId && <p>NIT/CC {so.customer.taxId}</p>}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div><p className="text-[10px] font-semibold uppercase tracking-widest text-stone-500">Remisión</p><p className="font-mono text-sm">{t.number}</p></div>
          {so && <div><p className="text-[10px] font-semibold uppercase tracking-widest text-stone-500">Pedido</p><p className="font-mono text-sm">{so.number}</p></div>}
          <div><p className="text-[10px] font-semibold uppercase tracking-widest text-stone-500">Despachada</p><p>{t.doneAt ? dateTime(t.doneAt) : "—"}</p></div>
          <div><p className="text-[10px] font-semibold uppercase tracking-widest text-stone-500">Recibida</p><p>{dateTime(proof.deliveredAt)}</p></div>
        </div>
      </section>
      <table className="w-full border-collapse">
        <thead><tr className="bg-stone-100"><th className={th}>Código</th><th className={th}>Producto</th><th className={`${th} text-right`}>Cantidad</th><th className={th}>Unidad</th></tr></thead>
        <tbody>
          {/* Solo lo que de verdad salió: en una entrega parcial lo pendiente queda en otra remisión */}
          {t.lines.filter((l) => Number(l.doneQty) > 0).map((l) => {
            const p = prod.get(l.productId);
            return <tr key={l.id}><td className={`${tc} font-mono`}>{p?.sku}</td><td className={tc}>{p?.name}</td><td className={`${tc} text-right`}>{num(l.doneQty)}</td><td className={tc}>{p?.unit}</td></tr>;
          })}
        </tbody>
      </table>
      {proof.notes && <p className="mt-4"><span className="font-semibold">Observaciones:</span> {proof.notes}</p>}
      <footer className="mt-12 grid grid-cols-2 gap-10">
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element -- firma guardada como data URL */}
          <img src={proof.signatureData} alt={`Firma de ${proof.receivedByName}`} className="h-24 w-full object-contain object-left" />
          <div className="border-t border-stone-500 pt-1">
            <p className="font-semibold">{proof.receivedByName}</p>
            <p>{proof.receivedByDocument ? `Documento ${proof.receivedByDocument}` : "Recibí a satisfacción"}</p>
          </div>
        </div>
        <div className="self-end border-t border-stone-500 pt-1"><p className="font-semibold">Entrega</p><p>{ctx.org.name}</p></div>
      </footer>
    </main>
  );
}
