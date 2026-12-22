import type { ExecContext } from "@/lib/core/context";
import { scoreOf } from "@/lib/forms/types";
import { coDay, coMonthStart, coYear, DAY } from "../sst/dates";
import { addBusinessDays } from "../sst/engine";
import { NC_SOURCE, originalDueDates } from "./nc";
import { formOf } from "./catalog";
import { ValidationError } from "../crm";
import { enabledStandards, type Standard } from "./systems";
import { programCompletion } from "./audits";

/**
 * Indicadores del SGC que se calculan solos con los registros de la app (ISO 9001:2015 9.1).
 * Cada uno trae su fórmula, la meta de la empresa (editable) y los valores de los últimos 12 meses.
 */

type Db = ExecContext["db"];
type Rec = { date: Date; data: Record<string, unknown> };

export type IndicatorDef = {
  key: string; label: string; clause: string; formula: string; unit: "%" | "#";
  /** up: más es mejor · down: menos es mejor */
  better: "up" | "down"; goal: number; form?: string; monthly: boolean;
  /** Norma con la que se activa (sin ella, va siempre) */
  standard?: Standard;
};

export const INDICATORS: IndicatorDef[] = [
  { key: "satisfaction", label: "Clientes contentos", clause: "9.1.2", unit: "%", better: "up", goal: 90, form: "satisfaccion", monthly: true,
    formula: "De las encuestas respondidas, cuántas tienen un promedio de 3 o más" },
  { key: "on_time", label: "Proyectos entregados a tiempo", clause: "8.5.1", unit: "%", better: "up", goal: 90, form: "produccion", monthly: true,
    formula: "De los proyectos con tiempos anotados, cuántos no pasaron del tiempo planeado" },
  { key: "first_pass", label: "Aprobados a la primera", clause: "8.6", unit: "%", better: "up", goal: 90, form: "liberacion", monthly: true,
    formula: "De las revisiones finales, cuántas aprobaron la entrega sin pedir cambios" },
  { key: "outputs_nc", label: "Entregables con fallas", clause: "8.7", unit: "#", better: "down", goal: 2, form: "salida-nc", monthly: true,
    formula: "Cuántos entregables con fallas hubo por mes (lo esperado es un máximo)" },
  { key: "complaints_on_time", label: "Quejas respondidas a tiempo", clause: "9.1.2 · Ley 1755/2015", unit: "%", better: "up", goal: 100, form: "queja", monthly: true,
    formula: "De las quejas y reclamos, cuántos se respondieron en 15 días hábiles o menos, como pide la ley" },
  { key: "suppliers_ok", label: "Proveedores bien calificados", clause: "8.4.1", unit: "%", better: "up", goal: 80, form: "proveedor", monthly: true,
    formula: "De las calificaciones de proveedores, cuántas sacaron 28 puntos o más (de 35)" },
  { key: "training_ok", label: "Capacitaciones que sirvieron", clause: "7.2", unit: "%", better: "up", goal: 90, form: "formacion", monthly: true,
    formula: "De las capacitaciones revisadas después, cuántas sirvieron en el trabajo" },
  { key: "actions_on_time", label: "Tareas de problemas a tiempo", clause: "10.2", unit: "%", better: "up", goal: 90, monthly: true,
    formula: "De las tareas para resolver problemas que vencían, cuántas se hicieron a tiempo" },
  { key: "nc_effective", label: "Problemas resueltos de verdad", clause: "10.2.1 d", unit: "%", better: "up", goal: 90, monthly: true,
    formula: "De los problemas cerrados, cuántos no hubo que reabrir" },
  { key: "audit_program", label: "Auditorías hechas según lo planeado", clause: "9.2", unit: "%", better: "up", goal: 100, form: "auditoria-programa", monthly: false,
    formula: "De las auditorías del programa del año, cuántas se cerraron (sin contar las canceladas). Sin programa en Auditorías, se toma el formato «Programa de auditorías internas»" },
  { key: "risks_high", label: "Riesgos graves", clause: "6.1", unit: "#", better: "down", goal: 0, form: "riesgo", monthly: false,
    formula: "Cuántos riesgos siguen en nivel alto o extremo (10 o más), contando los controles" },
  { key: "legal_ok", label: "Leyes que se cumplen", clause: "ISO 9001 4.2 · ISO 14001 9.1.2", unit: "%", better: "up", goal: 100, form: "requisitos-legales", monthly: false,
    formula: "De los requisitos de la última matriz legal evaluados, cuántos se cumplen del todo" },
  { key: "waste_recovered", label: "Residuos aprovechados", clause: "ISO 14001 9.1.1", unit: "%", better: "up", goal: 50, form: "residuos", monthly: true, standard: "iso14001",
    formula: "De los kilos de residuos del mes, cuántos fueron aprovechables u orgánicos" },
  { key: "data_requests_on_time", label: "Solicitudes de datos respondidas a tiempo", clause: "Ley 1581 de 2012 arts. 14 y 15", unit: "%", better: "up", goal: 100, form: "consulta-titular", monthly: true, standard: "iso27001",
    formula: "De las consultas y reclamos sobre datos personales, cuántos se respondieron antes de la fecha límite" },
  { key: "security_incidents", label: "Incidentes de seguridad", clause: "ISO/IEC 27001 A.5.24", unit: "#", better: "down", goal: 1, form: "incidente-seguridad", monthly: true, standard: "iso27001",
    formula: "Cuántos incidentes de seguridad de la información hubo por mes (lo esperado es un máximo)" },
  { key: "dd_current", label: "Contrapartes con debida diligencia al día", clause: "ISO 37001 8.2 · SAGRILAFT", unit: "%", better: "up", goal: 100, form: "debida-diligencia", monthly: false, standard: "antisoborno",
    formula: "De los clientes, proveedores y socios revisados, cuántos tienen su revisión vigente (no ha pasado la próxima actualización ni un año)" },
];

