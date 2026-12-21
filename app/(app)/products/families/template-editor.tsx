"use client";

import { useEffect, useRef, useState } from "react";

type Kind = "text" | "number" | "select";
type Item = { label: string; type: Kind; unit: string; options: string; required: boolean };
type Field = { label: string; type: Kind; unit?: string; options?: string[]; required?: boolean };

const field = "w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-[var(--ork-violet)]";
const clean = (s: string) => s.replace(/[:#*\n]/g, " ").replace(/\s+/g, " ").trim();

/** Mismo formato que entiende el servidor (parseTemplate): una línea por característica. */
function serialize(items: Item[]) {
  return items
    .filter((i) => clean(i.label))
    .map((i) => {
      const unit = i.type === "number" && clean(i.unit).replace(/[()]/g, "") ? ` (${clean(i.unit).replace(/[()]/g, "")})` : "";
      const opts = i.type === "select" ? i.options.split(",").map(clean).filter(Boolean).join(", ") : "";
      return `${clean(i.label).replace(/[()]/g, "")}${unit}${i.type === "number" ? "#" : ""}${i.required ? "*" : ""}${opts ? `: ${opts}` : ""}`;
    })
    .join("\n");
}

/** Editor visual de la plantilla: nombre, tipo y (si aplica) unidad u opciones. Sin sintaxis que aprender. */
export function TemplateEditor({ initial = [], disabled = false }: { initial?: Field[]; disabled?: boolean }) {
  const start = () => initial.map((f) => ({ label: f.label, type: f.type, unit: f.unit ?? "", options: (f.options ?? []).join(", "), required: !!f.required }));
  const [items, setItems] = useState<Item[]>(start);
  // Tras guardar con éxito el formulario se reinicia: el editor vuelve a su estado inicial (con error se conserva lo escrito)
  const anchor = useRef<HTMLInputElement>(null);
  const startRef = useRef(start);
  useEffect(() => { startRef.current = start; });
  useEffect(() => {
    const form = anchor.current?.form;
    if (!form) return;
    const onReset = (e: Event) => setTimeout(() => { if (!e.defaultPrevented) setItems(startRef.current()); }, 0);
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);
  const set = (i: number, patch: Partial<Item>) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  return (
    <div className="space-y-2">
      <input ref={anchor} type="hidden" name="template" value={serialize(items)} />
      {items.length === 0 && <p className="text-xs text-stone-500">Sin características. Agrega las que describen a estos productos: material, talla, registro sanitario…</p>}
      {items.map((it, i) => (
        <div key={i} className="grid grid-cols-[1fr_110px_auto] items-start gap-2 rounded-lg bg-stone-50 p-2">
          <input value={it.label} onChange={(e) => set(i, { label: e.target.value })} disabled={disabled} placeholder="Nombre (ej.: Material)" aria-label="Nombre de la característica" maxLength={40} className={field} />
          <select value={it.type} onChange={(e) => set(i, { type: e.target.value as Kind })} disabled={disabled} aria-label="Tipo de dato" className={field}>
            <option value="text">Texto</option>
            <option value="number">Número</option>
            <option value="select">Lista</option>
          </select>
          {!disabled && <button type="button" onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))} aria-label={`Quitar ${it.label || "característica"}`} className="rounded-lg px-2 py-1.5 text-stone-400 hover:bg-rose-50 hover:text-rose-700">✕</button>}
          {it.type === "number" && <input value={it.unit} onChange={(e) => set(i, { unit: e.target.value })} disabled={disabled} placeholder="Unidad (opcional): kg, mm, psi…" aria-label="Unidad" maxLength={12} className={`${field} col-span-2`} />}
          {it.type === "select" && <input value={it.options} onChange={(e) => set(i, { options: e.target.value })} disabled={disabled} placeholder="Opciones separadas por coma: S, M, L" aria-label="Opciones de la lista" className={`${field} col-span-2`} />}
          <label className="col-span-3 flex items-center gap-1.5 text-xs text-stone-600"><input type="checkbox" checked={it.required} onChange={(e) => set(i, { required: e.target.checked })} disabled={disabled} className="h-3.5 w-3.5 accent-[var(--ork-violet)]" /> Obligatoria al guardar un producto</label>
        </div>
      ))}
      {!disabled && items.length < 30 && (
        <button type="button" onClick={() => setItems((xs) => [...xs, { label: "", type: "text", unit: "", options: "", required: false }])} className="text-sm font-medium text-[var(--ork-violet)] hover:underline">+ Agregar característica</button>
      )}
    </div>
  );
}
