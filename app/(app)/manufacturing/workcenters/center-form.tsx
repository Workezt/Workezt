"use client";

import Link from "next/link";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Field, input } from "@/components/ui-base";
import { saveWorkCenter } from "../actions";

type Choice = { id: string; name: string };
type Value = { id: string; code: string; name: string; kind: string; brand: string | null; model: string | null; location: string | null; costPerHour: number; capacity: number; active: boolean; parentId: string | null; memberIds: string[]; hoursPerDay: number; alertDays: number | null };

export function CenterForm({ kinds, areas, people, back, value: v }: { back: string; kinds: Record<string, string>; areas: Choice[]; people: Choice[]; value?: Value }) {
  const [kind, setKind] = useState(v?.kind ?? "GENERAL"), area = kind === "AREA";
  return (
    <ActionForm action={saveWorkCenter} className="space-y-3">
      {v && <input type="hidden" name="id" value={v.id} />}
      <Field label="Código *"><input name="code" defaultValue={v?.code} required className={input} /></Field>
      <Field label="Nombre *"><input name="name" defaultValue={v?.name} required className={input} /></Field>
      {/* Sin «value»: al guardar, el formulario se reinicia y un campo controlado volvería a la primera opción */}
      <Field label="Tipo"><select name="kind" defaultValue={kind} onChange={(e) => setKind(e.target.value)} className={input}>{Object.entries(kinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      {area ? (
        <fieldset className="rounded-xl border border-slate-200 p-3">
          <legend className="px-1 text-xs text-slate-500">Personas del área (opcional)</legend>
          <input type="hidden" name="members" value="1" />
          <div className="max-h-44 space-y-1.5 overflow-y-auto">{people.map((p) => <label key={p.id} className="flex items-center gap-2 text-sm"><input type="checkbox" name="memberIds" value={p.id} defaultChecked={v?.memberIds.includes(p.id)} className="h-4 w-4" />{p.name}</label>)}</div>
        </fieldset>
      ) : (
        <>
          {areas.length > 0 && <Field label="Dentro del área"><select name="parentId" defaultValue={v?.parentId ?? ""} className={input}><option value="">Ninguna (centro suelto)</option>{areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Marca"><input name="brand" defaultValue={v?.brand ?? ""} className={input} /></Field>
            <Field label="Modelo"><input name="model" defaultValue={v?.model ?? ""} className={input} /></Field>
          </div>
        </>
      )}
      <Field label="Ubicación"><input name="location" defaultValue={v?.location ?? ""} className={input} /></Field>
      <Field label="Costo por hora" hint={area ? "De una persona o puesto, no de toda el área. Si la máquina usada tiene su propio costo, se usa el de la máquina." : undefined}><input name="costPerHour" type="number" min="0" step="any" defaultValue={v?.costPerHour} className={input} /></Field>
      <Field label="Trabajos a la vez" hint={area ? "Cuántas personas o puestos trabajan al mismo tiempo." : undefined}><input name="capacity" type="number" min="1" defaultValue={v?.capacity ?? 1} className={input} /></Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Horas al día"><input name="hoursPerDay" type="number" min="0.5" max="24" step="0.5" defaultValue={v?.hoursPerDay ?? 8} className={input} /></Field>
        <Field label="Avisar si pasa de (días)" hint="Vacío: no avisa."><input name="alertDays" type="number" min="1" step="1" defaultValue={v?.alertDays ?? ""} className={input} /></Field>
      </div>
      {v && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={v.active} className="h-4 w-4" /> Activo (aparece al programar y registrar)</label>}
      <div className="flex gap-2"><SubmitButton className={btn.primary}>{v ? "Guardar" : "Crear"}</SubmitButton><Link href={back} className={btn.secondary}>Cerrar</Link></div>
    </ActionForm>
  );
}
