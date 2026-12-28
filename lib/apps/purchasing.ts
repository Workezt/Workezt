import { z } from "zod";
import type { ExecContext } from "@/lib/core/context";
import { nextNumber } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { copRate, parseDateKey } from "@/lib/core/parse";
import { checkFieldReferences, getFieldDefs, validateCustomFields } from "@/lib/core/custom-fields";
import { applyStatus, getWorkflow, initialState, statusChangedEvent } from "@/lib/core/workflow";
import { addActivity } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { unitAllowsDecimals } from "./units";
import { validPriceWhere } from "./supplier-prices";
import { assertWholeQuantities, cancelTransfer, cancelTransfersOf, createTransfer, defaultWarehouse, moveNow, operationType, virtualLocation } from "./stock";
import { sumLines } from "./invoicing";
import { getProfile } from "./tax/fiscal";

/**
 * Compras: Requisición → (aprobación) → Solicitud de cotización → Orden de compra
 * (aprobación por monto configurable en el workflow) → Recepción → Factura de proveedor.
 */
const num = (v: unknown) => Number(v ?? 0);
const issues = (e: z.ZodError) => Object.fromEntries(e.issues.map((i) => [i.path.join("."), i.message]));

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** Fecha del formulario ("2026-03-31") o ISO completa; vacío = sin fecha. */
function dateOf(raw: string | null | undefined, field: string) {
  if (!raw) return null;
  const key = parseDateKey(raw.slice(0, 10));
  if (!key) throw new ValidationError({ [field]: "La fecha no es válida" });
  return new Date(key);
}

/** Los productos y la bodega del documento existen en esta empresa y siguen activos. */
async function checkLinks(ctx: ExecContext, lines: { productId?: string | null; quantity: unknown }[], warehouseId?: string | null) {
  const ids = [...new Set(lines.map((l) => l.productId).filter((x): x is string => !!x))];
  const found = ids.length ? await ctx.db.product.findMany({ where: { id: { in: ids } }, select: { name: true, kind: true } }) : [];
  if (found.length !== ids.length) throw new ValidationError({ lines: "Uno de los productos ya no existe" });
  // Un combo no tiene existencias propias: no se puede recibir ni facturar por recepción. Se compran sus componentes.
  const combo = found.find((p) => p.kind === "COMBO");
  if (combo) throw new ValidationError({ lines: `${combo.name} es un combo: compra los productos que lo forman` });
  await assertWholeQuantities(ctx, lines);
  if (warehouseId && !(await ctx.db.warehouse.findFirst({ where: { id: warehouseId, active: true }, select: { id: true } }))) throw new ValidationError({ warehouseId: "La bodega no existe o está archivada" });
}

// ───────── Requisiciones ─────────
export const RequisitionInput = z.object({
  area: z.string().trim().optional(),
  neededBy: z.string().optional(),
  suggestedSupplier: z.string().trim().optional(),
  warehouseId: z.string().optional(),
  notes: z.string().optional(),
  lines: z.array(z.object({
    productId: z.string().optional().nullable(),
    description: z.string().trim().min(1, "Descripción requerida"),
    quantity: z.coerce.number().positive("Cantidad debe ser > 0"),
    unitPrice: z.coerce.number().min(0, "Costo inválido").default(0),
  })).min(1, "Agrega al menos un producto"),
  customFields: z.record(z.string(), z.unknown()).default({}),
});

/** Total estimado de una requisición (cantidad × costo estimado). */
export const requisitionEstimate = (lines: { quantity: unknown; estimatedCost: unknown }[]) =>
  Math.round(lines.reduce((s, l) => s + num(l.quantity) * num(l.estimatedCost), 0) * 100) / 100;

export async function createRequisition(ctx: ExecContext, raw: unknown) {
  const p = RequisitionInput.safeParse(raw);
  if (!p.success) throw new ValidationError(issues(p.error));
  const cfDefs = await getFieldDefs(ctx.db, "requisition");
  const cf = validateCustomFields(cfDefs, p.data.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);
  await checkLinks(ctx, p.data.lines, p.data.warehouseId);
  const neededBy = dateOf(p.data.neededBy, "neededBy");
  const wf = await getWorkflow(ctx.db, "requisition");
  const r = await ctx.db.requisition.create({
    data: {
      organizationId: ctx.orgId, number: await nextNumber(ctx.db, ctx.orgId, "RQ"), requesterId: ctx.actorId!,
      area: p.data.area || null, neededBy,
      suggestedSupplier: p.data.suggestedSupplier || null, warehouseId: p.data.warehouseId || null, notes: p.data.notes || null,
      status: initialState(wf, "draft"), customFields: cf.values as object,
      lines: { create: p.data.lines.map((l) => ({ productId: l.productId || null, description: l.description, quantity: l.quantity, estimatedCost: l.unitPrice })) },
    },
  });
  await emitEvent(ctx, "RequisitionCreated", "requisition", r.id, { number: r.number, area: r.area });
  return r;
}

