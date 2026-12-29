"use client";

import { useState } from "react";
import { ActionForm, SubmitButton, type ActionResult } from "@/components/action-form";
import { btn, Field, input } from "@/components/ui-base";

type Lot = { lotId: string; name: string; expiresAt: string | null; available: number; recordedIn: string | null };
type Comp = { productId: string; name: string; unit: string; tracking: string; required: number; lots: Lot[]; /** Lotes anotados que ya no se pueden usar */ unavailable: { name: string; record: string }[] };
type Props = {
  action: (prev: ActionResult, form: FormData) => Promise<ActionResult>;
  id: string; quantity: number; producedQty: number; remaining: number;
  components: Comp[];
  finished: { name: string; unit: string; tracking: string; suggestedName: string | null; suggestedExpiry: string | null };
};

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const dmy = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");

/** Lo mismo que calcula el servidor (consumptionFor): de lo ya producido a lo producido con esta cantidad. */
function need(c: Comp, p: Props, q: number) {
  const target = (x: number) => r3((c.required * x) / p.quantity);
  return q > 0 ? Math.max(0, r3(target(r3(p.producedQty + q)) - target(p.producedQty))) : 0;
}
/** Primero los lotes anotados en registros ligados y luego FEFO (ya vienen ordenados) hasta cubrir lo que se consume. */
function fefo(c: Comp, qty: number) {
  let left = qty;
  return Object.fromEntries(c.lots.map((l) => { const take = r3(Math.max(0, Math.min(l.available, left))); left = r3(left - take); return [l.lotId, take]; }));
}

/** Registrar producción: cantidad, lotes de los componentes con seguimiento (sugerencia FEFO) y lote del terminado. */
export function ProduceForm(p: Props) {
  const [qty, setQty] = useState(p.remaining);
  const [picked, setPicked] = useState<Record<string, Record<string, number>>>(() => Object.fromEntries(p.components.map((c) => [c.productId, fefo(c, need(c, p, p.remaining))])));
  const changeQty = (v: number) => {
    setQty(v);
    setPicked(Object.fromEntries(p.components.map((c) => [c.productId, fefo(c, need(c, p, v))])));
  };
  const lotFinished = p.finished.tracking === "lot";

  return (
    <ActionForm action={p.action} className="space-y-4">
      <input type="hidden" name="id" value={p.id} />
      <div className="flex flex-wrap items-end gap-3">
        <Field label={`Cantidad a producir (${p.finished.unit})`} className="w-48">
          <input name="quantity" type="number" step="any" min="0.001" max={p.remaining} value={Number.isFinite(qty) ? qty : ""} onChange={(e) => changeQty(Number(e.target.value))} className={input} />
        </Field>
        {p.components.length === 0 && !lotFinished && <SubmitButton className={btn.primary} pendingText="Produciendo…">Producir</SubmitButton>}
      </div>
      {p.components.map((c) => {
        const needed = need(c, p, qty);
        const sel = picked[c.productId] ?? {};
        const total = r3(Object.values(sel).reduce((s, v) => s + (Number(v) || 0), 0));
        const okSum = total === needed;
        const unused = needed > 0 ? c.lots.filter((l) => l.recordedIn && !(Number(sel[l.lotId]) > 0)) : [];
        return (
          <fieldset key={c.productId} className="rounded-xl border border-slate-200 p-3">
            <legend className="px-1 text-sm font-medium">Lotes de {c.name} · se consumen {needed} {c.unit}</legend>
            {c.lots.length === 0 ? <p className="text-sm text-slate-500">No hay lotes disponibles de {c.name} en la planta: el consumo sale de la existencia sin lote.</p> : (
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-slate-500"><th className="py-1">Lote</th><th>Vence</th><th>Disponible</th><th className="w-32">Usar</th></tr></thead>
                <tbody>
                  {c.lots.map((l) => (
                    <tr key={l.lotId}>
                      <td className="py-1 font-mono text-xs">{l.name}{l.recordedIn && <span className="ml-2 rounded bg-violet-50 px-1.5 py-0.5 font-sans text-[11px] text-violet-700">Anotado en {l.recordedIn}</span>}</td>
                      <td className="text-xs">{l.expiresAt ? dmy(l.expiresAt) : "—"}</td>
                      <td className="tabular-nums">{l.available}</td>
                      <td><input type="number" step="any" min="0" max={l.available} name={`lot:${c.productId}:${l.lotId}`} value={sel[l.lotId] || ""} aria-label={`Cantidad del lote ${l.name}`}
                        onChange={(e) => setPicked({ ...picked, [c.productId]: { ...sel, [l.lotId]: Number(e.target.value) } })} className={`${input} py-1`} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {c.lots.length > 0 && <p className={`mt-2 text-xs ${okSum ? "text-emerald-700" : "text-rose-700"}`}>{okSum ? "Los lotes cubren el consumo." : `Los lotes suman ${total}: deben sumar ${needed}.`} Sugerencia: {c.lots.some((l) => l.recordedIn) ? "primero los lotes anotados" : "primero el que vence antes"}.</p>}
            {unused.length > 0 && <p role="status" className="mt-1 text-xs text-amber-700">No coincide con lo anotado: {unused.map((l) => `${l.name} (${l.recordedIn})`).join(", ")} no se está usando.</p>}
            {c.unavailable.length > 0 && <p role="status" className="mt-1 text-xs text-amber-700">Anotado, pero sin existencia en esta planta: {c.unavailable.map((l) => `${l.name} (${l.record})`).join(", ")}.</p>}
          </fieldset>
        );
      })}
      {lotFinished && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={`Lote de ${p.finished.name}`} hint="Si ya existe, se suma a ese lote; si lo dejas vacío se crea uno nuevo.">
            <input name="producedLot" defaultValue={p.finished.suggestedName ?? ""} maxLength={80} className={`${input} font-mono`} />
          </Field>
          <Field label="Vence" hint={p.finished.suggestedExpiry ? "Sugerido: el vencimiento más cercano de sus materiales." : undefined}>
            <input name="producedLotExpiry" type="date" defaultValue={p.finished.suggestedExpiry?.slice(0, 10) ?? ""} className={input} />
          </Field>
        </div>
      )}
      {(p.components.length > 0 || lotFinished) && <SubmitButton className={btn.primary} pendingText="Produciendo…">Producir</SubmitButton>}
    </ActionForm>
  );
}
