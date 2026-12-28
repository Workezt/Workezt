/**
 * Visitas y accesos: reglas de negocio. El servidor decide; la interfaz solo muestra lo que estas funciones permiten.
 *
 * Orden de la decisión en cada punto de control: estado de la visita → paso ya confirmado → llegada → identidad →
 * estado de seguridad del perfil (bloqueado o restringido pesa más que cualquier permiso) → requisitos (EPS/ARL) →
 * autorizaciones denegadas o revocadas → orden de los puntos → política del punto → aforo → agenda del día o
 * permiso de ingreso sin cita vigente → confirmación pendiente. La prioridad ordena la atención; nunca concede acceso.
 *
 * Cada acción es idempotente (un doble clic no duplica pasos ni salidas), corre con la visita bloqueada
 * (dos operadores no se pisan), deja bitácora en la visita y en la auditoría, y avisa sin datos del documento.
 */
import { parseDateKey } from "@/lib/core/parse";
import { randomUUID } from "node:crypto";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { audit, notify } from "@/lib/core/notify";
import { hasPermission, membershipPermissions } from "@/lib/core/permissions";
import { ValidationError } from "../crm";
import { coDay, parseCo } from "../sst/dates";
import type { Prisma } from "@/lib/generated/prisma/client";

// ───────────── Tipos ─────────────

export type PointKey = "entry" | "host";
export type ApprovalState = "PENDING" | "APPROVED" | "DENIED" | "REVOKED";
export type Approval = { s: ApprovalState; at: string; by: string | null; r?: string };
export type Pass = { k: PointKey; at: string; by: string | null; point: string };
export type Equipment = { id: string; desc: string; serial?: string; qty: number; out: number | null; by: string | null; at: string };
export type Permit = { id: string; siteId: string; departmentId: string | null; validTo: string; reason: string; by: string | null; at: string; revokedAt?: string; revokedBy?: string | null };
export type VisitEvent = { at: string; by: string | null; t: string };
export type Evidence = { docPhotoId?: string; photoId?: string; signature?: string; consentAt?: string };

export const POINT_LABEL: Record<PointKey, string> = { entry: "Ingreso a las instalaciones", host: "Paso hacia el anfitrión" };
export const POLICIES = ["IMMEDIATE", "WAIT", "DENY"] as const;
export const POLICY_LABEL: Record<string, string> = { IMMEDIATE: "Ingreso inmediato", WAIT: "Esperar confirmación", DENY: "No permitir" };
export const PRIORITIES = ["ALTA", "MEDIA", "BAJA"] as const;
export const DOC_TYPES = ["CC", "CE", "PA", "TI", "PPT", "NIT"] as const;
export const RELATIONS = ["Cliente", "Proveedor", "Contratista", "Exempleado", "Visitante", "Otro"] as const;
export const VISITOR_STATUS = { ACTIVE: "Activo", RESTRICTED: "Restringido", BLOCKED: "Bloqueado" } as const;
export const STATUS_LABEL: Record<string, string> = {
  SCHEDULED: "Programada", ARRIVED: "Llegó", WAITING: "Esperando autorización", WAITING_INSIDE: "Dentro, esperando autorización", REJECTED: "No autorizada", AUTHORIZED: "Ingresó",
  ON_THE_WAY: "En camino al anfitrión", RECEIVED: "En atención", FINISHED: "Atención terminada", LEFT: "Salió",
  CANCELLED: "Cancelada", NO_SHOW: "No se presentó",
};
/** Por qué ya no se puede mover una visita terminada. */
export const closedText = (s: string) => ({ LEFT: "El visitante ya registró su salida", CANCELLED: "La visita está cancelada", NO_SHOW: "El visitante no se presentó" } as Record<string, string>)[s] ?? `La visita está en «${STATUS_LABEL[s]}»`;
export const STATUS_TONE: Record<string, string> = {
  SCHEDULED: "slate", ARRIVED: "cyan", WAITING: "amber", WAITING_INSIDE: "amber", REJECTED: "rose", AUTHORIZED: "cyan", ON_THE_WAY: "violet",
  RECEIVED: "emerald", FINISHED: "emerald", LEFT: "slate", CANCELLED: "slate", NO_SHOW: "slate",
};
/** Estados en que la persona está dentro de las instalaciones (cuenta para el aforo). */
export const INSIDE = ["AUTHORIZED", "WAITING_INSIDE", "ON_THE_WAY", "RECEIVED", "FINISHED"];
/** Estados con una autorización pendiente (fuera o ya dentro). */
export const AWAITING = ["WAITING", "WAITING_INSIDE"];

type VisitRow = Prisma.VisitGetPayload<object>;
type VisitorRow = Prisma.VisitorGetPayload<object>;
type SiteRow = Prisma.VisitSiteGetPayload<object>;

const iso = (d: Date) => d.toISOString();
const text = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
/** Número de documento normalizado: sin puntos, espacios ni guiones; letras en mayúscula (pasaportes). */
export const normDoc = (v: unknown) => text(v, 40).replace(/[.\s-]/g, "").toUpperCase();
const approvalsOf = (v: Pick<VisitRow, "approvals">) => (v.approvals ?? {}) as Partial<Record<PointKey, Approval>>;
const passesOf = (v: Pick<VisitRow, "passes">) => (v.passes ?? []) as Pass[];
export const passed = (v: Pick<VisitRow, "passes">, k: PointKey) => passesOf(v).find((p) => p.k === k) ?? null;
export const fullName = (v: { firstName: string; lastName: string }) => `${v.firstName} ${v.lastName}`.trim();

// ───────────── Quién puede qué ─────────────

export type VisitActor = { userId: string; departmentId: string | null; read: boolean; schedule: boolean; reception: boolean; manage: boolean };

export async function actorOf(ctx: OrgContext): Promise<VisitActor> {
  const m = await ctx.db.membership.findFirst({ where: { userId: ctx.user.id }, select: { departmentId: true } });
  return {
    userId: ctx.user.id, departmentId: m?.departmentId ?? null,
    read: ctx.can("visits.read"), schedule: ctx.can("visits.schedule"), reception: ctx.can("visits.reception"), manage: ctx.can("visits.manage"),
  };
}

export const operatesSite = (a: VisitActor, s: Pick<SiteRow, "operatorIds">) => a.manage || (a.reception && (s.operatorIds.length === 0 || s.operatorIds.includes(a.userId)));
const sameDept = (a: VisitActor, v: Pick<VisitRow, "departmentId">) => !!a.departmentId && a.departmentId === v.departmentId;
const isHost = (a: VisitActor, v: Pick<VisitRow, "hostId" | "substituteId">) => v.hostId === a.userId || v.substituteId === a.userId;

export function sees(a: VisitActor, v: Pick<VisitRow, "hostId" | "substituteId" | "createdById" | "departmentId">, site: Pick<SiteRow, "operatorIds">) {
  return a.manage || operatesSite(a, site) || isHost(a, v) || v.createdById === a.userId || ((a.read || a.schedule) && sameDept(a, v));
}
export const canOperate = (a: VisitActor, site: Pick<SiteRow, "operatorIds">) => operatesSite(a, site);
export const canDecide = (a: VisitActor, v: VisitRow, site: SiteRow) => sees(a, v, site) && (a.manage || isHost(a, v) || (a.schedule && sameDept(a, v)));
export const canHost = (a: VisitActor, v: VisitRow) => a.manage || isHost(a, v);
export const canEdit = (a: VisitActor, v: VisitRow, site: SiteRow) =>
  sees(a, v, site) && !v.arrivedAt && !v.cancelledAt && !v.noShowAt && (a.manage || v.createdById === a.userId || isHost(a, v) || (a.schedule && sameDept(a, v)));

