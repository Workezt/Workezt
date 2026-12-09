import { z } from "zod";
import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { checkFieldReferences, getFieldDefs, validateCustomFields } from "@/lib/core/custom-fields";
import { getWorkflow, initialState } from "@/lib/core/workflow";
import { addActivity } from "@/lib/core/notify";

export class ValidationError extends Error {
  constructor(public errors: Record<string, string>) {
    super(Object.values(errors).join(" · "));
  }
}

const opt = z.string().trim().optional().transform((v) => v || null);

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
});

/** Limpia, recorta y deduplica etiquetas (sin distinguir mayúsculas), máximo 20 de 40 caracteres. */
export function normalizeTags(raw: string[]) {
  const seen = new Map<string, string>();
  for (const t of raw.map((x) => x.trim().replace(/\s+/g, " ").slice(0, 40)).filter(Boolean)) if (!seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
  return [...seen.values()].slice(0, 20);
}

/** Todas las etiquetas de clientes en uso, ordenadas por frecuencia (para sugerir y filtrar). */
export async function customerTags(ctx: ExecContext) {
  const rows = await ctx.db.customer.findMany({ where: { NOT: { tags: { isEmpty: true } } }, select: { tags: true } });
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

export async function createCustomer(ctx: ExecContext, raw: unknown, firstContact?: ReturnType<typeof contactInput>) {
  const parsed = CustomerInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(zodErrors(parsed.error));
  const cfDefs = await getFieldDefs(ctx.db, "customer");
  const cf = validateCustomFields(cfDefs, parsed.data.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);
  const customer = await ctx.db.customer.create({
    data: {
      ...parsed.data, customFields: cf.values as object, organizationId: ctx.orgId,
      ...(firstContact && { contacts: { create: { ...firstContact, organizationId: ctx.orgId } } }),
    },
  });
  await emitEvent(ctx, "CustomerCreated", "customer", customer.id, { name: customer.name });
  return customer;
}

export async function updateCustomer(ctx: ExecContext, id: string, raw: unknown) {
  const parsed = CustomerInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(zodErrors(parsed.error));
  const cfDefs = await getFieldDefs(ctx.db, "customer");
  const cf = validateCustomFields(cfDefs, parsed.data.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);
  const before = await ctx.db.customer.findUniqueOrThrow({ where: { id } });
  const customer = await ctx.db.customer.update({ where: { id }, data: { ...parsed.data, customFields: cf.values as object } });
  await emitEvent(ctx, "CustomerUpdated", "customer", id, { before: { name: before.name, customFields: before.customFields } });
  return customer;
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
  const wf = await getWorkflow(ctx.db, "opportunity");
  const d = parsed.data;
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
