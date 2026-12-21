import type { ExecContext, OrgContext } from "@/lib/core/context";
import type { TenantDb } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { getEntity, plain } from "@/lib/core/entities";
import { addActivity } from "@/lib/core/notify";
import { availableTransitions, executeTransition, getWorkflow, initialState, statusChangedEvent } from "@/lib/core/workflow";
import { checkMember, consentData, createCustomer, crmOwnId, missingRequiredFields, normalizeTags, ValidationError } from "./crm";
import { nitDv } from "./tax/nit";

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

/**
 * Siguiente responsable en turno (si la asignación automática está activa). Se salta a quien ya no está activo
 * en la empresa y el turno avanza con un solo UPDATE atómico: dos prospectos a la vez no caen en la misma persona.
 */
export async function nextAssignee(ctx: ExecContext): Promise<string | null> {
  const cfg = await crmConfig(ctx);
  if (!cfg.autoAssign || !cfg.assignUserIds.length) return null;
  const activeIds = new Set((await ctx.db.membership.findMany({ where: { userId: { in: cfg.assignUserIds }, status: "ACTIVE" }, select: { userId: true } })).map((m) => m.userId));
  const users = cfg.assignUserIds.filter((u) => activeIds.has(u));
  if (!users.length) return null;
  const { assignCursor } = await ctx.db.crmConfig.update({ where: { organizationId: ctx.orgId }, data: { assignCursor: { increment: 1 } }, select: { assignCursor: true } });
  // Se vuelve a cero de vez en cuando para que el contador no crezca sin fin (no cambia el turno)
  if (assignCursor > 1_000_000) await ctx.db.crmConfig.updateMany({ where: { organizationId: ctx.orgId, assignCursor: { gt: 1_000_000 } }, data: { assignCursor: { decrement: 1_000_000 - (1_000_000 % users.length) } } });
  return users[(assignCursor - 1) % users.length];
}

/** Vendedor limitado a lo suyo (si el contexto es de una persona con sesión); null si ve todo o es un proceso. */
const ownScope = (ctx: ExecContext): string | null => ("restricted" in ctx && "user" in ctx ? crmOwnId(ctx as OrgContext) : null);

/** NIT o cédula sin puntos ni espacios; `base` sin el dígito de verificación. */
export const cleanTaxId = (v?: string | null) => (v ?? "").replace(/[\s.]/g, "").toUpperCase();
export const taxBase = (v?: string | null) => cleanTaxId(v).replace(/-\d$/, "").replace(/[^0-9A-Z]/g, "");
/** ¿Es el mismo NIT? Con o sin DV, con guion o con el DV pegado al final. */
export function sameTaxId(a?: string | null, b?: string | null) {
  const x = taxBase(a), y = taxBase(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const pasted = (long: string, short: string) => /^\d+$/.test(short) && long === short + nitDv(short);
  return pasted(x, y) || pasted(y, x);
}

/** Formas normalizadas (solo letras y números) que puede tener guardado el mismo NIT: sin DV, con DV, o el DV ya pegado. */
function taxForms(raw?: string | null) {
  const n = taxBase(raw);
  if (n.length < 5) return [];
  const forms = new Set([n]);
  if (/^\d+$/.test(n)) {
    forms.add(n + nitDv(n));
    if (n.length >= 6 && nitDv(n.slice(0, -1)) === n.slice(-1)) forms.add(n.slice(0, -1));
  }
  return [...forms];
}

/** Clientes con ese NIT, comparando sin puntos, guiones ni espacios (con o sin dígito de verificación). */
async function customersByTaxId(db: TenantDb, orgId: string, raw?: string | null, exceptId?: string) {
  const forms = taxForms(raw);
  if (!forms.length) return [];
  const q = db as unknown as { $queryRaw: <T>(q: TemplateStringsArray, ...v: unknown[]) => Promise<T> };
  const rows = await q.$queryRaw<{ id: string; name: string; taxId: string | null; ownerId: string | null; email: string | null }[]>`
    select id, name, "taxId", "ownerId", email from "Customer"
    where "organizationId" = ${orgId} and "taxId" is not null
      and (regexp_replace(upper("taxId"), '[^0-9A-Z]', '', 'g') = any(${forms}::text[])
        or regexp_replace(regexp_replace(upper("taxId"), '-[0-9]$', ''), '[^0-9A-Z]', '', 'g') = any(${forms}::text[]))
    limit 20`;
  return rows.filter((c) => c.id !== exceptId && sameTaxId(c.taxId, raw));
}

export const QUALIFICATIONS: Record<string, string> = { FRIO: "Frío", TIBIO: "Tibio", CALIENTE: "Caliente" };

// ───────────────────────────── Prospectos ─────────────────────────────

export type LeadInput = {
  title: string; contactName?: string; companyName?: string; email?: string; phone?: string; source?: string; description?: string; amount?: number; ownerId?: string | null; customerId?: string | null; tags?: string[]; priority?: number;
  taxId?: string; city?: string; campaign?: string; productInterest?: string; qualification?: string;
  /** Autorización de tratamiento de datos (Ley 1581) */
  dataConsent?: boolean; dataConsentChannel?: string | null; dataConsentAt?: Date | null;
};

const cleanEmail = (v?: string) => (v ?? "").trim().toLowerCase();
const cleanPhone = (v?: string) => (v ?? "").replace(/[^\d+]/g, "");

function validateLead(d: LeadInput) {
  const errors: Record<string, string> = {};
  if ((d.title ?? "").trim().length < 2) errors.title = "Escribe un título (p. ej. «Cotización de tanques – Empresa X»)";
  if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim())) errors.email = "Correo inválido";
  if (!d.customerId && !d.contactName?.trim() && !d.companyName?.trim() && !d.email && !d.phone) errors.contactName = "Indica al menos un nombre, empresa, correo o teléfono";
  if (d.amount !== undefined && (!Number.isFinite(d.amount) || d.amount < 0)) errors.amount = "Valor inválido";
  if (d.priority !== undefined && ![0, 1, 2, 3].includes(d.priority)) errors.priority = "Prioridad inválida";
  if (d.qualification && !QUALIFICATIONS[d.qualification]) errors.qualification = "Calificación inválida";
  const tax = taxError(d.taxId);
  if (tax) errors.taxId = tax;
  if (Object.keys(errors).length) throw new ValidationError(errors);
}

