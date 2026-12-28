import { fieldOptions, relationTarget, type FieldDef } from "@/lib/core/custom-fields";

export type Choice = { id: string; name: string };

/**
 * Control de un campo personalizado según su tipo. Es el mismo en la cabecera y en las líneas:
 * con `name` se envía en el formulario; con `onChange` lo maneja quien lo dibuja (editor de líneas).
 */
export function FieldControl({ def, value, name, onChange, users = [], relations = {}, className, label, rows = 3, groupClassName = "" }: {
  def: FieldDef; value: unknown; name?: string; onChange?: (value: unknown) => void;
  users?: Choice[]; relations?: Record<string, Choice[]>; className?: string; label?: string; rows?: number; groupClassName?: string;
}) {
  const text = String(value ?? "");
  const bind = (v: string) => ({
    name, className, "aria-label": label,
    ...(onChange ? { value: v, onChange: (e: { target: { value: string } }) => onChange(e.target.value) } : { defaultValue: v }),
  });
  const choose = (choices: Choice[]) => (
    <select {...bind(text)}>
      <option value="">—</option>
      {/* Lo ya guardado se conserva aunque hoy no esté en la lista (p. ej. una persona retirada) */}
      {text && !choices.some((c) => c.id === text) && <option value={text}>Valor guardado (ya no está en la lista)</option>}
      {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  );
  switch (def.type) {
    case "textarea": return <textarea rows={rows} {...bind(text)} />;
    case "number": case "currency": return <input type="number" step="any" {...bind(text)} />;
    case "date": return <input type="date" {...bind(text)} />;
    case "datetime": return <input type="datetime-local" {...bind(text.slice(0, 16))} />;
    case "boolean":
      return <input type="checkbox" name={name} aria-label={label} className="h-4 w-4 accent-[var(--brand)]"
        {...(onChange ? { checked: !!value, onChange: (e) => onChange(e.target.checked) } : { defaultChecked: !!value })} />;
    case "select": return choose(fieldOptions(def).map((o) => ({ id: o.value, name: o.label })));
    case "multiselect": {
      const chosen = Array.isArray(value) ? value.map(String) : [];
      return (
        <div role="group" aria-label={label} className={`flex flex-wrap gap-x-4 gap-y-1 ${groupClassName}`}>
          {fieldOptions(def).map((o) => (
            <label key={o.value} className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" name={name} value={o.value} className="accent-[var(--brand)]"
                {...(onChange
                  ? { checked: chosen.includes(o.value), onChange: (e) => onChange(e.target.checked ? [...chosen, o.value] : chosen.filter((x) => x !== o.value)) }
                  : { defaultChecked: chosen.includes(o.value) })} />
              {o.label}
            </label>
          ))}
        </div>
      );
    }
    case "relation": return choose(relations[relationTarget(def) ?? "customer"] ?? []);
    case "user": return choose(users);
    default: return <input type={def.type === "email" ? "email" : def.type === "url" ? "url" : def.type === "phone" ? "tel" : "text"} {...bind(text)} />;
  }
}
