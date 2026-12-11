/** Tendencia mensual con línea de meta (SVG del servidor, sin JavaScript). Los meses sin datos quedan como hueco. */
export function Spark({ values, goal, unit, labels }: { values: (number | null)[]; goal?: number | null; unit: string; labels?: string[] }) {
  const W = 220, H = 48, P = 4;
  const nums = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (!nums.length) return <div className="flex h-12 items-center text-xs text-slate-400">Sin datos en el periodo</div>;
  const top = Math.max(...nums, goal ?? 0, unit === "%" ? 100 : 1);
  const bottom = Math.min(0, ...nums);
  const x = (i: number) => P + (i * (W - 2 * P)) / Math.max(1, values.length - 1);
  const y = (v: number) => H - P - ((v - bottom) * (H - 2 * P)) / Math.max(1e-9, top - bottom);
  const segs: string[] = [];
  let cur = "";
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) { if (cur) segs.push(cur); cur = ""; return; }
    cur += `${cur ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
  });
  if (cur) segs.push(cur);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-12 w-full" role="img" aria-label="Tendencia mensual">
      {goal !== null && goal !== undefined && <line x1={P} x2={W - P} y1={y(goal)} y2={y(goal)} stroke="#94a3b8" strokeDasharray="3 3" strokeWidth={1} />}
      {segs.map((d, i) => <path key={i} d={d} fill="none" stroke="var(--ork-violet)" strokeWidth={1.75} />)}
      {values.map((v, i) => v !== null && Number.isFinite(v) && (
        <circle key={i} cx={x(i)} cy={y(v)} r={2} fill="var(--ork-violet)"><title>{`${labels?.[i] ?? ""} ${v}${unit === "%" ? " %" : ""}`}</title></circle>
      ))}
    </svg>
  );
}
