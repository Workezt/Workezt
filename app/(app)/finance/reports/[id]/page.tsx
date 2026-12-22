import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { fileUrl } from "@/lib/core/files";
import { money } from "@/lib/ui/format";
import { canDecide } from "@/lib/core/approvals";
import { myEmployee } from "@/lib/apps/hr";
import { CATEGORY_LABEL, localDay } from "@/lib/apps/finance";
import { ATT_LINE, expenseFormOptions, expenseSettings, REPORT_STATUS } from "@/lib/apps/expense-reports";
import {
  addLineAction, attachReceiptAction, decideAction, deleteReportAction, removeLineAction, settleReportAction, submitReportAction,
} from "../actions";
import { DecisionForm, LineFields, StatusBadge } from "../ui";
import { day, RowAction } from "../../shared";

export const metadata = { title: "Legalización · Finanzas" };

export default async function ReportDetail({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("finance", "finance.read");
  const { id } = await params;
  const r = await ctx.db.expenseReport.findUnique({ where: { id }, include: { lines: { orderBy: { spentOn: "asc" } } } });
  if (!r) notFound();
  const [emp, opts, cfg, me, files, pending, advance, entries] = await Promise.all([
    ctx.db.employee.findUnique({ where: { id: r.employeeId }, select: { name: true, documentNumber: true } }),
    expenseFormOptions(ctx),
    expenseSettings(ctx),
    myEmployee(ctx),
    ctx.db.fileObject.findMany({ where: { entityType: ATT_LINE, entityId: { in: r.lines.map((l) => l.id) } }, select: { id: true, name: true, entityId: true } }),
    ctx.db.approval.findFirst({ where: { entityType: "expense_report", entityId: r.id, status: "PENDING" } }),
    r.advanceId ? ctx.db.employeeAdvance.findUnique({ where: { id: r.advanceId }, select: { id: true, number: true, amount: true, purpose: true } }) : null,
    ctx.db.journalEntry.findMany({
      where: { OR: [{ sourceId: r.id, sourceType: { in: ["expense_report", "expense_report_payment", "expense_report_refund"] } }, { sourceType: "fin_expense", sourceId: { in: r.lines.map((l) => l.finExpenseId).filter((x): x is string => !!x) } }] },
      select: { id: true, number: true, memo: true, status: true }, orderBy: { number: "asc" },
    }),
  ]);
  const cur = ctx.org.currency;
  const canWrite = ctx.can("finance.write");
  const hideCost = ctx.restricted("deny:costs") && r.employeeId !== me?.id;
  const m = (v: unknown) => (hideCost ? "•••" : money(Number(v), cur));
  const editable = canWrite && (r.status === "draft" || r.status === "rejected");
  const filesOf = (lineId: string) => files.filter((f) => f.entityId === lineId);
  const missing = r.lines.filter((l) => Number(l.amount) > cfg.receiptMin && filesOf(l.id).length === 0).length;
  const balance = Number(r.balance);

  return (
    <>
      <PageHeader title={`${r.number} · ${r.title}`} subtitle={`${emp?.name ?? "—"}${emp?.documentNumber ? ` · C.C. ${emp.documentNumber}` : ""}`}
        crumbs={[{ label: "Finanzas", href: "/finance" }, { label: "Legalizaciones", href: "/finance/reports" }]}
        actions={<div className="flex items-center gap-2"><StatusBadge map={REPORT_STATUS} status={r.status} />{editable && <RowAction action={deleteReportAction} fields={{ id: r.id }} label="Eliminar" tone="danger" />}</div>} />

      {r.status === "rejected" && r.rejectReason && <p className="mb-4 rounded-lg bg-rose-50 px-4 py-2 text-sm text-rose-700">Rechazada: {r.rejectReason}. Corrige y vuelve a enviarla.</p>}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title={`Gastos (${r.lines.length})`} padded={false}>
            <Table head={["Fecha", "Proveedor", "Categoría", "Soporte", "Valor", ""]} right={[4]} empty={r.lines.length === 0 && "Agrega los gastos con su soporte"}>
              {r.lines.map((l) => (
                <tr key={l.id}>
                  <td className={`${td} whitespace-nowrap`}>{day(l.spentOn)}</td>
                  <td className={td}>{l.vendor}{l.vendorNit && <span className="text-xs text-slate-400"> · {l.vendorNit}</span>}{l.description && <p className="text-xs text-slate-500">{l.description}</p>}</td>
                  <td className={td}>{CATEGORY_LABEL[l.category] ?? l.category}{l.finExpenseId && <p><Link href={`/finance/expenses/${l.finExpenseId}`} className="text-xs text-[var(--ork-violet)] hover:underline">Ver gasto</Link></p>}</td>
                  <td className={td}>
                    {filesOf(l.id).map((f) => <a key={f.id} href={fileUrl(f.id)} target="_blank" rel="noopener" className="block truncate text-xs text-[var(--ork-violet)] hover:underline">📎 {f.name}</a>)}
                    {filesOf(l.id).length === 0 && <span className={`text-xs ${Number(l.amount) > cfg.receiptMin ? "text-rose-600" : "text-slate-400"}`}>{Number(l.amount) > cfg.receiptMin ? "Falta" : "No requerido"}</span>}
                    {canWrite && (editable || r.status === "submitted") && (
                      <ActionForm action={attachReceiptAction} className="mt-1 flex items-center gap-1">
                        <input type="hidden" name="id" value={l.id} />
                        <input type="file" name="receipt" accept="image/*,application/pdf" aria-label="Soporte" className="w-28 text-[11px]" />
                        <SubmitButton className={btn.small}>Subir</SubmitButton>
                      </ActionForm>
                    )}
                  </td>
                  <td className={`${td} text-right font-mono tabular-nums`}>{m(l.amount)}{Number(l.taxAmount) > 0 && !hideCost && <p className="text-xs text-slate-400">IVA {money(Number(l.taxAmount), cur)}</p>}</td>
                  <td className={`${td} text-right`}>{editable && <RowAction action={removeLineAction} fields={{ id: l.id }} label="Quitar" tone="danger" />}</td>
                </tr>
              ))}
            </Table>
          </Card>

          {editable && (
            <Card title="Agregar gasto">
              <ActionForm action={addLineAction} className="max-w-xl space-y-3">
                <input type="hidden" name="reportId" value={r.id} />
                <LineFields suppliers={opts.suppliers} receiptMin={cfg.receiptMin} />
                <SubmitButton className={btn.primary}>Agregar gasto</SubmitButton>
              </ActionForm>
            </Card>
          )}

          {entries.length > 0 && ctx.can("accounting.read") && (
            <Card title="Contabilidad">
              <ul className="space-y-1 text-sm">
                {entries.map((e) => <li key={e.id}><Link href={`/accounting/entries/${e.id}`} className="text-[var(--ork-violet)] hover:underline">Asiento {e.number}</Link> <span className="text-slate-500">· {e.memo}</span>{e.status === "reversed" && <span className="text-xs text-rose-600"> (reversado)</span>}</li>)}
              </ul>
            </Card>
          )}
        </div>

        <div className="space-y-6">
          <Card title="Resumen">
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between"><dt className="text-slate-500">Total gastos</dt><dd className="font-mono tabular-nums">{m(r.total)}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">IVA descontable</dt><dd className="font-mono tabular-nums">{m(r.taxTotal)}</dd></div>
              {advance && <div className="flex justify-between"><dt className="text-slate-500">Anticipo <Link href={`/finance/reports/advances/${advance.id}`} className="text-[var(--ork-violet)] hover:underline">{advance.number}</Link></dt><dd className="font-mono tabular-nums">{m(advance.amount)}</dd></div>}
              {(r.status === "approved" || r.status === "legalized") && (
                <>
                  <div className="flex justify-between"><dt className="text-slate-500">Cubierto con anticipo</dt><dd className="font-mono tabular-nums">{m(r.advanceApplied)}</dd></div>
                  <div className="flex justify-between font-medium"><dt>{balance > 0 ? "La empresa le debe" : balance < 0 ? "El colaborador devuelve" : "Saldo"}</dt><dd className="font-mono tabular-nums">{m(Math.abs(balance))}</dd></div>
                  {r.settlement && <p className="text-xs text-slate-500">{r.settlement === "payroll" ? "Se cruza con la nómina" : "Cruzado por banco/caja"}{r.settledOn ? ` el ${day(r.settledOn)}` : ""}</p>}
                </>
              )}
            </dl>
          </Card>

          {editable && (
            <Card title="Enviar a aprobación">
              {missing > 0 && <p className="mb-2 text-sm text-rose-600">Faltan {missing} soporte(s) obligatorio(s).</p>}
              <ActionForm action={submitReportAction}>
                <input type="hidden" name="id" value={r.id} />
                <SubmitButton className={btn.primary} disabled={r.lines.length === 0}>Enviar a aprobación</SubmitButton>
              </ActionForm>
              <p className="mt-2 text-xs text-slate-400">La aprueba alguien de Finanzas distinto del colaborador. Al aprobarse, los gastos quedan en Finanzas y Contabilidad.</p>
            </Card>
          )}

          {r.status === "submitted" && pending && canDecide(ctx, pending.requiredRoleKey) && (
            <Card title="Decidir"><DecisionForm action={decideAction} entityType="expense_report" id={r.id} /></Card>
          )}
          {r.status === "submitted" && pending && !canDecide(ctx, pending.requiredRoleKey) && <p className="text-sm text-slate-500">Esperando aprobación de Finanzas.</p>}

          {r.status === "approved" && canWrite && balance !== 0 && (
            <Card title={balance > 0 ? "Pagar el saldo" : "Registrar la devolución"}>
              <ActionForm action={settleReportAction} className="space-y-3">
                <input type="hidden" name="id" value={r.id} />
                <Field label="Cómo">
                  <select name="method" defaultValue="bank" className={input}>
                    <option value="bank">{balance > 0 ? "Pago por banco o caja" : "Consignó o devolvió en efectivo"}</option>
                    <option value="payroll">{balance > 0 ? "Pagar con la nómina" : "Descontar de la nómina"}</option>
                  </select>
                </Field>
                <Field label="Banco o caja" hint="Solo si es por banco o caja">
                  <select name="journalId" defaultValue="" className={input}>
                    <option value="">Banco principal</option>
                    {opts.journals.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
                  </select>
                </Field>
                <Field label="Fecha"><input type="date" name="date" defaultValue={localDay()} className={input} /></Field>
                <SubmitButton className={btn.primary}>Cruzar saldo</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
