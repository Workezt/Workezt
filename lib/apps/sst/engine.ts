import { colombianHolidays } from "@/lib/core/workdays";
import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { audit } from "@/lib/core/notify";
import { ValidationError } from "../crm";
import { confidentialKeys, formOf, type FormDef } from "./catalog";
import { readSignatures, stableJson } from "@/lib/forms/read";
import type { Signature } from "@/lib/forms/types";
import { scoreEvaluation, itemsFor, type Answer, type Tier } from "./standards";
import { civilDay, coDay, coMonthStart, coStart, coYear, DAY, parseCo } from "./dates";
import { psychosocialAlerts } from "./psychosocial/alerts";

export type { ChecklistValue, RowValue, Signature } from "@/lib/forms/types";
export { readFields, readSignatures } from "@/lib/forms/read";

/** Formato especial (no está en el catálogo): autoevaluación de estándares mínimos */
export const EVAL_KEY = "autoevaluacion";

const str = (v: FormDataEntryValue | null) => (typeof v === "string" ? v.trim() : "");

/** Fechas del formulario en hora de Colombia (ver dates.ts) */
const asDate = parseCo;
const localDay = () => coDay();

// ───────────── Registros ─────────────

export type Db = ExecContext["db"];

/** Siguiente consecutivo del formato: el mayor número usado + 1 (llamar dentro de `locked`). */
export async function nextCode(db: Db, formKey: string, prefix: string) {
  const codes = await db.sstRecord.findMany({ where: { formKey }, select: { code: true } });
  const n = codes.reduce((m, c) => Math.max(m, Number(c.code.split("-").pop()) || 0), 0) + 1;
  return `${prefix}-${String(n).padStart(4, "0")}`;
}

/**
 * Un guardado a la vez por empresa y formato: sin esto, dos envíos simultáneos (doble clic, dos pestañas)
 * tomaban el mismo consecutivo.
 */
