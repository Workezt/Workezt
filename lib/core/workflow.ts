import { copRate } from "./parse";
import type { ExecContext, OrgContext } from "./context";
import type { TenantDb } from "./db";
import { conditionMet, describe, evaluate, type Condition, type ConditionGroup } from "./conditions";
import { getEntity, StatusChangedError } from "./entities";
import { addActivity } from "./notify";
import { emitEvent } from "./events";
import { othersCanDecide, requestApproval } from "./approvals";
import { guardAllows, lineGap, roleAllowed, rulesOf, type TransitionRules } from "./transition-rules";
import { namesFor } from "./condition-names";
import type { FieldDef } from "./custom-fields";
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
/** `onlyFrom`: cambio que solo aplica si sigue en ese estado (si no, no hace nada). Devuelve si cambió algo. */
export async function applyStatus(ctx: ExecContext, entityType: string, entityId: string, status: string, source: string, onlyFrom?: string): Promise<boolean> {
  const def = getEntity(entityType);
  if (!def.setStatus) throw new Error(`${def.label} no tiene estados`);
  const current = await def.load(ctx.db, entityId);
  if (!current || !sameObject(entityType, current)) throw new Error(`${def.label} no encontrado`);
  const from = String(current.status ?? "");
  if (from === status) return false;
  if (onlyFrom !== undefined && from !== onlyFrom) return false;

  // Terminar una orden (cerrarla por lo hecho, un botón, una automatización) puede exigir un registro liberado.
  // Si ya está toda producida, se revisó al registrar esa producción.
  if (entityType === "production" && status === "done" && Number(current.producedQty) < Number(current.quantity)) {
    const { assertProductionReleased } = await import("@/lib/apps/custom-chain");
    await assertProductionReleased(ctx, { id: entityId, productId: String(current.productId), salesOrderId: current.salesOrderId ? String(current.salesOrderId) : null });
  }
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
  return true;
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
  /** Campos que se piden al ejecutarla */ ask: FieldDef[];
};

/**
 * Registros de Builder: pasos que la persona podría dar pero a los que les falta un dato.
 * Sin esto el botón simplemente no aparece y nadie sabe qué completar.
 */
export async function blockedTransitions(ctx: OrgContext, wf: LoadedWorkflow, entityType: string, entity: Record<string, unknown>) {
  const custom = entityType.startsWith("x:");
  const steps = wf.transitions.filter((t) => (t.fromKey === entity.status || t.fromKey === "*") && (!t.permission || ctx.can(t.permission)))
    .map((t) => { const rules = rulesOf(t); return { t, rules, role: !roleAllowed(rules, ctx), guard: custom && !guardAllows(t.guard as ConditionGroup | null, entity, rules.ask), gap: custom ? lineGap(rules.lines, entity.lines) : null }; })
    .filter((x) => x.role || x.guard || x.gap);
  if (!steps.length) return [];
  const names = await namesFor(ctx, entityType, steps.map((x) => x.t.guard as ConditionGroup | null));
  const roles = steps.some((x) => x.role) ? new Map((await ctx.db.role.findMany({ select: { key: true, name: true } })).map((r) => [r.key, r.name])) : null;
  const out: { id: string; label: string; reason: string }[] = [];
  for (const { t, rules, role, guard, gap } of steps) {
    if (role) { out.push({ id: t.id, label: t.label, reason: `lo hace ${rules.roles!.map((k) => roles?.get(k) ?? k).join(" o ")}` }); continue; }
    const reasons = guard ? unmet(t.guard as ConditionGroup, entity, names) : [];
    if (gap) reasons.push(await gapText(ctx, entityType, rules, gap));
    out.push({ id: t.id, label: t.label, reason: reasons.join("; ") || "aún no se cumplen las condiciones" });
  }
  return out;
}

