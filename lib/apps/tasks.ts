import type { ExecContext, OrgContext } from "@/lib/core/context";
import type { Prisma } from "@/lib/generated/prisma/client";
import { parseDateKey } from "@/lib/core/parse";
import { addActivity, audit, notify } from "@/lib/core/notify";
import { addDays, keyToDate, localKey } from "./commercial-calendar";
import { ValidationError } from "./crm";

/**
 * Tareas: cada persona ve las suyas, las que asignó y las de su equipo directo.
 * Gerencia y quien administra usuarios ven todas las de la empresa.
 */
export const seesAllTasks = (ctx: OrgContext) => ctx.can("org.users.manage") || ctx.role.key === "MANAGEMENT";

async function teamUserIds(ctx: OrgContext) {
  const rows = await ctx.db.employee.findMany({ where: { manager: { userId: ctx.user.id }, userId: { not: null }, status: { not: "TERMINATED" } }, select: { userId: true } });
  return rows.map((r) => r.userId!);
}

/** Filtro de lo que esta persona puede ver y gestionar. */
export async function taskScope(ctx: OrgContext): Promise<Prisma.TaskWhereInput> {
  if (seesAllTasks(ctx)) return {};
  return { OR: [{ assigneeId: ctx.user.id }, { createdById: ctx.user.id }, { assigneeId: { in: await teamUserIds(ctx) } }] };
}

export type TaskInput = { title: string; description?: string; assigneeId?: string; dueDate?: string };

async function taskData(ctx: ExecContext, d: TaskInput, currentAssignee?: string | null) {
  const title = d.title.trim();
  if (!title) throw new ValidationError({ title: "Escribe un título para la tarea" });
  if (title.length > 200) throw new ValidationError({ title: "El título admite hasta 200 caracteres" });
  const due = d.dueDate ? parseDateKey(d.dueDate) : null;
  if (d.dueDate && !due) throw new ValidationError({ dueDate: "Elige una fecha límite válida" });
  const assigneeId = d.assigneeId || ctx.actorId;
  if (assigneeId && assigneeId !== currentAssignee && !(await ctx.db.membership.findFirst({ where: { userId: assigneeId, status: "ACTIVE" }, select: { id: true } }))) {
    throw new ValidationError({ assigneeId: "Selecciona un responsable activo de tu empresa" });
  }
  return { title, description: d.description?.trim().slice(0, 4000) || null, assigneeId, dueDate: due ? keyToDate(due) : null };
}

const tell = (ctx: ExecContext, to: (string | null | undefined)[], title: string, body: string, id: string) =>
  notify(ctx, to.filter((u): u is string => Boolean(u) && u !== ctx.actorId), { title, body, link: `/tasks?tarea=${id}` });

export async function createTask(ctx: ExecContext, d: TaskInput & { sourceType?: string; sourceId?: string }) {
  const data = await taskData(ctx, d);
  const t = await ctx.db.task.create({ data: { organizationId: ctx.orgId, ...data, createdById: ctx.actorId, sourceType: d.sourceType, sourceId: d.sourceId } });
  await tell(ctx, [t.assigneeId], "Te asignaron una tarea", t.title, t.id);
  return t;
}

async function findTask(ctx: OrgContext, id: string) {
  const t = await ctx.db.task.findFirst({ where: { AND: [{ id, status: { not: "CANCELED" } }, await taskScope(ctx)] } });
  if (!t) throw new ValidationError({ id: "Tarea no encontrada o sin acceso" });
  return t;
}

/**
 * Tareas que son acciones de una no conformidad de Calidad (sourceType "nonconformity"): mismas reglas que en la
 * página del problema. Con el problema cerrado no se tocan; no se cancelan desde Tareas (se cancelan en el
 * problema, con el motivo) y si cambia la fecha límite queda registrada la original (el indicador de tareas a
 * tiempo mide contra el compromiso inicial).
 */
