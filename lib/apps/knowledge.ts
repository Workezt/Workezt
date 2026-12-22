import type { ExecContext } from "@/lib/core/context";
import type { TenantDb } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { audit } from "@/lib/core/notify";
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
  // Una revisión pendiente no sobrevive al obsoleto
  const r = await ctx.db.knowledgeItem.updateMany({ where: { id, status: { not: "archived" } }, data: { status: "archived", obsoleteAt: new Date(), obsoleteReason: note.slice(0, 500), ...NO_DRAFT } });
  if (r.count) await audit(ctx, "KnowledgeObsoleted", "knowledge", id, { reason: note.slice(0, 200) });
  return r.count > 0;
}

/** Reactivar un obsoleto: vuelve a borrador y debe aprobarse de nuevo. */
export async function reactivateDocument(ctx: ExecContext, id: string) {
  const r = await ctx.db.knowledgeItem.updateMany({ where: { id, status: "archived" }, data: { status: "draft", obsoleteAt: null, obsoleteReason: null, approvedAt: null, approvedById: null } });
  if (r.count) await audit(ctx, "KnowledgeReactivated", "knowledge", id);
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
  if (item.status === "published") return saveRevision(ctx, item, title, body, d);
  if (item.title === title && item.body === body) return { changed: false, version: item.version };
  const changeNote = d.changeNote?.trim().slice(0, 500) || null;
  if (d.expectedVersion && d.expectedVersion !== item.version) {
    throw new ValidationError({ body: `Otra persona guardó la versión v${item.version} mientras editabas. Recarga la página para ver sus cambios.` });
  }
  const version = item.version + 1;
  // Solo actualiza si nadie se adelantó (doble clic, dos pestañas): la versión no se repite
  const r = await ctx.db.knowledgeItem.updateMany({
    where: { id, version: item.version, status: { notIn: ["published", "archived"] } },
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
    where: { id: item.id, version: item.version, status: "published", draftAt: item.draftAt },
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
    where: { id }, select: { id: true, status: true, docCode: true, reviewDue: true, version: true, versions: { orderBy: { version: "desc" }, take: 1, select: { createdById: true } } },
  }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (item.status === "archived") throw new ValidationError({ id: "El documento está obsoleto: reactívalo antes de aprobarlo" });
  if (item.status === "published") return false;
  if (expectedVersion && expectedVersion !== item.version) throw new ValidationError({ id: `Otra persona guardó la versión v${item.version} después de que abriste el documento. Recarga la página y revísala antes de aprobar.` });
  const author = item.versions[0]?.createdById;
  const selfApproved = !!author && author === ctx.actorId;
  if (selfApproved && (await anotherApprover(ctx, ctx.db))) throw new ValidationError({ id: SAME_AUTHOR });
  if (selfApproved) await audit(ctx, "KnowledgeSelfApproved", "knowledge", id, { reason: "Nadie más en la empresa tiene permiso de aprobar" });
  const now = new Date();
  const reviewDue = nextReview(item.docCode, item.reviewDue, now);
  const r = await ctx.db.knowledgeItem.updateMany({ where: { id, status: { notIn: ["published", "archived"] }, version: item.version }, data: { status: "published", approvedById: ctx.actorId, approvedAt: now, ...(reviewDue ? { reviewDue } : {}) } });
  if (r.count) await emitEvent(ctx, "KnowledgePublished", "knowledge", id, { version: item.version });
  return r.count > 0;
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
    if (selfApproved) await audit(c, "KnowledgeSelfApproved", "knowledge", item.id, { reason: "Nadie más en la empresa tiene permiso de aprobar" });
    if (item.docCode && !item.draftChangeNote?.trim()) throw new ValidationError({ changeNote: "La revisión no describe el cambio: pide que se complete antes de aprobarla" });
    const now = new Date(), version = item.version + 1;
    const reviewDue = nextReview(item.docCode, item.reviewDue, now);
    const r = await c.db.knowledgeItem.updateMany({
      where: { id, status: "published", version: item.version, draftAt: item.draftAt },
      data: { title: item.draftTitle, body: item.draftBody, version, approvedById: c.actorId, approvedAt: now, ...NO_DRAFT, ...(reviewDue ? { reviewDue } : {}) },
    });
    if (!r.count) return null;
    await c.db.knowledgeItem.update({ where: { id }, data: { versions: { create: { version, title: item.draftTitle, body: item.draftBody, changeNote: item.draftChangeNote, createdById: item.draftById } } } });
    await audit(c, "KnowledgeRevisionApproved", "knowledge", id, { from: item.version, to: version, authorId: item.draftById, changeNote: item.draftChangeNote });
    return version;
  });
  if (done) await emitEvent(ctx, "KnowledgePublished", "knowledge", id, { version: done });
  return done;
}

/** Descarta la revisión pendiente: el documento sigue igual que la última versión aprobada. */
export async function discardKnowledgeRevision(ctx: ExecContext, id: string) {
  const item = id ? await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { id: true, status: true, draftAt: true, draftById: true, draftChangeNote: true } }) : null;
  if (!item) throw new ValidationError({ id: "Contenido no encontrado" });
  if (!item.draftAt) return false;
  const r = await ctx.db.knowledgeItem.updateMany({ where: { id, draftAt: item.draftAt }, data: NO_DRAFT });
  if (r.count) await audit(ctx, "KnowledgeRevisionDiscarded", "knowledge", id, { authorId: item.draftById, changeNote: item.draftChangeNote });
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
const LIST_SELECT = { id: true, title: true, type: true, ownerId: true, criticality: true, status: true, version: true, updatedAt: true, docCode: true, draftAt: true } as const;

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
