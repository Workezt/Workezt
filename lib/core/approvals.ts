import type { ExecContext, OrgContext } from "./context";
import { emitEvent } from "./events";
import { addActivity, approversOf, notify } from "./notify";
import { applyStatus, splitActions } from "./workflow";
import { getEntityOrNull } from "./entities";
import { ACTION_TYPES, runAction, runActions, type ActionSpec } from "./automations";
import { hasPermission, isRestricted, membershipPermissions } from "./permissions";
import { Prisma } from "@/lib/generated/prisma/client";
import { money } from "@/lib/ui/format";

/** Documentos de compra: su valor es un costo y no se muestra a quien tiene «Ocultar costos». */
export const COST_DOCS = new Set(["purchase_order", "requisition", "bill", "employee_advance", "expense_report", "petty_cash_replenishment"]);
/** Documentos de ventas con alcance «solo lo suyo» (scope:own:sales). */
const OWN_SALES_DOCS = ["quote", "sales_order", "opportunity"];

/**
 * Tapa los montos de un texto («$ 1.234.567», «1.500.000», «1500000», «$600»). Lo usa el motivo de una
 * aprobación de compra que ve alguien sin costos: una automatización puede haber metido el total en el motivo.
 */
export function redactMoney(text: string) {
  return text.replace(/(?<![\w\-/.,])(?:\$\s?\d[\d.,]*\d|\$\s?\d|\d{1,3}(?:[.,]\d{3})+(?:,\d+)?|\d{4,}(?:[.,]\d+)?)(?![\w\-/])/g, "$ •••");
}
/** ¿Esta persona (por sus permisos) no debe ver montos en esta aprobación? */
const hidesAmount = (perms: readonly string[], entityType: string) => COST_DOCS.has(entityType) && isRestricted(perms, "deny:costs");
/** Motivo (o comentario) de una aprobación tal como lo puede ver esta persona. */
export const visibleReason = (ctx: Pick<OrgContext, "restricted">, a: { entityType: string }, text: string) => (COST_DOCS.has(a.entityType) && ctx.restricted("deny:costs") ? redactMoney(text) : text);

type Member = { userId: string; perms: string[] };
async function members(ctx: ExecContext): Promise<Member[]> {
  return (await ctx.db.membership.findMany({ where: { status: "ACTIVE" }, select: { userId: true, permissionsOverride: true, role: { select: { permissions: true } } } }))
    .map((m) => ({ userId: m.userId, perms: membershipPermissions(m) }));
}

type ApprovalRequest = { entityType: string; entityId: string; requiredRoleKey: string; reason: string; onApproveState?: string; onRejectState?: string; transitionId?: string; forbidSelf?: boolean };

export async function requestApproval(ctx: ExecContext, a: ApprovalRequest) {
  const existing = await ctx.db.approval.findFirst({
    where: { entityType: a.entityType, entityId: a.entityId, status: "PENDING", requiredRoleKey: a.requiredRoleKey },
  });
  if (existing) return existing;
  const approval = await createApprovalRow(ctx, a);
  await announceApproval(ctx, approval.id);
  return approval;
}

/** Solo crea la solicitud (sirve dentro de una transacción, con `ctx.db` = la transacción). Después: announceApproval. */
export async function createApprovalRow(ctx: ExecContext, a: ApprovalRequest) {
  return ctx.db.approval.create({ data: { organizationId: ctx.orgId, ...a, requestedById: ctx.actorId } });
}

/** Historial, aviso a quien puede decidir y evento de una solicitud ya creada. */
export async function announceApproval(ctx: ExecContext, approvalId: string) {
  const a = await ctx.db.approval.findUnique({ where: { id: approvalId } });
  if (!a) return;
  const role = await ctx.db.role.findFirst({ where: { key: a.requiredRoleKey }, select: { name: true } });
  // En compras, el historial del documento lo ven también quienes no ven costos: va sin montos
  await addActivity(ctx, a.entityType, a.entityId, `Aprobación solicitada a ${role?.name ?? a.requiredRoleKey}: ${COST_DOCS.has(a.entityType) ? redactMoney(a.reason) : a.reason}`);
  // Si nadie tiene ese rol (empresas pequeñas), avisa a quien puede decidir todas.
  // Solo a quien puede abrir el documento: si no, el aviso llevaría a una bandeja vacía.
  const def = getEntityOrNull(a.entityType);
  const team = await members(ctx);
  const permsOf = new Map(team.map((m) => [m.userId, m.perms]));
  const readers = def ? new Set(team.filter((m) => hasPermission(m.perms, def.readPermission)).map((m) => m.userId)) : null;
  const all = await approversOf(ctx, a.requiredRoleKey);
  const able = all.filter((x) => !readers || readers.has(x.userId));
  const approvers = able.length ? able : all;
  const direct = approvers.filter((x) => x.direct);
  const to = (direct.length ? direct : approvers).map((x) => x.userId);
  // Quien no ve costos recibe el aviso de una compra sin montos
  const blind = to.filter((u) => hidesAmount(permsOf.get(u) ?? [], a.entityType));
  await notify(ctx, to.filter((u) => !blind.includes(u)), { title: "Aprobación requerida", body: a.reason, link: "/approvals" });
  await notify(ctx, blind, { title: "Aprobación requerida", body: redactMoney(a.reason), link: "/approvals" });
  await emitEvent(ctx, "ApprovalRequested", "approval", a.id, { entityType: a.entityType, entityId: a.entityId, role: a.requiredRoleKey });
}

