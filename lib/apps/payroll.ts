/**
 * Nómina colombiana (estimado), traída del módulo de Talento humano de OR-K WORK.
 *
 *  - Parámetros legales por año (SMMLV y auxilio de transporte) con ajuste manual y exoneración (art. 114-1 E.T.).
 *  - Costo mensual para la empresa de cada persona: salario, auxilio, seguridad social, parafiscales y provisión de prestaciones.
 *  - Cuánto se le paga en cada pago (mensual o quincenal), prima, cesantías e intereses, y la liquidación si terminara hoy.
 *  - Planilla de seguridad social (PILA) por fondo, prorrateada por días y redondeada como lo hacen los operadores.
 *
 * Es una referencia: no incluye retención en la fuente ni indemnizaciones. La liquidación del mes (payroll-run.ts) suma
 * horas extra, incapacidades y licencias no remuneradas aprobadas (ver slipFor).
 */

export type PayrollParams = {
  year: number;
  minimumWage: number;
  transportAllowance: number;
  /** Exonerada de salud 8.5%, SENA e ICBF para salarios < 10 SMMLV (art. 114-1 E.T.). */
  exempt: boolean;
  /** Talento humano cambió los valores legales de ese año. */
  manual?: boolean;
};

/** SMMLV y auxilio de transporte que decreta el Gobierno cada año. */
export const LEGAL_PAYROLL: Record<number, { minimumWage: number; transportAllowance: number; source: string }> = {
  2024: { minimumWage: 1_300_000, transportAllowance: 162_000, source: "Decretos 2292 y 2293 de 2023" },
  2025: { minimumWage: 1_423_500, transportAllowance: 200_000, source: "Decretos 1572 y 1573 de 2024" },
  2026: {
    minimumWage: 1_750_905,
    transportAllowance: 249_095,
    source: "Decretos 1469 y 1470 de 2025, ratificado transitoriamente por el Decreto 0159 de 2026",
  },
  2027: { minimumWage: 1_927_746, transportAllowance: 294_254, source: "Decretos 1985 y 1986 de 2026" },
};

/** Valores legales de un año (el último conocido si ese año aún no está cargado). */
export function legalPayroll(year: number) {
  const known = Object.keys(LEGAL_PAYROLL).map(Number).sort((x, y) => x - y);
  const use = known.filter((y) => y <= year).at(-1) ?? known[0];
  return { year, ...LEGAL_PAYROLL[use], outdated: use !== year };
}

export type ResolvedPayroll = PayrollParams & { source: string; outdated: boolean };

/** Parámetros vigentes en `year`: los legales, salvo que Talento humano haya puesto otros para ese mismo año. */
export function resolvePayroll(stored: Partial<PayrollParams> | null | undefined, year: number): ResolvedPayroll {
  const legal = legalPayroll(year);
  const exempt = stored?.exempt ?? true;
  if (stored?.manual && stored.year === year && stored.minimumWage && stored.transportAllowance) {
    return { year, minimumWage: stored.minimumWage, transportAllowance: stored.transportAllowance, exempt, manual: true, source: "Valor manual de Talento humano", outdated: false };
  }
  return { year, minimumWage: legal.minimumWage, transportAllowance: legal.transportAllowance, exempt, manual: false, source: legal.source, outdated: legal.outdated };
}

/** Parámetros de la empresa guardados en `organization.settings.payroll`. */
export const payrollParams = (settings: unknown, year = Number(localToday().slice(0, 4))) =>
  resolvePayroll((settings as { payroll?: Partial<PayrollParams> } | null)?.payroll, year);

/** Tarifa ARL del empleador por clase de riesgo (Decreto 1772 de 1994). */
export const ARL_RATE = [0.00522, 0.01044, 0.02436, 0.0435, 0.0696] as const;
export const ARL_LABEL = ["I · Mínimo (oficina)", "II · Bajo", "III · Medio", "IV · Alto", "V · Máximo"];

/** Tope del ingreso base de cotización: 25 SMMLV (art. 18 Ley 100 de 1993, modificado por la Ley 797 de 2003). */
export const ibcCap = (ibc: number, smmlv: number) => Math.min(ibc, 25 * smmlv);

