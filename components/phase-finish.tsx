"use client";

import { useState } from "react";
import { lineProduct, setLineValue, type FieldDef } from "@/lib/core/custom-fields";
import { FieldControl, type Choice } from "./field-control";
import { input } from "./ui-base";

/** Datos que se completan al finalizar una fase (material, lote…), con controles grandes para tablet. */
export function PhaseFields({ defs, initial, users, relations, locked }: { defs: FieldDef[]; initial: Record<string, unknown>; users: Choice[]; relations: Record<string, Choice[]>; locked: string[] }) {
  const [row, setRow] = useState(initial);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <input type="hidden" name="values" value={JSON.stringify(row)} />
      {defs.map((d) => (
        <div key={d.key} className="block text-sm"><span className="mb-1 block text-xs text-slate-500">{d.label}{d.required ? " *" : ""}</span>
          <FieldControl def={d} value={row[d.key]} onChange={(v) => setRow((r) => setLineValue(defs, r, d.key, v))} users={users} relations={relations} locked={locked} productId={lineProduct(defs, row, d.key)} className={`${input} min-h-11`} label={d.label} rows={2} />
        </div>
      ))}
    </div>
  );
}
