import { z } from "zod";
import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { nextNumber } from "@/lib/core/db";
import { checkFieldReferences, getFieldDefs, validateCustomFields } from "@/lib/core/custom-fields";
import { getWorkflow, initialState } from "@/lib/core/workflow";
import { ValidationError } from "./crm";
import { addActivity } from "@/lib/core/notify";
import { teamFor } from "./sales-extras";
import { assertWholeQuantities } from "./stock";
import { checkLineProducts } from "./sales-orders";
import { checkRewardLines } from "./loyalty";

const LineInput = z.object({
  kind: z.enum(["PRODUCT", "SECTION", "NOTE", "DISCOUNT"]).default("PRODUCT"),
  productId: z.string().optional().nullable(),
  description: z.string().trim().min(1, "Descripción requerida"),
  quantity: z.coerce.number().default(0),
  // Negativo solo en líneas de descuento (se valida en computeQuoteLines)
  unitPrice: z.coerce.number().default(0),
  discountPct: z.coerce.number().min(0).max(100).default(0),
  taxRate: z.coerce.number().min(0).max(100).optional(),
  rewardCardId: z.string().optional().nullable(),
  rewardPoints: z.coerce.number().min(0).optional().nullable(),
});

export const QuoteInput = z.object({
  customerId: z.string().min(1, "Selecciona un cliente"),
  notes: z.string().optional(),
  terms: z.string().optional(),
  validUntil: z.string().optional().nullable(),
  paymentTermId: z.string().optional().nullable(),
  pricelistId: z.string().optional().nullable(),
  taxRate: z.coerce.number().min(0).max(100).default(19),
  teamId: z.string().optional().nullable(),
  paymentMethod: z.string().max(60).optional().nullable(),
  channel: z.string().max(60).optional().nullable(),
  lines: z.array(LineInput).refine((ls) => ls.some((l) => l.kind === "PRODUCT"), "Agrega al menos un producto"),
  customFields: z.record(z.string(), z.unknown()).default({}),
});

type LineIn = z.infer<typeof LineInput>;

/** Calcula líneas y totales. Secciones y notas no suman; los descuentos (cupones, puntos, tarjeta regalo) restan. */
export function computeQuoteLines(lines: LineIn[], defaultTax: number) {
  const rows = lines.map((l, position) => {
    if (l.kind === "SECTION" || l.kind === "NOTE") return { ...l, position, productId: null, quantity: 0, unitPrice: 0, discountPct: 0, taxRate: 0, total: 0, rewardCardId: null, rewardPoints: null };
    if (l.kind === "DISCOUNT") {
      if (l.unitPrice > 0) throw new ValidationError({ [`lines.${position}`]: `El descuento "${l.description}" debe ser negativo` });
      const taxRate = l.taxRate ?? 0;
      return { ...l, position, productId: null, quantity: 1, discountPct: 0, taxRate, total: Math.round(l.unitPrice * 100) / 100, rewardCardId: l.rewardCardId || null, rewardPoints: l.rewardCardId ? l.rewardPoints ?? null : null };
    }
    if (!(l.quantity > 0)) throw new ValidationError({ [`lines.${position}`]: `Cantidad inválida en "${l.description}"` });
    if (l.unitPrice < 0) throw new ValidationError({ [`lines.${position}`]: `Precio inválido en "${l.description}"` });
    const taxRate = l.taxRate ?? defaultTax;
    const total = Math.round(l.quantity * l.unitPrice * (1 - l.discountPct / 100) * 100) / 100;
    return { ...l, position, productId: l.productId || null, taxRate, total, rewardCardId: null, rewardPoints: null };
  });
  const subtotal = Math.round(rows.reduce((s, l) => s + l.total, 0) * 100) / 100;
  const tax = Math.round(rows.reduce((s, l) => s + (l.total * l.taxRate) / 100, 0) * 100) / 100;
  if (subtotal + tax < 0) throw new ValidationError({ lines: "Los descuentos no pueden superar el total" });
  return { rows, subtotal, tax, total: Math.round((subtotal + tax) * 100) / 100 };
}

