import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input } from "@/components/ui";
import type { Campaign } from "@/lib/apps/sst/psychosocial/campaign";
import { INSTRUMENT_LABEL, INSTRUMENT_ORDER } from "@/lib/apps/sst/psychosocial/instruments";
import { saveCampaignAction } from "./actions";

const day = (d?: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

/** Datos de la aplicación y de la psicóloga responsable (los pide el formato de informe individual del manual). */
export function CampaignForm({ c, people, consentDefault, locked }: {
  c?: Campaign; people: { id: string; name: string; eligible: boolean }[]; consentDefault: string; locked?: boolean;
}) {
  const year = new Date().getFullYear();
  return (
    <ActionForm action={saveCampaignAction} className="space-y-5">
      {c && <input type="hidden" name="id" value={c.id} />}
      <Card title="Aplicación">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Nombre *" className="sm:col-span-3"><input name="name" required defaultValue={c?.name ?? `Evaluación de riesgo psicosocial ${year}`} className={input} /></Field>
          <Field label="Desde *"><input type="date" name="periodStart" required defaultValue={day(c?.periodStart)} className={input} /></Field>
          <Field label="Hasta *"><input type="date" name="periodEnd" required defaultValue={day(c?.periodEnd)} className={input} /></Field>
          <Field label="Grupo mínimo para mostrar resultados" hint="Ningún resultado de un grupo con menos personas se muestra"><input type="number" name="minGroupSize" min={5} max={50} defaultValue={c?.minGroupSize ?? 5} className={input} /></Field>
        </div>
        <fieldset className="mt-4">
          <legend className="mb-2 text-xs font-medium text-slate-600">Instrumentos</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {INSTRUMENT_ORDER.map((k) => (
              <label key={k} className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" name="instruments" value={k} defaultChecked={c ? c.instruments.includes(k) : true} disabled={k === "intralaboral" || locked} />
                {k === "intralaboral" && <input type="hidden" name="instruments" value={k} />}
                {locked && k !== "intralaboral" && c?.instruments.includes(k) && <input type="hidden" name="instruments" value={k} />}
                {INSTRUMENT_LABEL[k]}
              </label>
            ))}
          </div>
        </fieldset>
      </Card>
      <Card title="Psicóloga responsable">
        <p className="mb-3 text-xs text-slate-500">La batería la aplica e interpreta un psicólogo con posgrado en salud ocupacional y licencia vigente en SST (Res. 2646/2008 art. 10). Solo el usuario que elija aquí verá los resultados individuales, y necesita el permiso «Batería psicosocial: resultados individuales».</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Usuario en Workezt *" className="sm:col-span-3">
            <select name="psychologistUserId" defaultValue={c?.psychologistUserId ?? ""} className={input}>
              <option value="">Elegir…</option>
              {people.map((p) => <option key={p.id} value={p.id} disabled={!p.eligible}>{p.name}{p.eligible ? "" : " (sin el permiso)"}</option>)}
            </select>
          </Field>
          <Field label="Nombre completo *"><input name="psychologistName" defaultValue={c?.psychologistName} className={input} /></Field>
          <Field label="Cédula"><input name="psychologistDoc" defaultValue={c?.psychologistDoc} className={input} /></Field>
          <Field label="Profesión"><input name="psychologistProfession" defaultValue={c?.psychologistProfession ?? "Psicóloga"} className={input} /></Field>
          <Field label="Posgrado"><input name="psychologistPostgrad" defaultValue={c?.psychologistPostgrad} placeholder="Especialización en SST / salud ocupacional" className={input} /></Field>
          <Field label="Tarjeta profesional *"><input name="psychologistCard" defaultValue={c?.psychologistCard} className={input} /></Field>
          <Field label="Licencia en SST *"><input name="psychologistLicense" defaultValue={c?.psychologistLicense} className={input} /></Field>
          <Field label="Fecha de expedición de la licencia"><input type="date" name="psychologistLicenseDate" defaultValue={day(c?.psychologistLicenseDate)} className={input} /></Field>
        </div>
      </Card>
      <Card title="Carta de información y consentimiento informado">
        <p className="mb-2 text-xs text-slate-500">Cada trabajador la lee y acepta o rehúsa antes de responder. El texto propuesto cubre lo que exige el manual general de la batería (objetivo, procedimiento, uso de la información, confidencialidad, beneficios y riesgos, y la opción de no participar); la psicóloga lo puede reemplazar por el suyo. Una vez alguien firme, no se puede cambiar.</p>
        <textarea name="consentText" rows={14} defaultValue={c?.consentText || consentDefault} className={input} />
      </Card>
      <SubmitButton className={btn.primary}>{c ? "Guardar cambios" : "Crear aplicación"}</SubmitButton>
    </ActionForm>
  );
}
