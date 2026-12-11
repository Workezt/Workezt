import { Field, input } from "@/components/ui";
import { DOC_ORIGINS } from "@/lib/apps/knowledge";

export type DocValues = { docCode?: string | null; processId?: string | null; origin?: string; issuer?: string | null; externalRef?: string | null; reviewDue?: Date | null };

/** Campos de control documental (ISO 9001 7.5): código, proceso, origen, emisor externo y próxima revisión. */
export function DocFields({ processes, values = {}, compact = false }: { processes: { id: string; code: string; name: string }[]; values?: DocValues; compact?: boolean }) {
  return (
    <div className={`grid gap-4 ${compact ? "" : "sm:grid-cols-3"}`}>
      <Field label="Código" hint="Vacío y con proceso: se asigna solo (PR-GC-01)"><input name="docCode" maxLength={40} defaultValue={values.docCode ?? ""} placeholder="PR-GC-01" className={`${input} uppercase`} /></Field>
      <Field label="Proceso del SGC">
        <select name="processId" defaultValue={values.processId ?? ""} className={input}>
          <option value="">{processes.length ? "—" : "Sin mapa de procesos"}</option>
          {processes.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
        </select>
      </Field>
      <Field label="Origen">
        <select name="origin" defaultValue={values.origin ?? "INTERNAL"} className={input}>{DOC_ORIGINS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
      </Field>
      <Field label="Emisor (si es externo)"><input name="issuer" maxLength={160} defaultValue={values.issuer ?? ""} placeholder="ICONTEC, Ministerio del Trabajo, el cliente…" className={input} /></Field>
      <Field label="Edición, número o enlace"><input name="externalRef" maxLength={300} defaultValue={values.externalRef ?? ""} placeholder="NTC-ISO 9001:2015 · Decreto 1072 de 2015" className={input} /></Field>
      <Field label="Próxima revisión" hint="Al aprobar sin fecha se fija a un año"><input name="reviewDue" type="date" defaultValue={values.reviewDue ? values.reviewDue.toISOString().slice(0, 10) : ""} className={input} /></Field>
    </div>
  );
}
