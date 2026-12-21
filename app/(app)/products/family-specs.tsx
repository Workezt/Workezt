"use client";

import { useState, type ReactNode } from "react";
import { sameLabel } from "@/lib/ui/same-label";

type Field = { key: string; label: string; type: "text" | "number" | "select"; options?: string[]; unit?: string; required?: boolean };
type Option = { id: string; label: string; fields: Field[] };
const field = "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm outline-none focus:border-[var(--ork-violet)]";

/** Familia del producto y, debajo, las características de su plantilla (cambian al elegir otra familia). */
export function FamilySpecs({ options, familyId, values, custom = [] }: {
  options: Option[]; familyId: string | null; values: Record<string, unknown>;
  /** Campos personalizados ya dibujados por el servidor: los que repiten una característica de la familia no se muestran dos veces */
  custom?: { key: string; label: string; value: string; node: ReactNode }[];
}) {
  const [selected, setSelected] = useState(familyId ?? "");
  const fam = options.find((o) => o.id === selected);
  const famLabels = new Set((fam?.fields ?? []).map((f) => sameLabel(f.label)));
  const shown = custom.filter((d) => !famLabels.has(sameLabel(d.label)));
  const merged = custom.filter((d) => famLabels.has(sameLabel(d.label)));
  // Si la característica está vacía pero el campo personalizado equivalente tiene dato, se usa ese
  const valueOf = (f: Field) => {
    const v = values[f.key];
    if (v !== undefined && v !== null && v !== "") return String(v);
    const d = merged.find((x) => sameLabel(x.label) === sameLabel(f.label));
    return d?.value ?? "";
  };
  const customBlock = shown.length > 0 && (
    <fieldset className="grid gap-4 pt-1 sm:grid-cols-2">
      <legend className="col-span-full mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Campos personalizados</legend>
      {shown.map((d) => <div key={d.key} className="[&_fieldset]:block">{d.node}</div>)}
    </fieldset>
  );
  if (!options.length) return customBlock || null;
  return (
    <div className="space-y-3">
      {/* Los campos personalizados absorbidos conservan su valor (el servidor los sincroniza con la característica) */}
      {merged.map((d) => <input key={d.key} type="hidden" name={`cf_${d.key}`} value={d.value} />)}
      <label className="grid items-center gap-1 text-sm sm:grid-cols-[170px_1fr] sm:gap-3">
        <span className="font-semibold text-stone-800">Familia</span>
        <span>
          <select name="familyId" value={selected} onChange={(e) => setSelected(e.target.value)} className={field}>
            <option value="">Sin clasificar</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
          <span className="mt-1 block text-xs text-stone-500">Qué es el producto. Trae sus características.</span>
        </span>
      </label>
      {fam && fam.fields.length > 0 && (
        <div className="rounded-xl bg-[var(--ork-violet)]/[0.05] p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-[0.12em] text-stone-600">Características · {fam.label}</p>
          <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
            {fam.fields.map((f) => {
              const dv = valueOf(f);
              return (
                <label key={f.key} className="text-xs text-stone-600">
                  {f.label}{f.unit && <span className="text-stone-400"> ({f.unit})</span>}{f.required && <span className="text-rose-600" title="Obligatoria"> *</span>}
                  {f.type === "select" ? (
                    <select name={`spec:${f.key}`} defaultValue={dv} required={f.required} className={field}>
                      <option value="">—</option>
                      {[...(f.options ?? []), ...(dv && !f.options?.includes(dv) ? [dv] : [])].map((o) => <option key={o} value={o}>{f.options?.includes(o) ? o : `${o} (ya no está en la lista: elige otra)`}</option>)}
                    </select>
                  ) : (
                    <input name={`spec:${f.key}`} defaultValue={dv} required={f.required} type={f.type === "number" ? "number" : "text"} step="any" className={field} />
                  )}
                </label>
              );
            })}
          </div>
        </div>
      )}
      {customBlock}
    </div>
  );
}
