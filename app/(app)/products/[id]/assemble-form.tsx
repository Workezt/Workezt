"use client";

import { useState } from "react";
import { ActionForm, type ActionResult } from "@/components/action-form";
import { btn } from "@/components/ui-base";

type Wh = { id: string; code: string; name: string; buildable: number; kits: number; short: string | null };
const field = "w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm outline-none focus:border-[var(--ork-violet)]";

/**
 * Armar o desarmar kits en UN almacén. Arranca en el almacén donde más alcanzan los componentes,
 * dice cuántos se pueden armar en cada uno y qué falta donde no alcanza.
 */
export function AssembleForm({ comboId, warehouses, action }: { comboId: string; warehouses: Wh[]; action: (prev: ActionResult, form: FormData) => Promise<ActionResult> }) {
  const best = [...warehouses].sort((a, b) => b.buildable - a.buildable || b.kits - a.kits)[0];
  const [whId, setWhId] = useState(best?.id ?? "");
  const [qty, setQty] = useState(String(Math.min(Math.max(1, best?.buildable ?? 1), 10)));
  const wh = warehouses.find((w) => w.id === whId) ?? best;
  if (!wh) return null;
  const n = Number(qty);
  const validQty = Number.isInteger(n) && n > 0;
  const canBuild = validQty && n <= wh.buildable;
  const canUndo = validQty && n <= wh.kits;

  return (
    <ActionForm action={action} className="mt-4 space-y-2 rounded-xl bg-[var(--ork-violet)]/[0.06] p-3">
      <input type="hidden" name="comboId" value={comboId} />
      <input type="hidden" name="warehouseId" value={wh.id} />
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-stone-600">Cantidad
          <input name="quantity" type="number" min="1" step="1" value={qty} onChange={(e) => setQty(e.target.value)} className={`${field} w-24 text-right`} />
        </label>
        {warehouses.length > 1 && (
          <label className="text-xs text-stone-600">Almacén
            <select value={wh.id} onChange={(e) => setWhId(e.target.value)} className={field}>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name} — alcanza para {w.buildable}{w.kits ? ` · ${w.kits} armado${w.kits === 1 ? "" : "s"}` : ""}</option>)}
            </select>
          </label>
        )}
        <button name="op" value="assemble" disabled={!canBuild} className={`${btn.primary} disabled:cursor-not-allowed disabled:opacity-50`}>Armar {validQty ? n : ""} kit{n === 1 ? "" : "s"}</button>
        {wh.kits > 0 && <button name="op" value="disassemble" disabled={!canUndo} className={`${btn.secondary} disabled:cursor-not-allowed disabled:opacity-50`}>Desarmar</button>}
      </div>
      <p className={`text-xs ${canBuild || !validQty ? "text-stone-500" : "font-medium text-rose-700"}`}>
        {!validQty ? "Escribe cuántos kits (número entero)."
          : wh.buildable < 1 ? `En ${wh.code} no se puede armar ninguno: falta ${wh.short ?? "un componente"}.${warehouses.some((w) => w.buildable > 0) ? " Elige otro almacén." : " Trae componentes o haz una compra."}`
          : n > wh.buildable ? `En ${wh.code} solo alcanza para ${wh.buildable}.`
          : `Descuenta los componentes de ${wh.code} y suma ${n} kit${n === 1 ? "" : "s"} al inventario. Queda una orden de producción como soporte.`}
      </p>
    </ActionForm>
  );
}
