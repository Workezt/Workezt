import { parseDateKey } from "@/lib/core/parse";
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
import { checkRewardLines } from "./loyalty";
import { activePricelist, computeTotals, joinReasons, lineData, priceLines, priceReasons, salesSettings, type PricedLine } from "./sales-controls";
import { bogotaKey, endOfBogotaDay, validDayKey } from "@/lib/ui/quote-validity";

const LineInput = z.object({
  kind: z.enum(["PRODUCT", "SECTION", "NOTE", "DISCOUNT"]).default("PRODUCT"),
  productId: z.string().optional().nullable(),
  description: z.string().trim().min(1, "Descripción requerida"),
  quantity: z.coerce.number().default(0),
  // Negativo solo en líneas de descuento (se valida en priceLines). Sin precio: rige la lista de precios
  unitPrice: z.coerce.number().optional().nullable(),
  // Fuera de 0–100 se ajusta al límite (no se rechaza)
  discountPct: z.coerce.number().default(0).transform((v) => (Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0)),
  taxRate: z.coerce.number().min(0).max(100).optional(),
  rewardCardId: z.string().optional().nullable(),
  rewardPoints: z.coerce.number().min(0).optional().nullable(),
});

const text = (max: number) => z.string().trim().max(max).optional().nullable();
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
  customerPoRef: text(60), deliveryPlace: text(200), deliveryTime: text(120),
  globalDiscountPct: z.coerce.number().min(0, "El descuento global va de 0 a 100 %").max(100, "El descuento global va de 0 a 100 %").default(0),
  commissionPct: z.coerce.number().min(0, "La comisión va de 0 a 100 %").max(100, "La comisión va de 0 a 100 %").optional().nullable(),
  lines: z.array(LineInput).refine((ls) => ls.some((l) => l.kind === "PRODUCT"), "Agrega al menos un producto"),
  customFields: z.record(z.string(), z.unknown()).default({}),
});

type LineIn = z.infer<typeof LineInput>;

/**
 * Calcula líneas y totales sin consultar la base (sin productos): secciones y notas no suman; los descuentos restan.
 * Mismo redondeo de la factura (`sumLines`). Para guardar se usa `priceQuote`, que además resuelve precio e IVA en el servidor.
 */
export function computeQuoteLines(lines: LineIn[], defaultTax: number, globalPct = 0) {
  const rows: PricedLine[] = lines.map((l, position) => {
    if (l.kind === "SECTION" || l.kind === "NOTE") return { kind: l.kind, position, productId: null, description: l.description, quantity: 0, unitPrice: 0, discountPct: 0, taxRate: 0, rewardCardId: null, rewardPoints: null, listPrice: null, cost: null };
    if (l.kind === "DISCOUNT") {
      if (n(l.unitPrice) > 0) throw new ValidationError({ [`lines.${position}`]: `El descuento "${l.description}" debe ser negativo` });
      return { kind: "DISCOUNT", position, productId: null, description: l.description, quantity: 1, unitPrice: n(l.unitPrice), discountPct: 0, taxRate: l.taxRate ?? 0, rewardCardId: l.rewardCardId || null, rewardPoints: l.rewardCardId ? l.rewardPoints ?? null : null, listPrice: null, cost: null };
    }
    if (!(l.quantity > 0)) throw new ValidationError({ [`lines.${position}`]: `Cantidad inválida en "${l.description}"` });
    if (n(l.unitPrice) < 0) throw new ValidationError({ [`lines.${position}`]: `Precio inválido en "${l.description}"` });
    return { kind: "PRODUCT", position, productId: l.productId || null, description: l.description, quantity: l.quantity, unitPrice: n(l.unitPrice), discountPct: l.discountPct, taxRate: l.taxRate ?? defaultTax, rewardCardId: null, rewardPoints: null, listPrice: null, cost: null };
  });
  return computeTotals(rows, globalPct);
}