/** El NIT del prospecto se revisa como el del cliente (formato y dígito de verificación), sin buscar repetidos. */
function taxError(raw?: string | null) {
  const t = cleanTaxId(raw);
  if (!t) return null;
  const withDv = /^(\d{5,15})-(\d)$/.exec(t);
  if (withDv && nitDv(withDv[1]) !== withDv[2]) return `El dígito de verificación de ese NIT es ${nitDv(withDv[1])} (${withDv[1]}-${nitDv(withDv[1])})`;
  if (!withDv && !/^[0-9A-Z-]{3,20}$/.test(t)) return "Escribe el NIT o documento con números, por ejemplo 900123456-7";
  return null;
}

/**
 * Posibles duplicados: prospectos u oportunidades abiertas y clientes (o sus contactos) con el mismo correo,
 * teléfono (últimos 7 dígitos, aunque esté escrito con espacios o guiones) o empresa.
 * Con `ownerId` (vendedor limitado a lo suyo) solo se comparan sus oportunidades y los clientes suyos o sin responsable.
 */
export async function findDuplicates(ctx: ExecContext, d: { email?: string; phone?: string; companyName?: string; taxId?: string; excludeId?: string; ownerId?: string | null }) {
  const email = cleanEmail(d.email), phone = cleanPhone(d.phone).replace(/\D/g, ""), company = (d.companyName ?? "").trim();
  const tail = phone.length >= 7 ? phone.slice(-7) : "";
  const nit = taxBase(d.taxId);
  const nitForms = taxForms(nit).flatMap((f) => (/^\d+$/.test(f) ? [f, `${f}-${nitDv(f)}`] : [f]));
  const or: object[] = [];
  if (email) or.push({ email: { equals: email, mode: "insensitive" } });
  if (tail) or.push({ phone: { contains: tail } });
  if (company.length >= 3) or.push({ companyName: { equals: company, mode: "insensitive" } });
  if (nitForms.length) or.push({ taxId: { in: nitForms } });
  if (!or.length) return { opportunities: [], customers: [] };
  const mineCustomers = d.ownerId ? { OR: [{ ownerId: d.ownerId }, { ownerId: null }] } : {};
  const samePhone = (v: string | null) => !!tail && (v ?? "").replace(/\D/g, "").endsWith(tail);
  const [opportunities, direct, byPhone, contacts, byNit] = await Promise.all([
    ctx.db.opportunity.findMany({ where: { OR: or, status: { notIn: CLOSED }, ...(d.ownerId ? { ownerId: d.ownerId } : {}), ...(d.excludeId ? { id: { not: d.excludeId } } : {}) }, select: { id: true, title: true, kind: true, status: true }, take: 5 }),
    email || company.length >= 3
      ? ctx.db.customer.findMany({ where: { AND: [mineCustomers, { OR: [...(email ? [{ email: { equals: email, mode: "insensitive" as const } }] : []), ...(company.length >= 3 ? [{ name: { equals: company, mode: "insensitive" as const } }] : [])] }] }, select: { id: true, name: true }, take: 5 })
      : [],
    // Teléfono: se buscan candidatos por los últimos 4 dígitos y se comparan sin espacios ni guiones
    tail ? ctx.db.customer.findMany({ where: { AND: [mineCustomers, { phone: { contains: tail.slice(-4) } }] }, select: { id: true, name: true, phone: true }, take: 50 }) : [],
    email || tail
      ? ctx.db.contact.findMany({ where: { customerId: { not: null }, ...(d.ownerId ? { customer: mineCustomers } : {}), OR: [...(email ? [{ email: { equals: email, mode: "insensitive" as const } }] : []), ...(tail ? [{ phone: { contains: tail.slice(-4) } }] : [])] }, select: { email: true, phone: true, customer: { select: { id: true, name: true } } }, take: 50 })
      : [],
    // NIT: se compara sin puntos, con o sin dígito de verificación (y solo los que el vendedor puede ver)
    nitForms.length ? customersByTaxId(ctx.db, ctx.orgId, nit).then((rows) => rows.filter((c) => !d.ownerId || !c.ownerId || c.ownerId === d.ownerId)) : [],
  ]);
  const customers = new Map<string, { id: string; name: string }>();
  for (const c of direct) customers.set(c.id, c);
  for (const c of byPhone) if (samePhone(c.phone)) customers.set(c.id, { id: c.id, name: c.name });
  for (const c of contacts) if (c.customer && ((email && c.email?.toLowerCase() === email) || samePhone(c.phone))) customers.set(c.customer.id, c.customer);
  for (const c of byNit) customers.set(c.id, { id: c.id, name: c.name });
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
  const o = await ctx.db.opportunity.create({ data: { organizationId: ctx.orgId, kind, ...leadData(d), customerId: d.customerId || null, ownerId, status: initialState(wf, "new"), convertedAt: kind === "OPPORTUNITY" ? new Date() : null } });
  await emitEvent(ctx, "LeadCreated", "opportunity", o.id, { title: o.title, amount: n(o.amount), kind });
  return o;
}

