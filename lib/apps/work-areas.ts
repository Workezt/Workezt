import type { ExecContext } from "@/lib/core/context";
import { ValidationError } from "./crm";
import { centerLoad, plantRoutes } from "./plant-map";

export { centerLoad, type Load } from "./plant-map";

/**
 * Áreas de trabajo. Un centro puede ser un área (kind AREA) con personas y con otros centros dentro (parentId).
 * Un centro suelto se comporta como un área de un solo puesto: las empresas que no usan áreas no cambian nada.
 */
const num = (v: unknown) => Number(v ?? 0);
export const CENTER_KIND: Record<string, string> = { GENERAL: "General (máquina, equipo o puesto)", AREA: "Área (agrupa personas y máquinas)", MACHINE: "Máquina de inyección", ASSEMBLY: "Estación de ensamble" };
const ACTIVE = ["draft", "confirmed", "in_progress"], OPEN = ["confirmed", "in_progress"];

type Center = { id: string; code: string; name: string; kind: string; active: boolean; capacity: number; parentId: string | null; memberIds: string[]; hoursPerDay: unknown; alertDays: number | null };

export const centerLabel = (c: { name: string; parentId: string | null }, all: Map<string, { name: string }>) => (c.parentId && all.has(c.parentId) ? `${all.get(c.parentId)!.name} › ${c.name}` : c.name);

/** Carga pendiente de cada centro. La de un área suma la de los centros que tiene dentro, sin contar dos veces una operación. */
export async function centerLoads(ctx: ExecContext, centers: Center[]) {
  const wos = await ctx.db.workOrder.findMany({ where: { status: { not: "done" }, production: { organizationId: ctx.orgId, status: { in: ACTIVE } } }, select: { workCenterId: true, machineId: true, expectedMinutes: true } });
  return new Map(centers.map((c) => {
    const inside = new Set([c.id, ...centers.filter((x) => x.parentId === c.id).map((x) => x.id)]);
    return [c.id, centerLoad(c, wos.filter((w) => inside.has(w.workCenterId) || w.machineId === c.id).reduce((s, w) => s + w.expectedMinutes, 0))];
  }));
}

/** Reglas al guardar: un área no va dentro de otra, y lo que va dentro apunta a un área activa de la misma empresa. */
export async function checkCenter(ctx: ExecContext, d: { id?: string; kind: string; parentId?: string | null; memberIds?: string[] }) {
  if (d.id && d.kind !== "AREA" && (await ctx.db.workCenter.findFirst({ where: { parentId: d.id } }))) throw new ValidationError({ kind: "Esta área tiene centros dentro: sácalos antes de cambiarle el tipo" });
  if (d.parentId) {
    if (d.kind === "AREA") throw new ValidationError({ parentId: "Un área no puede ir dentro de otra" });
    const area = await ctx.db.workCenter.findUnique({ where: { id: d.parentId } });
    const kept = d.id ? (await ctx.db.workCenter.findUnique({ where: { id: d.id }, select: { parentId: true } }))?.parentId === d.parentId : false;
    if (!area || area.kind !== "AREA" || (!area.active && !kept)) throw new ValidationError({ parentId: "Elige un área activa" });
  }
  if (d.memberIds?.length) {
    const before = d.id ? (await ctx.db.workCenter.findUnique({ where: { id: d.id }, select: { memberIds: true } }))?.memberIds ?? [] : [];
    const added = [...new Set(d.memberIds)].filter((x) => !before.includes(x));
    if (added.length && (await ctx.db.membership.count({ where: { userId: { in: added }, status: "ACTIVE" } })) !== added.length) throw new ValidationError({ memberIds: "Una de las personas elegidas no está activa en la empresa" });
  }
}

