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
import type { TenantDb } from "@/lib/core/db";
import type { SalesOrder } from "@/lib/generated/prisma/client";
import { announceApproval, createApprovalRow } from "@/lib/core/approvals";
import {
  activePricelist, amountApproval, APPROVAL_ROLE, CLIENT_KEY, computeTotals, creditLock, creditReasons, joinReasons, lineData,
  priceLines, priceReasons, ruleprice, salesSettings, type RawLine,
} from "./sales-controls";

/**
 * Pedidos de venta: confirmados desde una cotización o directamente.
 * Generan la orden de entrega (los kits se explotan en componentes),
 * siguen lo entregado y lo facturado según la política de cada producto.
 */
const num = (v: unknown) => Number(v ?? 0);

/** Precio según la lista de precios vigente (o la lista por defecto): regla de producto > categoría > general, mayor cantidad mínima aplicable. */
export async function priceFor(ctx: ExecContext, pricelistId: string | null | undefined, productId: string, qty: number) {
  const p = await ctx.db.product.findUniqueOrThrow({ where: { id: productId } });
  return ruleprice(await activePricelist(ctx.db, [pricelistId]), p, qty);
}

/**
 * Productos de las líneas que llegan del navegador: deben ser de esta empresa. Con `pricing`, además,
 * precio de la lista vigente e IVA del producto (ver priceLines).
 */
export async function checkLineProducts<T extends { kind?: string; productId?: string | null; unitPrice: number; quantity: number; taxRate?: number; description?: string }>(
  ctx: ExecContext, lines: T[], pricing?: { pricelistId?: string | null },
): Promise<T[]> {
  const isProduct = (l: T) => (l.kind ?? "PRODUCT") === "PRODUCT" && !!l.productId;
  const ids = [...new Set(lines.filter(isProduct).map((l) => l.productId!))];
  if (!ids.length) return lines;
  const found = await ctx.db.product.count({ where: { id: { in: ids } } });
  if (found !== ids.length) throw new ValidationError({ lines: "Hay productos que no existen en esta empresa" });
  if (!pricing) return lines;
  const priced = await priceLines(ctx, lines.map((l) => ({ ...l, description: l.description ?? "" })), { pricelist: await activePricelist(ctx.db, [pricing.pricelistId]) });
  return lines.map((l, i) => ({ ...l, unitPrice: priced[i].unitPrice, taxRate: priced[i].taxRate }));
}

type LineIn = RawLine;

type OrderInput = {
  customerId: string; lines: LineIn[]; warehouseId?: string; pricelistId?: string | null; paymentTermId?: string | null;
  quoteId?: string | null; commitmentAt?: string | Date | null; taxExempt?: boolean; customFields?: Record<string, unknown>; ownerId?: string | null;
  teamId?: string | null; paymentMethod?: string | null; channel?: string | null; campaignId?: string | null;
  customerPoRef?: string | null; deliveryPlace?: string | null; deliveryTime?: string | null; globalDiscountPct?: number | null; commissionPct?: number | null;
  /** Clave del navegador (doble clic / reintento): el mismo envío devuelve el mismo pedido */
  clientKey?: string | null;
};

export async function createSalesOrder(ctx: ExecContext, d: OrderInput) {
  return (await placeSalesOrder(ctx, d)).so;
}

/** Igual que createSalesOrder, pero dice si el pedido quedó por aprobar y por qué. */
export async function placeOrder(ctx: ExecContext, d: OrderInput) {
  return placeSalesOrder(ctx, d);
}

const clean = (v: string | null | undefined, max: number) => (v ?? "").trim().slice(0, max) || null;
const pct = (v: unknown, field: string, label: string) => {
  if (v === null || v === undefined || v === "") return null;
  const x = Number(v);
  if (!Number.isFinite(x) || x < 0 || x > 100) throw new ValidationError({ [field]: `${label} va de 0 a 100 %` });
  return x;
};

/**
 * Crea el pedido con los mismos controles de la cotización: precio e IVA del servidor, totales como la factura,
 * monto que exige aprobación (pedido directo), precio mínimo (regla B) y cupo/mora (regla A, bajo candado por cliente).
 * Si algo exige aprobación, queda «Por aprobar»: no aparta ni entrega hasta que lo aprueben.
 * `existing` = ya existía (misma cotización o mismo envío del navegador) y se devolvió ese.
 */
