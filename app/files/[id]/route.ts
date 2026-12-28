import { NextResponse, type NextRequest } from "next/server";
import { getContext } from "@/lib/core/context";
import { canReadHrFile } from "@/lib/apps/hr";
import { signedMediaUrl } from "@/lib/core/media";
import { getEntityOrNull } from "@/lib/core/entities";
import { canSeeEvidence } from "@/lib/apps/visits/engine";
import { canTouchRecord } from "@/lib/apps/crm";

/**
 * Descarga de un archivo (FileObject) de la organización activa.
 * Los adjuntos de talento humano (entityType "hr_*") aplican además su propia regla de acceso.
 */
export async function GET(req: NextRequest, { params }: RouteContext<"/files/[id]">) {
  const ctx = await getContext();
  if (!ctx) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const { id } = await params;
  const f = await ctx.db.fileObject.findFirst({ where: { id } });
  if (!f) return NextResponse.json({ error: "Archivo no encontrado" }, { status: 404 });
  if (f.entityType?.startsWith("hr_") && !(await canReadHrFile(ctx, f))) {
    return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  }
  if (f.entityType === "knowledge_video" && (!ctx.hasModule("knowledge") || !ctx.can("knowledge.read") || !f.entityId || !(await ctx.db.knowledgeItem.findUnique({ where: { id: f.entityId }, select: { id: true } })))) {
    return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  }
  if (f.entityType === "product_image" && (!ctx.hasModule("products") || !ctx.can("products.read"))) {
    return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  }
  // Firma del acta de dotación: quien ve Dotación o la persona que firmó
  if (f.entityType === "dotacion_signature" && !(ctx.hasModule("dotacion") && ctx.can("dotacion.read"))) {
    const mine = f.entityId && await ctx.db.dotacionDelivery.findFirst({ where: { id: f.entityId, employeeId: { in: (await ctx.db.employee.findMany({ where: { userId: ctx.user.id }, select: { id: true } })).map((e) => e.id) } }, select: { id: true } });
    if (!mine) return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  }
  // Fotos del documento y del visitante: solo la administración de Visitas y la recepción de esa sede
  if (f.entityType === "visit_evidence" && (!ctx.hasModule("visits") || !f.entityId || !(await canSeeEvidence(ctx, f.entityId)))) {
    return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  }
  // Adjuntos del panel de actividad: quien lo descarga debe poder leer el registro dueño
  if (f.entityType?.startsWith("att:")) {
    const def = getEntityOrNull(f.entityType.slice(4));
    const row = def && f.entityId && ctx.hasModule(def.module) && ctx.can(def.readPermission) ? await def.load(ctx.db, f.entityId) : null;
    // Además, el registro debe estar dentro de lo que la persona puede ver (vendedor limitado, mesa de ayuda por equipo)
    if (!def || !row || !canTouchRecord(ctx, def.type, row)) {
      return NextResponse.json({ error: "No autorizado" }, { status: 403 });
    }
  }
  // Multimedia en Supabase Storage: redirige a una URL firmada de corta duración (soporta rangos para <video>)
  if (f.storageKey.startsWith("sb:")) {
    const url = await signedMediaUrl(f.storageKey, 60 * 30);
    if (!url) return NextResponse.json({ error: "Almacenamiento de videos no disponible" }, { status: 503 });
    return NextResponse.redirect(url, { status: 302, headers: { "Cache-Control": "private, no-store" } });
  }
  if (!f.data) return NextResponse.json({ error: "Archivo no encontrado" }, { status: 404 });
  // Solo se abren en el navegador tipos que no ejecutan código (HTML o SVG subidos, p. ej. desde Odoo, se descargan)
  const inlineSafe = /^(image\/(png|jpe?g|gif|webp|avif)|application\/pdf|video\/|audio\/|text\/plain$)/i.test(f.mimeType);
  const download = req.nextUrl.searchParams.has("download") || !inlineSafe;
  return new NextResponse(new Uint8Array(f.data), {
    headers: {
      "Content-Type": inlineSafe ? f.mimeType : "application/octet-stream",
      // El visor de PDF del navegador no abre en un documento con sandbox
      ...(/^application\/pdf$/i.test(f.mimeType) ? {} : { "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'" }),
      "Content-Length": String(f.size),
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
