import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Field, input } from "@/components/ui";
import Link from "@/components/plink";
import { DOC_TYPES, POLICY_LABEL, POLICIES } from "@/lib/apps/visits/engine";
import { coDay } from "@/lib/apps/sst/dates";
import type { Prisma } from "@/lib/generated/prisma/client";
import { saveVisit } from "./actions";

type Visit = Prisma.VisitGetPayload<object>;
const time = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "America/Bogota" });

/** Agendar o editar una visita. Las políticas por punto vienen en «Inmediato» salvo que el área pida confirmación. */
export function VisitForm({ visit, sites, units, people, defaults }: {
  visit?: Visit | null;
  sites: { id: string; name: string }[];
  units: { id: string; name: string }[];
  people: { id: string; name: string; departmentId: string | null }[];
  defaults: { hostId: string; departmentId: string | null; date?: string };
}) {
  const v = visit;
  return (
    <ActionForm action={saveVisit} className="space-y-6">
      {v && <input type="hidden" name="id" value={v.id} />}
      <fieldset className="space-y-4">
        <legend className="text-sm font-semibold text-slate-900">¿Quién viene?</legend>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Nombres"><input name="firstName" required defaultValue={v?.firstName} className={input} autoComplete="off" /></Field>
          <Field label="Apellidos"><input name="lastName" required defaultValue={v?.lastName} className={input} autoComplete="off" /></Field>
          <Field label="Documento" hint="Opcional. Si lo escribes, recepción comprobará que sea la misma persona.">
            <div className="flex gap-2">
              <select name="docType" defaultValue={v?.docType ?? "CC"} className={`${input} w-24`}>{DOC_TYPES.map((d) => <option key={d}>{d}</option>)}</select>
              <input name="docNumber" defaultValue={v?.docNumber ?? ""} className={input} inputMode="numeric" autoComplete="off" />
            </div>
          </Field>
          <Field label="Empresa que representa"><input name="company" defaultValue={v?.company ?? ""} className={input} /></Field>
          <Field label="Placa del vehículo"><input name="plate" defaultValue={v?.plate ?? ""} className={input} placeholder="Si llega en vehículo" /></Field>
        </div>
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="text-sm font-semibold text-slate-900">¿Cuándo, dónde y con quién?</legend>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Fecha"><input type="date" name="date" required min={v ? undefined : coDay()} defaultValue={v ? coDay(v.scheduledAt) : defaults.date ?? coDay()} className={input} /></Field>
          <Field label="Hora"><input type="time" name="time" required defaultValue={v ? time(v.scheduledAt) : "09:00"} className={input} /></Field>
          <Field label="Duración (minutos)"><input type="number" name="durationMin" min={5} max={1440} step={5} defaultValue={v?.durationMin ?? 60} className={input} /></Field>
          <Field label="Sede">
            <select name="siteId" required defaultValue={v?.siteId ?? sites[0]?.id} className={input}>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
          </Field>
          <Field label="Departamento que recibe">
            <select name="departmentId" defaultValue={v?.departmentId ?? defaults.departmentId ?? ""} className={input}>
              <option value="">Sin departamento</option>
              {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </Field>
          <Field label="Prioridad" hint="Ordena la atención; no da acceso.">
            <select name="priority" defaultValue={v?.priority ?? "MEDIA"} className={input}><option value="ALTA">Alta</option><option value="MEDIA">Media</option><option value="BAJA">Baja</option></select>
          </Field>
          <Field label="Quién lo atiende">
            <select name="hostId" required defaultValue={v?.hostId ?? defaults.hostId} className={input}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          </Field>
          <Field label="Suplente" hint="Recibe los avisos si el anfitrión no está.">
            <select name="substituteId" defaultValue={v?.substituteId ?? ""} className={input}><option value="">Sin suplente</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          </Field>
        </div>
        <Field label="Motivo de la visita"><input name="reason" required defaultValue={v?.reason} className={input} placeholder="p. ej. Reunión de seguimiento del contrato" /></Field>
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="text-sm font-semibold text-slate-900">Al llegar</legend>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Ingreso a las instalaciones">
            <select name="entryPolicy" defaultValue={v?.entryPolicy ?? "IMMEDIATE"} className={input}>{POLICIES.map((p) => <option key={p} value={p}>{POLICY_LABEL[p]}</option>)}</select>
          </Field>
          <Field label="Paso hacia el anfitrión" hint="«No permitir»: lo atienden en recepción.">
            <select name="hostPolicy" defaultValue={v?.hostPolicy ?? "IMMEDIATE"} className={input}>{POLICIES.map((p) => <option key={p} value={p}>{POLICY_LABEL[p]}</option>)}</select>
          </Field>
        </div>
        <div className="flex flex-wrap gap-6 text-sm text-slate-700">
          <label className="flex items-center gap-2"><input type="checkbox" name="escort" defaultChecked={v?.escort} /> Requiere acompañamiento</label>
          <label className="flex items-center gap-2"><input type="checkbox" name="requireEpsArl" defaultChecked={v?.requireEpsArl} /> Exigir EPS y ARL (trabajos o zonas de riesgo)</label>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Equipos que traerá"><input name="expectedEquipment" defaultValue={v?.expectedEquipment ?? ""} className={input} placeholder="p. ej. Portátil y proyector" /></Field>
          <Field label="Recomendación para recepción"><input name="recommendation" defaultValue={v?.recommendation ?? ""} className={input} placeholder="p. ej. Entregarle casco y chaleco" /></Field>
        </div>
      </fieldset>

      <div className="flex gap-2">
        <SubmitButton className={btn.primary}>{v ? "Guardar cambios" : "Agendar visita"}</SubmitButton>
        <Link href={v ? `/visits/${v.id}` : "/visits/agenda"} className={btn.secondary}>Cancelar</Link>
      </div>
    </ActionForm>
  );
}
