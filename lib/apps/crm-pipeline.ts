import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { addActivity } from "@/lib/core/notify";
import { applyStatus, getWorkflow, initialState } from "@/lib/core/workflow";
import { checkMember, normalizeTags, ValidationError } from "./crm";

/**
 * CRM: prospectos → oportunidades → ganadas/perdidas.
 * - Las etapas son las del workflow "opportunity" (Builder); aquí se les da probabilidad.
 * - Ganar o perder está disponible desde cualquier etapa abierta (como en Odoo) y perder pide motivo.
 * - Los prospectos (kind = LEAD) no entran al pipeline hasta convertirlos.
 */

const n = (v: unknown) => Number(v ?? 0);
const DAY = 86_400_000;

export const DEFAULT_PROBABILITY: Record<string, number> = { new: 10, qualified: 25, proposal: 50, negotiation: 75, won: 100, lost: 0 };
export const DEFAULT_LOST_REASONS = ["Precio muy alto", "Eligió a la competencia", "Sin presupuesto", "No respondió", "No era el momento", "No cumplimos el requisito", "Duplicado"];
export const DEFAULT_SOURCES = ["Sitio web", "Referido", "Llamada entrante", "Evento o feria", "Campaña", "Redes sociales", "WhatsApp", "Visita comercial", "Otro"];
export const PRIORITY_LABEL = ["Normal", "Buena", "Muy buena", "Excelente"];
export const CLOSED = ["won", "lost"];

export type CrmCfg = { stageProbability: Record<string, number>; lostReasons: string[]; sources: string[]; useLeads: boolean; autoAssign: boolean; assignUserIds: string[]; assignCursor: number; staleDays: number; winOnOrder: boolean };

export async function crmConfig(ctx: ExecContext): Promise<CrmCfg> {
  const c = await ctx.db.crmConfig.findUnique({ where: { organizationId: ctx.orgId } });
  return {
    stageProbability: { ...DEFAULT_PROBABILITY, ...((c?.stageProbability ?? {}) as Record<string, number>) },
    lostReasons: c?.lostReasons.length ? c.lostReasons : DEFAULT_LOST_REASONS,
    sources: c?.sources.length ? c.sources : DEFAULT_SOURCES,
    useLeads: c?.useLeads ?? true, autoAssign: c?.autoAssign ?? false, assignUserIds: c?.assignUserIds ?? [], assignCursor: c?.assignCursor ?? 0,
    staleDays: c?.staleDays ?? 14, winOnOrder: c?.winOnOrder ?? true,
  };
}

export async function saveCrmConfig(ctx: ExecContext, d: Partial<Omit<CrmCfg, "assignCursor">>) {
  const errors: Record<string, string> = {};
  const data: Record<string, unknown> = {};
  if (d.stageProbability) {
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(d.stageProbability)) {
      if (!Number.isInteger(v) || v < 0 || v > 100) errors[`p_${k}`] = "La probabilidad va de 0 a 100";
      clean[k] = v;
    }
    data.stageProbability = clean;
  }
  const list = (v: string[]) => [...new Set(v.map((x) => x.trim().slice(0, 60)).filter(Boolean))].slice(0, 30);
  if (d.lostReasons) { data.lostReasons = list(d.lostReasons); if (!(data.lostReasons as string[]).length) errors.lostReasons = "Deja al menos un motivo de pérdida"; }
  if (d.sources) data.sources = list(d.sources);
  if (d.useLeads !== undefined) data.useLeads = d.useLeads;
  if (d.autoAssign !== undefined) data.autoAssign = d.autoAssign;
  if (d.assignUserIds) {
    const members = await ctx.db.membership.findMany({ where: { userId: { in: d.assignUserIds }, status: "ACTIVE" }, select: { userId: true } });
    data.assignUserIds = members.map((m) => m.userId);
    if (d.autoAssign && !members.length) errors.assignUserIds = "Elige quién recibe los prospectos";
  }
  if (d.staleDays !== undefined) { if (!Number.isInteger(d.staleDays) || d.staleDays < 1 || d.staleDays > 365) errors.staleDays = "Días inválidos"; data.staleDays = d.staleDays; }
  if (d.winOnOrder !== undefined) data.winOnOrder = d.winOnOrder;
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return ctx.db.crmConfig.upsert({ where: { organizationId: ctx.orgId }, create: { organizationId: ctx.orgId, ...data }, update: data });
}

