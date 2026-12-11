import type { ExecContext } from "@/lib/core/context";
import { scoreOf } from "@/lib/forms/types";
import { coDay, coMonthStart, DAY } from "../sst/dates";
import { addBusinessDays } from "../sst/engine";
import { NC_SOURCE } from "./nc";
import { formOf } from "./catalog";
import { ValidationError } from "../crm";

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
};

export const INDICATORS: IndicatorDef[] = [
  { key: "satisfaction", label: "Clientes satisfechos", clause: "9.1.2", unit: "%", better: "up", goal: 90, form: "satisfaccion", monthly: true,
    formula: "Encuestas con promedio de 3 o más ÷ encuestas respondidas × 100" },
  { key: "on_time", label: "Entregas a tiempo", clause: "8.5.1", unit: "%", better: "up", goal: 90, form: "produccion", monthly: true,
    formula: "Proyectos con tiempo real ≤ tiempo estipulado ÷ proyectos con ambos tiempos × 100" },
  { key: "first_pass", label: "Aprobación en primera revisión", clause: "8.6", unit: "%", better: "up", goal: 90, form: "liberacion", monthly: true,
    formula: "Revisiones «Aprobado para entrega» ÷ revisiones de liberación × 100" },
  { key: "outputs_nc", label: "Salidas no conformes", clause: "8.7", unit: "#", better: "down", goal: 2, form: "salida-nc", monthly: true,
    formula: "Salidas no conformes registradas en el mes (meta: máximo por mes)" },
  { key: "complaints_on_time", label: "Quejas y reclamos respondidos a tiempo", clause: "9.1.2 · Ley 1755/2015", unit: "%", better: "up", goal: 100, form: "queja", monthly: true,
    formula: "Quejas y reclamos respondidos en 15 días hábiles o menos ÷ quejas y reclamos recibidos × 100 (sin festivos)" },
  { key: "suppliers_ok", label: "Proveedores aprobados", clause: "8.4.1", unit: "%", better: "up", goal: 80, form: "proveedor", monthly: true,
    formula: "Evaluaciones con 28 puntos o más ÷ evaluaciones de proveedores × 100" },
  { key: "training_ok", label: "Formación eficaz", clause: "7.2", unit: "%", better: "up", goal: 90, form: "formacion", monthly: true,
    formula: "Capacitaciones verificadas como eficaces ÷ capacitaciones con verificación × 100" },
  { key: "actions_on_time", label: "Acciones correctivas a tiempo", clause: "10.2", unit: "%", better: "up", goal: 90, monthly: true,
    formula: "Acciones hechas a más tardar en su fecha límite ÷ acciones con fecha límite vencida en el mes × 100" },
  { key: "nc_effective", label: "No conformidades eficaces", clause: "10.2.1 d", unit: "%", better: "up", goal: 90, monthly: true,
    formula: "No conformidades cerradas que no se reabrieron ÷ no conformidades cerradas × 100" },
  { key: "audit_program", label: "Cumplimiento del programa de auditorías", clause: "9.2", unit: "%", better: "up", goal: 100, form: "auditoria-programa", monthly: false,
    formula: "Procesos auditados ÷ procesos programados (sin cancelados) en el último programa × 100" },
  { key: "risks_high", label: "Riesgos altos o extremos", clause: "6.1", unit: "#", better: "down", goal: 0, form: "riesgo", monthly: false,
    formula: "Riesgos vigentes con nivel residual (o inherente, si no hay residual) de 10 o más" },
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
/** Conteo por mes; el valor del indicador es el promedio mensual de los meses con registros del formato o del año. */
function count(items: { month: string }[], months: string[]) {
  const by = new Map(months.map((m) => [m, 0]));
  for (const it of items) if (by.has(it.month)) by.set(it.month, by.get(it.month)! + 1);
  const vals = months.map((m) => by.get(m)!);
  const total = vals.reduce((a, b) => a + b, 0);
  return { value: Math.round((total / months.length) * 10) / 10, n: total, months: vals };
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const numv = (v: unknown) => (v === "" || v === null || v === undefined ? NaN : Number(v));

/** Calcula todos los indicadores automáticos de los últimos 12 meses. */
export async function computeIndicators(ctx: { db: Db; org?: { settings: Record<string, unknown> } }, now = new Date()): Promise<IndicatorResult[]> {
  const months = lastMonths(now);
  const from = coMonthStart(Number(months[0].slice(0, 4)), Number(months[0].slice(5)) - 1);
  const live = { status: { not: "void" } };
  const recs = await ctx.db.qualityRecord.findMany({
    where: { ...live, OR: [{ date: { gte: from } }, { formKey: { in: ["auditoria-programa", "riesgo"] } }], formKey: { in: INDICATORS.flatMap((i) => (i.form ? [i.form] : [])) } },
    select: { formKey: true, date: true, data: true }, orderBy: { date: "desc" },
  });
  const byForm = new Map<string, Rec[]>();
  for (const r of recs) byForm.set(r.formKey, [...(byForm.get(r.formKey) ?? []), { date: r.date, data: r.data as Record<string, unknown> }]);
  const inWindow = (k: string) => (byForm.get(k) ?? []).filter((r) => r.date >= from);
  const [tasks, closes, reopens] = await Promise.all([
    ctx.db.task.findMany({ where: { sourceType: NC_SOURCE, status: { not: "CANCELED" }, dueDate: { gte: from, lte: now } }, select: { status: true, dueDate: true, completedAt: true } }),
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
  calc.outputs_nc = count(inWindow("salida-nc").map((r) => ({ month: monthOf(r.date) })), months);
  calc.complaints_on_time = ratio(inWindow("queja").filter((r) => ["Queja", "Reclamo"].includes(str(r.data.kind))).flatMap((r) => {
    const limit = addBusinessDays(r.date, 15);
    const ans = str(r.data.answerDate) ? new Date(`${str(r.data.answerDate)}T12:00:00Z`) : null;
    if (!ans && limit > now) return []; // aún en plazo y sin respuesta: no cuenta todavía
    return [{ month: monthOf(r.date), hit: !!ans && ans <= limit }];
  }), months);
  const prv = formOf("proveedor")!.scores![0];
  calc.suppliers_ok = ratio(inWindow("proveedor").flatMap((r) => { const s = scoreOf(prv, r.data); return s ? [{ month: monthOf(r.date), hit: s.value >= 28 }] : []; }), months);
  calc.training_ok = ratio(inWindow("formacion").filter((r) => str(r.data.efficacy)).map((r) => ({ month: monthOf(r.date), hit: str(r.data.efficacy) === "Eficaz" })), months);
  calc.actions_on_time = ratio(tasks.map((t) => {
    const end = new Date(t.dueDate!.getTime() + DAY - 1);
    return { month: t.dueDate!.toISOString().slice(0, 7), hit: t.status === "DONE" && !!t.completedAt && t.completedAt <= new Date(end.getTime() + 5 * 3600_000) };
  }), months);
  const firstClose = new Map<string, Date>();
  for (const c of closes) if (!firstClose.has(c.entityId) || c.createdAt < firstClose.get(c.entityId)!) firstClose.set(c.entityId, c.createdAt);
  calc.nc_effective = ratio([...firstClose].map(([id, at]) => ({ month: monthOf(at), hit: !reopens.some((r) => r.entityId === id && r.createdAt > at) })), months);

  const program = (byForm.get("auditoria-programa") ?? [])[0];
  const rows = Array.isArray(program?.data.processes) ? (program.data.processes as Record<string, string>[]).filter((r) => r.state !== "Cancelada" && (r.process || r.state)) : [];
  calc.audit_program = { value: pct(rows.filter((r) => r.state === "Realizada").length, rows.length), n: rows.length, months: [] };
  const rie = formOf("riesgo")!.scores!;
  const high = (byForm.get("riesgo") ?? []).filter((r) => { const s = scoreOf(rie[1], r.data) ?? scoreOf(rie[0], r.data); return !!s && s.value >= 10; });
  calc.risks_high = { value: (byForm.get("riesgo") ?? []).length ? high.length : null, n: (byForm.get("riesgo") ?? []).length, months: [] };

  const goals = goalsOf(ctx.org?.settings ?? {});
  return INDICATORS.map((def) => {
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
