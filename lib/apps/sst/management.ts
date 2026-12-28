/**
 * Gestión del SG-SST: programas de gestión, presupuesto, indicadores con meta y plantilla base.
 * Adaptado de la herramienta «Workezt · Gestión de Calidad · SST» v4: mismas fórmulas (solo cuenta lo
 * programado, sin divisiones por cero) y los mismos plazos, ahora sobre los registros del SG-SST de Workezt.
 *
 * Todo se guarda como SstRecord con un formKey propio (no aparece en el catálogo de formatos):
 *  - programa:    un programa de gestión por año (ficha, actividades, ejecuciones, eficacia y análisis)
 *  - presupuesto: el presupuesto SST del año (ítems con lo programado y lo ejecutado por mes)
 *  - indicador:   un indicador del SG-SST por año (ficha y valores mensuales si no se calcula solo)
 * Así no hace falta migrar la base de datos.
 */
import { randomUUID } from "node:crypto";
import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { ValidationError } from "../crm";
import { coDay, coMonth, coMonthStart, coYear, parseCo } from "./dates";
import { indicators, locked, nextCode, type Db, type HrIncapacity } from "./engine";
import { indicatorInputs } from "./settings";
import {
  BUDGET_TEMPLATE, INDICATOR_TEMPLATE, PLAN_TEMPLATE, PROGRAM_TEMPLATE, TRAINING_TEMPLATE,
  type AutoIndicator, type IndicatorTemplate, type PlanGroup, type ProgramTemplate,
} from "./template";

export const PROGRAM_KEY = "programa";
export const BUDGET_KEY = "presupuesto";
export const INDICATOR_KEY = "indicador";
export const MANAGEMENT_KEYS = [PROGRAM_KEY, BUDGET_KEY, INDICATOR_KEY];
export const MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
/** Trimestres con meses 1 a 12 */
export const QUARTERS = [[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12]];
export const PLAN_GROUPS: PlanGroup[] = ["Estructura", "Proceso", "Resultado"];

/** Enlace a la pantalla de un registro de gestión (los demás van a /sst/records/[id]). */
export function managementHref(r: { id: string; formKey: string; data: unknown }) {
  const year = (r.data as { year?: number }).year;
  if (r.formKey === PROGRAM_KEY) return `/sst/programs/${r.id}`;
  if (r.formKey === BUDGET_KEY) return `/sst/budget?year=${year ?? ""}`;
  if (r.formKey === INDICATOR_KEY) return `/sst/indicators?year=${year ?? ""}`;
  return null;
}
export const MANAGEMENT_NAMES: Record<string, string> = { [PROGRAM_KEY]: "Programa de gestión", [BUDGET_KEY]: "Presupuesto SST", [INDICATOR_KEY]: "Indicador del SG-SST" };

