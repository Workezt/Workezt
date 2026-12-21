import { randomBytes } from "node:crypto";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import type { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/core/prisma";
import { nextNumber, tenantDb } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { addActivity, notify } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { isOrgBlocked } from "@/lib/core/org-status";

/**
 * Soporte al cliente.
 *  - Equipos con tiempos de resolución (SLA) por prioridad.
 *  - Tickets con etapa, prioridad, responsable, canal y fecha límite; vencidos resaltados.
 *  - Conversación con el cliente y notas internas; primera respuesta medida.
 *  - Portal público: el cliente abre tickets con el formulario de la empresa, los sigue con un enlace
 *    privado (sin cuenta), responde y califica la atención al cerrarse.
 *  - Un ticket web no se vincula solo a un cliente porque el correo coincida (cualquiera puede escribir
 *    cualquier correo): queda como sugerencia y el agente confirma con un clic.
 *  - Correo: la plataforma aún no tiene un servicio de envío de correos. El cliente sigue su ticket con
 *    el enlace privado; el agente se lo comparte por WhatsApp o desde su propio correo (enlace mailto).
 */

export const PRIORITIES = [
  { id: 0, label: "Baja", tone: "slate" },
  { id: 1, label: "Media", tone: "blue" },
  { id: 2, label: "Alta", tone: "amber" },
  { id: 3, label: "Urgente", tone: "rose" },
] as const;
export const PRIORITY_LABEL: Record<number, string> = Object.fromEntries(PRIORITIES.map((p) => [p.id, p.label]));
export const PRIORITY_TONE: Record<number, string> = Object.fromEntries(PRIORITIES.map((p) => [p.id, p.tone]));

export const STAGES = [
  { id: "new", label: "Nuevo", tone: "violet" },
  { id: "in_progress", label: "En proceso", tone: "blue" },
  { id: "waiting", label: "Esperando al cliente", tone: "amber" },
  { id: "solved", label: "Resuelto", tone: "emerald" },
  { id: "cancelled", label: "Cancelado", tone: "slate" },
] as const;
export const STAGE_LABEL: Record<string, string> = Object.fromEntries(STAGES.map((s) => [s.id, s.label]));
export const STAGE_TONE: Record<string, string> = Object.fromEntries(STAGES.map((s) => [s.id, s.tone]));
export const OPEN_STAGES = ["new", "in_progress", "waiting"];

export const CHANNELS: Record<string, string> = { web: "Formulario web", email: "Correo", phone: "Teléfono", whatsapp: "WhatsApp", internal: "Interno" };

const HOUR = 3_600_000;
const DEFAULT_SLA: Record<string, number> = { "0": 72, "1": 48, "2": 24, "3": 8 };
const DEFAULT_FIRST: Record<string, number> = { "0": 24, "1": 8, "2": 4, "3": 1 };
export const ASSIGN_MODES: Record<string, string> = { none: "Manual", round_robin: "En turno (uno a uno)", balanced: "Al que tenga menos tickets abiertos" };
const emailOk = (v: string) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

export function slaOf(team: { slaHours: unknown }, priority: number) {
  const map = { ...DEFAULT_SLA, ...((team.slaHours ?? {}) as Record<string, number>) };
  const h = Number(map[String(priority)]);
  return Number.isFinite(h) && h > 0 ? h : DEFAULT_SLA["1"];
}

export function firstResponseOf(team: { firstResponseHours: unknown }, priority: number) {
  const map = { ...DEFAULT_FIRST, ...((team.firstResponseHours ?? {}) as Record<string, number>) };
  const h = Number(map[String(priority)]);
  return Number.isFinite(h) && h > 0 ? h : DEFAULT_FIRST["1"];
}

/** ¿Venció la primera respuesta? (respondida tarde o sin responder con la fecha pasada) */
export const firstResponseFailed = (t: { firstResponseDeadline: Date | null; firstResponseAt: Date | null; stage: string }, now = new Date()) =>
  !!t.firstResponseDeadline && (t.firstResponseAt ? t.firstResponseAt > t.firstResponseDeadline : OPEN_STAGES.includes(t.stage) && now > t.firstResponseDeadline);

/** ¿Venció el SLA? (cerrado tarde o abierto con la fecha pasada) */
export const slaFailed = (t: { slaDeadline: Date | null; closedAt: Date | null; stage: string }, now = new Date()) =>
  !!t.slaDeadline && (t.closedAt ? t.closedAt > t.slaDeadline : OPEN_STAGES.includes(t.stage) && now > t.slaDeadline);

// ───────────────────────────── Alcance (solo mis tickets) ─────────────────────────────

/** Rol con «Solo tickets asignados o de mis equipos» (scope:own:helpdesk). */
export const helpdeskOwnScope = (ctx: Pick<OrgContext, "restricted">) => ctx.restricted("scope:own:helpdesk");

/** Filtro de tickets visibles: todos, o los asignados a la persona y los de los equipos donde es agente. */
export function ticketScope(ctx: Pick<OrgContext, "restricted" | "user">) {
  if (!helpdeskOwnScope(ctx)) return {};
  return { OR: [{ assigneeId: ctx.user.id }, { team: { memberIds: { has: ctx.user.id } } }] };
}

/** ¿Puede ver (y gestionar) este ticket según el alcance de su rol? */
export async function canSeeTicket(ctx: OrgContext, ticketId: string) {
  return !!(await ctx.db.helpdeskTicket.findFirst({ where: { id: ticketId, ...ticketScope(ctx) }, select: { id: true } }));
}

/** Igual que canSeeTicket, pero corta la acción si no lo ve (el ticket «no existe» para esa persona). */
export async function assertTicketVisible(ctx: OrgContext, ticketId: string) {
  if (!(await canSeeTicket(ctx, ticketId))) throw new ValidationError({ id: "Ticket no encontrado" });
}

export async function ensureHelpdesk(ctx: ExecContext) {
  if (await ctx.db.helpdeskTeam.count()) return;
  await ctx.db.helpdeskTeam.create({ data: { organizationId: ctx.orgId, name: "Atención al cliente", description: "Equipo principal de soporte" } });
}

export async function saveTeam(ctx: ExecContext, d: { id?: string; name: string; description?: string; sla: Record<string, string | number>; firstResponse?: Record<string, string | number>; publicForm: boolean; assignMode?: string; memberIds?: string[] }) {
  const name = d.name.trim();
  if (!name) throw new ValidationError({ name: "Escribe el nombre del equipo" });
  const slaHours: Record<string, number> = {};
  for (const p of PRIORITIES) {
    const h = Number(d.sla[String(p.id)]);
    if (!Number.isFinite(h) || h <= 0 || h > 24 * 90) throw new ValidationError({ sla: `Horas inválidas para prioridad ${p.label}` });
    slaHours[String(p.id)] = h;
  }
  const firstResponseHours: Record<string, number> = {};
  for (const p of PRIORITIES) {
    const raw = d.firstResponse?.[String(p.id)];
    const h = raw === undefined || raw === "" ? DEFAULT_FIRST[String(p.id)] : Number(raw);
    if (!Number.isFinite(h) || h <= 0 || h > slaHours[String(p.id)]) throw new ValidationError({ firstResponse: `La primera respuesta (${p.label}) debe ser mayor que cero y no superar el tiempo de resolución` });
    firstResponseHours[String(p.id)] = h;
  }
  const assignMode = d.assignMode && d.assignMode in ASSIGN_MODES ? d.assignMode : "none";
  const members = d.memberIds?.length ? (await ctx.db.membership.findMany({ where: { userId: { in: d.memberIds }, status: "ACTIVE" }, select: { userId: true } })).map((m) => m.userId) : [];
  if (assignMode !== "none" && !members.length) throw new ValidationError({ memberIds: "Elige los agentes que reciben la asignación automática" });
  const data = { name, description: d.description?.trim() ?? "", slaHours, firstResponseHours, publicForm: d.publicForm, assignMode, memberIds: members };
  if (d.id) return ctx.db.helpdeskTeam.update({ where: { id: d.id }, data });
  return ctx.db.helpdeskTeam.create({ data: { organizationId: ctx.orgId, ...data } });
}

/** Usuarios activos de la organización (posibles responsables). */
export async function agents(ctx: ExecContext) {
  const m = await ctx.db.membership.findMany({ where: { status: "ACTIVE" }, include: { user: { select: { id: true, name: true } } } });
  return m.map((x) => x.user).sort((a, b) => a.name.localeCompare(b.name));
}

type NewTicket = {
  teamId?: string; subject: string; description?: string; customerId?: string; contactName?: string; contactEmail?: string;
  /** Cliente que podría ser (correo coincidente, sin verificar): el agente lo confirma */
  suggestedCustomerId?: string;
  salesOrderId?: string; invoiceId?: string;
  contactPhone?: string; priority?: number; channel?: string; assigneeId?: string; category?: string; tags?: string[];
};

export const cleanTags = (tags: string[]) => [...new Set(tags.map((t) => t.trim().toLowerCase().slice(0, 30)).filter(Boolean))].slice(0, 10);

/** Asignación automática del equipo: en turno o al agente con menos tickets abiertos. */
export async function autoAssignee(ctx: ExecContext, team: { id: string; assignMode: string; memberIds: string[]; assignCursor: number }) {
  if (team.assignMode === "none" || !team.memberIds.length) return null;
  const active = (await ctx.db.membership.findMany({ where: { userId: { in: team.memberIds }, status: "ACTIVE" }, select: { userId: true } })).map((m) => m.userId);
  const members = team.memberIds.filter((id) => active.includes(id));
  if (!members.length) return null;
  if (team.assignMode === "balanced") {
    const load = await ctx.db.helpdeskTicket.groupBy({ by: ["assigneeId"], where: { assigneeId: { in: members }, stage: { in: OPEN_STAGES } }, _count: true });
    const count = new Map(load.map((l) => [l.assigneeId, l._count]));
    return [...members].sort((a, b) => (count.get(a) ?? 0) - (count.get(b) ?? 0) || members.indexOf(a) - members.indexOf(b))[0];
  }
  // En turno: el cursor se toma y avanza en una sola instrucción (dos tickets a la vez no caen en el mismo agente).
  // Se reparte entre los agentes activos; el cursor da la vuelta cada millón para no crecer sin fin.
  const rows = await ctx.db.$queryRaw<{ cursor: number }[]>`UPDATE "HelpdeskTeam" SET "assignCursor" = ("assignCursor" + 1) % 1000000 WHERE "id" = ${team.id} AND "organizationId" = ${ctx.orgId} RETURNING "assignCursor" AS "cursor"`;
  if (!rows.length) return null;
  const taken = (Number(rows[0].cursor) + 999_999) % 1_000_000;
  return members[taken % members.length];
}

export async function helpdeskSettings(ctx: ExecContext) {
  return (await ctx.db.helpdeskSettings.findUnique({ where: { organizationId: ctx.orgId } })) ?? { categories: ["Consulta", "Problema técnico", "Garantía", "Facturación", "Reclamo", "Solicitud"], askRating: true };
}

export async function saveHelpdeskSettings(ctx: ExecContext, d: { categories: string[]; askRating: boolean }) {
  const categories = [...new Set(d.categories.map((c) => c.trim().slice(0, 50)).filter(Boolean))].slice(0, 40);
  return ctx.db.helpdeskSettings.upsert({ where: { organizationId: ctx.orgId }, create: { organizationId: ctx.orgId, categories, askRating: d.askRating }, update: { categories, askRating: d.askRating } });
}

/** Respuestas rápidas */
export async function saveCanned(ctx: ExecContext, d: { id?: string; name: string; body: string; teamId?: string }) {
  const name = d.name.trim().slice(0, 80), body = d.body.trim().slice(0, 5000);
  if (!name) throw new ValidationError({ name: "Escribe el nombre de la respuesta" });
  if (!body) throw new ValidationError({ body: "Escribe el texto" });
  if (d.teamId && !(await ctx.db.helpdeskTeam.findUnique({ where: { id: d.teamId }, select: { id: true } }))) throw new ValidationError({ teamId: "Equipo no encontrado" });
  const data = { name, body, teamId: d.teamId || null };
  return d.id ? ctx.db.helpdeskCanned.update({ where: { id: d.id }, data }) : ctx.db.helpdeskCanned.create({ data: { organizationId: ctx.orgId, ...data } });
}

/** Reemplaza las variables de una respuesta rápida. */
export const fillCanned = (body: string, v: { cliente: string; ticket: string; asunto: string; agente: string; enlace: string }) =>
  body.replace(/\{(cliente|ticket|asunto|agente|enlace)\}/g, (_, k: keyof typeof v) => v[k] ?? "");

export async function createTicket(ctx: ExecContext, d: NewTicket) {
  const subject = d.subject.trim().slice(0, 200);
  if (!subject) throw new ValidationError({ subject: "Escribe el asunto" });
  const priority = Number(d.priority ?? 1);
  if (!PRIORITIES.some((p) => p.id === priority)) throw new ValidationError({ priority: "Prioridad inválida" });
  const channel = d.channel && d.channel in CHANNELS ? d.channel : "internal";
  const team = d.teamId ? await ctx.db.helpdeskTeam.findUnique({ where: { id: d.teamId } }) : await ctx.db.helpdeskTeam.findFirst({ where: { active: true }, orderBy: { createdAt: "asc" } });
  if (!team || !team.active) throw new ValidationError({ teamId: "Elige un equipo de soporte activo" });
  let { contactName = "", contactEmail = "", contactPhone = "" } = d;
  if (d.customerId) {
    const c = await ctx.db.customer.findUnique({ where: { id: d.customerId } });
    if (!c) throw new ValidationError({ customerId: "Cliente no encontrado" });
    contactName ||= c.name; contactEmail ||= c.email ?? ""; contactPhone ||= c.phone ?? "";
  }
  contactEmail = contactEmail.trim().toLowerCase();
  if (!emailOk(contactEmail)) throw new ValidationError({ contactEmail: "Correo inválido" });
  if (d.assigneeId && !(await ctx.db.membership.findFirst({ where: { userId: d.assigneeId, status: "ACTIVE" } }))) throw new ValidationError({ assigneeId: "El responsable no pertenece a la organización" });
  const assigneeId = d.assigneeId || (await autoAssignee(ctx, team));
  const now = new Date();
  const t = await ctx.db.helpdeskTicket.create({
    data: {
      // Enlace del portal del cliente: aleatorio de verdad (el cuid() del esquema es predecible)
      accessToken: randomBytes(18).toString("base64url"),
      organizationId: ctx.orgId, number: await nextNumber(ctx.db, ctx.orgId, "TK"), createdAt: now, teamId: team.id, subject, description: (d.description ?? "").trim().slice(0, 10_000),
      customerId: d.customerId || null, suggestedCustomerId: d.customerId ? null : d.suggestedCustomerId || null,
      ...(await resolveDocs(ctx, { salesOrder: d.salesOrderId, invoice: d.invoiceId })),
      contactName: contactName.trim().slice(0, 120), contactEmail, contactPhone: contactPhone.trim().slice(0, 40),
      priority, channel, assigneeId: assigneeId || null, slaDeadline: new Date(now.getTime() + slaOf(team, priority) * HOUR), createdById: ctx.actorId,
      firstResponseDeadline: new Date(now.getTime() + firstResponseOf(team, priority) * HOUR), category: (d.category ?? "").trim().slice(0, 50), tags: cleanTags(d.tags ?? []),
    },
  });
  if (t.assigneeId && t.assigneeId !== ctx.actorId) await notify(ctx, [t.assigneeId], { title: `Ticket asignado: ${t.number}`, body: subject, link: `/helpdesk/tickets/${t.id}` });
  if (t.customerId) await addActivity(ctx, "customer", t.customerId, `Ticket de soporte ${t.number}: ${subject}`);
  await emitEvent(ctx, "TicketCreated", "helpdesk_ticket", t.id, { number: t.number, priority, channel });
  return t;
}

export async function updateTicket(ctx: ExecContext, id: string, d: { stage?: string; priority?: number; assigneeId?: string | null; teamId?: string; category?: string; tags?: string[] }) {
  const t = await ctx.db.helpdeskTicket.findUniqueOrThrow({ where: { id }, include: { team: true } });
  const data: Record<string, unknown> = {};
  let reopened = false;
  if (d.stage !== undefined && d.stage !== t.stage) {
    if (!STAGES.some((s) => s.id === d.stage)) throw new ValidationError({ stage: "Etapa inválida" });
    data.stage = d.stage;
    // Pasar entre etapas cerradas (resuelto → cancelado) conserva la hora de cierre: el cumplimiento de ANS no cambia
    data.closedAt = OPEN_STAGES.includes(d.stage) ? null : t.closedAt && !OPEN_STAGES.includes(t.stage) ? t.closedAt : new Date();
    // Reabrir un ticket cerrado: el SLA corre de nuevo desde hoy y el cliente puede volver a calificar
    if (OPEN_STAGES.includes(d.stage) && !OPEN_STAGES.includes(t.stage)) { reopened = true; Object.assign(data, reopenData(t.team, t.priority)); }
  }
  let team = t.team;
  if (d.teamId && d.teamId !== t.teamId) {
    const nt = await ctx.db.helpdeskTeam.findUnique({ where: { id: d.teamId } });
    if (!nt || !nt.active) throw new ValidationError({ teamId: "Equipo no encontrado" });
    team = nt;
    data.teamId = nt.id;
  }
  const priority = d.priority ?? t.priority;
  if (!PRIORITIES.some((p) => p.id === priority)) throw new ValidationError({ priority: "Prioridad inválida" });
  if (priority !== t.priority || data.teamId) {
    data.priority = priority;
    // El SLA se cuenta desde la creación o desde la última reapertura
    const from = reopened ? new Date() : t.reopenedAt ?? t.createdAt;
    data.slaDeadline = new Date(from.getTime() + slaOf(team, priority) * HOUR);
    if (!reopened) data.firstResponseDeadline = new Date(t.createdAt.getTime() + firstResponseOf(team, priority) * HOUR);
  }
  if (d.category !== undefined && d.category.trim() !== t.category) data.category = d.category.trim().slice(0, 50);
  if (d.tags !== undefined) { const tags = cleanTags(d.tags); if (JSON.stringify(tags) !== JSON.stringify(t.tags)) data.tags = tags; }
  if (d.assigneeId !== undefined && (d.assigneeId || null) !== t.assigneeId) {
    if (d.assigneeId && !(await ctx.db.membership.findFirst({ where: { userId: d.assigneeId, status: "ACTIVE" } }))) throw new ValidationError({ assigneeId: "El responsable no pertenece a la organización" });
    data.assigneeId = d.assigneeId || null;
  }
  if (!Object.keys(data).length) return t;
  const u = await ctx.db.helpdeskTicket.update({ where: { id }, data });
  if (data.assigneeId && data.assigneeId !== ctx.actorId) await notify(ctx, [data.assigneeId as string], { title: `Ticket asignado: ${t.number}`, body: t.subject, link: `/helpdesk/tickets/${t.id}` });
  if (data.stage) {
    await ctx.db.helpdeskMessage.create({ data: { organizationId: ctx.orgId, ticketId: id, authorId: ctx.actorId, authorName: "Sistema", body: `Etapa: ${STAGE_LABEL[t.stage]} → ${STAGE_LABEL[data.stage as string]}`, internal: true } });
    await emitEvent(ctx, data.stage === "solved" ? "TicketSolved" : "TicketStageChanged", "helpdesk_ticket", id, { number: t.number, stage: data.stage });
  }
  return u;
}

/** Campos al reabrir un ticket resuelto o cancelado: SLA desde ahora y calificación limpia (puede calificar otra vez). */
function reopenData(team: { slaHours: unknown }, priority: number, now = new Date()) {
  return { closedAt: null, reopenedAt: now, slaDeadline: new Date(now.getTime() + slaOf(team, priority) * HOUR), rating: null, ratingComment: "", ratedAt: null };
}

/** Resuelve un pedido o factura (por id o por número) de la empresa. "" = quitar el vínculo; undefined = no cambia. */
async function resolveDocs(ctx: ExecContext, d: { salesOrder?: string; invoice?: string }) {
  const out: { salesOrderId?: string | null; invoiceId?: string | null } = {};
  const v = (x?: string) => (x === undefined ? undefined : x.trim());
  const so = v(d.salesOrder), inv = v(d.invoice);
  if (so !== undefined) {
    if (!so) out.salesOrderId = null;
    else {
      const r = await ctx.db.salesOrder.findFirst({ where: { OR: [{ id: so }, { number: { equals: so, mode: "insensitive" } }] }, select: { id: true } });
      if (!r) throw new ValidationError({ salesOrder: `No encontramos el pedido ${so}` });
      out.salesOrderId = r.id;
    }
  }
  if (inv !== undefined) {
    if (!inv) out.invoiceId = null;
    else {
      const r = await ctx.db.invoice.findFirst({ where: { OR: [{ id: inv }, { number: { equals: inv, mode: "insensitive" } }] }, select: { id: true } });
      if (!r) throw new ValidationError({ invoice: `No encontramos la factura ${inv}` });
      out.invoiceId = r.id;
    }
  }
  return out;
}

/** Vincula (o quita) el pedido de venta y la factura relacionados con el ticket. */
export async function linkTicketDocs(ctx: ExecContext, ticketId: string, d: { salesOrder?: string; invoice?: string }) {
  await ctx.db.helpdeskTicket.findUniqueOrThrow({ where: { id: ticketId }, select: { id: true } });
  const data = await resolveDocs(ctx, d);
  if (!Object.keys(data).length) return;
  await ctx.db.helpdeskTicket.update({ where: { id: ticketId }, data });
}

/**
 * El agente confirma que el ticket es del cliente sugerido (correo coincidente): se vincula y recién ahí
 * queda la actividad en el cliente. `accept=false` descarta la sugerencia.
 */
export async function confirmSuggestedCustomer(ctx: ExecContext, ticketId: string, accept: boolean) {
  const t = await ctx.db.helpdeskTicket.findUniqueOrThrow({ where: { id: ticketId } });
  if (!t.suggestedCustomerId) throw new ValidationError({ customerId: "Este ticket no tiene un cliente sugerido" });
  if (!accept) { await ctx.db.helpdeskTicket.update({ where: { id: ticketId }, data: { suggestedCustomerId: null } }); return null; }
  const c = await ctx.db.customer.findUnique({ where: { id: t.suggestedCustomerId }, select: { id: true, name: true } });
  if (!c) { await ctx.db.helpdeskTicket.update({ where: { id: ticketId }, data: { suggestedCustomerId: null } }); throw new ValidationError({ customerId: "El cliente sugerido ya no existe" }); }
  const done = await ctx.db.helpdeskTicket.updateMany({ where: { id: ticketId, suggestedCustomerId: c.id }, data: { customerId: c.id, suggestedCustomerId: null } });
  if (done.count !== 1) throw new ValidationError({ customerId: "Otra persona ya cambió el cliente de este ticket" });
  await addActivity(ctx, "customer", c.id, `Ticket de soporte ${t.number}: ${t.subject}`);
  return c;
}

export async function addMessage(ctx: ExecContext, ticketId: string, body: string, internal: boolean, authorName: string) {
  const text = body.trim();
  if (!text) throw new ValidationError({ body: "Escribe el mensaje" });
  const t = await ctx.db.helpdeskTicket.findUniqueOrThrow({ where: { id: ticketId } });
  await ctx.db.helpdeskMessage.create({ data: { organizationId: ctx.orgId, ticketId, authorId: ctx.actorId, authorName, body: text.slice(0, 10_000), internal } });
  if (!internal) {
    await ctx.db.helpdeskTicket.update({
      where: { id: ticketId },
      data: { ...(t.firstResponseAt ? {} : { firstResponseAt: new Date() }), ...(t.stage === "new" ? { stage: "in_progress" } : {}) },
    });
  }
}

/** Indicadores del tablero. */
export async function helpdeskStats(ctx: ExecContext, scope: Prisma.HelpdeskTicketWhereInput = {}) {
  const now = new Date();
  const since = new Date(now.getTime() - 30 * 24 * HOUR);
  const sc = Object.keys(scope).length ? { AND: [scope] } : {};
  const [open, byStage, overdue, closed, rated, teams] = await Promise.all([
    ctx.db.helpdeskTicket.findMany({ where: { ...sc, stage: { in: OPEN_STAGES } }, select: { priority: true, assigneeId: true, teamId: true } }),
    ctx.db.helpdeskTicket.groupBy({ by: ["stage"], where: sc, _count: true }),
    ctx.db.helpdeskTicket.count({ where: { ...sc, stage: { in: OPEN_STAGES }, slaDeadline: { lt: now } } }),
    ctx.db.helpdeskTicket.findMany({ where: { ...sc, closedAt: { gte: since }, stage: "solved" }, select: { createdAt: true, closedAt: true, slaDeadline: true, firstResponseAt: true } }),
    ctx.db.helpdeskTicket.aggregate({ where: { ...sc, rating: { not: null } }, _avg: { rating: true }, _count: { rating: true } }),
    ctx.db.helpdeskTeam.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
  ]);
  const avgHours = closed.length ? closed.reduce((s, t) => s + (t.closedAt!.getTime() - t.createdAt.getTime()), 0) / closed.length / HOUR : 0;
  const onTime = closed.length ? closed.filter((t) => !t.slaDeadline || t.closedAt! <= t.slaDeadline).length / closed.length : 1;
  const responded = closed.filter((t) => t.firstResponseAt);
  const firstResponse = responded.length ? responded.reduce((s, t) => s + (t.firstResponseAt!.getTime() - t.createdAt.getTime()), 0) / responded.length / HOUR : 0;
  return {
    open: open.length, urgent: open.filter((t) => t.priority >= 2).length, unassigned: open.filter((t) => !t.assigneeId).length, overdue,
    byStage: Object.fromEntries(byStage.map((g) => [g.stage, g._count])) as Record<string, number>,
    solved30: closed.length, avgHours, onTime, firstResponse,
    rating: rated._avg.rating ?? null, ratings: rated._count.rating,
    teams: teams.map((t) => ({ ...t, open: open.filter((o) => o.teamId === t.id).length })),
  };
}

// ───────────────────────────── Portal público (sin sesión) ─────────────────────────────

async function publicOrg(slug: string) {
  const org = await prisma.organization.findUnique({ where: { slug }, select: { id: true, name: true, slug: true, status: true, branding: true } });
  if (!org || isOrgBlocked(org.status)) return null;
  const mod = await prisma.organizationModule.findFirst({ where: { organizationId: org.id, moduleKey: "helpdesk", enabled: true } });
  return mod ? org : null;
}

export async function publicSupport(slug: string) {
  const org = await publicOrg(slug);
  if (!org) return null;
  const teams = await prisma.helpdeskTeam.findMany({ where: { organizationId: org.id, active: true, publicForm: true }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  if (!teams.length) return null;
  const b = (org.branding ?? {}) as { logoUrl?: string; primaryColor?: string };
  return { org: { id: org.id, name: org.name, slug: org.slug, logoUrl: b.logoUrl, color: b.primaryColor }, teams };
}

// Freno por dirección IP (en memoria de cada servidor; el freno por correo y por empresa va en la base)
const IP_WINDOW = 10 * 60_000, IP_MAX = 5;
const ipHits = new Map<string, number[]>();
function ipThrottled(ip: string | undefined, now = Date.now()) {
  if (!ip) return false;
  const recent = (ipHits.get(ip) ?? []).filter((t) => now - t < IP_WINDOW);
  if (ipHits.size > 10_000) ipHits.clear();
  if (recent.length >= IP_MAX) { ipHits.set(ip, recent); return true; }
  ipHits.set(ip, [...recent, now]);
  return false;
}
/** Límites del portal público contra abuso. */
export const PUBLIC_LIMITS = { perEmailHour: 3, perOrgTenMinutes: 30, repliesPerHour: 10, maxLength: 10_000 };

export async function submitPublicTicket(slug: string, d: { teamId: string; name: string; email: string; phone?: string; subject: string; description: string; honeypot?: string; startedAt?: number; ip?: string }) {
  const s = await publicSupport(slug);
  if (!s) throw new ValidationError({ form: "El formulario de soporte no está disponible" });
  if (d.honeypot) throw new ValidationError({ form: "No se pudo enviar" });
  if (d.startedAt && Date.now() - d.startedAt < 2500) throw new ValidationError({ form: "Envío demasiado rápido; intenta de nuevo" });
  if (d.description.length > PUBLIC_LIMITS.maxLength) throw new ValidationError({ description: "La descripción es muy larga; resúmela o envíala en varias partes" });
  const name = d.name.trim(), email = d.email.trim().toLowerCase();
  if (!name) throw new ValidationError({ name: "Escribe tu nombre" });
  if (!email || !emailOk(email)) throw new ValidationError({ email: "Escribe un correo válido para responderte" });
  if (!d.description.trim()) throw new ValidationError({ description: "Cuéntanos qué pasó" });
  if (!s.teams.some((t) => t.id === d.teamId)) throw new ValidationError({ teamId: "Elige un tipo de solicitud" });
  // Límite simple: máximo 5 tickets abiertos por correo
  const openCount = await prisma.helpdeskTicket.count({ where: { organizationId: s.org.id, contactEmail: email, stage: { in: OPEN_STAGES } } });
  if (openCount >= 5) throw new ValidationError({ email: "Ya tienes varias solicitudes abiertas; te responderemos pronto" });
  const hourAgo = new Date(Date.now() - 3_600_000);
  const [lastHour, orgBurst] = await Promise.all([
    prisma.helpdeskTicket.count({ where: { organizationId: s.org.id, contactEmail: email, channel: "web", createdAt: { gte: hourAgo } } }),
    prisma.helpdeskTicket.count({ where: { organizationId: s.org.id, channel: "web", createdAt: { gte: new Date(Date.now() - 10 * 60_000) } } }),
  ]);
  if (lastHour >= PUBLIC_LIMITS.perEmailHour) throw new ValidationError({ email: "Ya recibimos varias solicitudes tuyas en la última hora; te responderemos pronto" });
  if (orgBurst >= PUBLIC_LIMITS.perOrgTenMinutes || ipThrottled(d.ip)) throw new ValidationError({ form: "Estamos recibiendo muchas solicitudes; intenta de nuevo en unos minutos" });
  const ctx: ExecContext = { orgId: s.org.id, db: tenantDb(s.org.id), actorId: null };
  // El correo del formulario no está verificado: el cliente con ese correo queda solo como sugerencia
  const customer = await ctx.db.customer.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true } });
  const t = await createTicket(ctx, {
    teamId: d.teamId, subject: d.subject.trim() || d.description.trim().slice(0, 80), description: d.description, suggestedCustomerId: customer?.id,
    contactName: name, contactEmail: email, contactPhone: d.phone ?? "", priority: 1, channel: "web",
  });
  // Avisar a quienes gestionan soporte
  const managers = await ctx.db.membership.findMany({ where: { status: "ACTIVE", role: { permissions: { hasSome: ["*", "helpdesk.*", "helpdesk.write", "helpdesk.manage"] } } }, select: { userId: true } }).catch(() => []);
  if (managers.length) await notify(ctx, managers.map((m) => m.userId), { title: `Nuevo ticket web ${t.number}`, body: t.subject, link: `/helpdesk/tickets/${t.id}` });
  return { number: t.number, token: t.accessToken };
}