export const probabilityOf = (o: { probability: number | null; status: string }, cfg: Pick<CrmCfg, "stageProbability">) =>
  o.status === "won" ? 100 : o.status === "lost" ? 0 : o.probability ?? cfg.stageProbability[o.status] ?? 10;
export const weightedOf = (o: { amount: unknown; probability: number | null; status: string }, cfg: Pick<CrmCfg, "stageProbability">) => Math.round((n(o.amount) * probabilityOf(o, cfg)) / 100);

/** Siguiente responsable en turno (si la asignación automática está activa). */
export async function nextAssignee(ctx: ExecContext): Promise<string | null> {
  const cfg = await crmConfig(ctx);
  if (!cfg.autoAssign || !cfg.assignUserIds.length) return null;
  const users = cfg.assignUserIds;
  const pick = users[cfg.assignCursor % users.length];
  await ctx.db.crmConfig.update({ where: { organizationId: ctx.orgId }, data: { assignCursor: (cfg.assignCursor + 1) % users.length } });
  return pick;
}

// ───────────────────────────── Prospectos ─────────────────────────────

export type LeadInput = { title: string; contactName?: string; companyName?: string; email?: string; phone?: string; source?: string; description?: string; amount?: number; ownerId?: string | null; customerId?: string | null; tags?: string[]; priority?: number };

const cleanEmail = (v?: string) => (v ?? "").trim().toLowerCase();
const cleanPhone = (v?: string) => (v ?? "").replace(/[^\d+]/g, "");

function validateLead(d: LeadInput) {
  const errors: Record<string, string> = {};
  if ((d.title ?? "").trim().length < 2) errors.title = "Escribe un título (p. ej. «Cotización de tanques – Empresa X»)";
  if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim())) errors.email = "Correo inválido";
  if (!d.customerId && !d.contactName?.trim() && !d.companyName?.trim() && !d.email && !d.phone) errors.contactName = "Indica al menos un nombre, empresa, correo o teléfono";
  if (d.amount !== undefined && (!Number.isFinite(d.amount) || d.amount < 0)) errors.amount = "Valor inválido";
  if (d.priority !== undefined && ![0, 1, 2, 3].includes(d.priority)) errors.priority = "Prioridad inválida";
  if (Object.keys(errors).length) throw new ValidationError(errors);
}

/**
 * Posibles duplicados: prospectos u oportunidades abiertas y clientes (o sus contactos) con el mismo correo,
 * teléfono (últimos 7 dígitos, aunque esté escrito con espacios o guiones) o empresa.
 * Con `ownerId` (vendedor limitado a lo suyo) solo se comparan sus oportunidades y los clientes suyos o sin responsable.
 */