export function locked<T>(ctx: ExecContext, formKey: string, fn: (db: Db) => Promise<T>) {
  return ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`sst:${ctx.orgId}:${formKey}`}))::text`;
    return fn(tx as unknown as Db);
  });
}

const stable = stableJson;

/** Ventana (60 s) en que un envío idéntico de la misma persona se toma como doble clic y no crea otro registro. */
const REPEAT_WINDOW = 60_000;
async function recentTwin(db: Db, ctx: ExecContext, formKey: string, data: object) {
  if (!ctx.actorId) return null;
  const recent = await db.sstRecord.findMany({ where: { formKey, createdById: ctx.actorId, createdAt: { gte: new Date(Date.now() - REPEAT_WINDOW) } }, orderBy: { createdAt: "desc" } });
  const key = stable(data);
  return recent.find((r) => r.status !== "void" && stable(r.data) === key) ?? null;
}

async function titleOf(ctx: { db: Db }, def: FormDef, data: Record<string, unknown>) {
  const v = data[def.titleField];
  const field = def.fields.find((f) => f.key === def.titleField);
  if (field?.type === "employee" && typeof v === "string" && v) {
    const e = await ctx.db.employee.findUnique({ where: { id: v }, select: { name: true } });
    return e?.name ?? def.name;
  }
  const s = typeof v === "string" ? v : String(v ?? "");
  return (s || def.name).slice(0, 160);
}

export type RecordInput = { data: Record<string, unknown>; signatures?: Signature[] };

/** Crea un registro de un formato. Valida que los trabajadores citados sean de la organización. */
export async function createRecord(ctx: ExecContext, formKey: string, input: RecordInput) {
  const def = formOf(formKey);
  if (!def) throw new ValidationError({ form: "Formato desconocido" });
  const data = await checkEmployees(ctx, def, input.data);
  const title = await titleOf(ctx, def, data);
  const { rec, created } = await locked(ctx, formKey, async (db) => {
    // Doble clic o reenvío del mismo formulario: devuelve el registro que ya se creó
    const twin = await recentTwin(db, ctx, formKey, data);
    if (twin) return { rec: twin, created: false };
    return { rec: await insertRecord(db, ctx, def, data, title, input.signatures), created: true };
  });
  if (created) await emitCreated(ctx, def, rec);
  return rec;
}

async function insertRecord(db: Db, ctx: ExecContext, def: FormDef, data: Record<string, unknown>, title: string, signatures: Signature[] = []) {
  return db.sstRecord.create({
    data: {
      organizationId: ctx.orgId,
      code: await nextCode(db, def.key, def.prefix),
      formKey: def.key, title,
      date: (def.dateField && asDate(data[def.dateField])) || new Date(),
      dueDate: def.dueField ? asDate(data[def.dueField]) : null,
      employeeId: typeof data.employee === "string" && data.employee ? data.employee : null,
      data: data as object, signatures: signatures as object[],
      createdById: ctx.actorId ?? null,
    },
  });
}

/**
 * Evento de creación. La bitácora, las automatizaciones y los webhooks no son confidenciales: en los formatos
 * confidenciales y en los que tienen campos de salud (accidente) el evento solo lleva id, código y formato,
 * nunca el título (nombre del trabajador o descripción libre del evento) ni datos de salud.
 */
function emitCreated(ctx: ExecContext, def: FormDef, rec: { id: string; code: string; title: string }) {
  const private_ = def.sensitive || confidentialKeys(def).length > 0;
  return emitEvent(ctx, "SstRecordCreated", "sst_record", rec.id, { code: rec.code, form: def.key, ...(private_ ? {} : { title: rec.title }) });
}

/** Vacío para el historial: sin valor, texto vacío o filas/listas sin nada escrito. */
const blank = (v: unknown): boolean => v == null || v === "" || (Array.isArray(v) && v.every(blank)) || (typeof v === "object" && !Array.isArray(v) && Object.values(v as object).every(blank));

/** Claves de `data` que cambiaron (sin las internas que empiezan por «_»; vacío = sin valor). */
function changedKeys(a: Record<string, unknown>, b: Record<string, unknown>) {
  const norm = (v: unknown) => (blank(v) ? "" : stable(typeof v === "number" ? String(v) : v));
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !k.startsWith("_") && norm(a[k]) !== norm(b[k])).sort();
}

/** Edita los datos de un registro abierto (las firmas se conservan salvo que se vuelvan a firmar). */
export async function updateRecord(ctx: ExecContext, id: string, input: RecordInput) {
  const rec = await ctx.db.sstRecord.findUniqueOrThrow({ where: { id } });
  const def = formOf(rec.formKey);
  if (!def) throw new ValidationError({ form: "Formato desconocido" });
  if (rec.status === "void") throw new ValidationError({ status: "El registro está anulado" });
  if (rec.status === "closed") throw new ValidationError({ status: "El registro está cerrado: reábrelo para editarlo" });
  // Se conservan los datos internos («_closedAt», «_reopened»…) que no vienen del formulario
  const internal = Object.fromEntries(Object.entries(rec.data as Record<string, unknown>).filter(([k]) => k.startsWith("_")));
  const data = { ...(await checkEmployees(ctx, def, input.data)), ...internal };
  const changed = changedKeys(rec.data as Record<string, unknown>, data);
  // Historial: solo las claves de los campos que cambiaron, nunca sus valores (pueden ser datos de salud)
  if (changed.length) await audit(ctx, "update", "sst_record", id, { code: rec.code, form: def.key, fields: changed });
  return ctx.db.sstRecord.update({
    where: { id },
    data: {
      title: await titleOf(ctx, def, data), data: data as object,
      date: (def.dateField && asDate(data[def.dateField])) || rec.date,
      dueDate: def.dueField ? asDate(data[def.dueField]) : null,
      employeeId: typeof data.employee === "string" && data.employee ? data.employee : null,
      ...(input.signatures ? { signatures: input.signatures as object[] } : {}),
    },
  });
}

async function checkEmployees(ctx: ExecContext, def: FormDef, data: Record<string, unknown>) {
  const ids = def.fields.flatMap((f) => (f.type === "employee" ? [data[f.key]] : f.type === "employees" ? (data[f.key] as string[]) : []))
    .filter((x): x is string => typeof x === "string" && !!x);
  if (!ids.length) return data;
  const found = await ctx.db.employee.count({ where: { id: { in: [...new Set(ids)] } } });
  if (found !== new Set(ids).size) throw new ValidationError({ employee: "Hay trabajadores que no pertenecen a la empresa" });
  return data;
}

/**
 * Cierra o reabre un registro. Reabrir uno cerrado exige el motivo (queda en el historial). Al cerrar se guarda
 * cuándo (`data._closedAt`): con eso se sabe, p. ej., si la investigación se cerró dentro de los 15 días.
 */
export async function setRecordStatus(ctx: ExecContext, id: string, status: "open" | "closed", reason = "") {
  const rec = await ctx.db.sstRecord.findUniqueOrThrow({ where: { id } });
  if (rec.status === "void") throw new ValidationError({ status: "El registro está anulado" });
  const def = formOf(rec.formKey);
  if (!def) throw new ValidationError({ status: "Este registro no se abre ni se cierra" });
  if (status === "closed" && !def.closable) throw new ValidationError({ status: "Este formato no se cierra: queda abierto para editarlo" });
  if (rec.status === status) return rec;
  const why = reason.trim().slice(0, 500);
  // Las actividades del plan de trabajo se marcan y desmarcan como ejecutadas desde la lista: no piden motivo (sí quedan en el historial)
  if (status === "open" && def.key !== "plan" && why.length < 5) throw new ValidationError({ reason: "Escribe el motivo para reabrir el registro" });
  const rest = { ...(rec.data as Record<string, unknown>) };
  delete rest._closedAt;
  const data = status === "closed" ? { ...rest, _closedAt: new Date().toISOString() } : rest;
  await audit(ctx, status === "closed" ? "close" : "reopen", "sst_record", id, { code: rec.code, form: def.key, from: rec.status, to: status, ...(why ? { reason: why } : {}) });
  return ctx.db.sstRecord.update({ where: { id }, data: { status, data: data as object } });
}

/**
 * Anula un registro: queda guardado con el motivo, pero deja de contar en indicadores, matriz y plan.
 * Los registros del SG-SST no se eliminan: varios deben conservarse 20 años (Decreto 1072/2015 art. 2.2.4.6.13).
 */
export async function voidRecord(ctx: ExecContext, id: string, reason: string) {
  if (reason.trim().length < 5) throw new ValidationError({ reason: "Escribe el motivo de la anulación" });
  const rec = await ctx.db.sstRecord.findUniqueOrThrow({ where: { id } });
  if (rec.status === "void") throw new ValidationError({ status: "El registro ya está anulado" });
  return ctx.db.sstRecord.update({
    where: { id },
    data: { status: "void", data: { ...(rec.data as object), _void: { reason: reason.trim().slice(0, 500), at: new Date().toISOString(), by: ctx.actorId ?? null, prevStatus: rec.status } } },
  });
}

export async function addSignatures(ctx: ExecContext, id: string, form: FormData) {
  const rec = await ctx.db.sstRecord.findUniqueOrThrow({ where: { id } });
  if (rec.status === "void") throw new ValidationError({ status: "El registro está anulado" });
  const def = formOf(rec.formKey);
  if (!def) throw new ValidationError({ form: "Formato desconocido" });
  const sigs = readSignatures(def, form, rec.signatures as Signature[], ctx.actorId ?? null);
  if (sigs.length === (rec.signatures as Signature[]).length && JSON.stringify(sigs) === JSON.stringify(rec.signatures)) throw new ValidationError({ sig: "Dibuja al menos una firma" });
  return ctx.db.sstRecord.update({ where: { id }, data: { signatures: sigs as object[] } });
}

// ───────────── Matriz de peligros (GTC 45) ─────────────

export type Risk = { nd: number; ne: number; nc: number; np: number; npLabel: string; nr: number; level: "I" | "II" | "III" | "IV"; acceptability: string; tone: string };

export function riskOf(data: Record<string, unknown>): Risk | null {
  const nd = Number(data.nd), ne = Number(data.ne), nc = Number(data.nc);
  if (![nd, ne, nc].every(Number.isFinite) || !ne || !nc) return null;
  const np = nd * ne, nr = np * nc;
  const npLabel = np >= 24 ? "Muy alto" : np >= 10 ? "Alto" : np >= 6 ? "Medio" : "Bajo";
  const level = nr >= 600 ? "I" : nr >= 150 ? "II" : nr >= 40 ? "III" : "IV";
  const acceptability = { I: "No aceptable", II: "No aceptable o aceptable con control específico", III: "Mejorable", IV: "Aceptable" }[level];
  const tone = { I: "rose", II: "amber", III: "cyan", IV: "emerald" }[level];
  return { nd, ne, nc, np, npLabel, nr, level, acceptability, tone };
}

// ───────────── Indicadores mínimos (Res. 0312 art. 30) ─────────────

type Rec = { formKey: string; date: Date; data: unknown; status: string; employeeId?: string | null };
/** Incapacidad aprobada en Talento humano (TimeOffRequest tipo INCAPACITY), días civiles de inicio y fin. */
export type HrIncapacity = { employeeId: string; startDate: Date; endDate: Date; incapacityType?: string | null };
type Emp = { hireDate: Date | null; terminationDate: Date | null; status: string };

/** Primer y último instante de un mes en hora de Colombia */
const monthRange = (y: number, m: number) => [coMonthStart(y, m), new Date(coMonthStart(y, m + 1).getTime() - 1)] as const;

/** Trabajadores vinculados en algún momento del mes (por fechas de ingreso y retiro, como días civiles). */
export function workersIn(emps: Emp[], start: Date, end: Date) {
  const from = coDay(start), to = coDay(end);
  return emps.filter((e) => (!e.hireDate || civilDay(e.hireDate) <= to) && (!e.terminationDate || civilDay(e.terminationDate) >= from) && (e.terminationDate || e.status !== "TERMINATED")).length;
}

/** Días hábiles programados en el mes (m: 0 = enero): lunes a viernes, o lunes a sábado, sin los festivos de Colombia. */
export function scheduledDays(y: number, m: number, sixDays = false) {
  const holidays = colombianHolidays(y);
  let n = 0;
  for (let d = 1; d <= new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); d++) {
    const t = new Date(Date.UTC(y, m, d));
    const w = t.getUTCDay();
    if (w !== 0 && (sixDays || w !== 6) && !holidays.has(t.toISOString().slice(0, 10))) n++;
  }
  return n;
}

/** Días civiles AAAA-MM-DD desde `from` (incluido), `n` días seguidos. */
function daysFrom(from: string, n: number) {
  const t0 = Date.parse(`${from}T00:00:00Z`);
  return Array.from({ length: Math.max(0, Math.min(n, 3660)) }, (_, i) => new Date(t0 + i * DAY).toISOString().slice(0, 10));
}
const LEAVE_TYPES = new Set(["MATERNIDAD", "PATERNIDAD"]);

/**
 * Días de ausencia por causa médica, por día civil y trabajador: los registros de ausentismo del SG-SST
 * (sin licencias) más las incapacidades aprobadas en Talento humano que no estén ya registradas en el SG-SST
 * para el mismo trabajador y día (así no se cuentan dos veces).
 */
export function absenceDaySet(records: Rec[], hr: HrIncapacity[] = []) {
  const set = new Set<string>();
  records.forEach((r, i) => {
    if (r.formKey !== "ausentismo" || r.status === "void") return;
    const d = r.data as Record<string, unknown>;
    if (String(d.origin).startsWith("Licencia")) return;
    const days = Math.floor(numOf(d.days));
    if (days <= 0) return;
    const who = r.employeeId || (typeof d.employee === "string" && d.employee) || `#${i}`;
    for (const day of daysFrom(coDay(r.date), days)) set.add(`${who}|${day}`);
  });
  for (const h of hr) {
    if (h.incapacityType && LEAVE_TYPES.has(h.incapacityType)) continue;
    const from = civilDay(h.startDate), to = civilDay(h.endDate);
    const n = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1;
    for (const day of daysFrom(from, n)) set.add(`${h.employeeId}|${day}`);
  }
  return set;
}

