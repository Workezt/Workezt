import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { audit } from "@/lib/core/notify";
import { graphNodes } from "./graph";
import { ValidationError } from "./crm";

/** Tipos de contenido. `prefix` arma el código del documento controlado (PR-GC-01). */
export const KNOWLEDGE_TYPES = [
  { value: "ARTICLE", label: "Artículo", prefix: "AR" }, { value: "PROCEDURE", label: "Procedimiento", prefix: "PR" },
  { value: "PROCESS", label: "Proceso (caracterización)", prefix: "CA" }, { value: "POLICY", label: "Política", prefix: "PO" },
  { value: "MANUAL", label: "Manual", prefix: "MA" }, { value: "INSTRUCTIVE", label: "Instructivo", prefix: "IN" },
  { value: "FORMAT", label: "Formato", prefix: "FR" }, { value: "PLAN", label: "Plan o programa", prefix: "PL" },
  { value: "MATRIX", label: "Matriz", prefix: "MT" }, { value: "STANDARD", label: "Norma o documento externo", prefix: "DE" },
];
export const DOC_ORIGINS = [{ value: "INTERNAL", label: "Interno" }, { value: "EXTERNAL", label: "Externo" }];
export const KNOWLEDGE_STATUS: Record<string, { label: string; tone: string }> = {
  draft: { label: "Borrador", tone: "slate" }, in_review: { label: "En revisión", tone: "amber" },
  published: { label: "Vigente", tone: "emerald" }, archived: { label: "Obsoleto", tone: "rose" },
};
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

// ───────────── Control de documentos (ISO 9001:2015 7.5) ─────────────

export type DocMeta = { docCode?: string | null; processId?: string | null; origin?: string; issuer?: string | null; externalRef?: string | null; reviewDue?: string | null };