/** Las recompensas deben ser tarjetas de esta organización; el equipo también. */
async function checkRefs(ctx: ExecContext, d: { teamId?: string | null; customerId?: string; paymentTermId?: string | null; pricelistId?: string | null }) {
  // Escenario de pago: general o acordado con este mismo cliente
  if (d.paymentTermId) {
    const t = await ctx.db.paymentTerm.findUnique({ where: { id: d.paymentTermId }, select: { customerId: true } });
    if (!t) throw new ValidationError({ paymentTermId: "Condición de pago no encontrada" });
    if (t.customerId && t.customerId !== d.customerId) throw new ValidationError({ paymentTermId: "Esa condición de pago es de otro cliente" });
  }
  if (d.pricelistId && !(await ctx.db.pricelist.findUnique({ where: { id: d.pricelistId }, select: { id: true } }))) throw new ValidationError({ pricelistId: "Lista de precios no encontrada" });
  if (d.teamId && !(await ctx.db.salesTeam.findUnique({ where: { id: d.teamId }, select: { id: true } }))) throw new ValidationError({ teamId: "Equipo no encontrado" });
}

const parseQuote = (raw: unknown) => {
  const p = QuoteInput.safeParse(raw);
  if (!p.success) throw new ValidationError(Object.fromEntries(p.error.issues.map((i) => [i.path.join(".") || "lines", i.message])));
  return p.data;
};

export async function createQuote(ctx: ExecContext, raw: unknown) {
  const d = parseQuote(raw);
  await assertWholeQuantities(ctx, d.lines.filter((l) => l.kind === "PRODUCT"));
  const customer = await ctx.db.customer.findUnique({ where: { id: d.customerId } });
  if (!customer) throw new ValidationError({ customerId: "Cliente no encontrado" });
  const cfDefs = await getFieldDefs(ctx.db, "quote");
  const cf = validateCustomFields(cfDefs, d.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);
  await checkRefs(ctx, d);
  // Productos de la empresa, IVA según el producto (exento/excluido = 0 %) y precio de la lista del cliente
  const pricelistId = d.pricelistId || customer.pricelistId;
  const t = computeQuoteLines(await checkLineProducts(ctx, d.lines, { pricelistId }), d.taxRate);
  await checkRewardLines(ctx, d.customerId, t.rows);
  const wf = await getWorkflow(ctx.db, "quote");
  const teamId = d.teamId || (await teamFor(ctx, ctx.actorId));

  const quote = await ctx.db.quote.create({
    data: {
      organizationId: ctx.orgId, number: await nextNumber(ctx.db, ctx.orgId, "COT"), customerId: d.customerId, notes: d.notes, terms: d.terms,
      validUntil: d.validUntil ? new Date(d.validUntil) : new Date(Date.now() + 30 * 86400000),
      paymentTermId: d.paymentTermId || customer.paymentTermId, pricelistId,
      status: initialState(wf, "draft"), subtotal: t.subtotal, tax: t.tax, total: t.total, ownerId: ctx.actorId,
      customFields: cf.values as object, teamId, paymentMethod: d.paymentMethod || null, channel: d.channel || null,
      lines: { create: t.rows },
    },
  });
  await emitEvent(ctx, "QuoteCreated", "quote", quote.id, { number: quote.number, total: t.total });
  return quote;
}

const EDITABLE = ["draft", "sent"];

