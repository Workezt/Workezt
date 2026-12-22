import { requireModule } from "@/lib/core/context";
import { readStatus } from "@/lib/apps/knowledge";

const MAX = 20_000;
// Un texto que empieza por = + - @ se abriría como fórmula en Excel: se antepone un apóstrofo
const cell = (raw: string) => {
  const v = /^\s*[=+\-@]|^[\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[";\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};
const co = (d: Date) => [d.toLocaleDateString("es-CO", { timeZone: "America/Bogota" }), d.toLocaleTimeString("es-CO", { timeZone: "America/Bogota" })];

/**
 * Evidencia de lectura para auditoría (CSV con punto y coma): quién está pendiente de la versión vigente y todas las
 * confirmaciones «Leí y entendí» de todas las versiones, con fecha, hora, IP y navegador.
 */
export async function GET(_req: Request, { params }: RouteContext<"/knowledge/[id]/lecturas">) {
  const ctx = await requireModule("knowledge", "knowledge.read");
  if (ctx.restricted("deny:export")) return new Response("Tu rol no permite descargar listas.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const { id } = await params;
  const k = await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { id: true, title: true, docCode: true, version: true, status: true } });
  if (!k) return new Response("Documento no encontrado", { status: 404 });
  const [acks, stats, ms] = await Promise.all([
    ctx.db.knowledgeReadAck.findMany({ where: { itemId: id }, orderBy: [{ version: "desc" }, { readAt: "asc" }], take: MAX }),
    readStatus(ctx, [k]),
    ctx.db.membership.findMany({ select: { userId: true, status: true, user: { select: { name: true, email: true } } } }),
  ]);
  const who = new Map(ms.map((m) => [m.userId, m]));
  const rows = [["Documento", "Versión", "Persona", "Correo", "Estado", "Fecha", "Hora", "IP", "Navegador"]];
  const doc = k.docCode ? `${k.docCode} · ${k.title}` : k.title;
  for (const u of stats.get(id)?.pending ?? []) rows.push([doc, `v${k.version}`, who.get(u)?.user.name ?? "", who.get(u)?.user.email ?? "", "Pendiente", "", "", "", ""]);
  for (const a of acks) {
    const m = who.get(a.userId);
    rows.push([doc, `v${a.version}`, m?.user.name ?? "Usuario eliminado", m?.user.email ?? "", m && m.status !== "ACTIVE" ? "Leído (ya no está en la empresa)" : "Leído y entendido", ...co(a.readAt), a.ip ?? "", a.userAgent ?? ""]);
  }
  const csv = rows.map((r) => r.map(cell).join(";")).join("\r\n");
  const stamp = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Bogota" });
  const name = (k.docCode ?? "documento").replace(/[^A-Za-z0-9.-]/g, "_");
  return new Response(`\uFEFF${csv}\r\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="lecturas-${name}-${stamp}.csv"`, "Cache-Control": "private, no-store" },
  });
}