/** Corrige una requisición en borrador (por ejemplo, una rechazada que se reabrió). */
export async function updateRequisition(ctx: ExecContext, id: string, raw: unknown) {
  const p = RequisitionInput.safeParse(raw);
  if (!p.success) throw new ValidationError(issues(p.error));
  const cfDefs = await getFieldDefs(ctx.db, "requisition");
  const cf = validateCustomFields(cfDefs, p.data.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);
  await ctx.db.requisition.findUniqueOrThrow({ where: { id } });
  await checkLinks(ctx, p.data.lines, p.data.warehouseId);
  const neededBy = dateOf(p.data.neededBy, "neededBy");
  await ctx.db.$transaction(async (tx) => {
    const c = await tx.requisition.updateMany({
      where: { id, status: "draft" },
      data: { area: p.data.area || null, neededBy, suggestedSupplier: p.data.suggestedSupplier || null, warehouseId: p.data.warehouseId || null, notes: p.data.notes || null, customFields: cf.values as object },
    });
    if (c.count !== 1) throw new ValidationError({ status: "Solo se editan requisiciones que no se han enviado a aprobación" });
    await tx.requisitionLine.deleteMany({ where: { requisitionId: id } });
    await tx.requisitionLine.createMany({ data: p.data.lines.map((l) => ({ requisitionId: id, productId: l.productId || null, description: l.description, quantity: l.quantity, estimatedCost: l.unitPrice })) });
  });
  await addActivity(ctx, "requisition", id, "Requisición editada", "TRACKING");
}

/**
 * ¿El proveedor cobra IVA? Un proveedor «no responsable de IVA» (RUT) no puede cobrarlo: sus líneas van al 0 %.
 * Sin datos tributarios guardados se asume responsable (como en las retenciones).
 */
export async function supplierChargesVat(ctx: ExecContext, supplierId: string) {
  const p = await getProfile(ctx, "supplier", supplierId);
  return p?.vatRegime !== "NO_RESPONSABLE_IVA";
}

/** Un proveedor archivado no se elige para compras nuevas (una solicitud que ya lo tenía puede seguir con él). */
async function activeSupplier(ctx: ExecContext, supplierId: string, keep?: string) {
  const s = await ctx.db.supplier.findUnique({ where: { id: supplierId }, select: { name: true, active: true } });
  if (!s) throw new ValidationError({ supplierId: "Proveedor no encontrado" });
  if (!s.active && supplierId !== keep) throw new ValidationError({ supplierId: `${s.name} está archivado: restáuralo en Proveedores para comprarle` });
}

/** Genera una solicitud de cotización a partir de una requisición aprobada. */
export async function rfqFromRequisition(ctx: ExecContext, requisitionId: string, supplierId: string) {
  await activeSupplier(ctx, supplierId);
  const r = await ctx.db.requisition.findUniqueOrThrow({ where: { id: requisitionId }, include: { lines: true } });
  if (r.status !== "approved") throw new ValidationError({ status: "La requisición debe estar aprobada" });
  // Una compra cancelada que se volvió a borrador sigue viva: no se pide dos veces lo mismo
  const live = await ctx.db.purchaseOrder.findFirst({ where: { requisitionId: r.id, status: { not: "canceled" } }, select: { number: true } });
  if (live) throw new ValidationError({ status: `Esta requisición ya tiene la compra ${live.number} activa. Cancélala antes de pedirla a otro proveedor.` });
  const ids = r.lines.map((l) => l.productId ?? "");
  const [found, deals] = await Promise.all([
    ctx.db.product.findMany({ where: { id: { in: ids } } }),
    ctx.db.supplierPrice.findMany({ where: { supplierId, productId: { in: ids }, ...validPriceWhere() } }),
  ]);
  const products = new Map(found.map((p) => [p.id, p])), deal = new Map(deals.map((d) => [d.productId, num(d.price)]));
  // Se aparta antes de crear: dos personas (o un doble clic) no generan dos solicitudes de la misma requisición
  const claimed = await ctx.db.requisition.updateMany({ where: { id: r.id, status: "approved" }, data: { status: "ordered" } });
  if (claimed.count !== 1) throw new ValidationError({ status: "Otra persona ya generó la solicitud de esta requisición. Recarga la página." });
  try {
    const po = await createPurchaseOrder(ctx, {
      supplierId, warehouseId: r.warehouseId ?? (await defaultWarehouse(ctx)).id, requisitionId: r.id, origin: r.number,
      expectedAt: r.neededBy?.toISOString(),
      lines: r.lines.map((l) => {
        const p = l.productId ? products.get(l.productId) : undefined;
        return { productId: l.productId, description: l.description, quantity: num(l.quantity), unitPrice: (l.productId && deal.get(l.productId)) || num(p?.cost) || num(l.estimatedCost), taxRate: num(p?.taxRate ?? 19) };
      }),
    });
    await addActivity(ctx, "requisition", r.id, `Solicitud de cotización ${po.number} creada`, "TRACKING");
    await emitEvent(ctx, "RequisitionStatusChanged", "requisition", r.id, { from: "approved", to: "ordered" });
    return po;
  } catch (e) {
    await ctx.db.requisition.updateMany({ where: { id: r.id, status: "ordered" }, data: { status: "approved" } });
    throw e;
  }
}

