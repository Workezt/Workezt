import { requireModule } from "@/lib/core/context";
import { aggregateCsv, campaignAggregate, type GroupBy } from "@/lib/apps/sst/psychosocial/campaign";

/** CSV de los resultados agregados (solo grupos con el tamaño mínimo; los ocultos salen sin datos). */
export async function GET(request: Request, { params }: RouteContext<"/sst/psicosocial/[id]/resultados/csv">) {
  const ctx = await requireModule("sst", "sst.read");
  if (ctx.restricted("deny:export")) return new Response("Tu rol no permite descargar listas.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const { id } = await params;
  const c = await ctx.db.psyCampaign.findUnique({ where: { id }, select: { code: true } });
  if (!c) return new Response("No encontrada", { status: 404 });
  const g = new URL(request.url).searchParams.get("g");
  const groupBy: GroupBy = g === "area" || g === "position" ? g : "forma";
  const csv = aggregateCsv(await campaignAggregate(ctx, id, groupBy), c.code);
  return new Response(`\uFEFF${csv}`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${c.code}-agregados-${groupBy}.csv"` },
  });
}
