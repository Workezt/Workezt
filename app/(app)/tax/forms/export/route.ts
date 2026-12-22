import { requireModule } from "@/lib/core/context";
import { draftCsv } from "@/lib/apps/tax/forms/common";
import { draft350 } from "@/lib/apps/tax/forms/f350";
import { draft300 } from "@/lib/apps/tax/forms/f300";
import { draft110 } from "@/lib/apps/tax/forms/f110";

/** CSV de un borrador (350, 300 o 110). */
export async function GET(request: Request) {
  const ctx = await requireModule("tax", "tax.read");
  if (ctx.restricted("deny:export")) return new Response("Tu rol no permite descargar listas.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const url = new URL(request.url);
  const q = (k: string) => Number(url.searchParams.get(k));
  const year = q("year");
  if (!(year > 2000 && year < 2100)) return new Response(null, { status: 400 });
  const form = url.searchParams.get("form");
  const d = form === "350" && q("month") >= 1 && q("month") <= 12 ? await draft350(ctx, year, q("month"))
    : form === "300" && q("p") >= 1 && q("p") <= 6 ? await draft300(ctx, year, q("p"))
    : form === "110" ? await draft110(ctx, year) : null;
  if (!d) return new Response(null, { status: 400 });
  return new Response(`\uFEFF${draftCsv(d)}\r\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="borrador-${d.form}-${d.period}.csv"`, "Cache-Control": "private, no-store" },
  });
}