/**
 * Fondo de Solidaridad Pensional a cargo de la persona (art. 8 Ley 797 de 2003): 1% desde 4 SMMLV; desde 16 SMMLV,
 * 0,2 puntos más por cada salario mínimo, hasta 2% en 20 o más.
 */
export function solidarityRate(ibc: number, smmlv: number) {
  const s = ibc / smmlv;
  if (s < 4) return 0;
  if (s < 16) return 0.01;
  return Math.min(20, 10 + 2 * (Math.floor(s) - 15)) / 1000;
}
const pct = (r: number) => `${Number((r * 100).toFixed(1)).toLocaleString("es-CO")}%`;

/* ─────────────────────────────── Contratos ─────────────────────────────── */

/** Contratos laborales (con prestaciones y seguridad social a cargo de la empresa). */
export const isEmployment = (t: string) => t === "INDEFINITE" || t === "FIXED_TERM" || t === "WORK_OR_LABOR" || t === "TEMPORARY" || t === "APPRENTICESHIP";
export const isApprentice = (t: string) => t === "APPRENTICESHIP";

export type PayProfile = {
  contractType: string;
  /** Salario integral (art. 132 C.S.T.): sin prima, cesantías ni auxilio; cotiza sobre el 70%. */
  integralSalary?: boolean | null;
  salaryAmount: number | null;
  /** MONTHLY | BIWEEKLY | HOURLY: cómo está expresado el salario. */
  salaryPeriod?: string | null;
  arlRiskLevel?: number | null;
  transportAllowance?: boolean | null;
  paysOwnSocialSecurity?: boolean | null;
  bonusAmount?: number | null;
  paymentFrequency?: string | null;
  payWindows?: unknown;
  hireDate?: Date | string | null;
  terminationDate?: Date | string | null;
};

/**
 * Jornada máxima legal semanal (Ley 2101 de 2021): baja gradualmente cada 15 de julio hasta 42 horas en 2026.
 * Las horas del mes legal son 5 veces la semanal (48 → 240, 42 → 210).
 */
export function legalWeeklyHours(day: string = localToday()) {
  const steps: [string, number][] = [["2026-07-15", 42], ["2025-07-15", 44], ["2024-07-15", 46], ["2023-07-15", 47]];
  return steps.find(([from]) => day >= from)?.[1] ?? 48;
}
export const legalMonthlyHours = (day?: string) => legalWeeklyHours(day) * 5;

/** Salario mensual equivalente (quincenal ×2, por hora × las horas del mes legal vigente). */
export const monthlyBase = (amount: number | null | undefined, period?: string | null, day?: string) =>
  !amount ? 0 : period === "BIWEEKLY" ? amount * 2 : period === "HOURLY" ? amount * legalMonthlyHours(day) : amount;

/** Salario integral: lo que cotiza seguridad social y parafiscales es el 70% (art. 49 Ley 789 de 2002). */
export const INTEGRAL_FACTOR = 0.7;
/** Mínimo legal del salario integral: 10 SMMLV más el factor prestacional del 30% = 13 SMMLV. */
export const INTEGRAL_MIN_SMMLV = 13;

export type PayWindow = { from: number; to: number };
/** Días de pago guardados en la ficha (se ignora lo que no tenga forma de ventana). */
export function payWindowsOf(v: unknown): PayWindow[] {
  if (!Array.isArray(v)) return [];
  return v.map((w) => ({ from: Math.trunc(Number((w as PayWindow)?.from) || 0), to: Math.trunc(Number((w as PayWindow)?.to) || 0) }))
    .filter((w) => w.from >= 1 && w.to >= w.from && w.to <= 31);
}

/** Los pagos de un mes: quincenal paga dos veces, lo demás una. */
export const payParts = (frequency: string | null | undefined): { part: 1 | 2; label: string; suffix: string }[] =>
  frequency === "BIWEEKLY"
    ? [{ part: 1, label: "1.ª quincena", suffix: " Q1" }, { part: 2, label: "2.ª quincena", suffix: " Q2" }]
    : [{ part: 1, label: "Pago del mes", suffix: "" }];

/* ─────────────────────────────── Costo mensual ─────────────────────────────── */