/** Filtro de las visitas que ve una persona (para listados). */
export async function scopeWhere(ctx: ExecContext, a: VisitActor): Promise<Prisma.VisitWhereInput> {
  if (a.manage) return {};
  const sites = a.reception ? (await ctx.db.visitSite.findMany({ select: { id: true, operatorIds: true } })).filter((s) => operatesSite(a, s)).map((s) => s.id) : [];
  return {
    OR: [
      ...(sites.length ? [{ siteId: { in: sites } }] : []),
      { hostId: a.userId }, { substituteId: a.userId }, { createdById: a.userId },
      ...((a.read || a.schedule) && a.departmentId ? [{ departmentId: a.departmentId }] : []),
    ],
  };
}

// ───────────── Estado y decisión ─────────────

export function statusOf(v: Pick<VisitRow, "cancelledAt" | "noShowAt" | "exitAt" | "finishedAt" | "receivedAt" | "arrivedAt" | "passes" | "approvals">) {
  if (v.cancelledAt) return "CANCELLED";
  if (v.noShowAt) return "NO_SHOW";
  if (v.exitAt) return "LEFT";
  if (v.finishedAt) return "FINISHED";
  if (v.receivedAt) return "RECEIVED";
  if (passed(v, "host")) return "ON_THE_WAY";
  const ap = Object.values(approvalsOf(v)).filter(Boolean) as Approval[];
  if (ap.some((a) => a.s === "PENDING")) return passed(v, "entry") ? "WAITING_INSIDE" : "WAITING";
  if (passed(v, "entry")) return "AUTHORIZED";
  if (v.arrivedAt && ap.some((a) => a.s === "DENIED" || a.s === "REVOKED")) return "REJECTED";
  if (v.arrivedAt) return "ARRIVED";
  return "SCHEDULED";
}

export function validPermit(visitor: Pick<VisitorRow, "permits"> | null, v: Pick<VisitRow, "siteId" | "departmentId">, today: string) {
  return ((visitor?.permits ?? []) as Permit[]).find((p) => !p.revokedAt && p.siteId === v.siteId && (!p.departmentId || p.departmentId === v.departmentId) && p.validTo >= today) ?? null;
}

export type Decision = { ok: boolean; level: "ok" | "warn" | "bad" | "info"; msg: string; need?: boolean; wait?: boolean; done?: boolean };

/** ¿Puede avanzar al punto `k`? */
export function evaluate(v: VisitRow, visitor: VisitorRow | null, k: PointKey, info: { today: string; insideAtSite?: number; capacity?: number | null }): Decision {
  const s = statusOf(v);
  if (["CANCELLED", "NO_SHOW", "LEFT"].includes(s)) return { ok: false, level: "bad", msg: `${closedText(s)}.` };
  const p = passed(v, k);
  if (p) return { ok: false, done: true, level: "ok", msg: `${POINT_LABEL[k]} confirmado.` };
  if (!v.arrivedAt) return { ok: false, level: "info", msg: "Aún no se ha registrado la llegada." };
  if (!visitor) return { ok: false, level: "bad", msg: "Identidad no registrada: registre el documento." };
  if (visitor.organizationId !== v.organizationId) return { ok: false, level: "bad", msg: "Perfil fuera de la empresa." };
  const reason = ((visitor.statusHistory ?? []) as { reason?: string }[]).at(-1)?.reason;
  if (visitor.status === "BLOCKED") return { ok: false, level: "bad", msg: `Perfil bloqueado${reason ? `: ${reason}` : ""}. No permitir el ingreso.` };
  if (visitor.status === "RESTRICTED") return { ok: false, level: "bad", msg: `Perfil restringido${reason ? `: ${reason}` : ""}.${v.priority === "ALTA" ? " La prioridad alta no anula la restricción." : ""}` };
  if (v.requireEpsArl && (!visitor.eps || !visitor.arl)) return { ok: false, level: "warn", msg: "Requisito pendiente: EPS y ARL del visitante." };
  const a = approvalsOf(v)[k];
  if (a?.s === "REVOKED") return { ok: false, level: "bad", msg: `Autorización revocada${a.r ? `: ${a.r}` : ""}.` };
  if (a?.s === "DENIED") return { ok: false, level: "bad", msg: `No autorizado${a.r ? `: ${a.r}` : ""}.` };
  if (k === "host" && !passed(v, "entry")) return { ok: false, level: "info", msg: "Primero debe confirmarse el ingreso a las instalaciones." };
  const policy = k === "entry" ? v.entryPolicy : v.hostPolicy;
  if (policy === "DENY") return { ok: false, level: "bad", msg: k === "entry" ? "La visita no permite el ingreso a las instalaciones." : "La visita no permite pasar hacia el anfitrión: lo atienden en recepción." };
  if (k === "entry" && info.capacity && (info.insideAtSite ?? 0) >= info.capacity) return { ok: false, level: "warn", wait: true, msg: `Aforo completo en la sede (${info.capacity} visitantes dentro).` };
  if (a?.s === "PENDING") return { ok: false, level: "warn", wait: true, msg: "Esperando la confirmación del anfitrión o del departamento." };
  const agendaToday = v.origin === "SCHEDULED" && coDay(v.scheduledAt) === info.today;
  const permit = validPermit(visitor, v, info.today);
  if (!agendaToday && !permit && a?.s !== "APPROVED") return { ok: false, level: "warn", need: true, msg: v.origin === "SCHEDULED" ? "La visita no está agendada para hoy: requiere autorización." : "Visita sin cita: requiere autorización del anfitrión o del departamento." };
  if (policy === "WAIT" && a?.s !== "APPROVED") return { ok: false, level: "warn", need: true, msg: "Requiere la confirmación del anfitrión o del departamento." };
  if (a?.s === "APPROVED") return { ok: true, level: "ok", msg: "Autorizado por el anfitrión o el departamento." };
  return { ok: true, level: "ok", msg: !agendaToday && permit ? `Ingreso por permiso vigente (${permit.reason}).` : "Ingreso según la agenda del día." };
}

/** La siguiente acción que le toca a quien mira la visita (una sola). */
export function nextAction(a: VisitActor, v: VisitRow, site: SiteRow): { key: string; label: string } | null {
  const s = statusOf(v);
  const op = canOperate(a, site), host = canHost(a, v), dec = canDecide(a, v, site);
  const ap = approvalsOf(v);
  if (dec && (ap.entry?.s === "PENDING" || ap.host?.s === "PENDING")) return { key: "decide", label: "Autorizar o rechazar" };
  if (s === "SCHEDULED" && op) return { key: "checkin", label: "Registrar ingreso" };
  if ((s === "ARRIVED" || s === "AUTHORIZED") && op) return { key: "advance", label: "Dejar pasar" };
  if (s === "ON_THE_WAY" && host) return { key: "receive", label: "Confirmar que llegó" };
  if (s === "RECEIVED" && host) return { key: "finish", label: "Terminar atención" };
  if (["AUTHORIZED", "ON_THE_WAY", "RECEIVED", "FINISHED", "REJECTED", "WAITING", "WAITING_INSIDE", "ARRIVED"].includes(s) && op) return { key: "exit", label: "Registrar salida" };
  return null;
}

