/**
 * Retención en la fuente por pagos laborales — procedimiento 1 (art. 385 E.T.), con la depuración del art. 388 E.T.
 * y la tabla del art. 383 E.T. (en UVT, modificada por la Ley 2010 de 2019; la Ley 2277 de 2022 no cambió la tabla).
 *
 * Fuentes:
 *  - Art. 383 E.T. (tabla): http://www.secretariasenado.gov.co/senado/basedoc/estatuto_tributario_pr015.html
 *  - Art. 387 E.T. (dependientes 10 % hasta 32 UVT/mes; intereses de vivienda hasta 100 UVT/mes; medicina prepagada
 *    hasta 16 UVT/mes — DUR 1625 de 2016, art. 1.2.4.1.18): mismo enlace.
 *  - Art. 388 E.T. (depuración: deducciones + rentas exentas ≤ 40 % de los pagos menos ingresos no constitutivos).
 *  - Doctrina DIAN sobre la Ley 2277 de 2022 en retención (Oficios 3966 y 11080 de 2023): en retención NO aplica el tope
 *    de 1.340 UVT (es de la depuración anual, art. 336) ni los 72 UVT por dependiente; SÍ aplica el límite anual de 790 UVT
 *    de la renta exenta del 25 %, controlado por trabajador:
 *    https://normograma.dian.gov.co/dian/compilacion/docs/oficio_dian_3966_2023.htm
 *    https://normograma.dian.gov.co/dian/compilacion/docs/oficio_dian_11080_2023.htm
 *  - Auxilio de transporte: forma parte de la base de retención (Concepto DIAN 39293 de 2003):
 *    https://normograma.dian.gov.co/dian/compilacion/docs/concepto_tributario_dian_0039293_2003.htm
 *  - Intereses de vivienda: hasta 100 UVT mensuales (DUR 1625 de 2016, art. 1.2.4.1.27 — verificar numeración).
 *  - Aportes voluntarios AFC/FPV: 30 % del ingreso y 3.800 UVT al año (arts. 126-1 y 126-4 E.T.) — verificar.
 *
 * Es un cálculo de apoyo para la nómina: el contador debe revisar los soportes (certificados de dependientes,
 * intereses de vivienda, medicina prepagada y aportes voluntarios) que la persona entregó.
 */

/** Tabla del art. 383 E.T.: [desde UVT (exclusivo), hasta UVT (inclusivo), tarifa marginal, UVT fijas]. */
export const ART_383: [number, number, number, number][] = [
  [0, 95, 0, 0],
  [95, 150, 0.19, 0],
  [150, 360, 0.28, 10],
  [360, 640, 0.33, 69],
  [640, 945, 0.35, 162],
  [945, 2300, 0.37, 268],
  [2300, Infinity, 0.39, 770],
];

/** Impuesto en UVT para una base gravable mensual en UVT (art. 383 E.T.). */
export function art383Uvt(baseUvt: number) {
  const row = ART_383.find(([from, to]) => baseUvt > from && baseUvt <= to);
  if (!row || row[2] === 0) return 0;
  return (baseUvt - row[0]) * row[2] + row[3];
}

/** Límites mensuales en UVT usados en la retención (los anuales de la ley divididos por 12). */
export const LIMITS = {
  /** Art. 387 E.T.: dependientes, 10 % de los ingresos brutos laborales, máximo 32 UVT mensuales */
  dependentPct: 0.1, dependentUvt: 32,
  /** Art. 119 E.T. y art. 387: intereses o corrección monetaria en préstamos de vivienda, máximo 100 UVT mensuales */
  housingUvt: 100,
  /** Art. 387 E.T. y DUR 1.2.4.1.18: medicina prepagada y seguros de salud, máximo 16 UVT mensuales */
  prepaidUvt: 16,
  /** Arts. 126-1 y 126-4 E.T.: aportes voluntarios a pensiones y AFC/AVC, hasta 30 % del ingreso laboral (y 3.800 UVT al año) */
  voluntaryPct: 0.3, voluntaryUvtYear: 3800,
  /** Art. 206 num. 10 E.T. (Ley 2277 de 2022): 25 % exento, máximo 790 UVT anuales por trabajador */
  exempt25Pct: 0.25, exempt25UvtYear: 790,
  /** Art. 388 E.T.: deducciones + rentas exentas ≤ 40 % (en retención no aplica el tope de 1.340 UVT, Oficio DIAN 3966 de 2023) */
  globalPct: 0.4,
} as const;

