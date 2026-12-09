import type { ExecContext, OrgContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { addActivity, audit } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { createTask, setTaskDone } from "./tasks";
import { keyToDate, localKey } from "./commercial-calendar";

/**
 * Calidad: no conformidades (NC) con acciones correctivas y verificación de eficacia.
 * Estado guardado: "open" | "closed". La etapa intermedia se deduce de sus acciones
 * (tareas con sourceType "nonconformity"): sin acciones → en tratamiento → por verificar.
 */
export const NC_SEVERITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export const NC_SOURCE = "nonconformity";
const REPEAT_WINDOW_MS = 20_000;

export type NcPhase = "no_actions" | "in_progress" | "to_verify" | "closed";
export const NC_PHASE_LABEL: Record<NcPhase, string> = {
  no_actions: "Sin acciones", in_progress: "En tratamiento", to_verify: "Por verificar eficacia", closed: "Cerrada",
};
export const NC_PHASE_TONE: Record<NcPhase, string> = { no_actions: "rose", in_progress: "amber", to_verify: "blue", closed: "emerald" };

export function ncPhase(status: string, actions: { status: string }[]): NcPhase {
  if (status === "closed") return "closed";
  const live = actions.filter((a) => a.status !== "CANCELED");
  if (live.length === 0) return "no_actions";
  return live.some((a) => a.status === "OPEN") ? "in_progress" : "to_verify";
}

/** Hoy en Colombia como medianoche UTC (así se guardan las fechas límite de las tareas). */
const todayKeyDate = () => keyToDate(localKey(Date.now(), "America/Bogota"));
export const isOverdue = (a: { status: string; dueDate: Date | null }) => a.status === "OPEN" && !!a.dueDate && a.dueDate < todayKeyDate();

/** Consecutivo propio (la llave "NC" ya la usan las notas crédito de Facturación). Arranca después del mayor código existente. */
async function nextNcCode(ctx: ExecContext) {
  const key = "quality-nc";
  const where = { organizationId_key: { organizationId: ctx.orgId, key } };
  if (!(await ctx.db.sequence.findFirst({ where: { key }, select: { id: true } }))) {
    const codes = await ctx.db.nonconformity.findMany({ select: { code: true } });
    const max = codes.reduce((m, c) => Math.max(m, Number(/(\d+)$/.exec(c.code)?.[1] ?? 0)), 0);
    await ctx.db.sequence.upsert({ where, create: { organizationId: ctx.orgId, key, value: max }, update: {} }).catch(() => {});
  }
  const seq = await ctx.db.sequence.upsert({ where, create: { organizationId: ctx.orgId, key, value: 1 }, update: { value: { increment: 1 } } });
  return `NC-${String(seq.value).padStart(4, "0")}`;
}

export async function createNonconformity(
  ctx: ExecContext,
  d: { title: string; description?: string; supplierId?: string | null; productId?: string | null; severity?: string },
) {
  const title = d.title?.trim() ?? "";
  if (!title) throw new ValidationError({ title: "Título obligatorio" });
  if (title.length > 200) throw new ValidationError({ title: "El título admite hasta 200 caracteres" });
  const severity = d.severity || "MEDIUM";
  if (!(NC_SEVERITIES as readonly string[]).includes(severity)) throw new ValidationError({ severity: "Severidad no válida" });
  const supplierId = d.supplierId || null, productId = d.productId || null;
  // Solo proveedores y productos de esta empresa
  if (supplierId && !(await ctx.db.supplier.findFirst({ where: { id: supplierId }, select: { id: true } }))) {
    throw new ValidationError({ supplierId: "Selecciona un proveedor de tu empresa" });
  }
  if (productId && !(await ctx.db.product.findFirst({ where: { id: productId }, select: { id: true } }))) {
    throw new ValidationError({ productId: "Selecciona un producto de tu empresa" });
  }
  const description = d.description?.trim().slice(0, 4000) || null;
  // Doble clic o reenvío del formulario: la misma NC recién registrada no se repite
  const recent = await ctx.db.nonconformity.findFirst({
    where: { title, supplierId, productId, description, createdAt: { gte: new Date(Date.now() - REPEAT_WINDOW_MS) } },
    select: { code: true },
  });
  if (recent) throw new ValidationError({ title: `Esa no conformidad ya quedó registrada hace un momento (${recent.code}).` });

  const nc = await ctx.db.nonconformity.create({
    data: { organizationId: ctx.orgId, code: await nextNcCode(ctx), title, description, supplierId, productId, severity },
  });
  await addActivity(ctx, NC_SOURCE, nc.id, "No conformidad registrada");
  await emitEvent(ctx, "NonconformityCreated", "nonconformity", nc.id, { code: nc.code, severity: nc.severity });
  return nc;
}

async function findNc(ctx: ExecContext, id: string) {
  const nc = id ? await ctx.db.nonconformity.findFirst({ where: { id } }) : null;
  if (!nc) throw new ValidationError({ id: "No conformidad no encontrada" });
  return nc;
}

export const ncActions = (ctx: ExecContext, ncId: string) =>
  ctx.db.task.findMany({ where: { sourceType: NC_SOURCE, sourceId: ncId, status: { not: "CANCELED" } }, orderBy: { createdAt: "asc" } });

/** Acción correctiva = tarea con responsable y fecha límite; el responsable recibe el aviso de la tarea. */
export async function addCorrectiveAction(ctx: ExecContext, ncId: string, d: { title: string; assigneeId?: string; dueDate?: string }) {
  const nc = await findNc(ctx, ncId);
  if (nc.status === "closed") throw new ValidationError({ id: "La no conformidad está cerrada: reábrela para agregar acciones" });
  const title = d.title?.trim() ?? "";
  if (!title) throw new ValidationError({ title: "Describe la acción correctiva" });
  if (!d.dueDate) throw new ValidationError({ dueDate: "Elige la fecha límite de la acción" });
  const recent = await ctx.db.task.findFirst({
    where: { sourceType: NC_SOURCE, sourceId: nc.id, title, status: { not: "CANCELED" }, createdAt: { gte: new Date(Date.now() - REPEAT_WINDOW_MS) } },
    select: { id: true },
  });
  if (recent) throw new ValidationError({ title: "Esa acción ya quedó registrada hace un momento" });
  const t = await createTask(ctx, {
    title, assigneeId: d.assigneeId || undefined, dueDate: d.dueDate,
    description: `Acción correctiva de la no conformidad ${nc.code}: ${nc.title}`, sourceType: NC_SOURCE, sourceId: nc.id,
  });
  await addActivity(ctx, NC_SOURCE, nc.id, `Acción correctiva: ${t.title}`);
  return t;
}

/** Marca una acción de esta NC como hecha o pendiente (respeta quién puede gestionar la tarea). */
export async function setActionDone(ctx: OrgContext, ncId: string, taskId: string, done: boolean) {
  const nc = await findNc(ctx, ncId);
  if (nc.status === "closed") throw new ValidationError({ id: "La no conformidad está cerrada" });
  const t = await ctx.db.task.findFirst({ where: { id: taskId, sourceType: NC_SOURCE, sourceId: nc.id }, select: { id: true } });
  if (!t) throw new ValidationError({ id: "Acción no encontrada" });
  await setTaskDone(ctx, t.id, done);
}

/** Cierre con verificación de eficacia: todas las acciones hechas y el resultado de la verificación escrito. */
export async function closeNonconformity(ctx: ExecContext, ncId: string, verification: string) {
  const nc = await findNc(ctx, ncId);
  const note = verification?.trim() ?? "";
  if (note.length < 5) throw new ValidationError({ verification: "Escribe cómo verificaste que las acciones eliminaron el problema" });
  const actions = await ncActions(ctx, nc.id);
  if (actions.length === 0) throw new ValidationError({ verification: "Registra al menos una acción correctiva antes de cerrar" });
  if (actions.some((a) => a.status === "OPEN")) throw new ValidationError({ verification: "Hay acciones correctivas pendientes" });
  const r = await ctx.db.nonconformity.updateMany({ where: { id: nc.id, status: "open" }, data: { status: "closed" } });
  if (!r.count) return false; // doble clic u otra persona ya la cerró
  await addActivity(ctx, NC_SOURCE, nc.id, `Cerrada. Verificación de eficacia: ${note.slice(0, 2000)}`);
  await audit(ctx, "NonconformityClosed", NC_SOURCE, nc.id, { code: nc.code });
  return true;
}

export async function reopenNonconformity(ctx: ExecContext, ncId: string, reason: string) {
  const nc = await findNc(ctx, ncId);
  const note = reason?.trim() ?? "";
  if (note.length < 5) throw new ValidationError({ reason: "Escribe por qué se reabre (la acción no fue eficaz, reapareció el problema…)" });
  const r = await ctx.db.nonconformity.updateMany({ where: { id: nc.id, status: "closed" }, data: { status: "open" } });
  if (!r.count) return false;
  await addActivity(ctx, NC_SOURCE, nc.id, `Reabierta: ${note.slice(0, 2000)}`);
  await audit(ctx, "NonconformityReopened", NC_SOURCE, nc.id, { code: nc.code });
  return true;
}

/** Indicadores del tablero de Calidad. */
export async function qualityIndicators(ctx: ExecContext) {
  const [ncs, actions] = await Promise.all([
    ctx.db.nonconformity.findMany({ select: { id: true, status: true, severity: true } }),
    ctx.db.task.findMany({ where: { sourceType: NC_SOURCE, status: { not: "CANCELED" } }, select: { sourceId: true, status: true, dueDate: true } }),
  ]);
  const byNc = new Map<string, { status: string; dueDate: Date | null }[]>();
  for (const a of actions) byNc.set(a.sourceId ?? "", [...(byNc.get(a.sourceId ?? "") ?? []), a]);
  const phases = ncs.map((n) => ({ ...n, phase: ncPhase(n.status, byNc.get(n.id) ?? []) }));
  const open = phases.filter((n) => n.status !== "closed");
  const ids = new Set(ncs.map((n) => n.id));
  return {
    total: ncs.length,
    open: open.length,
    closed: ncs.length - open.length,
    noActions: open.filter((n) => n.phase === "no_actions").length,
    toVerify: open.filter((n) => n.phase === "to_verify").length,
    severeOpen: open.filter((n) => n.severity === "HIGH" || n.severity === "CRITICAL").length,
    overdueActions: actions.filter((a) => ids.has(a.sourceId ?? "") && isOverdue(a)).length,
    phases: new Map(phases.map((p) => [p.id, p.phase])),
    overdueByNc: new Map([...byNc].map(([k, v]) => [k, v.filter(isOverdue).length])),
  };
}