export type IndicatorResult = IndicatorDef & {
  value: number | null; n: number; months: (number | null)[];
  status: "ok" | "warn" | "bad" | "none";
};

/** Metas propias de la empresa sobre las predeterminadas. */
export function goalsOf(settings: Record<string, unknown>): Record<string, number> {
  const g = (settings.qualityGoals ?? {}) as Record<string, unknown>;
  return Object.fromEntries(INDICATORS.map((i) => [i.key, typeof g[i.key] === "number" ? (g[i.key] as number) : i.goal]));
}

export function validateGoals(input: Record<string, string>) {
  const out: Record<string, number> = {};
  for (const i of INDICATORS) {
    const raw = input[i.key]?.trim();
    if (!raw) continue;
    const n = Number(raw.replace(",", "."));
    if (!Number.isFinite(n) || n < 0 || (i.unit === "%" && n > 100) || n > 100_000) throw new ValidationError({ [`goal.${i.key}`]: `Meta no válida para «${i.label}»${i.unit === "%" ? " (de 0 a 100)" : ""}` });
    out[i.key] = Math.round(n * 100) / 100;
  }
  return out;
}

export function statusOf(def: Pick<IndicatorDef, "better" | "unit">, goal: number, value: number | null): IndicatorResult["status"] {
  if (value === null) return "none";
  if (def.better === "up") return value >= goal ? "ok" : value >= goal * 0.9 ? "warn" : "bad";
  return value <= goal ? "ok" : value <= goal + Math.max(1, goal * 0.25) ? "warn" : "bad";
}

/** Los 12 meses que terminan en el mes actual (Colombia), como «AAAA-MM». */
export function lastMonths(now = new Date(), n = 12) {
  const [y, m] = coDay(now).split("-").map(Number);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1));
    return d.toISOString().slice(0, 7);
  });
}
const monthOf = (d: Date) => coDay(d).slice(0, 7);
const pct = (num: number, den: number) => (den ? Math.round((num / den) * 1000) / 10 : null);

/** Proporción por mes: cada elemento suma al denominador y, si `hit`, al numerador. */
function ratio(items: { month: string; hit: boolean }[], months: string[]) {
  const by = new Map(months.map((m) => [m, { num: 0, den: 0 }]));
  for (const it of items) { const b = by.get(it.month); if (b) { b.den++; if (it.hit) b.num++; } }
  const all = [...by.values()].reduce((a, b) => ({ num: a.num + b.num, den: a.den + b.den }), { num: 0, den: 0 });
  return { value: pct(all.num, all.den), n: all.den, months: months.map((m) => pct(by.get(m)!.num, by.get(m)!.den)) };
}
/**
 * Conteo por mes; el valor del indicador es el promedio mensual de los meses transcurridos desde que la empresa
 * empezó a usar el SGC dentro de la ventana (`startMonth`): una empresa que arrancó hace 3 meses no divide entre 12.
 */