/** Columnas del prospecto a partir de lo que se escribió (ya validado). */
export function leadData(d: LeadInput) {
  return {
    title: d.title.trim(), amount: d.amount ?? 0,
    contactName: d.contactName?.trim() ?? "", companyName: d.companyName?.trim() ?? "", email: cleanEmail(d.email), phone: cleanPhone(d.phone),
    source: d.source?.trim() ?? "", description: d.description?.trim() ?? "", tags: normalizeTags(d.tags ?? []), priority: d.priority ?? 0,
    taxId: cleanTaxId(d.taxId), city: d.city?.trim().slice(0, 80) ?? "", campaign: d.campaign?.trim().slice(0, 120) ?? "",
    productInterest: d.productInterest?.trim().slice(0, 160) ?? "", qualification: d.qualification ?? "",
    ...consentData({ dataConsent: d.dataConsent ?? false, dataConsentChannel: d.dataConsentChannel, dataConsentAt: d.dataConsentAt }),
  };
}

/**
 * Convierte el prospecto en oportunidad. Si no tiene cliente: lo enlaza a uno existente o crea el cliente
 * (con su contacto) a partir de los datos del prospecto: origen, ciudad, etiquetas, descripción, NIT y autorización
 * de datos, validados con las mismas reglas de un cliente nuevo.
 *
 * Repetidos: se buscan solo entre los clientes que la persona puede ver; si el repetido es de otro vendedor se le
 * avisa sin decir de quién. La revisión se repite dentro de la transacción con un bloqueo por NIT, correo y nombre:
 * dos conversiones a la vez no crean dos clientes iguales.
 */
