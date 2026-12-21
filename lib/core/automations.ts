import type { ExecContext } from "./context";
import { evaluate, type ConditionGroup } from "./conditions";
import { addActivity, interpolate, notify, usersWithPermission, usersWithRole } from "./notify";
import { getEntity, getEntityOrNull } from "./entities";
import { requestApproval } from "./approvals";
import { applyStatus, getWorkflow } from "./workflow";
import { checkFieldReferences, getFieldDefs, validateField } from "./custom-fields";

/**
 * Motor de reglas de negocio y automatizaciones:
 *   WHEN <evento>  IF <condiciones>  THEN <acciones>
 * Las automatizaciones se cargan SIEMPRE con el cliente de la organización del evento,
 * por lo que es imposible ejecutar reglas de una empresa sobre datos de otra.
 */

export type ActionSpec =
  | { type: "NOTIFY"; to: "owner" | "actor" | { role: string } | { user: string }; title: string; body?: string }
  | { type: "CREATE_APPROVAL"; role: string; reason: string; onApproveState?: string; onRejectState?: string }
  | { type: "SET_STATUS"; status: string }
  | { type: "CREATE_TASK"; title: string; assignTo: "owner" | { role: string }; dueInDays?: number }
  | { type: "ADD_ACTIVITY"; content: string }
  | { type: "SET_FIELD"; field: string; value: string }
  | { type: "CREATE_INSIGHT"; severity: string; title: string; recommendedAction?: string }
  | { type: "CREATE_INVOICE"; dueDays?: number }
  | { type: "CONSUME_STOCK" }
  | { type: "CREATE_SALES_ORDER" }
  | { type: "CREATE_RECEIPT" };

export const ACTION_TYPES: { type: ActionSpec["type"]; label: string }[] = [
  { type: "NOTIFY", label: "Notificar" },
  { type: "CREATE_APPROVAL", label: "Crear aprobación" },
  { type: "SET_STATUS", label: "Cambiar estado" },
  { type: "CREATE_TASK", label: "Crear tarea" },
  { type: "ADD_ACTIVITY", label: "Registrar actividad" },
  { type: "SET_FIELD", label: "Asignar campo personalizado" },
  { type: "CREATE_INSIGHT", label: "Generar insight en Radar" },
  { type: "CREATE_SALES_ORDER", label: "Convertir en pedido de venta (cotización)" },
  { type: "CREATE_RECEIPT", label: "Generar recepción (orden de compra)" },
  { type: "CREATE_INVOICE", label: "Emitir factura (pedido o cotización)" },
  { type: "CONSUME_STOCK", label: "Descontar inventario (cotización)" },
];

export type Facts = Record<string, unknown> & { event?: Record<string, unknown> };

type RunInput = { ctx: ExecContext; entityType: string; entityId: string; facts: Facts };

async function resolveUsers(ctx: ExecContext, to: unknown, facts: Facts): Promise<string[]> {
  if (to === "owner") return [String(facts.ownerId ?? "")].filter(Boolean);
  if (to === "actor") return ctx.actorId ? [ctx.actorId] : [];
  if (to && typeof to === "object" && "role" in to) return usersWithRole(ctx, String((to as { role: string }).role));
  if (to && typeof to === "object" && "user" in to) return [String((to as { user: string }).user)];
  return [];
}

async function activeUsers(ctx: ExecContext, ids: string[]) {
  return (await ctx.db.membership.findMany({ where: { userId: { in: ids }, status: "ACTIVE" }, select: { userId: true } })).map((m) => m.userId);
}