const numOf = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const pct = (a: number, b: number, k = 100) => (b ? Math.round((a / b) * k * 100) / 100 : 0);

export type MonthIndicators = { month: number; workers: number; accidents: number; frequency: number; daysLost: number; severity: number; absenceDays: number; scheduled: number; absenteeism: number };
export type YearIndicators = { months: MonthIndicators[]; accidents: number; fatal: number; mortality: number; avgWorkers: number; elCases: number; elNew: number; prevalence: number; incidence: number; incidents: number };

/**
 * Indicadores mínimos del año. `sixDays`: la empresa trabaja de lunes a sábado (ajuste del SG-SST);
 * `hrIncapacities`: incapacidades aprobadas en Talento humano, que suman al ausentismo sin duplicar el registro del SG-SST.
 */
export function indicators(all: Rec[], emps: Emp[], year: number, opts: { sixDays?: boolean; hrIncapacities?: HrIncapacity[] } = {}): YearIndicators {
  const records = all.filter((r) => r.status !== "void");
  // Ausencias por mes («AAAA-MM» → días-trabajador)
  const absByMonth = new Map<string, number>();
  for (const k of absenceDaySet(records, opts.hrIncapacities)) { const ym = k.slice(k.lastIndexOf("|") + 1, k.lastIndexOf("|") + 8); absByMonth.set(ym, (absByMonth.get(ym) ?? 0) + 1); }
  const at = records.filter((r) => r.formKey === "accidente" && (r.data as Record<string, unknown>).kind === "Accidente de trabajo");
  const inYear = (d: Date) => coYear(d) === year;
  const months: MonthIndicators[] = [];
  for (let m = 0; m < 12; m++) {
    const [start, end] = monthRange(year, m);
    const workers = workersIn(emps, start, end);
    const mAt = at.filter((r) => r.date >= start && r.date <= end);
    // Severidad (Res. 0312 art. 30): días de incapacidad que caen en el mes (una incapacidad del 28 de enero reparte sus días
    // entre enero y febrero) más los días cargados, que cuentan en el mes del accidente
    const daysLost = at.reduce((acc, r) => {
      const n = Math.max(0, Math.floor(numOf((r.data as Record<string, unknown>).disabilityDays)));
      if (!n) return acc;
      const from = coStart(coDay(r.date));
      const a = Math.max(from.getTime(), start.getTime()), b = Math.min(from.getTime() + (n - 1) * DAY, end.getTime());
      return acc + (b >= a ? Math.floor((b - a) / DAY) + 1 : 0);
    }, 0) + mAt.reduce((a, r) => a + numOf((r.data as Record<string, unknown>).chargedDays), 0);
    // Incapacidades: los días se reparten entre los meses que abarca cada una
    const absenceDays = absByMonth.get(`${year}-${String(m + 1).padStart(2, "0")}`) ?? 0;
    const scheduled = scheduledDays(year, m, opts.sixDays) * workers;
    months.push({
      month: m, workers, accidents: mAt.length, frequency: pct(mAt.length, workers), daysLost, severity: pct(daysLost, workers),
      absenceDays, scheduled, absenteeism: pct(absenceDays, scheduled),
    });
  }
  const yAt = at.filter((r) => inYear(r.date));
  const fatal = yAt.filter((r) => (r.data as Record<string, unknown>).severity === "Mortal").length;
  const withWorkers = months.filter((m) => m.workers > 0);
  const avgWorkers = withWorkers.length ? withWorkers.reduce((a, m) => a + m.workers, 0) / withWorkers.length : 0;
  const yearEnd = new Date(coMonthStart(year + 1, 0).getTime() - 1);
  const el = records.filter((r) => r.formKey === "accidente" && (r.data as Record<string, unknown>).kind === "Enfermedad laboral");
  // Prevalencia: casos del año y casos de años anteriores que siguen activos (sin fecha de alta o con alta en el año o
  // después). Cerrar el reporte no termina la enfermedad: solo la fecha de alta o cierre del caso la saca. Incidencia: solo los nuevos.
  const yearStart = coMonthStart(year, 0);
  const active = (r: Rec) => { const end = parseCo((r.data as Record<string, unknown>).caseEnd); return !end || end >= yearStart; };
  const elCases = el.filter((r) => r.date <= yearEnd && (inYear(r.date) || active(r))).length;
  const elNew = el.filter((r) => inYear(r.date) && (r.data as Record<string, unknown>).newCase !== "No").length;
  return {
    months, accidents: yAt.length, fatal, mortality: pct(fatal, yAt.length), avgWorkers: Math.round(avgWorkers * 10) / 10,
    elCases, elNew, prevalence: pct(elCases, avgWorkers, 100000), incidence: pct(elNew, avgWorkers, 100000),
    incidents: records.filter((r) => r.formKey === "accidente" && inYear(r.date) && (r.data as Record<string, unknown>).kind === "Incidente").length,
  };
}