// ───────────── Ejecución con la visita bloqueada ─────────────

type Note = { to: string[]; title: string; body?: string };
type Draft = VisitRow & { _events: VisitEvent[]; _notes: Note[] };
type Tx = Prisma.TransactionClient;

async function operatorsOf(tx: Tx, orgId: string, site: SiteRow) {
  if (site.operatorIds.length) return site.operatorIds;
  return usersWith(tx, orgId, "visits.reception");
}
async function usersWith(tx: Tx, orgId: string, perm: string) {
  const ms = await tx.membership.findMany({ where: { organizationId: orgId, status: "ACTIVE" }, include: { role: true } });
  return ms.filter((m) => hasPermission(membershipPermissions(m), perm)).map((m) => m.userId);
}

function log(d: Draft, actor: VisitActor, t: string, now: Date) { d._events.push({ at: iso(now), by: actor.userId, t }); }

/** Corre `fn` con la visita bloqueada; guarda los cambios, recalcula el estado, avisa y audita. */
async function withVisit<T>(ctx: ExecContext, actor: VisitActor, id: string, action: string, fn: (d: Draft, tx: Tx, site: SiteRow, visitor: VisitorRow | null) => Promise<T>) {
  const { result, notes, visitId } = await ctx.db.$transaction(async (raw) => {
    const tx = raw as unknown as Tx;
    await tx.$queryRaw`SELECT "id" FROM "Visit" WHERE "id" = ${id} AND "organizationId" = ${ctx.orgId} FOR UPDATE`;
    const v = await tx.visit.findFirst({ where: { id, organizationId: ctx.orgId } });
    if (!v) throw new ValidationError({ id: "No se encontró la visita" });
    const site = await tx.visitSite.findFirstOrThrow({ where: { id: v.siteId, organizationId: ctx.orgId } });
    if (!sees(actor, v, site)) throw new ValidationError({ id: "No se encontró la visita" });
    const visitor = v.visitorId ? await tx.visitor.findFirst({ where: { id: v.visitorId, organizationId: ctx.orgId } }) : null;
    const d: Draft = { ...v, _events: [], _notes: [] };
    const result = await fn(d, tx, site, visitor);
    await save(tx, d);
    return { result, notes: d._notes, visitId: v.id };
  }, { maxWait: 10_000, timeout: 15_000 });
  await afterCommit(ctx, notes, visitId);
  await audit(ctx, action, "visit", visitId, {});
  return result;
}

async function save(tx: Tx, d: Draft) {
  const { _events, _notes, id, organizationId, createdAt, updatedAt, ...rest } = d;
  void _notes; void createdAt; void updatedAt;
  const data = { ...rest, events: [...((d.events ?? []) as VisitEvent[]), ..._events], status: statusOf(d) } as Prisma.VisitUncheckedUpdateInput;
  delete (data as Record<string, unknown>).siteId;
  await tx.visit.update({ where: { id, organizationId }, data: { ...data, siteId: d.siteId } });
}

async function afterCommit(ctx: ExecContext, notes: Note[], visitId: string) {
  for (const n of notes) {
    const to = [...new Set(n.to.filter((u) => u && u !== ctx.actorId))];
    if (to.length) await notify(ctx, to, { title: n.title, body: n.body, link: `/visits/${visitId}` });
  }
}

/** Visitantes dentro de la sede ahora (para el aforo). */
async function insideAt(tx: Tx, orgId: string, siteId: string, exceptId?: string) {
  return tx.visit.count({ where: { organizationId: orgId, siteId, status: { in: INSIDE }, ...(exceptId ? { id: { not: exceptId } } : {}) } });
}

export type Outcome = { level: "ok" | "warn" | "bad"; title: string; detail: string };

/**
 * Lleva la visita tan lejos como permiten las reglas: confirma el ingreso, luego el paso hacia el anfitrión
 * (y le avisa), o pide la confirmación que falte. Es lo que hace el botón «Dejar pasar».
 */
