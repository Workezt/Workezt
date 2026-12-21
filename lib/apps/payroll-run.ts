/**
 * Liquidar la nómina de un mes: genera el desprendible de cada pago (mensual o quincenas) de cada persona activa
 * con salario, calculado desde su ficha (ver payroll.ts) y proporcional a los días que estuvo vinculada.
 * No toca los desprendibles que ya existan para ese periodo: se pueden cargar a mano antes o después.
 */
import type { ExecContext } from "@/lib/core/context";
import { createPayslip } from "./hr";
import { days360, daysHiredIn, monthPayments, noNovelties, payrollParams, slipFor, type PayProfile } from "./payroll";

type EmployeeRow = {
  contractType: string; salaryAmount: unknown; salaryPeriod: string; arlRiskLevel: number; transportAllowance: boolean | null;
  paysOwnSocialSecurity: boolean; bonusAmount: unknown; paymentFrequency: string; payWindows: unknown; hireDate: Date | null; terminationDate: Date | null;
  integralSalary?: boolean;
};

/** Perfil de pago de una ficha de colaborador. */
export const payProfile = (e: EmployeeRow): PayProfile => ({
  contractType: e.contractType, salaryAmount: e.salaryAmount == null ? null : Number(e.salaryAmount), salaryPeriod: e.salaryPeriod,
  arlRiskLevel: e.arlRiskLevel, transportAllowance: e.transportAllowance, paysOwnSocialSecurity: e.paysOwnSocialSecurity,
  bonusAmount: e.bonusAmount == null ? null : Number(e.bonusAmount), paymentFrequency: e.paymentFrequency, payWindows: e.payWindows,
  hireDate: e.hireDate, terminationDate: e.terminationDate, integralSalary: e.integralSalary ?? false,
});

