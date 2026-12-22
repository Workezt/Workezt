import { requireModule } from "@/lib/core/context";
import { ASSET_STATUS, AREAS, listAssets, listCategories, ymd } from "@/lib/apps/fixed-assets";

/**
 * Registro de activos fijos en CSV (punto y coma, coma decimal y BOM: abre bien en Excel en español).
 * Mismos filtros que la lista: ?q=&category=&status=. Con «Ocultar costos» sale sin valores.
 */
const num = (v: number) => v.toFixed(2).replace(".", ",");
const txt = (v: unknown) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const cell = (v: unknown) => (typeof v === "number" ? num(v) : txt(v));

export async function GET(request: Request) {
  const ctx = await requireModule("accounting", "accounting.read");
  if (ctx.restricted("deny:export")) return new Response("Tu rol no permite descargar listas.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const url = new URL(request.url);
  const p = (k: string) => url.searchParams.get(k) ?? "";
  const hideCost = ctx.restricted("deny:costs");
  const [cats, rows] = await Promise.all([listCategories(ctx), listAssets(ctx, { q: p("q"), category: p("category"), status: p("status") })]);
  const catName = new Map(cats.map((c) => [c.key, c.name]));
  const empIds = [...new Set(rows.map((r) => r.employeeId).filter((x): x is string => !!x))];
  const emps = new Map((empIds.length ? await ctx.db.employee.findMany({ where: { id: { in: empIds } }, select: { id: true, name: true } }) : []).map((e) => [e.id, e.name]));
  const head = ["Código", "Activo", "Categoría", "Fecha de compra", "En uso desde", "Vida útil (meses)", "Área", "Ubicación", "Responsable", "Serial", "Centro de costo", "Estado", "Fecha de baja"];
  const money = ["Costo", "Valor residual", "Depreciación acumulada", "Valor en libros"];
  const out = [hideCost ? head : [...head, ...money], ...rows.map((a) => {
    const base = [
      a.code, a.name, catName.get(a.categoryKey) ?? a.categoryKey, ymd(a.acquisitionDate), ymd(a.inServiceDate), String(a.usefulLifeMonths), AREAS[a.area] ?? a.area,
      a.location, a.employeeId ? emps.get(a.employeeId) ?? "" : "", a.serial, a.costCenter, ASSET_STATUS[a.status]?.label ?? a.status, a.disposedAt ? ymd(a.disposedAt) : "",
    ];
    if (hideCost) return base;
    const cost = Number(a.cost), acc = Number(a.accumulated);
    return [...base, cost, Number(a.salvageValue), acc, a.status === "disposed" ? 0 : Math.round((cost - acc) * 100) / 100];
  })];
  const body = "\uFEFF" + out.map((r) => r.map(cell).join(";")).join("\r\n");
  return new Response(body, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="activos-fijos.csv"` },
  });
}
