import type { OrgContext } from "@/lib/core/context";
import { CLOSED, closedStatus } from "./engine";
import { visibleInsightWhere } from "./visibility";

export type InsightOp = "manage" | "close" | "reopen";

/**
 * Cambia el estado de una alerta que esta persona puede ver. Cada cambio solo aplica desde su estado:
 * dos clics (o dos personas) no la cierran ni la reabren dos veces. Devuelve un error en español o null.
 */
export async function changeInsightStatus(ctx: OrgContext, id: string, op: string): Promise<string | null> {
  if (!["manage", "close", "reopen"].includes(op)) return "Acción no válida";
  const i = await ctx.db.insight.findFirst({ where: { AND: [await visibleInsightWhere(ctx), { id }] } });
  if (!i) return "Alerta no encontrada";
  const data = op === "manage" ? { status: "ACKNOWLEDGED", responsibleUserId: i.responsibleUserId ?? ctx.user.id, resolvedAt: null }
    : op === "reopen" ? { status: "OPEN", resolvedAt: null } : { status: closedStatus(i.detectorKey), resolvedAt: new Date() };
  const from = op === "manage" ? { status: "OPEN" } : op === "reopen" ? { status: "DISMISSED" } : { status: { notIn: CLOSED } };
  const { count } = await ctx.db.insight.updateMany({ where: { id: i.id, ...from }, data });
  return count ? null : "La alerta ya cambió de estado. Actualiza la página.";
}