export type CostLine = { label: string; amount: number; hint?: string };
/** Aporte de un fondo en la planilla PILA, sin redondear. */
export type PilaPart = { label: string; amount: number };

/** Lo que cobra la planilla por `days` trabajados (mes de 30 días): cada fondo prorrateado y redondeado al siguiente $100. */
export function pilaAmount(parts: PilaPart[], days: number) {
  return parts.reduce((a, p) => a + Math.ceil((p.amount * Math.min(30, days)) / 30 / 100) * 100, 0);
}

/**
 * Costo mensual de una persona en Colombia (estimado).
 * Laboral: salario + bono + auxilio + seguridad social del empleador, parafiscales y prestaciones.
 * Contratista: los honorarios, con la seguridad social que paga por su cuenta (40% IBC) como referencia.
 */
export function monthlyCost(p: PayProfile, params: PayrollParams) {
  const base = monthlyBase(p.salaryAmount, p.salaryPeriod);
  if (!base) return null;
  const bonus = Math.max(0, p.bonusAmount ?? 0);

  if (!isEmployment(p.contractType)) {
    const fee = base + bonus;
    const ibc = Math.max(params.minimumWage, fee * 0.4);
    const own = ibc * (0.125 + 0.16 + ARL_RATE[0]);
    return {
      kind: "contractor" as const,
      lines: [{ label: "Honorarios", amount: base }, ...(bonus ? [{ label: "Bono", amount: bonus }] : [])] as CostLine[],
      company: fee,
      employeeNet: fee,
      /** Los contratistas pagan su propia planilla. */
      socialSecurity: [] as PilaPart[],
      reference: p.paysOwnSocialSecurity ? [{ label: "Seguridad social que paga el contratista (≈40% IBC)", amount: Math.round(own) }] : [],
      exempt: false,
    };
  }

  const risk = ARL_RATE[Math.min(5, Math.max(1, p.arlRiskLevel ?? 1)) - 1];

  if (isApprentice(p.contractType)) {
    // Aprendiz SENA: apoyo de sostenimiento + salud y ARL.
    const health = base * 0.125;
    const arl = base * risk;
    return {
      kind: "apprentice" as const,
      lines: [
        { label: "Apoyo de sostenimiento", amount: base },
        { label: "Salud (12.5%)", amount: Math.round(health) },
        { label: "ARL", amount: Math.round(arl) },
      ] as CostLine[],
      company: Math.round(base + health + arl),
      employeeNet: base,
      socialSecurity: [{ label: "Salud", amount: health }, { label: "ARL", amount: arl }] as PilaPart[],
      reference: [] as CostLine[],
      exempt: false,
    };
  }

  const smmlv = params.minimumWage;
  // El bono va aparte del salario (no salarial, art. 128 C.S.T.): sin prestaciones ni parafiscales.
  // Solo lo que pase del 40% del total cotiza salud y pensión (art. 30 Ley 1393 de 2010).
  const salary = base;
  const integral = Boolean(p.integralSalary);
  // Salario integral: aportes y parafiscales sobre el 70%; ya incluye prestaciones (sin prima, cesantías ni auxilio)
  const contributionBase = integral ? salary * INTEGRAL_FACTOR : salary;
  const excess = Math.max(0, bonus - 0.4 * (salary + bonus));
  const ibc = ibcCap(contributionBase + excess, smmlv);
  const transport = !integral && (p.transportAllowance ?? salary <= 2 * smmlv) ? params.transportAllowance : 0;
  const exempt = params.exempt && salary < 10 * smmlv;
  const withTransport = salary + transport;

  const lines: CostLine[] = [
    { label: integral ? "Salario integral" : "Salario", amount: salary },
    ...(bonus ? [{ label: "Bono extra", amount: bonus, hint: "aparte, sin prestaciones" }] : []),
    ...(transport ? [{ label: "Auxilio de transporte", amount: transport }] : []),
    ...(exempt ? [] : [{ label: "Salud empleador (8.5%)", amount: ibc * 0.085 }]),
    { label: "Pensión empleador (12%)", amount: ibc * 0.12 },
    { label: `ARL (${(risk * 100).toFixed(3)}%)`, amount: ibc * risk },
    { label: "Caja de compensación (4%)", amount: contributionBase * 0.04 },
    ...(exempt ? [] : [{ label: "ICBF (3%) + SENA (2%)", amount: contributionBase * 0.05 }]),
    ...(integral ? [] : [
      { label: "Prima de servicios (8.33%)", amount: withTransport * 0.0833, hint: "provisión mensual" },
      { label: "Cesantías (8.33%)", amount: withTransport * 0.0833, hint: "provisión mensual" },
      { label: "Intereses a cesantías (1%)", amount: withTransport * 0.01, hint: "provisión mensual" },
    ]),
    { label: "Vacaciones (4.17%)", amount: salary * 0.0417, hint: "provisión mensual" },
  ].map((l) => ({ ...l, amount: Math.round(l.amount) }));

  const solidarity = solidarityRate(ibc, smmlv);
  const deductions = ibc * (0.04 + 0.04 + solidarity);
  return {
    kind: "employee" as const,
    lines,
    company: lines.reduce((a, l) => a + l.amount, 0),
    /** Lo que va en la planilla PILA, por fondo: aportes del empleador más lo que se le descuenta a la persona. */
    socialSecurity: [
      { label: "Salud", amount: ibc * ((exempt ? 0 : 0.085) + 0.04) },
      { label: "Pensión", amount: ibc * (0.12 + 0.04) },
      ...(solidarity ? [{ label: "Fondo de solidaridad", amount: ibc * solidarity }] : []),
      { label: "ARL", amount: ibc * risk },
      { label: "Caja de compensación", amount: contributionBase * 0.04 },
      ...(exempt ? [] : [{ label: "ICBF y SENA", amount: contributionBase * 0.05 }]),
    ] as PilaPart[],
    employeeNet: Math.round(withTransport + bonus - deductions),
    reference: [
      { label: `Descuentos al empleado: salud 4% + pensión 4%${solidarity ? ` + fondo de solidaridad ${pct(solidarity)}` : ""}`, amount: Math.round(deductions) },
      ...(excess ? [{ label: "El bono supera el 40% de lo que gana la persona; ese excedente cotiza salud y pensión (Ley 1393 de 2010), pero no prestaciones", amount: Math.round(excess) }] : []),
    ] as CostLine[],
    exempt,
  };
}