export async function runAction(action: ActionSpec, input: RunInput): Promise<string> {
  const { ctx, entityType, entityId, facts } = input;
  const link = getEntityOrNull(entityType)?.path(entityId);
  switch (action.type) {
    case "NOTIFY": {
      // Solo miembros activos de esta empresa: un id escrito a mano no puede avisarle a alguien de afuera
      const users = await activeUsers(ctx, await resolveUsers(ctx, action.to, facts));
      const n = await notify(ctx, users, { title: interpolate(action.title, facts), body: action.body && interpolate(action.body, facts), link });
      return `Notificados ${n} usuario(s)`;
    }
    case "CREATE_APPROVAL": {
      await requestApproval(ctx, {
        entityType, entityId, requiredRoleKey: action.role, reason: interpolate(action.reason, facts),
        onApproveState: action.onApproveState, onRejectState: action.onRejectState,
      });
      return `Aprobación solicitada a ${action.role}`;
    }
    case "SET_STATUS": {
      const states = (await getWorkflow(ctx.db, entityType))?.states;
      if (states && !states.some((x) => x.key === action.status)) throw new Error(`El estado "${action.status}" ya no existe en el flujo`);
      await applyStatus(ctx, entityType, entityId, action.status, "Automatización");
      return `Estado → ${action.status}`;
    }
    case "CREATE_TASK": {
      const { dueIn } = await import("@/lib/apps/tasks");
      // Sin nadie en ese rol (o sin responsable) la tarea no se pierde: le llega al propietario
      const assigneeId = (await activeUsers(ctx, await resolveUsers(ctx, action.assignTo, facts)))[0] ?? (await usersWithRole(ctx, "OWNER"))[0] ?? null;
      const task = await ctx.db.task.create({
        data: {
          organizationId: ctx.orgId, title: interpolate(action.title, facts).slice(0, 200), assigneeId,
          dueDate: action.dueInDays === undefined ? null : new Date(`${await dueIn(ctx, action.dueInDays)}T00:00:00.000Z`),
          sourceType: entityType, sourceId: entityId,
        },
      });
      if (assigneeId) await notify(ctx, [assigneeId], { title: "Te asignaron una tarea", body: task.title, link: `/tasks?tarea=${task.id}` });
      return "Tarea creada";
    }
    case "ADD_ACTIVITY": {
      await addActivity(ctx, entityType, entityId, interpolate(action.content, facts));
      return "Actividad registrada";
    }
    case "SET_FIELD": {
      const def = getEntity(entityType);
      if (!def.customizable) return "Entidad sin campos personalizados";
      const field = (await getFieldDefs(ctx.db, entityType)).find((d) => d.key === action.field);
      if (!field) throw new Error(`El campo "${action.field}" no existe o está desactivado`);
      const [value, invalid] = validateField(field, interpolate(action.value, facts));
      if (invalid) throw new Error(invalid);
      const badRef = Object.values(await checkFieldReferences(ctx.db, [field], { [field.key]: value }))[0];
      if (badRef) throw new Error(badRef);
      // Se lee de nuevo: otra acción de la misma regla pudo cambiar otro campo
      const current = ((await def.load(ctx.db, entityId))?.customFields ?? {}) as Record<string, unknown>;
      const next = { ...current, [action.field]: value } as object;
      if (entityType.startsWith("x:")) await ctx.db.customRecord.update({ where: { id: entityId }, data: { data: next } });
      else await entityModel(ctx, entityType).update({ where: { id: entityId }, data: { customFields: next } });
      return `Campo ${action.field} asignado`;
    }
    case "CREATE_INSIGHT": {
      const title = interpolate(action.title, facts);
      await ctx.db.insight.upsert({
        where: { organizationId_fingerprint: { organizationId: ctx.orgId, fingerprint: `automation:${entityType}:${entityId}:${title}` } },
        update: { status: "OPEN" },
        create: {
          organizationId: ctx.orgId, detectorKey: "automation", kind: "PENDING_ACTION", severity: action.severity,
          title, entityType, entityId, recommendedAction: action.recommendedAction,
          responsibleUserId: (facts.ownerId as string) ?? null,
          fingerprint: `automation:${entityType}:${entityId}:${title}`,
        },
      });
      return "Insight generado";
    }
    case "CREATE_INVOICE": {
      if (entityType === "sales_order") {
        const { invoiceFromSalesOrder } = await import("@/lib/apps/invoicing");
        return `Factura ${(await invoiceFromSalesOrder(ctx, entityId)).number} emitida`;
      }
      if (entityType !== "quote") return "Solo aplica a pedidos o cotizaciones";
      const { invoiceFromQuote } = await import("@/lib/apps/sales");
      // Primero el pedido (con sus controles) y luego su factura: vence según el plazo de pago del pedido
      const inv = await invoiceFromQuote(ctx, entityId);
      return `Factura ${inv.number} emitida`;
    }
    case "CREATE_SALES_ORDER": {
      if (entityType !== "quote") return "Solo aplica a cotizaciones";
      const { salesOrderFromQuote } = await import("@/lib/apps/sales-orders");
      return `Pedido ${(await salesOrderFromQuote(ctx, entityId)).number} creado`;
    }
    case "CREATE_RECEIPT": {
      if (entityType !== "purchase_order") return "Solo aplica a órdenes de compra";
      const { createReceipt } = await import("@/lib/apps/purchasing");
      const t = await createReceipt(ctx, entityId);
      return t ? `Recepción ${t.number} generada` : "Nada por recibir";
    }
    case "CONSUME_STOCK": {
      if (entityType !== "quote") return "Solo aplica a cotizaciones";
      const { quickMove } = await import("@/lib/apps/stock");
      const lines = await ctx.db.quote.findUniqueOrThrow({ where: { id: entityId }, include: { lines: true } });
      let n = 0;
      for (const l of lines.lines) {
        if (!l.productId) continue;
        await quickMove(ctx, l.productId, "OUT", Number(l.quantity), `Pedido ${lines.number}`);
        n++;
      }
      return `Inventario descontado en ${n} producto(s)`;
    }
  }
}