/** Compra cancelada: si la requisición se queda sin compra viva, vuelve a «aprobada» para pedirla a otro proveedor. */
export async function onPurchaseCanceled(ctx: ExecContext, poId: string) {
  const po = await ctx.db.purchaseOrder.findUnique({ where: { id: poId }, select: { number: true, requisitionId: true } });
  if (!po?.requisitionId || (await ctx.db.purchaseOrder.count({ where: { requisitionId: po.requisitionId, status: { not: "canceled" } } }))) return;
  const back = await ctx.db.requisition.updateMany({ where: { id: po.requisitionId, status: "ordered" }, data: { status: "approved" } });
  if (back.count) await addActivity(ctx, "requisition", po.requisitionId, `${po.number} se canceló: la requisición queda aprobada para comprarla de nuevo`, "TRACKING");
}

// ───────── Órdenes de compra ─────────
export const PurchaseOrderInput = z.object({
  supplierId: z.string().min(1, "Selecciona un proveedor"),
  warehouseId: z.string().min(1, "Selecciona el almacén de destino"),
  requisitionId: z.string().optional().nullable(),
  origin: z.string().optional().nullable(),
  expectedAt: z.string().optional().nullable(),
  notes: z.string().optional(),
  /** Vacío = el plazo de pago del proveedor */
  paymentTermId: z.string().optional().nullable(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Moneda inválida").default("COP"),
  /** TRM: pesos por unidad de la moneda (solo si no es COP) */
  exchangeRate: z.coerce.number().optional().nullable(),
  deliveryAddress: z.string().trim().max(300).optional().nullable(),
  terms: z.string().trim().max(4000).optional().nullable(),
  lines: z.array(z.object({
    productId: z.string().optional().nullable(),
    description: z.string().trim().min(1, "Descripción requerida"),
    quantity: z.coerce.number().positive("Cantidad debe ser > 0"),
    unitPrice: z.coerce.number().min(0, "Precio inválido"),
    taxRate: z.coerce.number().min(0).max(100).default(19),
    discountPct: z.coerce.number().min(0, "Descuento inválido").max(100, "El descuento no puede pasar de 100 %").default(0),
    /** Solo cuenta en líneas libres: un producto ya dice si es servicio */
    isService: z.coerce.boolean().default(false),
  })).min(1, "Agrega al menos una línea"),
  customFields: z.record(z.string(), z.unknown()).default({}),
});

/** Precio unitario con el descuento de la línea, al centavo (es el precio que llega a la factura del proveedor). */
export const netUnitPrice = (unitPrice: number, discountPct = 0) => Math.round(unitPrice * (1 - discountPct / 100) * 100) / 100;

/**
 * Totales con el mismo redondeo de las facturas (sumLines de Facturación): precio a 2 decimales,
 * subtotal = cantidad × precio neto e IVA redondeado por línea. Así la orden y sus facturas suman lo mismo.
 */
function totals<T extends { quantity: number; unitPrice: number; taxRate: number; discountPct?: number }>(lines: T[]) {
  const t = sumLines(lines.map((l) => ({ quantity: l.quantity, unitPrice: netUnitPrice(l.unitPrice, l.discountPct ?? 0), taxRate: l.taxRate })));
  const rows = lines.map((l, i) => ({ ...l, unitPrice: Math.round(l.unitPrice * 100) / 100, discountPct: l.discountPct ?? 0, total: t.rows[i].subtotal }));
  return { rows, subtotal: t.subtotal, tax: t.tax, total: t.total };
}

/** Datos de cabecera comunes a crear y editar: plazo de pago, moneda/TRM, entrega, condiciones e IVA del proveedor. */
async function headerOf(ctx: ExecContext, d: z.infer<typeof PurchaseOrderInput>) {
  const supplier = await ctx.db.supplier.findUniqueOrThrow({ where: { id: d.supplierId }, select: { paymentTermId: true } });
  const paymentTermId = d.paymentTermId || supplier.paymentTermId || null;
  if (paymentTermId && !(await ctx.db.paymentTerm.findUnique({ where: { id: paymentTermId }, select: { id: true } }))) throw new ValidationError({ paymentTermId: "El plazo de pago no existe" });
  const currency = d.currency || "COP";
  const exchangeRate = currency === "COP" ? null : Number(d.exchangeRate ?? 0);
  if (exchangeRate !== null && !(exchangeRate > 0)) throw new ValidationError({ exchangeRate: `Escribe la TRM: cuántos pesos vale 1 ${currency}` });
  // Proveedor no responsable de IVA: no cobra IVA, todas las líneas al 0 %
  const vat = await supplierChargesVat(ctx, d.supplierId);
  const lines = d.lines.map((l) => ({ ...l, taxRate: vat ? l.taxRate : 0, isService: !l.productId && l.isService }));
  return {
    lines,
    data: { paymentTermId, currency, exchangeRate: exchangeRate ? Math.round(exchangeRate * 10000) / 10000 : null, deliveryAddress: d.deliveryAddress || null, terms: d.terms || null },
  };
}

const lineData = (l: ReturnType<typeof totals>["rows"][number] & { productId?: string | null; description: string; isService?: boolean }) => ({
  productId: l.productId || null, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, taxRate: l.taxRate, discountPct: l.discountPct, isService: !!l.isService, total: l.total,
});

export async function createPurchaseOrder(ctx: ExecContext, raw: unknown) {
  const p = PurchaseOrderInput.safeParse(raw);
  if (!p.success) throw new ValidationError(issues(p.error));
  const d = p.data;
  await activeSupplier(ctx, d.supplierId);
  if (d.requisitionId && !(await ctx.db.requisition.findUnique({ where: { id: d.requisitionId }, select: { id: true } }))) throw new ValidationError({ requisitionId: "La requisición no existe" });
  const cfDefs = await getFieldDefs(ctx.db, "purchase_order");
  const cf = validateCustomFields(cfDefs, d.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);
  await checkLinks(ctx, d.lines, d.warehouseId);
  const expectedAt = dateOf(d.expectedAt, "expectedAt");
  const h = await headerOf(ctx, d);
  const t = totals(h.lines);
  const wf = await getWorkflow(ctx.db, "purchase_order");
  const po = await ctx.db.purchaseOrder.create({
    data: {
      organizationId: ctx.orgId, number: await nextNumber(ctx.db, ctx.orgId, "OC"), supplierId: d.supplierId, warehouseId: d.warehouseId,
      requisitionId: d.requisitionId || null, origin: d.origin || null, expectedAt, notes: d.notes, ...h.data,
      status: initialState(wf, "draft"), subtotal: t.subtotal, tax: t.tax, total: t.total, ownerId: ctx.actorId, customFields: cf.values as object,
      lines: { create: t.rows.map(lineData) },
    },
  });
  await emitEvent(ctx, "PurchaseOrderCreated", "purchase_order", po.id, { number: po.number, total: t.total });
  return po;
}

/** Corrige una solicitud antes de confirmarla: respuesta del proveedor, cantidades, fecha o bodega. */
export async function updatePurchaseOrder(ctx: ExecContext, id: string, raw: unknown) {
  const p = PurchaseOrderInput.safeParse(raw);
  if (!p.success) throw new ValidationError(issues(p.error));
  const d = p.data;
  const before = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id } });
  if (!["draft", "sent"].includes(before.status)) throw new ValidationError({ status: "Solo se editan solicitudes que no se han confirmado" });
  await activeSupplier(ctx, d.supplierId, before.supplierId);
  const cfDefs = await getFieldDefs(ctx.db, "purchase_order");
  const cf = validateCustomFields(cfDefs, d.customFields);
  if (!cf.ok) throw new ValidationError(cf.errors);
  // Campos Usuario/Relación: solo personas y registros de esta empresa
  const cfRefs = await checkFieldReferences(ctx.db, cfDefs, cf.values);
  if (Object.keys(cfRefs).length) throw new ValidationError(cfRefs);
  await checkLinks(ctx, d.lines, d.warehouseId);
  const expectedAt = dateOf(d.expectedAt, "expectedAt");
  const h = await headerOf(ctx, d);
  const t = totals(h.lines);
  await ctx.db.$transaction(async (tx) => {
    const c = await tx.purchaseOrder.updateMany({
      where: { id, status: { in: ["draft", "sent"] } },
      data: { supplierId: d.supplierId, warehouseId: d.warehouseId, expectedAt, notes: d.notes ?? null, ...h.data, subtotal: t.subtotal, tax: t.tax, total: t.total, customFields: cf.values as object },
    });
    if (c.count !== 1) throw new ValidationError({ status: "La solicitud cambió de estado. Recarga la página." });
    await tx.purchaseOrderLine.deleteMany({ where: { purchaseOrderId: id } });
    await tx.purchaseOrderLine.createMany({ data: t.rows.map((l) => ({ purchaseOrderId: id, ...lineData(l) })) });
  });
  const cop = (v: number) => v.toLocaleString("es-CO", { maximumFractionDigits: 0 });
  await addActivity(ctx, "purchase_order", id, num(before.total) === t.total ? "Solicitud editada" : `Solicitud editada · total ${cop(num(before.total))} → ${cop(t.total)}`, "TRACKING");
}

