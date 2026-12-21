/**
 * Liquidar la nómina de un mes: genera el desprendible de cada pago (mensual o quincenas) de cada persona activa
 * con salario, calculado desde su ficha (ver payroll.ts) y proporcional a los días que estuvo vinculada.
 * No toca los desprendibles que ya existan para ese periodo: se pueden cargar a mano antes o después.
 */
import type { ExecContext } from "@/lib/core/context";
import { createPayslip } from "./hr";
import { days360, daysHiredIn, monthCost, monthPayments, payrollParams, type PayProfile } from "./payroll";

type EmployeeRow = {
  contractType: string; salaryAmount: unknown; salaryPeriod: string; arlRiskLevel: number; transportAllowance: boolean | null;
  paysOwnSocialSecurity: boolean; bonusAmount: unknown; paymentFrequency: string; payWindows: unknown; hireDate: Date | null; terminationDate: Date | null;
};

/** Perfil de pago de una ficha de colaborador. */
export const payProfile = (e: EmployeeRow): PayProfile => ({
  contractType: e.contractType, salaryAmount: e.salaryAmount == null ? null : Number(e.salaryAmount), salaryPeriod: e.salaryPeriod,
  arlRiskLevel: e.arlRiskLevel, transportAllowance: e.transportAllowance, paysOwnSocialSecurity: e.paysOwnSocialSecurity,
  bonusAmount: e.bonusAmount == null ? null : Number(e.bonusAmount), paymentFrequency: e.paymentFrequency, payWindows: e.payWindows,
  hireDate: e.hireDate, terminationDate: e.terminationDate,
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

export type RunResult = { created: { name: string; period: string; net: number }[]; skipped: { name: string; reason: string }[] };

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
  const existing = new Set((await ctx.db.payslip.findMany({ where: { period: { startsWith: ym } }, select: { employeeId: true, period: true } })).map((p) => `${p.employeeId}|${p.period}`));
  const out: RunResult = { created: [], skipped: [] };
  for (const e of employees) {
    const p = payProfile(e);
    if (!p.salaryAmount) { out.skipped.push({ name: e.name, reason: "sin salario en la ficha" }); continue; }
    if (p.paymentFrequency === "PER_DELIVERY") { out.skipped.push({ name: e.name, reason: "se le paga por cuenta de cobro" }); continue; }
    const pays = monthPayments(p, params, ym);
    const spans = partDays(p, ym, pays.length);
    const mc = monthCost(p, params, ym);
    // El bono es mensual: no se prorratea por quincena sino por los días del mes, y va en el último pago con días trabajados
    const monthF = daysHiredIn(p, ym) / 30;
    const bonusPart = spans.map((sp) => sp.days > 0).lastIndexOf(true);
    const bonusOf = (pm: (typeof pays)[number]) => pm.lines.filter((l) => l.label.startsWith("Bono")).reduce((a, l) => a + l.amount, 0);
    const monthBonus = pays.reduce((a, pm) => a + bonusOf(pm), 0);
    for (const [i, pm] of pays.entries()) {
      const period = `${ym}${pm.suffix}`;
      if (existing.has(`${e.id}|${period}`)) { out.skipped.push({ name: e.name, reason: `ya tiene desprendible de ${period}` }); continue; }
      const f = spans[i].days / spans[i].full;
      if (f <= 0) continue;
      const bonus = i === bonusPart ? Math.round(monthBonus * monthF) : 0;
      const gross = Math.round((pm.gross - bonusOf(pm)) * f) + bonus;
      const deductions = Math.round(pm.deductions * f);
      const ss = (...labels: string[]) => {
        const parts = mc?.socialSecurity.filter((x) => labels.includes(x.label)) ?? [];
        return parts.length ? Math.round((parts.reduce((a, x) => a + x.amount, 0) * f) / pays.length) : null;
      };
      const isEmployee = mc?.kind !== "contractor";
      await createPayslip(ctx, {
        employeeId: e.id, period, grossAmount: gross, deductions,
        paymentDueDate: pm.due ? new Date(`${pm.due}T00:00:00.000Z`) : null,
        epsAmount: isEmployee ? ss("Salud") : null, pensionAmount: isEmployee ? ss("Pensión", "Fondo de solidaridad") : null, arlAmount: isEmployee ? ss("ARL") : null,
      });
      out.created.push({ name: e.name, period, net: gross - deductions });
    }
  }
  return out;
}
