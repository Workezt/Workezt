import type { ExecContext } from "@/lib/core/context";
import { tenantDb, type TenantDb } from "@/lib/core/db";
import { prisma } from "@/lib/core/prisma";
import { emitEvent } from "@/lib/core/events";
import { audit, notify } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { hasPermission, membershipPermissions } from "@/lib/core/permissions";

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

// ───────────── Transacciones ─────────────

type Tx = Parameters<Parameters<TenantDb["$transaction"]>[0]>[0];
const TX_DBS = new WeakSet<object>();

/** Corre `fn` en una transacción, o en la que ya está abierta (Sonar crea el artículo dentro de la suya). */
export async function inTransaction<T>(ctx: ExecContext, fn: (c: ExecContext) => Promise<T>): Promise<T> {
  if (TX_DBS.has(ctx.db)) return fn(ctx);
  return ctx.db.$transaction(async (t) => {
    const db = t as unknown as TenantDb;
    TX_DBS.add(db);
    return fn({ ...ctx, db });
  }, { timeout: 20_000 });
}

/** Un código a la vez por empresa y prefijo (PR-GC-): dos documentos simultáneos no reciben el mismo código. */
async function lockDocCode(ctx: ExecContext, code: string) {
  if (!TX_DBS.has(ctx.db)) throw new Error("lockDocCode requiere una transacción");
  const key = `doc-code:${ctx.orgId}:${code.replace(/[^-]*$/, "")}`;
  await (ctx.db as unknown as Tx).$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))::text`;
}

// ───────────── Control de documentos (ISO 9001:2015 7.5) ─────────────

export type DocMeta = { docCode?: string | null; processId?: string | null; origin?: string; issuer?: string | null; externalRef?: string | null; reviewDue?: string | null };

const parseDay = (v?: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T12:00:00Z`) : null);
const ARCHIVED = "El documento está obsoleto: reactívalo para modificarlo";

/** Siguiente código libre para el tipo y el proceso: PR-GC-01, PR-GC-02… (dentro de una transacción con el candado del prefijo). */
export async function nextDocCode(ctx: ExecContext, type: string, processCode: string) {
  const prefix = `${KNOWLEDGE_TYPES.find((t) => t.value === type)?.prefix ?? "DOC"}-${processCode}-`;
  const used = await ctx.db.knowledgeItem.findMany({ where: { docCode: { startsWith: prefix } }, select: { docCode: true } });
  const n = used.reduce((m, u) => Math.max(m, Number(u.docCode!.slice(prefix.length)) || 0), 0) + 1;
  return `${prefix}${String(n).padStart(2, "0")}`;
}

/** Valida y normaliza los datos de control documental. Sin código y con proceso, lo asigna. Debe correr en una transacción. */
async function cleanDocMeta(ctx: ExecContext, type: string, d: DocMeta, selfId?: string) {
  const origin = d.origin || "INTERNAL";
  if (!DOC_ORIGINS.some((o) => o.value === origin)) throw new ValidationError({ origin: "Origen no válido" });
  const processId = d.processId || null;
  const proc = processId ? await ctx.db.qualityProcess.findFirst({ where: { id: processId }, select: { code: true } }) : null;
  if (processId && !proc) throw new ValidationError({ processId: "Selecciona un proceso de tu empresa" });
  let docCode = d.docCode?.trim().toUpperCase().replace(/\s+/g, "-") || null;
  if (docCode && !/^[A-Z0-9][A-Z0-9.\-/]{1,39}$/.test(docCode)) throw new ValidationError({ docCode: "El código lleva letras, números y guiones (ej.: PR-GC-01)" });
  if (d.reviewDue && !parseDay(d.reviewDue)) throw new ValidationError({ reviewDue: "Fecha de revisión no válida" });
  if (!docCode && proc && origin === "INTERNAL" && type !== "ARTICLE") {
    const prefix = `${KNOWLEDGE_TYPES.find((t) => t.value === type)?.prefix ?? "DOC"}-${proc.code}-`;
    await lockDocCode(ctx, prefix);
    docCode = await nextDocCode(ctx, type, proc.code);
  } else if (docCode) await lockDocCode(ctx, docCode);
  if (docCode) {
    const clash = await ctx.db.knowledgeItem.findFirst({ where: { docCode, ...(selfId ? { id: { not: selfId } } : {}) }, select: { title: true } });
    if (clash) throw new ValidationError({ docCode: `El código ${docCode} ya lo usa «${clash.title}»` });
  }
  return {
    docCode, processId, origin,
    issuer: origin === "EXTERNAL" ? d.issuer?.trim().slice(0, 160) || null : null,
    externalRef: d.externalRef?.trim().slice(0, 300) || null,
    reviewDue: parseDay(d.reviewDue),
  };
}

const dayOf = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * Cambia los datos de control (código, proceso, origen, revisión) sin crear una versión del contenido.
 * En un documento codificado o vigente cada cambio queda en la auditoría (antes → después); un vigente
 * con código no puede quedar sin código, y un obsoleto no se modifica.
 */
export async function saveDocumentMeta(ctx: ExecContext, id: string, d: DocMeta) {
  return inTransaction(ctx, async (c) => {
    const item = id ? await c.db.knowledgeItem.findFirst({
      where: { id }, select: { id: true, type: true, status: true, docCode: true, processId: true, origin: true, issuer: true, externalRef: true, reviewDue: true },
    }) : null;
    if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
    if (item.status === "archived") throw new ValidationError({ id: ARCHIVED });
    if (item.docCode && item.status === "published" && !d.docCode?.trim()) {
      throw new ValidationError({ docCode: "Un documento vigente con código no puede quedar sin código" });
    }
    const meta = await cleanDocMeta(c, item.type, d, item.id);
    const updated = await c.db.knowledgeItem.update({ where: { id }, data: meta });
    if (item.docCode || meta.docCode || item.status === "published") {
      const before: Record<string, unknown> = { docCode: item.docCode, reviewDue: dayOf(item.reviewDue), processId: item.processId, origin: item.origin, issuer: item.issuer, externalRef: item.externalRef };
      const after: Record<string, unknown> = { docCode: meta.docCode, reviewDue: dayOf(meta.reviewDue), processId: meta.processId, origin: meta.origin, issuer: meta.issuer, externalRef: meta.externalRef };
      const changes = Object.fromEntries(Object.keys(before).filter((k) => before[k] !== after[k]).map((k) => [k, { from: before[k], to: after[k] }]));
      if (Object.keys(changes).length) await audit(c, "KnowledgeDocMetaChanged", "knowledge", id, changes);
    }
    return updated;
  });
}

const NO_DRAFT = { draftTitle: null, draftBody: null, draftChangeNote: null, draftById: null, draftAt: null };