/** Lo que falta de una condición, en palabras: «falta Motivo» o «se necesita que …». */
function unmet(g: ConditionGroup, entity: unknown, names: (c: Condition) => { field: string; value: string }): string[] {
  const failing = (g.all ?? []).filter((c) => !evaluate(c, entity));
  const empty = failing.flatMap((c) => ("field" in c && c.op === "is_not_empty" ? [names(c).field] : []));
  const rest = failing.filter((c) => !("field" in c && c.op === "is_not_empty"));
  const any = g.any?.length && !g.any.some((c) => evaluate(c, entity)) ? [`se necesita que ${describe({ any: g.any }, names).replace(/^\(|\)$/g, "")}`] : [];
  return [...(empty.length ? [`falta ${empty.join(", ")}`] : []), ...rest.map((c) => `se necesita que ${describe(c, names)}`), ...any];
}

/** «una línea con Fase «Fabricación» y Lote, Fin». */
async function gapText(ctx: ExecContext, entityType: string, rules: TransitionRules, gap: string[]) {
  const defs = await ctx.db.customFieldDefinition.findMany({ where: { entityType: `${entityType}:line` } });
  const label = (k: string) => defs.find((d) => d.key === k)?.label ?? k, r = rules.lines!, where = defs.find((d) => d.key === r.field);
  const value = where && Array.isArray(where.options) ? (where.options as { value: string; label: string }[]).find((o) => o.value === r.value)?.label ?? r.value : r.value;
  const line = r.field ? `una línea con ${label(r.field)} «${value}»` : "una línea";
  if (gap.length) return `falta completar ${gap.map(label).join(", ")} en ${line}`;
  return `falta ${line}${r.required.length ? ` que tenga ${r.required.map(label).join(", ")}` : ""}`;
}

/** Al aprobar: las condiciones y líneas que se exigieron al solicitar. Solo en transiciones con reglas propias. */
export async function stillMeetsRules(ctx: OrgContext, entityType: string, entity: Record<string, unknown>, transitionId: string, from: string | null) {
  const t = entityType.startsWith("x:") ? await ctx.db.workflowTransition.findUnique({ where: { id: transitionId } }) : null;
  if (!t?.rules) return;
  const rules = rulesOf(t), facts = { ...entity, status: from ?? entity.status };
  const missing = evaluate(t.guard as ConditionGroup | null, facts) ? [] : unmet(t.guard as ConditionGroup, facts, await namesFor(ctx, entityType, [t.guard as ConditionGroup]));
  const gap = lineGap(rules.lines, entity.lines);
  if (gap) missing.push(await gapText(ctx, entityType, rules, gap));
  if (missing.length) throw new Error(`El registro cambió y ya no cumple lo que pide «${t.label}»: ${missing.join("; ")}`);
}

/** El tope de aprobación está en pesos: un documento en otra moneda se compara por su valor en pesos (con su TRM). */
function inPesos(entity: Record<string, unknown>) {
  const rate = copRate(entity);
  return rate === 1 ? entity : { ...entity, ...Object.fromEntries(["total", "subtotal", "tax"].filter((k) => entity[k] != null).map((k) => [k, Number(entity[k]) * rate])) };
}

export async function availableTransitions(ctx: OrgContext, entityType: string, entity: Record<string, unknown>) {
  const wf = await getWorkflow(ctx.db, entityType);
  if (!wf) return { workflow: null, transitions: [] as AvailableTransition[] };
  const custom = entityType.startsWith("x:");
  const asked = custom && wf.transitions.some((t) => rulesOf(t).ask?.length) ? await ctx.db.customFieldDefinition.findMany({ where: { entityType } }) : [];
  const transitions = wf.transitions
    .filter((t) => t.fromKey === entity.status || t.fromKey === "*")
    .filter((t) => !t.permission || ctx.can(t.permission))
    .filter((t) => roleAllowed(rulesOf(t), ctx))
    .filter((t) => (custom ? guardAllows(t.guard as ConditionGroup | null, entity, rulesOf(t).ask) && !lineGap(rulesOf(t).lines, entity.lines) : evaluate(t.guard as ConditionGroup | null, entity)))
    .map((t) => {
      const ap = t.approval as TransitionApproval | null;
      const price = priceApproval(entityType, entity, t, wf.states);
      const requiresApproval = (!!ap && evaluate(ap.when, inPesos(entity))) || !!price;
      return { id: t.id, label: t.label, toKey: t.toKey, requiresApproval, approvalRole: requiresApproval ? ap?.role ?? price?.role : undefined, ask: (rulesOf(t).ask ?? []).flatMap((k) => asked.find((d) => d.key === k) ?? []) };
    });
  return { workflow: wf, transitions };
}

