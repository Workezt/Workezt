import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { audit } from "@/lib/core/notify";
import { graphNodes } from "./graph";
import { ValidationError } from "./crm";

export const KNOWLEDGE_TYPES = [
  { value: "ARTICLE", label: "Artículo" }, { value: "PROCEDURE", label: "Procedimiento" },
  { value: "PROCESS", label: "Proceso" }, { value: "POLICY", label: "Política" }, { value: "MANUAL", label: "Manual" },
];
export const CRITICALITY = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];
export const RELATIONS = [
  { value: "DEPENDS_ON", label: "depende de" }, { value: "OWNS", label: "es dueño de" }, { value: "KNOWS", label: "conoce" },
  { value: "BACKUP_FOR", label: "es respaldo de" }, { value: "USES", label: "usa" }, { value: "BELONGS_TO", label: "pertenece a" },
  { value: "DOCUMENTS", label: "documenta" },
];
const REPEAT_WINDOW_MS = 20_000;
const MAX_BODY = 200_000;

/** Solo personas activas de esta empresa pueden ser dueñas o responsables. */
export async function assertMember(ctx: ExecContext, userId: string | null | undefined, field: string) {
  if (!userId) return;
  if (!(await ctx.db.membership.findFirst({ where: { userId, status: "ACTIVE" }, select: { id: true } }))) {
    throw new ValidationError({ [field]: "Selecciona una persona activa de tu empresa" });
  }
}

function cleanText(d: { title: string; body: string }) {
  const title = d.title?.trim() ?? "";
  if (!title) throw new ValidationError({ title: "Título obligatorio" });
  if (title.length > 200) throw new ValidationError({ title: "El título admite hasta 200 caracteres" });
  const body = d.body ?? "";
  if (body.length > MAX_BODY) throw new ValidationError({ body: "El contenido es demasiado largo" });
  return { title, body };
}

export async function createKnowledge(
  ctx: ExecContext,
  d: { type: string; title: string; body: string; ownerId?: string | null; criticality: string; departmentId?: string | null },
  opts: { allowRepeat?: boolean } = {},
) {
  const { title, body } = cleanText(d);
  if (!KNOWLEDGE_TYPES.some((t) => t.value === d.type)) throw new ValidationError({ type: "Tipo no válido" });
  if (!CRITICALITY.includes(d.criticality)) throw new ValidationError({ criticality: "Criticidad no válida" });
  const ownerId = d.ownerId || null, departmentId = d.departmentId || null;
  await assertMember(ctx, ownerId, "ownerId");
  if (departmentId && !(await ctx.db.orgUnit.findFirst({ where: { id: departmentId }, select: { id: true } }))) {
    throw new ValidationError({ departmentId: "Selecciona un departamento de tu empresa" });
  }
  if (!opts.allowRepeat) {
    // Doble clic o reenvío del formulario: no crea el mismo artículo dos veces
    const recent = await ctx.db.knowledgeItem.findFirst({
      where: { title, type: d.type, createdAt: { gte: new Date(Date.now() - REPEAT_WINDOW_MS) }, versions: { some: { version: 1, createdById: ctx.actorId } } },
      select: { id: true },
    });
    if (recent) throw new ValidationError({ title: "Ese contenido ya quedó creado hace un momento" });
  }
  const item = await ctx.db.knowledgeItem.create({
    data: { organizationId: ctx.orgId, type: d.type, title, body, criticality: d.criticality, ownerId, departmentId,
      versions: { create: { version: 1, title, body, createdById: ctx.actorId } } },
  });
  if (item.ownerId) await link(ctx, "USER", item.ownerId, "OWNS", "KNOWLEDGE", item.id);
  return item;
}

/**
 * Guarda una versión nueva (queda en borrador). `expectedVersion` es la versión que la persona tenía
 * abierta: si otra persona guardó antes, no se pisa su cambio. Sin cambios no crea versión.
 */
