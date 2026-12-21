"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Field, input } from "@/components/ui-base";
import { poAction } from "../../actions";

export type BillLineDraft = { id: string; description: string; pending: number; poPrice: number; taxRate: number; basis: "recibidas" | "pedidas" };

const cop = (v: number) => v.toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 2 });

/**
 * Registrar la factura del proveedor desde la orden: número y fecha de su factura, y por línea lo que realmente
 * facturó (cantidad hasta lo recibido o pedido pendiente, y precio). Muestra la diferencia con el precio de la orden.
 */
export function BillFromPoForm({ poId, lines, today, trmNote }: { poId: string; lines: BillLineDraft[]; today: string; trmNote?: string }) {
  const [rows, setRows] = useState(lines.map((l) => ({ ...l, qty: l.pending, price: l.poPrice })));
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const subtotal = rows.reduce((s, r) => s + r2(r.qty * r2(r.price)), 0);
  const tax = rows.reduce((s, r) => s + Math.round(r2(r.qty * r2(r.price)) * r.taxRate) / 100, 0);
  const diff = rows.reduce((s, r) => s + r.qty * (r.price - r.poPrice), 0);
  return (
    <ActionForm action={poAction} className="space-y-3">
      <input type="hidden" name="id" value={poId} /><input type="hidden" name="op" value="bill" />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="N.º de la factura del proveedor *"><input name="supplierRef" required maxLength={60} placeholder="FE-1234" className={input} /></Field>
        <Field label="Fecha de su factura *" hint="Define el mes de las retenciones y el vencimiento"><input name="supplierInvoiceDate" type="date" required max={today} defaultValue={today} className={input} /></Field>
      </div>
      {trmNote && <p className="text-xs text-slate-500">{trmNote}</p>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500"><th className="py-2 pr-2">Línea</th><th className="w-28 pr-2">Cantidad</th><th className="w-36 pr-2">Precio de la factura</th><th className="w-40 text-right">Frente a la orden</th></tr></thead>
          <tbody>
            {rows.map((r, i) => {
              const pct = r.poPrice > 0 ? Math.round(((r.price - r.poPrice) / r.poPrice) * 1000) / 10 : 0;
              const changed = Math.abs(r.price - r.poPrice) >= 0.01;
              return (
                <tr key={r.id} className="align-top">
                  <td className="py-1 pr-2">{r.description}<span className="block text-xs text-slate-500">{r.pending.toLocaleString("es-CO")} {r.basis} sin facturar</span><input type="hidden" name="lineId" value={r.id} /></td>
                  <td className="py-1 pr-2"><input aria-label={`Cantidad, ${r.description}`} name={`qty:${r.id}`} type="number" min="0" max={r.pending} step="any" value={r.qty} onChange={(e) => set(i, { qty: Number(e.target.value) })} className={input} /></td>
                  <td className="py-1 pr-2"><input aria-label={`Precio, ${r.description}`} name={`price:${r.id}`} type="number" min="0" step="any" value={r.price} onChange={(e) => set(i, { price: Number(e.target.value) })} className={input} /></td>
                  <td className={`py-2 text-right text-xs ${!changed ? "text-slate-500" : r.price > r.poPrice ? "font-semibold text-rose-700" : "font-semibold text-emerald-700"}`}>
                    {!changed ? `Igual (${cop(r.poPrice)})` : `${pct > 0 ? "+" : ""}${pct.toLocaleString("es-CO")} % · orden ${cop(r.poPrice)}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <p className="tabular-nums">Subtotal {cop(subtotal)} · IVA {cop(tax)} · <b>Total {cop(subtotal + tax)}</b>
          {Math.abs(diff) >= 0.01 && <span className={diff > 0 ? "ml-2 text-rose-700" : "ml-2 text-emerald-700"}>({diff > 0 ? "+" : ""}{cop(diff)} frente a la orden)</span>}</p>
        <SubmitButton className={btn.primary} pendingText="Registrando…">Registrar factura de proveedor</SubmitButton>
      </div>
    </ActionForm>
  );
}
