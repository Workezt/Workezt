"use client";

import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { sameLabel } from "@/lib/ui/same-label";
import type { FamilyOption, SpecField } from "@/lib/apps/families";

const field = "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm outline-none focus:border-[var(--ork-violet)]";
const NEW = "__new__";
const LEVELS = [
  { label: "Familia", empty: "Sin clasificar", create: "＋ Crear familia…", name: "newFamily", placeholder: "Ej.: Mangueras", needs: "" },
  { label: "Grupo de inventario", empty: "Sin grupo", create: "＋ Crear grupo…", name: "newGroup", placeholder: "Ej.: Hidráulicas", needs: "Elige primero la familia" },
  { label: "Subgrupo", empty: "Sin subgrupo", create: "＋ Crear subgrupo…", name: "newSubgroup", placeholder: "Ej.: Alta presión", needs: "Elige primero el grupo" },
];

/** Un nivel elegido de la lista (id) o uno nuevo por crear (nombre). */
type Pick = { id: string } | { name: string };
const Ctx = createContext<{ options: FamilyOption[]; picks: Pick[]; setPicks: (p: Pick[]) => void; current?: FamilyOption }>({ options: [], picks: [], setPicks: () => {} });

/** Comparte la clasificación elegida entre los tres selectores y las características, que van en otra parte de la ficha. */
export function FamilyProvider({ options, familyId, children }: { options: FamilyOption[]; familyId: string | null; children: ReactNode }) {
  const [picks, setPicks] = useState<Pick[]>(() => (options.find((o) => o.id === familyId)?.path ?? []).map((id) => ({ id })));
  const last = picks.findLast((p) => "id" in p);
  const current = last && "id" in last ? options.find((o) => o.id === last.id) : undefined;
  return <Ctx.Provider value={{ options, picks, setPicks, current }}>{children}</Ctx.Provider>;
}

/** Lista controlada que no se borra cuando React reinicia el formulario después de guardar. */
function LevelSelect({ label, value, disabled, onChange, children }: { label: string; value: string; disabled: boolean; onChange: (v: string) => void; children: ReactNode }) {
  const ref = useRef<HTMLSelectElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    for (const o of el.options) o.defaultSelected = o.value === value;
    el.value = value;
  });
  return <select ref={ref} aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={`${field} disabled:bg-stone-50 disabled:text-stone-400`}>{children}</select>;
}

/** Familia › Grupo de inventario › Subgrupo: cada lista depende de la anterior, y se puede crear lo que falte sin salir. */
export function ClassificationFields() {
  const { options, picks, setPicks, current } = useContext(Ctx);
  return (
    <>
      <input type="hidden" name="familyId" value={current?.id ?? ""} />
      {LEVELS.map((level, i) => {
        const up = i > 0 ? picks[i - 1] : undefined;
        const ready = i === 0 || (!!up && ("id" in up || !!up.name.trim()));
        const parentId = up && "id" in up ? up.id : undefined;
        const list = options.filter((o) => o.path.length === i + 1 && (i === 0 || (parentId && o.path[i - 1] === parentId)));
        const pick = picks[i];
        const creating = !!pick && "name" in pick;
        const choose = (v: string) => setPicks([...picks.slice(0, i), ...(v === NEW ? [{ name: "" }] : v ? [{ id: v }] : [])]);
        return (
          <div key={level.name} className="grid items-center gap-1 text-sm sm:grid-cols-[170px_1fr] sm:gap-3">
            <span className="font-semibold text-stone-800">{level.label}</span>
            <span className="space-y-2">
              <LevelSelect label={level.label} value={creating ? NEW : pick && "id" in pick ? pick.id : ""} disabled={!ready} onChange={choose}>
                <option value="">{ready ? level.empty : level.needs}</option>
                {list.map((o) => <option key={o.id} value={o.id}>{o.names[i]}</option>)}
                <option value={NEW}>{level.create}</option>
              </LevelSelect>
              {creating && (
                <input name={level.name} value={pick.name} required maxLength={80} autoFocus placeholder={level.placeholder} aria-label={`Nombre: ${level.label.toLowerCase()}`} className={field}
                  onChange={(e) => setPicks(picks.map((p, k) => (k === i ? { name: e.target.value } : p)))} />
              )}
            </span>
          </div>
        );
      })}
    </>
  );
}

/** Características de la plantilla de la familia elegida (cambian al elegir otra) y campos personalizados. */
export function FamilySpecs({ values, custom = [] }: {
  values: Record<string, unknown>;
  /** Campos personalizados ya dibujados por el servidor: los que repiten una característica de la familia no se muestran dos veces */
  custom?: { key: string; label: string; value: string; node: ReactNode }[];
}) {
  const { current: fam } = useContext(Ctx);
  const famLabels = new Set((fam?.fields ?? []).map((f) => sameLabel(f.label)));
  const shown = custom.filter((d) => !famLabels.has(sameLabel(d.label)));
  const merged = custom.filter((d) => famLabels.has(sameLabel(d.label)));
  // Si la característica está vacía pero el campo personalizado equivalente tiene dato, se usa ese
  const valueOf = (f: SpecField) => {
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
  return (
    <div className="space-y-3">
      {/* Los campos personalizados absorbidos conservan su valor (el servidor los sincroniza con la característica) */}
      {merged.map((d) => <input key={d.key} type="hidden" name={`cf_${d.key}`} value={d.value} />)}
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