export function count(items: { month: string }[], months: string[], startMonth?: string | null) {
  const by = new Map(months.map((m) => [m, 0]));
  for (const it of items) if (by.has(it.month)) by.set(it.month, by.get(it.month)! + 1);
  const vals = months.map((m) => by.get(m)!);
  const total = vals.reduce((a, b) => a + b, 0);
  const elapsed = startMonth ? months.filter((m) => m >= startMonth).length : months.length;
  const div = elapsed || months.length;
  return { value: Math.round((total / div) * 10) / 10, n: total, months: vals };
}

/** Meses «AAAA-MM» desde el mes de `from` hasta el de `now` (Colombia), ambos incluidos. */
export function monthsSince(from: Date, now = new Date()) {
  const a = coDay(from).slice(0, 7), b = coDay(now).slice(0, 7);
  const out: string[] = [];
  let [y, m] = a.split("-").map(Number);
  while (out.length < 240) {
    const k = `${y}-${String(m).padStart(2, "0")}`;
    if (k > b) break;
    out.push(k);
    if (++m > 12) { m = 1; y++; }
  }
  return out.length ? out : [b];
}

/** Cuándo empezó la empresa a usar el SGC: el primer registro (por fecha del hecho o de digitación) o la primera NC. */
export async function qualityStartedAt(db: Db): Promise<Date | null> {
  const [r, nc] = await Promise.all([
    db.qualityRecord.aggregate({ where: { status: { not: "void" } }, _min: { date: true, createdAt: true } }),
    db.nonconformity.aggregate({ _min: { createdAt: true } }),
  ]);
  const ds = [r._min.date, r._min.createdAt, nc._min.createdAt].filter((d): d is Date => !!d);
  return ds.length ? new Date(Math.min(...ds.map((d) => d.getTime()))) : null;
}

/** ¿Una tarea de NC se hizo a tiempo? Por día de Colombia: vence el día comprometido, no a la medianoche UTC. */
export function actionOnTime(t: { status: string; completedAt: Date | null }, dueKey: string, todayKey: string): boolean | null {
  if (t.status === "DONE" && t.completedAt) return coDay(t.completedAt) <= dueKey;
  if (dueKey < todayKey) return false; // vencida sin hacer
  return null; // aún en plazo: no cuenta todavía
}

/** Registro vigente: ni anulado ni reemplazado por una reevaluación. */
export const CURRENT_RECORD = { status: { notIn: ["void", "superseded"] }, supersededById: null };

const str = (v: unknown) => (typeof v === "string" ? v : "");
const numv = (v: unknown) => (v === "" || v === null || v === undefined ? NaN : Number(v));

/**
 * Calcula todos los indicadores automáticos de los últimos 12 meses, o desde `opts.since` (la revisión por la
 * dirección mide desde la revisión anterior).
 */