const n = (v: unknown) => Number(v ?? 0);

/** Precio, IVA y validaciones en el servidor + totales con sumLines + motivos de aprobación por precio (regla B). */
async function priceQuote(ctx: ExecContext, d: z.infer<typeof QuoteInput>, customer: { pricelistId: string | null }) {
  const pricelist = await activePricelist(ctx.db, [d.pricelistId, customer.pricelistId]);
  const priced = await priceLines(ctx, d.lines, { pricelist });
  const t = computeTotals(priced, d.globalDiscountPct);
  const { maxDiscountPct } = await salesSettings(ctx.orgId);
  return { t, reasons: priceReasons(priced, t.globalDiscountPct, maxDiscountPct) };
}

/** Fecha de vigencia elegida (AAAA-MM-DD) → fin de ese día en Bogotá. */
export function validUntilFrom(v: string | null | undefined) {
  if (!v) return null;
  const key = v.slice(0, 10);
  if (parseDateKey(key) !== key) throw new ValidationError({ validUntil: "Fecha de vigencia inválida" });
  return endOfBogotaDay(key);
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

const extraData = (d: z.infer<typeof QuoteInput>) => ({
  customerPoRef: d.customerPoRef || null, deliveryPlace: d.deliveryPlace || null, deliveryTime: d.deliveryTime || null,
  // Sin el campo (vendedor sin permiso de configuración), la comisión no cambia
  ...(d.commissionPct !== undefined ? { commissionPct: d.commissionPct } : {}),
});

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
  // Productos de la empresa, IVA del producto (exento/excluido = 0 %), precio de la lista vigente y totales como en la factura
  const pricelistId = d.pricelistId || customer.pricelistId;
  const { t, reasons } = await priceQuote(ctx, d, customer);
  await checkRewardLines(ctx, d.customerId, t.rows);
  const wf = await getWorkflow(ctx.db, "quote");
  const teamId = d.teamId || (await teamFor(ctx, ctx.actorId));

  const quote = await ctx.db.quote.create({
    data: {
      organizationId: ctx.orgId, number: await nextNumber(ctx.db, ctx.orgId, "COT"), customerId: d.customerId, notes: d.notes, terms: d.terms,
      validUntil: validUntilFrom(d.validUntil) ?? endOfBogotaDay(bogotaKey(Date.now() + 30 * 86400000)),
      paymentTermId: d.paymentTermId || customer.paymentTermId, pricelistId,
      status: initialState(wf, "draft"), subtotal: t.subtotal, tax: t.tax, total: t.total, ownerId: ctx.actorId,
      customFields: cf.values as object, teamId, paymentMethod: d.paymentMethod || null, channel: d.channel || null,
      ...extraData(d), globalDiscountPct: t.globalDiscountPct, approvalReasons: joinReasons(reasons),
      lines: { create: t.rows.map(lineData) },
    },
  });
  if (reasons.length) await addActivity(ctx, "quote", quote.id, `Requerirá aprobación al registrar la aceptación: ${reasons.join(" · ")}`, "TRACKING");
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
  const { t, reasons } = await priceQuote(ctx, d, customer);
  await checkRewardLines(ctx, d.customerId, t.rows);
  const cfDefs = await getFieldDefs(ctx.db, "quote");
  const cf = validateCustomFields(cfDefs, d.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);
  const validUntil = validUntilFrom(d.validUntil);

  // Solo si sigue editable: una aceptación o firma al mismo tiempo no se pisa
  const claimed = await ctx.db.quote.updateMany({ where: { id, status: { in: EDITABLE }, signedAt: null }, data: { updatedAt: new Date() } });
  if (claimed.count !== 1) throw new ValidationError({ status: "La cotización cambió mientras la editabas. Recarga la página." });
  await ctx.db.quote.update({
    where: { id },
    data: {
      customerId: d.customerId, notes: d.notes, terms: d.terms, validUntil,
      paymentTermId: d.paymentTermId || customer.paymentTermId, pricelistId, customFields: cf.values as object,
      // Nueva versión tras un rechazo en línea: el cliente puede volver a responder
      ...(before.declinedAt ? { declinedAt: null, declineReason: null } : {}),
      teamId: d.teamId === undefined ? before.teamId : d.teamId || null, paymentMethod: d.paymentMethod === undefined ? before.paymentMethod : d.paymentMethod || null,
      channel: d.channel === undefined ? before.channel : d.channel || null,
      ...extraData(d), globalDiscountPct: t.globalDiscountPct, approvalReasons: joinReasons(reasons),
      subtotal: t.subtotal, tax: t.tax, total: t.total,
      lines: { deleteMany: {}, create: t.rows.map(lineData) },
    },
  });
  const money = (v: unknown) => Number(v).toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
  const changes: string[] = [];
  if (before.customerId !== d.customerId) changes.push(`Cliente: ${before.customer.name} → ${customer.name}`);
  if (Number(before.total) !== t.total) changes.push(`Total: ${money(before.total)} → ${money(t.total)}`);
  const beforeCount = before.lines.filter((l) => l.kind === "PRODUCT").length, afterCount = t.rows.filter((l) => l.kind === "PRODUCT").length;
  if (beforeCount !== afterCount) changes.push(`Líneas de producto: ${beforeCount} → ${afterCount}`);
  if (validDayKey(before.validUntil) !== validDayKey(validUntil)) changes.push(`Vigencia: ${before.validUntil ? validDayKey(before.validUntil) : "—"} → ${validUntil ? validDayKey(validUntil) : "—"}`);
  if (Number(before.globalDiscountPct) !== t.globalDiscountPct) changes.push(`Descuento global: ${Number(before.globalDiscountPct)} % → ${t.globalDiscountPct} %`);
  if (before.declinedAt) changes.push("Nueva versión tras el rechazo del cliente: puede volver a responder en línea");
  if (reasons.length && reasons.join() !== (before.approvalReasons ?? "").split("\n").join()) changes.push(`Requerirá aprobación al registrar la aceptación: ${reasons.join(" · ")}`);
  for (const c of changes) await addActivity(ctx, "quote", id, c, "TRACKING");
  await emitEvent(ctx, "QuoteUpdated", "quote", id, { total: t.total });
  return { reasons };
}

