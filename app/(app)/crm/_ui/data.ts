import type { ExecContext, OrgContext } from "@/lib/core/context";
import { availableTransitions, getWorkflow } from "@/lib/core/workflow";
import { CLOSED, probabilityOf, type CrmCfg } from "@/lib/apps/crm-pipeline";
import { opportunityScope } from "@/lib/apps/crm";
import type { Prisma } from "@/lib/generated/prisma/client";
import { addDays, dateToKey, keyToDate, localKey } from "@/lib/apps/commercial-calendar";

const DAY = 86_400_000;

/**
 * Hoy y mañana según el calendario de la empresa (no la hora del servidor, que va en UTC): después de las 7 p. m.
 * en Bogotá el servidor ya está en el día siguiente. Las fechas límite de las tareas se guardan como medianoche UTC
 * del día (keyToDate), así que se comparan con esas mismas medianoches.
 */
export async function orgDay(ctx: ExecContext, now = Date.now()) {
  const org = await ctx.db.organization.findUnique({ where: { id: ctx.orgId }, select: { timezone: true } });
  const key = localKey(now, org?.timezone || "America/Bogota");
  return { key, start: keyToDate(key), end: keyToDate(addDays(key, 1)) };
}

/** Próxima actividad abierta por registro (tareas ligadas a la oportunidad). */
export async function nextActivities(ctx: OrgContext, ids: string[]) {
  if (!ids.length) return new Map<string, { label: string; when: string; late: boolean; due: Date | null }>();
  const tasks = await ctx.db.task.findMany({ where: { sourceType: "opportunity", sourceId: { in: ids }, status: "OPEN" }, orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }] });
  const map = new Map<string, { label: string; when: string; late: boolean; due: Date | null }>();
  const t0 = (await orgDay(ctx)).start.getTime();
  for (const t of tasks) {
    if (!t.sourceId || map.has(t.sourceId)) continue;
    const due = t.dueDate;
    const diff = due ? Math.round((keyToDate(dateToKey(due)).getTime() - t0) / DAY) : null;
    const when = diff == null ? "Sin fecha" : diff === 0 ? "Hoy" : diff === 1 ? "Mañana" : diff < 0 ? `Hace ${-diff} d` : due!.toLocaleDateString("es-CO", { day: "numeric", month: "short", timeZone: "UTC" });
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

/**
 * Filtro del pipeline. Cada condición va en su propio elemento del AND: dos `OR` en el mismo objeto se pisan
 * (antes la búsqueda no filtraba porque el OR de «cerradas recientes» reemplazaba al de la búsqueda).
 */
export function pipelineWhere(ctx: OrgContext, f: { q?: string; owner?: string; tag?: string; source?: string; closed?: boolean; now: number }): Prisma.OpportunityWhereInput {
  const match = { contains: f.q ?? "", mode: "insensitive" as const };
  const recent = new Date(f.now - 30 * DAY);
  return {
    AND: [
      { kind: "OPPORTUNITY" },
      opportunityScope(ctx),
      f.owner === "mine" ? { ownerId: ctx.user.id } : f.owner === "unassigned" ? { ownerId: null } : f.owner ? { ownerId: f.owner } : {},
      f.q ? { OR: [{ title: match }, { customer: { name: match } }, { companyName: match }, { contactName: match }] } : {},
      f.tag ? { tags: { has: f.tag } } : {},
      f.source ? { source: f.source } : {},
      // Cerradas: solo las de los últimos 30 días, salvo que se pidan todas
      f.closed ? {} : { OR: [{ status: { notIn: CLOSED } }, { wonAt: { gte: recent } }, { lostAt: { gte: recent } }] },
    ],
  };
}

/** Abiertas, valor y ponderado de TODAS las que cumplen el filtro (con una consulta agrupada, sin el tope de la lista). */
export async function pipelineTotals(ctx: ExecContext, where: Prisma.OpportunityWhereInput, cfg: Pick<CrmCfg, "stageProbability">) {
  const groups = await ctx.db.opportunity.groupBy({ by: ["status", "probability"], where: { AND: [where, { status: { notIn: CLOSED } }] }, _sum: { amount: true }, _count: { _all: true } });
  return {
    openCount: groups.reduce((s, g) => s + g._count._all, 0),
    openAmount: groups.reduce((s, g) => s + Number(g._sum.amount ?? 0), 0),
    openWeighted: Math.round(groups.reduce((s, g) => s + (Number(g._sum.amount ?? 0) * probabilityOf(g, cfg)) / 100, 0)),
  };
}

export const stageColumns = (wf: NonNullable<Awaited<ReturnType<typeof getWorkflow>>>, cfg: CrmCfg) =>
  wf.states.map((s) => ({ key: s.key, label: s.label, probability: cfg.stageProbability[s.key] ?? 10, closed: CLOSED.includes(s.key) }));
