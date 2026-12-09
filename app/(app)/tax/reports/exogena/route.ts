import { requireModule } from "@/lib/core/context";
import { EXO_COLUMNS, exoCsv, exogena } from "@/lib/apps/tax/reports";

/** Descarga un formato de exógena en CSV (separado por punto y coma, para abrir en Excel o cargar al prevalidador). */
export async function GET(request: Request) {
  const ctx = await requireModule("tax", "tax.read");
  if (ctx.restricted("deny:export")) return new Response("Tu rol no permite descargar listas.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const url = new URL(request.url);
  const format = url.searchParams.get("format") ?? "";
  const year = Number(url.searchParams.get("year"));
  if (!EXO_COLUMNS[format] || !(year > 2000 && year < 2100)) return new Response(null, { status: 400 });
  const e = await exogena(ctx, year);
  const rows = { "1001": e.f1001, "1007": e.f1007, "1008": e.f1008, "1009": e.f1009 }[format as "1001"];
  return new Response(`﻿${exoCsv(format, rows)}\r\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="exogena-${format}-${year}.csv"`, "Cache-Control": "private, no-store" },
  });
}