/** Recalcula los totales de la orden con sus líneas (después de cerrar lo pendiente o de una devolución con nota crédito). */
export async function refreshTotals(ctx: ExecContext, poId: string) {
  const po = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { lines: true } });
  const t = totals(po.lines.map((l) => ({ quantity: num(l.quantity), unitPrice: num(l.unitPrice), taxRate: num(l.taxRate), discountPct: num(l.discountPct) })));
  for (const [i, l] of po.lines.entries()) await ctx.db.purchaseOrderLine.update({ where: { id: l.id }, data: { total: t.rows[i].total } });
  await ctx.db.purchaseOrder.update({ where: { id: poId }, data: { subtotal: t.subtotal, tax: t.tax, total: t.total } });
}

/** El reabastecimiento agrupa necesidades en una SdC borrador por proveedor y almacén. */
export async function addToReplenishmentRfq(ctx: ExecContext, input: { supplierId: string; warehouseId: string; productId: string; description: string; quantity: number; unitPrice: number; taxRate: number }) {
  await activeSupplier(ctx, input.supplierId);
  // El precio pactado con el proveedor manda sobre el costo del producto
  const [deal, product] = await Promise.all([
    ctx.db.supplierPrice.findFirst({ where: { supplierId: input.supplierId, productId: input.productId, ...validPriceWhere() }, select: { price: true, minQty: true } }),
    ctx.db.product.findUnique({ where: { id: input.productId }, select: { unit: true } }),
  ]);
  // Lo calculado (faltantes de una receta, reglas) puede dar fracciones: lo que no se fracciona se compra completo, hacia arriba
  const quantity = unitAllowsDecimals(product?.unit) ? input.quantity : Math.ceil(input.quantity - 1e-9);
  // Proveedor no responsable de IVA: la línea va al 0 %
  const d = { ...input, quantity, unitPrice: num(deal?.price) || input.unitPrice, taxRate: (await supplierChargesVat(ctx, input.supplierId)) ? input.taxRate : 0 };
  // El proveedor no vende menos de su compra mínima: la línea se pide por lo menos por esa cantidad
  const minQty = num(deal?.minQty);
  let po = await ctx.db.purchaseOrder.findFirst({ where: { supplierId: d.supplierId, warehouseId: d.warehouseId, status: "draft", origin: "Reabastecimiento" } });
  if (!po) {
    po = await createPurchaseOrder(ctx, {
      supplierId: d.supplierId, warehouseId: d.warehouseId, origin: "Reabastecimiento",
      lines: [{ productId: d.productId, description: d.description, quantity: Math.max(d.quantity, minQty), unitPrice: d.unitPrice, taxRate: d.taxRate }],
    });
    await addActivity(ctx, "purchase_order", po.id, "Creada automáticamente por una regla de reabastecimiento");
    return po;
  }
  const line = await ctx.db.purchaseOrderLine.findFirst({ where: { purchaseOrderId: po.id, productId: d.productId } });
  if (line) await ctx.db.purchaseOrderLine.update({ where: { id: line.id }, data: { quantity: Math.max(round3(num(line.quantity) + d.quantity), minQty) } });
  else await ctx.db.purchaseOrderLine.create({ data: { purchaseOrderId: po.id, productId: d.productId, description: d.description, quantity: Math.max(d.quantity, minQty), unitPrice: d.unitPrice, taxRate: d.taxRate, total: 0 } });
  await refreshTotals(ctx, po.id);
  return po;
}

