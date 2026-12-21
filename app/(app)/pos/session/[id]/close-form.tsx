"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Field, input } from "@/components/ui-base";
import { closeShift } from "../../actions";

type Method = { id: string; label: string; expected: number };

const fmt = (v: number) => v.toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
/** "1.500" o "1.500,50" (formato colombiano) o "1500.5" → número. */
const parse = (v: string) => {
  let t = v.replace(/[$\s]/g, "");
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  else if (t.split(".").length > 2 || /\.\d{3}$/.test(t)) t = t.replace(/\./g, "");
  return Number(t) || 0;
};

/**
 * Arqueo del turno: efectivo contado (con ayuda opcional de billetes y monedas), lo contado en los demás
 * medios de pago (vouchers, transferencias, Nequi…) y observaciones. Muestra la diferencia antes de cerrar.
 */
export function CloseForm({ sessionId, expectedCash, methods, denominations, tolerance }: { sessionId: string; expectedCash: number; methods: Method[]; denominations: readonly number[]; tolerance: number }) {
  const [cash, setCash] = useState("");
  const [useCount, setUseCount] = useState(false);
  const [count, setCount] = useState<Record<number, string>>({});
  const counted = denominations.reduce((s, d) => s + d * (Number(count[d]) || 0), 0);
  const cashValue = useCount ? counted : parse(cash);
  const diff = Math.round((cashValue - expectedCash) * 100) / 100;
  const typed = useCount ? counted > 0 : cash.trim() !== "";
  const over = typed && Math.abs(diff) > tolerance;

  return (
    <ActionForm action={closeShift} className="space-y-3">
      <input type="hidden" name="sessionId" value={sessionId} />
      <Field label="Efectivo contado en caja *" hint={`Esperado: ${fmt(expectedCash)}`}>
        {useCount
          ? <><input type="hidden" name="closingCash" value={String(counted)} /><p className="rounded-lg bg-stone-50 px-3 py-2 text-lg font-semibold tabular-nums">{fmt(counted)}</p></>
          : <input name="closingCash" required inputMode="decimal" autoFocus value={cash} onChange={(e) => setCash(e.target.value)} className={input} />}
      </Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={useCount} onChange={(e) => setUseCount(e.target.checked)} /> Contar billetes y monedas</label>
      {useCount && (
        <div className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--ork-rule)] p-3 sm:grid-cols-3">
          {denominations.map((d) => (
            <label key={d} className="flex items-center gap-2 text-sm">
              <span className="w-20 text-right tabular-nums text-stone-600">{fmt(d)}</span>
              <span className="text-stone-400">×</span>
              <input name={`den_${d}`} type="number" min={0} step={1} value={count[d] ?? ""} onChange={(e) => setCount({ ...count, [d]: e.target.value })} className="w-16 rounded border border-stone-300 px-1 py-0.5 text-center" aria-label={`Cantidad de ${fmt(d)}`} />
            </label>
          ))}
        </div>
      )}
      {typed && (
        <p className={`text-sm font-semibold ${diff === 0 ? "text-emerald-700" : "text-rose-600"}`}>
          {diff === 0 ? "Cuadra exacto" : `${diff > 0 ? "Sobrante" : "Faltante"} de ${fmt(Math.abs(diff))}`}
          {over && <span className="block text-xs font-normal">Supera la diferencia aceptada ({fmt(tolerance)}): explica qué pasó. Si cierras como cajero, un supervisor la debe aprobar.</span>}
        </p>
      )}
      {methods.length > 0 && (
        <fieldset className="space-y-2 rounded-xl border border-[var(--ork-rule)] p-3">
          <legend className="px-1 text-xs font-semibold text-stone-600">Otros medios de pago (opcional)</legend>
          <p className="text-xs text-stone-500">Escribe lo que suman los comprobantes del datáfono y las transferencias recibidas.</p>
          {methods.map((m) => (
            <label key={m.id} className="flex items-center gap-2 text-sm">
              <span className="w-28 text-stone-600">{m.label}</span>
              <input name={`count_${m.id}`} inputMode="decimal" placeholder={String(m.expected)} className="flex-1 rounded-lg border border-stone-300 px-3 py-1.5 text-right tabular-nums" />
              <span className="w-28 text-right text-xs text-stone-500">esperado {fmt(m.expected)}</span>
            </label>
          ))}
        </fieldset>
      )}
      <Field label={over ? "Observaciones *" : "Observaciones"}><textarea name="note" rows={3} required={over} minLength={over ? 5 : undefined} className={input} placeholder="Explica cualquier diferencia" /></Field>
      <SubmitButton className={btn.danger} pendingText="Cerrando…">Cerrar turno</SubmitButton>
      <p className="text-xs text-stone-500">Después del cierre podrás imprimir el informe Z.</p>
    </ActionForm>
  );
}