/** Quién hace la operación (por defecto, quien pulsa) y en qué máquina del área. */
export async function assignment(ctx: ExecContext, workCenterId: string, d: { machineId?: string; operatorId?: string }) {
  if (d.machineId) {
    const m = await ctx.db.workCenter.findUnique({ where: { id: d.machineId } });
    if (!m?.active || m.parentId !== workCenterId) throw new ValidationError({ machineId: "Esa máquina no está activa en el área de la operación" });
  }
  if (d.operatorId && d.operatorId !== ctx.actorId && !(await ctx.db.membership.findFirst({ where: { userId: d.operatorId, status: "ACTIVE" }, select: { id: true } }))) throw new ValidationError({ operatorId: "Esa persona no está activa en la empresa" });
  return { machineId: d.machineId || null, operatorId: d.operatorId || ctx.actorId };
}

/** Para elegir al iniciar: máquinas activas de cada centro (con aviso de las ocupadas) y personas de su área. */
export async function stepChoices(ctx: ExecContext, centers: Center[], people: { id: string; name: string; active: boolean }[]) {
  const machines = centers.filter((c) => c.parentId && c.active);
  const running = machines.length ? await ctx.db.workOrder.groupBy({ by: ["machineId"], where: { machineId: { in: machines.map((m) => m.id) }, status: "in_progress", production: { organizationId: ctx.orgId, status: { in: OPEN } } }, _count: true }) : [];
  const busy = new Map(running.map((r) => [r.machineId, r._count]));
  const byId = new Map(centers.map((c) => [c.id, c])), active = people.filter((p) => p.active);
  return (centerId: string) => {
    const c = byId.get(centerId), members = (c?.parentId ? byId.get(c.parentId) : c)?.memberIds ?? [];
    const team = active.filter((p) => members.includes(p.id)), me = active.find((p) => p.id === ctx.actorId);
    return {
      machines: machines.filter((m) => m.parentId === centerId).map((m) => ({ id: m.id, name: `${m.name}${(busy.get(m.id) ?? 0) >= m.capacity ? " (en uso)" : ""}` })),
      operators: team.length ? (me && !team.includes(me) ? [me, ...team] : team).map(({ id, name }) => ({ id, name })) : [],
    };
  };
}

const DAY_START = () => new Date(`${new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10)}T05:00:00.000Z`);

/** Cola de un área o centro: lo que está en curso, lo que sigue por fecha programada y lo terminado hoy. */
export async function areaQueue(ctx: ExecContext, areaId: string, take = 100) {
  const inside = [areaId, ...(await ctx.db.workCenter.findMany({ where: { parentId: areaId }, select: { id: true } })).map((c) => c.id)];
  const include = { production: { include: { workOrders: { select: { name: true, status: true, position: true }, orderBy: { position: "asc" } } } } } as const;
  const open = { workCenterId: { in: inside }, production: { organizationId: ctx.orgId, status: { in: OPEN } } };
  const [running, pending, total, done] = await Promise.all([
    ctx.db.workOrder.findMany({ where: { ...open, status: "in_progress" }, include, orderBy: { startedAt: "asc" } }),
    ctx.db.workOrder.findMany({ where: { ...open, status: "pending" }, include, orderBy: [{ production: { scheduledAt: "asc" } }, { production: { number: "asc" } }, { position: "asc" }], take }),
    ctx.db.workOrder.count({ where: { ...open, status: "pending" } }),
    ctx.db.workOrder.findMany({ where: { workCenterId: { in: inside }, status: "done", doneAt: { gte: DAY_START() }, production: { organizationId: ctx.orgId } }, include, orderBy: { doneAt: "desc" }, take: 20 }),
  ]);
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: [...new Set([...running, ...pending, ...done].map((w) => w.production.productId))] } }, select: { id: true, name: true, unit: true } })).map((p) => [p.id, p]));
  const row = (w: (typeof running)[number]) => ({
    id: w.id, name: w.name, status: w.status, workCenterId: w.workCenterId, machineId: w.machineId, operatorId: w.operatorId, startedAt: w.startedAt, doneAt: w.doneAt, expectedMinutes: w.expectedMinutes, realMinutes: w.realMinutes,
    order: { id: w.production.id, number: w.production.number, quantity: num(w.production.quantity), scheduledAt: w.production.scheduledAt, origin: w.production.origin },
    product: products.get(w.production.productId) ?? null,
    /** Operaciones anteriores de la misma orden sin terminar: informa, no bloquea */
    waiting: w.production.workOrders.filter((x) => x.position < w.position && x.status !== "done").map((x) => x.name),
  });
  return { running: running.map(row), pending: pending.map(row), total, done: done.map(row) };
}