/** Obsoleto: deja de estar vigente, conserva su código e historial y se identifica como obsoleto (7.5.3.2 d). */
export async function markObsolete(ctx: ExecContext, id: string, reason: string) {
  const note = reason?.trim() ?? "";
  if (note.length < 5) throw new ValidationError({ reason: "Escribe por qué queda obsoleto (reemplazado por…, ya no aplica…)" });
  // Una revisión pendiente (y su paso de revisión) no sobrevive al obsoleto. Las lecturas pendientes se cancelan
  // solas: lo pendiente se calcula solo para documentos vigentes; las confirmaciones ya hechas quedan como evidencia.
  const before = await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { version: true, status: true } });
  const cancelledReads = before?.status === "published" ? (await readStatus(ctx, [{ id, version: before.version, status: "published" }])).get(id)?.pending.length ?? 0 : 0;
  const r = await ctx.db.knowledgeItem.updateMany({ where: { id, status: { not: "archived" } }, data: { status: "archived", obsoleteAt: new Date(), obsoleteReason: note.slice(0, 500), ...NO_DRAFT, ...NO_FLOW } });
  if (r.count) {
    await audit(ctx, "KnowledgeObsoleted", "knowledge", id, { reason: note.slice(0, 200), cancelledReads });
    await flowStep(ctx, id, before?.version ?? 0, "OBSOLETED", note.slice(0, 500));
  }
  return r.count > 0;
}

/** Reactivar un obsoleto: vuelve a borrador y debe aprobarse de nuevo. */
export async function reactivateDocument(ctx: ExecContext, id: string) {
  const r = await ctx.db.knowledgeItem.updateMany({ where: { id, status: "archived" }, data: { status: "draft", obsoleteAt: null, obsoleteReason: null, approvedAt: null, approvedById: null, ...NO_FLOW } });
  if (r.count) {
    await audit(ctx, "KnowledgeReactivated", "knowledge", id);
    const v = await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { version: true } });
    await flowStep(ctx, id, v?.version ?? 0, "REACTIVATED");
  }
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
  return inTransaction(ctx, async (c) => {
    const meta = await cleanDocMeta(c, d.type, d);
    const item = await c.db.knowledgeItem.create({
      data: { organizationId: c.orgId, type: d.type, title, body, criticality: d.criticality, ownerId, departmentId, ...meta,
        versions: { create: { version: 1, title, body, createdById: c.actorId, changeNote: "Creación del documento" } } },
    });
    if (item.ownerId) await link(c, "USER", item.ownerId, "OWNS", "KNOWLEDGE", item.id);
    return item;
  });
}

type KnowledgeEdit = { title: string; body: string; expectedVersion?: number; changeNote?: string; expectedDraftAt?: number };

/**
 * Guarda un cambio del contenido. `expectedVersion` es la versión que la persona tenía abierta: si otra
 * persona guardó antes, no se pisa su cambio. Sin cambios no crea versión.
 *  - Borrador (nunca publicado): crea una versión nueva y sigue en borrador.
 *  - Vigente: el cambio queda como revisión pendiente; quienes leen siguen viendo lo aprobado hasta que
 *    otra persona apruebe la revisión (ISO 9001 7.5.3). `expectedDraftAt` (ms, 0 = sin revisión) protege
 *    la revisión pendiente que la persona tenía abierta.
 */