/**
 * Acción «Crear factura» sobre una cotización: primero el pedido (con todos sus controles) y después la factura
 * del pedido (por líneas y según lo entregado). Solo cotizaciones aprobadas o ya convertidas; dos clics a la vez
 * dan una sola factura (el pedido es único por cotización y la factura reclama las líneas del pedido).
 */
export async function invoiceFromQuote(ctx: ExecContext, quoteId: string) {
  const q = await ctx.db.quote.findUniqueOrThrow({ where: { id: quoteId } });
  if (!["approved", "converted"].includes(q.status)) throw new ValidationError({ status: "Solo se facturan cotizaciones aprobadas o convertidas en pedido" });
  const existing = async () => ctx.db.invoice.findFirst({ where: { quoteId, type: "OUT_INVOICE", status: { not: "void" } }, orderBy: { issuedAt: "asc" } });
  const before = await existing();
  if (before) return before;
  const { salesOrderFromQuote } = await import("./sales-orders");
  const so = await salesOrderFromQuote(ctx, quoteId);
  if (so.status === "to_approve") throw new ValidationError({ status: `El pedido ${so.number} quedó pendiente de aprobación: se factura cuando lo aprueben` });
  try {
    return await (await import("./invoicing")).invoiceFromSalesOrder(ctx, so.id);
  } catch (e) {
    // Otra petición facturó el mismo pedido al tiempo: se devuelve esa factura
    const other = await existing();
    if (other) return other;
    throw e;
  }
}
