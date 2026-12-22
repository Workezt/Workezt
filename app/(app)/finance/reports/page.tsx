import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { myEmployee } from "@/lib/apps/hr";
import { expenseFormOptions, expenseSettings, REPORT_STATUS } from "@/lib/apps/expense-reports";
import { createReportAction, saveSettingsAction } from "./actions";
import { StatusBadge } from "./ui";
import { csvHref, csvNum, day, MoneyInput } from "../shared";

export const metadata = { title: "Legalizaciones · Finanzas" };

export default async function Reports({ searchParams }: { searchParams: Promise<{ status?: string; employee?: string }> }) {
  const ctx = await requireModule("finance", "finance.read");
  const { status, employee } = await searchParams;
  const st = status && status in REPORT_STATUS ? status : undefined;
  const [reports, opts, cfg, me, advances] = await Promise.all([
    ctx.db.expenseReport.findMany({ where: { ...(st ? { status: st } : {}), ...(employee ? { employeeId: employee } : {}) }, orderBy: { createdAt: "desc" }, take: 300 }),
    expenseFormOptions(ctx),
    expenseSettings(ctx),
    myEmployee(ctx),
    ctx.db.employeeAdvance.findMany({ where: { status: "paid" }, select: { id: true, number: true, employeeId: true, purpose: true }, orderBy: { createdAt: "desc" } }),
  ]);
  const cur = ctx.org.currency;
  const canWrite = ctx.can("finance.write");
  // «Ocultar costos»: no ve los valores de otras personas (sí los suyos)
  const hideCost = ctx.restricted("deny:costs");
  const show = (employeeId: string) => !hideCost || employeeId === me?.id;
  const empName = new Map(opts.employees.map((e) => [e.id, e.name]));
  const counts = await ctx.db.expenseReport.groupBy({ by: ["status"], _count: true });
  const csv = csvHref([
    ["Número", "Colaborador", "Nombre", "Estado", "Enviada", ...(hideCost ? [] : ["Total", "IVA", "Cubierto con anticipo", "Saldo"])],
    ...reports.map((r) => [r.number, empName.get(r.employeeId) ?? "", r.title, REPORT_STATUS[r.status]?.label ?? r.status, r.submittedAt?.toISOString().slice(0, 10) ?? "",
      ...(hideCost ? [] : [csvNum(Number(r.total)), csvNum(Number(r.taxTotal)), csvNum(Number(r.advanceApplied)), csvNum(Number(r.balance))])]),
  ]);
  const tab = (k?: string) => `/finance/reports${k ? `?status=${k}` : ""}`;

  return (
    <>
      <PageHeader title="Legalizaciones de gastos" subtitle="Lo que gastan los colaboradores de su bolsillo o de un anticipo. Al aprobarse, los gastos pasan a Finanzas y Contabilidad."
        crumbs={[{ label: "Finanzas", href: "/finance" }]}
        actions={<div className="flex gap-2"><Link href="/finance/reports/advances" className={btn.secondary}>Anticipos</Link>{reports.length > 0 && <a href={csv} download="legalizaciones.csv" className={btn.secondary}>Exportar (CSV)</a>}</div>} />

      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        <Link href={tab()} className={!st ? btn.primary : btn.small}>Todas</Link>
        {Object.entries(REPORT_STATUS).map(([k, v]) => (
          <Link key={k} href={tab(k)} className={st === k ? btn.primary : btn.small}>{v.label}{counts.find((c) => c.status === k)?._count ? ` (${counts.find((c) => c.status === k)!._count})` : ""}</Link>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Legalizaciones" padded={false} className="lg:col-span-2">
          <Table head={["Número", "Colaborador", "Nombre", "Estado", "Total", "Saldo"]} right={[4, 5]} empty={reports.length === 0 && "Aún no hay legalizaciones"}>
            {reports.map((r) => (
              <tr key={r.id}>
                <td className={`${td} whitespace-nowrap`}><Link href={`/finance/reports/${r.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{r.number}</Link><p className="text-xs text-slate-400">{day(r.createdAt)}</p></td>
                <td className={td}>{empName.get(r.employeeId) ?? "—"}</td>
                <td className={td}>{r.title}{r.advanceId && <p className="text-xs text-slate-400">Con anticipo</p>}</td>
                <td className={td}><StatusBadge map={REPORT_STATUS} status={r.status} /></td>
                <td className={`${td} text-right font-mono tabular-nums`}>{show(r.employeeId) ? money(r.total, cur) : "•••"}</td>
                <td className={`${td} text-right font-mono tabular-nums`}>
                  {!show(r.employeeId) ? "•••" : r.status === "approved" ? (
                    <span className={Number(r.balance) > 0 ? "text-amber-700" : "text-sky-700"}>{money(Math.abs(Number(r.balance)), cur)}<span className="block text-xs">{Number(r.balance) > 0 ? "por pagarle" : "por devolver"}</span></span>
                  ) : "—"}
                </td>
              </tr>
            ))}
          </Table>
        </Card>

        <div className="space-y-6">
          {canWrite && (
            <Card title="Nueva legalización">
              <ActionForm action={createReportAction} className="space-y-3">
                <Field label="Colaborador *">
                  <select name="employeeId" required defaultValue="" className={input}>
                    <option value="" disabled>Elige</option>
                    {opts.employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                  </select>
                </Field>
                <Field label="Nombre *"><input name="title" required className={input} placeholder="Ej. Viaje a Medellín, marzo" /></Field>
                <Field label="Contra un anticipo" hint="Opcional: solo anticipos girados y abiertos del mismo colaborador">
                  <select name="advanceId" defaultValue="" className={input}>
                    <option value="">Sin anticipo</option>
                    {advances.map((a) => <option key={a.id} value={a.id}>{a.number} · {empName.get(a.employeeId)} · {a.purpose}</option>)}
                  </select>
                </Field>
                <p className="text-xs text-slate-400">Los colaboradores también pueden crearlas desde su portal (Mis gastos).</p>
                <SubmitButton className={btn.primary}>Crear y agregar gastos</SubmitButton>
              </ActionForm>
            </Card>
          )}
          {canWrite && (
            <Card title="Soportes">
              <ActionForm action={saveSettingsAction} className="space-y-3">
                <Field label="Pedir soporte desde" hint="Gastos por encima de este valor deben llevar foto o PDF de la factura. 0 = todos."><MoneyInput name="receiptMin" defaultValue={cfg.receiptMin} /></Field>
                <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
