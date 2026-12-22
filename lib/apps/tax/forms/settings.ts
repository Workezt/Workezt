import type { ExecContext } from "@/lib/core/context";
import { ValidationError } from "../../crm";
import { patch } from "../config";

/**
 * Ajustes de los borradores de formularios DIAN (se guardan en la configuración de la app «tax», clave `forms`):
 * - payrollWithholding: calcular la retención en la fuente por salarios en la liquidación de nómina (apagado por defecto:
 *   así la nómina que ya existe no cambia hasta que Talento humano y el contador lo decidan).
 * - employees: datos que la persona soportó para la depuración (dependientes, intereses de vivienda, prepagada, voluntarios).
 * - autoRetentionRate: tarifa de autorretención especial de renta de la actividad (CIIU) de la empresa según el Decreto 572 de
 *   2025 (0,55 % a 4,5 %); autoRetentionRatePrior: la tarifa anterior a ese decreto (0,4 / 0,8 / 1,6 %, Decreto 2201 de 2016),
 *   que rige antes de junio de 2025 y durante la suspensión (mayo y junio de 2026). null = la empresa no es autorretenedora.
 * - map110: cuentas PUC (prefijos) que alimentan cada renglón del formulario 110; vacío = el mapeo por defecto.
 */
export type EmployeeWh = { dependent: boolean; housing: number; prepaid: number; voluntary: number };
export type FormsConfig = {
  payrollWithholding: boolean;
  employees: Record<string, EmployeeWh>;
  autoRetentionRate: number | null;
  autoRetentionRatePrior: number | null;
  map110: Record<string, string[]>;
};

/**
 * Tarifas de autorretención especial de renta (art. 1.2.6.8 DUR 1625 de 2016):
 * - Decreto 572 de 2025: https://normograma.dian.gov.co/dian/compilacion/docs/decreto_0572_2025.htm
 * - Antes (Decreto 2201 de 2016): 0,4 %, 0,8 % y 1,6 %.
 * El Consejo de Estado suspendió el Decreto 572 el 7-may-2026 (Comunicado DIAN 070 de 2026) y levantó la suspensión con
 * efectos desde el 1-jul-2026 (Exp. 30229, auto del 2-jun-2026):
 * https://normograma.dian.gov.co/dian/compilacion/docs/11001-03-27-000-2025-00055-00(30229)_20260602.htm
 */
export const AUTO_RATES = [0.55, 1.1, 1.2, 1.7, 2.2, 2.4, 2.7, 2.8, 3.5, 4.5] as const;
export const AUTO_RATES_PRIOR = [0.4, 0.8, 1.6] as const;

/** Tarifa que aplica en un mes: la anterior antes de jun-2025 y en may–jun-2026 (suspensión); la del Decreto 572 en lo demás. */
export function autoRateFor(cfg: Pick<FormsConfig, "autoRetentionRate" | "autoRetentionRatePrior">, year: number, month: number) {
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  const prior = ym < "2025-06" || ym === "2026-05" || ym === "2026-06";
  return { rate: prior ? cfg.autoRetentionRatePrior : cfg.autoRetentionRate, prior, split: ym === "2026-05" };
}

const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

export async function formsConfig(ctx: ExecContext): Promise<FormsConfig> {
  const m = await ctx.db.organizationModule.findFirst({ where: { moduleKey: "tax" }, select: { config: true } });
  const f = (((m?.config ?? {}) as Record<string, unknown>).forms ?? {}) as Partial<FormsConfig>;
  const employees: Record<string, EmployeeWh> = {};
  for (const [id, e] of Object.entries(f.employees ?? {})) employees[id] = { dependent: e?.dependent === true, housing: num(e?.housing), prepaid: num(e?.prepaid), voluntary: num(e?.voluntary) };
  const rate = Number(f.autoRetentionRate), prior = Number(f.autoRetentionRatePrior);
  const map110: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(f.map110 ?? {})) if (Array.isArray(v)) map110[k] = v.map(String).filter((p) => /^-?\d{1,10}$/.test(p));
  return {
    payrollWithholding: f.payrollWithholding === true,
    employees,
    autoRetentionRate: (AUTO_RATES as readonly number[]).includes(rate) ? rate : null,
    autoRetentionRatePrior: (AUTO_RATES_PRIOR as readonly number[]).includes(prior) ? prior : null,
    map110,
  };
}

async function patchForms(ctx: ExecContext, change: (f: Record<string, unknown>) => Record<string, unknown>) {
  await patch(ctx, (c) => ({ ...c, forms: change({ ...((c.forms ?? {}) as Record<string, unknown>) }) }));
}

export async function savePayrollWithholding(ctx: ExecContext, enabled: boolean) {
  await patchForms(ctx, (f) => ({ ...f, payrollWithholding: enabled }));
}

export async function saveEmployeeWh(ctx: ExecContext, employeeId: string, d: EmployeeWh) {
  for (const [k, v] of [["housing", d.housing], ["prepaid", d.prepaid], ["voluntary", d.voluntary]] as const) {
    if (!Number.isFinite(v) || v < 0 || v > 1_000_000_000) throw new ValidationError({ [k]: "Valor inválido" });
  }
  await ctx.db.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { id: true } });
  await patchForms(ctx, (f) => ({ ...f, employees: { ...((f.employees ?? {}) as Record<string, EmployeeWh>), [employeeId]: { dependent: d.dependent, housing: Math.round(d.housing), prepaid: Math.round(d.prepaid), voluntary: Math.round(d.voluntary) } } }));
}

export async function saveAutoRetention(ctx: ExecContext, rate: number | null, prior: number | null) {
  if (rate != null && !(AUTO_RATES as readonly number[]).includes(rate)) throw new ValidationError({ rate: "Elige una tarifa del Decreto 572 de 2025" });
  if (prior != null && !(AUTO_RATES_PRIOR as readonly number[]).includes(prior)) throw new ValidationError({ prior: "La tarifa anterior es 0,4 %, 0,8 % o 1,6 %" });
  await patchForms(ctx, (f) => ({ ...f, autoRetentionRate: rate, autoRetentionRatePrior: prior }));
}

export async function saveMap110(ctx: ExecContext, map: Record<string, string[]>) {
  for (const [k, v] of Object.entries(map)) {
    if (v.some((p) => !/^-?\d{1,10}$/.test(p))) throw new ValidationError({ [k]: "Escribe códigos de cuenta (solo números; con «-» delante para restar) separados por coma" });
  }
  await patchForms(ctx, (f) => ({ ...f, map110: map }));
}
