// Calificación de la batería de riesgo psicosocial (cálculo puro, sin base de datos). Sigue paso a paso los manuales
// citados en ./instruments.ts: (1) calificar cada ítem, (2) puntaje bruto por dimensión, dominio y total, (3) transformar a
// 0–100 con un decimal por redondeo, (4) comparar con el baremo de la forma u ocupación y (5) nivel de riesgo.

import {
  EXTRA_DIM_BAREMO, EXTRA_DIMS, EXTRA_ONE_MISSING, EXTRA_SIEMPRE_CUATRO, EXTRA_TOTAL_BAREMO, EXTRA_TOTAL_FACTOR,
  FILTER_ITEMS, GENERAL_TOTAL_BAREMO, GENERAL_TOTAL_FACTOR, INTRA_DIM_BAREMO, INTRA_DIM_FACTOR, INTRA_DIM_ITEMS, INTRA_DOMAIN_BAREMO,
  INTRA_DOMAIN_FACTOR, INTRA_DOMAINS, INTRA_ONE_MISSING, INTRA_SIEMPRE_CERO, INTRA_TOTAL_BAREMO, INTRA_TOTAL_FACTOR, RISK_ORDER,
  STRESS_BAREMO, STRESS_BLOCKS, STRESS_FACTOR, STRESS_ITEM_VALUES, STRESS_ORDER,
  type Baremo, type ExtraDimKey, type Forma, type IntraDimKey, type IntraDomainKey, type RiskLevel, type StressLevel,
} from "./instruments";

/**
 * Respuestas de un cuestionario: número del ítem → índice de la opción marcada (0 = «Siempre» … 4 = «Nunca»; en el de
 * estrés 0 = «Siempre» … 3 = «Nunca»). Un ítem sin responder simplemente no está.
 */
export type Answers = Record<number, number>;
/** Preguntas filtro del intralaboral: ¿atiende clientes o usuarios? ¿es jefe de otras personas? (solo forma A). */
export type Filters = { servicio?: boolean | null; jefe?: boolean | null };

export type Scored<L extends string = RiskLevel> = { raw: number | null; score: number | null; level: L | null };

/**
 * Puntaje transformado = bruto / factor × 100, con un decimal por redondeo (manual: 29,15 → 29,2; 29,14 → 29,1).
 * Con brutos enteros el redondeo se hace en enteros para no arrastrar errores de coma flotante.
 */
export function transform(raw: number, factor: number): number {
  if (Number.isInteger(raw) && Number.isInteger(factor)) return Math.floor((2000 * raw + factor) / (2 * factor)) / 10;
  return Math.round((raw / factor) * 1000 + 1e-9) / 10;
}

function levelOf<L extends string>(score: number, baremo: Baremo, order: readonly L[]): L {
  for (let i = 0; i < baremo.length; i++) if (score <= baremo[i][1]) return order[i];
  return order[order.length - 1];
}
export const riskLevel = (score: number, baremo: Baremo) => levelOf(score, baremo, RISK_ORDER);
export const stressLevel = (score: number, baremo: Baremo) => levelOf(score, baremo, STRESS_ORDER);

const scored = (raw: number | null, factor: number, baremo: Baremo): Scored => {
  if (raw == null) return { raw: null, score: null, level: null };
  const score = transform(raw, factor);
  return { raw, score, level: riskLevel(score, baremo) };
};

/** Calificación 0–4 del ítem intralaboral: los de la tabla 21/22 «Siempre = 0» suben hacia «Nunca»; los demás, al revés. */
export function intraItemValue(forma: Forma, item: number, option: number) {
  return INTRA_SIEMPRE_CERO[forma].has(item) ? option : 4 - option;
}
export function extraItemValue(item: number, option: number) {
  return EXTRA_SIEMPRE_CUATRO.has(item) ? 4 - option : option;
}
export function stressItemValue(item: number, option: number) {
  const group = STRESS_ITEM_VALUES.find((g) => g.items.includes(item));
  if (!group) throw new Error(`Ítem de estrés inválido: ${item}`);
  return group.values[option];
}

