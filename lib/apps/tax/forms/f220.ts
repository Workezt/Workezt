import type { ExecContext } from "@/lib/core/context";
import { n } from "./common";

/**
 * Formulario 220 — certificado de ingresos y retenciones por rentas de trabajo y de pensiones, por colaborador y año,
 * con lo que se le pagó en los desprendibles publicados de ese año (Talento humano → Nómina). Los mismos valores
 * alimentan el formato 2276 de exógena.
 *
 * Clasificación de las líneas del desprendible (por su nombre):
 *  - salarios: salario, horas extra, recargos, incapacidades, licencias pagadas, auxilio de transporte (verificar si el
 *    auxilio va en «salarios» o en «otros pagos» según las instrucciones del formulario del año)
 *  - prestaciones: prima de servicios y vacaciones · cesantías e intereses: lo pagado directo a la persona
 *  - otros pagos: bonos y demás pagos no salariales
 *  - aportes obligatorios: salud (4 %) y pensión (4 %) + fondo de solidaridad
 *  - retención en la fuente: la descontada por la nómina (procedimiento 1)
 */

export type Income220 = {
  salaries: number; benefits: number; severance: number; otherPayments: number; gross: number;
  health: number; pension: number; voluntary: number; afc: number; withholding: number;
  slips: number;
};

const ZERO = (): Income220 => ({ salaries: 0, benefits: 0, severance: 0, otherPayments: 0, gross: 0, health: 0, pension: 0, voluntary: 0, afc: 0, withholding: 0, slips: 0 });

type SlipLine = { label: string; amount: number; kind: "earning" | "deduction" };
type Slip = { grossAmount: unknown; epsAmount: unknown; pensionAmount: unknown; withholdingAmount: unknown; lines: unknown };

/** Suma los desprendibles de una persona en las casillas del 220. */
export function income220(slips: Slip[]): Income220 {
  const t = ZERO();
  for (const s of slips) {
    t.slips++;
    const lines = (Array.isArray(s.lines) ? s.lines : []) as SlipLine[];
    const earnings = lines.filter((l) => l.kind === "earning");
    if (!earnings.length) t.salaries += n(s.grossAmount);
    for (const l of earnings) {
      const label = String(l.label).toLowerCase();
      if (/cesant/.test(label)) t.severance += n(l.amount);
      else if (/prima|vacacion/.test(label)) t.benefits += n(l.amount);
      else if (/^bono|bonificaci/.test(label)) t.otherPayments += n(l.amount);
      else t.salaries += n(l.amount);
    }
    const deductions = lines.filter((l) => l.kind === "deduction");
    const sum = (re: RegExp) => deductions.filter((l) => re.test(String(l.label))).reduce((a, l) => a + n(l.amount), 0);
    const health = sum(/^Salud/i), pension = sum(/^Pensi[oó]n|^Fondo de solidaridad/i);
    t.health += health || n(s.epsAmount);
    t.pension += pension || n(s.pensionAmount);
    t.voluntary += sum(/voluntari/i);
    t.afc += sum(/\bAFC\b|\bAVC\b/i);
    t.withholding += s.withholdingAmount != null ? n(s.withholdingAmount) : sum(/^Retenci[oó]n en la fuente/i);
  }
  t.gross = t.salaries + t.benefits + t.severance + t.otherPayments;
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Math.round(v)])) as Income220;
}

/** Certificados 220 del año: uno por persona con desprendibles publicados. */
export async function certificates220(ctx: ExecContext, year: number, employeeId?: string) {
  const slips = await ctx.db.payslip.findMany({
    where: { period: { startsWith: String(year) }, status: "PUBLISHED", ...(employeeId ? { employeeId } : {}) },
    select: { employeeId: true, period: true, grossAmount: true, epsAmount: true, pensionAmount: true, withholdingAmount: true, lines: true },
  });
  const ids = [...new Set(slips.map((s) => s.employeeId))];
  const employees = await ctx.db.employee.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, documentType: true, documentNumber: true, contractType: true, city: true, privateAddress: true } });
  const drafts = await ctx.db.payslip.count({ where: { period: { startsWith: String(year) }, status: "DRAFT", ...(employeeId ? { employeeId } : {}) } });
  return {
    drafts,
    rows: employees.map((e) => ({ employee: e, income: income220(slips.filter((s) => s.employeeId === e.id)) })).sort((a, b) => a.employee.name.localeCompare(b.employee.name)),
  };
}