async function advance(d: Draft, tx: Tx, site: SiteRow, visitor: VisitorRow | null, actor: VisitActor, now: Date, hostDept: string): Promise<Outcome> {
  const today = coDay(now);
  const name = fullName(d);
  if (!passed(d, "entry")) {
    if (site.capacity) await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`visit-site:${d.organizationId}:${d.siteId}`}))::text`;
    const e = evaluate(d, visitor, "entry", { today, insideAtSite: await insideAt(tx, d.organizationId, d.siteId, d.id), capacity: site.capacity });
    if (!e.ok) {
      if (e.need) { requestApproval(d, "entry", actor, now, site); d._notes.push(...(await approvalNotes(tx, d, "entry"))); return { level: "warn", title: "Espera en recepción", detail: "Se pidió autorización al anfitrión y al departamento." }; }
      return { level: e.level === "bad" ? "bad" : "warn", title: e.wait ? "Espera en recepción" : "No puede ingresar", detail: e.msg };
    }
    d.passes = [...passesOf(d), { k: "entry", at: iso(now), by: actor.userId, point: d.arrivalPoint ?? site.points[0] ?? "Recepción" }] as Prisma.JsonArray;
    log(d, actor, `${POINT_LABEL.entry} confirmado`, now);
  }
  const h = evaluate(d, visitor, "host", { today });
  if (h.ok) {
    d.passes = [...passesOf(d), { k: "host", at: iso(now), by: actor.userId, point: hostDept }] as Prisma.JsonArray;
    log(d, actor, "Paso hacia el anfitrión confirmado; se avisó al anfitrión", now);
    const t = new Date(now).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" });
    d._notes.push({ to: [d.hostId, d.substituteId ?? ""], title: `${name} ingresó y se dirige a tu ${hostDept ? `área (${hostDept})` : "área"}`, body: `Ingreso: ${t} · ${d.arrivalPoint ?? site.name}${d.escort ? " · Requiere acompañamiento." : ""}` });
    return { level: "ok", title: "Puede pasar", detail: `Se avisó al anfitrión que ${name} va en camino.${d.escort ? " Requiere acompañamiento." : ""}` };
  }
  if (h.need) { requestApproval(d, "host", actor, now, site); d._notes.push(...(await approvalNotes(tx, d, "host"))); return { level: "warn", title: "Espera en recepción", detail: "Ingresó a las instalaciones. Se pidió confirmación al anfitrión para pasar." }; }
  if (h.wait) return { level: "warn", title: "Espera en recepción", detail: h.msg };
  return { level: h.done ? "ok" : "bad", title: h.done ? "Ya va en camino" : "Solo hasta recepción", detail: h.msg };
}

function requestApproval(d: Draft, k: PointKey, actor: VisitActor, now: Date, site: SiteRow) {
  void site;
  const ap = approvalsOf(d);
  if (ap[k]?.s === "PENDING") return;
  d.approvals = { ...ap, [k]: { s: "PENDING", at: iso(now), by: actor.userId } } as Prisma.JsonObject;
  log(d, actor, `Solicitud de confirmación: ${POINT_LABEL[k].toLowerCase()}`, now);
}

async function approvalNotes(tx: Tx, d: Draft, k: PointKey): Promise<Note[]> {
  const deptUsers = d.departmentId
    ? (await tx.membership.findMany({ where: { organizationId: d.organizationId, departmentId: d.departmentId, status: "ACTIVE" }, include: { role: true } }))
      .filter((m) => hasPermission(membershipPermissions(m), "visits.schedule")).map((m) => m.userId)
    : [];
  return [{ to: [d.hostId, d.substituteId ?? "", ...deptUsers], title: `${fullName(d)} espera autorización`, body: `${POINT_LABEL[k]}. Responde desde la visita.` }];
}

async function deptName(tx: Tx, orgId: string, departmentId: string | null) {
  if (!departmentId) return "";
  return (await tx.orgUnit.findFirst({ where: { id: departmentId, organizationId: orgId }, select: { name: true } }))?.name ?? "";
}

// ───────────── Agendar ─────────────

export type ScheduleInput = {
  siteId: string; departmentId?: string | null; hostId: string; substituteId?: string | null;
  firstName: string; lastName: string; docType?: string | null; docNumber?: string | null; company?: string | null; plate?: string | null;
  date: string; time: string; durationMin?: number; reason: string; priority?: string; escort?: boolean; requireEpsArl?: boolean;
  entryPolicy?: string; hostPolicy?: string; recommendation?: string | null; expectedEquipment?: string | null;
};

async function validateSchedule(ctx: ExecContext, actor: VisitActor, i: ScheduleInput, allowPast = false) {
  const err: Record<string, string> = {};
  const firstName = text(i.firstName, 80), lastName = text(i.lastName, 80), reason = text(i.reason, 300);
  if (!firstName) err.firstName = "Escribe los nombres del visitante";
  if (!lastName) err.lastName = "Escribe los apellidos del visitante";
  if (!reason) err.reason = "Escribe el motivo de la visita";
  if (parseDateKey(i.date) !== i.date) err.date = "Elige la fecha";
  if (!/^\d{2}:\d{2}$/.test(i.time)) err.time = "Elige la hora";
  const scheduledAt = parseCo(`${i.date}T${i.time}`);
  if (!scheduledAt) err.date = "Fecha u hora inválida";
  else if (!allowPast && i.date < coDay()) err.date = "La fecha ya pasó";
  const site = await ctx.db.visitSite.findFirst({ where: { id: i.siteId, active: true } });
  if (!site) err.siteId = "Elige una sede activa";
  const members = await ctx.db.membership.findMany({ where: { userId: { in: [i.hostId, i.substituteId ?? ""].filter(Boolean) }, status: "ACTIVE" }, select: { userId: true } });
  if (!members.some((m) => m.userId === i.hostId)) err.hostId = "Elige quién atiende la visita";
  if (i.substituteId && !members.some((m) => m.userId === i.substituteId)) err.substituteId = "El suplente no pertenece a la empresa";
  if (i.substituteId && i.substituteId === i.hostId) err.substituteId = "El suplente debe ser otra persona";
  if (i.departmentId && !(await ctx.db.orgUnit.findFirst({ where: { id: i.departmentId } }))) err.departmentId = "Elige un departamento de la empresa";
  // Quien agenda para su departamento solo agenda para el suyo; recepción y administración, para cualquiera
  if (!actor.manage && !actor.reception && actor.departmentId && i.departmentId && i.departmentId !== actor.departmentId) err.departmentId = "Solo puedes agendar visitas de tu departamento";
  if (!actor.manage && !actor.reception && !actor.schedule && i.hostId !== actor.userId) err.hostId = "Solo puedes agendar visitas que tú atiendes";
  const priority = i.priority && PRIORITIES.includes(i.priority as never) ? i.priority : "MEDIA";
  const entryPolicy = i.entryPolicy && POLICIES.includes(i.entryPolicy as never) ? i.entryPolicy : "IMMEDIATE";
  const hostPolicy = i.hostPolicy && POLICIES.includes(i.hostPolicy as never) ? i.hostPolicy : "IMMEDIATE";
  const durationMin = Math.min(Math.max(Math.round(Number(i.durationMin) || 60), 5), 24 * 60);
  const docType = i.docType && DOC_TYPES.includes(i.docType as never) ? i.docType : "CC";
  const docNumber = normDoc(i.docNumber) || null;
  if (Object.keys(err).length) throw new ValidationError(err);
  return {
    siteId: site!.id, departmentId: i.departmentId || null, hostId: i.hostId, substituteId: i.substituteId || null,
    firstName, lastName, docType: docNumber ? docType : null, docNumber, company: text(i.company, 120) || null, plate: normDoc(i.plate) || null,
    scheduledAt: scheduledAt!, durationMin, reason, priority, escort: !!i.escort, requireEpsArl: !!i.requireEpsArl, entryPolicy, hostPolicy,
    recommendation: text(i.recommendation, 500) || null, expectedEquipment: text(i.expectedEquipment, 500) || null,
  };
}

async function nextVisitCode(tx: Tx, orgId: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`visit-code:${orgId}`}))::text`;
  const last = await tx.visit.findMany({ where: { organizationId: orgId }, select: { code: true } });
  const n = last.reduce((m, c) => Math.max(m, Number(c.code.split("-").pop()) || 0), 0) + 1;
  return `VIS-${String(n).padStart(4, "0")}`;
}

/** Agenda una visita. Si el documento ya tiene perfil, lo enlaza (y avisa si está bloqueado o restringido). */
/**
 * Recepción puede agendar, pero no autorizar por el anfitrión: si quien agenda no tiene «agendar y autorizar»
 * ni administra Visitas, y la visita no es suya, el ingreso queda en «esperar confirmación». Así nadie convierte
 * una visita sin cita en una «agendada para hoy» que pasa sola.
 */
function hostMustConfirm<T extends { hostId: string; entryPolicy: string }>(actor: VisitActor, data: T): T {
  if (actor.manage || actor.schedule || data.hostId === actor.userId || data.entryPolicy === "DENY") return data;
  return { ...data, entryPolicy: "WAIT" };
}

export async function scheduleVisit(ctx: ExecContext, actor: VisitActor, input: ScheduleInput) {
  if (!actor.schedule && !actor.reception && !actor.manage && !actor.read) throw new ValidationError({ permission: "No tienes permiso para agendar visitas" });
  const data = hostMustConfirm(actor, await validateSchedule(ctx, actor, input));
  const visitor = data.docNumber ? await ctx.db.visitor.findFirst({ where: { docType: data.docType!, docNumber: data.docNumber } }) : null;
  const now = new Date();
  let repeated = false;
  const visit = await ctx.db.$transaction(async (raw) => {
    const tx = raw as unknown as Tx, code = await nextVisitCode(tx, ctx.orgId);
    // Doble envío: la misma cita, de la misma persona, creada hace menos de 20 segundos
    const twin = await tx.visit.findFirst({ where: { organizationId: ctx.orgId, createdById: actor.userId, origin: "SCHEDULED", siteId: data.siteId, hostId: data.hostId, scheduledAt: data.scheduledAt, firstName: data.firstName, lastName: data.lastName, docNumber: data.docNumber, arrivedAt: null, exitAt: null, cancelledAt: null, createdAt: { gte: new Date(Date.now() - 20_000) } } });
    if (twin) { repeated = true; return twin; }
    return tx.visit.create({ data: {
      ...data, organizationId: ctx.orgId, code, visitorId: visitor?.id ?? null, origin: "SCHEDULED",
      createdById: actor.userId, events: [{ at: iso(now), by: actor.userId, t: "Visita agendada" }],
    } });
  });
  if (!repeated && data.hostId !== actor.userId) await notify(ctx, [data.hostId], { title: `Visita agendada: ${fullName(data)}`, body: `${coDay(data.scheduledAt)} ${input.time} · ${data.reason}`, link: `/visits/${visit.id}` });
  if (!repeated) await audit(ctx, "VisitScheduled", "visit", visit.id, { code: visit.code });
  const warning = visitor && visitor.status !== "ACTIVE" ? `El visitante tiene el perfil ${VISITOR_STATUS[visitor.status as keyof typeof VISITOR_STATUS].toLowerCase()}: recepción no lo dejará ingresar.` : null;
  return { visit, warning };
}

