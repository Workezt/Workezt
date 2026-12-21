import type { OrgContext } from "@/lib/core/context";
import { canOpenDocument, visibleReason } from "@/lib/core/approvals";

const SALES_DOCS = ["quote", "sales_order", "opportunity"];

/**
 * Aprobaciones pendientes que esta persona ve, con el mismo criterio de la bandeja: le toca decidirlas (su rol, o puede
 * decidir por otros), puede abrir el documento (app + permiso) y, si su rol solo ve sus ventas, el documento es suyo.
 * Lo usan el chip de Inicio y «Mi día», para que la cifra y la lista cuadren.
 */
export async function visiblePendingApprovals(ctx: OrgContext) {
  // «Ocultar costos»: el motivo de compras, requisiciones y facturas de proveedor sale sin montos
  return (await openableApprovals(ctx)).map((a) => ({ ...a, reason: visibleReason(ctx, a, a.reason) }));
}

async function openableApprovals(ctx: OrgContext) {
  const pending = await ctx.db.approval.findMany({
    where: { status: "PENDING", ...(ctx.can("approvals.override") ? {} : { requiredRoleKey: ctx.role.key }) },
    orderBy: { createdAt: "asc" }, take: 500,
  });
  const openable = pending.filter((a) => canOpenDocument(ctx, a.entityType));
  if (!ctx.restricted("scope:own:sales")) return openable;
  // Dueños de los documentos de ventas en una consulta por tipo (no una por aprobación)
  const ids = (t: string) => openable.filter((a) => a.entityType === t).map((a) => a.entityId);
  const sel = { id: true, ownerId: true } as const;
  const [quotes, orders, opps] = await Promise.all([
    ids("quote").length ? ctx.db.quote.findMany({ where: { id: { in: ids("quote") } }, select: sel }) : [],
    ids("sales_order").length ? ctx.db.salesOrder.findMany({ where: { id: { in: ids("sales_order") } }, select: sel }) : [],
    ids("opportunity").length ? ctx.db.opportunity.findMany({ where: { id: { in: ids("opportunity") } }, select: sel }) : [],
  ]);
  const docs = new Map<string, { ownerId: string | null }>([
    ...quotes.map((d) => [`quote:${d.id}`, d] as const), ...orders.map((d) => [`sales_order:${d.id}`, d] as const), ...opps.map((d) => [`opportunity:${d.id}`, d] as const),
  ]);
  return openable.filter((a) => {
    if (!SALES_DOCS.includes(a.entityType)) return true;
    const doc = docs.get(`${a.entityType}:${a.entityId}`);
    return !!doc && canOpenDocument(ctx, a.entityType, doc);
  });
}