/** Edita una cotización abierta y deja trazabilidad de los cambios en el historial. */
export async function updateQuote(ctx: ExecContext, id: string, raw: unknown) {
  const before = await ctx.db.quote.findUniqueOrThrow({ where: { id }, include: { customer: true, lines: true } });
  if (!EDITABLE.includes(before.status)) throw new ValidationError({ status: "Solo se editan cotizaciones en borrador o enviadas" });
  // Lo que el cliente firmó no cambia por debajo: para otra versión, crea una cotización nueva
  if (before.signedAt) throw new ValidationError({ status: "El cliente ya aceptó y firmó esta cotización: no se puede modificar. Regístrala como aceptada o crea una nueva." });
  const d = parseQuote(raw);
  await assertWholeQuantities(ctx, d.lines.filter((l) => l.kind === "PRODUCT"));
  await checkRefs(ctx, d);
  const customer = await ctx.db.customer.findUnique({ where: { id: d.customerId } });
  if (!customer) throw new ValidationError({ customerId: "Cliente no encontrado" });
  const pricelistId = d.pricelistId || customer.pricelistId;
  const t = computeQuoteLines(await checkLineProducts(ctx, d.lines, { pricelistId }), d.taxRate);
  await checkRewardLines(ctx, d.customerId, t.rows);
  const cfDefs = await getFieldDefs(ctx.db, "quote");
  const cf = validateCustomFields(cfDefs, d.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);

  await ctx.db.quote.update({
    where: { id },
    data: {
      customerId: d.customerId, notes: d.notes, terms: d.terms, validUntil: d.validUntil ? new Date(d.validUntil) : null,
      paymentTermId: d.paymentTermId || customer.paymentTermId, pricelistId, customFields: cf.values as object,
      // Nueva versión tras un rechazo en línea: el cliente puede volver a responder
      ...(before.declinedAt ? { declinedAt: null, declineReason: null } : {}),
      teamId: d.teamId === undefined ? before.teamId : d.teamId || null, paymentMethod: d.paymentMethod === undefined ? before.paymentMethod : d.paymentMethod || null,
      channel: d.channel === undefined ? before.channel : d.channel || null,
      subtotal: t.subtotal, tax: t.tax, total: t.total,
      lines: { deleteMany: {}, create: t.rows },
    },
  });
  const money = (v: unknown) => Number(v).toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
  const changes: string[] = [];
  if (before.customerId !== d.customerId) changes.push(`Cliente: ${before.customer.name} → ${customer.name}`);
  if (Number(before.total) !== t.total) changes.push(`Total: ${money(before.total)} → ${money(t.total)}`);
  const beforeCount = before.lines.filter((l) => l.kind === "PRODUCT").length, afterCount = t.rows.filter((l) => l.kind === "PRODUCT").length;
  if (beforeCount !== afterCount) changes.push(`Líneas de producto: ${beforeCount} → ${afterCount}`);
  if ((before.validUntil?.toISOString().slice(0, 10) ?? "") !== (d.validUntil ?? "")) changes.push(`Vigencia: ${before.validUntil?.toLocaleDateString("es-CO") ?? "—"} → ${d.validUntil ? new Date(d.validUntil).toLocaleDateString("es-CO") : "—"}`);
  if (before.declinedAt) changes.push("Nueva versión tras el rechazo del cliente: puede volver a responder en línea");
  for (const c of changes) await addActivity(ctx, "quote", id, c, "TRACKING");
  await emitEvent(ctx, "QuoteUpdated", "quote", id, { total: t.total });
}

/** Al convertir una cotización en pedido se descuenta inventario y se emite la factura. */
export async function invoiceFromQuote(ctx: ExecContext, quoteId: string, dueDays = 30) {
  const q = await ctx.db.quote.findUniqueOrThrow({ where: { id: quoteId } });
  const exists = await ctx.db.invoice.findFirst({ where: { quoteId, type: "OUT_INVOICE", status: { not: "void" } } });
  if (exists) return exists;
  // Si ya es pedido, se factura el pedido (por líneas y según lo entregado): nunca las dos cosas
  const so = await ctx.db.salesOrder.findFirst({ where: { quoteId }, select: { id: true } });
  if (so) return (await import("./invoicing")).invoiceFromSalesOrder(ctx, so.id);
  const inv = await ctx.db.invoice.create({
    data: {
      organizationId: ctx.orgId, number: await nextNumber(ctx.db, ctx.orgId, "FV"), customerId: q.customerId, quoteId,
      subtotal: q.subtotal, tax: q.tax, total: q.total, balance: q.total, dueDate: new Date(Date.now() + dueDays * 86400000),
    },
  });
  await emitEvent(ctx, "InvoiceIssued", "invoice", inv.id, { number: inv.number, total: Number(q.total) });
  return inv;
}