export type TransitionResult = { pendingApproval: boolean; /** Envío repetido: ya estaba hecho, no se volvió a ejecutar */ repeated?: boolean; /** Algo que la persona debe saber aunque haya funcionado */ warning?: string };

/** ¿El documento ya está donde lo dejaría esta transición (hecha o esperando su aprobación)? */
async function alreadyApplied(ctx: OrgContext, entityType: string, entityId: string, status: string, t: { id: string; toKey: string; approval: unknown }): Promise<TransitionResult | null> {
  if (status === t.toKey) return { pendingApproval: false, repeated: true };
  const waiting = await ctx.db.approval.findFirst({ where: { entityType, entityId, transitionId: t.id, status: "PENDING" }, select: { id: true } });
  return waiting && status === ((t.approval as TransitionApproval | null)?.pendingState ?? status) ? { pendingApproval: true, repeated: true } : null;
}

/**
 * `seen`: estado que la persona tenía en pantalla. Si el documento ya no está ahí, no se ejecuta: un doble clic
 * se reconoce como repetido y una pantalla vieja no mueve el documento desde un estado que la persona no vio.
 * `answers`: lo que la transición pide al ejecutarla (rules.ask), por clave de campo.
 */
export async function executeTransition(ctx: OrgContext, entityType: string, entityId: string, transitionId: string, seen?: string, answers: Record<string, unknown> = {}): Promise<TransitionResult> {
  const def = getEntity(entityType);
  let entity = await def.load(ctx.db, entityId);
  if (!entity || !sameObject(entityType, entity)) throw new Error(`${def.label} no encontrado`);

  const wf = await getWorkflow(ctx.db, entityType);
  const t = wf?.transitions.find((x) => x.id === transitionId);
  if (!wf || !t) throw new Error("Transición no existe");
  const moved = seen !== undefined && seen !== String(entity.status);
  if (!moved && t.fromKey !== "*" && t.fromKey !== entity.status) throw new Error("La transición no aplica al estado actual");
  // Una transición con permiso propio (p. ej. aprobar requisiciones) lo exige a él; sin permiso propio, se necesita poder editar el registro
  if (t.permission ? !ctx.can(t.permission) : !ctx.can(def.writePermission)) throw new Error(`Permiso requerido: ${t.permission ?? def.writePermission}`);
  const rules = rulesOf(t);
  if (!roleAllowed(rules, ctx)) {
    const names = await ctx.db.role.findMany({ where: { key: { in: rules.roles } }, select: { name: true } });
    throw new Error(`«${t.label}» solo lo puede hacer: ${names.map((r) => r.name).join(", ") || "un rol que ya no existe"}`);
  }
  // Alcance "solo sus registros" en ventas (también oportunidades y prospectos del CRM)
  if (["quote", "sales_order", "opportunity", "lead"].includes(entityType) && ctx.restricted("scope:own:sales") && entity.ownerId !== ctx.user.id) throw new Error(`${def.label} no encontrado`);
  // Después de revisar permisos y alcance: quien no podría ejecutarla tampoco recibe el resultado
  if (moved) {
    const done = (t.fromKey === "*" || t.fromKey === seen) ? await alreadyApplied(ctx, entityType, entityId, String(entity.status), t) : null;
    if (done) return done;
    throw new StatusChangedError();
  }
  const custom = entityType.startsWith("x:");
  // Lo que se pide al ejecutar se exige siempre de nuevo: el motivo de una devolución anterior no sirve para esta
  const given = custom && rules.ask?.length ? await (await import("@/lib/apps/custom-objects")).readAnswers(ctx, entityType, rules.ask, answers) : null;
  if (given) {
    // Como al cargar el registro: lo propio (estado, número) manda sobre un campo que se llame igual
    const before = entity.customFields as Record<string, unknown>, all = entity;
    const top = Object.fromEntries(Object.entries(given.values).filter(([k]) => !(k in all) || all[k] === before[k]));
    entity = { ...entity, ...top, customFields: { ...before, ...given.values } };
  }
  if (!evaluate(t.guard as ConditionGroup | null, entity)) throw new Error("No se cumplen las condiciones de la transición");
  const gap = custom ? lineGap(rules.lines, entity.lines) : null;
  if (gap) throw new Error(`Para «${t.label}» ${await gapText(ctx, entityType, rules, gap)}`);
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

  // Dos envíos a la vez: solo uno cambia el estado; el otro no repite acciones ni solicitudes
  const from = String(entity.status);
  const moveOnce = async (to: string, source: string): Promise<TransitionResult | null> => {
    try {
      if (given && !(await given.save(entityId, from))) throw new StatusChangedError();
      // Esperar la aprobación en el mismo estado no cambia nada: no es un envío repetido
      if ((await applyStatus(ctx, entityType, entityId, to, source, from)) || to === from) { await given?.log(entityId, t.label); return null; }
    } catch (e) {
      if (!(e instanceof StatusChangedError)) throw e;
    }
    const now = await def.load(ctx.db, entityId);
    if (now && String(now.status) === to) return { pendingApproval: to !== t.toKey, repeated: true };
    throw new StatusChangedError();
  };
  const ap = t.approval as TransitionApproval | null;
  const byAmount = !!ap && evaluate(ap.when, inPesos(entity));
  const price = priceApproval(entityType, entity, t, wf.states);
  if (byAmount || price) {
    const pendingState = byAmount ? ap!.pendingState : price!.pendingState;
    const reasons = [byAmount ? ap!.reason ?? `${def.label} ${def.title(entity)} requiere aprobación para "${t.label}"` : null, price ? `Precio o descuento: ${price.reason}` : null].filter(Boolean);
    const twin = await moveOnce(pendingState, `Solicitud: ${t.label}`);
    if (twin) return twin;
    await requestApproval(ctx, {
      entityType, entityId, requiredRoleKey: byAmount ? ap!.role : price!.role,
      reason: reasons.join(" · "),
      onApproveState: t.toKey, onRejectState: from, transitionId: t.id, ...(rules.forbidSelf ? { forbidSelf: true } : {}),
    });
    const role = byAmount ? ap!.role : price!.role;
    if (rules.forbidSelf && !(await othersCanDecide(ctx, { requiredRoleKey: role, entityType, entityId }))) {
      const name = (await ctx.db.role.findFirst({ where: { key: role }, select: { name: true } }))?.name ?? role;
      return { pendingApproval: true, warning: `Nadie más puede aprobarla: pide que alguien más tenga el rol ${name}, porque tú no puedes aprobar tu propia solicitud.` };
    }
    return { pendingApproval: true };
  }

  const { before, after } = splitActions(entityType, (t.actions ?? []) as ActionSpec[]);
  // Primero el pedido: si falla, la cotización sigue igual (no queda convertida sin pedido)
  if (before.length) await runActions(before, { ctx, entityType, entityId, facts: entity });
  const twin = await moveOnce(t.toKey, t.label);
  if (twin) return twin;
  if (after.length) {
    const fresh = (await def.load(ctx.db, entityId)) ?? entity;
    await runActions(after, { ctx, entityType, entityId, facts: fresh });
  }
  return { pendingApproval: false };
}
