import type { OrgContext } from "@/lib/core/context";
import type { Prisma } from "@/lib/generated/prisma/client";
import { ENTITIES } from "@/lib/core/entities";

/**
 * Un insight solo es visible si el usuario puede ver la entidad a la que se refiere
 * (app activa + permiso de lectura). Los insights sin entidad son visibles para todos con radar.read.
 */
export function visibleInsightWhere(ctx: OrgContext): Prisma.InsightWhereInput {
  const allowed = Object.values(ENTITIES).filter((e) => ctx.hasModule(e.module) && ctx.can(e.readPermission)).map((e) => e.type);
  // Objetos creados en Builder: permiso custom.<objeto>.read
  const custom = ctx.can("custom.read") ? [{ entityType: { startsWith: "x:" } }]
    : [{ entityType: { in: ctx.permissions.flatMap((p) => /^custom\.(.+)\.(read|\*)$/.exec(p)?.[1] ?? []).map((k) => `x:${k}`) } }];
  // Rol que solo ve sus ventas (incluye oportunidades del CRM): solo las alertas de las que responde
  const sales = ["quote", "sales_order", "opportunity"];
  if (ctx.restricted("scope:own:sales")) {
    return { OR: [{ entityType: null }, { entityType: { in: allowed.filter((t) => !sales.includes(t)) } }, { entityType: { in: allowed.filter((t) => sales.includes(t)) }, responsibleUserId: ctx.user.id }, ...custom] };
  }
  return { OR: [{ entityType: null }, { entityType: { in: allowed } }, ...custom] };
}
