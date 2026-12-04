import { z } from "zod";
import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { getFieldDefs, validateCustomFields } from "@/lib/core/custom-fields";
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
  customFields: z.record(z.string(), z.unknown()).default({}),
});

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
  const cf = validateCustomFields(await getFieldDefs(ctx.db, "customer"), parsed.data.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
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
  const cf = validateCustomFields(await getFieldDefs(ctx.db, "customer"), parsed.data.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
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