export async function updateKnowledge(ctx: ExecContext, id: string, d: KnowledgeEdit) {
  const { title, body } = cleanText(d);
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (item.status === "archived") {
    if (item.title === title && item.body === body) return { changed: false, version: item.version };
    throw new ValidationError({ body: "El documento está obsoleto: reactívalo para modificarlo" });
  }
  if (item.reviewStage) {
    // Lo que está en revisión no cambia: se revisa y se aprueba exactamente lo que se envió
    const pt = item.status === "published" ? item.draftTitle ?? item.title : item.title, pb = item.status === "published" ? item.draftBody ?? item.body : item.body;
    if (pt === title && pb === body) return { changed: false, version: item.version, ...(item.status === "published" ? { pending: true } : {}) };
    throw new ValidationError({ body: IN_FLOW });
  }
  if (item.status === "published") return saveRevision(ctx, item, title, body, d);
  if (item.title === title && item.body === body) return { changed: false, version: item.version };
  const changeNote = d.changeNote?.trim().slice(0, 500) || null;
  if (d.expectedVersion && d.expectedVersion !== item.version) {
    throw new ValidationError({ body: `Otra persona guardó la versión v${item.version} mientras editabas. Recarga la página para ver sus cambios.` });
  }
  const version = item.version + 1;
  // Solo actualiza si nadie se adelantó (doble clic, dos pestañas): la versión no se repite
  const r = await ctx.db.knowledgeItem.updateMany({
    where: { id, version: item.version, status: { notIn: ["published", "archived"] }, reviewStage: null },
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

type ItemRow = NonNullable<Awaited<ReturnType<ExecContext["db"]["knowledgeItem"]["findFirst"]>>>;

/** Revisión pendiente de un documento vigente (no toca lo que ven los lectores). */
async function saveRevision(ctx: ExecContext, item: ItemRow, title: string, body: string, d: KnowledgeEdit) {
  const pendingTitle = item.draftTitle ?? item.title, pendingBody = item.draftBody ?? item.body;
  if (pendingTitle === title && pendingBody === body) return { changed: false, version: item.version, pending: !!item.draftAt };
  const changeNote = d.changeNote?.trim().slice(0, 500) || null;
  // Un documento controlado y vigente no cambia sin decir qué cambió (control de cambios, ISO 9001 7.5.3.2)
  if (item.docCode && !changeNote) throw new ValidationError({ changeNote: "Describe el cambio: el documento es controlado y está vigente" });
  if (d.expectedVersion && d.expectedVersion !== item.version) {
    throw new ValidationError({ body: `Otra persona aprobó la versión v${item.version} mientras editabas. Recarga la página para ver sus cambios.` });
  }
  if (d.expectedDraftAt !== undefined && (item.draftAt?.getTime() ?? 0) !== d.expectedDraftAt) {
    throw new ValidationError({ body: "Otra persona guardó una revisión mientras editabas. Recarga la página para ver sus cambios." });
  }
  const r = await ctx.db.knowledgeItem.updateMany({
    where: { id: item.id, version: item.version, status: "published", draftAt: item.draftAt, reviewStage: null },
    data: { draftTitle: title, draftBody: body, draftChangeNote: changeNote, draftById: ctx.actorId, draftAt: new Date() },
  });
  if (!r.count) {
    const now = await ctx.db.knowledgeItem.findFirst({ where: { id: item.id }, select: { draftTitle: true, draftBody: true, version: true } });
    if (now && now.draftTitle === title && now.draftBody === body) return { changed: false, version: now.version, pending: true };
    throw new ValidationError({ body: "Otra persona guardó una revisión al mismo tiempo. Recarga la página para ver sus cambios." });
  }
  return { changed: true, version: item.version, pending: true };
}

/** Las versiones (KnowledgeVersion no tiene empresa) se leen siempre a través del artículo de la empresa. */
export async function knowledgeVersion(ctx: ExecContext, itemId: string, versionId: string) {
  const item = itemId ? await ctx.db.knowledgeItem.findFirst({ where: { id: itemId }, include: { versions: { where: { id: versionId } } } }) : null;
  const v = item?.versions[0];
  if (!item || !v) throw new ValidationError({ versionId: "Versión no encontrada" });
  return { item, version: v };
}

/** Restaurar = guardar como cambio nuevo el contenido de una anterior (el historial no se reescribe; en un vigente queda como revisión pendiente). */
export async function restoreKnowledgeVersion(ctx: ExecContext, itemId: string, versionId: string) {
  const { item, version } = await knowledgeVersion(ctx, itemId, versionId);
  const r = await updateKnowledge(ctx, item.id, { title: version.title, body: version.body, changeNote: `Restaurada desde la versión v${version.version}` });
  if (r.changed) await audit(ctx, "KnowledgeVersionRestored", "knowledge", item.id, { from: version.version, to: "pending" in r ? "revisión pendiente" : r.version });
  return r;
}

const SAME_AUTHOR = "Otra persona debe aprobarlo: tú escribiste este cambio";
/**
 * ¿Hay otra persona activa que pueda aprobar? Si nadie más tiene knowledge.approve (empresa pequeña),
 * el autor puede aprobar su propio cambio y queda auditado como autoaprobación.
 */
export async function anotherApprover(ctx: ExecContext, db: ExecContext["db"]) {
  const ms = await db.membership.findMany({ where: { status: "ACTIVE", userId: { not: ctx.actorId ?? "" } }, select: { permissionsOverride: true, role: { select: { permissions: true } } } });
  return ms.some((m) => hasPermission(membershipPermissions(m), "knowledge.approve"));
}
/** Documento controlado sin fecha de revisión (o vencida): se revisa al año de aprobado. */
const nextReview = (docCode: string | null, reviewDue: Date | null, now: Date) =>
  docCode && (!reviewDue || reviewDue <= now) ? new Date(now.getTime() + 365 * 86_400_000) : undefined;

/**
 * Primera aprobación (borrador → vigente). `expectedVersion`: la versión que la persona tenía abierta al aprobar
 * (se aprueba lo que se vio, no un cambio posterior). Quien escribió la última versión no la aprueba.
 */
export async function publishKnowledge(ctx: ExecContext, id: string, expectedVersion?: number) {
  const item = id ? await ctx.db.knowledgeItem.findFirst({
    where: { id }, select: { id: true, status: true, docCode: true, reviewDue: true, version: true, ...FLOW_SELECT, versions: { orderBy: { version: "desc" }, take: 1, select: { createdById: true } } },
  }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (item.status === "archived") throw new ValidationError({ id: "El documento está obsoleto: reactívalo antes de aprobarlo" });
  if (item.status === "published") return false;
  if (expectedVersion && expectedVersion !== item.version) throw new ValidationError({ id: `Otra persona guardó la versión v${item.version} después de que abriste el documento. Recarga la página y revísala antes de aprobar.` });
  const author = item.versions[0]?.createdById;
  const selfApproved = !!author && author === ctx.actorId;
  if (selfApproved && (await anotherApprover(ctx, ctx.db))) throw new ValidationError({ id: SAME_AUTHOR });
  const review = await assertApprovalFlow(ctx, item, author ?? null);
  if (selfApproved) await audit(ctx, "KnowledgeSelfApproved", "knowledge", id, { reason: "Nadie más en la empresa tiene permiso de aprobar" });
  const now = new Date();
  const reviewDue = nextReview(item.docCode, item.reviewDue, now);
  const r = await ctx.db.knowledgeItem.updateMany({
    where: { id, status: { notIn: ["published", "archived"] }, version: item.version, reviewStage: item.reviewStage },
    data: { status: "published", approvedById: ctx.actorId, approvedAt: now, ...NO_FLOW, ...(reviewDue ? { reviewDue } : {}) },
  });
  if (!r.count) return false;
  // Quién revisó y quién aprobó queda en la versión (la versión ya existe: se creó al guardar el borrador)
  await ctx.db.knowledgeVersion.updateMany({ where: { itemId: id, version: item.version }, data: { ...review, approvedById: ctx.actorId, approvedAt: now } });
  await flowStep(ctx, id, item.version, "APPROVED", null, { reviewedById: review.reviewedById });
  await emitEvent(ctx, "KnowledgePublished", "knowledge", id, { version: item.version });
  await announcePublished(ctx, id);
  return true;
}

/**
 * Aprueba la revisión pendiente de un documento vigente: pasa a ser el contenido que todos ven, con
 * versión nueva en el historial. `expectedDraftAt` (ms): la revisión que la persona vio al aprobar.
 */
export async function approveKnowledgeRevision(ctx: ExecContext, id: string, expectedDraftAt?: number) {
  const done = await inTransaction(ctx, async (c) => {
    const item = id ? await c.db.knowledgeItem.findFirst({ where: { id } }) : null;
    if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
    if (item.status === "archived") throw new ValidationError({ id: "El documento está obsoleto: reactívalo antes de aprobarlo" });
    if (item.status !== "published" || !item.draftAt || item.draftTitle === null || item.draftBody === null) throw new ValidationError({ id: "No hay una revisión pendiente por aprobar" });
    if (expectedDraftAt && item.draftAt.getTime() !== expectedDraftAt) throw new ValidationError({ id: "La revisión cambió después de que la abriste. Recarga la página y revísala antes de aprobar." });
    const selfApproved = !!item.draftById && item.draftById === c.actorId;
    if (selfApproved && (await anotherApprover(c, c.db))) throw new ValidationError({ id: SAME_AUTHOR });
    const review = await assertApprovalFlow(c, item, item.draftById);
    if (selfApproved) await audit(c, "KnowledgeSelfApproved", "knowledge", item.id, { reason: "Nadie más en la empresa tiene permiso de aprobar" });
    if (item.docCode && !item.draftChangeNote?.trim()) throw new ValidationError({ changeNote: "La revisión no describe el cambio: pide que se complete antes de aprobarla" });
    const now = new Date(), version = item.version + 1;
    const reviewDue = nextReview(item.docCode, item.reviewDue, now);
    const r = await c.db.knowledgeItem.updateMany({
      where: { id, status: "published", version: item.version, draftAt: item.draftAt, reviewStage: item.reviewStage },
      data: { title: item.draftTitle, body: item.draftBody, version, approvedById: c.actorId, approvedAt: now, ...NO_DRAFT, ...NO_FLOW, ...(reviewDue ? { reviewDue } : {}) },
    });
    if (!r.count) return null;
    await c.db.knowledgeItem.update({ where: { id }, data: { versions: { create: { version, title: item.draftTitle, body: item.draftBody, changeNote: item.draftChangeNote, createdById: item.draftById, ...review, approvedById: c.actorId, approvedAt: now } } } });
    await audit(c, "KnowledgeRevisionApproved", "knowledge", id, { from: item.version, to: version, authorId: item.draftById, reviewedById: review.reviewedById, changeNote: item.draftChangeNote });
    await flowStep(c, id, version, "APPROVED", item.draftChangeNote, { reviewedById: review.reviewedById });
    return version;
  });
  if (done) {
    await emitEvent(ctx, "KnowledgePublished", "knowledge", id, { version: done });
    await announcePublished(ctx, id);
  }
  return done;
}

/** Descarta la revisión pendiente: el documento sigue igual que la última versión aprobada. */
export async function discardKnowledgeRevision(ctx: ExecContext, id: string) {
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { id: true, status: true, version: true, draftAt: true, draftById: true, draftChangeNote: true } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (!item.draftAt) return false;
  const r = await ctx.db.knowledgeItem.updateMany({ where: { id, draftAt: item.draftAt }, data: { ...NO_DRAFT, ...NO_FLOW } });
  if (r.count) {
    await audit(ctx, "KnowledgeRevisionDiscarded", "knowledge", id, { authorId: item.draftById, changeNote: item.draftChangeNote });
    await flowStep(ctx, id, item.version + 1, "DISCARDED", item.draftChangeNote);
  }
  return r.count > 0;
}

/** Diferencias línea a línea (para revisar una revisión pendiente). `null` si el texto es demasiado grande para compararlo. */
export function lineDiff(before: string, after: string): { op: " " | "+" | "-"; text: string }[] | null {
  const a = before.split("\n"), b = after.split("\n");
  if (a.length * b.length > 2_000_000) return null;
  const n = a.length, m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: { op: " " | "+" | "-"; text: string }[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ op: " ", text: a[i] }); i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ op: "-", text: a[i++] });
    else out.push({ op: "+", text: b[j++] });
  }
  while (i < n) out.push({ op: "-", text: a[i++] });
  while (j < m) out.push({ op: "+", text: b[j++] });
  return out;
}