export async function updateKnowledge(ctx: ExecContext, id: string, d: { title: string; body: string; expectedVersion?: number }) {
  const { title, body } = cleanText(d);
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (item.title === title && item.body === body) return { changed: false, version: item.version };
  if (d.expectedVersion && d.expectedVersion !== item.version) {
    throw new ValidationError({ body: `Otra persona guardó la versión v${item.version} mientras editabas. Recarga la página para ver sus cambios.` });
  }
  const version = item.version + 1;
  // Solo actualiza si nadie se adelantó (doble clic, dos pestañas): la versión no se repite
  const r = await ctx.db.knowledgeItem.updateMany({
    where: { id, version: item.version },
    data: { title, body, version, status: "draft", approvedAt: null, approvedById: null },
  });
  if (!r.count) {
    const now = await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { title: true, body: true, version: true } });
    if (now && now.title === title && now.body === body) return { changed: false, version: now.version };
    throw new ValidationError({ body: "Otra persona guardó una versión al mismo tiempo. Recarga la página para ver sus cambios." });
  }
  await ctx.db.knowledgeItem.update({ where: { id }, data: { versions: { create: { version, title, body, createdById: ctx.actorId } } } });
  return { changed: true, version };
}

/** Las versiones (KnowledgeVersion no tiene empresa) se leen siempre a través del artículo de la empresa. */
export async function knowledgeVersion(ctx: ExecContext, itemId: string, versionId: string) {
  const item = itemId ? await ctx.db.knowledgeItem.findFirst({ where: { id: itemId }, include: { versions: { where: { id: versionId } } } }) : null;
  const v = item?.versions[0];
  if (!item || !v) throw new ValidationError({ versionId: "Versión no encontrada" });
  return { item, version: v };
}

/** Restaurar = guardar como versión nueva el contenido de una anterior (el historial no se reescribe). */
export async function restoreKnowledgeVersion(ctx: ExecContext, itemId: string, versionId: string) {
  const { item, version } = await knowledgeVersion(ctx, itemId, versionId);
  const r = await updateKnowledge(ctx, item.id, { title: version.title, body: version.body });
  if (r.changed) await audit(ctx, "KnowledgeVersionRestored", "knowledge", item.id, { from: version.version, to: r.version });
  return r;
}

export async function publishKnowledge(ctx: ExecContext, id: string) {
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { id: true } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  const r = await ctx.db.knowledgeItem.updateMany({ where: { id, status: { not: "published" } }, data: { status: "published", approvedById: ctx.actorId, approvedAt: new Date() } });
  if (r.count) await emitEvent(ctx, "KnowledgePublished", "knowledge", id);
  return r.count > 0;
}

/** Búsqueda en título y contenido (sin distinguir mayúsculas). */
export function knowledgeSearchWhere(q: string) {
  const t = q.trim().slice(0, 100);
  return t ? { OR: [{ title: { contains: t, mode: "insensitive" as const } }, { body: { contains: t, mode: "insensitive" as const } }] } : {};
}

/** Relación del grafo entre nodos de esta empresa (personas, conocimiento, departamentos, sistemas). */
export async function addGraphRelation(ctx: ExecContext, source: string, relation: string, target: string) {
  if (!RELATIONS.some((r) => r.value === relation)) throw new ValidationError({ relation: "Relación no válida" });
  if (!source || !target) throw new ValidationError({ target: "Selecciona ambos extremos de la relación" });
  if (source === target) throw new ValidationError({ target: "El origen y el destino deben ser distintos" });
  const nodes = await graphNodes(ctx);
  const from = nodes.get(source), to = nodes.get(target);
  if (!from || !to) throw new ValidationError({ target: "Selecciona elementos de tu empresa" });
  await link(ctx, from.type, from.id, relation, to.type, to.id);
}

export async function link(ctx: ExecContext, fromType: string, fromId: string, relation: string, toType: string, toId: string) {
  await ctx.db.graphEdge.upsert({
    where: { organizationId_fromType_fromId_relation_toType_toId: { organizationId: ctx.orgId, fromType, fromId, relation, toType, toId } },
    update: {},
    create: { organizationId: ctx.orgId, fromType, fromId, relation, toType, toId },
  });
}