const valid = (o: unknown, max: number): o is number => typeof o === "number" && Number.isInteger(o) && o >= 0 && o <= max;

export type IntraResult = {
  forma: Forma;
  dims: Partial<Record<IntraDimKey, Scored>>;
  domains: Record<IntraDomainKey, Scored>;
  total: Scored;
  /** Dimensiones sin el mínimo de ítems respondidos (invalidan su dominio y el total). */
  incomplete: IntraDimKey[];
};

/** Ítems que la persona debe responder según sus respuestas a las preguntas filtro. */
export function intraRequiredItems(forma: Forma, filters: Filters): number[] {
  const skip = new Set<number>();
  if (filters.servicio === false) FILTER_ITEMS[forma].servicio.forEach((n) => skip.add(n));
  if (filters.jefe === false && FILTER_ITEMS[forma].jefe) FILTER_ITEMS[forma].jefe!.forEach((n) => skip.add(n));
  const max = forma === "A" ? 123 : 97;
  return Array.from({ length: max }, (_, i) => i + 1).filter((n) => !skip.has(n));
}

/**
 * Cuestionario intralaboral (paso 2 del manual):
 *  - dimensión = suma de sus ítems; en liderazgo, relaciones sociales, colaboradores y demandas ambientales se admite
 *    un ítem sin respuesta (se suma lo respondido, el manual no indica imputar); en las demás todos son obligatorios;
 *  - si la respuesta a «En mi trabajo debo brindar servicio a clientes o usuarios» es NO, demandas emocionales vale 0;
 *    si a «Soy jefe de otras personas» es NO (forma A), relación con los colaboradores vale 0;
 *  - dominio = suma de sus dimensiones; total = suma de los dominios; una dimensión inválida invalida su dominio y el total.
 *  Una pregunta filtro sin responder deja la dimensión como cualquier otra: hay que contestar sus ítems.
 */
export function scoreIntralaboral(forma: Forma, answers: Answers, filters: Filters = {}): IntraResult {
  const dimRaw: Partial<Record<IntraDimKey, number | null>> = {};
  const incomplete: IntraDimKey[] = [];
  for (const [key, items] of Object.entries(INTRA_DIM_ITEMS[forma]) as [IntraDimKey, number[] | null][]) {
    if (!items) continue;
    if (key === "emocionales" && filters.servicio === false) { dimRaw[key] = 0; continue; }
    if (key === "colaboradores" && filters.jefe === false) { dimRaw[key] = 0; continue; }
    const answered = items.filter((n) => valid(answers[n], 4));
    const missing = items.length - answered.length;
    if (missing > (INTRA_ONE_MISSING.has(key) ? 1 : 0)) { dimRaw[key] = null; incomplete.push(key); continue; }
    dimRaw[key] = answered.reduce((s, n) => s + intraItemValue(forma, n, answers[n]), 0);
  }
  const dims: Partial<Record<IntraDimKey, Scored>> = {};
  for (const [key, raw] of Object.entries(dimRaw) as [IntraDimKey, number | null][]) {
    dims[key] = scored(raw, INTRA_DIM_FACTOR[forma][key]!, INTRA_DIM_BAREMO[forma][key]!);
  }
  const domains = {} as Record<IntraDomainKey, Scored>;
  let total: number | null = 0;
  for (const d of INTRA_DOMAINS) {
    const parts = d.dims.filter((k) => k in dimRaw).map((k) => dimRaw[k]!);
    const raw = parts.some((p) => p == null) ? null : parts.reduce<number>((s, p) => s + (p as number), 0);
    domains[d.key] = scored(raw, INTRA_DOMAIN_FACTOR[forma][d.key], INTRA_DOMAIN_BAREMO[forma][d.key]);
    total = raw == null || total == null ? null : total + raw;
  }
  return { forma, dims, domains, total: scored(total, INTRA_TOTAL_FACTOR[forma], INTRA_TOTAL_BAREMO[forma]), incomplete };
}

