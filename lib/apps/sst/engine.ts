import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { ValidationError } from "../crm";
import { formOf, type FieldDef, type FormDef } from "./catalog";
import { scoreEvaluation, itemsFor, type Answer, type Tier } from "./standards";
import { civilDay, coDay, coMonthStart, coStart, coYear, DAY, parseCo } from "./dates";

export type Signature = { role: string; label: string; name: string; image: string; signedAt: string };
export type RowValue = Record<string, string>;
export type ChecklistValue = Record<string, { a: "C" | "NC" | "NA" | ""; obs?: string }>;

/** Formato especial (no está en el catálogo): autoevaluación de estándares mínimos */
export const EVAL_KEY = "autoevaluacion";

// ───────────── Lectura del formulario ─────────────

const str = (v: FormDataEntryValue | null) => (typeof v === "string" ? v.trim() : "");

/** Lee los campos de un formato desde FormData con nombres `f.<campo>`; valida obligatorios. */
export function readFields(def: FormDef, form: FormData): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const f of def.fields) data[f.key] = readField(f, form);
  for (const f of def.fields) {
    if (!("required" in f) || !f.required) continue;
    const v = data[f.key];
    if (v === "" || v == null) errors[f.key] = `Completa «${f.label}»`;
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return data;
}

function readField(f: FieldDef, form: FormData): unknown {
  const n = `f.${f.key}`;
  switch (f.type) {
    case "number": {
      const s = str(form.get(n)).replace(",", ".");
      if (!s) return "";
      const x = Number(s);
      if (!Number.isFinite(x) || x < 0) throw new ValidationError({ [f.key]: `«${f.label}» debe ser un número` });
      return x;
    }
    case "date":
    case "datetime": {
      const s = str(form.get(n));
      if (s && !(f.type === "date" ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/).test(s)) throw new ValidationError({ [f.key]: `«${f.label}» no es una fecha válida` });
      if (s && !parseCo(s)) throw new ValidationError({ [f.key]: `«${f.label}» no es una fecha válida` });
      return s;
    }
    case "multi":
    case "employees":
      return form.getAll(n).map(str).filter(Boolean);
    case "checklist": {
      const out: ChecklistValue = {};
      f.items.forEach((_, i) => {
        const a = str(form.get(`${n}.${i}`)) as ChecklistValue[string]["a"];
        const obs = str(form.get(`${n}.${i}.obs`));
        if (a || obs) out[i] = { a: (["C", "NC", "NA"].includes(a) ? a : "") as ChecklistValue[string]["a"], ...(obs ? { obs } : {}) };
      });
      return out;
    }
    case "rows": {
      const rows: RowValue[] = [];
      for (let i = 0; i < 50; i++) {
        if (!f.columns.some((c) => form.has(`${n}.${i}.${c.key}`))) break;
        const r: RowValue = {};
        for (const c of f.columns) { const v = str(form.get(`${n}.${i}.${c.key}`)); if (v) r[c.key] = v; }
        if (Object.keys(r).length) rows.push(r);
      }
      return rows;
    }
    default:
      return str(form.get(n));
  }
}

/** Firmas enviadas desde el formulario: `sig.<rol>` (imagen PNG) y `sig.<rol>.name` */
export function readSignatures(def: FormDef, form: FormData, prev: Signature[] = []): Signature[] {
  const out = [...prev];
  for (const s of def.signatures ?? []) {
    const image = str(form.get(`sig.${s.role}`));
    const name = str(form.get(`sig.${s.role}.name`));
    if (!image) continue;
    if (!image.startsWith("data:image/png;base64,") || image.length > 400_000) throw new ValidationError({ sig: "Firma no válida" });
    if (!name) throw new ValidationError({ sig: `Escribe el nombre de quien firma como ${s.label}` });
    const i = out.findIndex((x) => x.role === s.role);
    const sig = { role: s.role, label: s.label, name, image, signedAt: new Date().toISOString() };
    if (i >= 0) out[i] = sig; else out.push(sig);
  }
  return out;
}