/** ¿Puede esta persona abrir el documento de una aprobación? App activa, permiso de lectura y alcance «solo lo suyo» en ventas. */
export function canOpenDocument(ctx: OrgContext, entityType: string, doc?: Record<string, unknown> | null) {
  return canOpenWith(ctx, { can: ctx.can, restricted: ctx.restricted }, ctx.user.id, entityType, doc);
}

type Access = { can: (p: string) => boolean; restricted: (k: "scope:own:sales") => boolean };
const accessOf = (perms: readonly string[]): Access => ({ can: (p) => hasPermission(perms, p), restricted: (k) => isRestricted(perms, k) });

/** Lo mismo, para otra persona de la empresa (con sus permisos): las apps activas son las de la empresa. */
function canOpenWith(ctx: Pick<OrgContext, "hasModule">, who: Access, userId: string, entityType: string, doc?: Record<string, unknown> | null) {
  const def = getEntityOrNull(entityType);
  if (!def || !ctx.hasModule(def.module) || !who.can(def.readPermission)) return false;
  if (doc && OWN_SALES_DOCS.includes(entityType) && who.restricted("scope:own:sales") && doc.ownerId !== userId) return false;
  return true;
}

export function canDecide(ctx: OrgContext, requiredRoleKey: string) {
  return ctx.can("approvals.write") && (ctx.role.key === requiredRoleKey || ctx.can("approvals.override"));
}

/**
 * Nadie aprueba su propia solicitud si hay otra persona que pueda decidirla. El propietario sí puede,
 * salvo que la transición lo prohíba (`forbidSelf`).
 * Solo cuenta quien de verdad podría decidir: con el rol (o decide todas) y que pueda abrir el documento.
 */
export async function mustBeOther(ctx: OrgContext, a: { requestedById: string | null; requiredRoleKey: string; entityType: string; entityId: string; forbidSelf?: boolean }, doc?: Record<string, unknown> | null) {
  if (a.requestedById !== ctx.user.id) return false;
  // La transición lo prohíbe sin excepciones: ni el Propietario ni por falta de otra persona
  if (a.forbidSelf) return true;
  if (ctx.role.key === "OWNER") return false;
  return othersCanDecide(ctx, a, doc);
}

/** ¿Hay otra persona que de verdad pueda decidirla? */
export async function othersCanDecide(ctx: OrgContext, a: { requiredRoleKey: string; entityType: string; entityId: string }, doc?: Record<string, unknown> | null) {
  const others = (await approversOf(ctx, a.requiredRoleKey)).filter((x) => x.userId !== ctx.user.id);
  if (!others.length) return false;
  if (!getEntityOrNull(a.entityType)) return true;
  const record = doc !== undefined ? doc : await getEntityOrNull(a.entityType)!.load(ctx.db, a.entityId).catch(() => null);
  const permsOf = new Map((await members(ctx)).map((m) => [m.userId, m.perms]));
  return others.some((x) => canOpenWith(ctx, accessOf(permsOf.get(x.userId) ?? []), x.userId, a.entityType, record));
}

// ───────── Cupo de crédito: cómo está hoy el cliente de un pedido por aprobar ─────────