export async function ticketByToken(token: string) {
  if (!token || token.length < 10 || token.length > 64) return null;
  const t = await prisma.helpdeskTicket.findUnique({
    where: { accessToken: token },
    include: { messages: { where: { internal: false }, orderBy: { createdAt: "asc" } }, team: { select: { name: true } } },
  });
  if (!t) return null;
  const [org, settings] = await Promise.all([
    prisma.organization.findUnique({ where: { id: t.organizationId }, select: { name: true, slug: true, branding: true, status: true } }),
    prisma.helpdeskSettings.findUnique({ where: { organizationId: t.organizationId }, select: { askRating: true } }),
  ]);
  // Empresa suspendida o cerrada: el enlace deja de funcionar
  if (!org || isOrgBlocked(org.status)) return null;
  return { ticket: t, org, askRating: settings?.askRating ?? true };
}

export async function customerReply(token: string, body: string) {
  const r = await ticketByToken(token);
  if (!r) throw new ValidationError({ token: "Ticket no encontrado" });
  const text = body.trim();
  if (!text) throw new ValidationError({ body: "Escribe tu mensaje" });
  if (text.length > PUBLIC_LIMITS.maxLength) throw new ValidationError({ body: "El mensaje es muy largo; envíalo en varias partes" });
  const t = r.ticket;
  if (t.stage === "cancelled") throw new ValidationError({ body: "Esta solicitud fue cancelada. Si necesitas ayuda, abre una nueva." });
  const recent = await prisma.helpdeskMessage.count({ where: { ticketId: t.id, fromCustomer: true, createdAt: { gte: new Date(Date.now() - 3_600_000) } } });
  if (recent >= PUBLIC_LIMITS.repliesPerHour) throw new ValidationError({ body: "Enviaste muchos mensajes seguidos; espera un momento a que te respondamos" });
  const ctx: ExecContext = { orgId: t.organizationId, db: tenantDb(t.organizationId), actorId: null };
  await ctx.db.helpdeskMessage.create({ data: { organizationId: t.organizationId, ticketId: t.id, authorName: t.contactName || "Cliente", body: text.slice(0, 10_000), fromCustomer: true } });
  // Si el cliente responde a un ticket en espera, vuelve a proceso. Si estaba resuelto, se reabre:
  // el SLA corre desde ahora y la calificación anterior se limpia para que pueda calificar de nuevo.
  if (t.stage === "waiting") await ctx.db.helpdeskTicket.update({ where: { id: t.id }, data: { stage: "in_progress" } });
  if (t.stage === "solved") {
    const team = await ctx.db.helpdeskTeam.findUniqueOrThrow({ where: { id: t.teamId }, select: { slaHours: true } });
    await ctx.db.helpdeskTicket.updateMany({ where: { id: t.id, stage: "solved" }, data: { stage: "in_progress", ...reopenData(team, t.priority) } });
    await ctx.db.helpdeskMessage.create({ data: { organizationId: t.organizationId, ticketId: t.id, authorName: "Sistema", body: "El cliente reabrió el ticket", internal: true } });
  }
  if (t.assigneeId) await notify(ctx, [t.assigneeId], { title: `Respuesta del cliente en ${t.number}`, body: text.slice(0, 140), link: `/helpdesk/tickets/${t.id}` });
}

export async function rateTicket(token: string, rating: number, comment: string) {
  const r = await ticketByToken(token);
  if (!r) throw new ValidationError({ token: "Ticket no encontrado" });
  if (r.ticket.stage !== "solved") throw new ValidationError({ rating: "Podrás calificar cuando el ticket esté resuelto" });
  if (!r.askRating) throw new ValidationError({ rating: "La calificación no está habilitada" });
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new ValidationError({ rating: "Califica de 1 a 5" });
  // Una sola calificación por ticket (aunque se envíe dos veces a la vez)
  const saved = await prisma.helpdeskTicket.updateMany({ where: { id: r.ticket.id, rating: null }, data: { rating, ratingComment: comment.trim().slice(0, 1000), ratedAt: new Date() } });
  if (saved.count !== 1) throw new ValidationError({ rating: "Ya calificaste esta atención. ¡Gracias!" });
}