export async function convertLead(ctx: ExecContext, id: string, d: { customerId?: string | null; createCustomer?: boolean; amount?: number; expectedClose?: string | null; ownerId?: string | null }) {
  const lead = await ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
  if (lead.kind !== "LEAD") throw new ValidationError({ kind: "Ya es una oportunidad" });
  if (CLOSED.includes(lead.status)) throw new ValidationError({ status: "El prospecto está cerrado: reactívalo primero" });
  if (d.amount !== undefined && (!Number.isFinite(d.amount) || d.amount < 0)) throw new ValidationError({ amount: "Valor inválido" });
  await checkMember(ctx, d.ownerId);
  const customerId = d.customerId || lead.customerId;
  if (customerId && !(await ctx.db.customer.findUnique({ where: { id: customerId }, select: { id: true } }))) throw new ValidationError({ customerId: "Cliente no encontrado" });
  const name = (lead.companyName || lead.contactName).trim();
  const creating = !customerId && !!d.createCustomer;
  if (creating && !name) throw new ValidationError({ customerId: "El prospecto no tiene nombre ni empresa para crear el cliente" });
  const own = ownScope(ctx);
  const dupKeys = { name, email: lead.email, taxId: lead.taxId };
  // Primero, fuera de la transacción, para dar el mensaje claro sin crear nada
  if (creating) await assertNoDuplicateCustomer(ctx, dupKeys, own);

  const now = new Date();
  const finish = async (tx: TenantDb, newCustomerId: string | null) => {
    if (newCustomerId) {
      await lockCustomerKeys(tx, ctx.orgId, dupKeys);
      await assertNoDuplicateCustomer({ ...ctx, db: tx }, dupKeys, own, newCustomerId);
    }
    // Se reclama el prospecto: dos clics a la vez no lo convierten dos veces
    const claimed = await tx.opportunity.updateMany({ where: { id, kind: "LEAD", status: { notIn: CLOSED } }, data: { kind: "OPPORTUNITY", convertedAt: now, lastActivityAt: now } });
    if (claimed.count !== 1) throw new ValidationError({ kind: "Ya es una oportunidad" });
    await tx.opportunity.update({ where: { id }, data: {
      customerId: newCustomerId ?? customerId ?? null,
      ...(d.amount !== undefined ? { amount: d.amount } : {}), ...(d.expectedClose ? { expectedClose: new Date(`${d.expectedClose}T12:00:00`) } : {}), ...(d.ownerId ? { ownerId: d.ownerId } : {}),
    } });
  };

  let created: { id: string; name: string; customFields: unknown } | null = null;
  if (creating) {
    const consent = { dataConsent: lead.dataConsent, dataConsentAt: lead.dataConsentAt, dataConsentChannel: lead.dataConsentChannel };
    const withContact = !!(lead.contactName && lead.companyName);
    created = await createCustomer(ctx, {
      name, email: lead.email || "", phone: lead.phone || "", city: lead.city || "", taxId: lead.taxId || "", ownerId: d.ownerId || lead.ownerId || "",
      source: lead.source || "", tags: lead.tags, notes: lead.description || "", ...(lead.dataConsent ? consent : {}),
    }, withContact ? { name: lead.contactName, email: lead.email || null, phone: lead.phone || null, position: null, ...(lead.dataConsent ? consent : {}) } : undefined,
    (tx, newId) => finish(tx, newId), { allowMissingRequired: true, eventPayload: { source: "lead", leadId: id } });
  } else {
    await ctx.db.$transaction(async (t) => finish(t as unknown as TenantDb, null));
  }
  if (created) {
    const missing = await missingRequiredFields(ctx, (created.customFields ?? {}) as Record<string, unknown>);
    await addActivity(ctx, "customer", created.id, `Cliente creado al convertir el prospecto «${lead.title}».${missing.length ? ` Completa: ${missing.join(", ")}.` : ""}`);
  }
  await addActivity(ctx, "opportunity", id, "Prospecto convertido en oportunidad", "TRACKING");
  return ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
}

type DupKeys = { name?: string | null; email?: string | null; taxId?: string | null };

