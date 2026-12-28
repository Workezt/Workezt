import { copRate } from "./parse";
import type { ExecContext, OrgContext } from "./context";
import type { TenantDb } from "./db";
import { evaluate, type ConditionGroup } from "./conditions";
import { getEntity } from "./entities";
import { addActivity } from "./notify";
import { emitEvent } from "./events";
import { requestApproval } from "./approvals";
import { runActions, type ActionSpec } from "./automations";
import { hasPermission, membershipPermissions } from "./permissions";

/**
 * Workflow Engine: STATES · TRANSITIONS · CONDITIONS · ACTIONS · APPROVALS
 * Los workflows viven en BD por organización (configurables desde Studio).
 * Ningún componente decide qué transición es válida: lo decide este motor.
 */
export type TransitionApproval = { when?: ConditionGroup; role: string; pendingState: string; reason?: string };

export async function getWorkflow(db: TenantDb, entityType: string) {
  return db.workflow.findFirst({
    where: { entityType, isDefault: true },
    include: {
      states: { orderBy: { position: "asc" } },
      transitions: { orderBy: { position: "asc" } },
    },
  });
}

export type LoadedWorkflow = NonNullable<Awaited<ReturnType<typeof getWorkflow>>>;

export function initialState(wf: LoadedWorkflow | null, fallback: string) {
  return wf?.states.find((s) => s.isInitial)?.key ?? fallback;
}

/** purchase_order → PurchaseOrderStatusChanged (nombre del catálogo); los objetos de Builder comparten un solo evento. */
export const statusChangedEvent = (entityType: string) => entityType.startsWith("x:") ? "CustomRecordStatusChanged"
  : `${entityType.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("")}StatusChanged`;

/**
 * Un registro de Builder se carga solo por id: hay que confirmar que es del objeto pedido.
 * Si no, con permiso sobre "x:visitas" se podría mover el estado de un registro de "x:compras".
 */
function sameObject(entityType: string, entity: Record<string, unknown>) {
  return !entityType.startsWith("x:") || entity.entityKey === entityType.slice(2);
}

/** Cambia el estado de una entidad y publica los eventos asociados. */
/** `onlyFrom`: cambio automático que solo aplica si sigue en ese estado (si no, no hace nada). */
export async function applyStatus(ctx: ExecContext, entityType: string, entityId: string, status: string, source: string, onlyFrom?: string) {
  const def = getEntity(entityType);
  if (!def.setStatus) throw new Error(`${def.label} no tiene estados`);
  const current = await def.load(ctx.db, entityId);
  if (!current || !sameObject(entityType, current)) throw new Error(`${def.label} no encontrado`);
  const from = String(current.status ?? "");
  if (from === status) return;
  if (onlyFrom !== undefined && from !== onlyFrom) return;

  await def.setStatus(ctx.db, entityId, status, from);
  // Documento cancelado: su entrega o recepción pendiente también, para liberar lo apartado
  if (status === "canceled" && (entityType === "sales_order" || entityType === "purchase_order")) {
    const { cancelTransfersOf } = await import("@/lib/apps/stock");
    await cancelTransfersOf(ctx, entityType, entityId);
    if (entityType === "purchase_order") await (await import("@/lib/apps/purchasing")).onPurchaseCanceled(ctx, entityId);
    // Puntos ganados y recompensas canjeadas en el pedido vuelven a la tarjeta
    if (entityType === "sales_order") await (await import("@/lib/apps/sales-orders")).onSalesOrderCanceled(ctx, entityId);
  }
  // Compra cancelada que se reabre: su requisición vuelve a «pedida» (si no, nunca se cerraría al recibir)
  if (entityType === "purchase_order" && from === "canceled") await (await import("@/lib/apps/purchasing")).onPurchaseRevived(ctx, entityId);
  // Como "Reset approval entries" de Odoo: si el documento cambia de estado, las aprobaciones
  // pendientes quedan obsoletas (se anulan) y no pueden decidirse sobre un estado que ya no existe.
  const stale = await ctx.db.approval.updateMany({
    where: { entityType, entityId, status: "PENDING" },
    data: { status: "CANCELED", decidedAt: new Date(), comment: `Anulada: el estado cambió a "${status}"` },
  });
  const wf = await getWorkflow(ctx.db, entityType);
  const label = (k: string) => wf?.states.find((x) => x.key === k)?.label ?? k;
  await addActivity(ctx, entityType, entityId, `Estado: ${label(from)} → ${label(status)} · ${source}`, "TRACKING");
  if (stale.count > 0) await addActivity(ctx, entityType, entityId, `${stale.count === 1 ? "Aprobación pendiente anulada" : `${stale.count} aprobaciones pendientes anuladas`} por el cambio a ${label(status)}`, "TRACKING");
  await emitEvent(ctx, statusChangedEvent(entityType), entityType, entityId, { from, to: status });
  const specific = def.statusEvents?.[status];
  if (specific) await emitEvent(ctx, specific, entityType, entityId, { from, to: status });
  // Pedido aprobado (cupo, precio o monto): ahora sí aparta, entrega y suma puntos
  if (entityType === "sales_order" && from === "to_approve" && status === "confirmed") await (await import("@/lib/apps/sales-orders")).onSalesOrderApproved(ctx, entityId);
  // CRM: la cotización que se vuelve pedido gana su oportunidad
  if (entityType === "quote" && status === "converted") await (await import("@/lib/apps/crm-pipeline")).onQuoteConverted(ctx, entityId);
}

