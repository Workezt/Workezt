import { NextResponse, type NextRequest } from "next/server";
import { getContext } from "@/lib/core/context";
import { myEmployee } from "@/lib/apps/hr";
import { ATT_LINE } from "@/lib/apps/expense-reports";

/** Soporte de un gasto propio, para el portal (quien no tiene permiso de Finanzas no puede abrirlo por /files). */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  if (!ctx.hasModule("employee_portal") || !ctx.can("hr.portal")) return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  const { id } = await params;
  const me = await myEmployee(ctx);
  const f = await ctx.db.fileObject.findFirst({ where: { id, entityType: ATT_LINE } });
  const line = f?.entityId ? await ctx.db.expenseReportLine.findUnique({ where: { id: f.entityId }, select: { report: { select: { employeeId: true } } } }) : null;
  if (!f || !me || !line || line.report.employeeId !== me.id || !f.data) return NextResponse.json({ error: "Archivo no encontrado" }, { status: 404 });
  const inlineSafe = /^(image\/(png|jpe?g|gif|webp)|application\/pdf)$/i.test(f.mimeType);
  return new NextResponse(new Uint8Array(f.data), {
    headers: {
      "Content-Type": inlineSafe ? f.mimeType : "application/octet-stream",
      ...(/^application\/pdf$/i.test(f.mimeType) ? {} : { "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:" }),
      "Content-Length": String(f.size),
      "Content-Disposition": `${inlineSafe ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
