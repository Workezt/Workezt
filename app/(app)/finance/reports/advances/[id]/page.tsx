import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { canDecide } from "@/lib/core/approvals";
import { myEmployee } from "@/lib/apps/hr";
import { localDay } from "@/lib/apps/finance";
import { ADVANCE_STATUS, advanceBalances, expenseFormOptions, REPORT_STATUS } from "@/lib/apps/expense-reports";
import { cancelAdvanceAction, decideAction, payAdvanceAction } from "../../actions";
import { DecisionForm, StatusBadge } from "../../ui";
import { day, RowAction } from "../../../shared";

export const metadata = { title: "Anticipo · Finanzas" };

export default async function AdvanceDetail({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("finance", "finance.read");
  const { id } = await params;
  const a = await ctx.db.employeeAdvance.findUnique({ where: { id } });
  if (!a) notFound();
  const [emp, opts, me, reports, pending, entry, open] = await Promise.all([
    ctx.db.employee.findUnique({ where: { id: a.employeeId }, select: { name: true } }),
    expenseFormOptions(ctx),
    myEmployee(ctx),
    ctx.db.expenseReport.findMany({ where: { advanceId: a.id }, orderBy: { createdAt: "asc" } }),
    ctx.db.approval.findFirst({ where: { entityType: "employee_advance", entityId: a.id, status: "PENDING" } }),
    ctx.db.journalEntry.findFirst({ where: { sourceType: "employee_advance", sourceId: a.id }, select: { id: true, number: true } }),
    advanceBalances(ctx.db, [a.id]),
  ]);
  const cur = ctx.org.currency;
  const canWrite = ctx.can("finance.write");
  const hideCost = ctx.restricted("deny:costs") && a.employeeId !== me?.id;
  const m = (v: unknown) => (hideCost ? "•••" : money(Number(v), cur));
  const journal = opts.journals.find((j) => j.id === a.journalId);

  return (
    <>
      <PageHeader title={`Anticipo ${a.number}`} subtitle={`${emp?.name ?? "—"} · ${a.purpose}`}
        crumbs={[{ label: "Finanzas", href: "/finance" }, { label: "Anticipos", href: "/finance/reports/advances" }]}
        actions={<div className="flex items-center gap-2"><StatusBadge map={ADVANCE_STATUS} status={a.status} />{canWrite && (a.status === "requested" || a.status === "approved") && <RowAction action={cancelAdvanceAction} fields={{ id: a.id }} label="Anular" tone="danger" />}</div>} />
      {a.status === "rejected" && a.rejectReason && <p className="mb-4 rounded-lg bg-rose-50 px-4 py-2 text-sm text-rose-700">Rechazado: {a.rejectReason}</p>}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Detalle">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
              <div><dt className="text-xs text-slate-500">Valor</dt><dd className="font-mono tabular-nums">{m(a.amount)}</dd></div>
              <div><dt className="text-xs text-slate-500">Saldo abierto</dt><dd className="font-mono tabular-nums">{a.status === "paid" ? m(open.get(a.id) ?? 0) : "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Pedido el</dt><dd>{day(a.requestedOn)}</dd></div>
              <div><dt className="text-xs text-slate-500">Girado</dt><dd>{a.paidOn ? `${day(a.paidOn)} · ${journal?.name ?? "Banco"}` : "—"}</dd></div>
              <div><dt className="text-xs text-slate-500">Contabilidad</dt><dd>{entry ? <Link href={`/accounting/entries/${entry.id}`} className="text-[var(--ork-violet)] hover:underline">Asiento {entry.number}</Link> : "—"}</dd></div>
            </dl>
          </Card>
          <Card title="Legalizaciones" padded={false}>
            <Table head={["Número", "Nombre", "Estado", "Total"]} right={[3]} empty={reports.length === 0 && "Aún no se ha legalizado"}>
              {reports.map((r) => (
                <tr key={r.id}>
                  <td className={td}><Link href={`/finance/reports/${r.id}`} className="text-[var(--ork-violet)] hover:underline">{r.number}</Link></td>
                  <td className={td}>{r.title}</td>
                  <td className={td}><StatusBadge map={REPORT_STATUS} status={r.status} /></td>
                  <td className={`${td} text-right font-mono tabular-nums`}>{m(r.total)}</td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>
        <div className="space-y-6">
          {a.status === "requested" && pending && canDecide(ctx, pending.requiredRoleKey) && <Card title="Decidir"><DecisionForm action={decideAction} entityType="employee_advance" id={a.id} /></Card>}
          {a.status === "approved" && canWrite && (
            <Card title="Girar anticipo">
              <ActionForm action={payAdvanceAction} className="space-y-3">
                <input type="hidden" name="id" value={a.id} />
                <Field label="Desde">
                  <select name="journalId" defaultValue="" className={input}>
                    <option value="">Banco principal</option>
                    {opts.journals.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
                  </select>
                </Field>
                <Field label="Fecha"><input type="date" name="paidOn" defaultValue={localDay()} className={input} /></Field>
                <p className="text-xs text-slate-400">Queda contabilizado: débito a anticipos a trabajadores (1330) y crédito al banco.</p>
                <SubmitButton className={btn.primary}>Girar</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