// ───────────── Autoevaluación de estándares mínimos ─────────────

export type EvalData = { tier: Tier; answers: Record<string, Answer>; notes: Record<string, string> };

export function readEvaluation(form: FormData): EvalData {
  const tier = str(form.get("tier")) as Tier;
  if (!["7", "21", "60"].includes(tier)) throw new ValidationError({ tier: "Elige el tamaño de la empresa" });
  const answers: Record<string, Answer> = {};
  const notes: Record<string, string> = {};
  for (const i of itemsFor(tier)) {
    const a = str(form.get(`a.${i.code}`)) as Answer;
    if (["cumple", "no_cumple", "no_aplica"].includes(a)) answers[i.code] = a;
    const n = str(form.get(`n.${i.code}`));
    if (n) notes[i.code] = n.slice(0, 1000);
    if (a === "no_aplica" && !n) throw new ValidationError({ [i.code]: `Justifica por qué no aplica el ítem ${i.code}` });
  }
  return { tier, answers, notes };
}

/** Año que se propone para la autoevaluación: el en curso; en enero, el anterior (se evalúa el año que acaba de cerrar). */
export const defaultEvalYear = (now = new Date()) => (coDay(now).slice(5, 7) === "01" ? coYear(now) - 1 : coYear(now));

/** Año de una autoevaluación: desde 2019 (Res. 0312) hasta el año en curso; nunca un año futuro. */
export function checkEvalYear(year: number, now = new Date()) {
  if (!Number.isInteger(year) || year < 2019) throw new ValidationError({ year: "Elige el año evaluado (desde 2019)" });
  if (year > coYear(now)) throw new ValidationError({ year: "No se puede autoevaluar un año que no ha empezado" });
  return year;
}

