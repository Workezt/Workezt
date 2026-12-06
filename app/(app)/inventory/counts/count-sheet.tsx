"use client";

import { useEffect, useRef, useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { applyCountAction } from "../actions";

type Row = { id: string; sku: string; name: string; unit: string; system: number; cost: number };
const fmt = (v: number) => v.toLocaleString("es-CO", { maximumFractionDigits: 3 });

/**
 * Planilla de conteo: escribe lo que hay; la diferencia se ve al instante. Los vacíos no se tocan.
 * Modo «a ciegas» oculta lo registrado para no influir en quien cuenta.
 */
export function CountSheet({ warehouseId, rows, showCost, currency }: { warehouseId: string; rows: Row[]; showCost: boolean; currency: string }) {
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [blind, setBlind] = useState(false);
  // Al aplicar con éxito el formulario se reinicia: se limpia la planilla para el siguiente conteo (si hubo error se conserva lo escrito)
  const anchor = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const form = anchor.current?.form;
    if (!form) return;
    const onReset = (e: Event) => setTimeout(() => { if (!e.defaultPrevented) setCounts({}); }, 0);
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);
  const diffOf = (r: Row) => { const v = counts[r.id]; return v === undefined || v.trim() === "" ? null : Number(v.replace(",", ".")) - r.system; };
  const invalid = (r: Row) => { const d = diffOf(r); return d !== null && (!Number.isFinite(d) || d + r.system < 0); };
  const bad = rows.filter(invalid).length;
  const counted = rows.filter((r) => diffOf(r) !== null && !invalid(r));
  const changed = counted.filter((r) => diffOf(r) !== 0);
  const value = changed.reduce((s, r) => s + (diffOf(r) ?? 0) * r.cost, 0);
  const money = (v: number) => v.toLocaleString("es-CO", { style: "currency", currency, maximumFractionDigits: 0 });

  return (
    <ActionForm action={applyCountAction} className="space-y-3">
      <input ref={anchor} type="hidden" name="warehouseId" value={warehouseId} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={blind} onChange={(e) => setBlind(e.target.checked)} className="h-4 w-4 accent-[var(--ork-violet)]" /> Contar a ciegas (ocultar lo registrado)</label>
        <p className="text-sm text-stone-600">{counted.length} contados · <b className={changed.length ? "text-amber-700" : ""}>{changed.length} con diferencia</b>{showCost && changed.length > 0 && <> · {value >= 0 ? "+" : ""}{money(value)}</>}</p>
      </div>
      <div className="overflow-x-auto rounded-2xl border border-[var(--ork-rule)] bg-white">
        <table className="w-full min-w-[640px] text-sm">
          <thead><tr className="border-b border-stone-200 text-left text-[13px] font-semibold">
            <th className="px-4 py-3">Producto</th>{!blind && <th className="px-3 py-3 text-right">Registrado</th>}<th className="w-40 px-3 py-3 text-right">Contado</th>{!blind && <th className="w-32 px-3 py-3 text-right">Diferencia</th>}
          </tr></thead>
          <tbody>{rows.map((r) => {
            const d = diffOf(r);
            const wrong = invalid(r);
            return (
              <tr key={r.id} className={`border-b border-stone-100 ${wrong ? "bg-rose-50" : d ? "bg-amber-50/60" : ""}`}>
                <td className="px-4 py-2"><span className="font-medium">{r.name}</span> <span className="font-mono text-xs text-stone-500">{r.sku}</span></td>
                {!blind && <td className="px-3 py-2 text-right tabular-nums text-stone-600">{fmt(r.system)} <span className="text-xs">{r.unit}</span></td>}
                <td className="px-3 py-2"><input type="hidden" name={`system:${r.id}`} value={r.system} /><input name={`count:${r.id}`} inputMode="decimal" value={counts[r.id] ?? ""} onChange={(e) => setCounts((c) => ({ ...c, [r.id]: e.target.value }))} aria-label={`Cantidad contada de ${r.name}`} aria-invalid={wrong || undefined} placeholder="—"
                  className={`w-full rounded-lg border ${wrong ? "border-rose-500" : "border-stone-300"} bg-white px-2 py-1.5 text-right text-sm tabular-nums outline-none focus:border-[var(--ork-violet)]`} /></td>
                {!blind && <td className={`px-3 py-2 text-right font-semibold tabular-nums ${d === null || d === 0 ? "text-stone-300" : d > 0 ? "text-emerald-700" : "text-rose-700"}`}>{wrong ? <span className="text-rose-700">No válido</span> : d === null ? "" : d === 0 ? "✓" : `${d > 0 ? "+" : ""}${fmt(d)}`}</td>}
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <input name="note" maxLength={80} placeholder="Nota (opcional): estante A, cierre de mes…" aria-label="Nota del conteo" className="w-72 rounded-full border border-stone-300 bg-white px-4 py-2 text-sm" />
        {bad > 0 && <span className="text-sm font-medium text-rose-700">{bad} cantidad{bad === 1 ? "" : "es"} no válida{bad === 1 ? "" : "s"}: corrige antes de aplicar</span>}
        <SubmitButton className="rounded-full bg-[var(--brand)] px-5 py-2 text-sm font-medium text-white hover:bg-[var(--ork-violet)] disabled:opacity-50" pendingText="Aplicando…">
          {changed.length ? `Aplicar ${changed.length} ajuste${changed.length === 1 ? "" : "s"}` : "Registrar conteo"}
        </SubmitButton>
        <span className="text-xs text-stone-500">Solo se ajustan los productos con diferencia. Cada ajuste queda en el Kardex.</span>
      </div>
    </ActionForm>
  );
}