/**
 * Acciones que deben correr ANTES de cambiar el estado: convertir la cotización en pedido (o facturarla).
 * Si el pedido no se puede crear, la cotización no queda «convertida» sin pedido ni la oportunidad ganada.
 */
export function splitActions(entityType: string, actions: ActionSpec[]) {
  const first = (a: ActionSpec) => entityType === "quote" && (a.type === "CREATE_SALES_ORDER" || a.type === "CREATE_INVOICE");
  return { before: actions.filter(first), after: actions.filter((a) => !first(a)) };
}

/**
 * Precio mínimo (regla B): una cotización con precio bajo la lista, descuento por encima del máximo o bajo el costo
 * pide aprobación al registrar la aceptación, aunque no pase el monto. Usa el estado «por aprobar» de la transición
 * (o «pending_approval» si el flujo lo tiene).
 */
function priceApproval(entityType: string, entity: Record<string, unknown>, t: { toKey: string; approval: unknown }, states: { key: string }[]) {
  if (entityType !== "quote" || t.toKey !== "approved" || !entity.approvalReasons) return null;
  const ap = t.approval as TransitionApproval | null;
  const pendingState = ap?.pendingState ?? (states.some((s) => s.key === "pending_approval") ? "pending_approval" : null);
  if (!pendingState) return null;
  return { role: ap?.role ?? "MANAGEMENT", pendingState, reason: String(entity.approvalReasons).split("\n").join(" · ") };
}

export type AvailableTransition = {
  id: string; label: string; toKey: string; requiresApproval: boolean; approvalRole?: string;
};

/**
 * Registros de Builder: pasos que la persona podría dar pero a los que les falta un dato.
 * Sin esto el botón simplemente no aparece y nadie sabe qué completar.
 */
export async function blockedTransitions(ctx: OrgContext, wf: LoadedWorkflow, entityType: string, entity: Record<string, unknown>) {
  if (!entityType.startsWith("x:")) return [];
  const blocked = wf.transitions.filter((t) => (t.fromKey === entity.status || t.fromKey === "*") && (!t.permission || ctx.can(t.permission)) && !evaluate(t.guard as ConditionGroup | null, entity));
  if (!blocked.length) return [];
  const labels = new Map((await ctx.db.customFieldDefinition.findMany({ where: { entityType }, select: { key: true, label: true } })).map((f) => [f.key, f.label]));
  return blocked.map((t) => ({
    id: t.id, label: t.label,
    missing: ((t.guard as ConditionGroup).all ?? []).flatMap((c) => ("field" in c && !evaluate(c, entity) ? [labels.get(c.field.replace(/^customFields\./, "")) ?? c.field] : [])),
  }));
}

/** El tope de aprobación está en pesos: un documento en otra moneda se compara por su valor en pesos (con su TRM). */
function inPesos(entity: Record<string, unknown>) {
  const rate = copRate(entity);
  return rate === 1 ? entity : { ...entity, ...Object.fromEntries(["total", "subtotal", "tax"].filter((k) => entity[k] != null).map((k) => [k, Number(entity[k]) * rate])) };
}

export async function availableTransitions(ctx: OrgContext, entityType: string, entity: Record<string, unknown>) {
  const wf = await getWorkflow(ctx.db, entityType);
  if (!wf) return { workflow: null, transitions: [] as AvailableTransition[] };
  const transitions = wf.transitions
    .filter((t) => t.fromKey === entity.status || t.fromKey === "*")
    .filter((t) => !t.permission || ctx.can(t.permission))
    .filter((t) => evaluate(t.guard as ConditionGroup | null, entity))
    .map((t) => {
      const ap = t.approval as TransitionApproval | null;
      const price = priceApproval(entityType, entity, t, wf.states);
      const requiresApproval = (!!ap && evaluate(ap.when, inPesos(entity))) || !!price;
      return { id: t.id, label: t.label, toKey: t.toKey, requiresApproval, approvalRole: requiresApproval ? ap?.role ?? price?.role : undefined };
    });
  return { workflow: wf, transitions };
}

