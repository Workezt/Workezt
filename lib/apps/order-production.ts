import type { ExecContext } from "@/lib/core/context";
import { ValidationError } from "./crm";
import { createProduction, findBom } from "./manufacturing";
import { supplyAt } from "./replenishment";

const num = (v: unknown) => Number(v ?? 0);
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export type OrderShortage = { productId: string; name: string; sku: string; unit: string; pending: number; available: number; producing: number; shortage: number; canProduce: boolean };

/**
 * Faltantes de un pedido de venta: lo que falta entregar menos lo disponible en su bodega
 * y lo que ya se está fabricando para este pedido.
 */
export async function orderShortages(ctx: ExecContext, soId: string): Promise<OrderShortage[]> {
  const so = await ctx.db.salesOrder.findUniqueOrThrow({ where: { id: soId }, include: { lines: true } });
  const wh = await ctx.db.warehouse.findUnique({ where: { id: so.warehouseId }, select: { stockLocationId: true } });
  if (!wh?.stockLocationId) return [];
  const pendingBy = new Map<string, number>();
  for (const l of so.lines) {
    if (l.kind !== "PRODUCT" || !l.productId) continue;
    const pending = num(l.quantity) - num(l.deliveredQty);
    if (pending > 0) pendingBy.set(l.productId, (pendingBy.get(l.productId) ?? 0) + pending);
  }
  if (!pendingBy.size) return [];
  const ids = [...pendingBy.keys()];
  const [products, linked, myDeliveries] = await Promise.all([
    ctx.db.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, sku: true, unit: true, kind: true } }),
    ctx.db.productionOrder.findMany({ where: { salesOrderId: so.id, productId: { in: ids }, status: { notIn: ["done", "canceled"] } }, select: { productId: true, quantity: true, producedQty: true } }),
    ctx.db.transfer.findMany({ where: { sourceType: "sales_order", sourceId: so.id, status: { notIn: ["done", "canceled"] } }, include: { lines: true } }),
  ]);
  const rows: OrderShortage[] = [];
  for (const p of products) {
    if (p.kind === "SERVICE") continue;
    const pending = pendingBy.get(p.id) ?? 0;
    const supply = await supplyAt(ctx, p.id, wh.stockLocationId);
    // Lo reservado por las entregas de este mismo pedido no cuenta como compromiso ajeno
    const mine = myDeliveries.flatMap((t) => t.lines).filter((l) => l.productId === p.id).reduce((s, l) => s + Math.max(0, num(l.quantity) - num(l.doneQty)), 0);
    const available = Math.max(0, supply.onHand - Math.max(0, supply.outgoing - mine));
    const producing = linked.filter((m) => m.productId === p.id).reduce((s, m) => s + Math.max(0, num(m.quantity) - num(m.producedQty)), 0);
    const shortage = round3(Math.max(0, pending - available - producing));
    rows.push({ productId: p.id, name: p.name, sku: p.sku, unit: p.unit, pending: round3(pending), available: round3(available), producing: round3(producing), shortage, canProduce: Boolean(await findBom(ctx, p.id, "NORMAL")) });
  }
  return rows.sort((a, b) => b.shortage - a.shortage);
}

/** Crea una orden de producción ligada al pedido por cada faltante que la planta puede fabricar. */
export async function produceForOrder(ctx: ExecContext, soId: string) {
  const so = await ctx.db.salesOrder.findUniqueOrThrow({ where: { id: soId } });
  if (so.status === "canceled") throw new ValidationError({ id: "El pedido está cancelado" });
  const rows = (await orderShortages(ctx, soId)).filter((r) => r.shortage > 0);
  if (!rows.length) throw new ValidationError({ id: "No hay faltantes: lo pendiente está disponible o ya se está fabricando" });
  const created: string[] = [];
  const skipped: string[] = [];
  for (const r of rows) {
    if (!r.canProduce) { skipped.push(r.name); continue; }
    const mo = await createProduction(ctx, { productId: r.productId, quantity: r.shortage, warehouseId: so.warehouseId, origin: so.number, salesOrderId: so.id, scheduledAt: so.commitmentAt ?? undefined, roundUp: true });
    created.push(`${mo.number} (${Number(mo.quantity)} ${r.unit} ${r.name})`);
  }
  return { created, skipped };
}
