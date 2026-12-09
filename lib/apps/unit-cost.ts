import type { ExecContext } from "@/lib/core/context";

const n = (v: unknown) => Number(v ?? 0);

/**
 * Costo unitario para márgenes: el costo promedio del producto, salvo los combos que se arman al vender
 * (sin costo propio), que cuestan lo que sus componentes según su lista tipo KIT.
 * Una sola regla para Finanzas, Ventas y Analytics, para que los márgenes cuadren entre sí.
 */
export async function unitCosts(db: ExecContext["db"], products: { id: string; cost: unknown; kind?: string | null }[]) {
  const out = new Map(products.map((p) => [p.id, n(p.cost)]));
  const comboIds = products.filter((p) => p.kind === "COMBO").map((p) => p.id);
  if (!comboIds.length) return out;
  const kits = await db.bom.findMany({ where: { productId: { in: comboIds }, type: "KIT", active: true }, include: { lines: true } });
  const parts = new Map((await db.product.findMany({ where: { id: { in: kits.flatMap((k) => k.lines.map((l) => l.componentId)) } }, select: { id: true, cost: true } })).map((p) => [p.id, n(p.cost)]));
  const done = new Set<string>();
  for (const k of kits) {
    if (done.has(k.productId)) continue;
    done.add(k.productId);
    out.set(k.productId, k.lines.reduce((s, l) => s + (n(l.quantity) / (n(k.quantity) || 1)) * (parts.get(l.componentId) ?? 0), 0));
  }
  return out;
}
