import type { ExecContext } from "@/lib/core/context";

/**
 * Existencias a una fecha pasada: parte de lo que hay hoy en las ubicaciones internas y
 * deshace los movimientos posteriores (entró → se resta, salió → se suma), por producto y almacén.
 */
export async function stockAt(ctx: ExecContext, at: Date, warehouseId?: string) {
  const locs = await ctx.db.location.findMany({ where: { kind: "INTERNAL", ...(warehouseId ? { warehouseId } : {}) }, select: { id: true, warehouseId: true } });
  const whOf = new Map(locs.filter((l) => l.warehouseId).map((l) => [l.id, l.warehouseId!]));
  const ids = [...whOf.keys()];
  const [quants, moves] = await Promise.all([
    ctx.db.stockQuant.findMany({ where: { locationId: { in: ids } }, select: { productId: true, locationId: true, quantity: true } }),
    ctx.db.stockMovement.findMany({
      where: { createdAt: { gt: at }, OR: [{ fromLocationId: { in: ids } }, { toLocationId: { in: ids } }] },
      select: { productId: true, quantity: true, fromLocationId: true, toLocationId: true },
    }),
  ]);
  const out = new Map<string, Map<string, number>>();
  const add = (productId: string, wh: string, q: number) => {
    const m = out.get(productId) ?? new Map<string, number>();
    m.set(wh, (m.get(wh) ?? 0) + q);
    out.set(productId, m);
  };
  for (const x of quants) add(x.productId, whOf.get(x.locationId)!, Number(x.quantity));
  for (const m of moves) {
    const q = Number(m.quantity);
    const to = m.toLocationId ? whOf.get(m.toLocationId) : undefined;
    const from = m.fromLocationId ? whOf.get(m.fromLocationId) : undefined;
    if (to) add(m.productId, to, -q);
    if (from) add(m.productId, from, q);
  }
  return { stock: out, movesAfter: moves.length };
}

/** Total de un producto en los almacenes del mapa. */
export const totalOf = (m: Map<string, number> | undefined) => (m ? [...m.values()].reduce((a, b) => a + b, 0) : 0);