export async function saveEvaluation(ctx: ExecContext, d: EvalData, year: number = coYear()) {
  checkEvalYear(year);
  const s = scoreEvaluation(d.tier, d.answers);
  const data = { ...d, year, score: s.score, band: s.band };
  const { rec, created } = await locked(ctx, EVAL_KEY, async (db) => {
    const twin = await recentTwin(db, ctx, EVAL_KEY, data);
    if (twin) return { rec: twin, created: false };
    const rec = await db.sstRecord.create({
      data: {
        organizationId: ctx.orgId, code: await nextCode(db, EVAL_KEY, "EVA"), formKey: EVAL_KEY, title: `Autoevaluación ${year} · ${s.score}% · ${s.label}`,
        date: new Date(), data: data as object, createdById: ctx.actorId ?? null,
        status: s.answered === s.total ? "closed" : "open",
      },
    });
    return { rec, created: true };
  });
  if (created) await emitEvent(ctx, "SstRecordCreated", "sst_record", rec.id, { code: rec.code, form: EVAL_KEY, title: rec.title });
  return { rec, score: s };
}

/**
 * Crea una acción de mejora por cada ítem calificado «No cumple» de una autoevaluación (art. 28: plan de mejoramiento).
 * Los ítems sin calificar no crean acciones: se listan como «sin evaluar». No duplica las que ya existen para la
 * misma autoevaluación, ni con dos clics seguidos.
 */
