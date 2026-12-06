import type { ExecContext } from "@/lib/core/context";

/**
 * Disponibilidad de inventario a partir de lo que ya existe en Workezt, sin tablas nuevas:
 *  - Físico: existencias en ubicaciones internas (StockQuant).
 *  - Comprometido: lo pendiente por salir en transferencias abiertas hacia fuera (despachos de pedidos, consumos).
 *  - Por llegar: lo pendiente por entrar en transferencias abiertas desde fuera (recepciones de compras, producción).
 *  - Bloqueado: lo que está en bodegas de averías y cuarentena (existe, pero no se vende).
 *  - Disponible = físico − bloqueado − comprometido. Proyectado = disponible + por llegar.
 * Los traslados entre almacenes propios no cambian el total de la empresa; sí los de un almacén concreto.
 */
const OPEN = ["draft", "waiting", "ready"];

export type Availability = { physical: number; blocked: number; committed: number; available: number; incoming: number; projected: number; nextArrival: Date | null };

export async function availabilityFor(ctx: ExecContext, opts: { productIds?: string[]; warehouseId?: string } = {}) {
  const locations = await ctx.db.location.findMany({ select: { id: true, kind: true, warehouseId: true, warehouse: { select: { kind: true } } } });
  const quarantine = new Set(locations.filter((l) => l.warehouse?.kind === "QUARANTINE").map((l) => l.id));
  const own = new Set(locations.filter((l) => l.kind === "INTERNAL" && (!opts.warehouseId || l.warehouseId === opts.warehouseId)).map((l) => l.id));
  const ownIds = [...own];
  const productFilter = opts.productIds ? { productId: { in: opts.productIds } } : {};

  const [quants, open] = await Promise.all([
    ctx.db.stockQuant.groupBy({ by: ["productId", "locationId"], where: { locationId: { in: ownIds }, ...productFilter }, _sum: { quantity: true } }),
    ctx.db.transfer.findMany({
      where: { status: { in: OPEN }, OR: [{ srcLocationId: { in: ownIds } }, { destLocationId: { in: ownIds } }] },
      select: { srcLocationId: true, destLocationId: true, scheduledAt: true, lines: { where: productFilter, select: { productId: true, quantity: true, doneQty: true } } },
    }),
  ]);

  const map = new Map<string, Availability>();
  const get = (id: string) => {
    let a = map.get(id);
    if (!a) map.set(id, (a = { physical: 0, blocked: 0, committed: 0, available: 0, incoming: 0, projected: 0, nextArrival: null }));
    return a;
  };
  for (const q of quants) {
    const a = get(q.productId), n = Number(q._sum.quantity ?? 0);
    a.physical += n;
    if (quarantine.has(q.locationId)) a.blocked += n;
  }
  for (const t of open) {
    const fromOwn = own.has(t.srcLocationId), toOwn = own.has(t.destLocationId);
    if (fromOwn && quarantine.has(t.srcLocationId)) continue; // ya está bloqueado: no se descuenta dos veces
    if (fromOwn === toOwn) continue; // traslado interno dentro del mismo alcance
    for (const l of t.lines) {
      const pending = Math.max(0, Number(l.quantity) - Number(l.doneQty));
      if (!pending) continue;
      const a = get(l.productId);
      if (fromOwn) a.committed += pending;
      else {
        a.incoming += pending;
        if (!a.nextArrival || t.scheduledAt < a.nextArrival) a.nextArrival = t.scheduledAt;
      }
    }
  }
  for (const a of map.values()) {
    a.available = a.physical - a.blocked - a.committed;
    a.projected = a.available + a.incoming;
  }
  return map;
}

export const emptyAvailability: Availability = { physical: 0, blocked: 0, committed: 0, available: 0, incoming: 0, projected: 0, nextArrival: null };