/** Para aprobaciones de pedidos por cupo o mora: la situación de HOY (no bloquea, solo informa). */
export async function creditToday(ctx: OrgContext | ExecContext, a: { entityType: string; reason: string }, doc: Record<string, unknown> | null | undefined) {
  if (a.entityType !== "sales_order" || !doc || typeof doc.customerId !== "string" || !/cupo|vencid/i.test(a.reason)) return null;
  const { creditExposure, orderOpenAmount } = await import("@/lib/apps/sales-controls");
  const invoicing = "hasModule" in ctx ? ctx.hasModule("invoicing") : true;
  const e = await creditExposure(ctx.db, doc.customerId, { excludeOrderId: String(doc.id), invoicing });
  const adding = orderOpenAmount({ total: doc.total, lines: (Array.isArray(doc.lines) ? doc.lines : []) as Parameters<typeof orderOpenAmount>[0]["lines"] });
  const parts: string[] = [];
  if (e.limit !== null) {
    const over = Math.round((e.used + adding - e.limit) * 100) / 100;
    parts.push(over > 0.005 ? `Hoy: supera el cupo en ${money(over)}` : "Hoy ya está dentro del cupo");
  }
  if (e.overdue > 0) parts.push(`Hoy tiene facturas vencidas por ${money(e.overdue)}`);
  else if (/vencid/i.test(a.reason)) parts.push("Hoy ya no tiene facturas vencidas");
  return parts.length ? { text: parts.join(" · "), over: e.limit !== null && e.used + adding > e.limit + 0.005, overdue: e.overdue } : null;
}

// ───────── Decisión y acciones posteriores ─────────

/** Lo que quedó sin hacer después de decidir: el cambio de estado y/o acciones de la transición. */
type FollowUp = { status?: string; source?: string; actions?: ActionSpec[] };
const actionLabel = (a: ActionSpec) => ACTION_TYPES.find((t) => t.type === a.type)?.label ?? a.type;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** Corre lo pendiente (estado y acciones) sin detenerse en el primer fallo. Devuelve lo que sigue fallando. */
async function runFollowUps(ctx: OrgContext, a: { entityType: string; entityId: string }, f: FollowUp) {
  const errors: string[] = [];
  const left: FollowUp = {};
  if (f.status) {
    // applyStatus no hace nada si el documento ya está en ese estado: reintentar es seguro
    try { await applyStatus(ctx, a.entityType, a.entityId, f.status, f.source ?? "Aprobación"); }
    catch (e) { errors.push(`cambio de estado: ${errText(e)}`); left.status = f.status; left.source = f.source; }
  }
  if (f.actions?.length) {
    const facts = (await getEntityOrNull(a.entityType)?.load(ctx.db, a.entityId)) ?? {};
    for (const spec of f.actions) {
      try { await runAction(spec, { ctx, entityType: a.entityType, entityId: a.entityId, facts }); }
      catch (e) { errors.push(`${actionLabel(spec)}: ${errText(e)}`); (left.actions ??= []).push(spec); }
    }
  }
  return { errors, left };
}

