import NextLink from "next/link";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { SALARY_PERIOD } from "@/lib/ui/hr-labels";
import { legalPayroll, localToday, monthCost, monthlyCost, payrollParams } from "@/lib/apps/payroll";
import { payProfile } from "@/lib/apps/payroll-run";
import { discardDraftsAction, publishPayslipsAction, runPayrollAction, savePayrollParams, savePayslip } from "../actions";
import { dday, Kpi, Select } from "../_ui";
import { PayrollTabs } from "./_tabs";
import { SalarySimulator } from "./_simulator";

export const metadata = { title: "Nómina" };

export default async function Payroll({ searchParams }: PageProps<"/hr/payroll">) {
  const ctx = await requireModule("hr", "hr.payroll.read");
  const hide = ctx.restricted("deny:costs");
  const sp = await searchParams;
  const period = String(sp.period ?? "");
  const [employees, slips, periods, pendingCerts] = await Promise.all([
    ctx.db.employee.findMany({ where: { status: { not: "TERMINATED" } }, orderBy: { name: "asc" }, include: { department: { select: { name: true } } } }),
    ctx.db.payslip.findMany({ where: period ? { period } : {}, include: { employee: { select: { id: true, name: true } } }, orderBy: [{ period: "desc" }, { createdAt: "desc" }], take: 300 }),
    ctx.db.payslip.groupBy({ by: ["period"], _sum: { netAmount: true }, _count: { _all: true }, orderBy: { period: "desc" }, take: 12 }),
    ctx.db.certificateRequest.count({ where: { status: "PENDING" } }),
  ]);
  const drafts = await ctx.db.payslip.groupBy({ by: ["period"], where: { status: "DRAFT" }, _count: { _all: true }, _sum: { netAmount: true }, orderBy: { period: "asc" } });
  const draftMonths = [...new Map(drafts.map((d) => [d.period.slice(0, 7), 0])).keys()].map((m) => ({
    month: m, count: drafts.filter((d) => d.period.startsWith(m)).reduce((a, d) => a + d._count._all, 0), net: drafts.filter((d) => d.period.startsWith(m)).reduce((a, d) => a + Number(d._sum.netAmount ?? 0), 0),
  }));
  const params = payrollParams(ctx.org.settings);
  const legal = legalPayroll(params.year);
  const ym = localToday().slice(0, 7);
  const costs = new Map(employees.map((e) => [e.id, monthlyCost(payProfile(e), params)]));
  const totalCost = [...costs.values()].reduce((a, c) => a + (c?.company ?? 0), 0);
  const monthTotal = employees.reduce((a, e) => a + (monthCost(payProfile(e), params, ym)?.cost ?? 0), 0);
  const canWrite = ctx.can("hr.payroll.write");
  const thisMonth = periods.filter((p) => p.period.startsWith(ym));
  const next = slips.filter((s) => !s.isPaid && s.paymentDueDate).sort((a, b) => a.paymentDueDate!.getTime() - b.paymentDueDate!.getTime())[0];
  return (
    <>
      <PageHeader title="Nómina" subtitle="Cuánto cuesta cada persona, la liquidación del mes y los desprendibles de pago." />
      <PayrollTabs active="/hr/payroll" pendingCerts={pendingCerts} />
      {draftMonths.map((d) => (
        <div key={d.month} className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span><strong>{d.count} desprendible{d.count === 1 ? "" : "s"} de {d.month} en borrador</strong>{hide ? "" : ` · neto ${money(d.net)}`}. Nadie los ve todavía: revísalos y publícalos.</span>
          {canWrite && <span className="flex gap-2">
            <ActionForm action={discardDraftsAction}><input type="hidden" name="month" value={d.month} /><SubmitButton className={btn.small}>Descartar y volver a liquidar</SubmitButton></ActionForm>
            <ActionForm action={publishPayslipsAction}><input type="hidden" name="month" value={d.month} /><SubmitButton className={btn.primary}>Publicar {d.count}</SubmitButton></ActionForm>
          </span>}
        </div>
      ))}
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Colaboradores activos" value={employees.length} hint={`${employees.filter((e) => e.salaryAmount == null).length} sin salario registrado`} />
        <Kpi label="Costo total empresa" value={hide ? "—" : money(totalCost)} hint={hide ? undefined : `Al mes, con seguridad social y prestaciones · este mes ${money(monthTotal)}`} />
        <Kpi label="Desprendibles publicados" value={thisMonth.reduce((s, p) => s + p._count._all, 0)} hint="Este mes" />
        <Kpi label="Próximo pago" value={next ? dday(next.paymentDueDate) : "—"} hint={next ? `${next.employee.name} · ${next.period}` : "Sin pagos programados"} />
      </div>
      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Card title="Desprendibles" padded={false} actions={
            <form className="flex gap-2"><Select name="period" defaultValue={period} empty="Todos los periodos" options={periods.map((p) => ({ value: p.period, label: `${p.period} · ${p._count._all}` }))} className="py-1 text-xs" /><button className={btn.small}>Ver</button></form>
          }>
            <Table head={["Periodo", "Colaborador", "Devengado", "Deducciones", "Neto", "Pago"]} empty={slips.length === 0}>
              {slips.map((p) => (
                <tr key={p.id}>
                  <td className={td}><NextLink href={`/hr/payroll/${p.id}`} className="font-medium hover:underline">{p.period}</NextLink></td>
                  <td className={td}>{p.employee.name}</td>
                  <td className={`${td} tabular-nums`}>{hide ? "—" : money(p.grossAmount)}</td>
                  <td className={`${td} tabular-nums`}>{hide ? "—" : money(p.deductions)}</td>
                  <td className={`${td} font-medium tabular-nums`}>{hide ? "—" : money(p.netAmount)}</td>
                  <td className={td}>{p.status === "DRAFT" ? <Badge tone="slate">Borrador</Badge> : p.isPaid ? <Badge tone="emerald">Pagado</Badge> : <Badge tone="amber">{p.paymentDueDate ? dday(p.paymentDueDate) : "Por pagar"}</Badge>}</td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card title="Costo por colaborador" padded={false}>
            <Table head={["Colaborador", "Departamento", "Salario base", "Periodicidad", "Costo empresa al mes"]} empty={employees.length === 0}>
              {employees.map((e) => {
                const c = costs.get(e.id);
                return (
                  <tr key={e.id}>
                    <td className={td}><NextLink href={`/hr/employees/${e.id}?tab=nomina`} className="hover:underline">{e.name}</NextLink></td>
                    <td className={td}>{e.department?.name ?? "—"}</td>
                    <td className={`${td} tabular-nums`}>{hide || e.salaryAmount == null ? "—" : money(e.salaryAmount)}</td>
                    <td className={td}>{SALARY_PERIOD[e.salaryPeriod]}</td>
                    <td className={`${td} tabular-nums`}>{hide || !c ? "—" : money(c.company)}</td>
                  </tr>
                );
              })}
            </Table>
          </Card>
        </div>
        <div className="space-y-6">
        {canWrite && (
          <Card title="Liquidar la nómina del mes">
            <ActionForm action={runPayrollAction} className="space-y-3">
              <p className="text-xs text-slate-500">
                Genera el desprendible de cada pago (mensual o por quincenas) de cada persona activa, calculado desde su ficha:
                salario, auxilio de transporte, bono, horas extra, incapacidades y licencias no remuneradas aprobadas, y los descuentos
                de salud y pensión, proporcional a los días trabajados. Quedan en borrador hasta que los publiques; no toca los que ya existan.
              </p>
              <Field label="Mes"><input type="month" name="month" required defaultValue={ym} className={input} /></Field>
              <SubmitButton className={btn.primary}>Liquidar</SubmitButton>
            </ActionForm>
          </Card>
        )}
        {!hide && (
          <Card title="Simulador de salario">
            <SalarySimulator params={params} />
          </Card>
        )}
        <Card title={`Parámetros de nómina ${params.year}`}>
          <ActionForm action={savePayrollParams} className="space-y-3 text-sm">
            <input type="hidden" name="year" value={params.year} />
            <div className="grid grid-cols-2 gap-3">
              <Field label="Salario mínimo"><input name="minimumWage" inputMode="numeric" defaultValue={params.minimumWage} disabled={!canWrite} className={input} /></Field>
              <Field label="Auxilio de transporte"><input name="transportAllowance" inputMode="numeric" defaultValue={params.transportAllowance} disabled={!canWrite} className={input} /></Field>
            </div>
            <p className="text-xs text-slate-500">
              {params.manual ? `Valor manual. El legal es ${money(legal.minimumWage)} + ${money(legal.transportAllowance)} (${legal.source}).` : `Tomado de la ley: ${legal.source}.`}
              {!params.manual && legal.outdated && <strong className="text-amber-700"> Aún no está cargado el decreto de {params.year}; se usa el último vigente.</strong>}
            </p>
            {canWrite && (
              <label className="flex items-start gap-2 text-xs">
                <input type="checkbox" name="manual" defaultChecked={params.manual} className="mt-0.5" />
                Usar los valores escritos arriba (solo si cambió la ley y aún no está actualizada aquí)
              </label>
            )}
            <label className="flex items-start gap-2 text-xs">
              <input type="checkbox" name="exempt" defaultChecked={params.exempt} disabled={!canWrite} className="mt-0.5" />
              La empresa está exonerada de salud (8.5%), SENA e ICBF para salarios menores a 10 salarios mínimos (art. 114-1 del Estatuto Tributario)
            </label>
            {canWrite && <SubmitButton className={btn.secondary}>Guardar parámetros</SubmitButton>}
          </ActionForm>
        </Card>
        {canWrite && (
          <Card title="Publicar desprendible a mano">
            <ActionForm action={savePayslip} className="space-y-3">
              <Field label="Colaborador *"><Select name="employeeId" required empty="Selecciona…" options={employees.map((e) => ({ value: e.id, label: e.name }))} /></Field>
              <Field label="Periodo *" hint="Ej. 2026-10 o 2026-10 Q1"><input name="period" required defaultValue={ym} className={input} /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Devengado *"><input name="grossAmount" required inputMode="numeric" className={input} /></Field>
                <Field label="Deducciones *"><input name="deductions" required inputMode="numeric" defaultValue="0" className={input} /></Field>
              </div>
              <Field label="Fecha de pago"><input type="date" name="paymentDueDate" className={input} /></Field>
              <p className="pt-1 text-xs font-medium text-slate-600">Lo que se le descontó a la persona (opcional; no los aportes de la empresa)</p>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Salud (4%)"><input name="epsAmount" inputMode="numeric" className={input} /></Field>
                <Field label="Pensión (4% + solidaridad)"><input name="pensionAmount" inputMode="numeric" className={input} /></Field>
              </div>
              <Field label="Archivo del desprendible" hint="PDF (opcional)"><input type="file" name="file" accept="application/pdf,image/*" className="text-sm" /></Field>
              <SubmitButton className={btn.primary}>Publicar</SubmitButton>
            </ActionForm>
          </Card>
        )}
        </div>
      </div>
    </>
  );
}