export async function updateVisit(ctx: ExecContext, actor: VisitActor, id: string, input: ScheduleInput) {
  const data = hostMustConfirm(actor, await validateSchedule(ctx, actor, input, true));
  return withVisit(ctx, actor, id, "VisitUpdated", async (d, tx, site) => {
    if (!canEdit(actor, d, site)) throw new ValidationError({ id: "Esta visita ya no se puede editar" });
    if (data.siteId !== d.siteId && !canEdit(actor, d, await tx.visitSite.findFirstOrThrow({ where: { id: data.siteId, organizationId: d.organizationId } }))) throw new ValidationError({ siteId: "No puedes mover la visita a esa sede" });
    const visitor = data.docNumber ? await tx.visitor.findFirst({ where: { organizationId: d.organizationId, docType: data.docType!, docNumber: data.docNumber } }) : null;
    Object.assign(d, data, { visitorId: visitor?.id ?? null });
    log(d, actor, "Visita modificada", new Date());
    return d.id;
  });
}

export async function cancelVisit(ctx: ExecContext, actor: VisitActor, id: string, reason: string) {
  return withVisit(ctx, actor, id, "VisitCancelled", async (d, tx, site) => {
    if (d.cancelledAt) return "La visita ya estaba cancelada.";
    if (!canEdit(actor, d, site)) throw new ValidationError({ id: "Esta visita ya no se puede cancelar" });
    const now = new Date();
    d.cancelledAt = now; d.cancelReason = text(reason, 300) || null;
    log(d, actor, `Visita cancelada${d.cancelReason ? `: ${d.cancelReason}` : ""}`, now);
    d._notes.push({ to: [d.hostId, d.substituteId ?? "", ...(await operatorsOf(tx, d.organizationId, site))], title: `Cancelada la visita de ${fullName(d)}`, body: coDay(d.scheduledAt) });
    return "Visita cancelada. El registro se conserva.";
  });
}

export async function markNoShow(ctx: ExecContext, actor: VisitActor, id: string) {
  return withVisit(ctx, actor, id, "VisitNoShow", async (d, _tx, site) => {
    if (d.noShowAt) return "Ya estaba marcada como no presentada.";
    if (!canOperate(actor, site) && !canEdit(actor, d, site)) throw new ValidationError({ id: "No tienes permiso" });
    if (d.arrivedAt) throw new ValidationError({ id: "La persona ya llegó" });
    d.noShowAt = new Date();
    log(d, actor, "Marcada como no presentada", d.noShowAt);
    return "Marcada como no presentada.";
  });
}

// ───────────── Ingreso (recepción o portería) ─────────────

export type CheckInInput = {
  visitId?: string | null;
  /** Visita sin cita */
  walkIn?: { siteId: string; departmentId?: string | null; hostId: string; reason: string } | null;
  point?: string | null;
  docType: string; docNumber: string; firstName: string; lastName: string;
  company?: string | null; phone?: string | null; eps?: string | null; arl?: string | null; plate?: string | null; relation?: string | null;
  equipment?: { desc: string; serial?: string; qty?: number }[];
  signature?: string | null; docPhotoId?: string | null; photoId?: string | null;
  /** Aceptó el aviso de privacidad (Ley 1581 de 2012) */
  consent: boolean;
};

