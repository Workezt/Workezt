/**
 * Lo que Asistencia le pasa a la nómina: los días de falta injustificada o justificada sin pago se descuentan
 * (no se paga el día). Los retrasos y las salidas antes solo se informan. Un día que ya cubre una ausencia aprobada
 * (licencia, incapacidad, vacaciones…) o que tiene marca de entrada no se descuenta otra vez.
 */
import type { ExecContext } from "@/lib/core/context";
import { periodOf, periodLabel } from "./rules";
import { settingsFrom } from "./engine";

const keyOf = (d: Date) => d.toISOString().slice(0, 10);

/** Días a descontar por persona entre `first` y `last` (YYYY-MM-DD, inclusive). */
export async function unpaidAbsenceDays(ctx: ExecContext, employeeIds: string[], first: string, last: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!employeeIds.length) return out;
  const a = new Date(`${first}T00:00:00.000Z`), b = new Date(`${last}T00:00:00.000Z`);
  const [cases, leaves, recs] = await Promise.all([
    ctx.db.attendanceCase.findMany({ where: { employeeId: { in: employeeIds }, decision: { in: ["UNJUSTIFIED", "JUST_UNPAID"] }, date: { gte: a, lte: b } }, select: { employeeId: true, date: true } }),
    ctx.db.timeOffRequest.findMany({ where: { employeeId: { in: employeeIds }, status: "APPROVED", startDate: { lte: b }, endDate: { gte: a }, OR: [{ subType: null }, { subType: { not: "HORAS" } }] }, select: { employeeId: true, startDate: true, endDate: true } }),
    ctx.db.attendanceRecord.findMany({ where: { employeeId: { in: employeeIds }, date: { gte: a, lte: b }, OR: [{ checkInAt: { not: null } }, { checkIn: { not: null }, status: { not: "ABSENT" } }] }, select: { employeeId: true, date: true } }),
  ]);
  const worked = new Set(recs.map((r) => `${r.employeeId}|${keyOf(r.date)}`));
  for (const c of cases) {
    const f = keyOf(c.date);
    if (worked.has(`${c.employeeId}|${f}`)) continue;
    if (leaves.some((l) => l.employeeId === c.employeeId && keyOf(l.startDate) <= f && keyOf(l.endDate) >= f)) continue;
    out.set(c.employeeId, [...(out.get(c.employeeId) ?? []), f].sort());
  }
  return out;
}

/** Avisos (no bloquean): quincenas del mes que Asistencia aún no ha cerrado. */
export async function openPeriodWarnings(ctx: ExecContext, settings: unknown, ym: string): Promise<string[]> {
  const cfg = settingsFrom(settings);
  if (!cfg.startDate) return [];
  const periods = [periodOf(`${ym}-01`), periodOf(`${ym}-16`)].filter((p) => p.b >= cfg.startDate!);
  if (!periods.length) return [];
  const closed = new Set((await ctx.db.attendanceClose.findMany({ where: { period: { in: periods.map((p) => p.id) }, closed: true }, select: { period: true } })).map((c) => c.period));
  return periods.filter((p) => !closed.has(p.id)).map((p) => `La quincena del ${periodLabel(p)} no está cerrada en Asistencia: las faltas que aún no se deciden no se descuentan.`);
}