export async function improvementPlan(ctx: ExecContext, evalId: string, owner: string, dueDate: string) {
  const ev = await ctx.db.sstRecord.findUniqueOrThrow({ where: { id: evalId } });
  if (ev.formKey !== EVAL_KEY) throw new ValidationError({ form: "No es una autoevaluación" });
  if (ev.status === "void") throw new ValidationError({ status: "La autoevaluación está anulada" });
  const d = ev.data as unknown as EvalData;
  const s = scoreEvaluation(d.tier, d.answers);
  if (!owner.trim()) throw new ValidationError({ owner: "Escribe el responsable del plan" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || !asDate(dueDate)) throw new ValidationError({ dueDate: "Elige la fecha límite" });
  const def = formOf("accion")!;
  const names = new Map(itemsFor(d.tier).map((i) => [i.code, i.name]));
  const created = await locked(ctx, def.key, async (db) => {
    const existing = await db.sstRecord.findMany({ where: { formKey: def.key }, select: { data: true } });
    const done = new Set(existing.map((r) => (r.data as Record<string, string>).reference).filter(Boolean));
    const out = [];
    for (const code of s.failing) {
      const reference = `${ev.code} · ${code}`;
      if (done.has(reference)) continue;
      const data = {
        kind: "De mejora", origin: "Autoevaluación de estándares", reference, date: localDay(),
        description: `Estándar ${code} sin cumplir: ${names.get(code)}`, cause: d.notes?.[code] ?? "", action: `Implementar el estándar ${code} y conservar la evidencia`,
        owner: owner.trim(), dueDate, effectiveness: "",
      };
      // Dentro de la transacción todo va por `db` (con una sola conexión, otra consulta quedaría esperando)
      out.push(await insertRecord(db, ctx, def, data, await titleOf({ db }, def, data)));
    }
    return out;
  });
  for (const rec of created) await emitCreated(ctx, def, rec);
  return created.length;
}

// ───────────── Alertas de plazos legales ─────────────

/**
 * Suma días hábiles al día (en Colombia) de `from` y devuelve el último instante de ese día en Colombia.
 * Días hábiles: lunes a viernes sin los festivos de Colombia (Ley Emiliani).
 */
export function addBusinessDays(from: Date, n: number) {
  const d = new Date(`${civilDay(from)}T00:00:00Z`);
  const holiday = (x: Date) => colombianHolidays(x.getUTCFullYear()).has(x.toISOString().slice(0, 10));
  while (n > 0) { d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6 && !holiday(d)) n--; }
  return new Date(coStart(d.toISOString().slice(0, 10)).getTime() + DAY - 1000);
}

/** d/m/aaaa del día civil (las fechas de retiro vienen a medianoche UTC; los registros, en hora de Colombia) */
const shortDay = (d: Date) => { const [y, m, dd] = civilDay(d).split("-"); return `${Number(dd)}/${Number(m)}/${y}`; };

export type LegalAlertKind = "arl" | "mintrabajo" | "investigation" | "arl-investigation" | "copasst" | "egreso" | "post-incapacidad" | "psicosocial";
export type LegalSeverity = "HIGH" | "MEDIUM" | "LOW";

/**
 * Plazo legal pendiente. `key` es estable por alerta (sirve para no repetir avisos ni hallazgos de Radar);
 * `dueDate` = `due`; `severity`: HIGH si ya venció, MEDIUM si vence en los próximos 3 días, LOW si no.
 */
export type LegalAlert = {
  key: string; kind: LegalAlertKind; severity: LegalSeverity;
  recordId?: string; employeeId?: string;
  title: string; detail: string; norm: string; due: Date; dueDate: Date; href: string;
};

type AlertRec = { id: string; code: string; formKey: string; date: Date; status: string; data: unknown; employeeId: string | null; title: string; updatedAt?: Date };
type AlertEmp = { id: string; name: string; terminationDate: Date | null };

/** ¿El texto «evento investigado» de una investigación cita el código del reporte (ACC-0004)? */
const cites = (text: unknown, code: string) => new RegExp(`(^|[^A-Z0-9-])${code}(?![0-9])`).test(String(text ?? "").toUpperCase());

/** Cuándo se cerró un registro: `_closedAt` (desde dic. 2026) o, en los anteriores, su última modificación. */
const closedAt = (r: AlertRec) => { const v = (r.data as Record<string, unknown>)._closedAt; const d = typeof v === "string" ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d : (r.updatedAt ?? r.date); };

export type InvestigationState = { state: "pendiente" | "abierta" | "a-tiempo" | "fuera-de-plazo"; label: string; tone: "rose" | "amber" | "emerald"; investigation?: AlertRec; due: Date };

/**
 * Estado de la investigación de un evento (Res. 1401/2007 art. 4: 15 días). Solo una investigación CERRADA que cite
 * el código del evento la da por hecha; si se cerró después de los 15 días queda «investigada fuera de plazo».
 */
export function investigationState(event: Pick<AlertRec, "code" | "date">, investigations: AlertRec[]): InvestigationState {
  const due = new Date(event.date.getTime() + 15 * DAY);
  const mine = investigations.filter((i) => i.status !== "void" && i.formKey === "investigacion" && cites((i.data as Record<string, unknown>).event, event.code));
  const closed = mine.filter((i) => i.status === "closed").sort((a, b) => closedAt(a).getTime() - closedAt(b).getTime())[0];
  if (closed) return closedAt(closed) <= due
    ? { state: "a-tiempo", label: "Investigada a tiempo", tone: "emerald", investigation: closed, due }
    : { state: "fuera-de-plazo", label: "Investigada fuera de plazo", tone: "amber", investigation: closed, due };
  if (mine.length) return { state: "abierta", label: "Investigación abierta", tone: "amber", investigation: mine[0], due };
  return { state: "pendiente", label: "Sin investigación", tone: "rose", due };
}

/** Formato de los datos cargados para las alertas (lo que consulta `legalAlerts`). */
export const ALERT_FORMS = ["accidente", "investigacion", "examen", "ausentismo", "acta-copasst"];