/** Acción de workflow CREATE_RECEIPT: genera la recepción de lo pendiente por recibir. */
export async function createReceipt(ctx: ExecContext, poId: string) {
  const po = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { lines: true, supplier: true } });
  const open = await ctx.db.transfer.findFirst({ where: { sourceType: "purchase_order", sourceId: po.id, status: { notIn: ["done", "canceled"] } } });
  if (open) return open;
  if (["draft", "sent", "to_approve", "canceled"].includes(po.status)) throw new ValidationError({ status: "Solo se reciben órdenes de compra confirmadas" });
  const goods = await ctx.db.product.findMany({ where: { id: { in: po.lines.map((l) => l.productId ?? "") }, kind: "GOODS" }, select: { id: true } });
  const goodIds = new Set(goods.map((g) => g.id));
  const lines = po.lines.filter((l) => l.productId && goodIds.has(l.productId) && num(l.quantity) > num(l.receivedQty))
    .map((l) => ({ productId: l.productId!, quantity: round3(num(l.quantity) - num(l.receivedQty)), description: l.description, sourceLineId: l.id }));
  if (lines.length === 0) return null;
  const op = await operationType(ctx, po.warehouseId, "RECEIPT");
  const t = await createTransfer(ctx, { operationTypeId: op.id, lines, origin: po.number, sourceType: "purchase_order", sourceId: po.id, partnerName: po.supplier.name, scheduledAt: po.expectedAt ?? undefined });
  // Dos clics a la vez: queda viva solo la primera recepción
  const [first] = await ctx.db.transfer.findMany({ where: { sourceType: "purchase_order", sourceId: po.id, status: { notIn: ["done", "canceled"] } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1 });
  if (first && first.id !== t.id) { await cancelTransfer(ctx, t.id); return first; }
  await addActivity(ctx, "purchase_order", po.id, `Recepción ${t.number} generada`);
  return t;
}

/** Cantidades por facturar: lo recibido de productos; lo pedido de servicios y líneas libres. */
export async function pendingToBill(ctx: ExecContext, lines: { productId: string | null; quantity: unknown; receivedQty: unknown; billedQty: unknown }[]) {
  const goods = new Set((await ctx.db.product.findMany({ where: { id: { in: lines.map((l) => l.productId ?? "") }, kind: { not: "SERVICE" } }, select: { id: true } })).map((p) => p.id));
  return round3(lines.reduce((s, l) => s + Math.max(0, (l.productId && goods.has(l.productId) ? num(l.receivedQty) : num(l.quantity)) - num(l.billedQty)), 0));
}

/**
 * El proveedor no entregará lo que falta: sin nada recibido ni facturado la orden se cancela;
 * con entregas parciales se cierra por lo que sí llegó y la recepción pendiente se anula.
 */
