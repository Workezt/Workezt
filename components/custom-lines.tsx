"use client";

import { useState } from "react";
import type { FieldDef } from "@/lib/core/custom-fields";
import { FieldControl, type Choice } from "./field-control";

const empty = (v: unknown) => v === "" || v === undefined || v === null || v === false || (Array.isArray(v) && v.length === 0);
const cell = "w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm";

/** Editor de líneas de un objeto personalizado: columnas = campos de línea definidos en Studio. */
export function CustomLines({ defs, relations, users, initial = [] }: { defs: FieldDef[]; relations: Record<string, Choice[]>; users: Choice[]; initial?: Record<string, unknown>[] }) {
  const [rows, setRows] = useState<Record<string, unknown>[]>(initial.length ? initial : [{}]);
  const set = (i: number, k: string, v: unknown) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  if (!defs.length) return <p className="text-sm text-slate-400">Define los campos de línea en Builder → Campos.</p>;
  return (
    <div className="space-y-2">
      <input type="hidden" name="lines" value={JSON.stringify(rows.filter((r) => Object.values(r).some((v) => !empty(v))))} />
      <div className="overflow-x-auto">
        <table className="w-full text-sm" style={{ minWidth: Math.max(520, defs.length * 150) }}>
          <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500">{defs.map((d) => <th key={d.key} className="py-2 pr-2">{d.label}{d.required ? " *" : ""}</th>)}<th className="w-8" /></tr></thead>
          <tbody>{rows.map((_, i) => (
            <tr key={i}>{defs.map((d) => <td key={d.key} className="py-1 pr-2"><FieldControl def={d} value={rows[i][d.key]} onChange={(v) => set(i, d.key, v)} users={users} relations={relations} className={cell} label={`${d.label}, línea ${i + 1}`} rows={1} /></td>)}
              <td><button type="button" aria-label="Quitar línea" onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((__, j) => j !== i) : [{}]))} className="px-2 text-slate-400 hover:text-[var(--ork-pink)]">×</button></td></tr>
          ))}</tbody>
        </table>
      </div>
      <button type="button" onClick={() => setRows((rs) => [...rs, {}])} className="text-sm font-medium text-[var(--ork-violet)]">+ Agregar línea</button>
    </div>
  );
}
