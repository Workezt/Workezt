import { requireModule } from "@/lib/core/context";
import { expandedRecall, expandedRecallCsv } from "@/lib/apps/lot-genealogy";

/**
 * Retiro ampliado en CSV: todos los clientes que recibieron el lote o cualquier lote fabricado con él (todos los niveles
 * de producción): cliente, NIT, lote, producto, nivel, documento, fecha y cantidad (devoluciones en negativo).
 */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("inventory", "inventory.read");
  if (ctx.restricted("deny:export")) return new Response("Tu rol no permite descargar listas.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const { id } = await params;
  const lot = await ctx.db.stockLot.findFirst({ where: { id }, select: { id: true, name: true } });
  if (!lot) return new Response("Lote no encontrado", { status: 404 });
  const { rows } = await expandedRecall(ctx, lot.id);
  const name = `retiro-ampliado-${lot.name.replace(/[^\w.-]+/g, "_")}`;
  return new Response(expandedRecallCsv(rows), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"`, "Cache-Control": "private, no-store" },
  });
}
