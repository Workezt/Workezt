import { z } from "zod";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import type { TenantDb } from "@/lib/core/db";
import type { Prisma } from "@/lib/generated/prisma/client";
import { emitEvent } from "@/lib/core/events";
import { prisma } from "@/lib/core/prisma";
import { checkFieldReferences, getFieldDefs, validateCustomFields } from "@/lib/core/custom-fields";
import { getWorkflow, initialState } from "@/lib/core/workflow";
import { addActivity } from "@/lib/core/notify";
import { nitDv } from "./tax/nit";

export class ValidationError extends Error {
  constructor(public errors: Record<string, string>) {
    super(Object.values(errors).join(" · "));
  }
}

const opt = z.string().trim().optional().transform((v) => v || null);
/** Ausente = no se toca; vacío = sin dato */
const keep = z.string().trim().max(500).optional().transform((v) => (v === undefined ? undefined : v || null));

export const CustomerInput = z.object({
  name: z.string().trim().min(2, "El nombre es obligatorio"),
  taxId: opt,
  email: z.union([z.literal(""), z.email("Email inválido")]).optional().transform((v) => v || null),
  phone: opt,
  city: opt,
  ownerId: opt,
  pricelistId: opt,
  paymentTermId: opt,
  /** Cupo de crédito: ausente = no se toca; vacío = sin cupo; número ≥ 0 = cupo */
  creditLimit: z.union([z.string(), z.number(), z.null()]).optional().transform((v, c) => {
    if (v === undefined || v === null) return undefined;
    const t = String(v).trim();
    if (!t) return null;
    const x = Number(t.replace(",", "."));
    if (!Number.isFinite(x) || x < 0) { c.addIssue({ code: "custom", message: "El cupo de crédito no es válido" }); return z.NEVER; }
    return x;
  }),
  /** Etiquetas separadas por coma: ausente = no se toca */
  tags: z.union([z.string(), z.array(z.string()), z.null()]).optional().transform((v) => {
    if (v === undefined || v === null) return undefined;
    return normalizeTags(Array.isArray(v) ? v : v.split(","));
  }),
  customFields: z.record(z.string(), z.unknown()).default({}),
  address: keep, website: keep, mobile: keep, industry: keep, legalRepName: keep, legalRepId: keep, source: keep, notes: z.string().trim().max(4000).optional().transform((v) => (v === undefined ? undefined : v || null)),
  /** Autorización de datos (Ley 1581): ausente = no se toca */
  dataConsent: z.union([z.boolean(), z.string(), z.null()]).optional().transform((v) => (v === undefined || v === null ? undefined : v === true || v === "on" || v === "true" || v === "1")),
  dataConsentChannel: z.union([z.enum(["WEB", "FORMULARIO", "VERBAL", "ESCRITO", "IMPORTADO"]), z.literal(""), z.null()]).optional().transform((v) => (v === undefined ? undefined : v || null)),
  /** Cuándo autorizó (al traerla de un prospecto o de la web); si no, el momento en que se marca */
  dataConsentAt: z.date().nullable().optional(),
});

/** Cómo dio la autorización de tratamiento de datos. */
export const CONSENT_CHANNELS: Record<string, string> = {
  WEB: "Formulario del sitio web", FORMULARIO: "Formulario en papel o digital", VERBAL: "De palabra (llamada o visita)", ESCRITO: "Documento firmado", IMPORTADO: "Venía en datos importados",
};

type ConsentIn = { dataConsent?: boolean; dataConsentChannel?: string | null; dataConsentAt?: Date | null };
/** Campos de autorización listos para guardar: al marcarla queda la fecha; al quitarla se borra todo. */
export function consentData(d: ConsentIn, before?: { dataConsent: boolean; dataConsentAt: Date | null; dataConsentChannel: string | null }) {
  if (d.dataConsent === undefined) return {};
  if (!d.dataConsent) return { dataConsent: false, dataConsentAt: null, dataConsentChannel: null };
  return {
    dataConsent: true,
    dataConsentAt: d.dataConsentAt ?? (before?.dataConsent ? before.dataConsentAt : null) ?? new Date(),
    dataConsentChannel: d.dataConsentChannel !== undefined ? d.dataConsentChannel : before?.dataConsentChannel ?? null,
  };
}