/** Busca o crea el perfil del visitante por documento y actualiza sus datos de contacto. Un perfil por documento y empresa. */
async function upsertVisitorTx(tx: Tx, orgId: string, actor: VisitActor, i: Pick<CheckInInput, "docType" | "docNumber" | "firstName" | "lastName" | "company" | "phone" | "eps" | "arl" | "plate" | "relation">) {
  const docType = DOC_TYPES.includes(i.docType as never) ? i.docType : "CC";
  const docNumber = normDoc(i.docNumber);
  if (docNumber.length < 3) throw new ValidationError({ docNumber: "Escribe el número de documento" });
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`visitor:${orgId}:${docType}:${docNumber}`}))::text`;
  const found = await tx.visitor.findFirst({ where: { organizationId: orgId, docType, docNumber } });
  const contact = {
    ...(text(i.company, 120) ? { company: text(i.company, 120) } : {}), ...(text(i.phone, 40) ? { phone: text(i.phone, 40) } : {}),
    ...(text(i.eps, 80) ? { eps: text(i.eps, 80) } : {}), ...(text(i.arl, 80) ? { arl: text(i.arl, 80) } : {}), ...(normDoc(i.plate) ? { plate: normDoc(i.plate) } : {}),
  };
  if (found) return tx.visitor.update({ where: { id: found.id }, data: contact });
  const firstName = text(i.firstName, 80), lastName = text(i.lastName, 80);
  if (!firstName || !lastName) throw new ValidationError({ firstName: "Escribe nombres y apellidos tal como aparecen en el documento" });
  return tx.visitor.create({ data: { organizationId: orgId, docType, docNumber, firstName, lastName, relation: RELATIONS.includes(i.relation as never) ? i.relation! : "Visitante", createdById: actor.userId, ...contact } });
}

const cleanEquipment = (xs: CheckInInput["equipment"], actor: VisitActor, now: Date): Equipment[] =>
  (xs ?? []).filter((e) => text(e.desc)).slice(0, 30).map((e) => ({ id: randomUUID(), desc: text(e.desc, 120), serial: text(e.serial, 80) || undefined, qty: Math.max(1, Math.min(999, Math.round(Number(e.qty) || 1))), out: null, by: actor.userId, at: iso(now) }));

/**
 * Registra la llegada en un solo paso: identidad, perfil, evidencia, equipos y la decisión de cada punto.
 * Devuelve lo que pasa (verde, ámbar o rojo) y la visita.
 */
export async function checkIn(ctx: ExecContext, actor: VisitActor, input: CheckInInput, now = new Date()): Promise<Outcome & { visitId: string }> {
  if (!input.consent) throw new ValidationError({ consent: "El visitante debe aceptar el aviso de privacidad" });
  if (input.signature && !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(input.signature)) throw new ValidationError({ signature: "Firma inválida" });
  if (input.signature && input.signature.length > 400_000) throw new ValidationError({ signature: "La firma es demasiado grande" });
  let visitId = input.visitId ?? null;
  // Visita sin cita: se crea con el origen WALK_IN (siempre pide autorización, salvo permiso vigente)
  if (!visitId) {
    if (!input.walkIn) throw new ValidationError({ visitId: "Elige la visita agendada o registra una sin cita" });
    if (normDoc(input.docNumber).length < 3) throw new ValidationError({ docNumber: "Escribe el número de documento" });
    const site = await ctx.db.visitSite.findFirst({ where: { id: input.walkIn.siteId, active: true } });
    if (!site || !canOperate(actor, site)) throw new ValidationError({ siteId: "No registras ingresos en esa sede" });
    const t = new Date(now);
    // Si el documento ya tiene perfil, recepción no vuelve a escribir los nombres
    const known = await ctx.db.visitor.findFirst({ where: { docType: DOC_TYPES.includes(input.docType as never) ? input.docType : "CC", docNumber: normDoc(input.docNumber) } });
    const data = await validateSchedule(ctx, { ...actor, reception: true }, {
      siteId: site.id, departmentId: input.walkIn.departmentId, hostId: input.walkIn.hostId, reason: input.walkIn.reason,
      firstName: known?.firstName ?? input.firstName, lastName: known?.lastName ?? input.lastName, docType: input.docType, docNumber: input.docNumber, company: input.company, plate: input.plate,
      date: coDay(t), time: t.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "America/Bogota" }), entryPolicy: "IMMEDIATE", hostPolicy: "IMMEDIATE",
    }, true);
    visitId = (await ctx.db.$transaction(async (raw) => {
      const tx = raw as unknown as Tx, code = await nextVisitCode(tx, ctx.orgId);
      // La misma persona no queda dos veces en la sede: se retoma su visita sin cita de hoy (la rechazada no cuenta)
      const open = (await tx.visit.findMany({ where: { organizationId: ctx.orgId, origin: "WALK_IN", siteId: data.siteId, docType: data.docType, docNumber: data.docNumber, exitAt: null, cancelledAt: null, noShowAt: null, scheduledAt: { gte: parseCo(`${coDay(now)}T00:00`)! } } }))
        .find((v) => !["DENIED", "REVOKED"].includes(approvalsOf(v).entry?.s ?? ""));
      if (open && open.hostId !== data.hostId) throw new ValidationError({ docNumber: `Esta persona ya tiene una visita abierta hoy (${open.code}): registra su salida o cancélala antes de crear otra` });
      if (open) return open;
      return tx.visit.create({ data: { ...data, organizationId: ctx.orgId, code, origin: "WALK_IN", createdById: actor.userId, events: [{ at: iso(now), by: actor.userId, t: "Visita sin cita registrada en recepción" }] } });
    })).id;
  }
  const out = await withVisit(ctx, actor, visitId, "VisitCheckIn", async (d, tx, site) => {
    if (!canOperate(actor, site)) throw new ValidationError({ siteId: "No registras ingresos en esta sede" });
    if (d.cancelledAt || d.noShowAt || d.exitAt) throw new ValidationError({ id: closedText(statusOf(d)) });
    const docType = DOC_TYPES.includes(input.docType as never) ? input.docType : "CC";
    // El documento leído debe ser el agendado: así nadie entra con la cita de otro
    if (d.docNumber && (d.docNumber !== normDoc(input.docNumber) || (d.docType && d.docType !== docType))) throw new ValidationError({ docNumber: "El documento no coincide con el de la visita agendada" });
    const visitor = await upsertVisitorTx(tx, d.organizationId, actor, { ...input, firstName: input.firstName || d.firstName, lastName: input.lastName || d.lastName });
    if (d.arrivedAt) {
      // Doble envío: no registra otra llegada, solo dice dónde va
      const e = evaluate(d, visitor, passed(d, "entry") ? "host" : "entry", { today: coDay(now) });
      return { level: e.ok || e.done ? "ok" : e.level === "bad" ? "bad" : "warn", title: "La llegada ya estaba registrada", detail: e.msg } as Outcome;
    }
    d.visitorId = visitor.id; d.docType = docType; d.docNumber = visitor.docNumber;
    d.firstName = visitor.firstName; d.lastName = visitor.lastName;
    if (visitor.company && !d.company) d.company = visitor.company;
    if (visitor.plate) d.plate = visitor.plate;
    d.arrivedAt = now;
    d.arrivalPoint = (input.point && site.points.includes(input.point) ? input.point : site.points[0]) ?? site.name;
    d.equipment = [...((d.equipment ?? []) as Equipment[]), ...cleanEquipment(input.equipment, actor, now)] as Prisma.JsonArray;
    d.evidence = { ...(d.evidence as Evidence), ...(input.signature ? { signature: input.signature } : {}), ...(input.docPhotoId ? { docPhotoId: input.docPhotoId } : {}), ...(input.photoId ? { photoId: input.photoId } : {}), consentAt: iso(now) } as Prisma.JsonObject;
    log(d, actor, `Llegada registrada en ${d.arrivalPoint}`, now);
    return advance(d, tx, site, visitor, actor, now, await deptName(tx, d.organizationId, d.departmentId));
  });
  return { ...out, visitId };
}

/** «Dejar pasar»: avanza la visita lo que permitan las reglas (o pide la confirmación que falte). */
export async function letPass(ctx: ExecContext, actor: VisitActor, id: string, now = new Date()) {
  return withVisit(ctx, actor, id, "VisitAdvanced", async (d, tx, site, visitor) => {
    if (!canOperate(actor, site)) throw new ValidationError({ id: "No operas esta sede" });
    if (!d.arrivedAt) throw new ValidationError({ id: "Primero registra la llegada" });
    return advance(d, tx, site, visitor, actor, now, await deptName(tx, d.organizationId, d.departmentId));
  });
}

/** Aprueba o rechaza la confirmación pedida para un punto. Rechazar exige motivo. */
export async function decide(ctx: ExecContext, actor: VisitActor, id: string, k: PointKey, approve: boolean, reason = "", now = new Date()) {
  return withVisit(ctx, actor, id, approve ? "VisitApproved" : "VisitDenied", async (d, tx, site) => {
    if (!canDecide(actor, d, site)) throw new ValidationError({ id: "No puedes autorizar esta visita" });
    if (d.exitAt || d.cancelledAt || d.noShowAt) throw new ValidationError({ id: closedText(statusOf(d)) });
    const ap = approvalsOf(d);
    const cur = ap[k];
    if (cur && cur.s !== "PENDING") {
      if ((cur.s === "APPROVED") === approve && cur.s !== "REVOKED") return approve ? "Ya estaba autorizada." : "Ya estaba rechazada.";
      throw new ValidationError({ id: "No hay una solicitud pendiente" });
    }
    if (passed(d, k)) return "Ese paso ya ocurrió.";
    const r = text(reason, 300);
    if (!approve && !r) throw new ValidationError({ reason: "Escribe el motivo del rechazo" });
    const next = { ...ap, [k]: { s: approve ? "APPROVED" : "DENIED", at: iso(now), by: actor.userId, ...(r ? { r } : {}) } } as Record<string, Approval>;
    // Autorizar una visita sin cita cubre los dos puntos
    if (approve && k === "entry" && d.origin === "WALK_IN" && !next.host && d.hostPolicy !== "DENY") next.host = { s: "APPROVED", at: iso(now), by: actor.userId, r: "Incluida al autorizar la visita sin cita" };
    d.approvals = next as Prisma.JsonObject;
    log(d, actor, `${approve ? "Autorizado" : "Rechazado"}: ${POINT_LABEL[k].toLowerCase()}${r ? ` · ${r}` : ""}`, now);
    d._notes.push({ to: await operatorsOf(tx, d.organizationId, site), title: `${fullName(d)}: ${approve ? "autorizado" : "no autorizado"}`, body: `${POINT_LABEL[k]}${r ? ` · ${r}` : ""}` });
    return approve ? "Autorización registrada. Recepción ya puede dejarlo pasar." : "Rechazo registrado. Se avisó a recepción.";
  });
}

/** Revoca una autorización para los pasos que aún no ocurren. */
export async function revoke(ctx: ExecContext, actor: VisitActor, id: string, k: PointKey, reason: string, now = new Date()) {
  return withVisit(ctx, actor, id, "VisitRevoked", async (d, tx, site) => {
    if (!canDecide(actor, d, site)) throw new ValidationError({ id: "No puedes revocar esta autorización" });
    if (d.exitAt || d.cancelledAt || d.noShowAt) throw new ValidationError({ id: closedText(statusOf(d)) });
    const r = text(reason, 300);
    if (!r) throw new ValidationError({ reason: "Escribe el motivo" });
    if (passed(d, k)) throw new ValidationError({ id: "Ese paso ya ocurrió: la revocación aplica a pasos futuros" });
    d.approvals = { ...approvalsOf(d), [k]: { s: "REVOKED", at: iso(now), by: actor.userId, r } } as Prisma.JsonObject;
    log(d, actor, `Autorización revocada: ${POINT_LABEL[k].toLowerCase()} · ${r}`, now);
    const inside = INSIDE.includes(statusOf(d));
    d._notes.push({ to: await operatorsOf(tx, d.organizationId, site), title: `Autorización revocada: ${fullName(d)}`, body: inside ? "Está dentro: impedir nuevos avances y acompañar la salida." : POINT_LABEL[k] });
    return "Autorización revocada.";
  });
}

export async function receive(ctx: ExecContext, actor: VisitActor, id: string, now = new Date()) {
  return withVisit(ctx, actor, id, "VisitReceived", async (d, tx, site) => {
    if (!canHost(actor, d)) throw new ValidationError({ id: "Solo el anfitrión, su suplente o la administración" });
    if (d.receivedAt) return "Ya estaba recibida.";
    if (!passed(d, "host")) throw new ValidationError({ id: "El visitante todavía no va hacia el anfitrión" });
    if (d.exitAt) throw new ValidationError({ id: "La salida ya está registrada" });
    d.receivedAt = now;
    log(d, actor, "El anfitrión confirmó que llegó", now);
    d._notes.push({ to: await operatorsOf(tx, d.organizationId, site), title: `${fullName(d)} fue recibido por el anfitrión` });
    return "Llegada al anfitrión confirmada.";
  });
}

export async function finish(ctx: ExecContext, actor: VisitActor, id: string, now = new Date()) {
  return withVisit(ctx, actor, id, "VisitFinished", async (d, tx, site) => {
    if (!canHost(actor, d)) throw new ValidationError({ id: "Solo el anfitrión, su suplente o la administración" });
    if (d.finishedAt) return "La atención ya estaba terminada.";
    if (d.exitAt || d.cancelledAt || d.noShowAt) throw new ValidationError({ id: closedText(statusOf(d)) });
    if (!d.receivedAt) throw new ValidationError({ id: "Primero confirma que llegó" });
    d.finishedAt = now;
    log(d, actor, "Atención terminada por el anfitrión", now);
    d._notes.push({ to: await operatorsOf(tx, d.organizationId, site), title: `${fullName(d)} terminó y va hacia la salida` });
    return "Atención terminada. Sigue dentro hasta que recepción registre la salida.";
  });
}

/** Salida: concilia equipos; una diferencia exige explicación y avisa a la administración. */
export async function registerExit(ctx: ExecContext, actor: VisitActor, id: string, outs: Record<string, number>, note: string, now = new Date()) {
  return withVisit(ctx, actor, id, "VisitExit", async (d, tx, site) => {
    if (!canOperate(actor, site)) throw new ValidationError({ id: "No registras salidas en esta sede" });
    if (d.exitAt) return "La salida ya estaba registrada.";
    if (!d.arrivedAt) throw new ValidationError({ id: "No hay llegada registrada" });
    const eq = ((d.equipment ?? []) as Equipment[]).map((e) => ({ ...e, out: Number.isFinite(Number(outs[e.id])) ? Math.max(0, Math.round(Number(outs[e.id]))) : e.qty }));
    const diff = eq.filter((e) => e.out !== e.qty).map((e) => `${e.desc} (entró ${e.qty}, sale ${e.out})`);
    const n = text(note, 500);
    if (diff.length && !n) throw new ValidationError({ note: "Hay diferencias en los equipos: escribe qué pasó" });
    d.equipment = eq as Prisma.JsonArray;
    d.exitAt = now; d.exitNote = n || null;
    log(d, actor, `Salida registrada${diff.length ? ` · Diferencia de equipos: ${diff.join("; ")} · ${n}` : ""}`, now);
    if (diff.length) d._notes.push({ to: [d.hostId, ...(await usersWith(tx, d.organizationId, "visits.manage"))], title: `Diferencia de equipos en la salida de ${fullName(d)}`, body: diff.join("; ") });
    d._notes.push({ to: [d.hostId], title: `${fullName(d)} salió de las instalaciones` });
    return "Salida registrada.";
  });
}

export async function addEquipment(ctx: ExecContext, actor: VisitActor, id: string, item: { desc: string; serial?: string; qty?: number }, now = new Date()) {
  return withVisit(ctx, actor, id, "VisitEquipment", async (d, _tx, site) => {
    if (!canOperate(actor, site)) throw new ValidationError({ id: "No operas esta sede" });
    if (d.exitAt) throw new ValidationError({ id: "La salida ya está registrada" });
    const [e] = cleanEquipment([item], actor, now);
    if (!e) throw new ValidationError({ desc: "Describe el equipo" });
    d.equipment = [...((d.equipment ?? []) as Equipment[]), e] as Prisma.JsonArray;
    log(d, actor, `Equipo registrado: ${e.desc} ×${e.qty}`, now);
    return "Equipo registrado.";
  });
}

export async function addNote(ctx: ExecContext, actor: VisitActor, id: string, t: string, now = new Date()) {
  return withVisit(ctx, actor, id, "VisitNote", async (d) => {
    const body = text(t, 500);
    if (!body) throw new ValidationError({ note: "Escribe la recomendación" });
    d.notes = [...((d.notes ?? []) as VisitEvent[]), { at: iso(now), by: actor.userId, t: body }] as Prisma.JsonArray;
    return "Recomendación agregada.";
  });
}

/** Evidencia de identidad (fotos, firma): la administración de Visitas y la recepción de la sede. El anfitrión no la ve. */
export async function canSeeEvidence(ctx: OrgContext, visitId: string) {
  const v = await ctx.db.visit.findFirst({ where: { id: visitId }, select: { site: { select: { operatorIds: true } } } });
  return !!v && operatesSite(await actorOf(ctx), v.site);
}

// ───────────── Perfiles de visitantes ─────────────

export type VisitorInput = { docType: string; docNumber: string; firstName: string; lastName: string; company?: string; phone?: string; email?: string; eps?: string; arl?: string; plate?: string; relation?: string };

export async function saveVisitor(ctx: ExecContext, actor: VisitActor, input: VisitorInput, id?: string) {
  if (!actor.reception && !actor.manage) throw new ValidationError({ permission: "No administras perfiles de visitantes" });
  const docType = DOC_TYPES.includes(input.docType as never) ? input.docType : "CC";
  const docNumber = normDoc(input.docNumber);
  const firstName = text(input.firstName, 80), lastName = text(input.lastName, 80);
  if (docNumber.length < 3) throw new ValidationError({ docNumber: "Escribe el número de documento" });
  if (!firstName || !lastName) throw new ValidationError({ firstName: "Escribe nombres y apellidos" });
  const data = {
    docType, docNumber, firstName, lastName, company: text(input.company, 120) || null, phone: text(input.phone, 40) || null, email: text(input.email, 120) || null,
    eps: text(input.eps, 80) || null, arl: text(input.arl, 80) || null, plate: normDoc(input.plate) || null, relation: RELATIONS.includes(input.relation as never) ? input.relation! : "Visitante",
  };
  const twin = await ctx.db.visitor.findFirst({ where: { docType, docNumber, ...(id ? { id: { not: id } } : {}) } });
  if (twin) throw new ValidationError({ docNumber: `Ya existe un perfil con ese documento: ${twin.firstName} ${twin.lastName}` });
  const rec = id ? await ctx.db.visitor.update({ where: { id }, data }) : await ctx.db.visitor.create({ data: { ...data, organizationId: ctx.orgId, createdById: actor.userId } });
  await audit(ctx, id ? "VisitorUpdated" : "VisitorCreated", "visitor", rec.id, {});
  return rec;
}

/** Cambia el estado de seguridad (activo, restringido, bloqueado) con motivo e historial. Solo administración. */
export async function setVisitorStatus(ctx: ExecContext, actor: VisitActor, id: string, status: string, reason: string, now = new Date()) {
  if (!actor.manage) throw new ValidationError({ permission: "Solo la administración de Visitas cambia el estado de seguridad" });
  if (!(status in VISITOR_STATUS)) throw new ValidationError({ status: "Estado inválido" });
  const r = text(reason, 300);
  if (!r) throw new ValidationError({ reason: "Escribe el motivo" });
  const v = await ctx.db.visitor.findUniqueOrThrow({ where: { id } });
  if (v.status === status) return v;
  const hist = [...((v.statusHistory ?? []) as object[]), { status, from: v.status, reason: r, by: actor.userId, at: iso(now) }];
  const rec = await ctx.db.visitor.update({ where: { id }, data: { status, statusHistory: hist } });
  await audit(ctx, "VisitorStatusChanged", "visitor", id, { from: v.status, to: status });
  return rec;
}

export async function addPermit(ctx: ExecContext, actor: VisitActor, id: string, p: { siteId: string; departmentId?: string | null; validTo: string; reason: string }, now = new Date()) {
  if (!actor.manage) throw new ValidationError({ permission: "Solo la administración de Visitas da permisos de ingreso sin cita" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.validTo) || p.validTo < coDay(now)) throw new ValidationError({ validTo: "Elige hasta cuándo vale (hoy o después)" });
  const r = text(p.reason, 200);
  if (!r) throw new ValidationError({ reason: "Escribe el motivo del permiso" });
  if (!(await ctx.db.visitSite.findFirst({ where: { id: p.siteId } }))) throw new ValidationError({ siteId: "Elige la sede" });
  return ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Visitor" WHERE "id" = ${id} AND "organizationId" = ${ctx.orgId} FOR UPDATE`;
    const v = await tx.visitor.findFirstOrThrow({ where: { id, organizationId: ctx.orgId } });
    const permit: Permit = { id: randomUUID(), siteId: p.siteId, departmentId: p.departmentId || null, validTo: p.validTo, reason: r, by: actor.userId, at: iso(now) };
    return tx.visitor.update({ where: { id }, data: { permits: [...((v.permits ?? []) as Permit[]), permit] as Prisma.JsonArray } });
  });
}

