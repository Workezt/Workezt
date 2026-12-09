import { requirePermission } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { actionLabel, actorNames, auditWhere, describeChanges, readFilters, resolveEntities, savedTitle, typeLabel } from "@/lib/core/audit-view";

const MAX = 10_000;
// Un texto que empieza por = + - @ (aunque tenga espacios antes) se abriría como fórmula en Excel: se antepone un apóstrofo
const cell = (raw: string) => {
  const v = /^\s*[=+\-@]|^[\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[";\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};

/** Descarga la auditoría filtrada en CSV (punto y coma, para abrir en Excel). Máximo 10.000 filas. */
export async function GET(request: Request) {
  const ctx = await requirePermission("audit.read");
  // "No puede exportar listas a CSV" también aplica a la auditoría
  if (ctx.restricted("deny:export")) return new Response("Tu rol no permite descargar listas.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const url = new URL(request.url);
  const f = readFilters((k) => url.searchParams.get(k));
  const logs = await ctx.db.auditLog.findMany({ where: auditWhere(f), orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: MAX });
  const people = await orgPeople(ctx);
  const [refs, names] = await Promise.all([
    resolveEntities(ctx, logs),
    actorNames(ctx, logs.map((l) => l.actorId), new Map(people.map((u) => [u.id, u.name]))),
  ]);
  const rows = [["Fecha", "Hora", "Quién", "Qué pasó", "Tipo de registro", "Registro", "Detalle", "Acción técnica", "Id del registro"]];
  for (const l of logs) {
    const ref = l.entityId ? refs.get(`${l.entityType}:${l.entityId}`) : undefined;
    rows.push([
      l.createdAt.toLocaleDateString("es-CO", { timeZone: "America/Bogota" }),
      l.createdAt.toLocaleTimeString("es-CO", { timeZone: "America/Bogota" }),
      l.actorId ? names.get(l.actorId) ?? "Usuario eliminado" : "Sistema",
      actionLabel(l.action, l.entityType),
      typeLabel(l.entityType),
      ref?.title ?? (l.entityId && savedTitle(l.changes) ? `${savedTitle(l.changes)} (eliminado)` : ""),
      describeChanges(l.action, l.changes).join(" · "),
      l.action,
      l.entityId ?? "",
    ]);
  }
  const csv = rows.map((r) => r.map(cell).join(";")).join("\r\n");
  const stamp = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Bogota" });
  return new Response(`﻿${csv}\r\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="auditoria-${stamp}.csv"`, "Cache-Control": "private, no-store" },
  });
}
