import type { ExecContext } from "@/lib/core/context";
import { createTransfer, operationType, qtyAt } from "./stock";
import { unitAllowsDecimals } from "./units";

/**
 * Reabastecimiento mín/máx (equivalente a orderpoints + rutas).
 * Pronóstico = existencia + entradas pendientes − salidas pendientes − consumos de producción comprometidos.
 * Si pronóstico < mínimo → reponer hasta el máximo (redondeado al múltiplo) con:
 *   BUY (solicitud de cotización al proveedor) · TRANSFER (desde otra bodega) · MANUFACTURE (orden de producción)
 */
const num = (v: unknown) => Number(v ?? 0);

export async function supplyAt(ctx: ExecContext, productId: string, locationId: string) {
  const [onHand, transfers, location, production] = await Promise.all([
    qtyAt(ctx, productId, locationId),
    ctx.db.transfer.findMany({
      where: { status: { notIn: ["done", "canceled"] }, lines: { some: { productId } }, OR: [{ destLocationId: locationId }, { srcLocationId: locationId }] },
      include: { lines: { where: { productId } } },
    }),
    ctx.db.location.findUnique({ where: { id: locationId }, select: { warehouse: { select: { id: true, stockLocationId: true } } } }),
    ctx.db.productionOrder.findMany({ where: { productId, destLocationId: locationId, status: { in: ["draft", "confirmed", "in_progress"] } }, select: { quantity: true, producedQty: true } }),
  ]);
  const incoming = transfers.filter((t) => t.destLocationId === locationId).map((t) => ({
    id: t.id, number: t.number, scheduledAt: t.scheduledAt,
    quantity: t.lines.reduce((sum, line) => sum + Math.max(0, num(line.quantity) - num(line.doneQty)), 0),
  })).filter((transfer) => transfer.quantity > 0).sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
  const outgoing = transfers.filter((t) => t.srcLocationId === locationId)
    .flatMap((t) => t.lines).reduce((sum, line) => sum + Math.max(0, num(line.quantity) - num(line.doneQty)), 0);

  const orders = location?.warehouse?.stockLocationId === locationId ? await ctx.db.purchaseOrder.findMany({
    where: { warehouseId: location.warehouse.id, status: { in: ["draft", "sent", "to_approve"] }, lines: { some: { productId } } },
    select: { lines: { where: { productId }, select: { quantity: true } } },
  }) : [];
  const quoted = orders.flatMap((order) => order.lines).reduce((sum, line) => sum + num(line.quantity), 0);
  const producing = production.reduce((sum, order) => sum + Math.max(0, num(order.quantity) - num(order.producedQty)), 0);
  return { onHand, incoming, receiving: incoming.reduce((sum, transfer) => sum + transfer.quantity, 0), outgoing, quoted, producing };
}

export async function forecastAt(ctx: ExecContext, productId: string, locationId: string) {
  const [supply, orders] = await Promise.all([
    supplyAt(ctx, productId, locationId),
    ctx.db.productionOrder.findMany({
      where: { srcLocationId: locationId, status: { in: ["confirmed", "in_progress"] }, components: { some: { productId } } },
      select: { components: { where: { productId }, select: { required: true, consumed: true } } },
    }),
  ]);
  const consuming = orders.flatMap((order) => order.components)
    .reduce((sum, component) => sum + Math.max(0, num(component.required) - num(component.consumed)), 0);
  const { onHand, receiving, outgoing, quoted, producing } = supply;
  return { ...supply, consuming, forecast: onHand + receiving + quoted + producing - outgoing - consuming };
}

export function suggestedReplenishment(forecast: number, min: number, max: number, multiple: number) {
  if (forecast >= min) return 0;
  const step = Math.max(multiple, 1e-9);
  // Redondeo antes de subir al múltiplo: (5 − 4,1) / 0,1 da 9,000000000000002 y no debe pedir 10 múltiplos
  const steps = Math.ceil(Math.round(((max - forecast) / step) * 1e6) / 1e6);
  return Math.max(0, Math.round(steps * step * 1e6) / 1e6);
}

