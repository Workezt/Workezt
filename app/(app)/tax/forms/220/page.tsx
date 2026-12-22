import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, input, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { certificates220 } from "@/lib/apps/tax/forms/f220";
import { formsConfig } from "@/lib/apps/tax/forms/settings";
import { isEmployment } from "@/lib/apps/payroll";
import { DraftBanner } from "../_ui/draft-view";
import { employeeWhAction, payrollWithholdingAction } from "../actions";

export const metadata = { title: "Certificados de ingresos y retenciones (220)" };

export default async function Form220({ searchParams }: PageProps<"/tax/forms/220">) {
  const ctx = await requireModule("tax", "tax.read");
  if (!ctx.can("hr.payroll.read")) return <p className="text-sm text-slate-500">Los certificados 220 muestran salarios: necesitas el permiso de ver nómina (Talento humano).</p>;
  const sp = await searchParams;
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : new Date().getFullYear() - 1;
  const [{ rows, drafts }, cfg, employees] = await Promise.all([
    certificates220(ctx, year), formsConfig(ctx),
    ctx.db.employee.findMany({ where: { status: { not: "TERMINATED" } }, select: { id: true, name: true, contractType: true }, orderBy: { name: "asc" } }),
  ]);
  const canPay = ctx.can("hr.payroll.write");
  return (
    <>
      <PageHeader title={`Certificados 220 · año gravable ${year}`} subtitle="Certificado de ingresos y retenciones por rentas de trabajo y de pensiones, con lo pagado en los desprendibles publicados del año."
        crumbs={[{ label: "Impuestos", href: "/tax" }, { label: "Formularios", href: "/tax/forms" }, { label: "220" }]}
        actions={<><Link href={`/tax/forms/220?year=${year - 1}`} className={btn.secondary}>← {year - 1}</Link><Link href={`/tax/forms/220?year=${year + 1}`} className={btn.secondary}>{year + 1} →</Link>{rows.length > 0 && <a href={`/print/tax/220?year=${year}`} target="_blank" className={btn.primary}>Imprimir todos</a>}</>} />
      <DraftBanner />
      {drafts > 0 && <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Hay {drafts} desprendibles del año en borrador: no se incluyen hasta publicarlos en Talento humano → Nómina.</p>}
      <Card title="Colaboradores" padded={false}>
        <Table head={["Colaborador", "Salarios (36)", "Prestaciones (42)", "Cesantías e intereses (47)", "Otros pagos (46)", "Total ingresos (52)", "Salud (53)", "Pensión (54)", "Retención (60)", ""]} right={[1, 2, 3, 4, 5, 6, 7, 8]} empty={rows.length === 0 ? "No hay desprendibles publicados en el año" : undefined}>
          {rows.map(({ employee: e, income: i }) => (
            <tr key={e.id}>
              <td className={td}>{e.name}<p className="text-xs text-slate-400">{e.documentType} {e.documentNumber || "sin documento"}{!isEmployment(e.contractType) ? " · contratista: no lleva 220" : ""}</p></td>
              {[i.salaries, i.benefits, i.severance, i.otherPayments, i.gross, i.health, i.pension, i.withholding].map((v, k) => <td key={k} className={`${td} text-right tabular-nums`}>{money(v)}</td>)}
              <td className={td}><a href={`/print/tax/220?year=${year}&employee=${e.id}`} target="_blank" className="text-xs text-sky-700 underline">Certificado</a></td>
            </tr>
          ))}
        </Table>
      </Card>
      <Card title="Retención en la fuente por salarios en la nómina" className="mt-6">
        <p className="mb-3 text-sm text-slate-600">
          Procedimiento 1 (arts. 383, 385, 387 y 388 E.T.): sobre todos los pagos laborales del mes (incluido el auxilio de transporte) se restan los aportes obligatorios, las deducciones soportadas (dependientes 10 % hasta 32 UVT, intereses de vivienda hasta 100 UVT, medicina prepagada hasta 16 UVT), los aportes voluntarios y el 25 % exento (máximo 790 UVT al año), todo con el límite del 40 %. En retención no aplican el tope de 1.340 UVT ni los 72 UVT por dependiente (Oficios DIAN 3966 y 11080 de 2023).
          Está <b>{cfg.payrollWithholding ? "encendida" : "apagada"}</b>: {cfg.payrollWithholding ? "la liquidación de nómina descuenta la retención en el último pago del mes." : "la nómina no cambia. Al encenderla, solo las próximas liquidaciones la calculan."}
        </p>
        {canPay && (
          <ActionForm action={payrollWithholdingAction} className="mb-4">
            <input type="hidden" name="enabled" value={cfg.payrollWithholding ? "0" : "1"} />
            <SubmitButton className={cfg.payrollWithholding ? btn.secondary : btn.primary}>{cfg.payrollWithholding ? "Apagar el cálculo en nómina" : "Calcular retención en la fuente en nómina"}</SubmitButton>
          </ActionForm>
        )}
        <Table head={["Colaborador", "Dependientes", "Intereses de vivienda (mes)", "Medicina prepagada (mes)", "Aportes voluntarios / AFC (mes)", ""]}>
          {employees.filter((e) => isEmployment(e.contractType) && e.contractType !== "APPRENTICESHIP").map((e) => {
            const w = cfg.employees[e.id] ?? { dependent: false, housing: 0, prepaid: 0, voluntary: 0 };
            return canPay ? (
              <tr key={e.id}>
                <td className={td} colSpan={6}>
                  <ActionForm action={employeeWhAction} className="flex flex-wrap items-center gap-2">
                    <input type="hidden" name="employeeId" value={e.id} />
                    <span className="w-48 text-sm">{e.name}</span>
                    <label className="flex items-center gap-1 text-xs"><input type="checkbox" name="dependent" defaultChecked={w.dependent} />Con dependientes</label>
                    <input name="housing" defaultValue={w.housing || ""} placeholder="Vivienda" aria-label="Intereses de vivienda del mes" className={`${input} w-32`} />
                    <input name="prepaid" defaultValue={w.prepaid || ""} placeholder="Prepagada" aria-label="Medicina prepagada del mes" className={`${input} w-32`} />
                    <input name="voluntary" defaultValue={w.voluntary || ""} placeholder="Voluntarios" aria-label="Aportes voluntarios del mes" className={`${input} w-32`} />
                    <SubmitButton className={btn.small}>Guardar</SubmitButton>
                  </ActionForm>
                </td>
              </tr>
            ) : (
              <tr key={e.id}><td className={td}>{e.name}</td><td className={td}>{w.dependent ? "Sí" : "No"}</td><td className={td}>{money(w.housing)}</td><td className={td}>{money(w.prepaid)}</td><td className={td}>{money(w.voluntary)}</td><td className={td} /></tr>
            );
          })}
        </Table>
        <p className="mt-2 text-xs text-slate-400">Pide a cada persona los certificados que soportan estas deducciones (art. 387 E.T.). El reparto mensual del límite de 790 UVT (790/12) es una práctica de Workezt: la DIAN solo dice que el límite es anual por trabajador.</p>
      </Card>
    </>
  );
}
