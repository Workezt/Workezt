import { input, Field } from "./ui";
import { FieldControl } from "./field-control";
import { formatFieldValue, type FieldDef } from "@/lib/core/custom-fields";

type Relations = Record<string, { id: string; name: string }[]>;

/** Renderiza inputs para los campos personalizados configurados en Studio. */
export function CustomFieldInputs({ defs, values = {}, users = [], relations = {}, legend = "Campos personalizados", wide = false, recordLayout = false }: {
  defs: (FieldDef & { id: string })[]; values?: Record<string, unknown>; users?: { id: string; name: string }[]; relations?: Relations; legend?: string | null;
  /** Tres columnas en pantallas grandes (formularios a todo el ancho) */
  wide?: boolean;
  recordLayout?: boolean;
}) {
  if (defs.length === 0) return null;
  return (
    <fieldset className={`grid gap-4 sm:grid-cols-2 ${wide ? "lg:grid-cols-3" : ""}`}>
      {legend && <legend className="col-span-full mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">{legend}</legend>}
      {defs.map((d) => {
        const name = `cf_${d.key}`;
        const v = values[d.key];
        const label = `${d.label}${d.required ? " *" : ""}`;
        const control = <FieldControl def={d} name={name} value={v} users={users} relations={relations} className={recordLayout && d.type === "textarea" ? `${input} resize-y` : input}
          rows={recordLayout ? 6 : 3} groupClassName="rounded-lg border border-slate-200 px-3 py-2" />;
        const field = <Field key={d.id} label={label} hint={d.helpText ?? undefined}>{control}</Field>;
        return recordLayout && (d.type === "textarea" || d.type === "multiselect")
          ? <div key={d.id} className="min-w-0 sm:col-span-full">{field}</div>
          : field;
      })}
    </fieldset>
  );
}

export function CustomFieldValues({ defs, values, users, relations, recordLayout = false }: {
  defs: (FieldDef & { id: string })[]; values: Record<string, unknown>; users?: Map<string, string>; relations?: Relations; recordLayout?: boolean;
}) {
  if (defs.length === 0) return null;
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {defs.map((d) => (
        <div key={d.id} className={recordLayout ? `min-w-0 rounded-xl border border-[var(--ork-rule)] p-4 ${d.type === "textarea" || d.type === "multiselect" ? "sm:col-span-full" : ""}` : undefined}>
          <dt className="text-xs text-slate-500">{d.label}</dt>
          <dd className={`whitespace-pre-wrap break-words text-sm text-slate-800 ${recordLayout ? "mt-1 leading-relaxed" : ""}`}>{formatFieldValue(d, values?.[d.key], users, relations)}</dd>
        </div>
      ))}
    </dl>
  );
}