async function saveFollowUp(ctx: ExecContext, id: string, errors: string[], left: FollowUp) {
  await ctx.db.approval.update({ where: { id }, data: errors.length
    ? { followUpError: errors.join(" · ").slice(0, 1000), followUpAt: new Date(), followUpFailed: left as Prisma.InputJsonValue }
    : { followUpError: null, followUpAt: null, followUpFailed: Prisma.DbNull } });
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

  // Lo que se exigía al solicitar debe seguir cumpliéndose al aprobar (el registro se pudo editar en la espera)
  if (approve && before && approval.transitionId) {
    const { stillMeetsRules } = await import("./workflow");
    await stillMeetsRules(ctx, approval.entityType, before, approval.transitionId, approval.onRejectState);
  }

  const claimed = await ctx.db.approval.updateMany({
    where: { id: approval.id, status: "PENDING" },
    data: { status: approve ? "APPROVED" : "REJECTED", decidedById: ctx.user.id, decidedAt: new Date(), comment },
  });
  if (claimed.count !== 1) throw new Error("Otra persona ya decidió esta aprobación. Recarga la pantalla.");
  const nextState = approve ? approval.onApproveState : approval.onRejectState;
  // Acciones que van antes del cambio de estado (convertir la cotización en pedido): si fallan, la aprobación vuelve a quedar pendiente
  const t = approve && approval.transitionId ? await ctx.db.workflowTransition.findUnique({ where: { id: approval.transitionId } }) : null;
  const { before: first, after: rest } = splitActions(approval.entityType, (t?.actions ?? []) as ActionSpec[]);
  if (first.length) {
    try {
      await runActions(first, { ctx, entityType: approval.entityType, entityId: approval.entityId, facts: before ?? {} });
    } catch (e) {
      await ctx.db.approval.update({ where: { id: approval.id }, data: { status: "PENDING", decidedById: null, decidedAt: null, comment: null } });
      throw e;
    }
  }
  const failed: FollowUp = {};
  const errors: string[] = [];
  if (nextState && def?.setStatus) {
    try {
      await applyStatus(ctx, approval.entityType, approval.entityId, nextState, approve ? "Aprobación" : "Rechazo");
    } catch (e) {
      // El documento no avanzó: la aprobación vuelve a quedar pendiente en vez de perderse
      const now = await def.load(ctx.db, approval.entityId).catch(() => null);
      if (now && now.status === before?.status) {
        await ctx.db.approval.update({ where: { id: approval.id }, data: { status: "PENDING", decidedById: null, decidedAt: null, comment: null } });
        throw e;
      }
      // Avanzó a medias: la decisión queda, y lo que falló se registra para reintentarlo
      errors.push(`cambio de estado: ${errText(e)}`);
      failed.status = nextState; failed.source = approve ? "Aprobación" : "Rechazo";
    }
  }
  // Pedido por cupo o mora: cómo está el cliente hoy, para que quede en el historial (no bloquea)
  const credit = approve ? await creditToday(ctx, approval, before).catch(() => null) : null;
  await addActivity(ctx, approval.entityType, approval.entityId,
    `${approve ? "Aprobado" : "Rechazado"} por ${ctx.user.name}${comment ? `: ${comment}` : ""}${credit ? ` · ${credit.text}` : ""}`);
  // Al aprobar, se ejecutan las acciones configuradas en la transición original (p.ej. crear recepción)
  if (approve && rest.length) {
    const r = await runFollowUps(ctx, approval, { actions: rest });
    errors.push(...r.errors);
    if (r.left.actions) failed.actions = r.left.actions;
  }
  if (errors.length) {
    await saveFollowUp(ctx, approval.id, errors, failed);
    await addActivity(ctx, approval.entityType, approval.entityId, `${approve ? "Aprobado" : "Rechazado"}, pero falló: ${errors.join(" · ")}`);
  }
  // Aviso a quien pidió y evento: siempre, también si algo falló
  if (approval.requestedById) {
    const body = `${comment ? `${approval.reason} · ${comment}` : approval.reason}${errors.length ? ` · Falló: ${errors.join(" · ")}` : ""}`;
    const requester = (await members(ctx)).find((m) => m.userId === approval.requestedById);
    await notify(ctx, [approval.requestedById], {
      title: approve ? (errors.length ? "Solicitud aprobada, con acciones pendientes" : "Solicitud aprobada") : "Solicitud rechazada",
      body: requester && hidesAmount(requester.perms, approval.entityType) ? redactMoney(body) : body,
      link: def?.path(approval.entityId),
    });
  }
  await emitEvent(ctx, "ApprovalDecided", "approval", approval.id, { approved: approve, entityType: approval.entityType, entityId: approval.entityId, ...(errors.length ? { followUpError: errors.join(" · ") } : {}) });
  return { followUpError: errors.length ? errors.join(" · ") : null };
}

/**
 * «Reintentar»: vuelve a correr SOLO lo que falló después de decidir (el cambio de estado, que no hace nada si ya
 * está hecho, y las acciones que fallaron). Lo hace quien puede decidir la aprobación y abrir el documento.
 */
export async function retryApprovalFollowUps(ctx: OrgContext, approvalId: string) {
  const a = await ctx.db.approval.findUnique({ where: { id: approvalId } });
  if (!a || !a.followUpError || !a.followUpAt) throw new Error("Esta aprobación no tiene acciones pendientes. Recarga la pantalla.");
  if (!canDecide(ctx, a.requiredRoleKey)) throw new Error("Solo quien puede decidir esta aprobación puede reintentar");
  const def = getEntityOrNull(a.entityType);
  const doc = def ? await def.load(ctx.db, a.entityId).catch(() => null) : null;
  if (def && !doc) throw new Error("El documento ya no existe");
  if (def && !canOpenDocument(ctx, a.entityType, doc)) throw new Error("No tienes acceso a este documento");
  // Un solo reintento a la vez: se toma con la marca de tiempo del último fallo
  const claimed = await ctx.db.approval.updateMany({ where: { id: a.id, followUpAt: a.followUpAt }, data: { followUpAt: new Date() } });
  if (claimed.count !== 1) throw new Error("Otra persona ya está reintentando. Recarga la pantalla.");
  const { errors, left } = await runFollowUps(ctx, a, (a.followUpFailed ?? {}) as FollowUp);
  await saveFollowUp(ctx, a.id, errors, left);
  await addActivity(ctx, a.entityType, a.entityId, errors.length ? `Reintento de ${ctx.user.name}: sigue fallando: ${errors.join(" · ")}` : `Acciones de la aprobación completadas al reintentar (${ctx.user.name})`);
  return { ok: errors.length === 0, error: errors.length ? errors.join(" · ") : null };
}