export async function revokePermit(ctx: ExecContext, actor: VisitActor, id: string, permitId: string, now = new Date()) {
  if (!actor.manage) throw new ValidationError({ permission: "Solo la administración de Visitas" });
  return ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Visitor" WHERE "id" = ${id} AND "organizationId" = ${ctx.orgId} FOR UPDATE`;
    const v = await tx.visitor.findFirstOrThrow({ where: { id, organizationId: ctx.orgId } });
    const permits = ((v.permits ?? []) as Permit[]).map((p) => (p.id === permitId && !p.revokedAt ? { ...p, revokedAt: iso(now), revokedBy: actor.userId } : p));
    return tx.visitor.update({ where: { id }, data: { permits: permits as Prisma.JsonArray } });
  });
}

// ───────────── Sedes ─────────────

export async function saveSite(ctx: ExecContext, actor: VisitActor, input: { name: string; address?: string; points: string[]; operatorIds: string[]; capacity?: number | null; active?: boolean }, id?: string) {
  if (!actor.manage) throw new ValidationError({ permission: "Solo la administración de Visitas configura sedes" });
  const name = text(input.name, 120);
  if (!name) throw new ValidationError({ name: "Escribe el nombre de la sede" });
  const points = [...new Set(input.points.map((p) => text(p, 80)).filter(Boolean))].slice(0, 20);
  if (!points.length) throw new ValidationError({ points: "Escribe al menos un punto de control (p. ej. Portería)" });
  const members = await ctx.db.membership.findMany({ where: { userId: { in: input.operatorIds } }, select: { userId: true } });
  const operatorIds = members.map((m) => m.userId);
  const capacity = input.capacity == null || Number.isNaN(Number(input.capacity)) ? null : Math.max(1, Math.round(Number(input.capacity)));
  const data = { name, address: text(input.address, 200) || null, points, operatorIds, capacity, active: input.active ?? true };
  const rec = id ? await ctx.db.visitSite.update({ where: { id }, data }) : await ctx.db.visitSite.create({ data: { ...data, organizationId: ctx.orgId } });
  await audit(ctx, id ? "VisitSiteUpdated" : "VisitSiteCreated", "visit_site", rec.id, {});
  return rec;
}

