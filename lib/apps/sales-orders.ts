import type { ExecContext } from "@/lib/core/context";
import { nextNumber } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { applyStatus, getWorkflow, initialState } from "@/lib/core/workflow";
import { addActivity } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { assertWholeQuantities, createTransfer, defaultWarehouse, operationType } from "./stock";
import { findBom } from "./manufacturing";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { checkRewardLines, consumeRewards, earnPoints, reverseMoves } from "./loyalty";
import { teamFor } from "./sales-extras";

/**
 * Pedidos de venta: confirmados desde una cotización o directamente.
 * Generan la orden de entrega (los kits se explotan en componentes),
 * siguen lo entregado y lo facturado según la política de cada producto.
 */
const num = (v: unknown) => Number(v ?? 0);

/** Precio según lista de precios: regla de producto > categoría > general, mayor cantidad mínima aplicable. */
export async function priceFor(ctx: ExecContext, pricelistId: string | null | undefined, productId: string, qty: number) {
  const p = await ctx.db.product.findUniqueOrThrow({ where: { id: productId } });
  const base = num(p.price);
  if (!pricelistId) return base;
  const pl = await ctx.db.pricelist.findUnique({ where: { id: pricelistId }, include: { items: true } });
  if (!pl) return base;
  const candidates = pl.items
    .filter((i) => num(i.minQty) <= qty && (i.productId === productId || (!i.productId && i.category && i.category === p.category) || (!i.productId && !i.category)))
    .sort((a, b) => (a.productId ? 0 : a.category ? 1 : 2) - (b.productId ? 0 : b.category ? 1 : 2) || num(b.minQty) - num(a.minQty));
  const rule = candidates[0];
  if (!rule) return base;
  if (rule.fixedPrice !== null) return num(rule.fixedPrice);
  return Math.round(base * (1 - num(rule.discountPct) / 100) * 100) / 100;
}

/**
 * Productos de las líneas que llegan del navegador: deben ser de esta empresa. Con `pricing`, además,
 * los exentos o excluidos de IVA van al 0 % y la línea que trae el precio base toma el de la lista de precios.
 */
export async function checkLineProducts<T extends { kind?: string; productId?: string | null; unitPrice: number; quantity: number; taxRate?: number }>(
  ctx: ExecContext, lines: T[], pricing?: { pricelistId?: string | null },
): Promise<T[]> {
  const isProduct = (l: T) => (l.kind ?? "PRODUCT") === "PRODUCT" && !!l.productId;
  const ids = [...new Set(lines.filter(isProduct).map((l) => l.productId!))];
  if (!ids.length) return lines;
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: ids } }, select: { id: true, price: true, vatType: true } })).map((p) => [p.id, p]));
  if (products.size !== ids.length) throw new ValidationError({ lines: "Hay productos que no existen en esta empresa" });
  if (!pricing) return lines;
  return Promise.all(lines.map(async (l) => {
    if (!isProduct(l)) return l;
    const p = products.get(l.productId!)!;
    const unitPrice = pricing.pricelistId && Number(l.unitPrice) === num(p.price) ? await priceFor(ctx, pricing.pricelistId, p.id, Number(l.quantity)) : l.unitPrice;
    return { ...l, unitPrice, ...(p.vatType !== "TAXED" ? { taxRate: 0 } : {}) };
  }));
}

type LineIn = {
  kind?: string; productId?: string | null; description: string; quantity: number; unitPrice: number; discountPct?: number; taxRate?: number;
  rewardCardId?: string | null; rewardPoints?: number | null;
};

type OrderInput = Parameters<typeof placeSalesOrder>[1];

export async function createSalesOrder(ctx: ExecContext, d: OrderInput) {
  return (await placeSalesOrder(ctx, d)).so;
}

