import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { crmOwnId } from "@/lib/apps/crm";
import { dateTime, money, num } from "@/lib/ui/format";
import { RETURN_CONDITION, RETURN_RESOLUTION, orderVisible, returnDetail } from "@/lib/apps/returns";
import { PrintButton } from "../../production-runs/print-button";

export const metadata = { title: "Comprobante de devolución" };

type Lot = { name: string; qty: number };

/** Comprobante de devolución para firmar al entregar o recibir: productos, lotes, bodega, documento y nota crédito. */
export default async function PrintReturn({ params }: PageProps<"/print/returns/[id]">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const { id } = await params;
  const d = await returnDetail(ctx, id);
  if (!d) notFound();
  const { ret, transfer, warehouse, so, po, notes, bills, products } = d;
  if (crmOwnId(ctx) && (ret.kind !== "CUSTOMER" || !(await orderVisible(ctx, ret.salesOrderId ?? "")))) notFound();
  const customer = ret.kind === "CUSTOMER";
  // Precios de compra: no los ve quien tiene «Ocultar costos»; en una devolución de cliente se muestra el precio de venta
  const showPrice = customer || !ctx.restricted("deny:costs");
  const partnerId = customer ? so?.customer.taxId : po?.supplier.taxId;
  const credit = customer ? notes.map((n) => n.number) : bills.filter((b) => b.type === "IN_REFUND").map((b) => `${b.number}${b.supplierRef ? ` (${b.supplierRef})` : ""}`);
  const th = "border border-stone-400 px-2 py-1.5 text-left font-semibold";
  const tc = "border border-stone-300 px-2 py-1.5 align-top";
  const value = ret.lines.reduce((s, l) => s + Number(l.quantity) * Number(l.unitPrice), 0);
  return (
    <main className="mx-auto max-w-[900px] bg-white p-8 text-xs text-stone-900 print:p-0">
      <header className="mb-5 flex items-end justify-between border-b-2 border-stone-800 pb-2">
        <div>
          <p className="text-xs uppercase tracking-widest text-stone-500">{ctx.org.name}</p>
          <h1 className="font-display text-3xl leading-none">Comprobante de devolución {ret.number}</h1>
          <p className="mt-1">{customer ? "Devolución de cliente" : "Devolución a proveedor"} · {dateTime(ret.createdAt)}{transfer ? ` · movimiento ${transfer.number}` : ""}</p>
        </div>
        <PrintButton />
      </header>
      <section className="mb-5 grid grid-cols-2 gap-6">
        <div>
          <p className="text-stone-500">{customer ? "Cliente" : "Proveedor"}</p>
          <p className="text-sm font-semibold">{ret.partnerName}</p>
          {partnerId && <p>NIT / documento: {partnerId}</p>}
          <p>{customer ? `Pedido ${so?.number ?? "—"}` : `Orden de compra ${po?.number ?? "—"}`}</p>
        </div>
        <div>
          <p className="text-stone-500">{customer ? "Entra a" : "Sale de"}</p>
          <p className="text-sm font-semibold">{warehouse ? `${warehouse.code} · ${warehouse.name}` : "—"}</p>
          {warehouse?.address && <p>{warehouse.address}</p>}
          <p>{customer ? RETURN_CONDITION[ret.condition] : RETURN_RESOLUTION[ret.resolution]}</p>
        </div>
      </section>
      <p className="mb-4">Motivo: {ret.reason}</p>
      <table className="w-full border-collapse">
        <thead className="bg-stone-100"><tr>{["#", "Referencia", "Producto", "Lotes o series", "Cantidad", ...(showPrice ? ["Precio unitario", "Valor"] : [])].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
        <tbody>{ret.lines.map((l, i) => {
          const p = products.get(l.productId);
          const lots = Array.isArray(l.lots) ? (l.lots as Lot[]) : [];
          return (
            <tr key={l.id} className="break-inside-avoid">
              <td className={tc}>{i + 1}</td><td className={`${tc} font-mono`}>{p?.sku}</td><td className={tc}>{p?.name ?? l.description}</td>
              <td className={`${tc} font-mono`}>{lots.length ? lots.map((x) => <span key={x.name} className="block">{x.name} <span className="font-sans text-stone-500">· {num(x.qty)}</span></span>) : "—"}</td>
              <td className={`${tc} text-right tabular-nums`}>{num(l.quantity)} {p?.unit}</td>
              {showPrice && <><td className={`${tc} text-right tabular-nums`}>{money(l.unitPrice)}</td><td className={`${tc} text-right tabular-nums`}>{money(Number(l.quantity) * Number(l.unitPrice))}</td></>}
            </tr>
          );
        })}</tbody>
        {showPrice && <tfoot><tr><td colSpan={6} className={`${tc} text-right font-semibold`}>Total sin IVA</td><td className={`${tc} text-right font-semibold tabular-nums`}>{money(value)}</td></tr></tfoot>}
      </table>
      <p className="mt-4">{credit.length ? `Nota crédito: ${credit.join(", ")}` : customer ? "Sin nota crédito asociada." : ret.resolution === "replacement" ? "El proveedor repone la mercancía." : "Nota crédito del proveedor pendiente."}</p>
      <footer className="mt-20 grid grid-cols-3 gap-10">{["Entrega", "Transporta", "Recibe"].map((x) => <div key={x} className="border-t border-stone-500 pt-1">{x}: nombre, firma y fecha</div>)}</footer>
    </main>
  );
}