export async function closePurchaseOrder(ctx: ExecContext, poId: string, reason: string) {
  if (!reason.trim()) throw new ValidationError({ reason: "Escribe por qué se cierra la orden" });
  const po = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { lines: true } });
  if (po.status !== "purchase") throw new ValidationError({ status: "Solo se cierran órdenes de compra confirmadas que siguen abiertas" });
  const why = reason.trim().slice(0, 200);
  if (po.lines.every((l) => num(l.receivedQty) === 0 && num(l.billedQty) === 0)) {
    await applyStatus(ctx, "purchase_order", po.id, "canceled", why);
    return "canceled" as const;
  }
  await cancelTransfersOf(ctx, "purchase_order", po.id);
  const goods = new Set((await ctx.db.product.findMany({ where: { id: { in: po.lines.map((l) => l.productId ?? "") }, kind: "GOODS" }, select: { id: true } })).map((p) => p.id));
  const cut: string[] = [];
  for (const l of po.lines) {
    if (!l.productId || !goods.has(l.productId)) continue;
    const keep = Math.max(num(l.receivedQty), num(l.billedQty));
    if (num(l.quantity) <= keep) continue;
    cut.push(`${l.description}: pedidas ${num(l.quantity)}, quedan ${keep}`);
    await ctx.db.purchaseOrderLine.update({ where: { id: l.id }, data: { quantity: keep } });
  }
  await refreshTotals(ctx, po.id);
  const fresh = await ctx.db.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
  await ctx.db.purchaseOrder.update({ where: { id: po.id }, data: { receiptStatus: "full", billStatus: fresh.every((l) => num(l.billedQty) >= num(l.quantity)) ? "billed" : fresh.some((l) => num(l.billedQty) > 0) ? "partial" : "none" } });
  await addActivity(ctx, "purchase_order", po.id, `Pendiente cerrado: ${why}${cut.length ? ` · ${cut.join(" · ")}` : ""}`);
  await finishPurchase(ctx, po.id, "Cerrada por lo recibido");
  return "closed" as const;
}

/** Marca recibida la compra y, con ella, la requisición que la originó. */
export async function finishPurchase(ctx: ExecContext, poId: string, source: string) {
  await applyStatus(ctx, "purchase_order", poId, "received", source);
  const po = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: poId } });
  const r = po.requisitionId ? await ctx.db.requisition.findUnique({ where: { id: po.requisitionId } }) : null;
  // «approved» cubre las compras reabiertas antes de que existiera onPurchaseRevived (la requisición quedó aprobada)
  if (r && ["ordered", "approved"].includes(r.status)) await applyStatus(ctx, "requisition", r.id, "received", `Entregada (OC ${po.number})`);
}

/**
 * Una orden con algo recibido o facturado no se cancela (como los pedidos de venta): se devuelve la mercancía
 * o se cierra por lo recibido. Lo usa también el motor de workflow para los flujos que cada empresa editó.
 */
export async function assertPurchaseCancelable(ctx: ExecContext, poId: string) {
  const busy = await ctx.db.purchaseOrderLine.count({ where: { purchaseOrderId: poId, order: { organizationId: ctx.orgId }, OR: [{ receivedQty: { gt: 0 } }, { billedQty: { gt: 0 } }] } });
  if (busy) throw new ValidationError({ status: "La orden ya tiene mercancía recibida o facturada: ciérrala por lo recibido o devuelve la mercancía en lugar de cancelarla" });
}

/** Antes de revivir una compra cancelada: su requisición no puede tener ya otra compra viva (se pediría dos veces). */
export async function assertPurchaseRevivable(ctx: ExecContext, poId: string) {
  const po = await ctx.db.purchaseOrder.findUnique({ where: { id: poId }, select: { requisitionId: true } });
  if (!po?.requisitionId) return;
  const live = await ctx.db.purchaseOrder.findFirst({ where: { requisitionId: po.requisitionId, id: { not: poId }, status: { not: "canceled" } }, select: { number: true } });
  if (live) throw new ValidationError({ status: `La requisición de esta compra ya se pidió en ${live.number}. Cancela esa compra antes de reabrir esta.` });
}

/** Compra cancelada que vuelve a borrador: su requisición vuelve a «pedida» para que se cierre al recibir. */
export async function onPurchaseRevived(ctx: ExecContext, poId: string) {
  const po = await ctx.db.purchaseOrder.findUnique({ where: { id: poId }, select: { number: true, requisitionId: true } });
  if (!po?.requisitionId) return;
  const back = await ctx.db.requisition.updateMany({ where: { id: po.requisitionId, status: "approved" }, data: { status: "ordered" } });
  if (back.count) {
    await addActivity(ctx, "requisition", po.requisitionId, `${po.number} se reabrió: la requisición vuelve a quedar pedida`, "TRACKING");
    await emitEvent(ctx, "RequisitionStatusChanged", "requisition", po.requisitionId, { from: "approved", to: "ordered" });
  }
}

/** Cancela una solicitud u orden aún no confirmada (borrador, enviada o por aprobar), aunque el flujo de la empresa no traiga ese botón. */
export async function cancelPurchaseOrder(ctx: ExecContext, poId: string, reason: string) {
  const why = reason.trim().slice(0, 200);
  if (!why) throw new ValidationError({ reason: "Escribe por qué se cancela" });
  const po = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, select: { status: true } });
  if (!["draft", "sent", "to_approve"].includes(po.status)) throw new ValidationError({ status: "Esta orden ya no se cancela desde aquí: ciérrala por lo recibido" });
  await assertPurchaseCancelable(ctx, poId);
  await applyStatus(ctx, "purchase_order", poId, "canceled", `Cancelada: ${why}`);
}

