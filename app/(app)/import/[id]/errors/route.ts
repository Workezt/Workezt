import { requirePermission } from "@/lib/core/context";
import { ENTITIES } from "@/lib/core/entities";
import type { RowError } from "@/lib/import/engine";

/** Un valor que empiece por = + - @ Excel lo ejecutaría como fórmula al abrir el archivo. */
const safeCell = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const csvCell = (v: unknown) => `"${safeCell(String(v ?? "")).replaceAll('"', '""')}"`;

/** Todos los errores de una importación en CSV, con los datos originales de cada fila para corregirlos. */
export async function GET(_request: Request, { params }: RouteContext<"/import/[id]/errors">) {
  const ctx = await requirePermission("import.run");
  const { id } = await params;
  const job = await ctx.db.importJob.findUnique({ where: { id } });
  const entity = job && ENTITIES[job.entityType];
  // Mismas reglas que la página: el archivo puede traer datos sensibles
  if (!job || !entity || !ctx.hasModule(entity.module) || !ctx.can(entity.writePermission)) return new Response(null, { status: 404 });
  const rows = job.rows as Record<string, string>[];
  const errors = job.errors as RowError[];
  const lines = [["Fila", "Campo", "Error", ...job.headers].map(csvCell).join(";")];
  for (const e of errors) {
    const row = e.row >= 2 ? rows[e.row - 2] : undefined;
    lines.push([e.row || "—", e.field, e.message, ...job.headers.map((h) => row?.[h] ?? "")].map(csvCell).join(";"));
  }
  const name = job.fileName.replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "_").slice(0, 80) || "importacion";
  return new Response(`\uFEFF${lines.join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="errores-${name}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