const yearStart = (year: number) => parseCo(`${year}-01-01`)!;
const validYear = (year: number) => {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new ValidationError({ year: "Año inválido" });
  return year;
};
const validMonth = (m: number) => {
  if (!Number.isInteger(m) || m < 1 || m > 12) throw new ValidationError({ month: "Mes inválido" });
  return m;
};
const text = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const finite = (v: unknown) => (v === "" || v == null ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/** Lee y reescribe el JSON de un registro sin que dos guardados simultáneos se pisen. */
async function mutate<T>(ctx: ExecContext, id: string, formKey: string, fn: (data: T) => T | Promise<T>) {
  return ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "SstRecord" WHERE "id" = ${id} AND "organizationId" = ${ctx.orgId} FOR UPDATE`;
    const rec = await tx.sstRecord.findFirst({ where: { id, organizationId: ctx.orgId, formKey } });
    if (!rec) throw new ValidationError({ id: "No se encontró el registro" });
    if (rec.status === "void") throw new ValidationError({ status: "El registro está anulado" });
    const data = await fn(structuredClone(rec.data) as T);
    return tx.sstRecord.update({ where: { id }, data: { data: data as object } });
  });
}

// ════════════════════════════ Programas de gestión ════════════════════════════

export type ProgramActivity = { id: string; activity: string; owner: string; months: number[] };
export type Execution = { date: string; evidence?: string; link?: string; participants?: number | null; population?: number | null; by?: string | null };
export type ProgramData = Omit<ProgramTemplate, "activities"> & {
  year: number; order: number; version: string;
  activities: ProgramActivity[];
  /** exec[actividad][mes 1-12] */
  exec: Record<string, Record<string, Execution>>;
  /** Numerador y denominador de la eficacia por mes */
  efficacy: Record<string, { n: number | null; d: number | null }>;
  /** Causa y acción escritas a mano por trimestre (0-3); si no, se usa el análisis automático */
  analysis: Record<string, { cause?: string; action?: string }>;
  /** Resultado de la última batería psicosocial (solo nivel general) */
  batteryLevel?: string;
};

export type MonthStats = { programmed: number; executed: number; extra: number; compliance: number | null; participants: number; population: number; coverage: number | null };

/** Un mes: cumplimiento solo sobre lo programado; lo ejecutado sin programar se informa aparte. */
export function monthStats(p: ProgramData, m: number): MonthStats {
  let programmed = 0, executed = 0, extra = 0, participants = 0, population = 0;
  for (const a of p.activities) {
    const planned = a.months.includes(m);
    const ex = p.exec[a.id]?.[String(m)];
    if (planned) { programmed++; if (ex) executed++; } else if (ex) extra++;
    if (ex && ex.population) { participants += Number(ex.participants) || 0; population += Number(ex.population) || 0; }
  }
  return { programmed, executed, extra, compliance: programmed ? executed / programmed : null, participants, population, coverage: population ? participants / population : null };
}

/** Eficacia de varios meses: razón (Σ numerador ÷ Σ denominador) o conteo (Σ casos). */
export function efficacyOf(p: ProgramData, months: number[]) {
  let n = 0, d = 0, has = false;
  for (const m of months) {
    const v = p.efficacy[String(m)];
    if (v && v.n != null) { has = true; n += Number(v.n) || 0; d += Number(v.d) || 0; }
  }
  if (!has) return null;
  return p.efficacyType === "conteo" ? n : d ? n / d : null;
}

export function rangeStats(p: ProgramData, months: number[]) {
  let programmed = 0, executed = 0, participants = 0, population = 0;
  for (const m of months) {
    const s = monthStats(p, m);
    programmed += s.programmed; executed += s.executed; participants += s.participants; population += s.population;
  }
  return { programmed, executed, compliance: programmed ? executed / programmed : null, coverage: population ? participants / population : null, efficacy: efficacyOf(p, months) };
}

/** ¿La eficacia cumple? Conteo: contra el límite (p. ej. menos de 1 accidente). Razón: contra la meta en %. */
export function efficacyOk(p: ProgramData, v: number | null) {
  if (v == null) return null;
  if (p.efficacyType === "conteo") {
    const t = Number(p.efficacyLimit ?? 0);
    return p.efficacyOp === "<" ? v < t : p.efficacyOp === "<=" ? v <= t : v >= t;
  }
  return v * 100 >= (Number(p.goalEfficacy) || 0);
}

/** Meses 1..h */
/** Meta de cumplimiento del programa; 0 % es una meta válida (solo falta el dato usa 95 %). */
const goalOf = (p: Pick<ProgramData, "goalCompliance">) => (p.goalCompliance == null || Number.isNaN(Number(p.goalCompliance)) ? 95 : Number(p.goalCompliance));

export const upTo = (h: number) => Array.from({ length: Math.max(0, Math.min(12, h)) }, (_, i) => i + 1);

/** Análisis trimestral automático (cumple, causa, acción y tendencia frente al trimestre anterior con programación). */
export function quarterAnalysis(p: ProgramData, q: number) {
  const r = rangeStats(p, QUARTERS[q]);
  const goal = goalOf(p) / 100;
  const manual = p.analysis[String(q)] ?? {};
  if (!r.programmed) return { result: null, meets: null, cause: manual.cause || "No se programaron actividades en el trimestre.", action: manual.action || "Revisar la programación del programa.", trend: "—", manual: !!(manual.cause || manual.action) };
  const v = r.compliance!;
  const cause = v >= 0.9 ? "Se ejecutaron las actividades planeadas en el periodo." : v >= 0.7 ? "Algunas actividades programadas no se ejecutaron." : "La mayoría de las actividades programadas no se ejecutaron.";
  const action = v >= goal ? "Continuar con el programa." : v >= 0.7 ? "Reprogramar las actividades pendientes." : "Definir estrategias para cumplir la meta.";
  let trend = "—";
  for (let k = q - 1; k >= 0; k--) {
    const prev = rangeStats(p, QUARTERS[k]);
    if (prev.programmed) { trend = v - prev.compliance! > 0.05 ? "Mejora" : v - prev.compliance! < -0.05 ? "Desmejora" : "Estable"; break; }
  }
  return { result: v, meets: v >= goal, cause: manual.cause || cause, action: manual.action || action, trend, manual: !!(manual.cause || manual.action) };
}

/** Lee la ficha y las actividades del formulario de un programa. */
export function readProgram(form: FormData, prev?: ProgramData): Omit<ProgramData, "year" | "order" | "exec" | "efficacy" | "analysis"> {
  const g = (k: string) => text(form.get(k), 2000);
  const name = g("name");
  if (!name) throw new ValidationError({ name: "Escribe el nombre del programa" });
  const efficacyType = g("efficacyType") === "conteo" ? "conteo" : "razon";
  const pctOf = (k: string, def: number) => { const v = finite(form.get(k)); if (v == null) return def; if (v < 0 || v > 100) throw new ValidationError({ [k]: "Las metas van de 0 a 100 %" }); return v; };
  const activities: ProgramActivity[] = [];
  const ids = form.getAll("act.id").map(String);
  ids.forEach((id, i) => {
    const activity = text(form.getAll("act.activity")[i], 300);
    if (!activity) return;
    const months = form.getAll(`act.m.${id}`).map(Number).filter((m) => m >= 1 && m <= 12);
    activities.push({ id: id.startsWith("new") ? randomUUID() : id, activity, owner: text(form.getAll("act.owner")[i], 120), months: [...new Set(months)].sort((a, b) => a - b) });
  });
  if (prev) {
    // Una actividad con ejecuciones registradas no se borra: se perdería la evidencia
    const kept = new Set(activities.map((a) => a.id));
    const lost = prev.activities.filter((a) => !kept.has(a.id) && Object.keys(prev.exec[a.id] ?? {}).length);
    if (lost.length) throw new ValidationError({ activities: `«${lost[0].activity}» tiene ejecuciones registradas: desmárcalas antes de quitarla` });
  }
  return {
    name, code: g("code"), version: g("version") || "1", objective: g("objective"), scope: g("scope"), owner: g("owner"), follow: g("follow"),
    goalCompliance: pctOf("goalCompliance", 95), goalCoverage: pctOf("goalCoverage", 80), goalEfficacy: pctOf("goalEfficacy", 90),
    coverageNum: g("coverageNum") || "Personas participantes", coverageDen: g("coverageDen") || "Personal total",
    efficacyType, efficacyNum: g("efficacyNum"), efficacyDen: efficacyType === "conteo" ? "" : g("efficacyDen"),
    ...(efficacyType === "conteo" ? { efficacyOp: (["<", "<=", ">="].includes(g("efficacyOp")) ? g("efficacyOp") : "<") as "<" | "<=" | ">=", efficacyLimit: finite(form.get("efficacyLimit")) ?? 1 } : {}),
    battery: form.get("battery") === "on", activities,
  };
}

/** Doble envío: el mismo registro, de la misma persona y con el mismo nombre, creado hace menos de 20 segundos. */
const twinOf = (db: Db, ctx: ExecContext, formKey: string, year: number, name: string) =>
  ctx.actorId ? db.sstRecord.findFirst({ where: { organizationId: ctx.orgId, formKey, title: name.slice(0, 160), date: yearStart(year), createdById: ctx.actorId, status: { not: "void" }, createdAt: { gte: new Date(Date.now() - 20_000) } } }) : null;

export async function createProgram(ctx: ExecContext, year: number, input: ReturnType<typeof readProgram>) {
  validYear(year);
  let repeated = false;
  const rec = await locked(ctx, PROGRAM_KEY, async (db) => {
    const twin = await twinOf(db, ctx, PROGRAM_KEY, year, input.name);
    if (twin) { repeated = true; return twin; }
    const order = (await db.sstRecord.count({ where: { organizationId: ctx.orgId, formKey: PROGRAM_KEY, date: { gte: coMonthStart(year, 0), lt: coMonthStart(year + 1, 0) } } })) + 1;
    const data: ProgramData = { ...input, year, order, exec: {}, efficacy: {}, analysis: {} };
    return db.sstRecord.create({ data: { organizationId: ctx.orgId, code: await nextCode(db, PROGRAM_KEY, "PRG"), formKey: PROGRAM_KEY, title: input.name.slice(0, 160), date: yearStart(year), data: data as object, createdById: ctx.actorId ?? null } });
  });
  if (!repeated) await emitEvent(ctx, "SstRecordCreated", "sst_record", rec.id, { code: rec.code, form: PROGRAM_KEY, title: rec.title });
  return rec;
}

export async function updateProgram(ctx: ExecContext, id: string, form: FormData) {
  return mutate<ProgramData>(ctx, id, PROGRAM_KEY, (p) => ({ ...p, ...readProgram(form, p) })).then((r) =>
    ctx.db.sstRecord.update({ where: { id: r.id }, data: { title: (r.data as ProgramData).name.slice(0, 160) } }));
}

/** Marca (o desmarca con `null`) la ejecución de una actividad en un mes. */
export async function setExecution(ctx: ExecContext, id: string, activityId: string, month: number, exec: Omit<Execution, "by"> | null) {
  validMonth(month);
  if (exec) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(exec.date) || !parseCo(exec.date)) throw new ValidationError({ date: "Escribe la fecha de ejecución" });
    if (exec.date > coDay()) throw new ValidationError({ date: "La fecha de ejecución no puede ser futura" });
    const part = exec.participants ?? null, pop = exec.population ?? null;
    if ((part != null && part < 0) || (pop != null && pop < 0)) throw new ValidationError({ participants: "Los participantes no pueden ser negativos" });
    if (part != null && pop != null && part > pop) throw new ValidationError({ participants: "Los participantes no pueden ser más que la población" });
  }
  return mutate<ProgramData>(ctx, id, PROGRAM_KEY, (p) => {
    if (!p.activities.some((a) => a.id === activityId)) throw new ValidationError({ activity: "La actividad no existe" });
    const byMonth = { ...(p.exec[activityId] ?? {}) };
    if (exec) byMonth[String(month)] = { ...exec, evidence: text(exec.evidence, 1000), link: text(exec.link, 500), by: ctx.actorId ?? null };
    else delete byMonth[String(month)];
    return { ...p, exec: { ...p.exec, [activityId]: byMonth } };
  });
}

export async function setEfficacy(ctx: ExecContext, id: string, values: Record<number, { n: number | null; d: number | null }>) {
  return mutate<ProgramData>(ctx, id, PROGRAM_KEY, (p) => {
    const efficacy = { ...p.efficacy };
    for (const [m, v] of Object.entries(values)) {
      validMonth(Number(m));
      if ((v.n != null && v.n < 0) || (v.d != null && v.d < 0)) throw new ValidationError({ efficacy: "Los valores de eficacia no pueden ser negativos" });
      if (p.efficacyType === "razon" && v.n != null && v.d != null && v.n > v.d) throw new ValidationError({ efficacy: `${MONTHS[Number(m) - 1]}: lo cerrado no puede superar lo identificado` });
      if (v.n == null && v.d == null) delete efficacy[m]; else efficacy[m] = v;
    }
    return { ...p, efficacy };
  });
}

export async function setAnalysis(ctx: ExecContext, id: string, q: number, cause: string, action: string) {
  if (![0, 1, 2, 3].includes(q)) throw new ValidationError({ q: "Trimestre inválido" });
  return mutate<ProgramData>(ctx, id, PROGRAM_KEY, (p) => ({ ...p, analysis: { ...p.analysis, [String(q)]: { cause: text(cause, 1000), action: text(action, 1000) } } }));
}

// ════════════════════════════ Presupuesto ════════════════════════════

export type BudgetItem = { id: string; category: string; item: string; planned: number[]; spent: number[] };
export type BudgetData = { year: number; goal: number; items: BudgetItem[] };

export function budgetMonth(b: BudgetData | null, m: number) {
  let planned = 0, spent = 0;
  for (const it of b?.items ?? []) { planned += Number(it.planned[m - 1]) || 0; spent += Number(it.spent[m - 1]) || 0; }
  return { planned, spent, pct: planned ? spent / planned : null };
}
export function budgetToDate(b: BudgetData | null, h: number) {
  let planned = 0, spent = 0;
  for (const m of upTo(h)) { const s = budgetMonth(b, m); planned += s.planned; spent += s.spent; }
  return { planned, spent, pct: planned ? spent / planned : null };
}

export async function getBudget(db: Db, year: number) {
  const rec = await db.sstRecord.findFirst({ where: { formKey: BUDGET_KEY, status: { not: "void" }, date: { gte: coMonthStart(year, 0), lt: coMonthStart(year + 1, 0) } }, orderBy: { createdAt: "asc" } });
  return rec ? { rec, data: rec.data as unknown as BudgetData } : null;
}

async function ensureBudget(ctx: ExecContext, year: number) {
  return locked(ctx, BUDGET_KEY, async (db) => {
    const found = await getBudget(db, year);
    if (found) return found.rec;
    const data: BudgetData = { year, goal: 90, items: [] };
    return db.sstRecord.create({ data: { organizationId: ctx.orgId, code: await nextCode(db, BUDGET_KEY, "PRE"), formKey: BUDGET_KEY, title: `Presupuesto SST ${year}`, date: yearStart(year), data: data as object, createdById: ctx.actorId ?? null } });
  });
}

const MONTHS_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const twelve = (xs: unknown[]) => Array.from({ length: 12 }, (_, i) => {
  const v = finite(xs[i]);
  // Un valor mal escrito no se guarda como cero: borraría el que había
  if (v == null && String(xs[i] ?? "").trim() !== "") throw new ValidationError({ amount: `Escribe un número válido en ${MONTHS_ES[i]}` });
  if (v != null && v < 0) throw new ValidationError({ amount: "Los valores no pueden ser negativos" });
  return v ?? 0;
});

/** Crea o edita un ítem del presupuesto del año. */
export async function saveBudgetItem(ctx: ExecContext, year: number, item: { id?: string; category: string; item: string; planned: unknown[]; spent: unknown[] }) {
  validYear(year);
  const category = text(item.category, 120), name = text(item.item, 300);
  if (!name) throw new ValidationError({ item: "Escribe el ítem del presupuesto" });
  const planned = twelve(item.planned), spent = twelve(item.spent);
  const rec = await ensureBudget(ctx, year);
  return mutate<BudgetData>(ctx, rec.id, BUDGET_KEY, (b) => {
    const items = [...b.items];
    const i = item.id ? items.findIndex((x) => x.id === item.id) : -1;
    if (item.id && i < 0) throw new ValidationError({ item: "El ítem no existe" });
    const next = { id: item.id || randomUUID(), category: category || "General", item: name, planned, spent };
    // Doble envío: un ítem idéntico (nombre, categoría y los doce meses) ya está guardado
    if (i < 0 && items.some((x) => x.item === next.item && x.category === next.category && `${x.planned}|${x.spent}` === `${planned}|${spent}`)) return b;
    if (i >= 0) items[i] = next; else items.push(next);
    return { ...b, items };
  });
}

export async function removeBudgetItem(ctx: ExecContext, year: number, itemId: string) {
  const found = await getBudget(ctx.db, year);
  if (!found) throw new ValidationError({ item: "No hay presupuesto para ese año" });
  return mutate<BudgetData>(ctx, found.rec.id, BUDGET_KEY, (b) => {
    const it = b.items.find((x) => x.id === itemId);
    if (!it) throw new ValidationError({ item: "El ítem no existe" });
    if (it.spent.some((v) => v > 0)) throw new ValidationError({ item: "El ítem tiene ejecución registrada: déjala en cero antes de quitarlo" });
    return { ...b, items: b.items.filter((x) => x.id !== itemId) };
  });
}

export async function setBudgetGoal(ctx: ExecContext, year: number, goal: number) {
  if (!Number.isFinite(goal) || goal < 1 || goal > 100) throw new ValidationError({ goal: "La meta va de 1 a 100 %" });
  const rec = await ensureBudget(ctx, year);
  return mutate<BudgetData>(ctx, rec.id, BUDGET_KEY, (b) => ({ ...b, goal }));
}

// ════════════════════════════ Indicadores del SG-SST ════════════════════════════

export type IndicatorData = IndicatorTemplate & { year: number; order: number; values: Record<string, number> };

export const AUTO_LABEL: Record<AutoIndicator, string> = {
  estructura: "Plan anual · actividades de estructura", proceso: "Plan anual · actividades de proceso", resultado: "Plan anual · actividades de resultado",
  presupuesto: "Presupuesto SST", frecuencia: "Accidentes y trabajadores del mes", severidad: "Días perdidos por accidentes",
  mortalidad: "Accidentes del año", prevalencia: "Casos de enfermedad laboral", incidencia: "Casos nuevos de enfermedad laboral", ausentismo: "Registro de ausentismo",
};

/** ¿El valor cumple la meta? (valores en la unidad que se muestra: % de 0 a 100 o número) */
export function meetsGoal(ind: Pick<IndicatorData, "op" | "goal">, v: number | null) {
  if (v == null) return null;
  const t = Number(ind.goal);
  return ind.op === ">=" ? v >= t - 1e-9 : ind.op === "<=" ? v <= t + 1e-9 : ind.op === "<" ? v < t : v > t;
}

export function readIndicator(form: FormData): Omit<IndicatorData, "year" | "order" | "values" | "auto"> {
  const g = (k: string) => text(form.get(k), 1000);
  const name = g("name");
  if (!name) throw new ValidationError({ name: "Escribe el nombre del indicador" });
  const goal = finite(form.get("goal"));
  if (goal == null) throw new ValidationError({ goal: "Escribe la meta" });
  const op = g("op");
  if (![">=", "<=", "<", ">"].includes(op)) throw new ValidationError({ op: "Elige cómo se compara con la meta" });
  return {
    name, objective: g("objective"), process: g("process"), formula: g("formula"), description: g("description"),
    goal, op: op as IndicatorData["op"], unit: g("unit") === "num" ? "num" : "pct", frequency: g("frequency") || "Mensual",
    source: g("source"), who: g("who"), norm: g("norm"), reading: g("reading"), limit: g("limit"),
  };
}

export async function createIndicator(ctx: ExecContext, year: number, input: ReturnType<typeof readIndicator>) {
  validYear(year);
  return locked(ctx, INDICATOR_KEY, async (db) => {
    const twin = await twinOf(db, ctx, INDICATOR_KEY, year, input.name);
    if (twin) return twin;
    const order = (await db.sstRecord.count({ where: { organizationId: ctx.orgId, formKey: INDICATOR_KEY, date: { gte: coMonthStart(year, 0), lt: coMonthStart(year + 1, 0) } } })) + 1;
    const data: IndicatorData = { ...input, auto: null, year, order, values: {} };
    return db.sstRecord.create({ data: { organizationId: ctx.orgId, code: await nextCode(db, INDICATOR_KEY, "IND"), formKey: INDICATOR_KEY, title: input.name.slice(0, 160), date: yearStart(year), data: data as object, createdById: ctx.actorId ?? null } });
  });
}

/** Edita la ficha y, si el indicador no se calcula solo, sus valores por mes. */
export async function updateIndicator(ctx: ExecContext, id: string, form: FormData) {
  const ficha = readIndicator(form);
  const rec = await mutate<IndicatorData>(ctx, id, INDICATOR_KEY, (ind) => {
    const values: Record<string, number> = {};
    if (!ind.auto) for (let m = 1; m <= 12; m++) {
      const v = finite(form.get(`v.${m}`));
      if (v == null) continue;
      if (v < 0) throw new ValidationError({ values: "Los valores no pueden ser negativos" });
      values[String(m)] = v;
    }
    return { ...ind, ...ficha, values: ind.auto ? ind.values : values };
  });
  return ctx.db.sstRecord.update({ where: { id: rec.id }, data: { title: ficha.name.slice(0, 160) } });
}

type Inputs = {
  plan: { date: Date; status: string; data: unknown }[];
  budget: BudgetData | null;
  events: { formKey: string; date: Date; data: unknown; status: string; employeeId?: string | null }[];
  emps: { hireDate: Date | null; terminationDate: Date | null; status: string }[];
  /** Jornada de lunes a sábado (ajuste del SG-SST) e incapacidades de Talento humano, para el ausentismo */
  sixDays?: boolean;
  hrIncapacities?: HrIncapacity[];
};

/** Valores de los 12 meses (null si no hay dato) de un indicador automático. Los meses futuros quedan sin dato. */
export function autoValues(kind: AutoIndicator, year: number, inp: Inputs, now = new Date()): (number | null)[] {
  const lastMonth = year < coYear(now) ? 12 : year > coYear(now) ? 0 : coMonth(now) + 1;
  const out: (number | null)[] = Array(12).fill(null);
  const r2 = (v: number) => Math.round(v * 100) / 100;
  if (kind === "estructura" || kind === "proceso" || kind === "resultado") {
    const group = { estructura: "Estructura", proceso: "Proceso", resultado: "Resultado" }[kind];
    const acts = inp.plan.filter((a) => a.status !== "void" && (a.data as Record<string, unknown>).group === group);
    for (const m of upTo(lastMonth)) {
      const inMonth = acts.filter((a) => coYear(a.date) === year && coMonth(a.date) === m - 1);
      if (inMonth.length) out[m - 1] = r2((inMonth.filter((a) => a.status === "closed").length / inMonth.length) * 100);
    }
    return out;
  }
  if (kind === "presupuesto") {
    for (const m of upTo(lastMonth)) { const s = budgetMonth(inp.budget, m); if (s.pct != null) out[m - 1] = r2(s.pct * 100); }
    return out;
  }
  const full = indicators(inp.events, inp.emps, year, { sixDays: inp.sixDays, hrIncapacities: inp.hrIncapacities });
  for (const m of upTo(lastMonth)) {
    const mo = full.months[m - 1];
    if (!mo.workers) continue;
    if (kind === "frecuencia") out[m - 1] = mo.frequency;
    else if (kind === "severidad") out[m - 1] = mo.severity;
    else if (kind === "ausentismo") out[m - 1] = mo.absenteeism;
    else {
      // Acumulado del año hasta el mes: solo los eventos registrados hasta su cierre y el promedio de esos meses
      const end = coMonthStart(year, m);
      const acc = indicators(inp.events.filter((e) => e.date < end), inp.emps, year);
      const withW = acc.months.slice(0, m).filter((x) => x.workers > 0);
      const avg = withW.length ? withW.reduce((a, x) => a + x.workers, 0) / withW.length : 0;
      if (kind === "mortalidad") out[m - 1] = acc.mortality;
      else if (kind === "prevalencia") out[m - 1] = avg ? r2((acc.elCases / avg) * 100000) : null;
      else if (kind === "incidencia") out[m - 1] = avg ? r2((acc.elNew / avg) * 100000) : null;
    }
  }
  return out;
}

export type IndicatorRow = { id: string; data: IndicatorData; values: (number | null)[]; last: { month: number; value: number } | null; meets: boolean | null };

/** Indicadores del año con sus valores: los automáticos se calculan con los registros, los demás vienen de la ficha. */
export async function indicatorBoard(ctx: ExecContext, year: number, now = new Date()): Promise<IndicatorRow[]> {
  const range = { gte: coMonthStart(year, 0), lt: coMonthStart(year + 1, 0) };
  const inds = await ctx.db.sstRecord.findMany({ where: { formKey: INDICATOR_KEY, status: { not: "void" }, date: range } });
  if (!inds.length) return [];
  const needs = new Set(inds.map((i) => (i.data as unknown as IndicatorData).auto).filter(Boolean));
  const [plan, budget, inp] = await Promise.all([
    [...needs].some((k) => ["estructura", "proceso", "resultado"].includes(k!)) ? ctx.db.sstRecord.findMany({ where: { formKey: "plan", date: range }, select: { date: true, status: true, data: true } }) : [],
    needs.has("presupuesto") ? getBudget(ctx.db, year).then((b) => b?.data ?? null) : null,
    indicatorInputs(ctx, year),
  ]);
  const { records: events, emps, sixDays, hrIncapacities } = inp;
  return inds
    .map((rec) => {
      const data = rec.data as unknown as IndicatorData;
      const values = data.auto ? autoValues(data.auto, year, { plan, budget, events, emps, sixDays, hrIncapacities }, now) : Array.from({ length: 12 }, (_, i) => data.values?.[String(i + 1)] ?? null);
      const lastIdx = values.findLastIndex((v) => v != null);
      const last = lastIdx >= 0 ? { month: lastIdx + 1, value: values[lastIdx]! } : null;
      return { id: rec.id, data, values, last, meets: meetsGoal(data, last?.value ?? null) };
    })
    .sort((a, b) => a.data.order - b.data.order);
}

// ════════════════════════════ Plantilla base ════════════════════════════

const CYCLE: Record<PlanGroup, string> = { Estructura: "Planear", Proceso: "Hacer", Resultado: "Verificar" };
/** Último día del mes (AAAA-MM-DD): la actividad se atrasa cuando termina su mes, no el primer día. */
const monthEnd = (year: number, m: number) => `${year}-${String(m).padStart(2, "0")}-${String(new Date(Date.UTC(year, m, 0)).getUTCDate()).padStart(2, "0")}`;

export type TemplatePart = "plan" | "indicators" | "budget" | "programs";
export type TemplateResult = Record<TemplatePart, number | "existing">;

/**
 * Carga la plantilla base para un año. Cada parte se carga solo si el año no tiene ya datos de ella,
 * así que se puede repetir sin duplicar. Un solo evento, no uno por actividad.
 */
export async function loadTemplate(ctx: ExecContext, year: number, parts: TemplatePart[] = ["plan", "indicators", "budget", "programs"]): Promise<TemplateResult> {
  validYear(year);
  const range = { gte: coMonthStart(year, 0), lt: coMonthStart(year + 1, 0) };
  const result: TemplateResult = { plan: 0, indicators: 0, budget: 0, programs: 0 };
  const base = { organizationId: ctx.orgId, createdById: ctx.actorId ?? null };
  const sequential = async (db: Db, formKey: string, prefix: string) => {
    let n = Number((await nextCode(db, formKey, prefix)).split("-").pop());
    return () => `${prefix}-${String(n++).padStart(4, "0")}`;
  };

  if (parts.includes("plan")) result.plan = await locked(ctx, "plan", async (db) => {
    if (await db.sstRecord.count({ where: { organizationId: ctx.orgId, formKey: "plan", status: { not: "void" }, date: range } })) return "existing" as const;
    const code = await sequential(db, "plan", "PLA");
    const rows = [
      ...PLAN_TEMPLATE.flatMap((a) => a.months.map((m) => ({ ...a, month: m }))),
      ...TRAINING_TEMPLATE.map((c) => ({ group: "Proceso" as PlanGroup, activity: `Capacitación: ${c.topic}`, owner: "Responsable del SG-SST", month: c.month, objective: undefined, goal: undefined, resources: undefined })),
    ].sort((a, b) => a.month - b.month);
    await db.sstRecord.createMany({ data: rows.map((a) => {
      const scheduled = monthEnd(year, a.month);
      const data = { activity: a.activity, cycle: CYCLE[a.group], group: a.group, objective: a.objective ?? "", owner: a.owner, scheduled, resources: a.resources ?? "", budget: "", evidence: "", goal: a.goal ?? "" };
      return { ...base, code: code(), formKey: "plan", title: a.activity.slice(0, 160), date: parseCo(scheduled)!, dueDate: parseCo(scheduled)!, data };
    }) });
    return rows.length;
  });

  if (parts.includes("indicators")) result.indicators = await locked(ctx, INDICATOR_KEY, async (db) => {
    if (await db.sstRecord.count({ where: { organizationId: ctx.orgId, formKey: INDICATOR_KEY, status: { not: "void" }, date: range } })) return "existing" as const;
    const code = await sequential(db, INDICATOR_KEY, "IND");
    await db.sstRecord.createMany({ data: INDICATOR_TEMPLATE.map((t, i) => ({ ...base, code: code(), formKey: INDICATOR_KEY, title: t.name, date: yearStart(year), data: { ...t, year, order: i + 1, values: {} } })) });
    return INDICATOR_TEMPLATE.length;
  });

  if (parts.includes("budget")) result.budget = await locked(ctx, BUDGET_KEY, async (db) => {
    if (await getBudget(db, year)) return "existing" as const;
    const data: BudgetData = { year, goal: 90, items: BUDGET_TEMPLATE.map((b) => ({ id: randomUUID(), category: b.category, item: b.item, planned: Array(12).fill(0), spent: Array(12).fill(0) })) };
    await db.sstRecord.create({ data: { ...base, code: await nextCode(db, BUDGET_KEY, "PRE"), formKey: BUDGET_KEY, title: `Presupuesto SST ${year}`, date: yearStart(year), data: data as object } });
    return BUDGET_TEMPLATE.length;
  });

  if (parts.includes("programs")) result.programs = await locked(ctx, PROGRAM_KEY, async (db) => {
    if (await db.sstRecord.count({ where: { organizationId: ctx.orgId, formKey: PROGRAM_KEY, status: { not: "void" }, date: range } })) return "existing" as const;
    const code = await sequential(db, PROGRAM_KEY, "PRG");
    await db.sstRecord.createMany({ data: PROGRAM_TEMPLATE.map((t, i) => {
      const data: ProgramData = { ...t, version: "1", year, order: i + 1, activities: t.activities.map((a) => ({ id: randomUUID(), ...a })), exec: {}, efficacy: {}, analysis: {} };
      return { ...base, code: code(), formKey: PROGRAM_KEY, title: t.name, date: yearStart(year), data: data as object };
    }) });
    return PROGRAM_TEMPLATE.length;
  });

  await emitEvent(ctx, "SstTemplateLoaded", "organization", ctx.orgId, { year, ...result });
  return result;
}

// ════════════════════════════ Comités: composición ════════════════════════════

type Member = { name?: string; side?: string; role?: string; position?: string };

/** Integrantes requeridos por parte según el número de trabajadores. */
export function requiredMembers(committee: string, workers: number) {
  if (committee === "Comité de Convivencia Laboral") {
    // Res. 3461/2025: menos de 5, uno por parte; de 5 a 20, uno por parte con suplente; más de 20, dos por parte con suplentes
    return workers < 5 ? { perSide: 1, substitutes: false } : workers <= 20 ? { perSide: 1, substitutes: true } : { perSide: 2, substitutes: true };
  }
  // Res. 2013/1986 art. 2: de 10 a 49 uno por parte; 50 a 499 dos; 500 a 999 tres; 1.000 o más cuatro (con suplentes)
  return { perSide: workers >= 1000 ? 4 : workers >= 500 ? 3 : workers >= 50 ? 2 : 1, substitutes: true };
}

/** Lo que no cumple en la conformación de un comité (lista vacía si está bien). */
export function compositionIssues(committee: string, members: Member[], workers: number) {
  const issues: string[] = [];
  if (committee === "Vigía de SST") {
    if (workers >= 10) issues.push(`Con ${workers} trabajadores corresponde un COPASST, no un Vigía (Res. 2013/1986 y Decreto 1072/2015 art. 2.2.4.6.2).`);
    return issues;
  }
  if (committee === "COPASST" && workers < 10) {
    issues.push(`Con menos de 10 trabajadores basta un Vigía de SST.`);
    return issues;
  }
  const valid = members.filter((m) => m.name?.trim());
  const side = (m: Member) => { const s = (m.side ?? "").toLowerCase(); return s.includes("emplead") ? "employer" : s.includes("trabaj") ? "workers" : null; };
  const isSub = (m: Member) => (m.role ?? "").toLowerCase().includes("suplente");
  const req = requiredMembers(committee, workers);
  for (const [key, label] of [["employer", "del empleador"], ["workers", "de los trabajadores"]] as const) {
    const ofSide = valid.filter((m) => side(m) === key);
    const principals = ofSide.filter((m) => !isSub(m)).length, subs = ofSide.filter(isSub).length;
    if (principals < req.perSide) issues.push(`Faltan representantes principales ${label}: hay ${principals}, se requieren ${req.perSide}.`);
    if (req.substitutes && subs < req.perSide) issues.push(`Faltan suplentes ${label}: hay ${subs}, se requieren ${req.perSide}.`);
  }
  const unknown = valid.filter((m) => !side(m)).length;
  if (unknown) issues.push(`${unknown} integrante(s) sin indicar si representa al empleador o a los trabajadores.`);
  if (committee === "COPASST" && !valid.some((m) => /presidente/i.test(m.position ?? ""))) issues.push("Falta el presidente (lo designa el empleador).");
  if (!valid.some((m) => /secretari/i.test(m.position ?? ""))) issues.push("Falta el secretario (lo elige el comité).");
  return issues;
}

// ════════════════════════════ Alertas de gestión ════════════════════════════

export type ManagementAlert = { tone: "rose" | "amber" | "slate"; title: string; detail: string; norm?: string; href: string; due?: Date };

type AlertInputs = {
  year: number; workers: number;
  programs: { id: string; data: unknown }[];
  budget: BudgetData | null;
  board: IndicatorRow[];
  planCount: number;
  actas: { date: Date; data: unknown }[];
  /** Ya no se usa aquí (la reunión extraordinaria del COPASST está en legalAlerts); se acepta por compatibilidad. */
  accidents?: { id: string; code: string; date: Date; data: unknown }[];
  committees: { id: string; date: Date; data: unknown }[];
};

/** Alertas de gestión del año (programas, presupuesto, indicadores, comités) a partir de los datos ya cargados. */
export function managementAlerts(inp: AlertInputs, now = new Date()): ManagementAlert[] {
  const out: ManagementAlert[] = [];
  const cm = inp.year < coYear(now) ? 13 : coMonth(now) + 1;
  const pct = (v: number) => `${Math.round(v * 100)} %`;
  if (!inp.planCount) out.push({ tone: "slate", title: `El plan de trabajo ${inp.year} está vacío`, detail: "Carga la plantilla base (plan, indicadores, presupuesto y programas) y ajústala a la empresa.", norm: "Res. 0312/2019 est. 2.4.1", href: "/sst/plan" });
  if (!inp.programs.length && inp.planCount) out.push({ tone: "slate", title: `No hay programas de gestión en ${inp.year}`, detail: "Cárgalos con la plantilla base o crea los que necesite la empresa.", href: "/sst/programs" });
  for (const r of inp.programs) {
    const p = r.data as ProgramData;
    const s = rangeStats(p, upTo(cm - 1));
    if (s.compliance != null && s.compliance * 100 < goalOf(p)) out.push({ tone: "amber", title: `«${p.name}» va bajo la meta de cumplimiento`, detail: `${pct(s.compliance)} ejecutado de lo programado hasta el mes anterior (meta ${p.goalCompliance} %).`, href: `/sst/programs/${r.id}` });
    if (p.battery && !p.activities.some((a) => Object.keys(p.exec[a.id] ?? {}).length && /bater/i.test(a.activity))) {
      const m = p.activities.find((a) => /bater/i.test(a.activity))?.months[0];
      if (m && m < cm) out.push({ tone: "amber", title: "Batería de riesgo psicosocial sin aplicar", detail: `Estaba programada para ${MONTHS[m - 1].toLowerCase()}. Anual si el riesgo es alto; cada 2 años si es medio o bajo.`, norm: "Res. 2764/2022", href: `/sst/programs/${r.id}` });
    }
  }
  const b = budgetToDate(inp.budget, Math.min(cm - 1, 12));
  if (inp.budget && cm > 1 && b.pct != null && b.pct * 100 < inp.budget.goal) out.push({ tone: "amber", title: "Presupuesto SST por debajo de la meta", detail: `Ejecutado hasta el mes anterior: ${pct(b.pct)} de lo programado (meta ${inp.budget.goal} %).`, href: `/sst/budget?year=${inp.year}` });
  for (const row of inp.board) if (row.meets === false && row.last) out.push({ tone: "rose", title: `«${row.data.name}» fuera de meta`, detail: `${MONTHS[row.last.month - 1]}: ${row.last.value.toLocaleString("es-CO", { maximumFractionDigits: 2 })}${row.data.unit === "pct" ? " %" : ""} (meta ${row.data.op} ${row.data.goal}${row.data.unit === "pct" ? " %" : ""}).`, href: `/sst/indicators?year=${inp.year}` });

  // COPASST: meses del año sin acta (desde que hay comité conformado)
  const copasst = inp.committees.filter((c) => ["COPASST", "Vigía de SST"].includes(String((c.data as Record<string, unknown>).committee))).sort((a, b) => b.date.getTime() - a.date.getTime())[0];
  if (copasst && inp.year === coYear(now)) {
    const from = coYear(copasst.date) === inp.year ? coMonth(copasst.date) + 1 : 1;
    const missing = [];
    for (let m = from; m < cm && m <= 12; m++) if (!inp.actas.some((a) => coYear(a.date) === inp.year && coMonth(a.date) === m - 1)) missing.push(MONTHS[m - 1].toLowerCase());
    if (missing.length) out.push({ tone: "amber", title: `${(copasst.data as Record<string, string>).committee}: meses sin acta`, detail: `Sin reunión registrada en ${missing.join(", ")}.`, norm: "Res. 2013/1986 art. 7 · mensual", href: "/sst/forms/acta-copasst" });
  }
  // La reunión extraordinaria del COPASST tras un accidente grave o mortal es un plazo legal: ver legalAlerts (engine.ts)
  // Composición de los comités vigentes según el número de trabajadores
  const latest = new Map<string, { id: string; data: unknown }>();
  for (const c of [...inp.committees].sort((a, b) => a.date.getTime() - b.date.getTime())) {
    const k = String((c.data as Record<string, unknown>).committee);
    latest.set(k === "Vigía de SST" ? "COPASST" : k, c);
  }
  if (inp.workers) for (const c of latest.values()) {
    const d = c.data as { committee: string; members?: Member[] };
    const issues = compositionIssues(d.committee, d.members ?? [], inp.workers);
    if (issues.length) out.push({ tone: "amber", title: `${d.committee}: la conformación no cumple`, detail: issues.join(" "), norm: d.committee === "Comité de Convivencia Laboral" ? "Res. 3461/2025" : "Res. 2013/1986", href: `/sst/records/${c.id}` });
  }
  return out;
}

/** Carga los datos y calcula las alertas de gestión del año en curso. */
export async function loadManagementAlerts(ctx: ExecContext, now = new Date()) {
  const year = coYear(now);
  const range = { gte: coMonthStart(year, 0), lt: coMonthStart(year + 1, 0) };
  const live = { status: { not: "void" } };
  const [programs, budget, board, planCount, actas, committees, workers] = await Promise.all([
    ctx.db.sstRecord.findMany({ where: { formKey: PROGRAM_KEY, date: range, ...live }, select: { id: true, data: true } }),
    getBudget(ctx.db, year).then((b) => b?.data ?? null),
    indicatorBoard(ctx, year, now),
    ctx.db.sstRecord.count({ where: { formKey: "plan", date: range, ...live } }),
    ctx.db.sstRecord.findMany({ where: { formKey: "acta-copasst", date: { gte: coMonthStart(year - 1, 10) }, ...live }, select: { date: true, data: true } }),
    ctx.db.sstRecord.findMany({ where: { formKey: "comite", ...live, OR: [{ dueDate: null }, { dueDate: { gte: now } }] }, select: { id: true, date: true, data: true } }),
    ctx.db.employee.count({ where: { status: { not: "TERMINATED" } } }),
  ]);
  return managementAlerts({ year, workers, programs, budget, board, planCount, actas, committees }, now);
}

// ════════════════════════════ Acta del COPASST precargada ════════════════════════════

/** Resumen del mes para el desarrollo del acta: plan, eventos, inspecciones, presupuesto, indicadores, programas y compromisos abiertos. */
export async function monthSummary(ctx: ExecContext, year: number, month: number, now = new Date()) {
  validYear(year); validMonth(month);
  const start = coMonthStart(year, month - 1), end = coMonthStart(year, month);
  const inMonth = { gte: start, lt: end };
  const live = { status: { not: "void" } };
  const [plan, events, investigations, acts, actions, inspections, trainings, absences, programs, budget, board, prevActas] = await Promise.all([
    ctx.db.sstRecord.findMany({ where: { formKey: "plan", date: inMonth, ...live }, select: { title: true, status: true } }),
    ctx.db.sstRecord.findMany({ where: { formKey: "accidente", date: inMonth, ...live }, select: { code: true, data: true } }),
    ctx.db.sstRecord.findMany({ where: { formKey: "investigacion", ...live }, select: { status: true, data: true } }),
    ctx.db.sstRecord.count({ where: { formKey: "acto-condicion", date: inMonth, ...live } }),
    ctx.db.sstRecord.count({ where: { formKey: "accion", status: "open" } }),
    ctx.db.sstRecord.findMany({ where: { formKey: "inspeccion", date: inMonth, ...live }, select: { title: true } }),
    ctx.db.sstRecord.findMany({ where: { formKey: "capacitacion", date: inMonth, ...live }, select: { title: true } }),
    ctx.db.sstRecord.findMany({ where: { formKey: "ausentismo", date: inMonth, ...live }, select: { data: true } }),
    ctx.db.sstRecord.findMany({ where: { formKey: PROGRAM_KEY, date: { gte: coMonthStart(year, 0), lt: coMonthStart(year + 1, 0) }, ...live }, select: { data: true } }),
    getBudget(ctx.db, year).then((b) => b?.data ?? null),
    indicatorBoard(ctx, year, now),
    ctx.db.sstRecord.findMany({ where: { formKey: "acta-copasst", date: { lt: end }, ...live }, orderBy: { date: "desc" }, take: 3, select: { data: true } }),
  ]);
  const mName = MONTHS[month - 1].toLowerCase();
  const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)} %`);
  const lines: string[] = [];
  const done = plan.filter((a) => a.status === "closed");
  lines.push(`1. Plan de trabajo: ${done.length} de ${plan.length} actividades programadas en ${mName} ejecutadas${plan.length ? ` (${pct(done.length / plan.length)})` : ""}.${done.length ? "\n" + done.map((a) => `   - ${a.title}`).join("\n") : ""}`);
  const kind = (k: string) => events.filter((e) => (e.data as Record<string, unknown>).kind === k).length;
  const codes = new Set(events.map((e) => e.code));
  const invOf = investigations.filter((i) => [...codes].some((c) => String((i.data as Record<string, unknown>).event ?? "").toUpperCase().includes(c)));
  lines.push(events.length
    ? `2. Accidentes de trabajo: ${kind("Accidente de trabajo")}. Incidentes: ${kind("Incidente")}. Enfermedad laboral: ${kind("Enfermedad laboral")}. Investigaciones cerradas: ${invOf.filter((i) => i.status === "closed").length} de ${events.length}.`
    : "2. En el periodo no se presentaron incidentes, accidentes ni enfermedades laborales.");
  lines.push(acts ? `3. Se recibieron ${acts} reportes de actos o condiciones inseguras.` : "3. En el periodo no se reportaron actos ni condiciones inseguras.");
  lines.push(actions ? `4. Hay ${actions} acciones correctivas, preventivas o de mejora abiertas.` : "4. No hay acciones correctivas, preventivas ni de mejora abiertas.");
  const progInsp = programs.flatMap((r) => { const p = r.data as unknown as ProgramData; return p.activities.filter((a) => p.exec[a.id]?.[String(month)] && /inspecci/i.test(a.activity)).map((a) => a.activity.toLowerCase()); });
  const insp = [...inspections.map((i) => i.title.toLowerCase()), ...progInsp];
  lines.push(insp.length ? `5. Inspecciones realizadas: ${insp.join("; ")}.` : "5. No se registraron inspecciones en el periodo.");
  if (budget) lines.push(`6. Presupuesto ejecutado: ${pct(budgetMonth(budget, month).pct)} de lo programado en el mes y ${pct(budgetToDate(budget, month).pct)} acumulado.`);
  const withVal = board.filter((r) => r.values[month - 1] != null);
  if (withVal.length) lines.push(`7. Indicadores: ${withVal.filter((r) => meetsGoal(r.data, r.values[month - 1]) === true).length} de ${withVal.length} con dato en ${mName} cumplen su meta.`);
  if (programs.length) lines.push(`8. Programas de gestión:\n${programs.map((r) => { const p = r.data as unknown as ProgramData; const s = monthStats(p, month); return `   - ${p.name}: ${s.programmed ? pct(s.compliance) : "sin programación"}`; }).join("\n")}`);
  const days = absences.reduce((a, r) => a + (Number((r.data as Record<string, unknown>).days) || 0), 0);
  lines.push(`9. Ausentismo: ${days} días de incapacidad registrados en ${mName}.`);
  if (trainings.length) lines.push(`10. Capacitaciones: ${trainings.map((t) => t.title).join("; ")}.`);
  const today = coDay(now);
  const open = prevActas.flatMap((a) => ((a.data as Record<string, unknown>).commitments as { what?: string; owner?: string; date?: string }[] | undefined) ?? []).filter((c) => c.what?.trim());
  if (open.length) lines.push(`Compromisos de actas anteriores para revisar:\n${open.map((c) => `   - ${c.what}${c.owner ? ` (${c.owner})` : ""}${c.date ? `, fecha ${c.date}${c.date < today ? " — vencido" : ""}` : ""}`).join("\n")}`);
  return lines.join("\n");
}

