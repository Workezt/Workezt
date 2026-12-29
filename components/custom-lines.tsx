"use client";

import { useRef, useState } from "react";
import { lotProductField, relationTarget, type FieldDef } from "@/lib/core/custom-fields";
import { FieldControl, type Choice } from "./field-control";

const empty = (v: unknown) => v === "" || v === undefined || v === null || v === false || (Array.isArray(v) && v.length === 0);
const cell = "w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm";

/** Editor de líneas de un objeto personalizado: columnas = campos de línea definidos en Studio. */
export function CustomLines({ defs, relations, users, locked, initial = [] }: { locked?: string[]; defs: FieldDef[]; relations: Record<string, Choice[]>; users: Choice[]; initial?: Record<string, unknown>[] }) {
  // Cada fila lleva su propia clave: al quitar una, los buscadores de las demás no se mezclan
  const next = useRef(initial.length || 1);
  const [items, setItems] = useState<{ id: number; row: Record<string, unknown> }[]>(() => (initial.length ? initial : [{}]).map((row, id) => ({ id, row })));
  const rows = items.map((x) => x.row);
  const fresh = () => ({ id: next.current++, row: {} });
  // Un lote es de un producto: al cambiar el producto de la fila, el lote se vuelve a elegir
  const lots = defs.filter((d) => d.type === "relation" && relationTarget(d) === "lot").map((d) => ({ key: d.key, product: lotProductField(defs, d.key) }));
  const set = (id: number, k: string, v: unknown) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, row: { ...x.row, [k]: v, ...Object.fromEntries(lots.filter((l) => l.product === k && x.row[k] !== v).map((l) => [l.key, ""])) } } : x)));
  const productOf = (row: Record<string, unknown>, k: string) => { const field = lots.find((l) => l.key === k)?.product; return (field && String(row[field] ?? "")) || undefined; };
  if (!defs.length) return <p className="text-sm text-slate-400">Define los campos de línea en Builder → Campos.</p>;
  return (
    <div className="space-y-2">
      <input type="hidden" name="lines" value={JSON.stringify(rows.filter((r) => Object.values(r).some((v) => !empty(v))))} />
      <div className="overflow-x-auto">
        <table className="w-full text-sm" style={{ minWidth: Math.max(520, defs.length * 150) }}>
          <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500">{defs.map((d) => <th key={d.key} className="py-2 pr-2">{d.label}{d.required ? " *" : ""}</th>)}<th className="w-8" /></tr></thead>
          <tbody>{items.map(({ id, row }, i) => (
            <tr key={id}>{defs.map((d) => <td key={d.key} className="py-1 pr-2"><FieldControl def={d} value={row[d.key]} onChange={(v) => set(id, d.key, v)} users={users} relations={relations} locked={locked} productId={productOf(row, d.key)} className={cell} label={`${d.label}, línea ${i + 1}`} rows={1} /></td>)}
              <td><button type="button" aria-label="Quitar línea" onClick={() => setItems((xs) => (xs.length > 1 ? xs.filter((x) => x.id !== id) : [fresh()]))} className="px-2 text-slate-400 hover:text-[var(--ork-pink)]">×</button></td></tr>
          ))}</tbody>
        </table>
      </div>
      <button type="button" onClick={() => setItems((xs) => [...xs, fresh()])} className="text-sm font-medium text-[var(--ork-violet)]">+ Agregar línea</button>
    </div>
  );
}
