"use client";

import { useState } from "react";
import { addTransition } from "@/app/(app)/studio/actions";
import type { GuardField } from "@/lib/apps/workflow-editor";
import type { Condition } from "@/lib/core/conditions";
import { fieldOptions, type FieldDef } from "@/lib/core/custom-fields";
import type { TransitionRules } from "@/lib/core/transition-rules";
import { ActionForm, SubmitButton } from "./action-form";
import { ConditionBuilder } from "./condition-builder";
import type { Choice } from "./field-control";
import { btn, Field, input } from "./ui-base";

export type EditorData = {
  workflowId: string; states: { key: string; label: string }[]; roles: { key: string; name: string }[]; permissions: { key: string; label: string }[]; fields: GuardField[];
  /** Solo objetos del Builder */ askable: { key: string; label: string }[]; lineDefs: FieldDef[]; users: Choice[]; relations: Record<string, Choice[]>;
};
export type EditableTransition = {
  id: string; label: string; fromKey: string; toKey: string; permission: string;
  /** null: condición más compleja que lo que muestra el editor (se conserva) */ guard: { mode: "all" | "any"; list: Condition[] } | null; guardText: string;
  approval: { mode: "none" | "always" | "when" | "keep"; field?: string; op?: string; value?: string; role?: string; pendingState?: string; text?: string };
  rules: TransitionRules;
};

const box = "space-y-2 rounded-lg border border-slate-200 p-3", legend = "px-1 text-xs font-medium text-slate-500";

