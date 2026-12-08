import type { ExecContext } from "@/lib/core/context";
import { addActivity } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { adjustStock, assertCanAdjust, assertWholeQuantities, qtyAt } from "./stock";

/**
 * Conteo físico: se escribe lo que realmente hay en un almacén y se ajusta solo la diferencia.
 * Cada ajuste queda como movimiento trazable («Conteo físico …») en el Kardex.
 */
export async function applyPhysicalCount(ctx: ExecContext, warehouseId: string, lines: { productId: string; counted: number; /** Lo registrado cuando se abrió la planilla */ expected?: number }[], note?: string) {
  const wh = await ctx.db.warehouse.findUnique({ where: { id: warehouseId } });
  if (!wh || !wh.stockLocationId) throw new ValidationError({ warehouseId: "Elige el almacén que contaste" });
  if (lines.some((l) => !Number.isFinite(l.counted))) throw new ValidationError({ lines: "Hay una cantidad que no es un número: corrígela o déjala en blanco" });
  const valid = lines.filter((l) => l.productId);
  if (!valid.length) throw new ValidationError({ lines: "Escribe al menos una cantidad contada" });
  const bad = valid.find((l) => l.counted < 0);
  if (bad) throw new ValidationError({ lines: "Las cantidades contadas no pueden ser negativas" });
  if (new Set(valid.map((l) => l.productId)).size !== valid.length) throw new ValidationError({ lines: "Un producto aparece dos veces en el conteo" });
  if (!wh.active) throw new ValidationError({ warehouseId: `${wh.name} está archivado` });
  // Se revisa todo antes de ajustar nada: productos válidos y existencias que no cambiaron durante el conteo
  const products = new Map((await ctx.db.product.findMany({ where: { id: { in: valid.map((l) => l.productId) } }, select: { id: true, name: true, kind: true, tracking: true } })).map((p) => [p.id, p]));
  await assertCanAdjust(ctx, wh.id);
  const changed: string[] = [], differs: { productId: string; quantity: number }[] = [];
  for (const l of valid) {
    const p = products.get(l.productId);
    if (!p || p.kind !== "GOODS") throw new ValidationError({ lines: "Hay un producto que no existe o no lleva inventario" });
    if (p.tracking === "serial" && !Number.isInteger(l.counted)) throw new ValidationError({ lines: `${p.name} se controla por número de serie: la cantidad debe ser entera` });
    const now = await qtyAt(ctx, l.productId, wh.stockLocationId);
    if (Math.abs(now - l.counted) > 0.0005) differs.push({ productId: l.productId, quantity: l.counted });
    if (l.expected === undefined) continue;
    if (Math.abs(now - l.expected) > 0.0005) changed.push(`${p.name} (${l.expected} → ${now})`);
  }
  // Unidades enteras: se revisa aquí para no dejar el conteo aplicado a medias
  await assertWholeQuantities(ctx, differs);
  if (changed.length) throw new ValidationError({ stale: `Hubo movimientos mientras contabas: ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ` y ${changed.length - 5} más` : ""}. No se aplicó nada: revisa esas cantidades y aplica de nuevo.` });

  const label = `Conteo físico ${new Date().toLocaleDateString("es-CO")}${note ? ` · ${note.slice(0, 80)}` : ""}`;
  let adjusted = 0, unitsDelta = 0;
  for (const l of valid) {
    const before = await qtyAt(ctx, l.productId, wh.stockLocationId);
    const moved = await adjustStock(ctx, l.productId, wh.stockLocationId, l.counted, label);
    if (moved) {
      adjusted++;
      unitsDelta += l.counted - before;
      await addActivity(ctx, "product", l.productId, `${label} en ${wh.code}: ${before} → ${l.counted}`, "TRACKING");
    }
  }
  return { counted: valid.length, adjusted, unitsDelta };
}