const parseDay = (v?: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T12:00:00Z`) : null);

/** Siguiente código libre para el tipo y el proceso: PR-GC-01, PR-GC-02… */
export async function nextDocCode(ctx: ExecContext, type: string, processCode: string) {
  const prefix = `${KNOWLEDGE_TYPES.find((t) => t.value === type)?.prefix ?? "DOC"}-${processCode}-`;
  const used = await ctx.db.knowledgeItem.findMany({ where: { docCode: { startsWith: prefix } }, select: { docCode: true } });
  const n = used.reduce((m, u) => Math.max(m, Number(u.docCode!.slice(prefix.length)) || 0), 0) + 1;
  return `${prefix}${String(n).padStart(2, "0")}`;
}

/** Valida y normaliza los datos de control documental. Sin código y con proceso, lo asigna. */
async function cleanDocMeta(ctx: ExecContext, type: string, d: DocMeta, selfId?: string) {
  const origin = d.origin || "INTERNAL";
  if (!DOC_ORIGINS.some((o) => o.value === origin)) throw new ValidationError({ origin: "Origen no válido" });
  const processId = d.processId || null;
  const proc = processId ? await ctx.db.qualityProcess.findFirst({ where: { id: processId }, select: { code: true } }) : null;
  if (processId && !proc) throw new ValidationError({ processId: "Selecciona un proceso de tu empresa" });
  let docCode = d.docCode?.trim().toUpperCase().replace(/\s+/g, "-") || null;
  if (docCode && !/^[A-Z0-9][A-Z0-9.\-/]{1,39}$/.test(docCode)) throw new ValidationError({ docCode: "El código lleva letras, números y guiones (ej.: PR-GC-01)" });
  if (!docCode && proc && origin === "INTERNAL" && type !== "ARTICLE") docCode = await nextDocCode(ctx, type, proc.code);
  if (docCode) {
    const clash = await ctx.db.knowledgeItem.findFirst({ where: { docCode, ...(selfId ? { id: { not: selfId } } : {}) }, select: { title: true } });
    if (clash) throw new ValidationError({ docCode: `El código ${docCode} ya lo usa «${clash.title}»` });
  }
  if (d.reviewDue && !parseDay(d.reviewDue)) throw new ValidationError({ reviewDue: "Fecha de revisión no válida" });
  return {
    docCode, processId, origin,
    issuer: origin === "EXTERNAL" ? d.issuer?.trim().slice(0, 160) || null : null,
    externalRef: d.externalRef?.trim().slice(0, 300) || null,
    reviewDue: parseDay(d.reviewDue),
  };
}

/** Cambia los datos de control (código, proceso, origen, revisión) sin crear una versión del contenido. */
export async function saveDocumentMeta(ctx: ExecContext, id: string, d: DocMeta) {
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { id: true, type: true } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  const meta = await cleanDocMeta(ctx, item.type, d, item.id);
  return ctx.db.knowledgeItem.update({ where: { id }, data: meta });
}

/** Obsoleto: deja de estar vigente, conserva su código e historial y se identifica como obsoleto (7.5.3.2 d). */
export async function markObsolete(ctx: ExecContext, id: string, reason: string) {
  const note = reason?.trim() ?? "";
  if (note.length < 5) throw new ValidationError({ reason: "Escribe por qué queda obsoleto (reemplazado por…, ya no aplica…)" });
  const r = await ctx.db.knowledgeItem.updateMany({ where: { id, status: { not: "archived" } }, data: { status: "archived", obsoleteAt: new Date(), obsoleteReason: note.slice(0, 500) } });
  if (r.count) await audit(ctx, "KnowledgeObsoleted", "knowledge", id, { reason: note.slice(0, 200) });
  return r.count > 0;
}

/** Reactivar un obsoleto: vuelve a borrador y debe aprobarse de nuevo. */
export async function reactivateDocument(ctx: ExecContext, id: string) {
  const r = await ctx.db.knowledgeItem.updateMany({ where: { id, status: "archived" }, data: { status: "draft", obsoleteAt: null, obsoleteReason: null, approvedAt: null, approvedById: null } });
  return r.count > 0;
}

export async function createKnowledge(
  ctx: ExecContext,
  d: { type: string; title: string; body: string; ownerId?: string | null; criticality: string; departmentId?: string | null } & DocMeta,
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
  const meta = await cleanDocMeta(ctx, d.type, d);
  const item = await ctx.db.knowledgeItem.create({
    data: { organizationId: ctx.orgId, type: d.type, title, body, criticality: d.criticality, ownerId, departmentId, ...meta,
      versions: { create: { version: 1, title, body, createdById: ctx.actorId, changeNote: "Creación del documento" } } },
  });
  if (item.ownerId) await link(ctx, "USER", item.ownerId, "OWNS", "KNOWLEDGE", item.id);
  return item;
}

/**
 * Guarda una versión nueva (queda en borrador). `expectedVersion` es la versión que la persona tenía
 * abierta: si otra persona guardó antes, no se pisa su cambio. Sin cambios no crea versión.
 */
export async function updateKnowledge(ctx: ExecContext, id: string, d: { title: string; body: string; expectedVersion?: number; changeNote?: string }) {
  const { title, body } = cleanText(d);
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (item.title === title && item.body === body) return { changed: false, version: item.version };
  if (item.status === "archived") throw new ValidationError({ body: "El documento está obsoleto: reactívalo para modificarlo" });
  const changeNote = d.changeNote?.trim().slice(0, 500) || null;
  // Un documento controlado y vigente no cambia sin decir qué cambió (control de cambios, ISO 9001 7.5.3.2)
  if (item.docCode && item.status === "published" && !changeNote) throw new ValidationError({ changeNote: "Describe el cambio: el documento es controlado y está vigente" });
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
  await ctx.db.knowledgeItem.update({ where: { id }, data: { versions: { create: { version, title, body, changeNote, createdById: ctx.actorId } } } });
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
  const r = await updateKnowledge(ctx, item.id, { title: version.title, body: version.body, changeNote: `Restaurada desde la versión v${version.version}` });
  if (r.changed) await audit(ctx, "KnowledgeVersionRestored", "knowledge", item.id, { from: version.version, to: r.version });
  return r;
}

/** `expectedVersion`: la versión que la persona tenía abierta al aprobar (se aprueba lo que se vio, no un cambio posterior). */
export async function publishKnowledge(ctx: ExecContext, id: string, expectedVersion?: number) {
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { id: true, status: true, docCode: true, reviewDue: true, version: true } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (item.status === "archived") throw new ValidationError({ id: "El documento está obsoleto: reactívalo antes de aprobarlo" });
  if (expectedVersion && expectedVersion !== item.version) throw new ValidationError({ id: `Otra persona guardó la versión v${item.version} después de que abriste el documento. Recarga la página y revísala antes de aprobar.` });
  const now = new Date();
  // Documento controlado sin fecha de revisión: se revisa al año de aprobado
  const reviewDue = item.docCode && (!item.reviewDue || item.reviewDue <= now) ? new Date(now.getTime() + 365 * 86_400_000) : undefined;
  const r = await ctx.db.knowledgeItem.updateMany({ where: { id, status: { notIn: ["published", "archived"] }, ...(expectedVersion ? { version: expectedVersion } : {}) }, data: { status: "published", approvedById: ctx.actorId, approvedAt: now, ...(reviewDue ? { reviewDue } : {}) } });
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