/** Lo que se pide para una regla: hasta el máximo en múltiplos; lo que no se fracciona (cajas, unidades) se pide completo, hacia arriba. */
export function replenishQty(forecast: number, rule: { minQty: unknown; maxQty: unknown; multiple: unknown }, unit: string) {
  const raw = suggestedReplenishment(forecast, num(rule.minQty), num(rule.maxQty), num(rule.multiple));
  return unitAllowsDecimals(unit) ? raw : Math.ceil(raw - 1e-9);
}

export type ReplenishResult = { rule: string; product: string; action: string; qty: number; document?: string; skipped?: string };

export async function runReplenishment(ctx: ExecContext, opts: { productIds?: string[]; manual?: boolean; ruleIds?: string[] } = {}) {
  const rules = await ctx.db.reorderRule.findMany({
    where: {
      active: true,
      ...(opts.manual ? {} : { trigger: "AUTO" }),
      ...(opts.productIds ? { productId: { in: opts.productIds } } : {}),
      ...(opts.ruleIds ? { id: { in: opts.ruleIds } } : {}),
    },
    // Lo más prioritario se repone primero (importa cuando varias reglas compiten por la misma bodega de origen)
    orderBy: [{ priority: "desc" }, { productId: "asc" }],
  });
  const results: ReplenishResult[] = [];
  for (const r of rules) {
    const product = await ctx.db.product.findUnique({ where: { id: r.productId } });
    if (!product || !product.active) continue;
    const { forecast } = await forecastAt(ctx, r.productId, r.locationId);
    const qty = replenishQty(forecast, r, product.unit);
    if (qty <= 0) continue;
    const loc = await ctx.db.location.findUniqueOrThrow({ where: { id: r.locationId }, include: { warehouse: true } });
    const base = { rule: r.id, product: product.name, action: r.action, qty };
    if (loc.warehouse && !loc.warehouse.active) { results.push({ ...base, skipped: "El almacén está archivado" }); continue; }

    if (r.action === "BUY") {
      const supplierId = r.supplierId ?? product.defaultSupplierId;
      if (!supplierId || !loc.warehouseId) { results.push({ ...base, skipped: "Sin proveedor configurado" }); continue; }
      const { addToReplenishmentRfq } = await import("./purchasing");
      const po = await addToReplenishmentRfq(ctx, { supplierId, warehouseId: loc.warehouseId, productId: product.id, description: product.name, quantity: qty, unitPrice: num(product.cost), taxRate: num(product.taxRate) });
      results.push({ ...base, document: po.number });
    } else if (r.action === "TRANSFER") {
      if (!r.sourceLocationId || !loc.warehouseId) { results.push({ ...base, skipped: "Sin ubicación de origen" }); continue; }
      const source = await ctx.db.location.findUnique({ where: { id: r.sourceLocationId }, include: { warehouse: true } });
      if (!source?.warehouse?.active) { results.push({ ...base, skipped: "La bodega de origen está archivada" }); continue; }
      const op = await operationType(ctx, loc.warehouseId, "INTERNAL");
      const t = await createTransfer(ctx, {
        operationTypeId: op.id, srcLocationId: r.sourceLocationId, destLocationId: r.locationId,
        lines: [{ productId: product.id, quantity: qty }], origin: "Reabastecimiento", sourceType: "replenishment", sourceId: r.id,
      });
      results.push({ ...base, document: t.number });
    } else if (r.action === "MANUFACTURE") {
      if (!loc.warehouseId) { results.push({ ...base, skipped: "Ubicación sin almacén" }); continue; }
      const { createProduction } = await import("./manufacturing");
      try {
        const mo = await createProduction(ctx, { productId: product.id, quantity: qty, warehouseId: loc.warehouseId, origin: "Reabastecimiento" });
        results.push({ ...base, document: mo.number });
      } catch (e) {
        results.push({ ...base, skipped: e instanceof Error ? e.message : String(e) });
      }
    }
    await ctx.db.reorderRule.update({ where: { id: r.id }, data: { lastRunAt: new Date() } });
  }
  return results;
}
