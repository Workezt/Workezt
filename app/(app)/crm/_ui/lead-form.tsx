import { ActionForm, SubmitButton } from "@/components/action-form";
import { RecordPicker } from "@/components/record-picker";
import { lookupCustomers } from "../../lookup-actions";
import { btn, Field, input } from "@/components/ui";
import { createLeadAction } from "../pipeline-actions";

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
      <Field label="Valor estimado"><input name="amount" type="number" min="0" step="1" className={input} /></Field>
      <Field label="Origen"><select name="source" className={input}><option value="">—</option>{sources.map((s) => <option key={s}>{s}</option>)}</select></Field>
      <Field label="Responsable"><select name="ownerId" defaultValue={me} className={input}><option value="">Asignación automática</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
      <Field label="Prioridad"><select name="priority" className={input}><option value="0">Normal</option><option value="1">★</option><option value="2">★★</option><option value="3">★★★</option></select></Field>
      <Field label="Etiquetas (separadas por coma)"><input name="tags" className={input} /></Field>
      <SubmitButton className={btn.primary}>{kind === "LEAD" ? "Crear prospecto" : "Crear oportunidad"}</SubmitButton>
      <label className="sm:col-span-2 lg:col-span-4"><span className="sr-only">Descripción</span><textarea name="description" rows={2} placeholder="Qué necesita, cómo llegó, notas…" className={input} /></label>
    </ActionForm>
  );
}