export async function findDuplicates(ctx: ExecContext, d: { email?: string; phone?: string; companyName?: string; excludeId?: string; ownerId?: string | null }) {
  const email = cleanEmail(d.email), phone = cleanPhone(d.phone).replace(/\D/g, ""), company = (d.companyName ?? "").trim();
  const tail = phone.length >= 7 ? phone.slice(-7) : "";
  const or: object[] = [];
  if (email) or.push({ email: { equals: email, mode: "insensitive" } });
  if (tail) or.push({ phone: { contains: tail } });
  if (company.length >= 3) or.push({ companyName: { equals: company, mode: "insensitive" } });
  if (!or.length) return { opportunities: [], customers: [] };
  const mineCustomers = d.ownerId ? { OR: [{ ownerId: d.ownerId }, { ownerId: null }] } : {};
  const samePhone = (v: string | null) => !!tail && (v ?? "").replace(/\D/g, "").endsWith(tail);
  const [opportunities, direct, byPhone, contacts] = await Promise.all([
    ctx.db.opportunity.findMany({ where: { OR: or, status: { notIn: CLOSED }, ...(d.ownerId ? { ownerId: d.ownerId } : {}), ...(d.excludeId ? { id: { not: d.excludeId } } : {}) }, select: { id: true, title: true, kind: true, status: true }, take: 5 }),
    email || company.length >= 3
      ? ctx.db.customer.findMany({ where: { AND: [mineCustomers, { OR: [...(email ? [{ email: { equals: email, mode: "insensitive" as const } }] : []), ...(company.length >= 3 ? [{ name: { equals: company, mode: "insensitive" as const } }] : [])] }] }, select: { id: true, name: true }, take: 5 })
      : [],
    // Teléfono: se buscan candidatos por los últimos 4 dígitos y se comparan sin espacios ni guiones
    tail ? ctx.db.customer.findMany({ where: { AND: [mineCustomers, { phone: { contains: tail.slice(-4) } }] }, select: { id: true, name: true, phone: true }, take: 50 }) : [],
    email || tail
      ? ctx.db.contact.findMany({ where: { customerId: { not: null }, ...(d.ownerId ? { customer: mineCustomers } : {}), OR: [...(email ? [{ email: { equals: email, mode: "insensitive" as const } }] : []), ...(tail ? [{ phone: { contains: tail.slice(-4) } }] : [])] }, select: { email: true, phone: true, customer: { select: { id: true, name: true } } }, take: 50 })
      : [],
  ]);
  const customers = new Map<string, { id: string; name: string }>();
  for (const c of direct) customers.set(c.id, c);
  for (const c of byPhone) if (samePhone(c.phone)) customers.set(c.id, { id: c.id, name: c.name });
  for (const c of contacts) if (c.customer && ((email && c.email?.toLowerCase() === email) || samePhone(c.phone))) customers.set(c.customer.id, c.customer);
  return { opportunities, customers: [...customers.values()].slice(0, 5) };
}

/** Crea un prospecto (o una oportunidad directa si la empresa no usa prospectos). */
export async function createLead(ctx: ExecContext, d: LeadInput, opts: { asOpportunity?: boolean } = {}) {
  validateLead(d);
  const cfg = await crmConfig(ctx);
  if (d.customerId && !(await ctx.db.customer.findUnique({ where: { id: d.customerId }, select: { id: true } }))) throw new ValidationError({ customerId: "Cliente no encontrado" });
  const wf = await getWorkflow(ctx.db, "opportunity");
  const kind = opts.asOpportunity || !cfg.useLeads ? "OPPORTUNITY" : "LEAD";
  await checkMember(ctx, d.ownerId);
  const ownerId = d.ownerId || (await nextAssignee(ctx)) || ctx.actorId;
  const o = await ctx.db.opportunity.create({ data: {
    organizationId: ctx.orgId, kind, title: d.title.trim(), customerId: d.customerId || null, amount: d.amount ?? 0, ownerId, status: initialState(wf, "new"),
    contactName: d.contactName?.trim() ?? "", companyName: d.companyName?.trim() ?? "", email: cleanEmail(d.email), phone: cleanPhone(d.phone),
    source: d.source?.trim() ?? "", description: d.description?.trim() ?? "", tags: normalizeTags(d.tags ?? []), priority: d.priority ?? 0,
    convertedAt: kind === "OPPORTUNITY" ? new Date() : null,
  } });
  await emitEvent(ctx, "LeadCreated", "opportunity", o.id, { title: o.title, amount: n(o.amount), kind });
  return o;
}

/**
 * Convierte el prospecto en oportunidad. Si no tiene cliente: lo enlaza a uno existente o crea el cliente
 * (con su contacto) a partir de los datos del prospecto.
 */