/** Búsqueda en título y contenido (sin distinguir mayúsculas). */
export function knowledgeSearchWhere(q: string) {
  const t = q.trim().slice(0, 100);
  return t ? { OR: [{ title: { contains: t, mode: "insensitive" as const } }, { body: { contains: t, mode: "insensitive" as const } }] } : {};
}

export const KNOWLEDGE_PAGE_SIZE = 50;
const LIST_SELECT = { id: true, title: true, type: true, ownerId: true, criticality: true, status: true, version: true, updatedAt: true, docCode: true, draftAt: true, reviewStage: true } as const;

/**
 * Lista paginada. Con búsqueda, primero los que coinciden en el título y después los que solo coinciden en el
 * contenido (la búsqueda en el contenido solo corre si los títulos no llenan la página).
 */
export async function knowledgeListPage(ctx: ExecContext, o: { type?: string; q?: string; page?: number; pageSize?: number }) {
  const size = o.pageSize ?? KNOWLEDGE_PAGE_SIZE;
  const page = Math.max(1, Math.floor(o.page ?? 1));
  const skip = (page - 1) * size;
  const base = o.type ? { type: o.type } : {};
  const t = (o.q ?? "").trim().slice(0, 100);
  const orderBy = { updatedAt: "desc" as const };
  if (!t) {
    const rows = await ctx.db.knowledgeItem.findMany({ where: base, select: LIST_SELECT, orderBy, skip, take: size + 1 });
    return { items: rows.slice(0, size), page, hasNext: rows.length > size };
  }
  const inTitle = { title: { contains: t, mode: "insensitive" as const } };
  const titleRows = await ctx.db.knowledgeItem.findMany({ where: { ...base, ...inTitle }, select: LIST_SELECT, orderBy, skip, take: size + 1 });
  if (titleRows.length > size) return { items: titleRows.slice(0, size), page, hasNext: true };
  const titleCount = titleRows.length || skip === 0 ? skip + titleRows.length : await ctx.db.knowledgeItem.count({ where: { ...base, ...inTitle } });
  const bodyRows = await ctx.db.knowledgeItem.findMany({
    where: { ...base, NOT: inTitle, body: { contains: t, mode: "insensitive" } }, select: LIST_SELECT, orderBy,
    skip: Math.max(0, skip - titleCount), take: size + 1 - titleRows.length,
  });
  const rows = [...titleRows, ...bodyRows];
  return { items: rows.slice(0, size), page, hasNext: rows.length > size };
}

// ───────────── Grafo ─────────────

type ResolvedNode = { type: string; id: string; label: string; archived: boolean };

/** Resuelve un nodo "TIPO:id" solo si pertenece a esta empresa. */
async function resolveNode(ctx: ExecContext, key: string): Promise<ResolvedNode | null> {
  const i = key.indexOf(":");
  const type = key.slice(0, i), id = key.slice(i + 1);
  if (i < 1 || !id) return null;
  if (type === "USER") {
    const m = await ctx.db.membership.findFirst({ where: { userId: id }, select: { user: { select: { name: true } } } });
    return m ? { type, id, label: m.user.name, archived: false } : null;
  }
  if (type === "KNOWLEDGE") {
    const k = await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { title: true, status: true } });
    return k ? { type, id, label: k.title, archived: k.status === "archived" } : null;
  }
  const u = await ctx.db.orgUnit.findFirst({ where: { id, kind: type }, select: { name: true } });
  return u ? { type, id, label: u.name, archived: false } : null;
}

const assertNotArchived = (nodes: (ResolvedNode | null)[]) => {
  const a = nodes.find((n) => n?.archived);
  if (a) throw new ValidationError({ target: `«${a.label}» está obsoleto: reactívalo para cambiar sus relaciones` });
};

/** Relación del grafo entre nodos de esta empresa (personas, conocimiento, departamentos, sistemas). */
export async function addGraphRelation(ctx: ExecContext, source: string, relation: string, target: string) {
  if (!RELATIONS.some((r) => r.value === relation)) throw new ValidationError({ relation: "Relación no válida" });
  if (!source || !target) throw new ValidationError({ target: "Selecciona ambos extremos de la relación" });
  if (source === target) throw new ValidationError({ target: "El origen y el destino deben ser distintos" });
  const [from, to] = await Promise.all([resolveNode(ctx, source), resolveNode(ctx, target)]);
  if (!from || !to) throw new ValidationError({ target: "Selecciona elementos de tu empresa" });
  assertNotArchived([from, to]);
  await link(ctx, from.type, from.id, relation, to.type, to.id);
}

