import { ActionForm, SubmitButton } from "@/components/action-form";
import { RecordPicker } from "@/components/record-picker";
import { lookupCustomers } from "../../lookup-actions";
import { btn, Field, input } from "@/components/ui";
import { createLeadAction } from "../pipeline-actions";
import { QUALIFICATIONS } from "@/lib/apps/crm-pipeline";
import { CONSENT_CHANNELS } from "@/lib/apps/crm";

/** Alta rápida de prospecto u oportunidad (kind). Cliente existente opcional; si no, datos de contacto. */
export function LeadForm({ kind, users, sources, me, customer }: { kind: "LEAD" | "OPPORTUNITY"; users: { id: string; name: string }[]; sources: string[]; me: string; customer?: { id: string; name: string } | null }) {
  return (
    <ActionForm action={createLeadAction} className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <input type="hidden" name="kind" value={kind} />
      <Field label="Título"><input name="title" required placeholder="p. ej. 200 tanques para planta Cali" className={input} /></Field>
      <Field label="Cliente existente (opcional)"><RecordPicker name="customerId" label="Cliente" search={lookupCustomers} initial={customer ?? null} /></Field>
      <Field label="Empresa"><input name="companyName" className={input} /></Field>
      <Field label="Persona de contacto"><input name="contactName" className={input} /></Field>
      <Field label="Correo"><input name="email" type="email" className={input} /></Field>
      <Field label="Teléfono / WhatsApp"><input name="phone" className={input} /></Field>
      <Field label="NIT o cédula"><input name="taxId" placeholder="900123456-7" className={input} /></Field>
      <Field label="Ciudad"><input name="city" maxLength={80} className={input} /></Field>
      <Field label="Campaña"><input name="campaign" maxLength={120} placeholder="p. ej. Feria Expoempaque" className={input} /></Field>
      <Field label="Producto o servicio de interés"><input name="productInterest" maxLength={160} className={input} /></Field>
      <Field label="Calificación"><select name="qualification" className={input}><option value="">Sin calificar</option>{Object.entries(QUALIFICATIONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <Field label="Valor estimado"><input name="amount" type="number" min="0" step="1" className={input} /></Field>
      <Field label="Origen"><select name="source" className={input}><option value="">—</option>{sources.map((s) => <option key={s}>{s}</option>)}</select></Field>
      <Field label="Responsable"><select name="ownerId" defaultValue={me} className={input}><option value="">Asignación automática</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
      <Field label="Prioridad"><select name="priority" className={input}><option value="0">Normal</option><option value="1">★</option><option value="2">★★</option><option value="3">★★★</option></select></Field>
      <Field label="Etiquetas (separadas por coma)"><input name="tags" className={input} /></Field>
      <div className="sm:col-span-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-slate-200 px-3 py-2 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" name="dataConsent" className="h-4 w-4" /> Autorizó el tratamiento de sus datos (Ley 1581)</label>
        <select name="dataConsentChannel" aria-label="Cómo autorizó" defaultValue="" className={`${input} max-w-[14rem] py-1`}><option value="">¿Cómo autorizó?</option>{Object.entries(CONSENT_CHANNELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </div>
      <SubmitButton className={btn.primary}>{kind === "LEAD" ? "Crear prospecto" : "Crear oportunidad"}</SubmitButton>
      <label className="sm:col-span-2 lg:col-span-4"><span className="sr-only">Descripción</span><textarea name="description" rows={2} placeholder="Qué necesita, cómo llegó, notas…" className={input} /></label>
    </ActionForm>
  );
}