export type ExtraResult = { forma: Forma; dims: Record<ExtraDimKey, Scored>; total: Scored; incomplete: ExtraDimKey[] };

/** Cuestionario extralaboral: igual que el intralaboral, con «vivienda y entorno» admitiendo un ítem sin respuesta. Baremo por ocupación (forma A = jefes, profesionales y técnicos). */
export function scoreExtralaboral(forma: Forma, answers: Answers): ExtraResult {
  const dims = {} as Record<ExtraDimKey, Scored>;
  const incomplete: ExtraDimKey[] = [];
  let total: number | null = 0;
  for (const d of EXTRA_DIMS) {
    const answered = d.items.filter((n) => valid(answers[n], 4));
    const ok = d.items.length - answered.length <= (EXTRA_ONE_MISSING.has(d.key) ? 1 : 0);
    const raw = ok ? answered.reduce((s, n) => s + extraItemValue(n, answers[n]), 0) : null;
    if (!ok) incomplete.push(d.key);
    dims[d.key] = scored(raw, d.factor, EXTRA_DIM_BAREMO[forma][d.key]);
    total = raw == null || total == null ? null : total + raw;
  }
  return { forma, dims, total: scored(total, EXTRA_TOTAL_FACTOR, EXTRA_TOTAL_BAREMO[forma]), incomplete };
}

export type StressResult = { forma: Forma; raw: number | null; score: number | null; level: StressLevel | null };

/**
 * Cuestionario de estrés: todos los ítems deben estar respondidos. Bruto = promedio(1–8)×4 + promedio(9–12)×3 +
 * promedio(13–22)×2 + promedio(23–31); transformado = bruto / 61,16 × 100. Baremo por ocupación.
 */
export function scoreEstres(forma: Forma, answers: Answers): StressResult {
  for (let n = 1; n <= 31; n++) if (!valid(answers[n], 3)) return { forma, raw: null, score: null, level: null };
  let raw = 0;
  for (const blk of STRESS_BLOCKS) {
    let sum = 0;
    for (let n = blk.from; n <= blk.to; n++) sum += stressItemValue(n, answers[n]);
    raw += (sum / (blk.to - blk.from + 1)) * blk.weight;
  }
  const score = transform(raw, STRESS_FACTOR);
  return { forma, raw, score, level: stressLevel(score, STRESS_BAREMO[forma]) };
}

/** Total general (intra + extralaboral): solo si los dos totales son válidos (tablas 28 y 34). */
export function scoreGeneral(forma: Forma, intra: IntraResult | null, extra: ExtraResult | null): Scored {
  if (!intra || !extra || intra.total.raw == null || extra.total.raw == null) return { raw: null, score: null, level: null };
  return scored(intra.total.raw + extra.total.raw, GENERAL_TOTAL_FACTOR[forma], GENERAL_TOTAL_BAREMO[forma]);
}

/**
 * Nivel de riesgo intralaboral de la empresa por forma (Res. 2764/2022 art. 3, parágrafo): promedio del puntaje bruto
 * total de los trabajadores, transformado con la fórmula del manual y ubicado en el baremo del total.
 */
export function companyIntraLevel(forma: Forma, rawTotals: number[]): Scored & { n: number } {
  if (!rawTotals.length) return { n: 0, raw: null, score: null, level: null };
  const avg = rawTotals.reduce((s, x) => s + x, 0) / rawTotals.length;
  const score = transform(avg, INTRA_TOTAL_FACTOR[forma]);
  return { n: rawTotals.length, raw: Math.round(avg * 100) / 100, score, level: riskLevel(score, INTRA_TOTAL_BAREMO[forma]) };
}

/** Alto o muy alto: requiere intervención en el marco del sistema de vigilancia epidemiológica. */
export const isHigh = (level: string | null | undefined) => level === "alto" || level === "muy-alto";

/** Res. 2764/2022 art. 3: anual si alguna forma quedó en riesgo alto o muy alto; si no, cada dos años. */
export function reapplicationMonths(levels: (RiskLevel | null | undefined)[]): 12 | 24 {
  return levels.some(isHigh) ? 12 : 24;
}