/**
 * Plazos que la ley pone a partir de hechos registrados en la app (cálculo puro sobre datos ya cargados):
 *  - Reporte del accidente o la enfermedad laboral a la ARL y la EPS: 2 días hábiles (Res. 156/2005, Decreto 1072 art. 2.2.4.6.12).
 *  - Reporte de accidentes graves y mortales y de enfermedades laborales a la Dirección Territorial del Ministerio
 *    del Trabajo: 2 días hábiles (Decreto 1072/2015 art. 2.2.4.1.7, Decreto 472/2015 art. 4).
 *  - Investigación de incidentes, accidentes y enfermedades laborales: 15 días (Res. 1401/2007 art. 4); solo la
 *    quita una investigación cerrada. Si fue grave o mortal, remisión del informe a la ARL en el mismo plazo (art. 14).
 *  - Reunión extraordinaria del COPASST tras un accidente grave o mortal: 5 días (Res. 2013/1986 art. 7).
 *  - Evaluación médica de egreso: 5 días hábiles después del retiro (Res. 1843/2025 art. 11).
 *  - Evaluación post-incapacidad al terminar una incapacidad de 30 días o más (Res. 1843/2025 art. 13).
 * `confidential`: quien la ve tiene sst.confidential. Sin él no salen las alertas que vienen del ausentismo
 * (post-incapacidad) y la de egreso no enlaza al formato de exámenes (no lo podría abrir).
 */
export function computeLegalAlerts(recs: AlertRec[], emps: AlertEmp[], now = new Date(), opts: { confidential?: boolean } = {}): LegalAlert[] {
  const confidential = opts.confidential ?? true;
  const live = recs.filter((r) => r.status !== "void");
  const out: Omit<LegalAlert, "key" | "severity" | "dueDate">[] = [];
  const d = (r: AlertRec) => r.data as Record<string, unknown>;
  const investigations = live.filter((r) => r.formKey === "investigacion");
  const actas = live.filter((r) => r.formKey === "acta-copasst");
  for (const r of live.filter((x) => x.formKey === "accidente")) {
    const kind = String(d(r).kind);
    const severe = kind === "Accidente de trabajo" && ["Grave", "Mortal"].includes(String(d(r).severity));
    const href = `/sst/records/${r.id}`;
    if (kind !== "Incidente") {
      const due = addBusinessDays(r.date, 2);
      if (!d(r).arlReported) out.push({ kind: "arl", recordId: r.id, title: `${r.code}: falta el reporte a la ARL y EPS`, detail: `${kind} del ${shortDay(r.date)}. Registre la fecha y el radicado del FURAT.`, norm: "Res. 156/2005 · 2 días hábiles", due, href });
      if ((severe || kind === "Enfermedad laboral") && !d(r).ministryReported) out.push({ kind: "mintrabajo", recordId: r.id, title: `${r.code}: falta el reporte al Ministerio del Trabajo`, detail: `${severe ? `Accidente ${String(d(r).severity).toLowerCase()}` : "Enfermedad laboral"} del ${shortDay(r.date)}: se reporta a la Dirección Territorial. Registre la fecha y el radicado.`, norm: "Decreto 1072/2015 art. 2.2.4.1.7 · 2 días hábiles", due, href });
    }
    const inv = investigationState(r, investigations);
    if (inv.state === "pendiente") out.push({ kind: "investigation", recordId: r.id, title: `${r.code}: falta la investigación`, detail: `${kind}: conformar el equipo investigador y diligenciar la investigación.`, norm: "Res. 1401/2007 art. 4 · 15 días", due: inv.due, href });
    else if (inv.state === "abierta") out.push({ kind: "investigation", recordId: r.id, title: `${r.code}: la investigación sigue abierta`, detail: `${inv.investigation!.code} sin cerrar: el evento queda investigado cuando la investigación se cierra.`, norm: "Res. 1401/2007 art. 4 · 15 días", due: inv.due, href: `/sst/records/${inv.investigation!.id}` });
    if (inv.investigation && severe && !d(inv.investigation).arlSent) out.push({ kind: "arl-investigation", recordId: inv.investigation.id, title: `${inv.investigation.code}: remitir la investigación a la ARL`, detail: `El evento ${r.code} fue ${String(d(r).severity).toLowerCase()}: el informe se envía a la ARL.`, norm: "Res. 1401/2007 art. 14 · 15 días", due: inv.due, href: `/sst/records/${inv.investigation.id}` });
    if (severe) {
      const due = new Date(r.date.getTime() + 5 * DAY);
      const held = actas.some((x) => d(x).kind === "Extraordinaria" && x.date >= new Date(r.date.getTime() - DAY));
      if (!held && now.getTime() - due.getTime() <= 60 * DAY) out.push({ kind: "copasst", recordId: r.id, title: `${r.code}: reunión extraordinaria del COPASST`, detail: `Accidente ${String(d(r).severity).toLowerCase()} del ${shortDay(r.date)}: el comité se reúne de forma extraordinaria.`, norm: "Res. 2013/1986 art. 7 · 5 días", due, href: "/sst/forms/acta-copasst/new?f.kind=Extraordinaria" });
    }
  }
  const exams = live.filter((r) => r.formKey === "examen");
  for (const e of emps) {
    if (!e.terminationDate || now.getTime() - e.terminationDate.getTime() > 120 * DAY) continue;
    const done = exams.some((x) => x.employeeId === e.id && d(x).kind === "Egreso" && x.date >= new Date(e.terminationDate!.getTime() - 30 * DAY));
    if (!done) out.push({ kind: "egreso", employeeId: e.id, title: `Evaluación médica de egreso: ${e.name}`, detail: `Retiro el ${shortDay(e.terminationDate)}. Notifique al trabajador y conserve la constancia.`, norm: "Res. 1843/2025 art. 11 · 5 días hábiles", due: addBusinessDays(e.terminationDate, 5), href: confidential ? `/sst/forms/examen/new?f.employee=${e.id}&f.kind=Egreso` : "/sst" });
  }
  if (confidential) for (const a of live.filter((r) => r.formKey === "ausentismo" && Number(d(r).days) >= 30 && r.employeeId)) {
    const end = new Date(a.date.getTime() + (Number(d(a).days) - 1) * DAY);
    if (end > now || now.getTime() - end.getTime() > 180 * DAY) continue;
    const done = exams.some((x) => x.employeeId === a.employeeId && ["Post-incapacidad", "Seguimiento o control"].includes(String(d(x).kind)) && x.date >= new Date(end.getTime() - 7 * DAY));
    if (!done) out.push({ kind: "post-incapacidad", employeeId: a.employeeId!, recordId: a.id, title: `Evaluación post-incapacidad: ${a.title}`, detail: `Incapacidad de ${d(a).days} días terminó el ${shortDay(end)}.`, norm: "Res. 1843/2025 art. 13", due: new Date(end.getTime() + DAY), href: `/sst/forms/examen/new?f.employee=${a.employeeId}&f.kind=Post-incapacidad` });
  }
  const soon = now.getTime() + 3 * DAY;
  return out
    .map((a) => ({ ...a, key: `sst.${a.kind}:${a.recordId ?? a.employeeId ?? ""}`, dueDate: a.due, severity: (a.due < now ? "HIGH" : a.due.getTime() <= soon ? "MEDIUM" : "LOW") as LegalSeverity }))
    .sort((x, y) => x.due.getTime() - y.due.getTime());
}