function Fields({ d, t }: { d: EditorData; t?: EditableTransition }) {
  const [approval, setApproval] = useState(t?.approval.mode ?? "none");
  const [keep, setKeep] = useState(t?.guard === null);
  const [reserved, setReserved] = useState(!!t?.rules.roles?.length);
  const [lines, setLines] = useState(!!t?.rules.lines);
  const [lineField, setLineField] = useState(t?.rules.lines?.field ?? "");
  const numeric = d.fields.filter((f) => f.type === "number" || f.type === "currency");
  const lineDef = d.lineDefs.find((x) => x.key === lineField);
  const permissions = t?.permission && !d.permissions.some((p) => p.key === t.permission) ? [...d.permissions, { key: t.permission, label: t.permission }] : d.permissions;
  return (
    <>
      <input type="hidden" name="workflowId" value={d.workflowId} />
      {t && <input type="hidden" name="id" value={t.id} />}
      <Field label="Nombre de la acción *"><input name="label" required defaultValue={t?.label} className={input} /></Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Desde"><select name="fromKey" defaultValue={t?.fromKey ?? d.states[0]?.key} className={input}><option value="*">Cualquiera</option>{d.states.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></Field>
        <Field label="Hacia"><select name="toKey" defaultValue={t?.toKey ?? d.states[1]?.key} className={input}>{d.states.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></Field>
      </div>
      <fieldset className={box}>
        <legend className={legend}>Quién puede hacerlo</legend>
        <select name="permission" aria-label="Permiso necesario" defaultValue={t ? t.permission : d.permissions[0]?.key} className={input}>{t && !t.permission && <option value="">Quien puede editar estos registros</option>}{permissions.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="rolesOn" checked={reserved} onChange={(e) => setReserved(e.target.checked)} /> Solo estos roles</label>
        {reserved && (
          <div className="space-y-1 pl-6 text-sm">
            {d.roles.filter((r) => r.key !== "OWNER").map((r) => <label key={r.key} className="flex items-center gap-2"><input type="checkbox" name="roles" value={r.key} defaultChecked={t?.rules.roles?.includes(r.key)} /> {r.name}</label>)}
            <p className="text-xs text-slate-500">Además necesitan el permiso de arriba. El Propietario siempre puede.</p>
          </div>
        )}
      </fieldset>
      <fieldset className={box}>
        <legend className={legend}>Condiciones (opcional)</legend>
        {keep ? (
          <div className="space-y-1.5 text-sm"><input type="hidden" name="guardKeep" value="1" /><p>{t?.guardText}</p><button type="button" className={btn.small} onClick={() => setKeep(false)}>Reemplazar</button></div>
        ) : <ConditionBuilder name="conditions" fields={d.fields} states={d.states} users={d.users} relations={d.relations} initial={t?.guard ?? { mode: "all", list: [] }} />}
      </fieldset>
      {d.askable.length > 0 && (
        <fieldset className={box}>
          <legend className={legend}>Pedir al hacerlo (opcional)</legend>
          <p className="text-xs text-slate-500">Se exige cada vez y queda en el historial. Por ejemplo, el motivo de una devolución.</p>
          <div className="max-h-40 space-y-1 overflow-y-auto text-sm">{d.askable.map((f) => <label key={f.key} className="flex items-center gap-2"><input type="checkbox" name="ask" value={f.key} defaultChecked={t?.rules.ask?.includes(f.key)} /> {f.label}</label>)}</div>
        </fieldset>
      )}
      {d.lineDefs.length > 0 && (
        <fieldset className={box}>
          <legend className={legend}>Líneas (opcional)</legend>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="linesOn" checked={lines} onChange={(e) => setLines(e.target.checked)} /> Exigir al menos una línea</label>
          {lines && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Donde"><select name="lineField" value={lineField} onChange={(e) => setLineField(e.target.value)} className={input}><option value="">Cualquier línea</option>{d.lineDefs.filter((x) => ["text", "select", "multiselect"].includes(x.type)).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></Field>
                {lineDef && <Field label="Sea">{lineDef.type === "text"
                  ? <input name="lineValue" defaultValue={t?.rules.lines?.value} className={input} />
                  : <select key={lineField} name="lineValue" defaultValue={t?.rules.lines?.value} className={input}>{fieldOptions(lineDef).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>}</Field>}
              </div>
              <p className="text-xs text-slate-500">Con estos campos llenos:</p>
              <div className="space-y-1 text-sm">{d.lineDefs.filter((x) => x.key !== lineField).map((x) => <label key={x.key} className="flex items-center gap-2"><input type="checkbox" name="lineRequired" value={x.key} defaultChecked={t?.rules.lines?.required.includes(x.key)} /> {x.label}</label>)}</div>
            </>
          )}
        </fieldset>
      )}
      <fieldset className="space-y-2 rounded-lg border border-amber-200 bg-amber-50/40 p-3">
        <legend className="px-1 text-xs font-medium text-amber-700">Aprobación</legend>
        <select name="approvalMode" aria-label="Cuándo pide aprobación" value={approval} onChange={(e) => setApproval(e.target.value as typeof approval)} className={input}>
          <option value="none">No necesita</option><option value="always">Siempre</option>
          {(numeric.length > 0 || approval === "when") && <option value="when">Según un valor</option>}
          {t?.approval.mode === "keep" && <option value="keep">Cuando {t.approval.text}</option>}
        </select>
        {approval === "when" && (
          <div className="grid grid-cols-3 gap-2">
            <select name="approvalField" aria-label="Campo" defaultValue={t?.approval.field} className={input}>{numeric.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select>
            <select name="approvalOp" aria-label="Comparación" defaultValue={t?.approval.op} className={input}><option value="gt">mayor que</option><option value="gte">mayor o igual</option></select>
            <input name="approvalValue" type="number" step="any" aria-label="Valor" defaultValue={t?.approval.value} className={input} placeholder="50000000" />
          </div>
        )}
        {approval !== "none" && (
          <>
            <select name="approvalRole" aria-label="Quién aprueba" defaultValue={t?.approval.role} className={input}>{d.roles.map((r) => <option key={r.key} value={r.key}>Aprueba: {r.name}</option>)}</select>
            <select name="pendingState" aria-label="Estado mientras espera" defaultValue={t?.approval.pendingState ?? t?.fromKey} className={input}>{d.states.map((s) => <option key={s.key} value={s.key}>Mientras tanto: {s.label}</option>)}</select>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="forbidSelf" defaultChecked={t?.rules.forbidSelf} className="mt-1" /> <span>Quien la solicita no puede aprobarla, ni siquiera el Propietario</span></label>
          </>
        )}
      </fieldset>
    </>
  );
}

export function TransitionForm({ data, transition }: { data: EditorData; transition?: EditableTransition }) {
  return (
    <ActionForm action={addTransition} className="space-y-3">
      <Fields d={data} t={transition} />
      <SubmitButton className={btn.primary}>{transition ? "Guardar cambios" : "Agregar transición"}</SubmitButton>
    </ActionForm>
  );
}

/** El formulario solo se monta al abrirlo: un flujo largo tiene decenas de transiciones. */
export function EditTransition(props: { data: EditorData; transition: EditableTransition }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="text-xs text-[var(--ork-violet)] hover:underline">{open ? "Cerrar" : "Editar"}<span className="sr-only"> {props.transition.label}</span></button>
      {open && <div className="mt-3 max-w-xl"><TransitionForm {...props} /></div>}
    </div>
  );
}
