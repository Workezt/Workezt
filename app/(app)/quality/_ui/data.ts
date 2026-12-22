import type { OrgContext } from "@/lib/core/context";
import { FORMS, formOf } from "@/lib/apps/quality/catalog";
import { enabledStandards } from "@/lib/apps/quality/systems";

/** Normas activas de la empresa (la ISO 9001 siempre). */
export const qualityStandards = (ctx: OrgContext) => enabledStandards(ctx.org.settings);
/** ¿Puede ver los registros de este formato? Los reservados piden quality.confidential. */
export const canSeeForm = (ctx: OrgContext, formKey: string) => !formOf(formKey)?.sensitive || ctx.can("quality.confidential");
/** Formatos reservados que el usuario no puede ver (para excluirlos de listas). */
export const hiddenQualityForms = (ctx: OrgContext) => (ctx.can("quality.confidential") ? [] : FORMS.filter((f) => f.sensitive).map((f) => f.key));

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

export const STATUS_LABEL: Record<string, string> = { open: "Abierto", closed: "Cerrado", void: "Anulado", superseded: "Reemplazado" };
export const STATUS_TONE: Record<string, string> = { open: "slate", closed: "emerald", void: "rose", superseded: "amber" };