/** Busca visitas de hoy (o futuras sin llegada) por documento o nombre, en las sedes que opera el usuario. */
export async function findForCheckIn(ctx: ExecContext, actor: VisitActor, q: string, now = new Date()) {
  const sites = (await ctx.db.visitSite.findMany({ where: { active: true } })).filter((s) => operatesSite(actor, s));
  const doc = normDoc(q), words = text(q, 80);
  if (!sites.length || (!doc && !words)) return [];
  const today = coDay(now);
  return ctx.db.visit.findMany({
    where: {
      siteId: { in: sites.map((s) => s.id) }, arrivedAt: null, cancelledAt: null, noShowAt: null,
      scheduledAt: { gte: parseCo(`${today}T00:00`)!, lt: new Date(parseCo(`${today}T00:00`)!.getTime() + 86_400_000) },
      OR: [{ docNumber: doc || "__" }, { firstName: { contains: words, mode: "insensitive" } }, { lastName: { contains: words, mode: "insensitive" } }, { code: { equals: words.toUpperCase() } }],
    },
    orderBy: { scheduledAt: "asc" }, take: 20,
  });
}

/** Personas con acceso a la empresa (para elegir anfitrión y operadores). */
export async function people(ctx: ExecContext) {
  const ms = await ctx.db.membership.findMany({ where: { status: "ACTIVE" }, select: { userId: true, departmentId: true, user: { select: { name: true } } }, orderBy: { user: { name: "asc" } } });
  return ms.map((m) => ({ id: m.userId, name: m.user.name, departmentId: m.departmentId }));
}