/**
 * Plazos legales pendientes de la empresa (lo usan el inicio del SG-SST, los avisos diarios del cron y el detector
 * de Radar «sst.legal_deadline»).
 *
 *   legalAlerts(ctx: ExecContext, opts?: { now?: Date; confidential?: boolean }): Promise<LegalAlert[]>
 *
 * Cada alerta trae { key, kind, title, detail, norm, due, dueDate, severity: "HIGH" | "MEDIUM" | "LOW", href, recordId?, employeeId? }.
 * `confidential` por defecto: `ctx.can("sst.confidential")` si `ctx` es de un usuario; en contextos sin usuario
 * (cron, Radar) es false, así que no salen alertas con datos de salud y los enlaces abren con sst.read.
 */
export async function legalAlerts(ctx: ExecContext, opts: { now?: Date; confidential?: boolean } = {}): Promise<LegalAlert[]> {
  const now = opts.now ?? new Date();
  const can = (ctx as { can?: (p: string) => boolean }).can;
  const confidential = opts.confidential ?? (typeof can === "function" ? can("sst.confidential") : false);
  const [recs, emps] = await Promise.all([
    ctx.db.sstRecord.findMany({
      where: { status: { not: "void" }, OR: [{ formKey: { in: ALERT_FORMS.filter((f) => f !== "acta-copasst") } }, { formKey: "acta-copasst", date: { gte: new Date(now.getTime() - 120 * DAY) } }] },
      select: { id: true, code: true, formKey: true, date: true, status: true, data: true, employeeId: true, title: true, updatedAt: true },
    }),
    ctx.db.employee.findMany({ where: { terminationDate: { gte: new Date(now.getTime() - 120 * DAY) } }, select: { id: true, name: true, terminationDate: true } }),
  ]);
  const alerts = computeLegalAlerts(recs, emps, now, { confidential });
  // Reaplicación de la batería de riesgo psicosocial (Res. 2764/2022 art. 3): solo fechas, sin datos individuales
  const psy = psychosocialAlerts(await psyCampaigns(ctx), now);
  if (!psy.length) return alerts;
  const soon = now.getTime() + 3 * DAY;
  return [...alerts, ...psy.map((a) => ({ ...a, key: `sst.${a.kind}:${a.recordId}`, dueDate: a.due, severity: (a.due < now ? "HIGH" : a.due.getTime() <= soon ? "MEDIUM" : "LOW") as LegalSeverity }))]
    .sort((x, y) => x.due.getTime() - y.due.getTime());
}

/** Aplicaciones de la batería para la alerta. Si la tabla aún no existe (parche sin aplicar), no hay alerta en vez de romper el resumen. */
async function psyCampaigns(ctx: ExecContext) {
  try {
    return await ctx.db.psyCampaign.findMany({ select: { id: true, code: true, name: true, status: true, nextDueDate: true, closedAt: true, interventionStart: true } });
  } catch (e) {
    if ((e as { code?: string }).code === "P2021") return [];
    throw e;
  }
}