/** Quita una relación del grafo (no si uno de sus extremos es un documento obsoleto). */
export async function removeGraphRelation(ctx: ExecContext, edgeId: string) {
  const e = edgeId ? await ctx.db.graphEdge.findFirst({ where: { id: edgeId } }) : null;
  if (!e) throw new ValidationError({ id: "Relación no encontrada" });
  const [from, to] = await Promise.all([resolveNode(ctx, `${e.fromType}:${e.fromId}`), resolveNode(ctx, `${e.toType}:${e.toId}`)]);
  assertNotArchived([from, to]);
  const r = await ctx.db.graphEdge.deleteMany({ where: { id: e.id } });
  if (r.count) await audit(ctx, "GraphRelationRemoved", "graph_edge", e.id, { from: `${e.fromType}:${e.fromId}`, relation: e.relation, to: `${e.toType}:${e.toId}` });
  return r.count > 0;
}

export async function link(ctx: ExecContext, fromType: string, fromId: string, relation: string, toType: string, toId: string) {
  await ctx.db.graphEdge.upsert({
    where: { organizationId_fromType_fromId_relation_toType_toId: { organizationId: ctx.orgId, fromType, fromId, relation, toType, toId } },
    update: {},
    create: { organizationId: ctx.orgId, fromType, fromId, relation, toType, toId },
  });
}

// ───────────── Flujo autor → revisor → aprobador (ISO 9001 7.5.2 c) ─────────────
//
// Con revisores asignados al documento, un cambio (borrador o revisión de un vigente) se envía a revisión; un revisor
// asignado (distinto de quien lo escribió o envió) lo pasa a aprobación o lo devuelve con comentarios; luego lo aprueba
// alguien con knowledge.approve distinto del autor (y del revisor, salvo que no haya nadie más: queda auditado).
// Sin revisores asignados se mantiene el camino simple (el aprobador publica directo). Mientras está en el flujo el
// contenido no se edita: se aprueba exactamente lo que se revisó. Cada paso queda en KnowledgeFlowEvent y en la auditoría.

export const REVIEW_STAGE: Record<string, { label: string; tone: string }> = {
  IN_REVIEW: { label: "En revisión", tone: "amber" }, TO_APPROVE: { label: "Por aprobar", tone: "violet" },
};
export const FLOW_ACTIONS: Record<string, string> = {
  SUBMITTED: "Envió a revisión", REVIEWED: "Revisó y pasó a aprobación", RETURNED: "Devolvió con comentarios",
  WITHDRAWN: "Retiró de revisión", APPROVED: "Aprobó y publicó", DISCARDED: "Descartó la revisión",
  OBSOLETED: "Marcó como obsoleto", REACTIVATED: "Reactivó como borrador",
};
const FLOW_AUDIT: Record<string, string> = {
  SUBMITTED: "KnowledgeSubmittedForReview", REVIEWED: "KnowledgeReviewed", RETURNED: "KnowledgeReturned", WITHDRAWN: "KnowledgeReviewWithdrawn",
};
const IN_FLOW = "El documento está en revisión: retíralo de revisión o espera a que lo devuelvan para editarlo";
const NO_FLOW = { reviewStage: null, reviewSubmittedById: null, reviewSubmittedAt: null, reviewedById: null, reviewedAt: null };
const FLOW_SELECT = { reviewerIds: true, reviewStage: true, reviewSubmittedById: true, reviewSubmittedAt: true, reviewedById: true, reviewedAt: true } as const;
const DAY_MS = 86_400_000;

type FlowFields = { id: string; reviewerIds: string[]; reviewStage: string | null; reviewedById: string | null; reviewedAt: Date | null };

/** Un paso del flujo: línea de tiempo del documento + auditoría (los pasos de aprobar/obsoleto ya tienen su propia auditoría). */
async function flowStep(ctx: ExecContext, itemId: string, version: number, action: string, note?: string | null, extra: object = {}) {
  await ctx.db.knowledgeFlowEvent.create({ data: { organizationId: ctx.orgId, itemId, version, action, actorId: ctx.actorId, note: note?.slice(0, 1000) ?? null } });
  if (FLOW_AUDIT[action]) await audit(ctx, FLOW_AUDIT[action], "knowledge", itemId, { version, ...(note ? { note: note.slice(0, 300) } : {}), ...extra });
}

/** Personas activas cuyo rol (o permisos propios) concede el permiso; `userIds` acota la búsqueda. */
async function activeWith(db: ExecContext["db"], permission: string, userIds?: string[]) {
  const ms = await db.membership.findMany({
    where: { status: "ACTIVE", ...(userIds ? { userId: { in: userIds } } : {}) },
    select: { userId: true, permissionsOverride: true, role: { select: { permissions: true } } },
  });
  return ms.filter((m) => hasPermission(membershipPermissions(m), permission)).map((m) => m.userId);
}

/** Quién escribió lo que está por aprobarse: la revisión de un vigente o la última versión de un borrador. */
async function pendingAuthor(ctx: ExecContext, item: { id: string; status: string; version: number; draftById: string | null }) {
  if (item.status === "published") return item.draftById;
  const v = await ctx.db.knowledgeVersion.findFirst({ where: { itemId: item.id, version: item.version }, select: { createdById: true } });
  return v?.createdById ?? null;
}

/** Revisa que la aprobación respete el flujo; devuelve quién revisó (para la versión). */
async function assertApprovalFlow(c: ExecContext, item: FlowFields, author: string | null) {
  if (item.reviewerIds.length && item.reviewStage !== "TO_APPROVE") {
    throw new ValidationError({ id: item.reviewStage === "IN_REVIEW"
      ? "El documento está en revisión: el revisor debe pasarlo a aprobación"
      : "Este documento requiere revisión antes de aprobarse: envíalo a revisión" });
  }
  if (item.reviewStage !== "TO_APPROVE") return { reviewedById: null, reviewedAt: null };
  if (item.reviewedById && item.reviewedById === c.actorId) {
    const others = (await activeWith(c.db, "knowledge.approve")).filter((u) => u !== c.actorId && u !== author);
    if (others.length) throw new ValidationError({ id: "Otra persona debe aprobarlo: tú lo revisaste" });
    await audit(c, "KnowledgeReviewerApproved", "knowledge", item.id, { reason: "Nadie más en la empresa puede aprobar" });
  }
  return { reviewedById: item.reviewedById, reviewedAt: item.reviewedAt };
}