export async function computeIndicators(ctx: { db: Db; org?: { settings: Record<string, unknown> } }, now = new Date(), opts: { since?: Date } = {}): Promise<IndicatorResult[]> {
  const months = opts.since ? monthsSince(opts.since, now) : lastMonths(now);
  const from = opts.since ?? coMonthStart(Number(months[0].slice(0, 4)), Number(months[0].slice(5)) - 1);
  const started = await qualityStartedAt(ctx.db);
  const startMonth = started ? coDay(started).slice(0, 7) : null;
  // Vigentes: ni anulados ni reemplazados por una reevaluación (de un riesgo solo cuenta la última valoración)
  const live = CURRENT_RECORD;
  const recs = await ctx.db.qualityRecord.findMany({
    where: { ...live, OR: [{ date: { gte: from } }, { formKey: { in: ["auditoria-programa", "riesgo", "requisitos-legales", "debida-diligencia"] } }], formKey: { in: INDICATORS.flatMap((i) => (i.form ? [i.form] : [])) } },
    select: { formKey: true, date: true, data: true }, orderBy: { date: "desc" },
  });
  const byForm = new Map<string, Rec[]>();
  for (const r of recs) byForm.set(r.formKey, [...(byForm.get(r.formKey) ?? []), { date: r.date, data: r.data as Record<string, unknown> }]);
  const inWindow = (k: string) => (byForm.get(k) ?? []).filter((r) => r.date >= from);
  const [tasks, closes, reopens] = await Promise.all([
    ctx.db.task.findMany({ where: { sourceType: NC_SOURCE, status: { not: "CANCELED" }, dueDate: { not: null } }, select: { id: true, status: true, dueDate: true, completedAt: true } }),
    ctx.db.activity.findMany({ where: { entityType: NC_SOURCE, content: { startsWith: "Cerrada" }, createdAt: { gte: from } }, select: { entityId: true, createdAt: true } }),
    ctx.db.activity.findMany({ where: { entityType: NC_SOURCE, content: { startsWith: "Reabierta" } }, select: { entityId: true, createdAt: true } }),
  ]);

  const calc: Record<string, { value: number | null; n: number; months: (number | null)[] }> = {};
  const sat = formOf("satisfaccion")!.scores![0];
  calc.satisfaction = ratio(inWindow("satisfaccion").flatMap((r) => { const s = scoreOf(sat, r.data); return s ? [{ month: monthOf(r.date), hit: s.value >= 3 }] : []; }), months);
  calc.on_time = ratio(inWindow("produccion").flatMap((r) => {
    const p = numv(r.data.plannedDays), q = numv(r.data.realDays);
    return Number.isFinite(p) && Number.isFinite(q) ? [{ month: monthOf(r.date), hit: q <= p }] : [];
  }), months);
  calc.first_pass = ratio(inWindow("liberacion").map((r) => ({ month: monthOf(r.date), hit: str(r.data.result).startsWith("Aprobado para") })), months);
  calc.outputs_nc = count(inWindow("salida-nc").map((r) => ({ month: monthOf(r.date) })), months, startMonth);
  calc.complaints_on_time = ratio(inWindow("queja").filter((r) => ["Queja", "Reclamo"].includes(str(r.data.kind))).flatMap((r) => {
    const limit = addBusinessDays(r.date, 15);
    const ans = str(r.data.answerDate) ? new Date(`${str(r.data.answerDate)}T12:00:00Z`) : null;
    if (!ans && limit > now) return []; // aún en plazo y sin respuesta: no cuenta todavía
    return [{ month: monthOf(r.date), hit: !!ans && ans <= limit }];
  }), months);
  const prv = formOf("proveedor")!.scores![0];
  calc.suppliers_ok = ratio(inWindow("proveedor").flatMap((r) => { const s = scoreOf(prv, r.data); return s ? [{ month: monthOf(r.date), hit: s.value >= 28 }] : []; }), months);
  calc.training_ok = ratio(inWindow("formacion").filter((r) => str(r.data.efficacy)).map((r) => ({ month: monthOf(r.date), hit: str(r.data.efficacy) === "Eficaz" })), months);
  // Contra la fecha comprometida (la original si se movió desde Tareas) y por día de Colombia
  const original = await originalDueDates(ctx.db, tasks.map((t) => t.id));
  const todayKey = coDay(now), fromKey = coDay(from);
  calc.actions_on_time = ratio(tasks.flatMap((t) => {
    const due = original.get(t.id) ?? t.dueDate!.toISOString().slice(0, 10);
    if (due < fromKey || due > todayKey) return [];
    const hit = actionOnTime(t, due, todayKey);
    return hit === null ? [] : [{ month: due.slice(0, 7), hit }];
  }), months);
  const firstClose = new Map<string, Date>();
  for (const c of closes) if (!firstClose.has(c.entityId) || c.createdAt < firstClose.get(c.entityId)!) firstClose.set(c.entityId, c.createdAt);
  calc.nc_effective = ratio([...firstClose].map(([id, at]) => ({ month: monthOf(at), hit: !reopens.some((r) => r.entityId === id && r.createdAt > at) })), months);

  const program = (byForm.get("auditoria-programa") ?? [])[0];
  const rows = Array.isArray(program?.data.processes) ? (program.data.processes as Record<string, string>[]).filter((r) => r.state !== "Cancelada" && (r.process || r.state)) : [];
  calc.audit_program = { value: pct(rows.filter((r) => r.state === "Realizada").length, rows.length), n: rows.length, months: [] };
  // Con el programa estructurado del año (Calidad → Auditorías), manda ese: auditorías cerradas sobre las planeadas
  const structured = await programCompletion(ctx.db, coYear(now));
  if (structured?.planned) calc.audit_program = { value: structured.pct, n: structured.planned, months: [] };
  const rie = formOf("riesgo")!.scores!;
  const high = (byForm.get("riesgo") ?? []).filter((r) => { const s = scoreOf(rie[1], r.data) ?? scoreOf(rie[0], r.data); return !!s && s.value >= 10; });
  calc.risks_high = { value: (byForm.get("riesgo") ?? []).length ? high.length : null, n: (byForm.get("riesgo") ?? []).length, months: [] };

  // Leyes que se cumplen: la última matriz legal
  const legal = (byForm.get("requisitos-legales") ?? [])[0];
  const legalRows = Array.isArray(legal?.data.items) ? (legal.data.items as Record<string, string>[]).filter((r) => r.ok) : [];
  calc.legal_ok = { value: pct(legalRows.filter((r) => r.ok === "Sí").length, legalRows.length), n: legalRows.length, months: [] };
  // Residuos aprovechados: kilos aprovechables u orgánicos sobre el total, por mes
  {
    const by = new Map(months.map((m) => [m, { num: 0, den: 0 }]));
    for (const r of inWindow("residuos")) for (const row of (Array.isArray(r.data.items) ? r.data.items as Record<string, string>[] : [])) {
      const kg = numv(row.kg); const b = by.get(monthOf(r.date));
      if (!b || !Number.isFinite(kg) || kg <= 0) continue;
      b.den += kg; if (/^(Aprovechable|Orgánico)/.test(row.kind ?? "")) b.num += kg;
    }
    const all = [...by.values()].reduce((a, b) => ({ num: a.num + b.num, den: a.den + b.den }), { num: 0, den: 0 });
    calc.waste_recovered = { value: pct(all.num, all.den), n: inWindow("residuos").length, months: months.map((m) => pct(by.get(m)!.num, by.get(m)!.den)) };
  }
  calc.data_requests_on_time = ratio(inWindow("consulta-titular").flatMap((r) => {
    const due = str(r.data.deadline), ans = str(r.data.answered);
    if (!due) return [];
    if (!ans && due >= coDay(now)) return []; // aún en plazo
    return [{ month: monthOf(r.date), hit: !!ans && ans <= due }];
  }), months);
  calc.security_incidents = count(inWindow("incidente-seguridad").map((r) => ({ month: monthOf(r.date) })), months, startMonth);
  {
    const latest = new Map<string, Rec>();
    for (const r of byForm.get("debida-diligencia") ?? []) { const id = (str(r.data.id) || str(r.data.name)).trim().toLowerCase(); if (id && !latest.has(id)) latest.set(id, r); }
    const today = coDay(now);
    const ok = [...latest.values()].filter((r) => { const next = str(r.data.next); return next ? next >= today : now.getTime() - r.date.getTime() <= 366 * DAY; });
    calc.dd_current = { value: pct(ok.length, latest.size), n: latest.size, months: [] };
  }

  const enabled = enabledStandards(ctx.org?.settings);
  const goals = goalsOf(ctx.org?.settings ?? {});
  return INDICATORS.filter((def) => !def.standard || enabled.includes(def.standard)).map((def) => {
    const c = calc[def.key];
    // Cero salidas no conformes solo cuenta si la operación se está registrando (producción o liberación en el año)
    const value = def.key === "outputs_nc" && c.n === 0 && !inWindow("produccion").length && !inWindow("liberacion").length ? null : c.value;
    const goal = goals[def.key];
    return { ...def, goal, value, n: c.n, months: c.months, status: statusOf(def, goal, value) };
  });
}

/** Indicadores medidos a mano (formato «Medición y análisis de indicador»): última medición de cada uno con su tendencia. */
export async function manualIndicators(ctx: { db: Db }) {
  const recs = await ctx.db.qualityRecord.findMany({ where: { formKey: "medicion", status: { not: "void" } }, orderBy: { date: "asc" }, select: { id: true, date: true, data: true, processId: true } });
  const by = new Map<string, typeof recs>();
  for (const r of recs) {
    const name = str((r.data as Record<string, unknown>).indicator).trim();
    if (name) by.set(name.toLowerCase(), [...(by.get(name.toLowerCase()) ?? []), r]);
  }
  return [...by.values()].map((list) => {
    const last = list[list.length - 1];
    const d = last.data as Record<string, unknown>;
    return {
      id: last.id, name: str(d.indicator), period: str(d.period), unit: str(d.unit) || "", processId: last.processId,
      value: numv(d.value), goal: numv(d.goal), better: str(d.better) === "Menor es mejor" ? "down" as const : "up" as const,
      meets: str(d.meets) === "Sí", history: list.slice(-12).map((r) => numv((r.data as Record<string, unknown>).value)),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