async function placeSalesOrder(ctx: ExecContext, d: OrderInput & { skipPriceCheck?: boolean; keepPrices?: boolean }): Promise<{ so: SalesOrder; existing: boolean; reasons: string[] }> {
  const clientKey = d.clientKey || null;
  if (clientKey && !CLIENT_KEY.test(clientKey)) throw new ValidationError({ clientKey: "Clave de envío inválida" });
  const replay = async () => {
    const prev = clientKey ? await ctx.db.salesOrder.findFirst({ where: { clientKey } }) : null;
    if (!prev) return null;
    if (prev.customerId !== d.customerId) throw new ValidationError({ clientKey: "Clave de envío repetida" });
    // Reintento tras un fallo: completa lo que faltó (entrega, puntos) sin duplicar el pedido
    await finishOrder(ctx, prev, { replay: true });
    return { so: prev, existing: true, reasons: (prev.approvalReasons ?? "").split("\n").filter(Boolean) };
  };
  const again = await replay();
  if (again) return again;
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
  const globalPct = pct(d.globalDiscountPct, "globalDiscountPct", "El descuento global") ?? 0;
  const commissionPct = pct(d.commissionPct, "commissionPct", "La comisión");
  // Secciones y notas se conservan (cantidad 0) si tienen texto; los productos deben tener cantidad (cero o negativa se rechaza)
  const lines = d.lines.filter((l) => l.kind === "SECTION" || l.kind === "NOTE" ? !!l.description?.trim() : true);
  if (!lines.some((l) => (l.kind ?? "PRODUCT") === "PRODUCT")) throw new ValidationError({ lines: "Agrega al menos una línea" });
  await assertWholeQuantities(ctx, lines.filter((l) => (l.kind ?? "PRODUCT") === "PRODUCT"));
  const pricelistId = d.pricelistId ?? customer.pricelistId;
  const priced = await priceLines(ctx, lines, { pricelist: await activePricelist(ctx.db, [pricelistId]), taxExempt: !!d.taxExempt, keepPrices: d.keepPrices });
  const t = computeTotals(priced, globalPct);
  const rows = t.rows;
  await checkRewardLines(ctx, d.customerId, rows);
  if (d.teamId && !(await ctx.db.salesTeam.findUnique({ where: { id: d.teamId }, select: { id: true } }))) throw new ValidationError({ teamId: "Equipo no encontrado" });
  if (d.campaignId && !(await ctx.db.campaign.findUnique({ where: { id: d.campaignId }, select: { id: true } }))) throw new ValidationError({ campaignId: "Campaña no encontrada" });
  const ownerId = d.ownerId || ctx.actorId;
  const wf = await getWorkflow(ctx.db, "sales_order");
  const wh = d.warehouseId ? { id: d.warehouseId } : await defaultWarehouse(ctx).catch(() => null);
  if (!wh) throw new ValidationError({ warehouseId: "Configura un almacén para despachar pedidos" });
  // Controles previos (no dependen de otros pedidos): precio mínimo y, en pedido directo, el monto
  const { maxDiscountPct } = await salesSettings(ctx.orgId);
  const reasons = d.skipPriceCheck ? [] : priceReasons(priced, t.globalDiscountPct, maxDiscountPct);
  const amount = d.quoteId ? null : await amountApproval(ctx.db, t.total);
  if (amount) reasons.unshift(amount.reason);

  const teamId = d.teamId || (await teamFor(ctx, ownerId));
  let result: { so: SalesOrder; existing: boolean; reasons: string[]; approvalId?: string };
  try {
    result = await ctx.db.$transaction(async (t0) => {
      const tx = t0 as unknown as TenantDb;
      if (d.quoteId) {
        // Una cotización da un solo pedido, aunque dos personas (o una automatización) la conviertan a la vez
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`quote-so:${d.quoteId}`}))::text`;
        const already = await tx.salesOrder.findFirst({ where: { quoteId: d.quoteId } });
        if (already) return { so: already, existing: true, reasons: [] };
      }
      // Cupo: un pedido a la vez por cliente, así dos confirmaciones simultáneas no pasan las dos
      await creditLock(tx, ctx.orgId, d.customerId);
      if (clientKey) {
        const dup = await tx.salesOrder.findFirst({ where: { clientKey } });
        if (dup) return { so: dup, existing: true, reasons: [] };
      }
      const all = [...reasons, ...(await creditReasons(tx, d.customerId, t.total))];
      const status = all.length ? "to_approve" : initialState(wf, "confirmed");
      const created = await tx.salesOrder.create({
        data: {
          organizationId: ctx.orgId, number: await nextNumber(tx, ctx.orgId, "PV"), customerId: d.customerId, quoteId: d.quoteId ?? null,
          warehouseId: wh.id, pricelistId, paymentTermId: d.paymentTermId ?? customer.paymentTermId,
          status, subtotal: t.subtotal, tax: t.tax, total: t.total, ownerId, teamId, paymentMethod: d.paymentMethod || null, channel: d.channel || null, campaignId: d.campaignId || null,
          commitmentAt: d.commitmentAt ? new Date(d.commitmentAt) : null, taxExempt: !!d.taxExempt, customFields: (d.customFields ?? {}) as object,
          customerPoRef: clean(d.customerPoRef, 60), deliveryPlace: clean(d.deliveryPlace, 200), deliveryTime: clean(d.deliveryTime, 120),
          globalDiscountPct: t.globalDiscountPct, commissionPct, approvalReasons: joinReasons(all), clientKey,
          lines: { create: rows.map(lineData) },
        },
      });
      // Cupones, puntos y tarjetas regalo se descuentan en la misma transacción: si no alcanzan, no se crea el pedido
      // (si lo rechazan en la aprobación, el pedido se cancela y vuelven a la tarjeta)
      await consumeRewards(ctx, rows, { type: "sales_order", id: created.id, number: created.number }, tx);
      const approval = all.length ? await createApprovalRow({ ...ctx, db: tx }, {
        entityType: "sales_order", entityId: created.id, requiredRoleKey: amount?.role ?? APPROVAL_ROLE,
        reason: `Pedido ${created.number}: ${all.join(" · ")}`, onApproveState: "confirmed", onRejectState: "canceled",
      }) : null;
      return { so: created, existing: false, reasons: all, approvalId: approval?.id };
    });
  } catch (e) {
    // Doble clic que llegó a la vez por otra vía: la clave única deja un solo pedido
    if (clientKey && (e as { code?: string }).code === "P2002") {
      const r = await replay();
      if (r) return r;
    }
    throw e;
  }
  if (result.existing) {
    if (d.quoteId) await finishOrder(ctx, result.so, { replay: true });
    return result;
  }
  const so = result.so;
  if (so.status === "to_approve") {
    await ensureOrderApprovalState(ctx);
    await addActivity(ctx, "sales_order", so.id, `Pedido por aprobar: ${result.reasons.join(" · ")}`, "TRACKING");
    if (result.approvalId) await announceApproval(ctx, result.approvalId);
    return result;
  }
  await finishOrder(ctx, so);
  return result;
}

/**
 * Lo que sigue a un pedido confirmado: puntos, evento, entrega y estado de facturación.
 * Idempotente: en un reintento (`replay`) solo completa lo que faltó (no da puntos dos veces ni duplica la entrega).
 */
async function finishOrder(ctx: ExecContext, so: SalesOrder, opts: { replay?: boolean } = {}) {
  if (so.status !== "confirmed") return;
  // Puntos una sola vez, aunque dos peticiones terminen el mismo pedido a la vez
  await ctx.db.$transaction(async (t0) => {
    const tx = t0 as unknown as TenantDb;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`so-points:${so.id}`}))::text`;
    const earned = await tx.loyaltyMove.findFirst({ where: { sourceType: "sales_order", sourceId: so.id, reason: { startsWith: "Compra " } }, select: { id: true } });
    if (!earned) await earnPoints({ ...ctx, db: tx }, so.customerId, num(so.total), { type: "sales_order", id: so.id, number: so.number });
  });
  if (!opts.replay) await emitEvent(ctx, "SalesOrderConfirmed", "sales_order", so.id, { number: so.number, total: num(so.total) });
  // La entrega se genera una vez; si ya hubo alguna (aunque se cancelara), se maneja desde el pedido
  if (!(await ctx.db.transfer.count({ where: { sourceType: "sales_order", sourceId: so.id } }))) await createDelivery(ctx, so.id);
  await recomputeInvoiceStatus(ctx, so.id);
}