const ymLast = (ym: string) => { const [y, m] = ym.split("-").map(Number); return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`; };
const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

/** Días (de 15 o 30) que cubre cada pago del mes según el ingreso y el retiro. */
function partDays(p: PayProfile, ym: string, parts: number) {
  const ranges = parts === 2 ? [[`${ym}-01`, `${ym}-15`], [`${ym}-16`, ymLast(ym)]] : [[`${ym}-01`, ymLast(ym)]];
  const start = typeof p.hireDate === "string" ? p.hireDate : day(p.hireDate as Date | null);
  const end = typeof p.terminationDate === "string" ? p.terminationDate : day(p.terminationDate as Date | null);
  return ranges.map(([a, b]) => {
    const from = start && start > a ? start : a;
    const to = end && end < b ? end : b;
    const full = parts === 2 ? 15 : 30;
    // Calendario comercial: la segunda quincena (16 a fin de mes) siempre cuenta 15 días
    return { days: to < from ? 0 : Math.min(full, days360(from, to)), full };
  });
}

export type RunResult = { created: { name: string; period: string; net: number }[]; skipped: { name: string; reason: string }[]; drafts: number };

/** Días (calendario de 30) en que [from, to] se cruza con [a, b]. */
function overlap(from: string, to: string, a: string, b: string, full: number) {
  const x = from > a ? from : a, y = to < b ? to : b;
  return y < x ? 0 : Math.min(full, days360(x, y));
}

/**
 * Liquida el mes `ym`: un desprendible en BORRADOR por cada pago de cada persona, con sus novedades aprobadas
 * (incapacidades, licencias no remuneradas y horas extra). La persona no lo ve hasta que Talento humano lo publique.
 */
export async function runPayroll(ctx: ExecContext, ym: string, settings: unknown): Promise<RunResult> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new Error("Mes inválido");
  const params = payrollParams(settings, Number(ym.slice(0, 4)));
  const first = new Date(`${ym}-01T00:00:00.000Z`);
  const last = new Date(`${ymLast(ym)}T00:00:00.000Z`);
  const employees = await ctx.db.employee.findMany({
    where: { OR: [{ hireDate: null }, { hireDate: { lte: last } }], AND: [
      { OR: [{ terminationDate: null }, { terminationDate: { gte: first } }] },
      // Quien se retiró en este mes recibe su último pago por los días trabajados
      { OR: [{ status: { not: "TERMINATED" } }, { terminationDate: { gte: first } }] },
    ] },
    orderBy: { name: "asc" },
  });
  const ids = employees.map((e) => e.id);
  const [existing, absences, overtime] = await Promise.all([
    ctx.db.payslip.findMany({ where: { period: { startsWith: ym } }, select: { employeeId: true, period: true } }),
    ctx.db.timeOffRequest.findMany({
      where: { employeeId: { in: ids }, status: "APPROVED", startDate: { lte: last }, endDate: { gte: first },
        OR: [{ type: { in: ["INCAPACITY", "UNPAID"] } }, { type: { in: ["LEAVE", "PERMIT"] }, isPaid: false }] },
      select: { employeeId: true, type: true, incapacityType: true, startDate: true, endDate: true, hours: true, subType: true },
    }),
    ctx.db.overtimeRequest.findMany({ where: { employeeId: { in: ids }, status: "APPROVED", date: { gte: first, lte: last } }, select: { employeeId: true, date: true, hours: true, overtimeType: true } }),
  ]);
  const done = new Set(existing.map((p) => `${p.employeeId}|${p.period}`));
  const out: RunResult = { created: [], skipped: [], drafts: 0 };
  for (const e of employees) {
    const p = payProfile(e);
    if (!p.salaryAmount) { out.skipped.push({ name: e.name, reason: "sin salario en la ficha" }); continue; }
    if (p.paymentFrequency === "PER_DELIVERY") { out.skipped.push({ name: e.name, reason: "se le paga por cuenta de cobro" }); continue; }
    // Contrato a término fijo u obra vencido sin renovar ni retiro registrado: no se adivina, se avisa
    const end = day(e.contractEndDate);
    if (end && end < `${ym}-01` && e.status !== "TERMINATED") {
      out.skipped.push({ name: e.name, reason: `su contrato terminó el ${end}: renuévalo (nueva fecha de fin) o registra el retiro` }); continue;
    }
    const pays = monthPayments(p, params, ym);
    const spans = partDays(p, ym, pays.length);
    // El bono es mensual: no se prorratea por quincena sino por los días del mes, y va en el último pago con días trabajados
    const monthF = daysHiredIn(p, ym) / 30;
    const bonusPart = spans.map((sp) => sp.days > 0).lastIndexOf(true);
    const monthBonus = Math.max(0, p.bonusAmount ?? 0);
    const ranges = pays.length === 2 ? [[`${ym}-01`, `${ym}-15`], [`${ym}-16`, ymLast(ym)]] : [[`${ym}-01`, ymLast(ym)]];
    for (const [i, pm] of pays.entries()) {
      const period = `${ym}${pm.suffix}`;
      if (done.has(`${e.id}|${period}`)) { out.skipped.push({ name: e.name, reason: `ya tiene desprendible de ${period}` }); continue; }
      const span = spans[i];
      if (span.days <= 0) continue;
      const [a, b] = ranges[i];
      const nov = noNovelties();
      for (const t of absences.filter((x) => x.employeeId === e.id)) {
        // Permisos por horas sin goce: se descuentan como fracción del día (jornada de 8 h)
        const n = t.subType === "HORAS" && t.hours ? Math.min(t.hours / 8, 1) : overlap(day(t.startDate)!, day(t.endDate)!, a, b, span.full);
        if (!n) continue;
        if (t.type === "INCAPACITY") nov.incapacity.push({ type: t.incapacityType, days: n });
        else nov.unpaidDays += n;
      }
      for (const o of overtime.filter((x) => x.employeeId === e.id)) {
        const od = day(o.date)!;
        if (od >= a && od <= b) nov.overtime.push({ type: o.overtimeType, hours: o.hours, day: od });
      }
      const slip = slipFor(p, params, ym, span, nov, i === bonusPart ? Math.round(monthBonus * monthF) : 0);
      if (slip.gross <= 0) { out.skipped.push({ name: e.name, reason: `${period}: sin días pagados (licencia no remunerada)` }); continue; }
      await createPayslip(ctx, {
        employeeId: e.id, period, grossAmount: slip.gross, deductions: slip.deductions, draft: true, lines: slip.lines,
        paymentDueDate: pm.due ? new Date(`${pm.due}T00:00:00.000Z`) : null,
        epsAmount: slip.health || null, pensionAmount: slip.pension || null, arlAmount: null,
      });
      out.drafts++;
      out.created.push({ name: e.name, period, net: slip.net });
    }
  }
  return out;
}
