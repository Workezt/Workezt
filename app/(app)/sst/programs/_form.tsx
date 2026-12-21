import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input } from "@/components/ui";
import { MONTHS, type ProgramData } from "@/lib/apps/sst/management";
import { saveProgram } from "../actions";

const BLANK = ["new-1", "new-2", "new-3"];

/** Ficha del programa (código, objetivo, metas, indicadores) y sus actividades con los meses programados. */
export function ProgramForm({ id, year, p }: { id?: string; year: number; p?: ProgramData }) {
  const acts = [...(p?.activities ?? []), ...BLANK.map((k) => ({ id: k, activity: "", owner: "", months: [] as number[] }))];
  return (
    <ActionForm action={saveProgram} className="space-y-5">
      {id && <input type="hidden" name="id" value={id} />}
      <input type="hidden" name="year" value={year} />
      <Card title="Ficha del programa">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Nombre *" className="sm:col-span-2"><input name="name" required defaultValue={p?.name} className={input} /></Field>
          <Field label="Código"><input name="code" defaultValue={p?.code} className={input} /></Field>
          <Field label="Versión"><input name="version" defaultValue={p?.version ?? "1"} className={input} /></Field>
          <Field label="Objetivo" className="sm:col-span-2"><textarea name="objective" rows={3} defaultValue={p?.objective} className={input} /></Field>
          <Field label="Alcance" className="sm:col-span-2"><input name="scope" defaultValue={p?.scope} className={input} /></Field>
          <Field label="Responsable"><input name="owner" defaultValue={p?.owner} className={input} /></Field>
          <Field label="Seguimiento"><input name="follow" defaultValue={p?.follow} className={input} /></Field>
        </div>
      </Card>
      <Card title="Indicadores y metas">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Meta de cumplimiento (%)" hint="Ejecutadas ÷ programadas"><input name="goalCompliance" type="number" min={0} max={100} defaultValue={p?.goalCompliance ?? 95} className={input} /></Field>
          <Field label="Meta de cubrimiento (%)"><input name="goalCoverage" type="number" min={0} max={100} defaultValue={p?.goalCoverage ?? 80} className={input} /></Field>
          <Field label="Meta de eficacia (%)" hint="Si la eficacia es una razón"><input name="goalEfficacy" type="number" min={0} max={100} defaultValue={p?.goalEfficacy ?? 90} className={input} /></Field>
          <Field label="Cubrimiento: numerador"><input name="coverageNum" defaultValue={p?.coverageNum ?? "Personas participantes"} className={input} /></Field>
          <Field label="Cubrimiento: denominador"><input name="coverageDen" defaultValue={p?.coverageDen ?? "Personal total"} className={input} /></Field>
          <Field label="Eficacia: tipo">
            <select name="efficacyType" defaultValue={p?.efficacyType ?? "razon"} className={input}>
              <option value="razon">Razón (cerradas ÷ identificadas)</option>
              <option value="conteo">Conteo contra un límite</option>
            </select>
          </Field>
          <Field label="Eficacia: numerador o qué se cuenta"><input name="efficacyNum" defaultValue={p?.efficacyNum ?? "Desviaciones del programa cerradas"} className={input} /></Field>
          <Field label="Eficacia: denominador (razón)"><input name="efficacyDen" defaultValue={p?.efficacyDen ?? "Desviaciones del programa identificadas"} className={input} /></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Conteo: comparación">
              <select name="efficacyOp" defaultValue={p?.efficacyOp ?? "<"} className={input}><option value="<">menor que</option><option value="<=">hasta</option><option value=">=">al menos</option></select>
            </Field>
            <Field label="Conteo: límite"><input name="efficacyLimit" type="number" min={0} defaultValue={p?.efficacyLimit ?? 1} className={input} /></Field>
          </div>
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" name="battery" defaultChecked={!!p?.battery} />
          Incluye la batería de riesgo psicosocial (Res. 2764/2022): avisa si no se aplica en el mes programado
        </label>
      </Card>
      <Card title="Actividades y meses programados" padded={false}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--ork-rule)] text-left text-[11px] uppercase tracking-wide text-slate-500">
                <th className="px-3 py-2">Actividad</th><th className="px-3 py-2">Responsable</th>
                {MONTHS.map((m) => <th key={m} className="px-1 py-2 text-center">{m.slice(0, 3)}</th>)}
              </tr>
            </thead>
            <tbody>
              {acts.map((a) => (
                <tr key={a.id} className="border-b border-[var(--ork-rule)] last:border-0">
                  <td className="px-3 py-1.5">
                    <input type="hidden" name="act.id" value={a.id} />
                    <input name="act.activity" defaultValue={a.activity} placeholder={a.id.startsWith("new") ? "Nueva actividad" : ""} aria-label="Actividad" className={`${input} min-w-[16rem]`} />
                  </td>
                  <td className="px-3 py-1.5"><input name="act.owner" defaultValue={a.owner} aria-label="Responsable" className={`${input} min-w-[9rem]`} /></td>
                  {MONTHS.map((m, i) => (
                    <td key={m} className="px-1 py-1.5 text-center">
                      <input type="checkbox" name={`act.m.${a.id}`} value={i + 1} defaultChecked={a.months.includes(i + 1)} aria-label={`${a.activity || "Nueva actividad"}: ${m}`} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="px-4 py-3 text-xs text-slate-500">Deja el nombre vacío para quitar una actividad. Las que ya tienen ejecuciones no se pueden quitar. Guarda para agregar más filas.</p>
      </Card>
      <SubmitButton className={btn.primary}>{id ? "Guardar programa" : "Crear programa"}</SubmitButton>
    </ActionForm>
  );
}