export type SalaryWhInput = {
  uvt: number;
  /** Todos los pagos laborales del mes (salario, horas extra, recargos, incapacidades, bonos, auxilio de transporte) */
  earnings: number;
  /** Aportes obligatorios de la persona: salud 4 % y pensión 4 % + fondo de solidaridad (ingresos no constitutivos, arts. 55 y 56 E.T.) */
  health: number;
  pension: number;
  /** Aportes voluntarios a pensiones (RAIS / fondos voluntarios) y cuentas AFC/AVC del mes (rentas exentas) */
  voluntary?: number;
  /** Intereses de vivienda pagados en el mes (deducción) */
  housingInterest?: number;
  /** Medicina prepagada o seguro de salud del mes (deducción) */
  prepaidHealth?: number;
  /** Tiene dependientes con soporte entregado (deducción del 10 %) */
  dependent?: boolean;
  /**
   * UVT de la renta exenta del 25 % que quedan del límite anual de 790 en el año. Si no se da, se usa 790/12 por mes
   * (práctica para repartir el límite; la DIAN solo dice que es anual por trabajador — verificar).
   */
  exempt25RemainingUvt?: number;
};

export type SalaryWhStep = { label: string; amount: number };

const r0 = (v: number) => Math.round(v);

/**
 * Procedimiento 1: base gravable del mes y retención.
 * Orden de la depuración (art. 388 E.T.): ingresos laborales − ingresos no constitutivos (aportes obligatorios) =
 * subtotal 1; − deducciones (dependientes, vivienda, prepagada) − rentas exentas (aportes voluntarios) = subtotal 2;
 * − 25 % exento del subtotal 2 (tope anual de 790 UVT); y todo lo restado como deducciones + exentas, incluido el 25 %, no
 * puede pasar del 40 % del subtotal 1. La retención va al peso: el redondeo a miles (art. 577 E.T.) es para los
 * renglones de las declaraciones (350, 220), no para lo que se descuenta en el desprendible.
 */
export function salaryWithholding(i: SalaryWhInput) {
  const u = i.uvt;
  const steps: SalaryWhStep[] = [];
  const earnings = Math.max(0, i.earnings);
  steps.push({ label: "Pagos laborales del mes", amount: r0(earnings) });
  const incr = Math.max(0, i.health) + Math.max(0, i.pension);
  steps.push({ label: "Menos ingresos no constitutivos de renta (aportes obligatorios a salud y pensión)", amount: -r0(incr) });
  const sub1 = Math.max(0, earnings - incr);
  steps.push({ label: "Subtotal 1 (ingreso neto)", amount: r0(sub1) });
  const dependent = i.dependent ? Math.min(earnings * LIMITS.dependentPct, LIMITS.dependentUvt * u) : 0;
  const housing = Math.min(Math.max(0, i.housingInterest ?? 0), LIMITS.housingUvt * u);
  const prepaid = Math.min(Math.max(0, i.prepaidHealth ?? 0), LIMITS.prepaidUvt * u);
  const voluntary = Math.min(Math.max(0, i.voluntary ?? 0), earnings * LIMITS.voluntaryPct, (LIMITS.voluntaryUvtYear / 12) * u);
  const deductions = dependent + housing + prepaid;
  if (dependent) steps.push({ label: "Deducción por dependientes (10 %, máx. 32 UVT)", amount: -r0(dependent) });
  if (housing) steps.push({ label: "Intereses de vivienda (máx. 100 UVT)", amount: -r0(housing) });
  if (prepaid) steps.push({ label: "Medicina prepagada (máx. 16 UVT)", amount: -r0(prepaid) });
  if (voluntary) steps.push({ label: "Aportes voluntarios a pensión y AFC (renta exenta)", amount: -r0(voluntary) });
  const sub2 = Math.max(0, sub1 - deductions - voluntary);
  const exemptCapUvt = Math.max(0, i.exempt25RemainingUvt ?? LIMITS.exempt25UvtYear / 12);
  const exempt25 = Math.min(sub2 * LIMITS.exempt25Pct, exemptCapUvt * u);
  steps.push({ label: "Renta exenta del 25 % (art. 206 num. 10, máx. 790 UVT al año)", amount: -r0(exempt25) });
  const claimed = deductions + voluntary + exempt25;
  const cap = sub1 * LIMITS.globalPct;
  const allowed = Math.min(claimed, cap);
  if (allowed < claimed) steps.push({ label: "Ajuste por el límite del 40 % (art. 388 E.T.)", amount: r0(claimed - allowed) });
  const base = Math.max(0, sub1 - allowed);
  steps.push({ label: "Base gravable", amount: r0(base) });
  const baseUvt = u > 0 ? base / u : 0;
  const taxUvt = art383Uvt(baseUvt);
  const amount = Math.round(taxUvt * u);
  return { steps, base: r0(base), baseUvt: Math.round(baseUvt * 100) / 100, taxUvt: Math.round(taxUvt * 100) / 100, amount, exempt25: r0(exempt25), limited: allowed < claimed };
}