/** Compra solo de servicios o líneas libres: no hay recepción, termina cuando se factura completa. */
export async function onPurchaseBilled(ctx: ExecContext, poId: string) {
  const po = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { lines: true } });
  if (po.status !== "purchase" || po.billStatus !== "billed") return;
  if (await ctx.db.product.count({ where: { id: { in: po.lines.map((l) => l.productId ?? "") }, kind: "GOODS" } })) return;
  await ctx.db.purchaseOrder.update({ where: { id: po.id }, data: { receiptStatus: "full" } });
  await finishPurchase(ctx, po.id, "Servicio facturado");
}

/**
 * Devolución al proveedor (dañado, equivocado, vencido): sale del inventario y la orden vuelve a tener
 * esa cantidad pendiente, para recibir la reposición o cerrarla.
 */
export async function returnToSupplier(ctx: ExecContext, poId: string, qty: Record<string, number>, reason: string) {
  if (!reason.trim()) throw new ValidationError({ reason: "Escribe el motivo de la devolución" });
  const po = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { lines: true, supplier: true } });
  if (!["purchase", "received"].includes(po.status)) throw new ValidationError({ status: "Solo se devuelve mercancía de órdenes confirmadas" });
  const back = po.lines.map((l) => ({ l, q: round3(Number(qty[l.id] ?? 0)) })).filter((x) => x.q !== 0);
  if (!back.length) throw new ValidationError({ quantity: "Indica cuánto vas a devolver" });
  for (const { l, q } of back) {
    if (!(q > 0) || !l.productId) throw new ValidationError({ quantity: `Cantidad inválida en ${l.description}` });
    if (q > num(l.receivedQty)) throw new ValidationError({ quantity: `De ${l.description} solo se han recibido ${num(l.receivedQty)}` });
  }
  // Se descuenta lo recibido primero: dos devoluciones a la vez no pueden pasar de lo que llegó
  await ctx.db.$transaction(async (tx) => {
    for (const { l, q } of back) {
      const c = await tx.purchaseOrderLine.updateMany({ where: { id: l.id, receivedQty: l.receivedQty }, data: { receivedQty: { decrement: q } } });
      if (c.count !== 1) throw new ValidationError({ quantity: "Lo recibido cambió mientras devolvías. Recarga la página." });
    }
  });
  let number: string;
  try {
    const [op, supplierLoc] = await Promise.all([operationType(ctx, po.warehouseId, "DELIVERY"), virtualLocation(ctx, "SUPPLIER")]);
    const t = await moveNow(ctx, {
      operationTypeId: op.id, destLocationId: supplierLoc.id, origin: `Devolución ${po.number}: ${reason.trim().slice(0, 120)}`, sourceType: "purchase_return", sourceId: po.id, partnerName: po.supplier.name,
      lines: back.map(({ l, q }) => ({ productId: l.productId!, quantity: q, description: l.description, sourceLineId: l.id })),
    });
    number = t.number;
  } catch (e) {
    for (const { l, q } of back) await ctx.db.purchaseOrderLine.update({ where: { id: l.id }, data: { receivedQty: { increment: q } } });
    throw e;
  }
  const fresh = await ctx.db.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
  await ctx.db.purchaseOrder.update({ where: { id: po.id }, data: { status: "purchase", receiptStatus: fresh.some((l) => num(l.receivedQty) > 0) ? "partial" : "none" } });
  // Recibida → vuelve a orden abierta. No pasa por applyStatus: eso la «confirmaría» otra vez (fecha de confirmación,
  // precios pactados y el evento PurchaseOrderConfirmed). Sí deja el cambio de estado en la actividad y su evento.
  if (po.status !== "purchase") {
    await addActivity(ctx, "purchase_order", po.id, `Estado: Recibida → Orden de compra · Devolución ${number} al proveedor`, "TRACKING");
    await emitEvent(ctx, statusChangedEvent("purchase_order"), "purchase_order", po.id, { from: po.status, to: "purchase" });
  }
  const overbilled = fresh.some((l) => l.productId && num(l.billedQty) > num(l.receivedQty));
  await addActivity(ctx, "purchase_order", po.id, `Devolución ${number} al proveedor: ${back.map(({ l, q }) => `${q} × ${l.description}`).join(", ")} · ${reason.trim()}${overbilled ? " · Ya estaba facturado: pide la nota crédito al proveedor" : ""}`);
  return { number, overbilled };
}

/**
 * Gancho: recepción validada → cantidades recibidas, costo promedio y estado de la OC.
 * Inventario lo llama DENTRO de la transacción del movimiento (`finish: false`) para que la mercancía y la orden
 * queden al día juntas; cerrar la orden y la requisición va después, con `finishReceipt`.
 */
