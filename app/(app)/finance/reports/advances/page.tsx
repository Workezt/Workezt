import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { myEmployee } from "@/lib/apps/hr";
import { localDay } from "@/lib/apps/finance";
import { ADVANCE_STATUS, advanceBalances, employeeBalances, expenseFormOptions } from "@/lib/apps/expense-reports";
import { requestAdvanceAction } from "../actions";
import { StatusBadge } from "../ui";
import { csvHref, csvNum, day, MoneyInput } from "../../shared";

export const metadata = { title: "Anticipos · Finanzas" };

export default async function Advances({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const ctx = await requireModule("finance", "finance.read");
  const { status } = await searchParams;
  const st = status && status in ADVANCE_STATUS ? status : undefined;
  const [advances, opts, me, balances] = await Promise.all([
    ctx.db.employeeAdvance.findMany({ where: st ? { status: st } : {}, orderBy: { createdAt: "desc" }, take: 300 }),
    expenseFormOptions(ctx),
    myEmployee(ctx),
    employeeBalances(ctx.db),
  ]);
  const open = await advanceBalances(ctx.db, advances.map((a) => a.id));
  const cur = ctx.org.currency;
  const canWrite = ctx.can("finance.write");
  const hideCost = ctx.restricted("deny:costs");
  const show = (employeeId: string) => !hideCost || employeeId === me?.id;
  const empName = new Map(opts.employees.map((e) => [e.id, e.name]));
  const people = [...balances.entries()].filter(([, b]) => b.advances !== 0 || b.owedToEmployee !== 0);
  const csv = csvHref([
    ["Número", "Colaborador", "Para qué", "Fecha", "Estado", ...(hideCost ? [] : ["Valor", "Saldo abierto"])],
    ...advances.map((a) => [a.number, empName.get(a.employeeId) ?? "", a.purpose, a.requestedOn.toISOString().slice(0, 10), ADVANCE_STATUS[a.status]?.label ?? a.status,
      ...(hideCost ? [] : [csvNum(Number(a.amount)), csvNum(open.get(a.id) ?? 0)])]),
  ]);
  const tab = (k?: string) => `/finance/reports/advances${k ? `?status=${k}` : ""}`;

  return (
    <>
      <PageHeader title="Anticipos a colaboradores" subtitle="Plata que se entrega antes del gasto. Se aprueba, se gira desde el banco y se cierra con una legalización."
        crumbs={[{ label: "Finanzas", href: "/finance" }, { label: "Legalizaciones", href: "/finance/reports" }]}
        actions={advances.length > 0 && <a href={csv} download="anticipos.csv" className={btn.secondary}>Exportar (CSV)</a>} />

      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        <Link href={tab()} className={!st ? btn.primary : btn.small}>Todos</Link>
        {Object.entries(ADVANCE_STATUS).map(([k, v]) => <Link key={k} href={tab(k)} className={st === k ? btn.primary : btn.small}>{v.label}</Link>)}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Anticipos" padded={false} className="lg:col-span-2">
          <Table head={["Número", "Colaborador", "Para qué", "Estado", "Valor", "Abierto"]} right={[4, 5]} empty={advances.length === 0 && "Aún no hay anticipos"}>
            {advances.map((a) => (
              <tr key={a.id}>
                <td className={`${td} whitespace-nowrap`}><Link href={`/finance/reports/advances/${a.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{a.number}</Link><p className="text-xs text-slate-400">{day(a.requestedOn)}</p></td>
                <td className={td}>{empName.get(a.employeeId) ?? "—"}</td>
                <td className={td}>{a.purpose}</td>
                <td className={td}><StatusBadge map={ADVANCE_STATUS} status={a.status} /></td>
                <td className={`${td} text-right font-mono tabular-nums`}>{show(a.employeeId) ? money(a.amount, cur) : "•••"}</td>
                <td className={`${td} text-right font-mono tabular-nums`}>{a.status === "paid" ? (show(a.employeeId) ? money(open.get(a.id) ?? 0, cur) : "•••") : "—"}</td>
              </tr>
            ))}
          </Table>
        </Card>

        <div className="space-y-6">
          {!hideCost && (
            <Card title="Saldos por colaborador" padded={false}>
              <Table head={["Colaborador", "Anticipos abiertos", "Le debemos"]} right={[1, 2]} empty={people.length === 0 && "Nadie tiene saldos pendientes"}>
                {people.map(([id, b]) => (
                  <tr key={id}>
                    <td className={td}><Link href={`/finance/reports?employee=${id}`} className="hover:underline">{empName.get(id) ?? "—"}</Link></td>
                    <td className={`${td} text-right font-mono tabular-nums`}>{money(b.advances, cur)}</td>
                    <td className={`${td} text-right font-mono tabular-nums`}>{money(b.owedToEmployee, cur)}</td>
                  </tr>
                ))}
              </Table>
            </Card>
          )}
          {canWrite && (
            <Card title="Nuevo anticipo">
              <ActionForm action={requestAdvanceAction} className="space-y-3">
                <Field label="Colaborador *">
                  <select name="employeeId" required defaultValue="" className={input}>
                    <option value="" disabled>Elige</option>
                    {opts.employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                  </select>
                </Field>
                <Field label="Valor *"><MoneyInput name="amount" required /></Field>
                <Field label="Para qué *"><input name="purpose" required className={input} placeholder="Ej. Viáticos visita a Cali" /></Field>
                <Field label="Fecha"><input type="date" name="requestedOn" defaultValue={localDay()} className={input} /></Field>
                <p className="text-xs text-slate-400">Queda por aprobar. Después de aprobado se gira desde aquí.</p>
                <SubmitButton className={btn.primary}>Pedir anticipo</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
