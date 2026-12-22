import { prisma } from "@/lib/core/prisma";
import type { ExecContext } from "@/lib/core/context";

export type GraphNode = { type: string; id: string; label: string; sub?: string };
const NODE_LIMIT = 1000;

/**
 * Resuelve nombres de nodos del grafo (USER, KNOWLEDGE, DEPARTMENT, SYSTEM) con campos mínimos y un tope
 * por tipo. `ensure` agrega nodos puntuales que deben resolverse aunque queden por fuera del tope
 * (los extremos de las relaciones que se muestran).
 */
export async function graphNodes(ctx: ExecContext, opts: { ensure?: { type: string; id: string }[]; limit?: number } = {}) {
  const limit = opts.limit ?? NODE_LIMIT;
  const want = (t: (type: string) => boolean) => [...new Set((opts.ensure ?? []).filter((e) => t(e.type)).map((e) => e.id))];
  const extraUsers = want((t) => t === "USER"), extraKnowledge = want((t) => t === "KNOWLEDGE"), extraUnits = want((t) => t !== "USER" && t !== "KNOWLEDGE");
  const userSel = { userId: true, user: { select: { name: true } } } as const;
  const kSel = { id: true, title: true, type: true } as const;
  const uSel = { id: true, name: true, kind: true } as const;
  const [users, knowledge, units, users2, knowledge2, units2] = await Promise.all([
    ctx.db.membership.findMany({ select: userSel, take: limit, orderBy: { createdAt: "asc" } }),
    ctx.db.knowledgeItem.findMany({ select: kSel, take: limit, orderBy: { updatedAt: "desc" } }),
    ctx.db.orgUnit.findMany({ select: uSel, take: limit }),
    extraUsers.length ? ctx.db.membership.findMany({ where: { userId: { in: extraUsers } }, select: userSel }) : [],
    extraKnowledge.length ? ctx.db.knowledgeItem.findMany({ where: { id: { in: extraKnowledge } }, select: kSel }) : [],
    extraUnits.length ? ctx.db.orgUnit.findMany({ where: { id: { in: extraUnits } }, select: uSel }) : [],
  ]);
  const nodes = new Map<string, GraphNode>();
  [...users, ...users2].forEach((m) => nodes.set(`USER:${m.userId}`, { type: "USER", id: m.userId, label: m.user.name, sub: "Persona" }));
  [...knowledge, ...knowledge2].forEach((k) => nodes.set(`KNOWLEDGE:${k.id}`, { type: "KNOWLEDGE", id: k.id, label: k.title, sub: k.type === "PROCESS" ? "Proceso" : "Conocimiento" }));
  [...units, ...units2].forEach((u) => nodes.set(`${u.kind}:${u.id}`, { type: u.kind, id: u.id, label: u.name, sub: u.kind === "SYSTEM" ? "Sistema" : "Departamento" }));
  return nodes;
}

export async function userName(id: string) {
  return (await prisma.user.findUnique({ where: { id }, select: { name: true } }))?.name;
}