/** Limpia, recorta y deduplica etiquetas (sin distinguir mayúsculas), máximo 20 de 40 caracteres. */
export function normalizeTags(raw: string[]) {
  const seen = new Map<string, string>();
  for (const t of raw.map((x) => x.trim().replace(/\s+/g, " ").slice(0, 40)).filter(Boolean)) if (!seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
  return [...seen.values()].slice(0, 20);
}

/** Todas las etiquetas de clientes en uso, ordenadas por frecuencia (para sugerir y filtrar). */
export async function customerTags(ctx: ExecContext & Partial<Scoped>) {
  // El vendedor limitado solo ve las etiquetas de sus clientes (y los sin responsable)
  const scope = ctx.restricted && ctx.user ? customerScope(ctx as Scoped) : {};
  const rows = await ctx.db.customer.findMany({ where: { AND: [scope, { NOT: { tags: { isEmpty: true } } }] }, select: { tags: true } });
  const count = new Map<string, number>();
  for (const r of rows) for (const t of r.tags) count.set(t, (count.get(t) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag, n]) => ({ tag, n }));
}

function zodErrors(e: z.ZodError) {
  return Object.fromEntries(e.issues.map((i) => [i.path.join(".") || "form", i.message]));
}

const ContactInput = z.object({
  name: z.string().trim().min(2, "Ingresa el nombre del contacto").max(160),
  position: z.string().trim().max(120).transform((value) => value || null),
  phone: z.string().trim().max(60).transform((value) => value || null),
  email: z.union([z.literal(""), z.email("Correo del contacto inválido").max(254)]).transform((value) => value || null),
});

export function contactInput(raw: unknown) {
  const parsed = ContactInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(zodErrors(parsed.error));
  return parsed.data;
}

// ───────────────────────────── Alcance del vendedor ─────────────────────────────

type Scoped = Pick<OrgContext, "restricted" | "user">;

/**
 * Vendedor limitado a lo suyo (rol con «Solo sus cotizaciones y pedidos», scope:own:sales):
 * en el CRM ve y gestiona solo sus prospectos y oportunidades, y los clientes a su nombre o sin responsable.
 * Devuelve su id, o null si ve todo.
 */
export const crmOwnId = (ctx: Scoped) => (ctx.restricted("scope:own:sales") ? ctx.user.id : null);
export const opportunityScope = (ctx: Scoped) => { const me = crmOwnId(ctx); return me ? { ownerId: me } : {}; };
export const customerScope = (ctx: Scoped) => { const me = crmOwnId(ctx); return me ? { OR: [{ ownerId: me }, { ownerId: null }] } : {}; };
export const canSeeCustomer = (ctx: Scoped, c: { ownerId: string | null }) => { const me = crmOwnId(ctx); return !me || !c.ownerId || c.ownerId === me; };
export const canSeeOpportunity = (ctx: Scoped, o: { ownerId: string | null }) => { const me = crmOwnId(ctx); return !me || o.ownerId === me; };

/** Registros con responsable de ventas: el vendedor limitado solo escribe (notas, adjuntos, actividades) en los suyos. */
const SALES_OWNED = ["opportunity", "lead", "quote", "sales_order"];
/** ¿Puede ver (y por tanto comentar, adjuntar o programar actividades en) este registro? */
export function canTouchRecord(ctx: Scoped & { can?: OrgContext["can"] }, entityType: string, row: Record<string, unknown>) {
  // Registros confidenciales del SG-SST (exámenes, ausentismo, convivencia): sus adjuntos y notas piden sst.confidential
  if (entityType === "sst_record" && row.sensitive === true) return ctx.can?.("sst.confidential") === true;
  const ownerId = typeof row.ownerId === "string" ? row.ownerId : null;
  if (entityType === "customer") return canSeeCustomer(ctx, { ownerId });
  if (SALES_OWNED.includes(entityType)) return canSeeOpportunity(ctx, { ownerId });
  // Mesa de ayuda con «solo asignados o de mis equipos» (scope:own:helpdesk)
  if (entityType === "helpdesk_ticket" && ctx.restricted("scope:own:helpdesk")) {
    const team = row.team as { memberIds?: string[] } | null | undefined;
    return row.assigneeId === ctx.user.id || !!team?.memberIds?.includes(ctx.user.id);
  }
  return true;
}