/** Acceso genérico al delegate de Prisma de una entidad personalizable. */
function entityModel(ctx: ExecContext, entityType: string) {
  const map: Record<string, unknown> = {
    customer: ctx.db.customer, contact: ctx.db.contact, opportunity: ctx.db.opportunity, quote: ctx.db.quote,
    product: ctx.db.product, supplier: ctx.db.supplier, nonconformity: ctx.db.nonconformity, employee: ctx.db.employee,
  };
  const m = map[entityType];
  if (!m) throw new Error(`Sin modelo para ${entityType}`);
  return m as { update(args: { where: { id: string }; data: { customFields: object } }): Promise<unknown> };
}

/** Ejecuta en orden. `done` recibe cada resultado apenas termina: si una acción falla, quien llama sabe cuáles ya corrieron. */
export async function runActions(actions: ActionSpec[], input: RunInput, done: string[] = []): Promise<string[]> {
  for (const a of actions) done.push(await runAction(a, input));
  return done;
}

const ONLY_FOR: Partial<Record<ActionSpec["type"], string[]>> = {
  CREATE_INVOICE: ["quote", "sales_order"], CONSUME_STOCK: ["quote"], CREATE_SALES_ORDER: ["quote"], CREATE_RECEIPT: ["purchase_order"],
};

