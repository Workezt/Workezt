import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { deleteSupplierPriceAction, saveSupplierPriceAction } from "../actions";

import type { SupplierPriceRow as Row } from "@/lib/apps/supplier-prices";

const field = "w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm outline-none focus:border-[var(--ork-violet)]";

/** Lista de precios de compra por proveedor: precio pactado, compra mínima y días de entrega. */
export function SupplierPricesCard({ productId, unit, rows, suppliers, defaultSupplierId, canWrite }: {
  productId: string; unit: string; rows: Row[]; suppliers: { id: string; name: string }[]; defaultSupplierId: string | null; canWrite: boolean;
}) {
  const best = rows.find((r) => !r.expired)?.price;
  return (
    <section className="rounded-2xl border border-[var(--ork-rule)] bg-white p-6">
      <h2 className="text-sm font-semibold uppercase tracking-[0.12em] text-stone-700">Proveedores y precios de compra</h2>
      <p className="mt-1 text-sm text-stone-500">Al hacer una orden de compra se usa el precio del proveedor elegido y se calcula la llegada con sus días de entrega. Se actualiza solo cada vez que confirmas una compra.</p>
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-stone-500">Todavía no hay precios de proveedores para este producto.{canWrite ? " Agrega el primero abajo o confirma una orden de compra." : ""}</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[620px] text-sm">
            <thead><tr className="text-left text-[13px] font-semibold"><th className="py-1.5">Proveedor</th><th className="text-right">Precio / {unit}</th><th className="text-right">Compra mínima</th><th className="text-right">Entrega</th><th className="pl-4">Actualizado</th>{canWrite && <th />}</tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id} className="border-t border-stone-100">
                <td className="py-2">
                  <Link href={`/purchasing/suppliers/${r.supplierId}`} className="font-medium hover:underline">{r.supplier}</Link>
                  {r.supplierId === defaultSupplierId && <span className="ml-2 rounded-full bg-[var(--ork-violet)]/10 px-2 py-0.5 text-[11px] text-[var(--ork-violet)]">Por defecto</span>}
                  {r.expired && <span className="ml-2 rounded-full bg-stone-100 px-2 py-0.5 text-[11px] text-stone-500">{r.validUntil ? "Vencido" : "Archivado"}</span>}
                  {rows.length > 1 && !r.expired && r.price === best && <span className="ml-2 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">Más barato</span>}
                </td>
                <td className="text-right font-medium tabular-nums">{money(r.price)}</td>
                <td className="text-right tabular-nums text-stone-600">{r.minQty > 0 ? `${num(r.minQty)} ${unit}` : "—"}</td>
                <td className="text-right tabular-nums text-stone-600">{r.leadDays > 0 ? `${r.leadDays} día${r.leadDays === 1 ? "" : "s"}` : "—"}</td>
                <td className="pl-4 text-stone-500">{date(r.updatedAt)}{r.fromHistory && <span className="block text-[11px]">Última compra</span>}{r.validUntil && <span className="block text-[11px]">Vigente hasta {date(r.validUntil)}</span>}</td>
                {canWrite && <td className="pl-2 text-right">{!r.fromHistory && <form action={deleteSupplierPriceAction}><input type="hidden" name="id" value={r.id} /><button className="text-xs text-stone-500 hover:text-rose-600" aria-label={`Quitar precio de ${r.supplier}`}>Quitar</button></form>}</td>}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {canWrite && (suppliers.length === 0 ? (
        <p className="mt-4 text-sm text-stone-500">Para agregar precios primero crea un proveedor en <Link href="/purchasing/suppliers" className="text-[var(--ork-violet)] underline">Proveedores</Link>.</p>
      ) : (
        <ActionForm action={saveSupplierPriceAction} className="mt-5 grid items-end gap-2 border-t border-stone-100 pt-4 sm:grid-cols-[minmax(0,1.5fr)_1fr_1fr_1fr_1fr_auto]">
          <input type="hidden" name="productId" value={productId} />
          <label className="text-xs text-stone-600">Proveedor
            <select name="supplierId" required defaultValue="" className={field}><option value="" disabled>Elige…</option>{suppliers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          </label>
          <label className="text-xs text-stone-600">Precio por {unit}<input name="price" type="number" min="0" step="any" required className={`${field} text-right`} /></label>
          <label className="text-xs text-stone-600">Compra mínima<input name="minQty" type="number" min="0" step="any" placeholder="0" className={`${field} text-right`} /></label>
          <label className="text-xs text-stone-600">Días de entrega<input name="leadDays" type="number" min="0" max="365" step="1" placeholder="0" className={`${field} text-right`} /></label>
          <label className="text-xs text-stone-600">Vigente hasta<input name="validUntil" type="date" className={field} /></label>
          <SubmitButton className={btn.primary} pendingText="…">Guardar precio</SubmitButton>
          <p className="text-xs text-stone-500 sm:col-span-6">Si el proveedor ya tiene precio, se reemplaza. Un precio vencido no se sugiere en compras; al confirmar una compra nueva queda vigente otra vez.</p>
        </ActionForm>
      ))}
    </section>
  );
}