const docLabel = (i: { docCode: string | null; title: string }) => (i.docCode ? `${i.docCode} · ${i.title}` : i.title);

/** Revisores del documento (personas activas con knowledge.review) y días para recordar la lectura (0 = sin recordatorio). */
export async function saveFlowSettings(ctx: ExecContext, id: string, d: { reviewerIds: string[]; readReminderDays?: number }) {
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { id: true, status: true, title: true, docCode: true, reviewerIds: true, reviewStage: true, readReminderDays: true } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (item.status === "archived") throw new ValidationError({ id: ARCHIVED });
  const ids = [...new Set(d.reviewerIds.filter(Boolean))];
  if (ids.length > 10) throw new ValidationError({ reviewerIds: "Hasta 10 revisores por documento" });
  const ok = new Set(await activeWith(ctx.db, "knowledge.review", ids));
  if (ids.some((u) => !ok.has(u))) throw new ValidationError({ reviewerIds: "Los revisores deben ser personas activas con permiso para revisar documentos" });
  const days = d.readReminderDays ?? item.readReminderDays;
  if (!Number.isInteger(days) || days < 0 || days > 90) throw new ValidationError({ readReminderDays: "Escribe entre 0 y 90 días (0 = sin recordatorio)" });
  await ctx.db.knowledgeItem.update({ where: { id }, data: { reviewerIds: ids, readReminderDays: days } });
  const added = ids.filter((u) => !item.reviewerIds.includes(u));
  if (added.length || ids.length !== item.reviewerIds.length || days !== item.readReminderDays) {
    await audit(ctx, "KnowledgeFlowSettingsChanged", "knowledge", id, { reviewers: { from: item.reviewerIds, to: ids }, readReminderDays: { from: item.readReminderDays, to: days } });
  }
  if (item.reviewStage === "IN_REVIEW" && added.length) {
    await notify(ctx, added.filter((u) => u !== ctx.actorId), { title: `Documento por revisar: ${docLabel(item)}`, link: `/knowledge/${id}` });
  }
}

/** Envía el cambio pendiente (borrador o revisión de un vigente) a los revisores asignados. */
export async function submitForReview(ctx: ExecContext, id: string) {
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (item.status === "archived") throw new ValidationError({ id: ARCHIVED });
  if (item.status === "published" && !item.draftAt) throw new ValidationError({ id: "No hay cambios por revisar: guarda primero la revisión del documento" });
  if (item.reviewStage) throw new ValidationError({ id: "El documento ya está en el flujo de revisión" });
  if (!item.reviewerIds.length) throw new ValidationError({ reviewerIds: "Este documento no tiene revisores asignados: puede aprobarse directamente" });
  if (item.status === "published" && item.docCode && !item.draftChangeNote?.trim()) throw new ValidationError({ changeNote: "Describe el cambio antes de enviarlo a revisión" });
  const author = await pendingAuthor(ctx, item);
  const reviewers = (await activeWith(ctx.db, "knowledge.review", item.reviewerIds)).filter((u) => u !== author && u !== ctx.actorId);
  if (!reviewers.length) throw new ValidationError({ reviewerIds: "Asigna al menos un revisor activo distinto de quien escribió el cambio" });
  const r = await ctx.db.knowledgeItem.updateMany({
    where: { id, reviewStage: null, version: item.version, draftAt: item.draftAt, status: item.status },
    data: { reviewStage: "IN_REVIEW", reviewSubmittedById: ctx.actorId, reviewSubmittedAt: new Date(), reviewedById: null, reviewedAt: null },
  });
  if (!r.count) throw new ValidationError({ id: "Otra persona cambió el documento al mismo tiempo. Recarga la página." });
  const version = item.status === "published" ? item.version + 1 : item.version;
  await flowStep(ctx, id, version, "SUBMITTED", item.status === "published" ? item.draftChangeNote : null);
  await notify(ctx, reviewers, { title: `Documento por revisar: ${docLabel(item)}`, body: item.status === "published" ? item.draftChangeNote ?? undefined : undefined, link: `/knowledge/${id}` });
  return true;
}

/** El revisor pasa el documento a aprobación (`approve`) o lo devuelve al autor con comentarios (`return`). */
export async function reviewDocument(ctx: ExecContext, id: string, decision: "approve" | "return", note?: string) {
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (item.reviewStage !== "IN_REVIEW") throw new ValidationError({ id: "El documento no está esperando revisión" });
  if (!item.reviewerIds.includes(ctx.actorId ?? "")) throw new ValidationError({ id: "No eres revisor asignado de este documento" });
  const author = await pendingAuthor(ctx, item);
  if (ctx.actorId === author || ctx.actorId === item.reviewSubmittedById) throw new ValidationError({ id: "Otra persona debe revisarlo: tú escribiste o enviaste este cambio" });
  const text = note?.trim().slice(0, 1000) ?? "";
  if (decision === "return" && text.length < 5) throw new ValidationError({ note: "Escribe qué debe corregirse" });
  const now = new Date();
  const r = await ctx.db.knowledgeItem.updateMany({
    where: { id, reviewStage: "IN_REVIEW", reviewSubmittedAt: item.reviewSubmittedAt },
    data: decision === "approve" ? { reviewStage: "TO_APPROVE", reviewedById: ctx.actorId, reviewedAt: now } : NO_FLOW,
  });
  if (!r.count) throw new ValidationError({ id: "Otra persona ya respondió esta revisión. Recarga la página." });
  const version = item.status === "published" ? item.version + 1 : item.version;
  await flowStep(ctx, id, version, decision === "approve" ? "REVIEWED" : "RETURNED", text || null);
  const label = docLabel(item);
  const authors = [author, item.reviewSubmittedById].filter((u): u is string => !!u && u !== ctx.actorId);
  if (decision === "return") {
    await notify(ctx, authors, { title: `Revisión devuelta: ${label}`, body: text, link: `/knowledge/${id}` });
  } else {
    const all = await activeWith(ctx.db, "knowledge.approve");
    const best = all.filter((u) => u !== author && u !== ctx.actorId);
    await notify(ctx, best.length ? best : all, { title: `Documento por aprobar: ${label}`, body: text || undefined, link: `/knowledge/${id}` });
    await notify(ctx, authors, { title: `Revisado, pasa a aprobación: ${label}`, body: text || undefined, link: `/knowledge/${id}` });
  }
  return true;
}

/** Quien envió (o cualquiera que edita) lo saca del flujo para seguir editando. */
export async function withdrawReview(ctx: ExecContext, id: string) {
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { id: true, status: true, version: true, reviewStage: true } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (!item.reviewStage) return false;
  const r = await ctx.db.knowledgeItem.updateMany({ where: { id, reviewStage: item.reviewStage }, data: NO_FLOW });
  if (r.count) await flowStep(ctx, id, item.status === "published" ? item.version + 1 : item.version, "WITHDRAWN");
  return r.count > 0;
}