/** Aprobado (Por aprobar → Confirmado): puntos, evento, entrega. Lo llama applyStatus. */
export async function onSalesOrderApproved(ctx: ExecContext, soId: string) {
  const so = await ctx.db.salesOrder.findUnique({ where: { id: soId } });
  if (so) await finishOrder(ctx, so);
}

/** El flujo del pedido necesita el estado «Por aprobar» (y poder cancelarlo); los flujos ya creados lo reciben aquí. */
export async function ensureOrderApprovalState(ctx: ExecContext) {
  const wf = await getWorkflow(ctx.db, "sales_order");
  if (!wf) return;
  if (!wf.states.some((s) => s.key === "to_approve")) {
    await ctx.db.workflowState.upsert({
      where: { workflowId_key: { workflowId: wf.id, key: "to_approve" } }, update: {},
      create: { workflowId: wf.id, key: "to_approve", label: "Por aprobar", color: "amber", position: -1 },
    });
  }
  if (!wf.transitions.some((t) => t.fromKey === "to_approve" && t.toKey === "canceled") && wf.states.some((s) => s.key === "canceled")) {
    await ctx.db.workflowTransition.create({ data: { workflowId: wf.id, fromKey: "to_approve", toKey: "canceled", label: "Cancelar pedido", permission: "sales.quotes.write", position: wf.transitions.length } });
  }
}