/* ─────────────────────────────── Pagos y prestaciones ─────────────────────────────── */

/** Días entre dos fechas, ambas incluidas, en el calendario comercial de 30 días (360 al año) que se usa para prestaciones. */
export function days360(from: string, to: string) {
  if (to < from) return 0;
  const [y1, m1, d1] = from.split("-").map(Number);
  const [y2, m2, d2] = to.split("-").map(Number);
  const last2 = new Date(y2, m2, 0).getDate();
  const a = Math.min(d1, 30);
  const b = d2 === last2 ? 30 : Math.min(d2, 30);
  return (y2 - y1) * 360 + (m2 - m1) * 30 + (b - a) + 1;
}

const later = (a: string, b: string) => (a > b ? a : b);
const sooner = (a: string, b: string) => (a < b ? a : b);
/** Día (YYYY-MM-DD) de una fecha guardada como día (medianoche UTC) o ya en texto. */
export const dayOf = (d: Date | string | null | undefined) => (!d ? null : typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10));
/** Hoy en Colombia (YYYY-MM-DD). */
export const localToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });

export type PayLine = { label: string; amount: number };
export type Payment = { part: 1 | 2; label: string; suffix: string; window: string; due: string | null; lines: PayLine[]; gross: number; deductions: number; net: number };
export type Benefit = { label: string; amount: number; accrued: number; due: string; note: string };