const NC_TASK = "nonconformity";
async function ncOfTask(ctx: OrgContext, t: { sourceType: string | null; sourceId: string | null }) {
  if (t.sourceType !== NC_TASK || !t.sourceId) return null;
  return ctx.db.nonconformity.findFirst({ where: { id: t.sourceId }, select: { id: true, code: true, status: true } });
}
const ncClosed = (nc: { code: string }) => new ValidationError({ id: `El problema ${nc.code} está cerrado: reábrelo en Calidad para cambiar sus tareas` });
const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export async function updateTask(ctx: OrgContext, id: string, d: TaskInput) {
  const before = await findTask(ctx, id);
  const nc = await ncOfTask(ctx, before);
  if (nc?.status === "closed") throw ncClosed(nc);
  const data = await taskData(ctx, d, before.assigneeId);
  if (nc && !data.dueDate) throw new ValidationError({ dueDate: "Las tareas de un problema de Calidad llevan fecha límite" });
  const t = await ctx.db.task.update({ where: { id }, data });
  if (nc && dayOf(before.dueDate) !== dayOf(t.dueDate)) {
    // La fecha comprometida no se pierde: el primer cambio guarda la original
    const prev = await ctx.db.auditLog.findFirst({ where: { action: "TaskDueDateChanged", entityType: "task", entityId: id }, orderBy: { createdAt: "asc" }, select: { changes: true } });
    const original = (prev?.changes as { original?: string } | undefined)?.original ?? dayOf(before.dueDate);
    await audit(ctx, "TaskDueDateChanged", "task", id, { from: dayOf(before.dueDate), to: dayOf(t.dueDate), original, nonconformityId: nc.id });
    await addActivity(ctx, NC_TASK, nc.id, `Cambió la fecha de la tarea «${t.title}»: de ${dayOf(before.dueDate)} a ${dayOf(t.dueDate)} (fecha comprometida: ${original})`);
  }
  if (t.assigneeId !== before.assigneeId) {
    await tell(ctx, [t.assigneeId], "Te asignaron una tarea", t.title, t.id);
    await tell(ctx, [before.assigneeId], "Una tarea tuya pasó a otra persona", t.title, t.id);
  }
  return t;
}

/** Marca hecha (o reabre) la tarea. Devuelve false si ya estaba así (doble clic): nada cambió. */
export async function setTaskDone(ctx: OrgContext, id: string, done: boolean) {
  const t = await findTask(ctx, id);
  const nc = await ncOfTask(ctx, t);
  if (nc?.status === "closed") throw ncClosed(nc);
  const r = await ctx.db.task.updateMany({ where: { id, status: done ? "OPEN" : "DONE" }, data: { status: done ? "DONE" : "OPEN", completedAt: done ? new Date() : null } });
  // Doble clic u otra persona se adelantó: ya está como se pidió
  if (r.count) await tell(ctx, [t.createdById, t.assigneeId], done ? "Tarea completada" : "Tarea reabierta", t.title, t.id);
  return r.count > 0;
}

export async function removeTask(ctx: OrgContext, id: string) {
  const t = await findTask(ctx, id);
  const nc = await ncOfTask(ctx, t);
  if (nc) throw new ValidationError({ id: `Esta tarea es del problema ${nc.code}: se cancela desde Calidad, escribiendo el motivo` });
  if (t.createdById !== ctx.user.id && !seesAllTasks(ctx) && !(t.createdById === null && t.assigneeId === ctx.user.id)) {
    throw new ValidationError({ id: "Solo quien creó la tarea o un administrador puede eliminarla" });
  }
  await ctx.db.task.update({ where: { id }, data: { status: "CANCELED" } });
  await audit(ctx, "TaskDeleted", "task", id, { title: t.title });
  await tell(ctx, [t.assigneeId], "Se eliminó una tarea tuya", t.title, t.id);
}

/** Fecha límite dentro de N días según el calendario de la empresa (no del servidor). */
export async function dueIn(ctx: ExecContext, days: number) {
  const org = await ctx.db.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { timezone: true } });
  return addDays(localKey(Date.now(), org.timezone), days);
}
