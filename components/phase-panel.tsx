import { finishPhaseAction, startPhaseAction } from "@/app/(app)/x/actions";
import { openPhases, type PhaseSettings } from "@/lib/apps/custom-phases";
import { fieldOptions, formatFieldValue, type FieldDef } from "@/lib/core/custom-fields";
import { ActionForm, SubmitButton } from "./action-form";
import type { Choice } from "./field-control";
import { PhaseFields } from "./phase-finish";
import { btn, Card, input } from "./ui";

const big = "min-h-12 px-5 text-base";

/** Fases en curso y botones para iniciar y finalizar: la hora y la persona las pone el servidor. */
export function PhasePanel({ entityKey, recordId, phases: p, lines, defs, users, relations, locked, stateLabel }: {
  entityKey: string; recordId: string; phases: PhaseSettings; lines: { id: string; data: unknown }[]; defs: FieldDef[]; users: Choice[]; relations: Record<string, Choice[]>; locked: string[]; stateLabel?: string;
}) {
  const def = (k: string) => defs.find((d) => d.key === k)!, own = new Set(Object.values(p)), rest = defs.filter((d) => !own.has(d.key));
  const names = new Map(users.map((u) => [u.id, u.name])), phase = def(p.phaseField), running = openPhases(p, lines);
  const ids = <><input type="hidden" name="entityKey" value={entityKey} /><input type="hidden" name="id" value={recordId} /></>;
  // La fase que se llama como el estado actual va primero
  const options = fieldOptions(phase).toSorted((a, b) => Number(b.label === stateLabel) - Number(a.label === stateLabel));
  return (
    <Card title="Fases">
      <div className="space-y-5">
        {running.map((l) => {
          const row = l.data as Record<string, unknown>, who = p.userField ? names.get(String(row[p.userField] ?? "")) : null;
          return (
            <ActionForm key={l.id} action={finishPhaseAction} className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/40 p-4">
              {ids}<input type="hidden" name="lineId" value={l.id} />
              <p className="text-sm"><b className="text-base">{formatFieldValue(phase, row[p.phaseField])}</b> · en curso desde {formatFieldValue(def(p.startField), row[p.startField])}{who ? ` · ${who}` : ""}</p>
              {rest.length > 0 && <PhaseFields defs={rest.map(({ key, label, type, options, validation, required }) => ({ key, label, type, options, validation, required }))} initial={Object.fromEntries(rest.map((d) => [d.key, row[d.key] ?? ""]))} users={users} relations={relations} locked={locked} />}
              <SubmitButton className={`${btn.primary} ${big}`} pendingText="Finalizando…">Finalizar fase</SubmitButton>
            </ActionForm>
          );
        })}
        <ActionForm action={startPhaseAction}>
          {ids}
          {options.length > 0
            ? <div className="flex flex-wrap gap-2">{options.map((o) => <SubmitButton key={o.value} name="phase" value={o.value} className={`${o.label === stateLabel ? btn.primary : btn.secondary} ${big}`} pendingText="Iniciando…">Iniciar {o.label}</SubmitButton>)}</div>
            : <div className="flex flex-wrap items-end gap-2"><label className="min-w-0 flex-1 text-sm"><span className="mb-1 block text-xs text-slate-500">{phase.label}</span><input name="phase" required defaultValue={stateLabel} className={`${input} min-h-12`} /></label><SubmitButton className={`${btn.primary} ${big}`} pendingText="Iniciando…">Iniciar fase</SubmitButton></div>}
        </ActionForm>
      </div>
    </Card>
  );
}