// ── Documentos con cliente (facturas, notas, cobros, entregas) ──
// Regla: el vendedor limitado ve un documento si su cliente pasa `customerScope` (a su nombre o sin responsable)
// o si viene de un pedido o cotización suya. Quien ve todo no tiene filtro ({}).

type ScopedExec = ExecContext & Scoped;

/** Ids de los pedidos y cotizaciones a nombre del vendedor limitado (origen de sus facturas). */
async function ownSalesDocs(ctx: ScopedExec, me: string) {
  const [orders, quotes] = await Promise.all([
    ctx.db.salesOrder.findMany({ where: { ownerId: me }, select: { id: true } }),
    ctx.db.quote.findMany({ where: { ownerId: me }, select: { id: true } }),
  ]);
  return { orderIds: orders.map((o) => o.id), quoteIds: quotes.map((q) => q.id) };
}

/** Filtro de facturas y notas (crédito/débito) que esta persona puede ver; `{}` si ve todo. */
export async function invoiceScope(ctx: ScopedExec): Promise<Prisma.InvoiceWhereInput> {
  const me = crmOwnId(ctx);
  if (!me) return {};
  const { orderIds, quoteIds } = await ownSalesDocs(ctx, me);
  const fromMine: Prisma.InvoiceWhereInput[] = [{ salesOrderId: { in: orderIds } }, { quoteId: { in: quoteIds } }];
  // Las notas crédito no guardan el pedido: se ven si la factura que acreditan viene de un pedido suyo
  const mineIds = (await ctx.db.invoice.findMany({ where: { OR: fromMine }, select: { id: true } })).map((i) => i.id);
  return { OR: [{ customer: customerScope(ctx) }, ...fromMine, { refundOfId: { in: mineIds } }] };
}

/** ¿Puede ver esta factura? */
export async function canSeeInvoice(ctx: ScopedExec, invoiceId: string) {
  if (!crmOwnId(ctx)) return true;
  return !!(await ctx.db.invoice.findFirst({ where: { AND: [{ id: invoiceId }, await invoiceScope(ctx)] }, select: { id: true } }));
}

/** Factura que esta persona puede ver; si no existe o es de un cliente ajeno, error «no encontrada». */
export async function visibleInvoice(ctx: ScopedExec, invoiceId: string) {
  if (!invoiceId || !(await canSeeInvoice(ctx, invoiceId))) throw new ValidationError({ invoiceId: "Factura no encontrada" });
}

/** Filtro de pagos: los cobros de facturas que puede ver. Los cobros sin factura y los pagos a proveedores no son de un cliente suyo. */
export async function paymentScope(ctx: ScopedExec): Promise<Prisma.PaymentWhereInput> {
  if (!crmOwnId(ctx)) return {};
  const ids = (await ctx.db.invoice.findMany({ where: await invoiceScope(ctx), select: { id: true } })).map((i) => i.id);
  return { direction: "INBOUND", invoiceId: { in: ids } };
}

/** Pedidos cuyas entregas puede ver: a su nombre o de un cliente que puede ver. */
async function visibleOrderIds(ctx: ScopedExec, me: string) {
  return (await ctx.db.salesOrder.findMany({ where: { OR: [{ ownerId: me }, { customer: customerScope(ctx) }] }, select: { id: true } })).map((o) => o.id);
}