export async function executeTransition(ctx: OrgContext, entityType: string, entityId: string, transitionId: string) {
  const def = getEntity(entityType);
  const entity = await def.load(ctx.db, entityId);
  if (!entity || !sameObject(entityType, entity)) throw new Error(`${def.label} no encontrado`);

  const wf = await getWorkflow(ctx.db, entityType);
  const t = wf?.transitions.find((x) => x.id === transitionId);
  if (!wf || !t) throw new Error("Transición no existe");
  if (t.fromKey !== "*" && t.fromKey !== entity.status) throw new Error("La transición no aplica al estado actual");
  // Una transición con permiso propio (p. ej. aprobar requisiciones) lo exige a él; sin permiso propio, se necesita poder editar el registro
  if (t.permission ? !ctx.can(t.permission) : !ctx.can(def.writePermission)) throw new Error(`Permiso requerido: ${t.permission ?? def.writePermission}`);
  // Alcance "solo sus registros" en ventas (también oportunidades y prospectos del CRM)
  if (["quote", "sales_order", "opportunity", "lead"].includes(entityType) && ctx.restricted("scope:own:sales") && entity.ownerId !== ctx.user.id) throw new Error(`${def.label} no encontrado`);
  if (!evaluate(t.guard as ConditionGroup | null, entity)) throw new Error("No se cumplen las condiciones de la transición");
  // Quien pidió la requisición no la aprueba ni la rechaza si hay otra persona que pueda hacerlo (el propietario sí puede)
  if (entityType === "requisition" && t.permission && entity.status === "submitted" && entity.requesterId === ctx.user.id && ctx.role.key !== "OWNER") {
    const ms = await ctx.db.membership.findMany({ where: { status: "ACTIVE", userId: { not: ctx.user.id } }, select: { permissionsOverride: true, role: { select: { permissions: true } } } });
    if (ms.some((m) => hasPermission(membershipPermissions(m), t.permission!))) throw new Error("No puedes decidir tu propia requisición: debe hacerlo otra persona autorizada");
  }
  // Un pedido con algo ya facturado no se cancela (se anula con nota crédito): vale también para flujos ya creados por cada empresa
  if (entityType === "sales_order" && t.toKey === "canceled" && (await ctx.db.salesOrderLine.count({ where: { salesOrderId: entityId, order: { organizationId: ctx.orgId }, invoicedQty: { gt: 0 } } }))) {
    throw new Error("El pedido ya tiene productos facturados: anúlalo con una nota crédito en lugar de cancelarlo");
  }
  // Compras: con algo recibido o facturado no se cancela; una cancelada no revive si su requisición ya se pidió en otra
  if (entityType === "purchase_order" && t.toKey === "canceled") await (await import("@/lib/apps/purchasing")).assertPurchaseCancelable(ctx, entityId);
  if (entityType === "purchase_order" && entity.status === "canceled" && t.toKey !== "canceled") await (await import("@/lib/apps/purchasing")).assertPurchaseRevivable(ctx, entityId);

  const ap = t.approval as TransitionApproval | null;
  const byAmount = !!ap && evaluate(ap.when, inPesos(entity));
  const price = priceApproval(entityType, entity, t, wf.states);
  if (byAmount || price) {
    const pendingState = byAmount ? ap!.pendingState : price!.pendingState;
    const reasons = [byAmount ? ap!.reason ?? `${def.label} ${def.title(entity)} requiere aprobación para "${t.label}"` : null, price ? `Precio o descuento: ${price.reason}` : null].filter(Boolean);
    await applyStatus(ctx, entityType, entityId, pendingState, `Solicitud: ${t.label}`);
    await requestApproval(ctx, {
      entityType, entityId, requiredRoleKey: byAmount ? ap!.role : price!.role,
      reason: reasons.join(" · "),
      onApproveState: t.toKey, onRejectState: String(entity.status), transitionId: t.id,
    });
    return { pendingApproval: true };
  }

  const { before, after } = splitActions(entityType, (t.actions ?? []) as ActionSpec[]);
  // Primero el pedido: si falla, la cotización sigue igual (no queda convertida sin pedido)
  if (before.length) await runActions(before, { ctx, entityType, entityId, facts: entity });
  await applyStatus(ctx, entityType, entityId, t.toKey, t.label);
  if (after.length) {
    const fresh = (await def.load(ctx.db, entityId)) ?? entity;
    await runActions(after, { ctx, entityType, entityId, facts: fresh });
  }
  return { pendingApproval: false };
}