export async function convertLead(ctx: ExecContext, id: string, d: { customerId?: string | null; createCustomer?: boolean; amount?: number; expectedClose?: string | null; ownerId?: string | null }) {
  const lead = await ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
  if (lead.kind !== "LEAD") throw new ValidationError({ kind: "Ya es una oportunidad" });
  if (CLOSED.includes(lead.status)) throw new ValidationError({ status: "El prospecto está cerrado: reactívalo primero" });
  if (d.amount !== undefined && (!Number.isFinite(d.amount) || d.amount < 0)) throw new ValidationError({ amount: "Valor inválido" });
  await checkMember(ctx, d.ownerId);
  let customerId = d.customerId || lead.customerId;
  if (customerId && !(await ctx.db.customer.findUnique({ where: { id: customerId }, select: { id: true } }))) throw new ValidationError({ customerId: "Cliente no encontrado" });
  const name = lead.companyName || lead.contactName;
  if (!customerId && d.createCustomer) {
    if (!name) throw new ValidationError({ customerId: "El prospecto no tiene nombre ni empresa para crear el cliente" });
    // No crear un cliente repetido: mismo nombre o mismo correo que uno que ya existe
    const same = await ctx.db.customer.findFirst({ where: { OR: [{ name: { equals: name.trim(), mode: "insensitive" } }, ...(lead.email ? [{ email: { equals: lead.email, mode: "insensitive" as const } }] : [])] }, select: { name: true } });
    if (same) throw new ValidationError({ customerId: `Ya existe el cliente «${same.name}» con ese nombre o correo: elígelo como cliente existente` });
  }
  const now = new Date();
  const created = await ctx.db.$transaction(async (tx) => {
    // Se reclama el prospecto primero: dos clics a la vez no crean dos clientes
    const claimed = await tx.opportunity.updateMany({ where: { id, kind: "LEAD", status: { notIn: CLOSED } }, data: { kind: "OPPORTUNITY", convertedAt: now, lastActivityAt: now } });
    if (claimed.count !== 1) throw new ValidationError({ kind: "Ya es una oportunidad" });
    let newCustomer: { id: string; name: string } | null = null;
    if (!customerId && d.createCustomer) {
      newCustomer = await tx.customer.create({ data: {
        organizationId: ctx.orgId, name, email: lead.email || null, phone: lead.phone || null, ownerId: d.ownerId || lead.ownerId,
        ...(lead.contactName && lead.companyName ? { contacts: { create: { organizationId: ctx.orgId, name: lead.contactName, email: lead.email || null, phone: lead.phone || null } } } : {}),
      }, select: { id: true, name: true } });
      customerId = newCustomer.id;
    }
    await tx.opportunity.update({ where: { id }, data: {
      customerId: customerId ?? null,
      ...(d.amount !== undefined ? { amount: d.amount } : {}), ...(d.expectedClose ? { expectedClose: new Date(`${d.expectedClose}T12:00:00`) } : {}), ...(d.ownerId ? { ownerId: d.ownerId } : {}),
    } });
    return newCustomer;
  });
  if (created) await emitEvent(ctx, "CustomerCreated", "customer", created.id, { name: created.name });
  await addActivity(ctx, "opportunity", id, "Prospecto convertido en oportunidad", "TRACKING");
  return ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
}

// ───────────────────────────── Edición, ganar y perder ─────────────────────────────

export type OppPatch = Partial<{ title: string; amount: number; probability: number | null; priority: number; expectedClose: string | null; ownerId: string | null; customerId: string | null; contactId: string | null; source: string; tags: string[]; description: string; contactName: string; companyName: string; email: string; phone: string }>;

const LABEL: Record<string, string> = { title: "Título", amount: "Valor", probability: "Probabilidad", priority: "Prioridad", expectedClose: "Cierre estimado", ownerId: "Responsable", customerId: "Cliente", contactId: "Contacto", source: "Origen", tags: "Etiquetas", description: "Descripción", contactName: "Contacto", companyName: "Empresa", email: "Correo", phone: "Teléfono" };