/** Revisa y completa las acciones antes de guardarlas: una regla guardada debe poder ejecutarse. Devuelve el error, si hay. */
export async function checkActions(ctx: ExecContext, entityType: string, actions: Record<string, unknown>[]): Promise<string | null> {
  const roles = new Set((await ctx.db.role.findMany({ select: { key: true } })).map((r) => r.key));
  const states = entityType === "custom" ? null : (await getWorkflow(ctx.db, entityType))?.states.map((x) => x.key) ?? [];
  const text = (a: Record<string, unknown>, k: string) => String(a[k] ?? "").trim();
  for (const [i, a] of actions.entries()) {
    const label = ACTION_TYPES.find((t) => t.type === a.type)?.label;
    if (!label) return "Hay una acción que no existe";
    const bad = (m: string) => `Acción ${i + 1} (${label}): ${m}`;
    const only = ONLY_FOR[a.type as ActionSpec["type"]];
    if (only && !only.includes(entityType)) return bad("no aplica a este evento");
    for (const k of ["to", "assignTo"]) {
      const role = (a[k] as { role?: string } | undefined)?.role;
      if (role !== undefined && !roles.has(role)) return bad("elige a quién va dirigida");
      const user = (a[k] as { user?: unknown } | undefined)?.user;
      if (user !== undefined && !(await ctx.db.membership.findFirst({ where: { userId: String(user), status: "ACTIVE" }, select: { id: true } }))) return bad("esa persona no está en la empresa");
      const to = a[k];
      if (to !== undefined && to !== "owner" && to !== "actor" && role === undefined && user === undefined) return bad("elige a quién va dirigida");
    }
    const badState = (k: string) => Boolean(text(a, k)) && states !== null && !states.includes(text(a, k));
    switch (a.type) {
      case "NOTIFY": a.to ??= "owner"; if (!text(a, "title")) return bad("escribe el título"); break;
      case "CREATE_TASK": {
        a.assignTo ??= "owner";
        if (!text(a, "title")) return bad("escribe el título");
        if (a.dueInDays !== undefined && !(Number.isInteger(a.dueInDays) && Number(a.dueInDays) >= 0 && Number(a.dueInDays) <= 3650)) return bad("los días para vencer no son válidos");
        break;
      }
      case "CREATE_APPROVAL":
        if (!roles.has(text(a, "role"))) return bad("elige el rol que aprueba");
        if (!text(a, "reason")) return bad("escribe el motivo");
        for (const k of ["onApproveState", "onRejectState"]) { if (badState(k)) return bad("el estado elegido no existe"); if (!text(a, k)) delete a[k]; }
        break;
      case "SET_STATUS": if (!text(a, "status") || badState("status") || states?.length === 0) return bad("elige un estado del flujo"); break;
      case "ADD_ACTIVITY": if (!text(a, "content")) return bad("escribe el texto"); break;
      case "SET_FIELD": {
        if (!text(a, "field")) return bad("elige el campo");
        const def = await ctx.db.customFieldDefinition.findFirst({ where: { key: text(a, "field"), active: true, entityType: entityType === "custom" ? { startsWith: "x:" } : entityType } });
        if (!def) return bad("ese campo personalizado no existe");
        break;
      }
      case "CREATE_INSIGHT":
        if (!["LOW", "MEDIUM", "HIGH", "CRITICAL"].includes(text(a, "severity"))) a.severity = "MEDIUM";
        if (!text(a, "title")) return bad("escribe el título");
        break;
    }
  }
  return null;
}

/** Ejecuta las automatizaciones de la organización suscritas a un evento. */
export async function runAutomationsForEvent(
  ctx: ExecContext,
  event: { id: string; type: string; entityType: string; entityId: string; payload: Record<string, unknown> },
) {
  const automations = await ctx.db.automation.findMany({
    where: { trigger: event.type, enabled: true },
    orderBy: { priority: "asc" },
  });
  if (automations.length === 0) return;
  // Si el evento se reintenta, las reglas que ya corrieron no se repiten (facturas, tareas o avisos dobles)
  const ran = new Set((await ctx.db.automationRun.findMany({ where: { eventId: event.id }, select: { automationId: true } })).map((r) => r.automationId));

  const def = getEntityOrNull(event.entityType);
  const entity = def ? await def.load(ctx.db, event.entityId) : null;
  const facts: Facts = { ...(entity ?? {}), event: event.payload };

  for (const auto of automations) {
    if (ran.has(auto.id)) continue;
    const matched = evaluate(auto.conditions as ConditionGroup, facts);
    const result: string[] = [];
    let error: string | undefined;
    if (matched) {
      try {
        await runActions(auto.actions as ActionSpec[], { ctx, entityType: event.entityType, entityId: event.entityId, facts }, result);
      } catch (e) {
        // Lo que ya corrió (una factura, una tarea) queda en `result`: el error no lo borra
        const n = (auto.actions as ActionSpec[]).length;
        error = `Acción ${result.length + 1} de ${n}: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    await ctx.db.automationRun.create({
      data: { organizationId: ctx.orgId, automationId: auto.id, eventId: event.id, matched, result, error },
    });
    if (matched) {
      await ctx.db.automation.update({ where: { id: auto.id }, data: { runCount: { increment: 1 }, lastRunAt: new Date() } });
    }
    // Un solo aviso por ejecución fallida (la regla no se repite para el mismo evento) a quienes administran reglas
    if (error) await notify(ctx, await usersWithPermission(ctx, "automations.manage"), {
      title: `La regla "${auto.name}" falló`,
      body: result.length ? `Ya hizo: ${result.join(" · ")}. ${error}` : error,
      link: `/studio/automations/${auto.id}`,
    }).catch((e) => console.error("[ORKEST] No se pudo avisar el fallo de una regla:", e));
  }
}