/** Fechas del formulario en hora de Colombia (ver dates.ts) */
const asDate = parseCo;
const localDay = () => coDay();

// ───────────── Registros ─────────────

type Db = ExecContext["db"];

/** Siguiente consecutivo del formato: el mayor número usado + 1 (llamar dentro de `locked`). */
async function nextCode(db: Db, formKey: string, prefix: string) {
  const codes = await db.sstRecord.findMany({ where: { formKey }, select: { code: true } });
  const n = codes.reduce((m, c) => Math.max(m, Number(c.code.split("-").pop()) || 0), 0) + 1;
  return `${prefix}-${String(n).padStart(4, "0")}`;
}

/**
 * Un guardado a la vez por empresa y formato: sin esto, dos envíos simultáneos (doble clic, dos pestañas)
 * tomaban el mismo consecutivo.
 */
function locked<T>(ctx: ExecContext, formKey: string, fn: (db: Db) => Promise<T>) {
  return ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`sst:${ctx.orgId}:${formKey}`}))::text`;
    return fn(tx as unknown as Db);
  });
}

/** JSON con las llaves ordenadas (Postgres reordena las llaves de los campos JSON). */
const stable = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stable).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`
  : JSON.stringify(v ?? null);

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

/** Evento de creación. En formatos confidenciales no lleva el título (nombre del trabajador): la bitácora y los webhooks no son confidenciales. */
function emitCreated(ctx: ExecContext, def: FormDef, rec: { id: string; code: string; title: string }) {
  return emitEvent(ctx, "SstRecordCreated", "sst_record", rec.id, { code: rec.code, form: def.key, ...(def.sensitive ? {} : { title: rec.title }) });
}