/** Edita la oportunidad y deja en el historial cada cambio (campo: antes → después). */
export async function updateOpportunity(ctx: ExecContext, id: string, d: OppPatch, names: { users?: Map<string, string> } = {}) {
  const before = await ctx.db.opportunity.findUniqueOrThrow({ where: { id }, include: { customer: true } });
  const errors: Record<string, string> = {};
  if (d.title !== undefined && d.title.trim().length < 2) errors.title = "El título es obligatorio";
  if (d.amount !== undefined && (!Number.isFinite(d.amount) || d.amount < 0)) errors.amount = "Valor inválido";
  if (d.probability != null && (!Number.isInteger(d.probability) || d.probability < 0 || d.probability > 100)) errors.probability = "La probabilidad va de 0 a 100";
  if (d.priority !== undefined && ![0, 1, 2, 3].includes(d.priority)) errors.priority = "Prioridad inválida";
  if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) errors.email = "Correo inválido";
  if (d.customerId && !(await ctx.db.customer.findUnique({ where: { id: d.customerId }, select: { id: true } }))) errors.customerId = "Cliente no encontrado";
  if (d.ownerId && d.ownerId !== before.ownerId && !(await ctx.db.membership.findFirst({ where: { userId: d.ownerId, status: "ACTIVE" }, select: { id: true } }))) errors.ownerId = "El responsable no es una persona activa de tu empresa";
  if (d.contactId) {
    const c = await ctx.db.contact.findUnique({ where: { id: d.contactId }, select: { customerId: true } });
    if (!c || c.customerId !== (d.customerId ?? before.customerId)) errors.contactId = "El contacto no es de este cliente";
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const data: Record<string, unknown> = {};
  const changes: string[] = [];
  const show = (k: string, v: unknown) => {
    if (v == null || v === "") return "—";
    if (k === "amount") return `$${n(v).toLocaleString("es-CO")}`;
    if (k === "probability") return `${v} %`;
    if (k === "priority") return PRIORITY_LABEL[Number(v)] ?? String(v);
    if (k === "ownerId") return names.users?.get(String(v)) ?? "otro usuario";
    if (k === "expectedClose") return new Date(v as string).toLocaleDateString("es-CO", { timeZone: "America/Bogota" });
    if (Array.isArray(v)) return v.join(", ") || "—";
    return String(v).slice(0, 80);
  };
  for (const [k, raw] of Object.entries(d)) {
    if (raw === undefined) continue;
    let v: unknown = typeof raw === "string" ? raw.trim() : raw;
    if (k === "tags") v = normalizeTags(raw as string[]);
    if (k === "email") v = cleanEmail(raw as string);
    if (k === "phone") v = cleanPhone(raw as string);
    if (k === "expectedClose") v = raw ? new Date(`${raw}T12:00:00`) : null;
    if (["ownerId", "customerId", "contactId"].includes(k)) v = raw || null;
    const prev = (before as Record<string, unknown>)[k];
    const same = k === "amount" ? n(prev) === n(v) : k === "expectedClose" ? (prev as Date | null)?.toDateString() === (v as Date | null)?.toDateString() : JSON.stringify(prev ?? null) === JSON.stringify(v ?? null);
    if (same) continue;
    data[k] = v;
    if (k !== "description") changes.push(`${LABEL[k]}: ${show(k, prev)} → ${show(k, v)}`);
  }
  if (!Object.keys(data).length) return before;
  const after = await ctx.db.opportunity.update({ where: { id }, data: { ...data, lastActivityAt: new Date() } });
  for (const c of changes) await addActivity(ctx, "opportunity", id, c, "TRACKING");
  return after;
}

async function closedState(ctx: ExecContext, key: "won" | "lost") {
  const wf = await getWorkflow(ctx.db, "opportunity");
  const s = wf?.states.find((x) => x.key === key);
  if (!s) throw new ValidationError({ status: `El pipeline no tiene la etapa «${key === "won" ? "Ganada" : "Perdida"}». Agrégala en Builder → Workflows.` });
  return { wf, s };
}

