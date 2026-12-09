import type { ExecContext, OrgContext } from "./context";
import { emitEvent } from "./events";
import { addActivity, approversOf, notify } from "./notify";
import { applyStatus } from "./workflow";
import { getEntityOrNull } from "./entities";
import { runActions, type ActionSpec } from "./automations";
import { hasPermission, membershipPermissions } from "./permissions";

export async function requestApproval(
  ctx: ExecContext,
  a: { entityType: string; entityId: string; requiredRoleKey: string; reason: string; onApproveState?: string; onRejectState?: string; transitionId?: string },
) {
  const existing = await ctx.db.approval.findFirst({
    where: { entityType: a.entityType, entityId: a.entityId, status: "PENDING", requiredRoleKey: a.requiredRoleKey },
  });
  if (existing) return existing;
  const approval = await ctx.db.approval.create({
    data: { organizationId: ctx.orgId, ...a, requestedById: ctx.actorId },
  });
  const role = await ctx.db.role.findFirst({ where: { key: a.requiredRoleKey }, select: { name: true } });
  await addActivity(ctx, a.entityType, a.entityId, `Aprobación solicitada a ${role?.name ?? a.requiredRoleKey}: ${a.reason}`);
  // Si nadie tiene ese rol (empresas pequeñas), avisa a quien puede decidir todas.
  // Solo a quien puede abrir el documento: si no, el aviso llevaría a una bandeja vacía.
  const def = getEntityOrNull(a.entityType);
  const readers = def ? new Set((await ctx.db.membership.findMany({ where: { status: "ACTIVE" }, select: { userId: true, permissionsOverride: true, role: { select: { permissions: true } } } }))
    .filter((m) => hasPermission(membershipPermissions(m), def.readPermission)).map((m) => m.userId)) : null;
  const all = await approversOf(ctx, a.requiredRoleKey);
  const able = all.filter((x) => !readers || readers.has(x.userId));
  const approvers = able.length ? able : all;
  const direct = approvers.filter((x) => x.direct);
  await notify(ctx, (direct.length ? direct : approvers).map((x) => x.userId), {
    title: "Aprobación requerida",
    body: a.reason,
    link: "/approvals",
  });
  await emitEvent(ctx, "ApprovalRequested", "approval", approval.id, { entityType: a.entityType, entityId: a.entityId, role: a.requiredRoleKey });
  return approval;
}

/** ¿Puede esta persona abrir el documento de una aprobación? App activa, permiso de lectura y alcance «solo lo suyo» en ventas. */
export function canOpenDocument(ctx: OrgContext, entityType: string, doc?: Record<string, unknown> | null) {
  const def = getEntityOrNull(entityType);
  if (!def || !ctx.hasModule(def.module) || !ctx.can(def.readPermission)) return false;
  if (doc && ["quote", "sales_order", "opportunity"].includes(entityType) && ctx.restricted("scope:own:sales") && doc.ownerId !== ctx.user.id) return false;
  return true;
}

export function canDecide(ctx: OrgContext, requiredRoleKey: string) {
  return ctx.can("approvals.write") && (ctx.role.key === requiredRoleKey || ctx.can("approvals.override"));
}

/** Nadie aprueba su propia solicitud si hay otra persona que pueda decidirla. El propietario sí puede. */
export async function mustBeOther(ctx: OrgContext, a: { requestedById: string | null; requiredRoleKey: string }) {
  if (a.requestedById !== ctx.user.id || ctx.role.key === "OWNER") return false;
  return (await approversOf(ctx, a.requiredRoleKey)).some((x) => x.userId !== ctx.user.id);
}