/**
 * Filtro de traslados: los ligados a un pedido (entregas) solo si el pedido es suyo o de su cliente,
 * y sus devoluciones o tránsitos igual. Los internos (sin pedido) se siguen viendo.
 */
export async function transferScope(ctx: ScopedExec): Promise<Prisma.TransferWhereInput> {
  const me = crmOwnId(ctx);
  if (!me) return {};
  const orders = await visibleOrderIds(ctx, me);
  const notOrder: Prisma.TransferWhereInput[] = [{ sourceType: null }, { sourceType: { notIn: ["sales_order", "customer_return"] } }, { sourceId: null }];
  // Devoluciones y tránsitos de entregas ajenas, y ventas de caja a clientes de otro vendedor. Una sola consulta con los pedidos como un arreglo (un parámetro):
  // listar todas las entregas ajenas pasaría el límite de parámetros de Postgres en empresas con mucho historial.
  const hidden = (await prisma.$queryRaw<{ id: string }[]>`
    select d.id from "Transfer" d join "Transfer" s on s.id = d."sourceId" and s."organizationId" = d."organizationId"
    where d."organizationId" = ${ctx.orgId} and d."sourceType" in ('reversal', 'transit')
      and s."sourceType" = 'sales_order' and not (s."sourceId" = any(${orders}::text[]))
    union all
    select d.id from "Transfer" d join "PosOrder" p on p.id = d."sourceId" and p."organizationId" = d."organizationId" join "Customer" c on c.id = p."customerId"
    where d."organizationId" = ${ctx.orgId} and d."sourceType" = 'pos_order' and c."ownerId" is not null and c."ownerId" <> ${me}`).map((t) => t.id);
  const own: Prisma.TransferWhereInput = { OR: [...notOrder, { sourceId: { in: orders } }] };
  return hidden.length ? { AND: [own, { id: { notIn: hidden } }] } : own;
}

/** ¿Puede ver este traslado? */
export async function canSeeTransfer(ctx: ScopedExec, transferId: string) {
  return !crmOwnId(ctx) || !!(await ctx.db.transfer.findFirst({ where: { AND: [{ id: transferId }, await transferScope(ctx)] }, select: { id: true } }));
}

/** Traslado que esta persona puede ver; si no, error «no encontrado». */
export async function visibleTransfer(ctx: ScopedExec, transferId: string) {
  if (!transferId || !(await canSeeTransfer(ctx, transferId))) throw new ValidationError({ id: "Movimiento no encontrado" });
}

/** Oportunidad o prospecto que esta persona puede ver; si no existe o es de otro vendedor, error «no encontrado». */
export async function visibleOpportunity(ctx: ExecContext & Scoped, id: string) {
  const o = await ctx.db.opportunity.findUnique({ where: { id }, select: { id: true, ownerId: true } });
  if (!o || !canSeeOpportunity(ctx, o)) throw new ValidationError({ id: "Oportunidad no encontrada" });
  return o;
}

/** Cliente que esta persona puede ver; si no existe o es de otro vendedor, error «no encontrado». */
export async function visibleCustomer(ctx: ExecContext & Scoped, id: string) {
  const c = await ctx.db.customer.findUnique({ where: { id }, select: { id: true, ownerId: true, status: true, address: true } });
  if (!c || !canSeeCustomer(ctx, c)) throw new ValidationError({ id: "Cliente no encontrado" });
  return c;
}

/** El vendedor limitado solo puede dejar el registro a su nombre (o sin responsable si `allowEmpty`). */
export function checkOwnAssignment(ctx: Scoped, ownerId: string | null | undefined, allowEmpty = false) {
  const me = crmOwnId(ctx);
  if (!me || ownerId === undefined || ownerId === me || (allowEmpty && !ownerId)) return;
  throw new ValidationError({ ownerId: "Solo puedes dejarlo a tu nombre" });
}