export async function markWon(ctx: ExecContext, id: string, source = "Marcada como ganada") {
  const o = await ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
  if (o.status === "won") return o;
  if (o.status === "lost") throw new ValidationError({ status: "Está perdida: reactívala antes de ganarla" });
  await closedState(ctx, "won");
  if (o.kind === "LEAD") await ctx.db.opportunity.update({ where: { id }, data: { kind: "OPPORTUNITY", convertedAt: new Date() } });
  await applyStatus(ctx, "opportunity", id, "won", source);
  return ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
}

export async function markLost(ctx: ExecContext, id: string, reason: string, note = "") {
  const o = await ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
  if (o.status === "lost") return o;
  if (o.status === "won") throw new ValidationError({ status: "Ya está ganada" });
  if (!reason.trim()) throw new ValidationError({ reason: "Elige el motivo de la pérdida" });
  await closedState(ctx, "lost");
  await ctx.db.opportunity.update({ where: { id }, data: { lostReason: reason.trim().slice(0, 80), lostNote: note.trim().slice(0, 500) } });
  await applyStatus(ctx, "opportunity", id, "lost", `Motivo: ${reason.trim()}`);
  return ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
}

export async function reopen(ctx: ExecContext, id: string) {
  const o = await ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
  if (!CLOSED.includes(o.status)) return o;
  const wf = await getWorkflow(ctx.db, "opportunity");
  await ctx.db.opportunity.update({ where: { id }, data: { lostReason: "", lostNote: "" } });
  await applyStatus(ctx, "opportunity", id, initialState(wf, "new"), "Reactivada");
  return ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
}

/** La cotización se volvió pedido: la oportunidad queda ganada (si así se configuró). */
export async function onQuoteConverted(ctx: ExecContext, quoteId: string) {
  const q = await ctx.db.quote.findUnique({ where: { id: quoteId }, select: { opportunityId: true, number: true } });
  if (!q?.opportunityId) return;
  const cfg = await crmConfig(ctx);
  if (!cfg.winOnOrder) return;
  const o = await ctx.db.opportunity.findUnique({ where: { id: q.opportunityId }, select: { status: true } });
  if (!o || CLOSED.includes(o.status)) return;
  await markWon(ctx, q.opportunityId, `Cotización ${q.number} convertida en pedido`);
}

// ───────────────────────────── Estadísticas ─────────────────────────────

type Opp = { id: string; title: string; amount: unknown; status: string; probability: number | null; ownerId: string | null; source: string; lostReason: string; createdAt: Date; wonAt: Date | null; lostAt: Date | null; expectedClose: Date | null; lastActivityAt: Date; kind: string; customerId: string | null; convertedAt: Date | null };

