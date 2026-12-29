import { fieldOptions, RELATION_TARGETS, relationTarget, type FieldDef } from "@/lib/core/custom-fields";
import { RelationPicker } from "./relation-picker";

export type Choice = { id: string; name: string };

const SEARCHED = new Set(RELATION_TARGETS.filter((t) => t.chain).map((t) => t.key));
/** Desde este tamaño, clientes y productos se buscan en el servidor: la lista no los trae todos. */
const LONG_LIST: Record<string, number> = { customer: 500, product: 1000 };

/**
 * Control de un campo personalizado según su tipo. Es el mismo en la cabecera y en las líneas:
 * con `name` se envía en el formulario; con `onChange` lo maneja quien lo dibuja (editor de líneas).
 */
export function FieldControl({ def, value, name, onChange, users = [], relations = {}, className, label, rows = 3, groupClassName = "", locked = [], productId }: {
  def: FieldDef; value: unknown; name?: string; onChange?: (value: unknown) => void;
  users?: Choice[]; relations?: Record<string, Choice[]>; className?: string; label?: string; rows?: number; groupClassName?: string;
  /** Relaciones que este rol ve pero no puede cambiar */ locked?: string[];
  /** En un lote: el producto elegido en su misma fila */ productId?: string;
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
    case "relation": {
      const target = relationTarget(def) ?? "customer", choices = relations[target] ?? [], current = choices.find((c) => c.id === text)?.name;
      if (locked.includes(target)) return <span className="block py-2 text-sm text-slate-600">{name && <input type="hidden" name={name} value={text} />}{current ?? "Lo elige quien tiene permiso"}</span>;
      if (!SEARCHED.has(target) && choices.length < (LONG_LIST[target] ?? Infinity)) return choose(choices);
      return <RelationPicker key={target === "lot" ? productId : undefined} target={target} value={text} valueName={current} name={name} onChange={onChange} label={label ?? def.label} productId={productId} />;
    }
    case "user": return choose(users);
    default: return <input type={def.type === "email" ? "email" : def.type === "url" ? "url" : def.type === "phone" ? "tel" : "text"} {...bind(text)} />;
  }
}