/** Fecha en que cierra la ventana de pago `w` en el mes `ym` (el último día del mes si la ventana pasa de él). */
export const dueIn = (w: PayWindow | undefined, ym: string) => {
  if (!w) return null;
  const [y, m] = ym.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${ym}-${String(Math.min(w.to, last)).padStart(2, "0")}`;
};

/** Los pagos de un mes (`ym`): devengado, descuentos y neto de cada uno; el bono se paga entero con el último. */
export function monthPayments(p: PayProfile, params: PayrollParams, ym: string): Payment[] {
  const base = monthlyBase(p.salaryAmount, p.salaryPeriod);
  if (!base || p.paymentFrequency === "PER_DELIVERY") return [];
  const bonus = Math.max(0, p.bonusAmount ?? 0);
  const smmlv = params.minimumWage;
  const windows = payWindowsOf(p.payWindows);
  let monthly: PayLine[];
  let deductions: PayLine[] = [];
  if (!isEmployment(p.contractType)) {
    monthly = [{ label: "Honorarios", amount: base }, ...(bonus ? [{ label: "Bono", amount: bonus }] : [])];
  } else if (isApprentice(p.contractType)) {
    monthly = [{ label: "Apoyo de sostenimiento", amount: base }];
  } else {
    const integral = Boolean(p.integralSalary);
    const excess = Math.max(0, bonus - 0.4 * (base + bonus));
    const ibc = ibcCap((integral ? base * INTEGRAL_FACTOR : base) + excess, smmlv);
    const solidarity = solidarityRate(ibc, smmlv);
    const transport = !integral && (p.transportAllowance ?? base <= 2 * smmlv) ? params.transportAllowance : 0;
    monthly = [
      { label: integral ? "Salario integral" : "Salario", amount: base },
      ...(transport ? [{ label: "Auxilio de transporte", amount: transport }] : []),
      ...(bonus ? [{ label: "Bono extra", amount: bonus }] : []),
    ];
    deductions = [
      { label: "Salud (4%)", amount: -ibc * 0.04 },
      { label: "Pensión (4%)", amount: -ibc * 0.04 },
      ...(solidarity ? [{ label: `Fondo de solidaridad (${pct(solidarity)})`, amount: -ibc * solidarity }] : []),
    ];
  }
  const parts = payParts(p.paymentFrequency);
  const isBonus = (l: PayLine) => l.label === "Bono extra" || l.label === "Bono";
  return parts.map((pt, i) => {
    const last = i === parts.length - 1;
    const lines = [...monthly, ...deductions]
      .filter((l) => !isBonus(l) || last)
      .map((l) => ({ ...l, amount: Math.round(isBonus(l) ? l.amount : l.amount / parts.length) }))
      .map((l) => (isBonus(l) && parts.length > 1 ? { ...l, label: `${l.label} (mensual)` } : l));
    const gross = lines.filter((l) => l.amount > 0).reduce((a, l) => a + l.amount, 0);
    const ded = -lines.filter((l) => l.amount < 0).reduce((a, l) => a + l.amount, 0);
    const w = windows[i];
    return { part: pt.part, label: pt.label, suffix: pt.suffix, window: w ? `del ${w.from} al ${w.to}` : "", due: dueIn(w, ym), lines, gross, deductions: ded, net: gross - ded };
  });
}

/**
 * Lo que se le paga a la persona y lo que la empresa le debe en prestaciones (Colombia, estimado):
 * neto de cada pago, prima (semestral), cesantías e intereses (anuales) y la liquidación si terminara hoy.
 * No incluye retención en la fuente, horas extra, incapacidades ni indemnización por despido sin justa causa.
 */
export function payDetails(p: PayProfile, params: PayrollParams, opts: { today: string; vacationDays: number }) {
  const base = monthlyBase(p.salaryAmount, p.salaryPeriod);
  if (!base) return null;
  const { today } = opts;
  const employment = isEmployment(p.contractType);
  const perDelivery = p.paymentFrequency === "PER_DELIVERY";
  const windows = payWindowsOf(p.payWindows);
  const thisYm = today.slice(0, 7);
  const nextYm = (() => { const [y, m] = thisYm.split("-").map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; })();

  // Próxima fecha de cada pago: este mes si aún no pasa, si no el siguiente.
  const payments = monthPayments(p, params, thisYm).map((pm, i) => {
    const due = pm.due && pm.due >= today ? pm.due : dueIn(windows[i], nextYm);
    return { ...pm, due };
  });
  const monthlyNet = perDelivery ? base + Math.max(0, p.bonusAmount ?? 0) : payments.reduce((a, pm) => a + pm.net, 0);

  const benefitBase = employment && !isApprentice(p.contractType) && !p.integralSalary
    ? base + ((p.transportAllowance ?? base <= 2 * params.minimumWage) ? params.transportAllowance : 0)
    : 0;
  const start = dayOf(p.hireDate);
  const benefits: Benefit[] = [];
  let settlement: { lines: PayLine[]; total: number } | null = null;
  if (benefitBase && start) {
    const year = Number(today.slice(0, 4));
    const end = dayOf(p.terminationDate) ?? `${year}-12-31`;
    const firstHalf = today.slice(5) <= "06-30";
    const semFrom = firstHalf ? `${year}-01-01` : `${year}-07-01`;
    const semTo = firstHalf ? `${year}-06-30` : `${year}-12-31`;
    const workedIn = (from: string, to: string, upTo: string) => days360(later(from, start), sooner(sooner(to, end), upTo));

    const primaDays = workedIn(semFrom, semTo, semTo);
    const primaSoFar = workedIn(semFrom, semTo, today);
    benefits.push({
      label: firstHalf ? "Prima de junio" : "Prima de diciembre",
      amount: Math.round((benefitBase * primaDays) / 360),
      accrued: Math.round((benefitBase * primaSoFar) / 360),
      due: firstHalf ? `${year}-06-30` : `${year}-12-20`,
      note: `Medio salario por semestre, proporcional a ${primaDays} días trabajados`,
    });

    const yearDays = workedIn(`${year}-01-01`, `${year}-12-31`, `${year}-12-31`);
    const yearSoFar = workedIn(`${year}-01-01`, `${year}-12-31`, today);
    const cesantias = (benefitBase * yearDays) / 360;
    const cesantiasSoFar = (benefitBase * yearSoFar) / 360;
    benefits.push({
      label: `Cesantías ${year}`,
      amount: Math.round(cesantias),
      accrued: Math.round(cesantiasSoFar),
      due: `${year + 1}-02-14`,
      note: "Un salario por año; se consignan al fondo de cesantías",
    });
    benefits.push({
      label: `Intereses a cesantías ${year}`,
      amount: Math.round((cesantias * 0.12 * yearDays) / 360),
      accrued: Math.round((cesantiasSoFar * 0.12 * yearSoFar) / 360),
      due: `${year + 1}-01-31`,
      note: "12% anual sobre las cesantías; se pagan directo a la persona",
    });

    const vacation = Math.max(0, opts.vacationDays) * (base / 30);
    const lines = [
      { label: `Prima (${primaSoFar} días del semestre)`, amount: Math.round((benefitBase * primaSoFar) / 360) },
      { label: `Cesantías (${yearSoFar} días del año)`, amount: Math.round(cesantiasSoFar) },
      { label: "Intereses a cesantías", amount: Math.round((cesantiasSoFar * 0.12 * yearSoFar) / 360) },
      { label: `Vacaciones pendientes (${Number(Math.max(0, opts.vacationDays).toFixed(1)).toLocaleString("es-CO")} días)`, amount: Math.round(vacation) },
    ];
    settlement = { lines, total: lines.reduce((a, l) => a + l.amount, 0) };
  }

  const kind = !employment ? ("contractor" as const) : isApprentice(p.contractType) ? ("apprentice" as const) : ("employee" as const);
  return { kind, payments, monthlyNet, benefits, settlement, perDelivery };
}

/* ─────────────────────────────── Nómina de un mes ─────────────────────────────── */

/** Días (calendario de 30) que la persona estuvo vinculada en el mes `ym`. */
export function daysHiredIn(p: Pick<PayProfile, "hireDate" | "terminationDate">, ym: string) {
  const [y, m] = ym.split("-").map(Number);
  const first = `${ym}-01`;
  const last = `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
  const from = later(first, dayOf(p.hireDate) ?? first);
  const to = sooner(last, dayOf(p.terminationDate) ?? last);
  return Math.min(30, days360(from, to));
}