/** El responsable debe ser una persona activa de esta empresa. */
export async function checkMember(ctx: ExecContext, userId: string | null | undefined, field = "ownerId") {
  if (!userId) return;
  if (!(await ctx.db.membership.findFirst({ where: { userId, status: "ACTIVE" }, select: { id: true } }))) throw new ValidationError({ [field]: "El responsable no es una persona activa de tu empresa" });
}

// ───────────────────────────── Clientes ─────────────────────────────

/**
 * NIT del cliente listo para guardar: sin espacios ni puntos, con el dígito de verificación correcto
 * (si se escribe con guion) y sin repetir el de otro cliente, aunque uno lo tenga con DV y el otro sin él.
 */
export async function checkCustomerTaxId(ctx: ExecContext, raw: string | null | undefined, exceptId?: string) {
  const taxId = (raw ?? "").replace(/[\s.]/g, "").toUpperCase();
  if (!taxId) return null;
  const withDv = /^(\d{5,15})-(\d)$/.exec(taxId);
  if (withDv && nitDv(withDv[1]) !== withDv[2]) throw new ValidationError({ taxId: `El dígito de verificación de ese NIT es ${nitDv(withDv[1])} (${withDv[1]}-${nitDv(withDv[1])})` });
  if (!withDv && !/^[0-9A-Z-]{3,20}$/.test(taxId)) throw new ValidationError({ taxId: "Escribe el NIT o documento con números, por ejemplo 900123456-7" });
  const base = (v: string) => v.replace(/-\d$/, "").replace(/[^0-9A-Z]/gi, "").toUpperCase();
  const mine = base(taxId);
  const others = await ctx.db.customer.findMany({ where: { taxId: { not: null }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { name: true, taxId: true } });
  const dup = others.find((o) => {
    const theirs = o.taxId!.replace(/[\s.]/g, "").toUpperCase();
    if (!theirs) return false;
    if (base(theirs) === mine) return true;
    // Uno escrito con guion y el otro con el DV pegado al final: 900123456-7 = 9001234567
    const dash = /^(\d+)-(\d)$/.exec(theirs);
    return (!!dash && !withDv && mine === dash[1] + dash[2]) || (!!withDv && /^\d+$/.test(theirs) && theirs === withDv[1] + withDv[2]);
  });
  if (dup) throw new ValidationError({ taxId: `Ya existe un cliente con ese NIT: ${dup.name}` });
  return taxId;
}

/** Responsable, lista de precios y plazo deben ser de esta empresa (y el plazo, general o de este cliente). */
type CustomerRefs = { ownerId?: string | null; pricelistId?: string | null; paymentTermId?: string | null };
async function checkCustomerRefs(ctx: ExecContext, d: CustomerRefs, before?: CustomerRefs & { id: string }) {
  const customerId = before?.id;
  // Al editar solo se revisa lo que cambió (un responsable que ya salió de la empresa no bloquea otros cambios)
  if (d.ownerId !== before?.ownerId) await checkMember(ctx, d.ownerId);
  if (d.pricelistId && d.pricelistId !== before?.pricelistId && !(await ctx.db.pricelist.findUnique({ where: { id: d.pricelistId }, select: { id: true } }))) throw new ValidationError({ pricelistId: "Lista de precios no encontrada" });
  if (d.paymentTermId && d.paymentTermId !== before?.paymentTermId) {
    const t = await ctx.db.paymentTerm.findUnique({ where: { id: d.paymentTermId }, select: { customerId: true } });
    if (!t || (t.customerId && t.customerId !== customerId)) throw new ValidationError({ paymentTermId: "Plazo de pago no encontrado" });
  }
}

/** Escritura extra que debe quedar en la misma transacción que el cliente (p. ej. los datos del RUT). */
export type CustomerTxExtra = (tx: TenantDb, customerId: string) => Promise<unknown>;

/**
 * Crea el cliente con todas las reglas (NIT, responsable, campos personalizados) y, si se pasa `extra`, lo
 * guarda en la misma transacción que esa escritura. `allowMissingRequired`: los campos personalizados
 * obligatorios pueden quedar vacíos (cliente que llega de un prospecto o de la web; ver `missingRequiredFields`).
 */
export async function createCustomer(ctx: ExecContext, raw: unknown, firstContact?: ReturnType<typeof contactInput> & ConsentIn, extra?: CustomerTxExtra, opts: { allowMissingRequired?: boolean; eventPayload?: Record<string, unknown> } = {}) {
  const parsed = CustomerInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(zodErrors(parsed.error));
  parsed.data.taxId = await checkCustomerTaxId(ctx, parsed.data.taxId);
  await checkCustomerRefs(ctx, parsed.data);
  const allDefs = await getFieldDefs(ctx.db, "customer");
  const cfDefs = opts.allowMissingRequired ? allDefs.map((d) => ({ ...d, required: false })) : allDefs;
  const cf = validateCustomFields(cfDefs, parsed.data.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);
  const { dataConsent, dataConsentChannel, dataConsentAt, ...rest } = parsed.data;
  const data = {
    ...rest, ...consentData({ dataConsent, dataConsentChannel, dataConsentAt }), customFields: cf.values as object, organizationId: ctx.orgId,
    ...(firstContact && { contacts: { create: { ...firstContact, ...consentData(firstContact), organizationId: ctx.orgId } } }),
  };
  // Con datos extra (RUT) se guarda todo o nada; el evento sale después de confirmar.
  // Con NIT, un candado: dos clics a la vez no crean el mismo cliente dos veces
  const customer = extra || data.taxId
    ? await ctx.db.$transaction(async (t) => {
      const tx = t as unknown as TenantDb;
      if (data.taxId) {
        await (t as unknown as { $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> }).$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`customer-nit:${ctx.orgId}`}))::text`;
        await checkCustomerTaxId({ ...ctx, db: tx }, data.taxId);
      }
      const c = await tx.customer.create({ data });
      await extra?.(tx, c.id);
      return c;
    })
    : await ctx.db.customer.create({ data });
  await emitEvent(ctx, "CustomerCreated", "customer", customer.id, { name: customer.name, ...opts.eventPayload });
  return customer;
}

/** Campos personalizados obligatorios que el cliente tiene vacíos (para pedir completarlos). */
export async function missingRequiredFields(ctx: ExecContext, values: Record<string, unknown>) {
  return (await getFieldDefs(ctx.db, "customer")).filter((d) => d.required && (values[d.key] == null || values[d.key] === "")).map((d) => d.label);
}

export async function updateCustomer(ctx: ExecContext, id: string, raw: unknown, extra?: CustomerTxExtra) {
  const parsed = CustomerInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(zodErrors(parsed.error));
  const cfDefs = await getFieldDefs(ctx.db, "customer");
  const cf = validateCustomFields(cfDefs, parsed.data.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);
  const before = await ctx.db.customer.findUnique({ where: { id } });
  if (!before) throw new ValidationError({ id: "Cliente no encontrado" });
  const clean = (v: string | null) => (v ?? "").replace(/[\s.]/g, "").toUpperCase() || null;
  // El NIT se revisa si cambió: los datos viejos no bloquean editar otros campos
  parsed.data.taxId = clean(parsed.data.taxId) === clean(before.taxId) ? before.taxId : await checkCustomerTaxId(ctx, parsed.data.taxId, id);
  await checkCustomerRefs(ctx, parsed.data, before);
  const { dataConsent, dataConsentChannel, dataConsentAt, ...rest } = parsed.data;
  const data = { ...rest, ...consentData({ dataConsent, dataConsentChannel, dataConsentAt }, before), customFields: cf.values as object };
  const customer = extra
    ? await ctx.db.$transaction(async (t) => {
      const tx = t as unknown as TenantDb;
      const c = await tx.customer.update({ where: { id }, data });
      await extra(tx, id);
      return c;
    })
    : await ctx.db.customer.update({ where: { id }, data });
  await emitEvent(ctx, "CustomerUpdated", "customer", id, { before: { name: before.name, customFields: before.customFields } });
  return customer;
}

/** Documentos que siguen abiertos con el cliente: impiden archivarlo. */
export async function customerOpenDocs(ctx: ExecContext, id: string) {
  const [quotes, orders, invoices, opportunities] = await Promise.all([
    ctx.db.quote.count({ where: { customerId: id, status: { notIn: ["rejected", "converted", "canceled", "cancelled", "lost"] } } }),
    ctx.db.salesOrder.count({ where: { customerId: id, status: { notIn: ["done", "canceled", "cancelled"] } } }),
    ctx.db.invoice.count({ where: { customerId: id, status: "issued", balance: { gt: 0 } } }),
    ctx.db.opportunity.count({ where: { customerId: id, status: { notIn: ["won", "lost"] } } }),
  ]);
  return { quotes, orders, invoices, opportunities };
}

/** Archiva (o restaura) el cliente. No se archiva con cotizaciones, pedidos, facturas por cobrar u oportunidades abiertas. */
export async function setCustomerArchived(ctx: ExecContext, id: string, archived: boolean) {
  const c = await ctx.db.customer.findUnique({ where: { id }, select: { id: true, name: true, status: true } });
  if (!c) throw new ValidationError({ id: "Cliente no encontrado" });
  if (archived) {
    const open = await customerOpenDocs(ctx, id);
    const parts = [
      open.quotes && `${open.quotes} cotización${open.quotes === 1 ? "" : "es"} abierta${open.quotes === 1 ? "" : "s"}`,
      open.orders && `${open.orders} pedido${open.orders === 1 ? "" : "s"} sin terminar`,
      open.invoices && `${open.invoices} factura${open.invoices === 1 ? "" : "s"} por cobrar`,
      open.opportunities && `${open.opportunities} oportunidad${open.opportunities === 1 ? "" : "es"} abierta${open.opportunities === 1 ? "" : "s"}`,
    ].filter(Boolean);
    if (parts.length) throw new ValidationError({ status: `No se puede archivar: tiene ${parts.join(", ")}. Ciérralos primero.` });
  }
  const status = archived ? "ARCHIVED" : "ACTIVE";
  if (c.status === status) return c;
  const r = await ctx.db.customer.update({ where: { id }, data: { status } });
  await emitEvent(ctx, "CustomerUpdated", "customer", id, { before: { status: c.status }, after: { status } });
  await addActivity(ctx, "customer", id, archived ? "Cliente archivado" : "Cliente restaurado", "TRACKING");
  return r;
}

export const OpportunityInput = z.object({
  title: z.string().trim().min(2, "El título es obligatorio"),
  customerId: opt,
  amount: z.coerce.number().min(0).default(0),
  ownerId: opt,
  expectedClose: opt,
});

export async function createOpportunity(ctx: ExecContext, raw: unknown) {
  const parsed = OpportunityInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(zodErrors(parsed.error));
  const d = parsed.data;
  if (d.customerId && !(await ctx.db.customer.findUnique({ where: { id: d.customerId }, select: { id: true } }))) throw new ValidationError({ customerId: "Cliente no encontrado" });
  await checkMember(ctx, d.ownerId);
  const wf = await getWorkflow(ctx.db, "opportunity");
  const opp = await ctx.db.opportunity.create({
    data: {
      organizationId: ctx.orgId, title: d.title, customerId: d.customerId, amount: d.amount, ownerId: d.ownerId ?? ctx.actorId,
      expectedClose: d.expectedClose ? new Date(d.expectedClose) : null, status: initialState(wf, "new"),
    },
  });
  await emitEvent(ctx, "LeadCreated", "opportunity", opp.id, { title: opp.title, amount: d.amount });
  return opp;
}

export async function logActivity(ctx: ExecContext, entityType: string, entityId: string, type: string, content: string) {
  await addActivity(ctx, entityType, entityId, content, type);
  if (entityType === "opportunity") {
    await ctx.db.opportunity.update({ where: { id: entityId }, data: { lastActivityAt: new Date() } });
  }
}
