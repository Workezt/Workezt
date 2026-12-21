import type { OrgContext } from "@/lib/core/context";
import type { TenantDb } from "@/lib/core/db";

/**
 * Topes de uso de la IA (cada pregunta tiene costo), guardados en la base de datos para que valgan
 * en todas las instancias. El cupo se reserva ANTES de llamar a la IA: con un candado por empresa se
 * cuenta y se escribe la fila de auditoría en la misma transacción, así varias preguntas a la vez no
 * pasan todas por encima del tope.
 */

/** Preguntas a Ask Workezt por persona y hora. */
export const ASK_PER_HOUR = 60;
/** Preguntas a la guía de Orca por persona cada 10 minutos. */
export const GUIDE_PER_WINDOW = 30;
export const GUIDE_WINDOW_MS = 10 * 60_000;
/** Preguntas a la IA por empresa y día (Ask y guía juntas). */
export const ORG_PER_DAY = 500;

export const ASK_ACTION = "IntelligenceQuery";
export const GUIDE_ACTION = "GuideQuery";

type Kind = "ask" | "guide";
const RULES: Record<Kind, { action: string; limit: number; windowMs: number; message: (n: number) => string }> = {
  ask: { action: ASK_ACTION, limit: ASK_PER_HOUR, windowMs: 3600_000, message: (n) => `Llegaste al límite de ${n} preguntas por hora. Intenta de nuevo más tarde.` },
  guide: { action: GUIDE_ACTION, limit: GUIDE_PER_WINDOW, windowMs: GUIDE_WINDOW_MS, message: () => "Hiciste muchas preguntas seguidas. Intenta de nuevo en unos minutos." },
};

export type Reservation = { ok: true; id: string } | { ok: false; message: string };

/**
 * Reserva un cupo: si hay, deja escrita la fila de auditoría (que cuenta desde ya) y devuelve su id
 * para completarla con el resultado. Si no hay, devuelve el mensaje para la persona.
 */
export async function reserveAiSlot(ctx: OrgContext, kind: Kind, changes: Record<string, unknown>, opts: { orgPerDay?: number } = {}): Promise<Reservation> {
  const rule = RULES[kind];
  const orgCap = opts.orgPerDay ?? ORG_PER_DAY;
  return ctx.db.$transaction(async (t) => {
    const tx = t as unknown as TenantDb;
    // Un candado por empresa: las reservas de la misma empresa se hacen de a una
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`ai-quota:${ctx.orgId}`}))::text`;
    const now = Date.now();
    const [mine, org] = await Promise.all([
      tx.auditLog.count({ where: { actorId: ctx.user.id, action: rule.action, createdAt: { gte: new Date(now - rule.windowMs) } } }),
      tx.auditLog.count({ where: { action: { in: [ASK_ACTION, GUIDE_ACTION] }, createdAt: { gte: new Date(now - 86_400_000) } } }),
    ]);
    if (mine >= rule.limit) return { ok: false as const, message: rule.message(rule.limit) };
    if (org >= orgCap) return { ok: false as const, message: `${ctx.org.name} llegó al límite de ${orgCap} preguntas a la IA en las últimas 24 horas. Intenta de nuevo más tarde.` };
    const row = await tx.auditLog.create({ data: { organizationId: ctx.orgId, actorId: ctx.user.id, action: rule.action, entityType: "intelligence", changes: { ...changes, status: "reserved" } as object } });
    return { ok: true as const, id: row.id };
  });
}

/** Completa la fila reservada con el resultado (herramientas usadas, modelo o error). Nunca falla la respuesta. */
export async function completeAiSlot(ctx: OrgContext, id: string, changes: Record<string, unknown>) {
  await ctx.db.auditLog.update({ where: { id }, data: { changes: changes as object } }).catch((e) => console.error("[ai-quota]", e));
}
