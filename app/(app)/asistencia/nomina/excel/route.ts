import { NextResponse, type NextRequest } from "next/server";
import { getContext } from "@/lib/core/context";
import { actorOf, payrollWorkbook } from "@/lib/apps/attendance/engine";

/** Excel de novedades de la quincena para nómina (hojas Resumen y Detalle). Solo Talento Humano. */
export async function GET(req: NextRequest) {
  const ctx = await getContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  if (!ctx.hasModule("attendance")) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
  const actor = await actorOf(ctx);
  if (!actor.decide) return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  if (ctx.restricted("deny:export")) return NextResponse.json({ error: "Tu rol no permite exportar" }, { status: 403 });
  try {
    const { name, data } = await payrollWorkbook(ctx, actor, req.nextUrl.searchParams.get("q") ?? "");
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
