import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { Badge, btn, Card, Empty, Field, input, PageHeader } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { ensureAccounting, localDay, openPayments, reconcileSummary, suggestMatches } from "@/lib/apps/accounting";
import { addStatementLine, importStatement, matchAccount, matchPayment, removeStatementLine, runAutoReconcile, undoReconcile } from "../actions";
import { day } from "../shared";

export const metadata = { title: "Conciliación bancaria · Contabilidad" };

export default async function Reconcile({ searchParams }: { searchParams: Promise<{ journal?: string; show?: string }> }) {
  const ctx = await requireModule("accounting", "accounting.read");
  await ensureAccounting(ctx);
  const sp = await searchParams;
  const journals = await ctx.db.journal.findMany({ where: { active: true, type: { in: ["BANK", "CASH"] } }, orderBy: { code: "asc" } });
  const journal = journals.find((j) => j.id === sp.journal) ?? journals[0];
  const cur = ctx.org.currency;
  const canWrite = ctx.can("accounting.write");
  if (!journal) {
    return (<><PageHeader title="Conciliación bancaria" /><Empty title="No hay diarios de banco o caja">Créalos en Facturación → Configuración.</Empty></>);
  }
  const showAll = sp.show === "all";
  const [lines, accounts, open, sum] = await Promise.all([
    ctx.db.bankStatementLine.findMany({ where: { journalId: journal.id, ...(showAll ? {} : { status: "unreconciled" }) }, orderBy: { date: "desc" }, take: 200 }),
    ctx.db.account.findMany({ where: { active: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
    openPayments(ctx, journal.id),
    reconcileSummary(ctx, journal.id),
  ]);
  const pending = lines.filter((l) => l.status === "unreconciled");
  const suggestions = new Map(await Promise.all(pending.slice(0, 50).map(async (l) => [l.id, await suggestMatches(ctx, l.id)] as const)));
  const paymentIds = lines.map((l) => l.paymentId).filter(Boolean) as string[];
  const linked = new Map((await ctx.db.payment.findMany({ where: { id: { in: paymentIds } } })).map((p) => [p.id, p]));
  const fmtPay = (p: { number: string; partnerName: string; amount: unknown; date: Date }) => `${p.number} · ${p.partnerName} · ${money(p.amount, cur)} · ${day(p.date)}`;

  return (
    <>
      <PageHeader
        title="Conciliación bancaria"
        subtitle="Importa el extracto del banco y casa cada movimiento con su cobro o pago. Lo que no tenga documento (comisiones, intereses, 4×1000) se contabiliza contra una cuenta."
        crumbs={[{ label: "Contabilidad", href: "/accounting" }, { label: "Conciliación" }]}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {journals.map((j) => (
          <Link key={j.id} href={`/accounting/reconcile?journal=${j.id}`} className={j.id === journal.id ? btn.primary : btn.secondary}>{j.name}</Link>
        ))}
        <span className="mx-2 h-5 w-px bg-slate-200" />
        <Link href={`/accounting/reconcile?journal=${journal.id}${showAll ? "" : "&show=all"}`} className={btn.small}>{showAll ? "Solo pendientes" : "Ver también conciliados"}</Link>
        {canWrite && pending.length > 0 && (
          <ActionForm action={runAutoReconcile}><input type="hidden" name="journalId" value={journal.id} /><SubmitButton className={btn.small} pendingText="Conciliando…">Conciliar automáticamente</SubmitButton></ActionForm>
        )}
      </div>

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3"><p className="text-xs text-slate-500">Saldo en libros</p><p className="text-lg font-semibold tabular-nums">{money(sum.bookBalance, cur)}</p></div>
        <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3"><p className="text-xs text-slate-500">Saldo según extracto importado</p><p className="text-lg font-semibold tabular-nums">{money(sum.statement, cur)}</p></div>
        <div className={`rounded-2xl border px-4 py-3 ${sum.difference === 0 ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
          <p className="text-xs text-slate-500">Diferencia (extracto − libros)</p>
          <p className={`text-lg font-semibold tabular-nums ${sum.difference === 0 ? "text-emerald-700" : "text-amber-800"}`}>{money(sum.difference, cur)}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600">
          <p><strong>{sum.unreconciled.count}</strong> movimiento(s) del extracto sin conciliar · {money(sum.unreconciled.amount, cur)}</p>
          <p className="mt-1"><strong>{sum.paymentsNotInStatement.count}</strong> pago(s) en libros que el extracto aún no muestra · {money(sum.paymentsNotInStatement.amount, cur)}</p>
        </div>
      </div>
      {sum.difference !== 0 && <p className="-mt-3 mb-6 text-xs text-slate-500">La diferencia se explica con los movimientos sin conciliar (comisiones, consignaciones sin registrar) y los pagos que el banco aún no refleja. Si el extracto importado no empieza desde el primer movimiento de la cuenta, también influye el saldo inicial.</p>}

      <div className="grid gap-6 xl:grid-cols-3">
        <Card title={`${journal.name} · ${pending.length} pendiente(s)`} padded={false} className="xl:col-span-2">
          {lines.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-slate-400">No hay movimientos {showAll ? "" : "pendientes"}. Importa el extracto con el formulario.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {lines.map((l) => {
                const amount = Number(l.amount);
                const sug = suggestions.get(l.id) ?? [];
                const sign = amount > 0 ? "INBOUND" : "OUTBOUND";
                const choices = open.filter((p) => p.direction === sign);
                return (
                  <li key={l.id} className="px-4 py-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-medium">{l.description}</p>
                        <p className="text-xs text-slate-500">{day(l.date)}{l.reference ? ` · ${l.reference}` : ""}</p>
                      </div>
                      <div className="text-right">
                        <p className={`font-semibold tabular-nums ${amount < 0 ? "text-rose-600" : "text-emerald-700"}`}>{money(amount, cur)}</p>
                        {l.status === "reconciled" && <Badge tone="emerald">Conciliado</Badge>}
                      </div>
                    </div>
                    {l.status === "reconciled" ? (
                      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-slate-500">
                        <span>{l.paymentId && linked.get(l.paymentId) ? `Con ${fmtPay(linked.get(l.paymentId)!)}` : l.entryId ? <Link href={`/accounting/entries/${l.entryId}`} className="text-[var(--ork-violet)] hover:underline">Ver asiento</Link> : ""}</span>
                        {canWrite && <RowAction action={undoReconcile} fields={{ lineId: l.id }} label="Deshacer" />}
                      </div>
                    ) : canWrite && (
                      <div className="mt-3 grid gap-2 lg:grid-cols-2">
                        <ActionForm action={matchPayment} className="flex gap-2">
                          <input type="hidden" name="lineId" value={l.id} />
                          <select name="paymentId" required defaultValue={sug[0]?.id ?? ""} className={`${input} text-xs`} aria-label="Pago">
                            <option value="" disabled>{choices.length ? `Elegir ${amount > 0 ? "cobro" : "pago"}…` : "Sin pagos abiertos"}</option>
                            {sug.length > 0 && <optgroup label="Sugeridos">{sug.map((p) => <option key={p.id} value={p.id}>{fmtPay(p)}</option>)}</optgroup>}
                            <optgroup label="Todos">{choices.filter((p) => !sug.some((x) => x.id === p.id)).map((p) => <option key={p.id} value={p.id}>{fmtPay(p)}</option>)}</optgroup>
                          </select>
                          <SubmitButton className={btn.small} pendingText="…">Casar</SubmitButton>
                        </ActionForm>
                        <ActionForm action={matchAccount} className="flex gap-2">
                          <input type="hidden" name="lineId" value={l.id} />
                          <select name="accountId" defaultValue="" className={`${input} text-xs`} aria-label="Cuenta contrapartida">
                            <option value="">Contra cuenta…</option>
                            {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                          </select>
                          <SubmitButton className={btn.small} pendingText="…">Contabilizar</SubmitButton>
                        </ActionForm>
                        <div className="lg:col-span-2 flex justify-end"><RowAction action={removeStatementLine} fields={{ lineId: l.id }} label="Eliminar movimiento" tone="danger" /></div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        {canWrite && (
          <div className="space-y-6">
            <Card title="Importar extracto">
              <ActionForm action={importStatement} className="space-y-3">
                <input type="hidden" name="journalId" value={journal.id} />
                <Field label="Pega las filas del extracto" hint="Desde Excel o CSV: fecha; descripción; valor (negativo = salida). También fecha; descripción; débito; crédito.">
                  <textarea name="text" rows={8} required className={`${input} font-mono text-xs`} placeholder={"30/11/2026;Consignación Cliente ABC;1.190.000\n30/11/2026;Comisión;-8.500"} />
                </Field>
                <SubmitButton className={btn.primary} pendingText="Importando…">Importar</SubmitButton>
              </ActionForm>
            </Card>
            <Card title="Agregar un movimiento">
              <ActionForm action={addStatementLine} className="space-y-3">
                <input type="hidden" name="journalId" value={journal.id} />
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Fecha *"><input type="date" name="date" required defaultValue={localDay()} className={input} /></Field>
                  <Field label="Tipo"><select name="direction" className={input}><option value="in">Entrada</option><option value="out">Salida</option></select></Field>
                </div>
                <Field label="Valor *"><input name="amount" required inputMode="decimal" className={input} /></Field>
                <Field label="Descripción"><input name="description" className={input} /></Field>
                <SubmitButton className={btn.secondary}>Agregar</SubmitButton>
              </ActionForm>
            </Card>
          </div>
        )}
      </div>
    </>
  );
}
