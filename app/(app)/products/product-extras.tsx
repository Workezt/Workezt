"use client";

import { useEffect, useRef, useState } from "react";
import { findUnit, relatedUnits, toStockUnits, UNIT_GROUPS, UNITS } from "@/lib/apps/units";

const field = "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm outline-none focus:border-[var(--ork-violet)]";

/** Unidad de medida desde el catálogo (con código DIAN). Una unidad antigua no reconocida se conserva tal cual. */
export function UnitSelect({ value, stock = 0 }: { value: string; /** Existencia actual: cambiar la unidad no la convierte */ stock?: number }) {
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
      {stock !== 0 && code !== (known?.code ?? value) && (
        <span role="status" className="mt-1 block rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
          Hay {stock.toLocaleString("es-CO")} {value} en existencia y quedarían como {stock.toLocaleString("es-CO")} {code}: la cantidad, el costo y el precio no se convierten solos. Ajústalos al cambiar la unidad.
        </span>
      )}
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

/** Contenido de una unidad de inventario: cantidad y medida («100» «Metro»). */
export function ContentFields({ qty, unit }: { qty: string; unit: string }) {
  return (
    <span className="grid grid-cols-[110px_1fr] gap-2">
      <input name="contentQty" type="number" step="any" min="0" defaultValue={qty} className={`${field} text-right`} placeholder="Ej.: 100" aria-label="Cuánto trae cada unidad" />
      <select name="contentUnit" defaultValue={unit} className={field} aria-label="Medida del contenido">
        <option value="">Sin contenido</option>
        {UNIT_GROUPS.filter((g) => g !== "Tiempo y servicio").map((g) => (
          <optgroup key={g} label={g}>{UNITS.filter((x) => x.group === g).map((x) => <option key={x.code} value={x.code}>{x.name} ({x.code})</option>)}</optgroup>
        ))}
      </select>
    </span>
  );
}

/** Medidas muy grandes para la tabla (un rollo no se cotiza por kilómetro); en la calculadora sí están. */
const BULK = new Set(["KM", "M3", "TON"]);

type Measured = { price: number; cost: number; unit: string; contentQty: number; contentUnit: string; packName: string; packQty: number };

/** Cuánto vale el producto en cada medida (rollo, metro, centímetro…), calculado mientras se escribe. Solo presentación. */
export function MeasurePrices({ currency, showCost }: { currency: string; showCost: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [v, setV] = useState<Measured | null>(null);
  const [qty, setQty] = useState("");
  const [picked, setPicked] = useState("");
  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const text = (n: string) => form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${n}"]`)?.value ?? "";
    const val = (n: string) => Number(text(n).replace(",", ".")) || 0;
    const read = () => setV({ price: val("price"), cost: val("cost"), unit: text("unit") || "UND", contentQty: val("contentQty"), contentUnit: text("contentUnit"), packName: text("purchaseUnit").trim(), packQty: val("purchaseFactor") });
    read();
    form.addEventListener("input", read);
    form.addEventListener("change", read);
    return () => { form.removeEventListener("input", read); form.removeEventListener("change", read); };
  }, []);

  const amount = (n: number) => n.toLocaleString("es-CO", { maximumFractionDigits: n !== 0 && Math.abs(n) < 1 ? 6 : 3 });
  const money = (n: number) => n.toLocaleString("es-CO", { style: "currency", currency, minimumFractionDigits: 0, maximumFractionDigits: n !== 0 && Math.abs(n) < 1 ? 6 : 2 });
  const hasContent = !!v && v.contentQty > 0 && !!findUnit(v.contentUnit);
  // La unidad «Unidad» sola no ofrece docenas ni millares: solo se convierte lo que se mide o lo que trae contenido
  const own = v && findUnit(v.unit)?.group !== "Unidad y empaque" ? relatedUnits(v.unit) : [];
  const units = v ? [...new Map([...own, ...(hasContent ? relatedUnits(v.contentUnit) : [])].map((u) => [u.code, u])).values()] : [];
  const rows = v ? [
    ...(v.packName && v.packQty > 0 ? [{ key: "pack", name: `${v.packName} × ${amount(v.packQty)} ${v.unit}`, factor: v.packQty }] : []),
    { key: "stock", name: findUnit(v.unit)?.name ?? v.unit, factor: 1 },
    ...units.filter((u) => u.code !== findUnit(v.unit)?.code && (!BULK.has(u.code) || u.code === findUnit(v.contentUnit)?.code)).map((u) => ({ key: u.code, name: u.name, factor: toStockUnits(v, 1, u.code) ?? 0 })).filter((r) => r.factor > 0),
  ] : [];
  const unit = units.some((u) => u.code === picked) ? picked : (hasContent ? findUnit(v!.contentUnit)!.code : units[0]?.code ?? "");
  const wanted = Number(qty.replace(",", ".")) || 0;
  const stockQty = v && wanted > 0 && unit ? toStockUnits(v, wanted, unit) : null;

  return (
    <div ref={ref} className="space-y-3 rounded-xl bg-[var(--ork-lavender)]/20 p-3 text-sm">
      <p className="font-semibold text-stone-800">Conversión de medidas</p>
      {rows.length <= 1 && <p className="text-xs text-stone-600">Llena «Cada unidad trae» y aquí sale cuánto vale cada medida. Por ejemplo, un rollo de 100 metros a $ 350.000: el metro vale $ 3.500 y el centímetro $ 35.</p>}
      {rows.length > 1 && !v?.price && <p className="text-xs text-amber-800">Escribe el precio de venta para ver los valores.</p>}
      {rows.length > 1 && <table className="w-full tabular-nums">
        <thead><tr className="text-xs text-stone-500"><th className="pb-1 text-left font-normal">Cuánto vale cada medida</th>{showCost && <th className="pb-1 text-right font-normal">Costo</th>}<th className="pb-1 text-right font-normal">Precio sin IVA</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.key} className="border-t border-stone-200/60"><td className="py-1">1 {r.name.toLowerCase()}</td>{showCost && <td className="py-1 text-right">{money(v!.cost * r.factor)}</td>}<td className="py-1 text-right font-semibold">{money(v!.price * r.factor)}</td></tr>
        ))}</tbody>
      </table>}
      {rows.length > 1 && units.length > 0 && (
        <div className="border-t border-stone-200 pt-3">
          <p className="mb-1.5 text-xs text-stone-500">Calcula una cantidad</p>
          <div className="grid grid-cols-[110px_1fr] gap-2">
            {/* Sin «name»: es una calculadora, no se guarda. Enter no envía el formulario. */}
            <input value={qty} onChange={(e) => setQty(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} inputMode="decimal" className={`${field} text-right`} placeholder="Ej.: 250" aria-label="Cantidad a calcular" />
            <select value={unit} onChange={(e) => setPicked(e.target.value)} className={field} aria-label="Medida a calcular">{units.map((u) => <option key={u.code} value={u.code}>{u.name} ({u.code})</option>)}</select>
          </div>
          {stockQty !== null && <p className="mt-2" aria-live="polite">Son <b>{amount(stockQty)} {v!.unit}</b> · precio <b>{money(v!.price * stockQty)}</b> sin IVA{showCost && <> · costo <b>{money(v!.cost * stockQty)}</b></>}</p>}
        </div>
      )}
    </div>
  );
}