/** Indicadores del CRM (pipeline, ponderado, cierre, ciclo, pronóstico, orígenes y motivos de pérdida). */
export function crmStats(opps: Opp[], cfg: CrmCfg, now = new Date(), from = new Date(now.getTime() - 90 * DAY)) {
  const pipe = opps.filter((o) => o.kind === "OPPORTUNITY");
  const open = pipe.filter((o) => !CLOSED.includes(o.status));
  // Tasa de cierre sobre oportunidades: descartar un prospecto no es perder un negocio
  const won = pipe.filter((o) => o.status === "won" && o.wonAt && o.wonAt >= from);
  const lost = pipe.filter((o) => o.status === "lost" && o.lostAt && o.lostAt >= from);
  const lostAll = opps.filter((o) => o.status === "lost" && o.lostAt && o.lostAt >= from);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const wonMonth = opps.filter((o) => o.status === "won" && o.wonAt && o.wonAt >= monthStart);
  const leads = opps.filter((o) => o.kind === "LEAD" && !CLOSED.includes(o.status));
  const leadsFrom = opps.filter((o) => o.createdAt >= from);
  const converted = leadsFrom.filter((o) => o.kind === "OPPORTUNITY");
  const cycle = won.map((o) => (o.wonAt!.getTime() - o.createdAt.getTime()) / DAY);
  const stale = open.filter((o) => now.getTime() - o.lastActivityAt.getTime() > cfg.staleDays * DAY);
  const overdueClose = open.filter((o) => o.expectedClose && o.expectedClose < now);

  // Pronóstico: próximos 6 meses por cierre estimado (sin fecha → «Sin fecha»)
  const months: { key: string; label: string; amount: number; weighted: number; count: number }[] = [];
  for (let i = 0; i < 6; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    months.push({ key: `${d.getFullYear()}-${d.getMonth()}`, label: d.toLocaleDateString("es-CO", { month: "short", year: "2-digit" }), amount: 0, weighted: 0, count: 0 });
  }
  const noDate = { key: "none", label: "Sin fecha", amount: 0, weighted: 0, count: 0 };
  const late = { key: "late", label: "Atrasadas", amount: 0, weighted: 0, count: 0 };
  for (const o of open) {
    const slot = !o.expectedClose ? noDate : o.expectedClose < new Date(now.getFullYear(), now.getMonth(), 1) ? late : months.find((m) => m.key === `${o.expectedClose!.getFullYear()}-${o.expectedClose!.getMonth()}`);
    if (!slot) continue;
    slot.amount += n(o.amount); slot.weighted += weightedOf(o, cfg); slot.count++;
  }

  const group = <K extends string>(list: Opp[], key: (o: Opp) => K) => {
    const m = new Map<K, Opp[]>();
    for (const o of list) m.set(key(o), [...(m.get(key(o)) ?? []), o]);
    return m;
  };
  const byOwner = [...group(opps.filter((o) => o.kind === "OPPORTUNITY"), (o) => o.ownerId ?? "").entries()].map(([owner, list]) => {
    const w = list.filter((o) => o.status === "won" && o.wonAt && o.wonAt >= from), l = list.filter((o) => o.status === "lost" && o.lostAt && o.lostAt >= from);
    const op = list.filter((o) => !CLOSED.includes(o.status));
    return { owner, open: op.length, pipeline: op.reduce((s, o) => s + n(o.amount), 0), weighted: op.reduce((s, o) => s + weightedOf(o, cfg), 0), won: w.length, wonAmount: w.reduce((s, o) => s + n(o.amount), 0), winRate: w.length + l.length ? Math.round((w.length / (w.length + l.length)) * 100) : null };
  }).sort((a, b) => b.pipeline - a.pipeline);
  const bySource = [...group(leadsFrom, (o) => o.source || "Sin origen").entries()].map(([source, list]) => ({
    source, total: list.length, opportunities: list.filter((o) => o.kind === "OPPORTUNITY").length, won: list.filter((o) => o.status === "won").length, wonAmount: list.filter((o) => o.status === "won").reduce((s, o) => s + n(o.amount), 0),
  })).sort((a, b) => b.total - a.total);
  const lostReasons = [...group(lostAll, (o) => o.lostReason || "Sin motivo").entries()].map(([reason, list]) => ({ reason, count: list.length, amount: list.reduce((s, o) => s + n(o.amount), 0) })).sort((a, b) => b.count - a.count);

  return {
    openCount: open.length, pipeline: open.reduce((s, o) => s + n(o.amount), 0), weighted: open.reduce((s, o) => s + weightedOf(o, cfg), 0),
    wonMonth: wonMonth.reduce((s, o) => s + n(o.amount), 0), wonMonthCount: wonMonth.length,
    won: won.length, wonAmount: won.reduce((s, o) => s + n(o.amount), 0), lost: lost.length,
    winRate: won.length + lost.length ? Math.round((won.length / (won.length + lost.length)) * 100) : null,
    avgDeal: won.length ? Math.round(won.reduce((s, o) => s + n(o.amount), 0) / won.length) : null,
    avgCycleDays: cycle.length ? Math.round(cycle.reduce((s, x) => s + x, 0) / cycle.length) : null,
    leads: leads.length, conversion: leadsFrom.length ? Math.round((converted.length / leadsFrom.length) * 100) : null,
    stale, overdueClose, forecast: [late, ...months, noDate].filter((m) => m.key !== "late" || m.count > 0), byOwner, bySource, lostReasons,
  };
}