async function carryCustomFields(ctx: ExecContext, values: Record<string, unknown> | null) {
  const keys = new Set((await getFieldDefs(ctx.db, "sales_order")).map((d) => d.key));
  return Object.fromEntries(Object.entries(values ?? {}).filter(([k]) => keys.has(k)));
}

/**
 * Acción CREATE_SALES_ORDER: convierte la cotización en pedido con sus precios pactados.
 * El precio mínimo no se vuelve a pedir si la cotización ya se aprobó; el cupo sí se revisa al convertir.
 */
export async function salesOrderFromQuote(ctx: ExecContext, quoteId: string) {
  const exists = await ctx.db.salesOrder.findFirst({ where: { quoteId } });
  if (exists) {
    await finishOrder(ctx, exists, { replay: true });
    return exists;
  }
  const q = await ctx.db.quote.findUniqueOrThrow({ where: { id: quoteId }, include: { lines: { orderBy: { position: "asc" } } } });
  const approved = !!(await ctx.db.approval.findFirst({ where: { entityType: "quote", entityId: q.id, status: "APPROVED" }, select: { id: true } }));
  const { so, existing } = await placeSalesOrder(ctx, {
    customerId: q.customerId, quoteId: q.id, pricelistId: q.pricelistId, paymentTermId: q.paymentTermId, ownerId: q.ownerId,
    teamId: q.teamId, paymentMethod: q.paymentMethod, channel: q.channel,
    customerPoRef: q.customerPoRef, deliveryPlace: q.deliveryPlace, deliveryTime: q.deliveryTime, globalDiscountPct: num(q.globalDiscountPct), commissionPct: q.commissionPct === null ? null : num(q.commissionPct),
    // Campos de Studio con la misma clave en cotización y pedido (p. ej. datos de despacho) pasan al pedido
    customFields: await carryCustomFields(ctx, q.customFields as Record<string, unknown>),
    keepPrices: true, skipPriceCheck: approved,
    // Secciones, notas y descuentos pasan al pedido igual que en la cotización
    lines: q.lines.map((l) => ({ kind: l.kind, productId: l.productId, description: l.description, quantity: num(l.quantity), unitPrice: num(l.unitPrice), discountPct: num(l.discountPct), taxRate: num(l.taxRate), rewardCardId: l.rewardCardId, rewardPoints: l.rewardPoints === null ? null : num(l.rewardPoints), listPrice: l.listPrice === null ? null : num(l.listPrice) })),
  });
  if (existing) return so;
  // Si la cotización ya se facturó directamente (versiones anteriores de «Crear factura» sobre la cotización), el pedido nace facturado
  const legacy = await ctx.db.invoice.findFirst({ where: { quoteId: q.id, salesOrderId: null, type: "OUT_INVOICE", status: { not: "void" } } });
  if (legacy) {
    await ctx.db.invoice.update({ where: { id: legacy.id }, data: { salesOrderId: so.id } });
    const lines = await ctx.db.salesOrder.findUniqueOrThrow({ where: { id: so.id }, include: { lines: true } });
    for (const l of lines.lines) await ctx.db.salesOrderLine.update({ where: { id: l.id }, data: { invoicedQty: l.quantity } });
    await recomputeInvoiceStatus(ctx, so.id);
    await addActivity(ctx, "sales_order", so.id, `Ya facturado en ${legacy.number} desde la cotización`);
  }
  await addActivity(ctx, "quote", q.id, so.status === "to_approve" ? `Convertida en pedido ${so.number} (por aprobar)` : `Convertida en pedido ${so.number}`);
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
    // Lo que el cliente devolvió (con entrada al inventario) ya no se factura
    const base = (p?.invoicePolicy === "DELIVERY" && p.kind !== "SERVICE" ? num(l.deliveredQty) : num(l.quantity)) - num(l.returnedQty);
    return { line: l, qty: Math.max(0, Math.round((base - num(l.invoicedQty)) * 1000) / 1000) };
  });
}

export async function recomputeInvoiceStatus(ctx: ExecContext, soId: string) {
  const rows = await invoiceableLines(ctx, soId);
  // Lo devuelto cuenta como resuelto: una devolución con nota crédito no deja el pedido «por facturar»
  const allInvoiced = rows.every((r) => num(r.line.invoicedQty) + num(r.line.returnedQty) >= num(r.line.quantity) - 1e-6);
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