/** Bloqueo (hasta terminar la transacción) por NIT, correo y nombre normalizados, siempre en el mismo orden. */
export async function lockCustomerKeys(tx: TenantDb, orgId: string, k: DupKeys) {
  const keys = [
    // Todas las formas del NIT (con y sin DV): dos variantes del mismo NIT comparten al menos un bloqueo
    ...taxForms(k.taxId).map((f) => `nit:${f}`),
    (k.email ?? "").trim() && `mail:${(k.email ?? "").trim().toLowerCase()}`,
    (k.name ?? "").trim() && `name:${(k.name ?? "").trim().toLowerCase().replace(/\s+/g, " ")}`,
  ].filter(Boolean).sort() as string[];
  const raw = tx as unknown as { $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> };
  for (const key of keys) await raw.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`customer-key:${orgId}:${key}`}))::text`;
}

/**
 * No crear un cliente repetido (mismo nombre, correo o NIT). Si el repetido lo puede ver, se le dice cuál;
 * si es de otro vendedor, solo que existe y a quién pedírselo.
 */
export async function assertNoDuplicateCustomer(ctx: ExecContext, k: DupKeys, own: string | null, exceptId?: string) {
  const name = (k.name ?? "").trim(), email = (k.email ?? "").trim();
  const or: object[] = [];
  if (name) or.push({ name: { equals: name, mode: "insensitive" } });
  if (email) or.push({ email: { equals: email, mode: "insensitive" } });
  const byNit = await customersByTaxId(ctx.db, ctx.orgId, k.taxId, exceptId);
  const rows = or.length ? await ctx.db.customer.findMany({ where: { OR: or, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true, name: true, email: true, taxId: true, ownerId: true }, take: 50 }) : [];
  const same = [...byNit, ...rows.filter((c) => (name && c.name.trim().toLowerCase() === name.toLowerCase()) || (email && (c.email ?? "").toLowerCase() === email.toLowerCase()))];
  if (!same.length) return;
  const visible = same.find((c) => !own || !c.ownerId || c.ownerId === own);
  if (visible) throw new ValidationError({ customerId: `Ya existe el cliente «${visible.name}» con ese nombre, correo o NIT: elígelo como cliente existente` });
  throw new ValidationError({ customerId: "Ya existe un cliente con ese NIT/correo asignado a otro vendedor; pide a tu jefe que te lo asigne" });
}

// ───────────────────────────── Edición, ganar y perder ─────────────────────────────

export type OppPatch = Partial<{
  title: string; amount: number; probability: number | null; priority: number; expectedClose: string | null; ownerId: string | null; customerId: string | null; contactId: string | null; source: string; tags: string[]; description: string; contactName: string; companyName: string; email: string; phone: string;
  taxId: string; city: string; campaign: string; productInterest: string; qualification: string; dataConsent: boolean; dataConsentChannel: string | null;
}>;

const LABEL: Record<string, string> = {
  title: "Título", amount: "Valor", probability: "Probabilidad", priority: "Prioridad", expectedClose: "Cierre estimado", ownerId: "Responsable", customerId: "Cliente", contactId: "Contacto", source: "Origen", tags: "Etiquetas", description: "Descripción", contactName: "Contacto", companyName: "Empresa", email: "Correo", phone: "Teléfono",
  taxId: "NIT o cédula", city: "Ciudad", campaign: "Campaña", productInterest: "Producto de interés", qualification: "Calificación", dataConsent: "Autorización de datos", dataConsentChannel: "Cómo autorizó",
};

/** Edita la oportunidad y deja en el historial cada cambio (campo: antes → después). */
export async function updateOpportunity(ctx: ExecContext, id: string, d: OppPatch, names: { users?: Map<string, string> } = {}) {
  const before = await ctx.db.opportunity.findUniqueOrThrow({ where: { id }, include: { customer: true } });
  const errors: Record<string, string> = {};
  if (d.title !== undefined && d.title.trim().length < 2) errors.title = "El título es obligatorio";
  if (d.amount !== undefined && (!Number.isFinite(d.amount) || d.amount < 0)) errors.amount = "Valor inválido";
  if (d.probability != null && (!Number.isInteger(d.probability) || d.probability < 0 || d.probability > 100)) errors.probability = "La probabilidad va de 0 a 100";
  if (d.priority !== undefined && ![0, 1, 2, 3].includes(d.priority)) errors.priority = "Prioridad inválida";
  if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) errors.email = "Correo inválido";
  if (d.qualification && !QUALIFICATIONS[d.qualification]) errors.qualification = "Calificación inválida";
  const tax = d.taxId !== undefined ? taxError(d.taxId) : null;
  if (tax) errors.taxId = tax;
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
    if (k === "qualification") return QUALIFICATIONS[String(v)] ?? String(v);
    if (k === "dataConsent") return v ? "Sí" : "No";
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
    if (k === "taxId") v = cleanTaxId(raw as string);
    if (k === "dataConsentChannel") v = raw || null;
    if (k === "expectedClose") v = raw ? new Date(`${raw}T12:00:00`) : null;
    if (["ownerId", "customerId", "contactId"].includes(k)) v = raw || null;
    const prev = (before as Record<string, unknown>)[k];
    const same = k === "amount" ? n(prev) === n(v) : k === "expectedClose" ? (prev as Date | null)?.toDateString() === (v as Date | null)?.toDateString() : JSON.stringify(prev ?? null) === JSON.stringify(v ?? null);
    if (same) continue;
    data[k] = v;
    if (k !== "description") changes.push(`${LABEL[k]}: ${show(k, prev)} → ${show(k, v)}`);
  }
  if (!Object.keys(data).length) return before;
  // La autorización guarda cuándo se dio; al quitarla se borra la fecha y el canal
  if ("dataConsent" in data || "dataConsentChannel" in data) {
    Object.assign(data, consentData({ dataConsent: (data.dataConsent as boolean | undefined) ?? before.dataConsent, dataConsentChannel: d.dataConsentChannel !== undefined ? (d.dataConsentChannel || null) : undefined }, before));
  }
  // Probabilidad escrita a mano: vale para la etapa actual (al cambiar de etapa vuelve a la de la etapa)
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

/**
 * Cierra o reabre en un solo UPDATE condicionado al estado leído: el motivo, las fechas y la etapa quedan juntos
 * (no queda un motivo de pérdida sin la etapa, ni la etapa sin su motivo) y dos clics a la vez no cierran dos veces.
 * Después hace lo mismo que cualquier cambio de etapa: anula aprobaciones pendientes, deja el historial y emite eventos.
 */
async function moveClosed(ctx: ExecContext, o: { id: string; status: string }, to: string, extra: Record<string, unknown>, source: string) {
  const now = new Date();
  const r = await ctx.db.opportunity.updateMany({
    where: { id: o.id, status: o.status },
    data: { ...extra, status: to, probability: null, lastActivityAt: now, wonAt: to === "won" ? now : null, lostAt: to === "lost" ? now : null },
  });
  if (r.count !== 1) throw new ValidationError({ status: "Alguien más cambió esta oportunidad al mismo tiempo. Recarga la página." });
  const stale = await ctx.db.approval.updateMany({
    where: { entityType: "opportunity", entityId: o.id, status: "PENDING" },
    data: { status: "CANCELED", decidedAt: now, comment: `Anulada: el estado cambió a "${to}"` },
  });
  const wf = await getWorkflow(ctx.db, "opportunity");
  const label = (k: string) => wf?.states.find((x) => x.key === k)?.label ?? k;
  await addActivity(ctx, "opportunity", o.id, `Estado: ${label(o.status)} → ${label(to)} · ${source}`, "TRACKING");
  if (stale.count > 0) await addActivity(ctx, "opportunity", o.id, `${stale.count === 1 ? "Aprobación pendiente anulada" : `${stale.count} aprobaciones pendientes anuladas`} por el cambio a ${label(to)}`, "TRACKING");
  await emitEvent(ctx, statusChangedEvent("opportunity"), "opportunity", o.id, { from: o.status, to });
  const specific = getEntity("opportunity").statusEvents?.[to];
  if (specific) await emitEvent(ctx, specific, "opportunity", o.id, { from: o.status, to });
}

export async function markWon(ctx: ExecContext, id: string, source = "Marcada como ganada") {
  const o = await ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
  if (o.status === "won") return o;
  if (o.status === "lost") throw new ValidationError({ status: "Está perdida: reactívala antes de ganarla" });
  await closedState(ctx, "won");
  await moveClosed(ctx, o, "won", o.kind === "LEAD" ? { kind: "OPPORTUNITY", convertedAt: new Date() } : {}, source);
  return ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
}

export async function markLost(ctx: ExecContext, id: string, reason: string, note = "") {
  const o = await ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
  if (o.status === "lost") return o;
  if (o.status === "won") throw new ValidationError({ status: "Ya está ganada" });
  if (!reason.trim()) throw new ValidationError({ reason: "Elige el motivo de la pérdida" });
  await closedState(ctx, "lost");
  await moveClosed(ctx, o, "lost", { lostReason: reason.trim().slice(0, 80), lostNote: note.trim().slice(0, 500) }, `Motivo: ${reason.trim()}`);
  return ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
}

export async function reopen(ctx: ExecContext, id: string) {
  const o = await ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
  if (!CLOSED.includes(o.status)) return o;
  const wf = await getWorkflow(ctx.db, "opportunity");
  await moveClosed(ctx, o, initialState(wf, "new"), { lostReason: "", lostNote: "" }, "Reactivada");
  return ctx.db.opportunity.findUniqueOrThrow({ where: { id } });
}

/**
 * Mover en el tablero a la etapa `to`. Ganar/perder siempre; las demás siguen las transiciones del workflow.
 * Una cerrada se reactiva en la etapa inicial y, si se soltó en otra, sigue el paso permitido desde ahí; si ese paso
 * no existe se avisa ANTES de reactivar (no queda movida a medias ni se responde «listo» sin hacerlo).
 */
export async function moveStage(ctx: OrgContext, id: string, to: string, reason = "", note = ""): Promise<{ ok?: string; error?: string }> {
  if (to === "won") { await markWon(ctx, id); return {}; }
  if (to === "lost") { await markLost(ctx, id, reason, note); return {}; }
  const o = await ctx.db.opportunity.findUniqueOrThrow({ where: { id }, include: { customer: true } });
  if (o.status === to) return {};
  const wf = await getWorkflow(ctx.db, "opportunity");
  const label = (k: string) => wf?.states.find((x) => x.key === k)?.label ?? k;
  if (!wf?.states.some((x) => x.key === to)) return { error: "Esa etapa no existe en el pipeline" };
  if (CLOSED.includes(o.status)) {
    const initial = initialState(wf, "new");
    let next: { id: string } | undefined;
    if (to !== initial) {
      const again = await availableTransitions(ctx, "opportunity", { ...plain(o), status: initial });
      next = again.transitions.find((t) => t.toKey === to);
      if (!next) return { error: `Una oportunidad cerrada vuelve a «${label(initial)}» al reactivarla, y desde ahí no se puede pasar directo a «${label(to)}». Suéltala en «${label(initial)}» y avanza paso a paso.` };
    }
    await reopen(ctx, id);
    if (next) {
      const r = await executeTransition(ctx, "opportunity", id, next.id);
      if (r.pendingApproval) return { ok: `Reactivada en «${label(initial)}»; se pidió aprobación para pasar a «${label(to)}»` };
    }
    return {};
  }
  const { transitions } = await availableTransitions(ctx, "opportunity", plain(o));
  const t = transitions.find((x) => x.toKey === to);
  if (!t) return { error: "Ese paso no está permitido desde la etapa actual (revisa el flujo en Builder → Flujos)" };
  const r = await executeTransition(ctx, "opportunity", id, t.id);
  return r.pendingApproval ? { ok: "Se pidió aprobación para el cambio de etapa" } : {};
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
  const createdFrom = opps.filter((o) => o.createdAt >= from);
  // Convertido = pasó por prospecto: se convirtió más de un minuto después de crearse (las oportunidades
  // directas nacen con convertedAt = createdAt y no cuentan como prospectos convertidos)
  const wasConverted = (o: Opp) => o.kind === "OPPORTUNITY" && !!o.convertedAt && o.convertedAt.getTime() - o.createdAt.getTime() > 60_000;
  const leadsFrom = createdFrom.filter((o) => o.kind === "LEAD" || wasConverted(o));
  const converted = leadsFrom.filter(wasConverted);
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
  const bySource = [...group(createdFrom, (o) => o.source || "Sin origen").entries()].map(([source, list]) => ({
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
