"use client";

import { useState } from "react";
import { operatorsFor, OPERATORS, type Condition } from "@/lib/core/conditions";
import type { GuardField } from "@/lib/apps/workflow-editor";
import { FieldControl, type Choice } from "./field-control";
import { btn, input } from "./ui-base";

const OP_LABEL = new Map(OPERATORS.map((o) => [o.op, o]));

/** Varias condiciones unidas por Y / O. Envía `name` como JSON: { all: [...] } o { any: [...] }. */
export function ConditionBuilder({ name, fields, states, users, relations, initial }: {
  name: string; fields: GuardField[]; states: { key: string; label: string }[]; users: Choice[]; relations: Record<string, Choice[]>; initial: { mode: "all" | "any"; list: Condition[] };
}) {
  const [mode, setMode] = useState(initial.mode);
  const [rows, setRows] = useState<{ id: number; c: Condition }[]>(initial.list.map((c, id) => ({ id, c })));
  const [next, setNext] = useState(initial.list.length);
  const set = (id: number, c: Condition) => setRows((rs) => rs.map((r) => (r.id === id ? { id, c } : r)));
  const start = (key: string): Condition => ({ field: key, op: operatorsFor(fields.find((f) => f.key === key)?.type ?? "text")[0], value: "" });
  return (
    <div className="space-y-2">
      <input type="hidden" name={name} value={JSON.stringify({ [mode]: rows.map((r) => r.c) })} />
      {rows.length > 1 && (
        <select value={mode} onChange={(e) => setMode(e.target.value as "all" | "any")} aria-label="Cómo se combinan las condiciones" className={input}>
          <option value="all">Se deben cumplir todas (Y)</option>
          <option value="any">Basta con que se cumpla una (O)</option>
        </select>
      )}
      {rows.map(({ id, c }, i) => {
        const f = fields.find((x) => x.key === c.field), ops = operatorsFor(f?.type ?? "text"), value = c.value ?? "";
        const change = (v: unknown) => set(id, { ...c, value: v });
        const label = `Valor, condición ${i + 1}`;
        return (
          <div key={id} className="space-y-1.5 rounded-lg border border-slate-200 p-2">
            <div className="flex gap-1.5">
              <select value={c.field} onChange={(e) => set(id, start(e.target.value))} aria-label={`Campo, condición ${i + 1}`} className={input}>
                {!f && <option value={c.field}>Campo que ya no existe</option>}
                {fields.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
              </select>
              <button type="button" aria-label={`Quitar condición ${i + 1}`} onClick={() => setRows((rs) => rs.filter((r) => r.id !== id))} className="px-2 text-slate-400 hover:text-rose-600">×</button>
            </div>
            <select value={c.op} onChange={(e) => set(id, { ...c, op: e.target.value as Condition["op"] })} aria-label={`Comparación, condición ${i + 1}`} className={input}>
              {[...new Set([c.op, ...ops])].map((o) => <option key={o} value={o}>{OP_LABEL.get(o)?.label ?? o}</option>)}
            </select>
            {OP_LABEL.get(c.op)?.needsValue && (f?.type === "status"
              ? <select value={String(value)} onChange={(e) => change(e.target.value)} aria-label={label} className={input}><option value="">—</option>{states.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>
              : <FieldControl key={c.field} def={{ key: "valor", label, required: false, options: f?.def?.options ?? [], validation: {}, type: f?.type === "multiselect" ? "select" : f?.type === "textarea" ? "text" : f?.type ?? "text" }} value={value} onChange={change} users={users} relations={relations} className={input} label={label} />)}
          </div>
        );
      })}
      <button type="button" className={btn.small} onClick={() => { setRows((rs) => [...rs, { id: next, c: start(fields[0].key) }]); setNext(next + 1); }}>+ Condición</button>
    </div>
  );
}