/** Costo para la empresa y planilla PILA de una persona en el mes `ym`, proporcional a los días vinculada. */
export function monthCost(p: PayProfile, params: PayrollParams, ym: string) {
  const c = monthlyCost(p, params);
  const days = daysHiredIn(p, ym);
  if (!c || days <= 0) return null;
  return { kind: c.kind, days, cost: Math.round((c.company * days) / 30), pila: pilaAmount(c.socialSecurity, days), socialSecurity: c.socialSecurity };
}

/**
 * Lo que la ley descuenta a la persona en el mes `ym` (salud 4%, pensión 4% y fondo de solidaridad) y lo que recibe
 * de auxilio de transporte y bono, proporcional a los días vinculada. Solo contratos laborales (no aprendices).
 * Lo usa la nómina electrónica para no reportar como descuento lo que paga la empresa.
 */
export function monthEmployeeShare(p: PayProfile, params: PayrollParams, ym: string) {
  if (!isEmployment(p.contractType) || isApprentice(p.contractType)) return null;
  const base = monthlyBase(p.salaryAmount, p.salaryPeriod);
  const days = daysHiredIn(p, ym);
  if (!base || days <= 0) return null;
  const smmlv = params.minimumWage;
  const bonus = Math.max(0, p.bonusAmount ?? 0);
  const ibc = ibcCap((p.integralSalary ? base * INTEGRAL_FACTOR : base) + Math.max(0, bonus - 0.4 * (base + bonus)), smmlv);
  const transport = !p.integralSalary && (p.transportAllowance ?? base <= 2 * smmlv) ? params.transportAllowance : 0;
  const f = days / 30;
  const r = (v: number) => Math.round(v * f);
  return { days, health: r(ibc * 0.04), pension: r(ibc * 0.04), solidarity: r(ibc * solidarityRate(ibc, smmlv)), transport: r(transport), bonus: r(bonus) };
}