// ───────────── Distribución y "Leí y entendí" ─────────────
//
// Lo pendiente NO se materializa: pendientes = (personas activas que hoy están en la distribución) − (quienes confirmaron
// la versión vigente). Así: una versión nueva deja a todos pendientes de nuevo; un documento obsoleto no tiene
// pendientes (las confirmaciones quedan como evidencia); quien sale de la empresa (membresía no activa) deja de contar;
// quien entra a un rol o departamento distribuido queda pendiente de las versiones vigentes sin hacer nada.
// Una persona pertenece a un departamento por su membresía (departmentId) o por su ficha de colaborador no retirada.

export const DIST_KINDS = [{ value: "ROLE", label: "Rol" }, { value: "DEPARTMENT", label: "Departamento" }, { value: "USER", label: "Persona" }];
export const readLink = (id: string) => `/knowledge/leer/${id}`;

/** Personas (userId) que hoy deben leer cada documento según su distribución. */
export async function distributionMembers(ctx: ExecContext, itemIds: string[]) {
  const out = new Map<string, Set<string>>(itemIds.map((i) => [i, new Set<string>()]));
  if (!itemIds.length) return out;
  const dists = await ctx.db.knowledgeDistribution.findMany({ where: { itemId: { in: itemIds } }, select: { itemId: true, kind: true, refId: true } });
  if (!dists.length) return out;
  const deptIds = [...new Set(dists.filter((d) => d.kind === "DEPARTMENT").map((d) => d.refId))];
  const [ms, emps] = await Promise.all([
    ctx.db.membership.findMany({ where: { status: "ACTIVE" }, select: { userId: true, roleId: true, departmentId: true } }),
    deptIds.length ? ctx.db.employee.findMany({ where: { departmentId: { in: deptIds }, userId: { not: null }, status: { not: "TERMINATED" } }, select: { userId: true, departmentId: true } }) : [],
  ]);
  const active = new Set(ms.map((m) => m.userId));
  const group = new Map<string, Set<string>>();
  const put = (k: string, u: string) => { if (!group.has(k)) group.set(k, new Set()); group.get(k)!.add(u); };
  for (const m of ms) { put(`ROLE:${m.roleId}`, m.userId); if (m.departmentId) put(`DEPARTMENT:${m.departmentId}`, m.userId); }
  for (const e of emps) if (e.userId && e.departmentId && active.has(e.userId)) put(`DEPARTMENT:${e.departmentId}`, e.userId);
  for (const d of dists) {
    const set = out.get(d.itemId)!;
    if (d.kind === "USER") { if (active.has(d.refId)) set.add(d.refId); }
    else for (const u of group.get(`${d.kind}:${d.refId}`) ?? []) set.add(u);
  }
  return out;
}

export type ReadState = { required: number; read: number; pct: number | null; pending: string[]; acks: Map<string, Date> };

/** Lectura de la versión vigente de cada documento: cuántos deben leerla, cuántos confirmaron y quién falta. */
export async function readStatus(ctx: ExecContext, items: { id: string; version: number; status: string }[]) {
  const out = new Map<string, ReadState>();
  const pub = items.filter((i) => i.status === "published");
  if (!pub.length) return out;
  const members = await distributionMembers(ctx, pub.map((i) => i.id));
  const withDist = pub.filter((i) => members.get(i.id)!.size);
  const acks = withDist.length
    ? await ctx.db.knowledgeReadAck.findMany({ where: { OR: withDist.map((i) => ({ itemId: i.id, version: i.version })) }, select: { itemId: true, userId: true, readAt: true } })
    : [];
  for (const i of pub) {
    const m = members.get(i.id)!;
    const mine = new Map(acks.filter((a) => a.itemId === i.id && m.has(a.userId)).map((a) => [a.userId, a.readAt]));
    out.set(i.id, { required: m.size, read: mine.size, pct: m.size ? Math.round((mine.size / m.size) * 100) : null, pending: [...m].filter((u) => !mine.has(u)), acks: mine });
  }
  return out;
}

/** Documentos vigentes que la persona debe leer y aún no ha confirmado (versión vigente). */
export async function myPendingReads(ctx: ExecContext, userId: string) {
  const m = await ctx.db.membership.findFirst({ where: { userId, status: "ACTIVE" }, select: { roleId: true, departmentId: true } });
  if (!m) return [];
  const emps = await ctx.db.employee.findMany({ where: { userId, status: { not: "TERMINATED" }, departmentId: { not: null } }, select: { departmentId: true } });
  const depts = [...new Set([m.departmentId, ...emps.map((e) => e.departmentId)].filter((d): d is string => !!d))];
  const dists = await ctx.db.knowledgeDistribution.findMany({
    where: { OR: [{ kind: "USER", refId: userId }, { kind: "ROLE", refId: m.roleId }, ...(depts.length ? [{ kind: "DEPARTMENT", refId: { in: depts } }] : [])] },
    select: { itemId: true },
  });
  const ids = [...new Set(dists.map((d) => d.itemId))];
  if (!ids.length) return [];
  const [items, acks] = await Promise.all([
    ctx.db.knowledgeItem.findMany({ where: { id: { in: ids }, status: "published" }, select: { id: true, title: true, docCode: true, type: true, version: true, approvedAt: true, readReminderDays: true }, orderBy: { approvedAt: "asc" } }),
    ctx.db.knowledgeReadAck.findMany({ where: { userId, itemId: { in: ids } }, select: { itemId: true, version: true } }),
  ]);
  const done = new Set(acks.map((a) => `${a.itemId}:${a.version}`));
  return items.filter((i) => !done.has(`${i.id}:${i.version}`));
}

async function distRefLabel(ctx: ExecContext, kind: string, refId: string) {
  if (kind === "ROLE") return (await ctx.db.role.findFirst({ where: { id: refId }, select: { name: true } }))?.name ?? null;
  if (kind === "DEPARTMENT") return (await ctx.db.orgUnit.findFirst({ where: { id: refId, kind: "DEPARTMENT" }, select: { name: true } }))?.name ?? null;
  if (kind === "USER") return (await ctx.db.membership.findFirst({ where: { userId: refId, status: "ACTIVE" }, select: { user: { select: { name: true } } } }))?.user.name ?? null;
  return null;
}

