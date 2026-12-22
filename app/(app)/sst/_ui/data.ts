import type { ExecContext, OrgContext } from "@/lib/core/context";
import { FORMS, formOf } from "@/lib/apps/sst/catalog";

/** Trabajadores para los formatos (incluye retirados para mostrar registros antiguos; los selectores usan `active`). */
export async function sstPeople(ctx: ExecContext) {
  const all = await ctx.db.employee.findMany({
    select: { id: true, name: true, position: true, documentNumber: true, status: true, arlRiskLevel: true },
    orderBy: { name: "asc" },
  });
  return { all, active: all.filter((e) => e.status !== "TERMINATED") };
}

/** Obligaciones periódicas del SG-SST: cada cuántos días debe existir un registro del formato. */
export const DUTIES: { form: string; label: string; days: number; norm: string }[] = [
  { form: "autoevaluacion", label: "Autoevaluación de estándares mínimos y registro ante el Ministerio del Trabajo", days: 366, norm: "Res. 0312/2019 art. 27-28 · registro anual según circular del Ministerio" },
  { form: "acta-copasst", label: "Reunión del COPASST o Vigía", days: 31, norm: "Res. 2013/1986 art. 7 · mensual" },
  { form: "acta-ccl", label: "Reunión del Comité de Convivencia Laboral", days: 31, norm: "Res. 3461/2025 art. 9 · mensual" },
  { form: "inspeccion", label: "Inspección de seguridad", days: 92, norm: "Res. 0312/2019 est. 4.2.4" },
  { form: "capacitacion", label: "Capacitación en SST", days: 92, norm: "Decreto 1072/2015 art. 2.2.4.6.11" },
  { form: "peligro", label: "Actualización de la matriz de peligros", days: 366, norm: "Decreto 1072/2015 art. 2.2.4.6.15" },
  { form: "simulacro", label: "Simulacro de emergencia", days: 366, norm: "Decreto 1072/2015 art. 2.2.4.6.25" },
  { form: "auditoria", label: "Auditoría interna", days: 366, norm: "Decreto 1072/2015 art. 2.2.4.6.29" },
  { form: "revision-direccion", label: "Revisión por la alta dirección", days: 366, norm: "Decreto 1072/2015 art. 2.2.4.6.31" },
  { form: "psicosocial", label: "Evaluación de riesgo psicosocial (batería)", days: 731, norm: "Res. 2764/2022 · anual si el riesgo es alto" },
  { form: "comite", label: "Conformación de comités (vigencia de 2 años)", days: 731, norm: "Res. 2013/1986 · Res. 3461/2025 art. 5" },
];

/** ¿Puede ver los registros de este formato? Los confidenciales piden sst.confidential. */
export const canSee = (ctx: OrgContext, formKey: string) => !formOf(formKey)?.sensitive || ctx.can("sst.confidential");
/** Formatos confidenciales que este usuario no puede ver (para excluirlos de listados generales). */
export const hiddenForms = (ctx: OrgContext) => (ctx.can("sst.confidential") ? [] : FORMS.filter((f) => f.sensitive).map((f) => f.key));
/** ¿Puede ver los datos de salud (campos confidenciales de formatos como el reporte de accidente)? */
export const canConfidential = (ctx: OrgContext) => ctx.can("sst.confidential");
/** Excluye los anulados */
export const LIVE = { status: { not: "void" } } as const;
