import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input } from "@/components/ui";
import { AUTO_LABEL, meetsGoal, MONTHS, type IndicatorData, type IndicatorRow } from "@/lib/apps/sst/management";
import { loadSstTemplate, saveIndicator } from "../actions";

const fmt = (v: number | null, unit: string) => (v == null ? "·" : `${v.toLocaleString("es-CO", { maximumFractionDigits: 2 })}${unit === "pct" ? "%" : ""}`);
const goalText = (d: Pick<IndicatorData, "op" | "goal" | "unit">) => `${d.op === ">=" ? "≥" : d.op === "<=" ? "≤" : d.op} ${d.goal}${d.unit === "pct" ? " %" : ""}`;

/** Tablero de indicadores del SG-SST con meta: valores por mes, calculados o registrados. */
export function IndicatorBoard({ year, rows, canWrite }: { year: number; rows: IndicatorRow[]; canWrite: boolean }) {
  if (!rows.length) {
    return (
      <Card title={`Indicadores del SG-SST ${year}`} className="mb-6">
        <p className="text-sm text-slate-600">No hay indicadores con meta para {year}.</p>
        {canWrite && (
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <ActionForm action={loadSstTemplate}>
              <input type="hidden" name="year" value={year} />
              <SubmitButton className={btn.primary} pendingText="Cargando…">Cargar plantilla base {year}</SubmitButton>
            </ActionForm>
            <Link href={`/sst/indicators?year=${year}&ind=new`} className={btn.secondary}>Nuevo indicador</Link>
          </div>
        )}
        <p className="mt-3 text-xs text-slate-500">La plantilla trae 15 indicadores de estructura, proceso y resultado. Diez se calculan solos con el plan, el presupuesto, los accidentes y el ausentismo.</p>
      </Card>
    );
  }
  return (
    <Card title={`Indicadores del SG-SST ${year}`} padded={false} className="mb-6">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--ork-rule)] text-left text-[11px] uppercase tracking-wide text-slate-500">
              <th className="px-3 py-2">Indicador</th><th className="px-2 py-2">Meta</th>
              {MONTHS.map((m) => <th key={m} className="px-1 py-2 text-right">{m.slice(0, 3)}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-[var(--ork-rule)] last:border-0">
                <td className="px-3 py-2">
                  {canWrite ? <Link href={`/sst/indicators?year=${year}&ind=${r.id}`} className="font-medium hover:text-[var(--ork-violet)]">{r.data.name}</Link> : <span className="font-medium">{r.data.name}</span>}
                  <p className="text-xs text-slate-400">{r.data.formula}</p>
                  <p className="text-[11px] text-slate-400">{r.data.auto ? <Badge tone="cyan">Automático · {AUTO_LABEL[r.data.auto]}</Badge> : <span>Se registra · {r.data.frequency}</span>}</p>
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-xs">{goalText(r.data)}</td>
                {r.values.map((v, i) => {
                  const ok = meetsGoal(r.data, v);
                  return <td key={i} className={`px-1 py-2 text-right text-xs tabular-nums ${ok == null ? "text-slate-300" : ok ? "text-emerald-700" : "font-semibold text-rose-600"}`}>{fmt(v, r.data.unit)}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <p className="text-xs text-slate-500">Verde cumple la meta; rojo no cumple. {canWrite && "Toca un indicador para editar su ficha o registrar sus valores."}</p>
        {canWrite && <Link href={`/sst/indicators?year=${year}&ind=new`} className={btn.small}>Nuevo indicador</Link>}
      </div>
    </Card>
  );
}

export function IndicatorForm({ year, row }: { year: number; row?: IndicatorRow }) {
  const d = row?.data;
  return (
    <Card title={d ? `Editar: ${d.name}` : "Nuevo indicador"} className="mb-6 border-[var(--ork-violet)]">
      <ActionForm action={saveIndicator} className="space-y-4">
        {row && <input type="hidden" name="id" value={row.id} />}
        <input type="hidden" name="year" value={year} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Nombre *" className="sm:col-span-2"><input name="name" required defaultValue={d?.name} className={input} /></Field>
          <Field label="Proceso"><input name="process" defaultValue={d?.process} className={input} /></Field>
          <Field label="Objetivo del SG-SST" className="sm:col-span-3"><textarea name="objective" rows={2} defaultValue={d?.objective} className={input} /></Field>
          <Field label="Fórmula" className="sm:col-span-2"><input name="formula" defaultValue={d?.formula} className={input} /></Field>
          <Field label="Frecuencia">
            <select name="frequency" defaultValue={d?.frequency ?? "Mensual"} className={input}>{["Mensual", "Trimestral", "Semestral", "Anual", "Anual (acumulado)"].map((f) => <option key={f}>{f}</option>)}</select>
          </Field>
          <Field label="Comparación *">
            <select name="op" defaultValue={d?.op ?? ">="} className={input}><option value=">=">Mayor o igual a la meta</option><option value="<=">Menor o igual a la meta</option><option value="<">Menor que la meta</option><option value=">">Mayor que la meta</option></select>
          </Field>
          <Field label="Meta *"><input name="goal" type="number" step="any" required defaultValue={d?.goal} className={input} /></Field>
          <Field label="Unidad">
            <select name="unit" defaultValue={d?.unit ?? "pct"} className={input}><option value="pct">Porcentaje</option><option value="num">Número</option></select>
          </Field>
          <Field label="Fuente de la información"><input name="source" defaultValue={d?.source} className={input} /></Field>
          <Field label="A quién se comunica"><input name="who" defaultValue={d?.who} className={input} /></Field>
          <Field label="Requisito legal"><input name="norm" defaultValue={d?.norm} className={input} /></Field>
          <Field label="Descripción" className="sm:col-span-3"><input name="description" defaultValue={d?.description} className={input} /></Field>
          <Field label="Interpretación" className="sm:col-span-2"><input name="reading" defaultValue={d?.reading} className={input} /></Field>
          <Field label="Límite de alerta"><input name="limit" defaultValue={d?.limit} className={input} /></Field>
        </div>
        {d?.auto ? (
          <p className="rounded-lg bg-cyan-50 px-3 py-2 text-xs text-cyan-900">Este indicador se calcula solo con {AUTO_LABEL[d.auto].toLowerCase()}: no se registran valores a mano.</p>
        ) : row && (
          <div>
            <p className="mb-2 text-sm font-medium text-slate-700">Valores por mes {d?.unit === "pct" ? "(en %)" : ""}</p>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-12">
              {MONTHS.map((m, i) => <Field key={m} label={m.slice(0, 3)}><input name={`v.${i + 1}`} type="number" step="any" min={0} defaultValue={d?.values?.[String(i + 1)] ?? ""} className={`${input} px-2`} /></Field>)}
            </div>
          </div>
        )}
        <div className="flex gap-2">
          <SubmitButton className={btn.primary}>Guardar indicador</SubmitButton>
          <Link href={`/sst/indicators?year=${year}`} className={btn.secondary}>Cancelar</Link>
        </div>
      </ActionForm>
    </Card>
  );
}
