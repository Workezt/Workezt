/** Barras horizontales simples (sin librería): etiqueta, barra proporcional y valor. */
export function Bars({ rows, format = (v) => String(v) }: { rows: { label: string; value: number; hint?: string; tone?: "violet" | "emerald" | "rose" | "slate" }[]; format?: (v: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const color = { violet: "bg-[var(--ork-violet)]", emerald: "bg-emerald-500", rose: "bg-rose-400", slate: "bg-slate-400" };
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[minmax(90px,160px)_1fr_auto] items-center gap-3 text-sm">
          <span className="truncate text-stone-700" title={r.label}>{r.label}</span>
          <span className="h-2.5 rounded-full bg-stone-100"><span className={`block h-2.5 rounded-full ${color[r.tone ?? "violet"]}`} style={{ width: `${Math.max(2, (r.value / max) * 100)}%` }} /></span>
          <span className="text-right tabular-nums text-stone-800">{format(r.value)}{r.hint && <span className="ml-1 text-xs text-stone-500">{r.hint}</span>}</span>
        </li>
      ))}
    </ul>
  );
}
