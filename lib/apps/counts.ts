import type { ExecContext } from "@/lib/core/context";
import { addActivity } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { adjustStock, qtyAt } from "./stock";

/**
 * Conteo físico: se escribe lo que realmente hay en un almacén y se ajusta solo la diferencia.
 * Cada ajuste queda como movimiento trazable («Conteo físico …») en el Kardex.
 */
export async function applyPhysicalCount(ctx: ExecContext, warehouseId: string, lines: { productId: string; counted: number }[], note?: string) {
  const wh = await ctx.db.warehouse.findUnique({ where: { id: warehouseId } });
  if (!wh || !wh.stockLocationId) throw new ValidationError({ warehouseId: "Elige el almacén que contaste" });
  if (lines.some((l) => !Number.isFinite(l.counted))) throw new ValidationError({ lines: "Hay una cantidad que no es un número: corrígela o déjala en blanco" });
  const valid = lines.filter((l) => l.productId);
  if (!valid.length) throw new ValidationError({ lines: "Escribe al menos una cantidad contada" });
  const bad = valid.find((l) => l.counted < 0);
  if (bad) throw new ValidationError({ lines: "Las cantidades contadas no pueden ser negativas" });
  if (new Set(valid.map((l) => l.productId)).size !== valid.length) throw new ValidationError({ lines: "Un producto aparece dos veces en el conteo" });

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
