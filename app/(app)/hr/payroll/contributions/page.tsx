import { requireModule } from "@/lib/core/context";
import { Card, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { PayrollTabs } from "../_tabs";
import { localToday, monthlyCost, monthCost, payrollParams } from "@/lib/apps/payroll";
import { payProfile } from "@/lib/apps/payroll-run";

export const metadata = { title: "Aportes de nómina" };

/** Aportes legales de nómina (EPS, ARL, pensión) por periodo. Solo suma lo cargado: no inventa desgloses. */
export default async function Contributions() {
  const ctx = await requireModule("hr", "hr.payroll.read");
  const hide = ctx.restricted("deny:costs");
  const rows = await ctx.db.payslip.groupBy({
    by: ["period"], _sum: { grossAmount: true, deductions: true, netAmount: true, epsAmount: true, arlAmount: true, pensionAmount: true },
    _count: { _all: true, epsAmount: true }, orderBy: { period: "desc" }, take: 24,
  });
  const m = (v: unknown) => (hide ? "—" : money(v));
  // Planilla PILA del mes, por fondo, desde las fichas (proporcional a los días; cada fondo redondeado al siguiente $100)
  const ym = localToday().slice(0, 7);
  const params = payrollParams(ctx.org.settings, Number(ym.slice(0, 4)));
  // Incluye a quien se retiró este mes: sus días trabajados también van en la planilla
  const staff = await ctx.db.employee.findMany({ where: { salaryAmount: { not: null }, OR: [{ status: { not: "TERMINATED" } }, { terminationDate: { gte: new Date(`${ym}-01T00:00:00.000Z`) } }] } });
  const funds = new Map<string, number>();
  let people = 0;
  for (const e of staff) {
    const mc = monthCost(payProfile(e), params, ym);
    if (!mc || !mc.socialSecurity.length) continue;
    people++;
    for (const f of monthlyCost(payProfile(e), params)!.socialSecurity) funds.set(f.label, (funds.get(f.label) ?? 0) + Math.ceil((f.amount * mc.days) / 30 / 100) * 100);
  }
  const pilaTotal = [...funds.values()].reduce((a, v) => a + v, 0);
  return (
    <>
      <PageHeader title="Aportes" subtitle="Aportes legales de nómina (EPS, ARL, pensión) por periodo. Lleva estos totales a Contabilidad o Facturación > Proveedores para pagarlos." />
      <PayrollTabs active="/hr/payroll/contributions" />
      {pilaTotal > 0 && (
        <Card title={`Planilla de seguridad social (PILA) de ${ym}`} className="mb-6">
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {[...funds.entries()].map(([label, v]) => (
              <div key={label}><p className="text-xs text-slate-500">{label}</p><p className="text-base font-semibold tabular-nums">{m(v)}</p></div>
            ))}
            <div><p className="text-xs text-slate-500">Total a pagar</p><p className="text-base font-semibold tabular-nums">{m(pilaTotal)}</p></div>
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Estimada desde la ficha de {people} {people === 1 ? "persona" : "personas"}: aportes de la empresa más lo que se le descuenta a cada una, proporcional a los días
            vinculada en el mes. Los contratistas pagan su propia planilla. La fecha límite depende de los últimos dígitos del NIT.
          </p>
        </Card>
      )}
      <Card padded={false}>
        <Table head={["Periodo", "Desprendibles", "Devengado", "EPS", "Pensión", "ARL", "Deducciones totales", "Neto"]} empty={rows.length === 0}>
          {rows.map((r) => (
            <tr key={r.period}>
              <td className={`${td} font-medium`}>{r.period}</td>
              <td className={`${td} tabular-nums`}>{r._count._all}{r._count.epsAmount < r._count._all && <div className="text-xs text-amber-700">{r._count._all - r._count.epsAmount} sin desglose</div>}</td>
              <td className={`${td} tabular-nums`}>{m(r._sum.grossAmount)}</td>
              <td className={`${td} tabular-nums`}>{m(r._sum.epsAmount)}</td>
              <td className={`${td} tabular-nums`}>{m(r._sum.pensionAmount)}</td>
              <td className={`${td} tabular-nums`}>{m(r._sum.arlAmount)}</td>
              <td className={`${td} tabular-nums`}>{m(r._sum.deductions)}</td>
              <td className={`${td} font-medium tabular-nums`}>{m(r._sum.netAmount)}</td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