/* ─────────────────────────────── Novedades del periodo ─────────────────────────────── */

/**
 * Recargo dominical y festivo (art. 179 C.S.T., modificado por la Ley 2466 de 2025): 75% hasta junio de 2025,
 * luego 80%, 90% desde el 1 de julio de 2026 y 100% desde el 1 de julio de 2027.
 */
export function sundaySurcharge(day: string) {
  return day >= "2027-07-01" ? 1 : day >= "2026-07-01" ? 0.9 : day >= "2025-07-01" ? 0.8 : 0.75;
}

/** Valor de la hora extra sobre la hora ordinaria: diurna +25%, nocturna +75%, y en domingo o festivo además el recargo dominical. */
export function overtimeFactor(type: string, day: string) {
  const sunday = sundaySurcharge(day);
  switch (type) {
    case "NOCTURNA": return 1.75;
    case "DOMINICAL_FESTIVA_DIURNA": return 1.25 + sunday;
    case "DOMINICAL_FESTIVA_NOCTURNA": return 1.75 + sunday;
    default: return 1.25;
  }
}

/** Incapacidad por enfermedad general: 2/3 del salario (art. 227 C.S.T.), nunca menos del mínimo diario; laboral, maternidad y paternidad: 100%. */
export const incapacityFactor = (type: string | null | undefined) => (!type || type === "ENFERMEDAD_GENERAL" ? 2 / 3 : 1);

export type Novelties = {
  /** Días sin pago (licencia no remunerada, permiso sin goce) */
  unpaidDays: number;
  incapacity: { type: string | null; days: number }[];
  overtime: { type: string; hours: number; day: string }[];
};
export const noNovelties = (): Novelties => ({ unpaidDays: 0, incapacity: [], overtime: [] });

export type SlipLine = { label: string; amount: number; kind: "earning" | "deduction"; qty?: string };

/**
 * Desprendible de un pago: `days` de `full` (15 o 30) que cubre el periodo, con sus novedades aprobadas y el bono que le toque.
 * Solo se descuenta a la persona su parte (salud 4%, pensión 4% y fondo de solidaridad): los aportes del empleador no van aquí.
 */