export async function decideApproval(ctx: OrgContext, approvalId: string, approve: boolean, comment?: string) {
  const approval = await ctx.db.approval.findUnique({ where: { id: approvalId } });
  if (!approval || approval.status !== "PENDING") throw new Error("Otra persona ya decidió esta aprobación o el documento cambió. Recarga la pantalla.");
  if (!canDecide(ctx, approval.requiredRoleKey)) {
    const role = await ctx.db.role.findFirst({ where: { key: approval.requiredRoleKey }, select: { name: true } });
    throw new Error(`Solo ${role?.name ?? approval.requiredRoleKey} puede decidir esta aprobación`);
  }
  if (approve && (await mustBeOther(ctx, approval))) throw new Error("Esta solicitud es tuya: debe aprobarla otra persona");
  comment = comment?.trim() || undefined;
  if (!approve && !comment) throw new Error("Escribe por qué la rechazas, para que quien la pidió sepa qué corregir");
  const def = getEntityOrNull(approval.entityType);
  const before = await def?.load(ctx.db, approval.entityId);
  if (def && !before) {
    await ctx.db.approval.updateMany({ where: { id: approval.id, status: "PENDING" }, data: { status: "CANCELED", decidedAt: new Date(), comment: "Anulada: el documento ya no existe" } });
    throw new Error("El documento ya no existe: la aprobación quedó anulada");
  }
  // Solo decide quien puede abrir el documento (app activa, permiso de lectura y, en ventas, que sea suyo si su rol solo ve lo suyo)
  if (def && before && !canOpenDocument(ctx, approval.entityType, before)) throw new Error("No tienes acceso a este documento: pídele a quien sí lo tenga que decida");
  // El documento cambió de estado por otra vía (edición, otra transición): la aprobación ya no aplica
  if (before && approval.transitionId) {
    const t = await ctx.db.workflowTransition.findUnique({ where: { id: approval.transitionId }, select: { approval: true } });
    const pendingState = (t?.approval as { pendingState?: string } | null)?.pendingState;
    if (pendingState && String(before.status ?? "") !== pendingState) {
      await ctx.db.approval.updateMany({ where: { id: approval.id, status: "PENDING" }, data: { status: "CANCELED", decidedAt: new Date(), comment: "Anulada: el documento cambió de estado" } });
      throw new Error("El documento cambió de estado: la aprobación quedó anulada. Recarga la pantalla.");
    }
  }

  const claimed = await ctx.db.approval.updateMany({
    where: { id: approval.id, status: "PENDING" },
    data: { status: approve ? "APPROVED" : "REJECTED", decidedById: ctx.user.id, decidedAt: new Date(), comment },
  });
  if (claimed.count !== 1) throw new Error("Otra persona ya decidió esta aprobación. Recarga la pantalla.");
  const nextState = approve ? approval.onApproveState : approval.onRejectState;
  if (nextState && def?.setStatus) {
    try {
      await applyStatus(ctx, approval.entityType, approval.entityId, nextState, approve ? "Aprobación" : "Rechazo");
    } catch (e) {
      // El documento no avanzó: la aprobación vuelve a quedar pendiente en vez de perderse
      const now = await def.load(ctx.db, approval.entityId);
      if (now?.status === before?.status) await ctx.db.approval.update({ where: { id: approval.id }, data: { status: "PENDING", decidedById: null, decidedAt: null, comment: null } });
      throw e;
    }
  }
  await addActivity(ctx, approval.entityType, approval.entityId,
    `${approve ? "Aprobado" : "Rechazado"} por ${ctx.user.name}${comment ? `: ${comment}` : ""}`);
  // Al aprobar, se ejecutan las acciones configuradas en la transición original (p.ej. crear recepción)
  if (approve && approval.transitionId) {
    const t = await ctx.db.workflowTransition.findUnique({ where: { id: approval.transitionId } });
    const actions = (t?.actions ?? []) as ActionSpec[];
    if (actions.length) {
      const facts = (await getEntityOrNull(approval.entityType)?.load(ctx.db, approval.entityId)) ?? {};
      await runActions(actions, { ctx, entityType: approval.entityType, entityId: approval.entityId, facts });
    }
  }
  if (approval.requestedById) {
    await notify(ctx, [approval.requestedById], {
      title: approve ? "Solicitud aprobada" : "Solicitud rechazada",
      body: comment ? `${approval.reason} · ${comment}` : approval.reason,
      link: def?.path(approval.entityId),
    });
  }
  await emitEvent(ctx, "ApprovalDecided", "approval", approval.id, { approved: approve, entityType: approval.entityType, entityId: approval.entityId });
}
