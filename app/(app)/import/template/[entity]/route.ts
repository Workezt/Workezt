import { requirePermission } from "@/lib/core/context";
import { getEntity } from "@/lib/core/entities";
import { IMPORTABLE, targetFields } from "@/lib/import/engine";

/** Un nombre de campo que empiece por = + - @ Excel lo ejecutaría como fórmula al abrir la plantilla. */
const safeCell = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

export async function GET(_request: Request, { params }: RouteContext<"/import/template/[entity]">) {
  const ctx = await requirePermission("import.run");
  const { entity } = await params;
  if (!(IMPORTABLE as readonly string[]).includes(entity)) return new Response(null, { status: 404 });
  const definition = getEntity(entity);
  if (!ctx.hasModule(definition.module) || !ctx.can(definition.writePermission)) {
    return new Response(null, { status: 403 });
  }

  const fields = await targetFields(ctx, entity);
  const columns = fields.map(({ label }) => `"${safeCell(label.replace(" (personalizado)", "")).replaceAll('"', '""')}"`).join(";");
  return new Response(`\uFEFF${columns}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="workezt-${entity}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
