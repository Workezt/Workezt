import type { OrgContext } from "@/lib/core/context";
import { availableTransitions, blockedTransitions } from "@/lib/core/workflow";
import { ActionForm, SubmitButton } from "./action-form";
import { transitionAction } from "@/app/(app)/entity-actions";
import { FieldControl } from "./field-control";
import { btn, input } from "./ui";

const DOT: Record<string, string> = {
  slate: "bg-slate-400", blue: "bg-blue-500", indigo: "bg-indigo-500", amber: "bg-amber-500",
  emerald: "bg-emerald-500", rose: "bg-rose-500", violet: "bg-violet-500", cyan: "bg-cyan-500",
};

/** Barra de estados + transiciones disponibles (calculadas por el Workflow Engine). */
export async function WorkflowBar({ ctx, entityType, entity }: { ctx: OrgContext; entityType: string; entity: Record<string, unknown> }) {
  const { workflow, transitions } = await availableTransitions(ctx, entityType, entity);
  if (!workflow) return null;
  const custom = entityType.startsWith("x:");
  const blocked = await blockedTransitions(ctx, workflow, entityType, entity);
  const roles = transitions.some((t) => t.approvalRole) ? await ctx.db.role.findMany({ select: { key: true, name: true } }) : [];
  const roleName = (k?: string) => roles.find((r) => r.key === k)?.name ?? k;
  const currentIdx = workflow.states.findIndex((s) => s.key === entity.status);
  // En los registros de Builder, devolverse no se ve igual que avanzar
  const tone = (toKey: string) => {
    if (toKey === "rejected" || toKey === "lost" || (custom && toKey === "canceled")) return btn.danger;
    return custom && workflow.states.findIndex((s) => s.key === toKey) < currentIdx ? btn.secondary : btn.primary;
  };
  return (
    <div className="rounded-2xl border border-[var(--ork-rule)] bg-white/90 p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-1.5">
        {workflow.states.map((s, i) => {
          const current = s.key === entity.status;
          return (
            <span key={s.key} className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ${current ? "bg-[var(--ork-purple)] font-medium text-white" : i < currentIdx ? "bg-slate-100 text-slate-600" : "text-slate-400"}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${DOT[s.color] ?? DOT.slate}`} />
              {s.label}
            </span>
          );
        })}
      </div>
      {/* Un solo formulario, siempre presente: el aviso sigue visible aunque el botón pulsado ya no aplique, y mientras se envía no se puede pulsar otro */}
      <ActionForm action={transitionAction} className="mt-3">
        <input type="hidden" name="entityType" value={entityType} />
        <input type="hidden" name="entityId" value={String(entity.id)} />
        <input type="hidden" name="fromStatus" value={String(entity.status)} />
        {/* Enter dentro de un campo no debe ejecutar la primera transición: el botón por defecto está apagado */}
        <button type="submit" disabled hidden aria-hidden="true" />
        {transitions.length > 0 && (
          <div className="flex flex-wrap items-start gap-2 border-t border-slate-100 pt-3">
            {transitions.map((t) => (t.ask.length > 0 ? (
              <details key={t.id} className="max-w-md open:w-full">
                <summary className={`${tone(t.toKey)} cursor-pointer list-none`}>{t.label}…</summary>
                <div className="mt-2 space-y-3 rounded-xl border border-slate-200 p-3">
                  {t.ask.map((d) => <div key={d.key} className="text-sm"><span className="mb-1 block text-xs text-slate-500">{d.label} *</span><FieldControl def={d} value="" name={`ask_${t.id}_${d.key}`} className={input} label={d.label} rows={2} /></div>)}
                  <SubmitButton name="transitionId" value={t.id} className={tone(t.toKey)} pendingText="Procesando…">Confirmar: {t.label}{t.requiresApproval ? ` · requiere aprobación de ${roleName(t.approvalRole)}` : ""}</SubmitButton>
                </div>
              </details>
            ) : (
              <SubmitButton key={t.id} name="transitionId" value={t.id} className={tone(t.toKey)} pendingText="Procesando…">
                {t.label}{t.requiresApproval ? ` · requiere aprobación de ${roleName(t.approvalRole)}` : ""}
              </SubmitButton>
            )))}
          </div>
        )}
      </ActionForm>
      {blocked.length > 0 && (
        <ul className="mt-3 space-y-1 border-t border-slate-100 pt-3 text-xs text-slate-500">
          {blocked.map((b) => (
            <li key={b.id}><span className="font-medium text-slate-700">{b.label}:</span> {b.reason}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export async function stateLabel(ctx: OrgContext, entityType: string) {
  const wf = await ctx.db.workflow.findFirst({ where: { entityType, isDefault: true }, include: { states: true } });
  const map = new Map(wf?.states.map((s) => [s.key, s]) ?? []);
  return (key: string) => map.get(key) ?? { label: key, color: "slate" };
}