/** Cuántos trabajos hay en curso y por iniciar en cada área, contando los de sus máquinas. */
export async function areaCounts(ctx: ExecContext, centers: Center[]) {
  const rows = await ctx.db.workOrder.groupBy({ by: ["workCenterId", "status"], where: { status: { in: ["pending", "in_progress"] }, production: { organizationId: ctx.orgId, status: { in: OPEN } } }, _count: true });
  return (id: string) => {
    const inside = new Set([id, ...centers.filter((c) => c.parentId === id).map((c) => c.id)]), sum = (status: string) => rows.filter((r) => r.status === status && inside.has(r.workCenterId)).reduce((s, r) => s + r._count, 0);
    return { running: sum("in_progress"), waiting: sum("pending") };
  };
}

/** Conexiones entre áreas y puesto de cada una según las rutas de las listas de materiales vigentes. */
export async function areaRoutes(ctx: ExecContext, centers: Center[]) {
  const ids = new Set(centers.map((c) => c.id)), top = new Map(centers.map((c) => [c.id, c.parentId && ids.has(c.parentId) ? c.parentId : c.id]));
  const boms = await ctx.db.bom.findMany({ where: { active: true, type: "NORMAL" }, select: { operations: { select: { workCenterId: true }, orderBy: { position: "asc" } } } });
  return plantRoutes(boms.map((b) => b.operations.map((o) => top.get(o.workCenterId)).filter((x): x is string => !!x)));
}

/** Lo que muestra el mapa: conexiones según las listas de materiales vigentes, y qué hay en curso y qué sigue en cada área. */
export async function plantMap(ctx: ExecContext, centers: Center[], next = 4) {
  const ids = new Set(centers.map((c) => c.id)), top = new Map(centers.map((c) => [c.id, c.parentId && ids.has(c.parentId) ? c.parentId : c.id]));
  const tops = [...new Set(top.values())], inside = (id: string) => centers.filter((c) => top.get(c.id) === id).map((c) => c.id);
  const include = { production: { select: { id: true, number: true, quantity: true, origin: true, productId: true } } } as const;
  const open = { production: { organizationId: ctx.orgId, status: { in: OPEN } } };
  const [routes, running, counts, pending] = await Promise.all([
    areaRoutes(ctx, centers),
    ctx.db.workOrder.findMany({ where: { ...open, status: "in_progress" }, include, orderBy: { startedAt: "asc" }, take: 300 }),
    ctx.db.workOrder.groupBy({ by: ["workCenterId"], where: { ...open, status: "pending" }, _count: true }),
    Promise.all(tops.map((id) => ctx.db.workOrder.findMany({ where: { ...open, status: "pending", workCenterId: { in: inside(id) } }, include, orderBy: [{ production: { scheduledAt: "asc" } }, { production: { number: "asc" } }, { position: "asc" }], take: next }))),
  ]);
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: [...new Set([...running, ...pending.flat()].map((w) => w.production.productId))] } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
  const row = (w: (typeof running)[number]) => ({ id: w.id, name: w.name, orderId: w.production.id, order: w.production.number, detail: [`${num(w.production.quantity)} × ${products.get(w.production.productId) ?? ""}`, w.production.origin].filter(Boolean).join(" · "), machineId: w.machineId, operatorId: w.operatorId, startedAt: w.startedAt, expectedMinutes: w.expectedMinutes });
  const waiting = new Map<string, number>();
  for (const c of counts) { const t = top.get(c.workCenterId); if (t) waiting.set(t, (waiting.get(t) ?? 0) + c._count); }
  return {
    ...routes,
    areas: new Map(tops.map((id, i) => [id, { running: running.filter((w) => top.get(w.workCenterId) === id).map(row), next: pending[i].map(row), waiting: waiting.get(id) ?? 0 }])),
  };
}