export async function onReceiptDone(ctx: ExecContext, poId: string, moved: { sourceLineId: string | null; qty: number }[], opts: { finish?: boolean } = {}) {
  for (const m of moved) {
    if (!m.sourceLineId) continue;
    // La línea es hija de la orden (no lleva empresa): se exige que sea de ESTA orden, ya validada por tenantDb
    await ctx.db.purchaseOrderLine.updateMany({ where: { id: m.sourceLineId, purchaseOrderId: poId, order: { organizationId: ctx.orgId } }, data: { receivedQty: { increment: m.qty } } });
  }
  await updateAverageCost(ctx, poId, moved);
  const po = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { lines: true } });
  const goods = new Set((await ctx.db.product.findMany({ where: { id: { in: po.lines.map((l) => l.productId ?? "") }, kind: "GOODS" }, select: { id: true } })).map((p) => p.id));
  const tracked = po.lines.filter((l) => l.productId && goods.has(l.productId));
  const full = tracked.every((l) => num(l.receivedQty) >= num(l.quantity));
  const any = tracked.some((l) => num(l.receivedQty) > 0);
  await ctx.db.purchaseOrder.update({ where: { id: po.id }, data: { receiptStatus: full ? "full" : any ? "partial" : "none" } });
  if (opts.finish !== false && full && po.status === "purchase") await finishPurchase(ctx, po.id, "Recepción completa");
}

/** Después de la recepción: si la orden quedó recibida completa, se cierra (y su requisición). */
export async function finishReceipt(ctx: ExecContext, poId: string) {
  const po = await ctx.db.purchaseOrder.findUnique({ where: { id: poId }, select: { id: true, status: true, receiptStatus: true } });
  if (po?.status === "purchase" && po.receiptStatus === "full") await finishPurchase(ctx, po.id, "Recepción completa");
}

/**
 * Costo promedio ponderado: cada recepción de compra recalcula el costo del producto con lo que
 * había y lo que entra al precio de la orden (sin IVA, que se descuenta como impuesto):
 * costo = (existencia previa × costo actual + recibido × precio) / (existencia previa + recibido).
 * Sin existencia previa (o negativa) el costo pasa a ser el precio de compra. Solo bienes con inventario.
 * Se llama dentro de la transacción de la recepción: la existencia previa sale de las ubicaciones (ya con lo recibido),
 * con el producto bloqueado para que dos recepciones simultáneas no calculen sobre el mismo costo.
 */
export async function updateAverageCost(ctx: ExecContext, poId: string, moved: { sourceLineId: string | null; qty: number }[]) {
  const lineIds = moved.filter((m) => m.sourceLineId && m.qty > 0).map((m) => m.sourceLineId!);
  if (!lineIds.length) return;
  const po = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, select: { number: true, currency: true, exchangeRate: true } });
  const rate = copRate(po); // el costo del producto siempre va en pesos
  const lines = await ctx.db.purchaseOrderLine.findMany({ where: { id: { in: lineIds }, purchaseOrderId: poId }, select: { id: true, productId: true, unitPrice: true, discountPct: true } });
  // Agrupa por producto (una orden puede traer el mismo producto en varias líneas)
  const byProduct = new Map<string, { qty: number; value: number }>();
  for (const m of moved) {
    const l = lines.find((x) => x.id === m.sourceLineId);
    if (!l?.productId || m.qty <= 0) continue;
    const acc = byProduct.get(l.productId) ?? { qty: 0, value: 0 };
    acc.qty += m.qty;
    acc.value += m.qty * netUnitPrice(num(l.unitPrice), num(l.discountPct)) * rate; // precio neto, con el descuento de la línea
    byProduct.set(l.productId, acc);
  }
  if (!byProduct.size) return;
  const ids = [...byProduct.keys()].sort();
  // Bloquea los productos (en orden, sin cambiar nada) y lee el costo ya bloqueado
  await ctx.db.product.updateMany({ where: { id: { in: ids }, kind: "GOODS" }, data: { cost: { increment: 0 } } });
  const products = await ctx.db.product.findMany({ where: { id: { in: ids }, kind: "GOODS" }, select: { id: true, cost: true } });
  // Existencia propia: bodegas y lo que va en camino entre ellas (ya incluye lo recién recibido)
  const own = (await ctx.db.location.findMany({ where: { kind: { in: ["INTERNAL", "TRANSIT"] } }, select: { id: true } })).map((l) => l.id);
  const held = new Map((await ctx.db.stockQuant.groupBy({ by: ["productId"], where: { productId: { in: ids }, locationId: { in: own } }, _sum: { quantity: true } })).map((r) => [r.productId, num(r._sum.quantity)]));
  for (const p of products) {
    const r = byProduct.get(p.id)!;
    if (r.value <= 0) continue; // regalos o líneas sin precio no bajan el costo a cero
    const before = Math.max(0, (held.get(p.id) ?? 0) - r.qty);
    const oldCost = num(p.cost);
    const cost = Math.round(((before > 0 && oldCost > 0 ? before * oldCost : 0) + r.value) / ((before > 0 && oldCost > 0 ? before : 0) + r.qty) * 100) / 100;
    if (cost === oldCost) continue;
    await ctx.db.product.update({ where: { id: p.id }, data: { cost } });
    await addActivity(ctx, "product", p.id, `Costo promedio actualizado con la recepción ${po.number}`, "TRACKING");
  }
}