/** Crea el pedido; `existing` = la cotización ya tenía pedido y se devolvió ese. */
async function placeSalesOrder(ctx: ExecContext, d: {
  customerId: string; lines: LineIn[]; warehouseId?: string; pricelistId?: string | null; paymentTermId?: string | null;
  quoteId?: string | null; commitmentAt?: string | Date | null; taxExempt?: boolean; customFields?: Record<string, unknown>; ownerId?: string | null;
  teamId?: string | null; paymentMethod?: string | null; channel?: string | null; campaignId?: string | null;
}) {
  const customer = await ctx.db.customer.findUnique({ where: { id: d.customerId } });
  if (!customer) throw new ValidationError({ customerId: "Cliente no encontrado" });
  // Referencias que llegan del formulario: todas de esta empresa
  if (d.pricelistId && !(await ctx.db.pricelist.findUnique({ where: { id: d.pricelistId }, select: { id: true } }))) throw new ValidationError({ pricelistId: "Lista de precios no encontrada" });
  if (d.paymentTermId) {
    const t = await ctx.db.paymentTerm.findUnique({ where: { id: d.paymentTermId }, select: { customerId: true } });
    if (!t) throw new ValidationError({ paymentTermId: "Condición de pago no encontrada" });
    if (t.customerId && t.customerId !== d.customerId) throw new ValidationError({ paymentTermId: "Esa condición de pago es de otro cliente" });
  }
  if (d.warehouseId && !(await ctx.db.warehouse.findFirst({ where: { id: d.warehouseId, active: true }, select: { id: true } }))) throw new ValidationError({ warehouseId: "Almacén no encontrado" });
  // Secciones y notas se conservan (cantidad 0); productos y descuentos necesitan valor
  const lines = d.lines.filter((l) => l.kind === "SECTION" || l.kind === "NOTE" ? !!l.description?.trim() : l.kind === "DISCOUNT" ? num(l.unitPrice) < 0 : l.quantity > 0);
  if (!lines.some((l) => (l.kind ?? "PRODUCT") === "PRODUCT")) throw new ValidationError({ lines: "Agrega al menos una línea" });
  await assertWholeQuantities(ctx, lines.filter((l) => (l.kind ?? "PRODUCT") === "PRODUCT"));
  const rows = lines.map((l, position) => {
    const kind = l.kind ?? "PRODUCT";
    if (kind === "SECTION" || kind === "NOTE") return { ...l, kind, position, productId: null, quantity: 0, unitPrice: 0, discountPct: 0, taxRate: 0, total: 0, rewardCardId: null, rewardPoints: null };
    if (kind === "PRODUCT" && l.unitPrice < 0) throw new ValidationError({ lines: `Precio inválido en "${l.description}"` });
    const disc = kind === "DISCOUNT" ? 0 : num(l.discountPct);
    const qty = kind === "DISCOUNT" ? 1 : l.quantity;
    const total = Math.round(qty * l.unitPrice * (1 - disc / 100) * 100) / 100;
    return { ...l, kind, position, quantity: qty, discountPct: disc, taxRate: d.taxExempt ? 0 : num(l.taxRate ?? (kind === "DISCOUNT" ? 0 : 19)), total, rewardCardId: kind === "DISCOUNT" ? l.rewardCardId || null : null, rewardPoints: kind === "DISCOUNT" && l.rewardCardId ? num(l.rewardPoints) : null };
  });
  const subtotal = Math.round(rows.reduce((s, l) => s + l.total, 0) * 100) / 100;
  const tax = Math.round(rows.reduce((s, l) => s + (l.total * l.taxRate) / 100, 0) * 100) / 100;
  if (subtotal + tax < 0) throw new ValidationError({ lines: "Los descuentos no pueden superar el total" });
  await checkLineProducts(ctx, rows);
  await checkRewardLines(ctx, d.customerId, rows);
  if (d.teamId && !(await ctx.db.salesTeam.findUnique({ where: { id: d.teamId }, select: { id: true } }))) throw new ValidationError({ teamId: "Equipo no encontrado" });
  if (d.campaignId && !(await ctx.db.campaign.findUnique({ where: { id: d.campaignId }, select: { id: true } }))) throw new ValidationError({ campaignId: "Campaña no encontrada" });
  const ownerId = d.ownerId || ctx.actorId;
  const wf = await getWorkflow(ctx.db, "sales_order");
  const wh = d.warehouseId ? { id: d.warehouseId } : await defaultWarehouse(ctx).catch(() => null);
  if (!wh) throw new ValidationError({ warehouseId: "Configura un almacén para despachar pedidos" });

  const teamId = d.teamId || (await teamFor(ctx, ownerId));
  const result = await ctx.db.$transaction(async (tx) => {
    const db = tx as unknown as typeof ctx.db;
    if (d.quoteId) {
      // Una cotización da un solo pedido, aunque dos personas (o una automatización) la conviertan a la vez
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`quote-so:${d.quoteId}`}))::text`;
      const already = await db.salesOrder.findFirst({ where: { quoteId: d.quoteId } });
      if (already) return { so: already, existing: true };
    }
    const created = await db.salesOrder.create({
      data: {
        organizationId: ctx.orgId, number: await nextNumber(db, ctx.orgId, "PV"), customerId: d.customerId, quoteId: d.quoteId ?? null,
        warehouseId: wh.id, pricelistId: d.pricelistId ?? customer.pricelistId, paymentTermId: d.paymentTermId ?? customer.paymentTermId,
        status: initialState(wf, "confirmed"), subtotal, tax, total: subtotal + tax, ownerId, teamId, paymentMethod: d.paymentMethod || null, channel: d.channel || null, campaignId: d.campaignId || null,
        commitmentAt: d.commitmentAt ? new Date(d.commitmentAt) : null, taxExempt: !!d.taxExempt, customFields: (d.customFields ?? {}) as object,
        lines: { create: rows.map((l) => ({ kind: l.kind, position: l.position, productId: l.productId || null, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, discountPct: l.discountPct, taxRate: l.taxRate, total: l.total, rewardCardId: l.rewardCardId, rewardPoints: l.rewardPoints })) },
      },
    });
    // Cupones, puntos y tarjetas regalo se descuentan en la misma transacción: si no alcanzan, no se crea el pedido
    await consumeRewards(ctx, rows, { type: "sales_order", id: created.id, number: created.number }, db);
    return { so: created, existing: false };
  });
  const so = result.so;
  if (result.existing) return result;
  await earnPoints(ctx, d.customerId, subtotal + tax, { type: "sales_order", id: so.id, number: so.number });
  await emitEvent(ctx, "SalesOrderConfirmed", "sales_order", so.id, { number: so.number, total: subtotal + tax });
  // Si el flujo lo deja en otro estado (p. ej. por aprobar), la entrega se genera cuando quede confirmado
  if (so.status === "confirmed") await createDelivery(ctx, so.id);
  await recomputeInvoiceStatus(ctx, so.id);
  return result;
}

async function carryCustomFields(ctx: ExecContext, values: Record<string, unknown> | null) {
  const keys = new Set((await getFieldDefs(ctx.db, "sales_order")).map((d) => d.key));
  return Object.fromEntries(Object.entries(values ?? {}).filter(([k]) => keys.has(k)));
}

/** Acción CREATE_SALES_ORDER: convierte la cotización en pedido. */
export async function salesOrderFromQuote(ctx: ExecContext, quoteId: string) {
  const exists = await ctx.db.salesOrder.findFirst({ where: { quoteId } });
  if (exists) return exists;
  const q = await ctx.db.quote.findUniqueOrThrow({ where: { id: quoteId }, include: { lines: { orderBy: { position: "asc" } } } });
  const { so, existing } = await placeSalesOrder(ctx, {
    customerId: q.customerId, quoteId: q.id, pricelistId: q.pricelistId, paymentTermId: q.paymentTermId, ownerId: q.ownerId,
    teamId: q.teamId, paymentMethod: q.paymentMethod, channel: q.channel,
    // Campos de Studio con la misma clave en cotización y pedido (p. ej. datos de despacho) pasan al pedido
    customFields: await carryCustomFields(ctx, q.customFields as Record<string, unknown>),
    // Secciones, notas y descuentos pasan al pedido igual que en la cotización
    lines: q.lines.map((l) => ({ kind: l.kind, productId: l.productId, description: l.description, quantity: num(l.quantity), unitPrice: num(l.unitPrice), discountPct: num(l.discountPct), taxRate: num(l.taxRate), rewardCardId: l.rewardCardId, rewardPoints: l.rewardPoints === null ? null : num(l.rewardPoints) })),
  });
  if (existing) return so;
  // Si la cotización ya se facturó directamente (acción «Crear factura» sobre la cotización), el pedido nace facturado: no se factura dos veces
  const legacy = await ctx.db.invoice.findFirst({ where: { quoteId: q.id, salesOrderId: null, type: "OUT_INVOICE", status: { not: "void" } } });
  if (legacy) {
    await ctx.db.invoice.update({ where: { id: legacy.id }, data: { salesOrderId: so.id } });
    const lines = await ctx.db.salesOrder.findUniqueOrThrow({ where: { id: so.id }, include: { lines: true } });
    for (const l of lines.lines) await ctx.db.salesOrderLine.update({ where: { id: l.id }, data: { invoicedQty: l.quantity } });
    await recomputeInvoiceStatus(ctx, so.id);
    await addActivity(ctx, "sales_order", so.id, `Ya facturado en ${legacy.number} desde la cotización`);
  }
  await addActivity(ctx, "quote", q.id, `Convertida en pedido ${so.number}`);
  return so;
}


/** Genera la entrega de lo pendiente. Kits: se entregan sus componentes. */
export async function createDelivery(ctx: ExecContext, soId: string) {
  const so = await ctx.db.salesOrder.findUniqueOrThrow({ where: { id: soId }, include: { lines: true, customer: true } });
  // Solo se entrega lo de un pedido confirmado (uno cancelado o en borrador no despacha mercancía)
  if (so.status !== "confirmed") throw new ValidationError({ status: "Solo se generan entregas de pedidos confirmados" });
  const open = await ctx.db.transfer.findFirst({ where: { sourceType: "sales_order", sourceId: so.id, status: { notIn: ["done", "canceled"] } } });
  if (open) return open;
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: so.lines.map((l) => l.productId ?? "") } } })).map((p) => [p.id, p]));
  const lines: { productId: string; quantity: number; description?: string; sourceLineId: string }[] = [];
  for (const l of so.lines) {
    const p = l.productId ? products.get(l.productId) : undefined;
    const pending = num(l.quantity) - num(l.deliveredQty);
    if (!p || pending <= 0) continue;
    const kit = p.kind !== "SERVICE" ? await findBom(ctx, p.id, "KIT") : null;
    if (kit && kit.type === "KIT") {
      kit.lines.forEach((c, i) => {
        const perUnit = num(c.quantity) / num(kit.quantity);
        // sourceLineId = línea|cantidad por unidad|¿cuenta para lo entregado?
        lines.push({ productId: c.componentId, quantity: pending * perUnit, description: `${p.name} (kit)`, sourceLineId: `${l.id}|${perUnit}|${i === 0 ? 1 : 0}` });
      });
    } else if (p.kind === "GOODS") {
      lines.push({ productId: p.id, quantity: pending, description: l.description, sourceLineId: `${l.id}|1|1` });
    }
  }
  if (!lines.length) return null;
  const op = await operationType(ctx, so.warehouseId, "DELIVERY");
  const t = await createTransfer(ctx, { operationTypeId: op.id, lines, origin: so.number, sourceType: "sales_order", sourceId: so.id, partnerName: so.customer.name, scheduledAt: so.commitmentAt ?? undefined });
  // Doble clic: si otra petición creó su entrega al mismo tiempo, queda la primera y esta se cancela (aún no mueve nada)
  const first = await ctx.db.transfer.findFirst({ where: { sourceType: "sales_order", sourceId: so.id, status: { notIn: ["done", "canceled"] } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  if (first && first.id !== t.id) {
    await ctx.db.transfer.updateMany({ where: { id: t.id, status: { notIn: ["done", "canceled"] } }, data: { status: "canceled" } });
    return first;
  }
  await addActivity(ctx, "sales_order", so.id, `Entrega ${t.number} generada`);
  return t;
}

/**
 * Recalcula lo entregado de cada línea a partir de las entregas validadas (idempotente).
 * Un kit cuenta como entregado solo en la proporción del componente MÁS atrasado.
 */
export async function onDeliveryDone(ctx: ExecContext, soId: string, _moved?: { sourceLineId: string | null; qty: number }[]) {
  const so = await ctx.db.salesOrder.findUniqueOrThrow({ where: { id: soId }, include: { lines: true } });
  const deliveries = await ctx.db.transfer.findMany({ where: { sourceType: "sales_order", sourceId: so.id, status: "done" }, include: { lines: true } });
  // por línea del pedido → por componente: unidades de kit equivalentes entregadas
  const perLine = new Map<string, Map<string, number>>();
  for (const l of deliveries.flatMap((t) => t.lines)) {
    if (!l.sourceLineId) continue;
    const [lineId, perUnit] = l.sourceLineId.split("|");
    const byComp = perLine.get(lineId) ?? new Map<string, number>();
    byComp.set(l.productId, (byComp.get(l.productId) ?? 0) + num(l.doneQty) / Number(perUnit || 1));
    perLine.set(lineId, byComp);
  }
  for (const line of so.lines) {
    const byComp = perLine.get(line.id);
    if (!byComp) continue;
    const kit = line.productId ? await findBom(ctx, line.productId, "KIT") : null;
    const expected = kit && kit.type === "KIT" ? kit.lines.map((c) => c.componentId) : [line.productId!];
    const delivered = Math.min(...expected.map((pid) => byComp.get(pid) ?? 0));
    await ctx.db.salesOrderLine.update({ where: { id: line.id }, data: { deliveredQty: Math.round(delivered * 1000) / 1000 } });
  }
  const fresh = await ctx.db.salesOrder.findUniqueOrThrow({ where: { id: soId }, include: { lines: true } });
  const goods = new Set((await ctx.db.product.findMany({ where: { id: { in: fresh.lines.map((l) => l.productId ?? "") }, kind: { not: "SERVICE" } }, select: { id: true } })).map((p) => p.id));
  const tracked = fresh.lines.filter((l) => l.productId && goods.has(l.productId));
  const full = tracked.every((l) => num(l.deliveredQty) >= num(l.quantity) - 1e-6);
  const any = tracked.some((l) => num(l.deliveredQty) > 0) || deliveries.length > 0;
  await ctx.db.salesOrder.update({ where: { id: so.id }, data: { deliveryStatus: full ? "full" : any ? "partial" : "none" } });
  await emitEvent(ctx, "DeliveryDone", "sales_order", so.id, { number: so.number, full });
  await recomputeInvoiceStatus(ctx, so.id);
}

/** Cantidad facturable por línea según política: lo pedido o lo entregado. */
export async function invoiceableLines(ctx: ExecContext, soId: string) {
  const so = await ctx.db.salesOrder.findUniqueOrThrow({ where: { id: soId }, include: { lines: true } });
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: so.lines.map((l) => l.productId ?? "") } } })).map((p) => [p.id, p]));
  return so.lines.map((l) => {
    const p = l.productId ? products.get(l.productId) : undefined;
    const base = p?.invoicePolicy === "DELIVERY" && p.kind !== "SERVICE" ? num(l.deliveredQty) : num(l.quantity);
    return { line: l, qty: Math.max(0, Math.round((base - num(l.invoicedQty)) * 1000) / 1000) };
  });
}

export async function recomputeInvoiceStatus(ctx: ExecContext, soId: string) {
  const rows = await invoiceableLines(ctx, soId);
  const allInvoiced = rows.every((r) => num(r.line.invoicedQty) >= num(r.line.quantity) - 1e-6);
  // El remanente de una línea de descuento no deja el pedido «por facturar»: se factura con los productos
  const toInvoice = rows.some((r) => r.line.kind !== "DISCOUNT" && r.qty > 0);
  const some = rows.some((r) => num(r.line.invoicedQty) > 0);
  const invoiceStatus = allInvoiced ? "invoiced" : toInvoice ? "to_invoice" : some ? "partial" : "none";
  const so = await ctx.db.salesOrder.update({ where: { id: soId }, data: { invoiceStatus } });
  if (invoiceStatus === "invoiced" && (so.deliveryStatus === "full" || !(await ctx.db.transfer.count({ where: { sourceType: "sales_order", sourceId: soId } }))) && so.status === "confirmed") {
    await applyStatus(ctx, "sales_order", so.id, "done", "Entregado y facturado");
  }
}

/**
 * Pedido cancelado: devuelve al cliente los puntos, cupones y saldo de tarjeta regalo que usó
 * y le quita los puntos que ganó con él (idempotente). Lo llama applyStatus al pasar a «canceled».
 */
export async function onSalesOrderCanceled(ctx: ExecContext, soId: string) {
  const so = await ctx.db.salesOrder.findUnique({ where: { id: soId }, select: { id: true, number: true, status: true } });
  if (!so || so.status !== "canceled") return 0;
  const n = await reverseMoves(ctx, "sales_order", so.id, so.number);
  if (n) await addActivity(ctx, "sales_order", so.id, "Puntos y recompensas del pedido revertidos por la cancelación");
  return n;
}