/** Agrega un rol, departamento o persona a la distribución. En un vigente, avisa a quienes quedan pendientes por esto. */
export async function addDistribution(ctx: ExecContext, id: string, kind: string, refId: string) {
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { id: true, status: true, version: true, title: true, docCode: true } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (item.status === "archived") throw new ValidationError({ id: ARCHIVED });
  if (!DIST_KINDS.some((k) => k.value === kind)) throw new ValidationError({ kind: "Tipo de destinatario no válido" });
  const label = refId ? await distRefLabel(ctx, kind, refId) : null;
  if (!label) throw new ValidationError({ refId: "Selecciona un rol, departamento o persona activa de tu empresa" });
  if (await ctx.db.knowledgeDistribution.findFirst({ where: { itemId: id, kind, refId }, select: { id: true } })) return false;
  const before = item.status === "published" ? (await readStatus(ctx, [item])).get(id)! : null;
  try {
    await ctx.db.knowledgeDistribution.create({ data: { organizationId: ctx.orgId, itemId: id, kind, refId } });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return false;
    throw e;
  }
  await audit(ctx, "KnowledgeDistributionAdded", "knowledge", id, { kind, refId, label });
  if (before) {
    const after = (await readStatus(ctx, [item])).get(id)!;
    const had = new Set(before.pending);
    const gained = after.pending.filter((u) => !had.has(u) && u !== ctx.actorId);
    await notify(ctx, gained, { title: `Documento por leer: ${docLabel(item)} v${item.version}`, body: "Léelo y confirma «Leí y entendí».", link: readLink(id) });
  }
  return true;
}

export async function removeDistribution(ctx: ExecContext, id: string, distId: string) {
  const d = distId ? await ctx.db.knowledgeDistribution.findFirst({ where: { id: distId, itemId: id } }) : null;
  if (!d) throw new ValidationError({ id: "Destinatario no encontrado" });
  const r = await ctx.db.knowledgeDistribution.deleteMany({ where: { id: d.id } });
  if (r.count) await audit(ctx, "KnowledgeDistributionRemoved", "knowledge", id, { kind: d.kind, refId: d.refId });
  return r.count > 0;
}

/** Aviso a la distribución cuando se publica una versión: todos quedan pendientes de leerla. */
async function announcePublished(ctx: ExecContext, id: string) {
  const item = await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { id: true, title: true, docCode: true, version: true } });
  if (!item) return 0;
  const members = (await distributionMembers(ctx, [id])).get(id)!;
  return notify(ctx, [...members].filter((u) => u !== ctx.actorId), { title: `Documento por leer: ${docLabel(item)} v${item.version}`, body: "Se publicó una versión nueva: léela y confirma «Leí y entendí».", link: readLink(id) });
}

/**
 * "Leí y entendí" de la versión vigente. `version`: la que la persona tenía en pantalla (si se publicó otra mientras
 * leía, no confirma la nueva sin verla). Solo quienes están en la distribución. Repetir no duplica.
 */
export async function acknowledgeRead(ctx: ExecContext, id: string, o: { version?: number; ip?: string | null; userAgent?: string | null } = {}) {
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { id: true, status: true, version: true } }) : null;
  if (!item) throw new ValidationError({ id: "Documento no encontrado" });
  if (item.status !== "published") throw new ValidationError({ id: "El documento no está vigente: no hay lectura por confirmar" });
  if (o.version && o.version !== item.version) throw new ValidationError({ id: `Se publicó la versión v${item.version} mientras leías: recarga la página y léela antes de confirmar` });
  const userId = ctx.actorId;
  if (!userId || !(await distributionMembers(ctx, [id])).get(id)!.has(userId)) throw new ValidationError({ id: "Este documento no está en tu lista de lectura" });
  if (await ctx.db.knowledgeReadAck.findFirst({ where: { itemId: id, version: item.version, userId }, select: { id: true } })) return false;
  try {
    await ctx.db.knowledgeReadAck.create({ data: { organizationId: ctx.orgId, itemId: id, version: item.version, userId, ip: o.ip?.slice(0, 64) || null, userAgent: o.userAgent?.slice(0, 300) || null } });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return false;
    throw e;
  }
  await audit(ctx, "KnowledgeReadAcknowledged", "knowledge", id, { version: item.version });
  return true;
}

/** Inicio del día en Bogotá (UTC−5). */
const bogotaDayStart = (now: Date) => new Date(`${new Date(now.getTime() - 5 * 3_600_000).toISOString().slice(0, 10)}T05:00:00.000Z`);

/**
 * Recordatorios de lectura (tarea diaria /api/cron/events): a los N días de publicada la versión (readReminderDays,
 * 5 por defecto; 0 = sin recordatorio) se avisa a quienes no han confirmado, una vez por día por persona y documento.
 */
export async function knowledgeReadReminders(ctx: ExecContext, now = new Date()) {
  const items = await ctx.db.knowledgeItem.findMany({
    where: { status: "published", approvedAt: { not: null }, readReminderDays: { gt: 0 }, distributions: { some: {} } },
    select: { id: true, title: true, docCode: true, version: true, status: true, approvedAt: true, readReminderDays: true },
  });
  const due = items.filter((i) => i.approvedAt!.getTime() <= now.getTime() - i.readReminderDays * DAY_MS);
  if (!due.length) return 0;
  const stats = await readStatus(ctx, due);
  const sent = await ctx.db.notification.findMany({
    where: { createdAt: { gte: bogotaDayStart(now) }, title: { startsWith: "Recordatorio" }, link: { in: due.map((i) => readLink(i.id)) } },
    select: { userId: true, link: true },
  });
  const done = new Set(sent.map((n) => `${n.userId}|${n.link}`));
  let count = 0;
  for (const i of due) {
    const link = readLink(i.id);
    const to = (stats.get(i.id)?.pending ?? []).filter((u) => !done.has(`${u}|${link}`));
    if (!to.length) continue;
    const days = Math.floor((now.getTime() - i.approvedAt!.getTime()) / DAY_MS);
    count += await notify(ctx, to, { title: `Recordatorio: lee ${docLabel(i)} v${i.version}`, body: `Publicado hace ${days} días y aún no confirmas «Leí y entendí».`, link });
  }
  return count;
}

/** Corre los recordatorios de lectura en cada empresa activa con Conocimiento encendido. */
export async function knowledgeReadRemindersAllOrgs(now = new Date()) {
  const mods = await prisma.organizationModule.findMany({ where: { moduleKey: "knowledge", enabled: true, organization: { status: "ACTIVE" } }, select: { organizationId: true } });
  let sent = 0;
  for (const m of mods) {
    try { sent += await knowledgeReadReminders({ orgId: m.organizationId, db: tenantDb(m.organizationId), actorId: null }, now); } catch (e) { console.error(`[knowledge] recordatorios de lectura ${m.organizationId}`, e); }
  }
  return sent;
}

/** Línea de tiempo del flujo de un documento (más reciente primero). */
export function flowTimeline(ctx: ExecContext, itemId: string) {
  return ctx.db.knowledgeFlowEvent.findMany({ where: { itemId }, orderBy: { createdAt: "desc" }, take: 100 });
}
