import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { fileUrl } from "@/lib/core/files";
import { money } from "@/lib/ui/format";
import { canDecide } from "@/lib/core/approvals";
import { CATEGORY_LABEL, localDay } from "@/lib/apps/finance";
import { ATT_VOUCHER, expenseFormOptions, expenseSettings, fundStatus, LOW_FUND_PCT, REPL_STATUS, VOUCHER_STATUS } from "@/lib/apps/expense-reports";
import { addVoucherAction, countCashAction, decideAction, requestReplenishmentAction, voidVoucherAction } from "../../reports/actions";
import { DecisionForm, LineFields, StatusBadge } from "../../reports/ui";
import { csvHref, csvNum, day, MoneyInput, RowAction } from "../../shared";

export const metadata = { title: "Caja menor · Finanzas" };

export default async function FundDetail({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("finance", "finance.read");
  const { id } = await params;
  const f = await ctx.db.pettyCashFund.findUnique({ where: { id } });
  if (!f) notFound();
  const [st, vouchers, repls, counts, opts, cfg, custodian] = await Promise.all([
    fundStatus(ctx.db, [f.id]).then((m) => m.get(f.id)!),
    ctx.db.pettyCashVoucher.findMany({ where: { fundId: f.id }, orderBy: [{ spentOn: "desc" }, { number: "desc" }], take: 300 }),
    ctx.db.pettyCashReplenishment.findMany({ where: { fundId: f.id }, orderBy: { createdAt: "desc" }, take: 50 }),
    ctx.db.pettyCashCount.findMany({ where: { fundId: f.id }, orderBy: { createdAt: "desc" }, take: 20 }),
    expenseFormOptions(ctx),
    expenseSettings(ctx),
    ctx.db.employee.findUnique({ where: { id: f.custodianId }, select: { name: true } }),
  ]);
  const files = await ctx.db.fileObject.findMany({ where: { entityType: ATT_VOUCHER, entityId: { in: vouchers.map((v) => v.id) } }, select: { id: true, name: true, entityId: true } });
  const pendingAppr = await ctx.db.approval.findMany({ where: { entityType: "petty_cash_replenishment", entityId: { in: repls.map((r) => r.id) }, status: "PENDING" } });
  const cur = ctx.org.currency;
  const canWrite = ctx.can("finance.write");
  const hideCost = ctx.restricted("deny:costs");
  const m = (v: unknown) => (hideCost ? "•••" : money(Number(v), cur));
  const inCash = vouchers.filter((v) => v.status === "pending");
  const banks = opts.journals.filter((j) => j.type === "BANK");
  const csv = csvHref([
    ["Vale", "Fecha", "Proveedor", "NIT", "Categoría", "Descripción", "Estado", ...(hideCost ? [] : ["Valor", "IVA"])],
    ...vouchers.map((v) => [v.number, v.spentOn.toISOString().slice(0, 10), v.vendor, v.vendorNit, CATEGORY_LABEL[v.category] ?? v.category, v.description, VOUCHER_STATUS[v.status]?.label ?? v.status,
      ...(hideCost ? [] : [csvNum(Number(v.amount)), csvNum(Number(v.taxAmount))])]),
  ]);

  return (
    <>
      <PageHeader title={f.name} subtitle={`Custodio: ${custodian?.name ?? "—"}`} crumbs={[{ label: "Finanzas", href: "/finance" }, { label: "Caja menor", href: "/finance/petty-cash" }]}
        actions={vouchers.length > 0 && <a href={csv} download={`caja-menor-${f.name}.csv`} className={btn.secondary}>Exportar (CSV)</a>} />

      {st.low && !hideCost && <p className="mb-4 rounded-lg bg-rose-50 px-4 py-2 text-sm text-rose-700">Queda {money(st.available, cur)}: menos del {LOW_FUND_PCT * 100} % del fondo. Pide el reembolso de los vales.</p>}

      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        {[["Fondo fijo", m(f.amount)], ["Disponible en caja", m(st.available)], ["Vales sin reembolsar", m(st.spent)], ["Diferencias de arqueo", m(st.diff)]].map(([k, v]) => (
          <div key={k} className="rounded-2xl border border-slate-200 bg-white p-4"><p className="text-xs text-slate-500">{k}</p><p className="mt-1 font-mono text-lg font-semibold tabular-nums">{v}</p></div>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Vales" padded={false}>
            <Table head={["Vale", "Proveedor", "Categoría", "Soporte", "Estado", "Valor", ""]} right={[5]} empty={vouchers.length === 0 && "Aún no hay vales"}>
              {vouchers.map((v) => (
                <tr key={v.id}>
                  <td className={`${td} whitespace-nowrap`}>{v.number}<p className="text-xs text-slate-400">{day(v.spentOn)}</p></td>
                  <td className={td}>{v.vendor}{v.description && <p className="text-xs text-slate-500">{v.description}</p>}</td>
                  <td className={td}>{CATEGORY_LABEL[v.category] ?? v.category}{v.finExpenseId && <p><Link href={`/finance/expenses/${v.finExpenseId}`} className="text-xs text-[var(--ork-violet)] hover:underline">Ver gasto</Link></p>}</td>
                  <td className={td}>{files.filter((x) => x.entityId === v.id).map((x) => <a key={x.id} href={fileUrl(x.id)} target="_blank" rel="noopener" className="block truncate text-xs text-[var(--ork-violet)] hover:underline">📎 {x.name}</a>)}</td>
                  <td className={td}><StatusBadge map={VOUCHER_STATUS} status={v.status} /></td>
                  <td className={`${td} text-right font-mono tabular-nums`}>{m(v.amount)}</td>
                  <td className={`${td} text-right`}>{v.status === "pending" && canWrite && <RowAction action={voidVoucherAction} fields={{ id: v.id }} label="Anular" tone="danger" />}</td>
                </tr>
              ))}
            </Table>
          </Card>

          {canWrite && inCash.length > 0 && (
            <Card title="Pedir reembolso">
              <ActionForm action={requestReplenishmentAction} className="space-y-3">
                <input type="hidden" name="fundId" value={f.id} />
                <ul className="space-y-1 text-sm">
                  {inCash.map((v) => (
                    <li key={v.id}><label className="flex items-center gap-2"><input type="checkbox" name="voucherIds" value={v.id} defaultChecked /> {v.number} · {v.vendor} · <span className="font-mono tabular-nums">{m(v.amount)}</span></label></li>
                  ))}
                </ul>
                <Field label="Reponer desde">
                  <select name="bankJournalId" defaultValue={f.bankJournalId ?? ""} className={input}>
                    <option value="">Banco principal</option>
                    {banks.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
                  </select>
                </Field>
                <p className="text-xs text-slate-400">Incluye las diferencias de arqueo pendientes. Al aprobarse, cada vale queda como gasto en Finanzas y el banco repone el fondo.</p>
                <SubmitButton className={btn.primary}>Pedir reembolso</SubmitButton>
              </ActionForm>
            </Card>
          )}

          <Card title="Reembolsos" padded={false}>
            <Table head={["Número", "Fecha", "Estado", "Vales", "Arqueo", "Repuesto", ""]} right={[3, 4, 5]} empty={repls.length === 0 && "Aún no hay reembolsos"}>
              {repls.map((r) => {
                const ap = pendingAppr.find((a) => a.entityId === r.id);
                return (
                  <tr key={r.id}>
                    <td className={td}>{r.number}</td>
                    <td className={td}>{day(r.createdAt)}</td>
                    <td className={td}><StatusBadge map={REPL_STATUS} status={r.status} />{r.rejectReason && <p className="text-xs text-rose-600">{r.rejectReason}</p>}</td>
                    <td className={`${td} text-right font-mono tabular-nums`}>{m(r.vouchersTotal)}</td>
                    <td className={`${td} text-right font-mono tabular-nums`}>{m(r.countDiff)}</td>
                    <td className={`${td} text-right font-mono tabular-nums`}>{m(r.total)}</td>
                    <td className={td}>{r.status === "submitted" && ap && canDecide(ctx, ap.requiredRoleKey) && <DecisionForm action={decideAction} entityType="petty_cash_replenishment" id={r.id} />}</td>
                  </tr>
                );
              })}
            </Table>
          </Card>

          <Card title="Arqueos" padded={false}>
            <Table head={["Fecha", "Esperado", "Contado", "Diferencia", "Notas"]} right={[1, 2, 3]} empty={counts.length === 0 && "Aún no hay arqueos"}>
              {counts.map((c) => (
                <tr key={c.id}>
                  <td className={td}>{day(c.countedOn)}</td>
                  <td className={`${td} text-right font-mono tabular-nums`}>{m(c.expected)}</td>
                  <td className={`${td} text-right font-mono tabular-nums`}>{m(c.counted)}</td>
                  <td className={`${td} text-right font-mono tabular-nums ${Number(c.difference) < 0 ? "text-rose-600" : Number(c.difference) > 0 ? "text-emerald-700" : ""}`}>{m(c.difference)}</td>
                  <td className={td}>{c.notes}</td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>

        {canWrite && (
          <div className="space-y-6">
            {f.active && (
              <Card title="Registrar vale">
                <ActionForm action={addVoucherAction} className="space-y-3">
                  <input type="hidden" name="fundId" value={f.id} />
                  <LineFields suppliers={opts.suppliers} receiptMin={cfg.receiptMin} />
                  {Number(f.maxVoucher) > 0 && <p className="text-xs text-slate-400">Tope por vale: {money(f.maxVoucher, cur)}</p>}
                  <SubmitButton className={btn.primary}>Registrar vale</SubmitButton>
                </ActionForm>
              </Card>
            )}
            <Card title="Arqueo">
              <ActionForm action={countCashAction} className="space-y-3">
                <input type="hidden" name="fundId" value={f.id} />
                <Field label="Efectivo contado *" hint={hideCost ? undefined : `Debería haber ${money(st.available, cur)}`}><MoneyInput name="counted" required /></Field>
                <Field label="Fecha"><input type="date" name="date" defaultValue={localDay()} className={input} /></Field>
                <Field label="Notas"><input name="notes" className={input} /></Field>
                <p className="text-xs text-slate-400">Un faltante va a gastos diversos (5195) y un sobrante a ingresos diversos (4295); el siguiente reembolso los repone o los descuenta.</p>
                <SubmitButton className={btn.secondary}>Registrar arqueo</SubmitButton>
              </ActionForm>
            </Card>
          </div>
        )}
      </div>
    </>
  );
}