/** Edita los datos de un registro abierto (las firmas se conservan salvo que se vuelvan a firmar). */
export async function updateRecord(ctx: ExecContext, id: string, input: RecordInput) {
  const rec = await ctx.db.sstRecord.findUniqueOrThrow({ where: { id } });
  const def = formOf(rec.formKey);
  if (!def) throw new ValidationError({ form: "Formato desconocido" });
  if (rec.status === "void") throw new ValidationError({ status: "El registro está anulado" });
  if (rec.status === "closed") throw new ValidationError({ status: "El registro está cerrado: reábrelo para editarlo" });
  const data = await checkEmployees(ctx, def, input.data);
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

export async function setRecordStatus(ctx: ExecContext, id: string, status: "open" | "closed") {
  const rec = await ctx.db.sstRecord.findUniqueOrThrow({ where: { id } });
  if (rec.status === "void") throw new ValidationError({ status: "El registro está anulado" });
  const def = formOf(rec.formKey);
  if (!def) throw new ValidationError({ status: "Este registro no se abre ni se cierra" });
  if (status === "closed" && !def.closable) throw new ValidationError({ status: "Este formato no se cierra: queda abierto para editarlo" });
  return ctx.db.sstRecord.update({ where: { id }, data: { status } });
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
  const sigs = readSignatures(def, form, rec.signatures as Signature[]);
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

type Rec = { formKey: string; date: Date; data: unknown; status: string };
type Emp = { hireDate: Date | null; terminationDate: Date | null; status: string };

/** Primer y último instante de un mes en hora de Colombia */
const monthRange = (y: number, m: number) => [coMonthStart(y, m), new Date(coMonthStart(y, m + 1).getTime() - 1)] as const;

/** Trabajadores vinculados en algún momento del mes (por fechas de ingreso y retiro, como días civiles). */
export function workersIn(emps: Emp[], start: Date, end: Date) {
  const from = coDay(start), to = coDay(end);
  return emps.filter((e) => (!e.hireDate || civilDay(e.hireDate) <= to) && (!e.terminationDate || civilDay(e.terminationDate) >= from) && (e.terminationDate || e.status !== "TERMINATED")).length;
}

/** Días hábiles programados en el mes: lunes a viernes, o lunes a sábado. */
export function scheduledDays(y: number, m: number, sixDays = false) {
  let n = 0;
  for (let d = 1; d <= new Date(y, m + 1, 0).getDate(); d++) {
    const w = new Date(y, m, d).getDay();
    if (w !== 0 && (sixDays || w !== 6)) n++;
  }
  return n;
}

const numOf = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const pct = (a: number, b: number, k = 100) => (b ? Math.round((a / b) * k * 100) / 100 : 0);

export type MonthIndicators = { month: number; workers: number; accidents: number; frequency: number; daysLost: number; severity: number; absenceDays: number; scheduled: number; absenteeism: number };
export type YearIndicators = { months: MonthIndicators[]; accidents: number; fatal: number; mortality: number; avgWorkers: number; elCases: number; elNew: number; prevalence: number; incidence: number; incidents: number };

export function indicators(all: Rec[], emps: Emp[], year: number, opts: { sixDays?: boolean } = {}): YearIndicators {
  const records = all.filter((r) => r.status !== "void");
  const at = records.filter((r) => r.formKey === "accidente" && (r.data as Record<string, unknown>).kind === "Accidente de trabajo");
  const inYear = (d: Date) => coYear(d) === year;
  const months: MonthIndicators[] = [];
  for (let m = 0; m < 12; m++) {
    const [start, end] = monthRange(year, m);
    const workers = workersIn(emps, start, end);
    const mAt = at.filter((r) => r.date >= start && r.date <= end);
    const daysLost = mAt.reduce((a, r) => a + numOf((r.data as Record<string, unknown>).disabilityDays) + numOf((r.data as Record<string, unknown>).chargedDays), 0);
    // Incapacidades: los días se reparten entre los meses que abarca cada una
    let absenceDays = 0;
    for (const r of records) {
      if (r.formKey !== "ausentismo") continue;
      const d = r.data as Record<string, unknown>;
      if (String(d.origin).startsWith("Licencia")) continue;
      const days = numOf(d.days);
      if (!days) continue;
      const from = coStart(coDay(r.date));
      const to = new Date(from.getTime() + (days - 1) * DAY);
      const a = Math.max(from.getTime(), start.getTime()), b = Math.min(to.getTime(), end.getTime());
      if (b >= a) absenceDays += Math.floor((b - a) / DAY) + 1;
    }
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
  // Prevalencia: casos nuevos del año y antiguos que siguen abiertos; incidencia: solo los nuevos del año
  const elCases = el.filter((r) => r.date <= yearEnd && (inYear(r.date) || r.status !== "closed")).length;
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

export async function saveEvaluation(ctx: ExecContext, d: EvalData, year: number = coYear()) {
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
 * Crea una acción de mejora por cada ítem que no cumple de una autoevaluación (art. 28: plan de mejoramiento).
 * No duplica las que ya existen para la misma autoevaluación, ni con dos clics seguidos.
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
 * Lunes a viernes; no descuenta festivos, así que la alerta sale antes, nunca después.
 */
export function addBusinessDays(from: Date, n: number) {
  const d = new Date(`${civilDay(from)}T00:00:00Z`);
  while (n > 0) { d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) n--; }
  return new Date(coStart(d.toISOString().slice(0, 10)).getTime() + DAY - 1000);
}

/** d/m/aaaa del día civil (las fechas de retiro vienen a medianoche UTC; los registros, en hora de Colombia) */
const shortDay = (d: Date) => { const [y, m, dd] = civilDay(d).split("-"); return `${Number(dd)}/${Number(m)}/${y}`; };

export type LegalAlert = { kind: "arl" | "investigation" | "arl-investigation" | "egreso" | "post-incapacidad"; recordId?: string; employeeId?: string; title: string; detail: string; norm: string; due: Date; href: string };

type AlertRec = { id: string; code: string; formKey: string; date: Date; status: string; data: unknown; employeeId: string | null; title: string };
type AlertEmp = { id: string; name: string; terminationDate: Date | null };

/**
 * Plazos que la ley pone a partir de hechos registrados en la app:
 *  - Reporte del accidente o la enfermedad laboral a la ARL y la EPS: 2 días hábiles (Res. 156/2005, Decreto 1072 art. 2.2.4.6.12).
 *  - Investigación de incidentes, accidentes y enfermedades laborales: 15 días (Res. 1401/2007 art. 4);
 *    si fue grave o mortal, remisión del informe a la ARL en el mismo plazo (art. 14).
 *  - Evaluación médica de egreso: 5 días hábiles después del retiro (Res. 1843/2025 art. 11).
 *  - Evaluación post-incapacidad al terminar una incapacidad de 30 días o más (Res. 1843/2025 art. 13).
 */
export function legalAlerts(recs: AlertRec[], emps: AlertEmp[], now = new Date()): LegalAlert[] {
  const live = recs.filter((r) => r.status !== "void");
  const out: LegalAlert[] = [];
  const d = (r: AlertRec) => r.data as Record<string, unknown>;
  const investigations = live.filter((r) => r.formKey === "investigacion");
  for (const r of live.filter((x) => x.formKey === "accidente")) {
    const kind = String(d(r).kind);
    const href = `/sst/records/${r.id}`;
    if (kind !== "Incidente") {
      const due = addBusinessDays(r.date, 2);
      if (!d(r).arlReported) out.push({ kind: "arl", recordId: r.id, title: `${r.code}: falta el reporte a la ARL y EPS`, detail: `${kind} del ${shortDay(r.date)}. Registre la fecha y el radicado del FURAT.`, norm: "Res. 156/2005 · 2 días hábiles", due, href });
    }
    const inv = investigations.find((i) => String(d(i).event ?? "").toUpperCase().includes(r.code));
    const invDue = new Date(r.date.getTime() + 15 * DAY);
    if (!inv) out.push({ kind: "investigation", recordId: r.id, title: `${r.code}: falta la investigación`, detail: `${kind}: conformar el equipo investigador y diligenciar la investigación.`, norm: "Res. 1401/2007 art. 4 · 15 días", due: invDue, href });
    else if (["Grave", "Mortal"].includes(String(d(r).severity)) && !d(inv).arlSent) out.push({ kind: "arl-investigation", recordId: inv.id, title: `${inv.code}: remitir la investigación a la ARL`, detail: `El evento ${r.code} fue ${String(d(r).severity).toLowerCase()}: el informe se envía a la ARL.`, norm: "Res. 1401/2007 art. 14 · 15 días", due: invDue, href: `/sst/records/${inv.id}` });
  }
  const exams = live.filter((r) => r.formKey === "examen");
  for (const e of emps) {
    if (!e.terminationDate || now.getTime() - e.terminationDate.getTime() > 120 * DAY) continue;
    const done = exams.some((x) => x.employeeId === e.id && d(x).kind === "Egreso" && x.date >= new Date(e.terminationDate!.getTime() - 30 * DAY));
    if (!done) out.push({ kind: "egreso", employeeId: e.id, title: `Evaluación médica de egreso: ${e.name}`, detail: `Retiro el ${shortDay(e.terminationDate)}. Notifique al trabajador y conserve la constancia.`, norm: "Res. 1843/2025 art. 11 · 5 días hábiles", due: addBusinessDays(e.terminationDate, 5), href: "/sst/forms/examen/new" });
  }
  for (const a of live.filter((r) => r.formKey === "ausentismo" && Number(d(r).days) >= 30 && r.employeeId)) {
    const end = new Date(a.date.getTime() + (Number(d(a).days) - 1) * DAY);
    if (end > now || now.getTime() - end.getTime() > 180 * DAY) continue;
    const done = exams.some((x) => x.employeeId === a.employeeId && ["Post-incapacidad", "Seguimiento o control"].includes(String(d(x).kind)) && x.date >= new Date(end.getTime() - 7 * DAY));
    if (!done) out.push({ kind: "post-incapacidad", employeeId: a.employeeId!, recordId: a.id, title: `Evaluación post-incapacidad: ${a.title}`, detail: `Incapacidad de ${d(a).days} días terminó el ${shortDay(end)}.`, norm: "Res. 1843/2025 art. 13", due: new Date(end.getTime() + DAY), href: "/sst/forms/examen/new" });
  }
  return out.sort((x, y) => x.due.getTime() - y.due.getTime());
}