export function slipFor(p: PayProfile, params: PayrollParams, ym: string, span: { days: number; full: number }, nov: Novelties, bonus = 0) {
  const base = monthlyBase(p.salaryAmount, p.salaryPeriod, `${ym}-15`);
  const daily = base / 30;
  const smmlv = params.minimumWage;
  const lines: SlipLine[] = [];
  const earn = (label: string, amount: number, qty?: string) => { if (Math.round(amount)) lines.push({ label, amount: Math.round(amount), kind: "earning", ...(qty ? { qty } : {}) }); };
  const deduct = (label: string, amount: number) => { if (Math.round(amount)) lines.push({ label, amount: Math.round(amount), kind: "deduction" }); };
  const d = (n: number) => `${Number(n.toFixed(2)).toLocaleString("es-CO")} día${n === 1 ? "" : "s"}`;

  if (!isEmployment(p.contractType)) {
    earn("Honorarios", (base * span.days) / 30, d(span.days));
    earn("Bono", bonus);
  } else if (isApprentice(p.contractType)) {
    const worked = Math.max(0, span.days - nov.unpaidDays);
    earn("Apoyo de sostenimiento", (base * worked) / 30, d(worked));
  } else {
    const integral = Boolean(p.integralSalary);
    const incapDays = nov.incapacity.reduce((a, x) => a + x.days, 0);
    const absent = Math.min(span.days, nov.unpaidDays + incapDays);
    const worked = span.days - absent;
    const salary = (base * worked) / 30;
    earn(integral ? "Salario integral" : "Salario", salary, d(worked));
    let incap = 0;
    for (const x of nov.incapacity) {
      const f = incapacityFactor(x.type);
      // El auxilio por enfermedad general no puede ser menor al salario mínimo diario
      const value = Math.max(daily * f, f < 1 ? smmlv / 30 : 0) * x.days;
      incap += value;
      earn(f < 1 ? "Incapacidad enfermedad general (66.67%)" : "Incapacidad o licencia pagada (100%)", value, d(x.days));
    }
    let extra = 0;
    const hourly = (day: string) => base / legalMonthlyHours(day);
    const byType = new Map<string, { hours: number; value: number }>();
    for (const o of nov.overtime) {
      const v = hourly(o.day) * o.hours * overtimeFactor(o.type, o.day);
      const cur = byType.get(o.type) ?? { hours: 0, value: 0 };
      byType.set(o.type, { hours: cur.hours + o.hours, value: cur.value + v });
      extra += v;
    }
    const OT: Record<string, string> = { DIURNA: "Horas extra diurnas", NOCTURNA: "Horas extra nocturnas", DOMINICAL_FESTIVA_DIURNA: "Horas extra dominicales diurnas", DOMINICAL_FESTIVA_NOCTURNA: "Horas extra dominicales nocturnas" };
    for (const [type, v] of byType) earn(OT[type] ?? "Horas extra", v.value, `${Number(v.hours.toFixed(2)).toLocaleString("es-CO")} h`);
    // Auxilio de transporte: solo por los días efectivamente trabajados
    const transport = !integral && (p.transportAllowance ?? base <= 2 * smmlv) ? (params.transportAllowance * worked) / 30 : 0;
    earn("Auxilio de transporte", transport, d(worked));
    earn("Bono extra", bonus);
    const salarial = (integral ? salary * INTEGRAL_FACTOR : salary) + incap + extra;
    const excess = Math.max(0, bonus - 0.4 * (salary + incap + extra + bonus));
    const ibc = ibcCap(salarial + excess, (smmlv * span.days) / 30 || smmlv);
    const rate = solidarityRate(span.days ? (ibc * 30) / span.days : 0, smmlv);
    deduct("Salud (4%)", ibc * 0.04);
    deduct("Pensión (4%)", ibc * 0.04);
    if (rate) deduct(`Fondo de solidaridad (${pct(rate)})`, ibc * rate);
  }
  const gross = lines.filter((l) => l.kind === "earning").reduce((a, l) => a + l.amount, 0);
  const deductions = lines.filter((l) => l.kind === "deduction").reduce((a, l) => a + l.amount, 0);
  const sum = (re: RegExp) => lines.filter((l) => l.kind === "deduction" && re.test(l.label)).reduce((a, l) => a + l.amount, 0);
  return { lines, gross, deductions, net: gross - deductions, health: sum(/^Salud/), pension: sum(/^Pensión|^Fondo de solidaridad/) };
}
