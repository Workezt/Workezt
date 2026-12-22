import { requireModule } from "@/lib/core/context";
import { buildExogena } from "@/lib/apps/tax/exogena/build";
import { FORMATS } from "@/lib/apps/tax/exogena/formats";
import { exoCsvFormat, exoFileName, exoXml } from "@/lib/apps/tax/exogena/xml";

/** Descarga un formato de exógena: CSV (revisión) o XML del anexo técnico (codificado en ISO-8859-1). */
export async function GET(request: Request) {
  const ctx = await requireModule("tax", "tax.read");
  if (ctx.restricted("deny:export")) return new Response("Tu rol no permite descargar listas.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const url = new URL(request.url);
  const format = url.searchParams.get("format") ?? "";
  const year = Number(url.searchParams.get("year"));
  if (!FORMATS[format] || !(year > 2000 && year < 2100)) return new Response(null, { status: 400 });
  if (format === "2276" && !ctx.can("hr.payroll.read")) return new Response("Necesitas el permiso de ver nómina.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const e = await buildExogena(ctx, year);
  const rows = e.formats[format];
  if (url.searchParams.get("type") === "xml") {
    const consecutive = Math.max(1, Math.min(99_999_999, Number(url.searchParams.get("consecutive")) || 1));
    const part = Math.max(1, Number(url.searchParams.get("part")) || 1);
    const now = new Date();
    const name = exoFileName(format, year, { sendYear: Number(now.toLocaleDateString("en-CA", { timeZone: "America/Bogota" }).slice(0, 4)), consecutive });
    return new Response(Buffer.from(exoXml(format, year, rows, { consecutive, part, now }), "latin1"), {
      headers: { "Content-Type": "application/xml; charset=ISO-8859-1", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "private, no-store" },
    });
  }
  return new Response(`\uFEFF${exoCsvFormat(format, rows)}\r\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="exogena-${format}-${year}.csv"`, "Cache-Control": "private, no-store" },
  });
}
