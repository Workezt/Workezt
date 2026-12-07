import type { OrgContext } from "@/lib/core/context";
import { availableTransitions, getWorkflow } from "@/lib/core/workflow";
import { CLOSED, type CrmCfg } from "@/lib/apps/crm-pipeline";

const DAY = 86_400_000;
const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };

/** Próxima actividad abierta por registro (tareas ligadas a la oportunidad). */
export async function nextActivities(ctx: OrgContext, ids: string[]) {
  if (!ids.length) return new Map<string, { label: string; when: string; late: boolean; due: Date | null }>();
  const tasks = await ctx.db.task.findMany({ where: { sourceType: "opportunity", sourceId: { in: ids }, status: "OPEN" }, orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }] });
  const map = new Map<string, { label: string; when: string; late: boolean; due: Date | null }>();
  const t0 = today0().getTime();
  for (const t of tasks) {
    if (!t.sourceId || map.has(t.sourceId)) continue;
    const due = t.dueDate;
    const diff = due ? Math.round((new Date(due).setHours(0, 0, 0, 0) - t0) / DAY) : null;
    const when = diff == null ? "Sin fecha" : diff === 0 ? "Hoy" : diff === 1 ? "Mañana" : diff < 0 ? `Hace ${-diff} d` : due!.toLocaleDateString("es-CO", { day: "numeric", month: "short" });
    map.set(t.sourceId, { label: `${t.description ? `${t.description}: ` : ""}${t.title}`, when, late: diff != null && diff < 0, due });
  }
  return map;
}

/**
 * Destinos permitidos desde cada etapa para el usuario: transiciones del workflow (con su permiso) +
 * ganar/perder desde cualquier etapa abierta + reactivar desde cerradas.
 */
export async function allowedMoves(ctx: OrgContext, sample: Record<string, Record<string, unknown>>) {
  const wf = await getWorkflow(ctx.db, "opportunity");
  const out: Record<string, string[]> = {};
  if (!wf) return out;
  const keys = wf.states.map((s) => s.key);
  const initial = wf.states.find((s) => s.isInitial)?.key ?? keys[0];
  for (const s of wf.states) {
    const entity = sample[s.key] ?? { status: s.key };
    // Las condiciones de cada transición se revisan de nuevo en el servidor al mover
    const t = CLOSED.includes(s.key) ? [] : (await availableTransitions(ctx, "opportunity", entity)).transitions.map((x) => x.toKey);
    const extra = CLOSED.includes(s.key) ? [initial] : ["won", "lost"].filter((k) => keys.includes(k));
    out[s.key] = [...new Set([...t, ...extra])].filter((k) => k !== s.key && keys.includes(k));
  }
  return out;
}

export const stageColumns = (wf: NonNullable<Awaited<ReturnType<typeof getWorkflow>>>, cfg: CrmCfg) =>
  wf.states.map((s) => ({ key: s.key, label: s.label, probability: cfg.stageProbability[s.key] ?? 10, closed: CLOSED.includes(s.key) }));
