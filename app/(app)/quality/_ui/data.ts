import type { OrgContext } from "@/lib/core/context";

/** Trabajadores para los formatos (incluye retirados para mostrar registros antiguos; los selectores usan `active`). */
export async function qualityPeople(ctx: OrgContext) {
  const all = await ctx.db.employee.findMany({
    select: { id: true, name: true, position: true, documentNumber: true, status: true },
    orderBy: { name: "asc" },
  });
  return { all, active: all.filter((e) => e.status !== "TERMINATED") };
}

/** Excluye los anulados */
export const LIVE = { status: { not: "void" } } as const;

export const STATUS_LABEL: Record<string, string> = { open: "Abierto", closed: "Cerrado", void: "Anulado" };
export const STATUS_TONE: Record<string, string> = { open: "slate", closed: "emerald", void: "rose" };
