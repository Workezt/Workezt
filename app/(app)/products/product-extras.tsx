"use client";

import { useEffect, useRef, useState } from "react";
import { findUnit, UNIT_GROUPS, UNITS } from "@/lib/apps/units";

const field = "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm outline-none focus:border-[var(--ork-violet)]";

/** Unidad de medida desde el catálogo (con código DIAN). Una unidad antigua no reconocida se conserva tal cual. */
export function UnitSelect({ value }: { value: string }) {
  const known = findUnit(value);
  const [code, setCode] = useState(known?.code ?? (value || "UND"));
  const u = findUnit(code);
  return (
    <>
      <select name="unit" value={code} onChange={(e) => setCode(e.target.value)} className={field}>
        {!known && value && <option value={value}>{value} (sin homologar: elige una de la lista)</option>}
        {UNIT_GROUPS.map((g) => (
          <optgroup key={g} label={g}>{UNITS.filter((x) => x.group === g).map((x) => <option key={x.code} value={x.code}>{x.name} ({x.code})</option>)}</optgroup>
        ))}
      </select>
      <span className="mt-1 block text-xs text-stone-500">
        {u ? <>{u.decimals ? `Admite decimales (p. ej. 1,250 ${u.code.toLowerCase()})` : "Solo cantidades enteras"} · código DIAN <span className="font-mono">{u.dian}</span></> : "Esta unidad no está en el catálogo: en la factura electrónica saldría como «unidad»."}
      </span>
    </>
  );
}

/** Precio con IVA, margen y ganancia calculados mientras se escribe (solo presentación). */
export function PricePreview({ currency, showCost }: { currency: string; showCost: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [v, setV] = useState({ price: 0, cost: 0, rate: 0, vat: "TAXED" });
  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const read = () => {
      const val = (n: string) => Number((form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${n}"]`)?.value ?? "").replace(",", ".")) || 0;
      const [vat, rate] = (form.querySelector<HTMLSelectElement>('[name="vatChoice"]')?.value ?? "TAXED:0").split(":");
      setV({ price: val("price"), cost: val("cost"), rate: Number(rate) || 0, vat });
    };
    read();
    form.addEventListener("input", read);
    form.addEventListener("change", read);
    return () => { form.removeEventListener("input", read); form.removeEventListener("change", read); };
  }, []);
  const money = (n: number) => n.toLocaleString("es-CO", { style: "currency", currency, maximumFractionDigits: 2 });
  const withTax = v.price * (1 + v.rate / 100);
  const profit = v.price - v.cost;
  const margin = v.price > 0 ? (profit / v.price) * 100 : null;
  return (
    <div ref={ref} className="grid grid-cols-2 gap-3 rounded-xl bg-[var(--ork-lavender)]/20 p-3 text-sm sm:grid-cols-3">
      <div><p className="text-xs text-stone-500">{v.vat === "TAXED" ? `Precio con IVA (${v.rate} %)` : v.vat === "EXEMPT" ? "Precio final (exento)" : "Precio final (excluido)"}</p><p className="font-semibold tabular-nums">{money(withTax)}</p></div>
      {showCost && <>
        <div><p className="text-xs text-stone-500">Ganancia por unidad</p><p className={`font-semibold tabular-nums ${profit < 0 ? "text-rose-700" : ""}`}>{money(profit)}</p></div>
        <div><p className="text-xs text-stone-500">Margen sobre el precio</p><p className={`font-semibold tabular-nums ${margin !== null && margin < 0 ? "text-rose-700" : ""}`}>{margin === null ? "—" : `${margin.toLocaleString("es-CO", { maximumFractionDigits: 1 })} %`}</p></div>
      </>}
    </div>
  );
}
