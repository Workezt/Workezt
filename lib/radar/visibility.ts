import type { OrgContext } from "@/lib/core/context";
import type { Prisma } from "@/lib/generated/prisma/client";
import { ENTITIES } from "@/lib/core/entities";
import { invoiceScope, transferScope } from "@/lib/apps/crm";

/**
 * Un insight solo es visible si el usuario puede ver la entidad a la que se refiere
 * (app activa + permiso de lectura). Los insights sin entidad son visibles para todos con radar.read.
 */
export async function visibleInsightWhere(ctx: OrgContext): Promise<Prisma.InsightWhereInput> {
  const allowed = Object.values(ENTITIES).filter((e) => ctx.hasModule(e.module) && ctx.can(e.readPermission)).map((e) => e.type);
  // Objetos creados en Builder: permiso custom.<objeto>.read
  const custom = ctx.can("custom.read") ? [{ entityType: { startsWith: "x:" } }]
    : [{ entityType: { in: ctx.permissions.flatMap((p) => /^custom\.(.+)\.(read|\*)$/.exec(p)?.[1] ?? []).map((k) => `x:${k}`) } }];
  // Rol que solo ve sus ventas (incluye oportunidades del CRM): solo las alertas de las que responde
  // y las de facturas o traslados solo si el documento es de un cliente suyo o de un pedido suyo
  const sales = ["quote", "sales_order", "opportunity"], docs = ["invoice", "transfer"];
  if (ctx.restricted("scope:own:sales")) {
    // Solo se revisan los documentos que tienen alertas (pocos), no todas las facturas y traslados de la empresa
    const flagged = await ctx.db.insight.findMany({ where: { entityType: { in: docs.filter((t) => allowed.includes(t)) }, entityId: { not: null } }, select: { entityType: true, entityId: true }, distinct: ["entityType", "entityId"] });
    const idsOf = (t: string) => flagged.filter((f) => f.entityType === t).map((f) => f.entityId!);
    const [invoices, transfers] = await Promise.all([
      idsOf("invoice").length ? ctx.db.invoice.findMany({ where: { AND: [{ id: { in: idsOf("invoice") } }, await invoiceScope(ctx)] }, select: { id: true } }) : [],
      idsOf("transfer").length ? ctx.db.transfer.findMany({ where: { AND: [{ id: { in: idsOf("transfer") } }, await transferScope(ctx)] }, select: { id: true } }) : [],
    ]);
    return {
      OR: [
        { entityType: null }, { entityType: { in: allowed.filter((t) => !sales.includes(t) && !docs.includes(t)) } },
        { entityType: { in: allowed.filter((t) => sales.includes(t)) }, responsibleUserId: ctx.user.id },
        { entityType: "invoice", entityId: { in: invoices.map((i) => i.id) } },
        { entityType: "transfer", entityId: { in: transfers.map((t) => t.id) } },
        ...custom,
      ],
    };
  }
  return { OR: [{ entityType: null }, { entityType: { in: allowed } }, ...custom] };
}
