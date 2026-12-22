import { ActionForm, type ActionResult } from "@/components/action-form";
import { SignatureField } from "@/components/signature-field";

/**
 * Carta de información y consentimiento informado (manual general 6.2): libre (acepta o rehúsa de forma explícita),
 * informado (el texto completo antes de responder) y con la constancia de que la información fue comprensible, junto al
 * nombre y la cédula. La firma dibujada es opcional; en la transcripción la psicóloga deja constancia del formato firmado.
 */
export function ConsentForm({ text, psychologist, action, byPsychologist = false, defaultName = "" }: {
  text: string; psychologist: string; action: (prev: ActionResult, form: FormData) => Promise<ActionResult>; byPsychologist?: boolean; defaultName?: string;
}) {
  const field = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-[15px]";
  return (
    <ActionForm action={action} className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Carta de información y consentimiento informado</h2>
        <p className="text-sm text-slate-500">Psicóloga responsable: {psychologist || "—"}</p>
      </div>
      <div className="max-h-96 space-y-3 overflow-y-auto rounded-xl bg-slate-50 p-4 text-[15px] leading-relaxed text-slate-800">
        {text.split(/\n\s*\n/).map((p, i) => <p key={i}>{p}</p>)}
      </div>
      {byPsychologist && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Transcripción: registre lo que el trabajador marcó y firmó en el formato en papel. Conserve el original con el cuestionario en la historia clínica ocupacional.</p>}
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-slate-900">¿La información anterior fue clara y comprensible?</legend>
        <label className="flex items-center gap-2 text-[15px]"><input type="radio" name="understood" value="si" required /> Sí, la entendí</label>
        <label className="flex items-center gap-2 text-[15px]"><input type="radio" name="understood" value="no" /> No, necesito aclaración</label>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-slate-900">Decisión</legend>
        <label className="flex items-center gap-2 text-[15px]"><input type="radio" name="decision" value="acepto" required /> Acepto participar de forma voluntaria en la evaluación</label>
        <label className="flex items-center gap-2 text-[15px]"><input type="radio" name="decision" value="no" /> No acepto participar</label>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium text-slate-700">Nombre completo<input name="name" required defaultValue={defaultName} className={field} /></label>
        <label className="text-sm font-medium text-slate-700">Número de cédula<input name="document" required className={field} /></label>
      </div>
      {!byPsychologist && <SignatureField name="signature" label="Firma (opcional)" />}
      <button type="submit" className="rounded-full bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-700">Registrar mi decisión</button>
    </ActionForm>
  );
}
