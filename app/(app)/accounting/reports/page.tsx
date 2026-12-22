import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, Card, input, PageHeader, Table, td } from "@/components/ui";
import { ACCOUNT_TYPE_LABEL, balanceSheet, COSTS_HIDDEN_MSG, ensureAccounting, incomeStatement, isCostAccount, ledger, pendingPostings, trialBalance } from "@/lib/apps/accounting";
import { amt, day, PendingBanner, rangeParams, RangeForm } from "../shared";

export const metadata = { title: "Reportes · Contabilidad" };

const TABS = [
  { id: "pl", label: "Estado de resultados" },
  { id: "bs", label: "Balance general" },
  { id: "trial", label: "Balance de prueba" },
  { id: "ledger", label: "Libro mayor" },
] as const;

type Group = { code: string; name: string; total: number; accounts: { id: string; code: string; name: string; amount: number }[] };

function Section({ title, groups, total, from, to }: { title: string; groups: Group[]; total: number; from: string; to: string }) {
  return (
    <>
      <tr className="bg-slate-50"><td className={`${td} font-semibold`} colSpan={2}>{title}</td></tr>
      {groups.map((g) => (
        <GroupRows key={g.code} g={g} from={from} to={to} />
      ))}
      <tr className="border-t-2 border-slate-300 font-semibold"><td className={td}>Total {title.toLowerCase()}</td><td className={`${td} text-right tabular-nums`}>{amt(total)}</td></tr>
    </>
  );
}

function GroupRows({ g, from, to }: { g: Group; from: string; to: string }) {
  return (
    <>
      <tr><td className={`${td} pl-6 font-medium text-slate-700`}>{g.code} · {g.name}</td><td className={`${td} text-right font-medium tabular-nums`}>{amt(g.total)}</td></tr>
      {g.accounts.map((a) => (
        <tr key={a.id} className="text-slate-500">
          <td className={`${td} pl-10`}><Link href={`/accounting/reports?r=ledger&account=${a.id}&from=${from}&to=${to}`} className="hover:underline"><span className="font-mono text-xs">{a.code}</span> {a.name}</Link></td>
          <td className={`${td} text-right tabular-nums`}>{amt(a.amount)}</td>
        </tr>
      ))}
    </>
  );
}

export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireModule("accounting", "accounting.read");
  await ensureAccounting(ctx);
  const { from, to, fromDate, toDate, params } = await rangeParams(searchParams);
  const r = TABS.some((t) => t.id === params.r) ? (params.r as (typeof TABS)[number]["id"]) : "pl";
  const pending = await pendingPostings(ctx);
  const tabHref = (id: string) => `/accounting/reports?${new URLSearchParams({ r: id, from, to }).toString()}`;

  // «Ocultar costos»: sin estado de resultados ni balance general (muestran la utilidad), sin cuentas de costo ni de resultado
  const hideCosts = ctx.restricted("deny:costs");
  const hidden = <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{COSTS_HIDDEN_MSG}</p>;

  let body: React.ReactNode = null;
  if (hideCosts && (r === "pl" || r === "bs")) {
    body = hidden;
  } else if (r === "pl") {
    const is = await incomeStatement(ctx, fromDate, toDate);
    body = (
      <Card title={`Estado de resultados · ${day(fromDate)} a ${day(toDate)}`} padded={false}>
        <Table head={["Concepto", "Valor"]}>
          <Section title="Ingresos" groups={is.income} total={is.totalIncome} from={from} to={to} />
          <Section title="Costos" groups={is.costs} total={is.totalCosts} from={from} to={to} />
          <tr className="bg-violet-50 font-semibold"><td className={td}>Utilidad bruta</td><td className={`${td} text-right tabular-nums`}>{amt(is.grossProfit)}</td></tr>
          <Section title="Gastos" groups={is.expenses} total={is.totalExpenses} from={from} to={to} />
          <tr className={`font-bold ${is.netResult >= 0 ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>
            <td className={td}>{is.netResult >= 0 ? "Utilidad" : "Pérdida"} del periodo</td><td className={`${td} text-right tabular-nums`}>{amt(is.netResult)}</td>
          </tr>
        </Table>
      </Card>
    );
  } else if (r === "bs") {
    const bs = await balanceSheet(ctx, toDate);
    body = (
      <>
        {!bs.balanced && <p className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">El balance no cuadra: revisa asientos con cuentas de tipo equivocado.</p>}
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title={`Activo al ${day(toDate)}`} padded={false}>
            <Table head={["Cuenta", "Saldo"]}>
              {bs.assets.map((g) => <GroupRows key={g.code} g={g} from={`${to.slice(0, 4)}-01-01`} to={to} />)}
              <tr className="border-t-2 border-slate-300 font-bold"><td className={td}>Total activo</td><td className={`${td} text-right tabular-nums`}>{amt(bs.totalAssets)}</td></tr>
            </Table>
          </Card>
          <Card title={`Pasivo y patrimonio al ${day(toDate)}`} padded={false}>
            <Table head={["Cuenta", "Saldo"]}>
              {bs.liabilities.map((g) => <GroupRows key={g.code} g={g} from={`${to.slice(0, 4)}-01-01`} to={to} />)}
              <tr className="font-semibold"><td className={td}>Total pasivo</td><td className={`${td} text-right tabular-nums`}>{amt(bs.totalLiabilities)}</td></tr>
              {bs.equity.map((g) => <GroupRows key={g.code} g={g} from={`${to.slice(0, 4)}-01-01`} to={to} />)}
              <tr><td className={`${td} pl-6 font-medium text-slate-700`}>Resultado del periodo (sin cerrar)</td><td className={`${td} text-right tabular-nums`}>{amt(bs.unclosed)}</td></tr>
              <tr className="font-semibold"><td className={td}>Total patrimonio</td><td className={`${td} text-right tabular-nums`}>{amt(bs.totalEquity)}</td></tr>
              <tr className="border-t-2 border-slate-300 font-bold"><td className={td}>Total pasivo + patrimonio</td><td className={`${td} text-right tabular-nums`}>{amt(bs.totalLiabilities + bs.totalEquity)}</td></tr>
            </Table>
          </Card>
        </div>
      </>
    );
  } else if (r === "trial") {
    const full = await trialBalance(ctx, fromDate, toDate);
    const tb = hideCosts ? { ...full, rows: full.rows.filter((x) => !isCostAccount(x.code)) } : full;
    body = (
      <Card title={`Balance de prueba · ${day(fromDate)} a ${day(toDate)}`} padded={false}>
        <Table head={["Cuenta", "Tipo", "Saldo inicial", "Débitos", "Créditos", "Saldo final"]} right={[2, 3, 4, 5]} empty={tb.rows.length === 0}>
          {tb.rows.map((row) => (
            <tr key={row.id}>
              <td className={td}><Link href={`/accounting/reports?r=ledger&account=${row.id}&from=${from}&to=${to}`} className="hover:underline"><span className="font-mono text-xs text-slate-500">{row.code}</span> {row.name}</Link></td>
              <td className={`${td} text-xs text-slate-500`}>{ACCOUNT_TYPE_LABEL[row.type]}</td>
              <td className={`${td} text-right tabular-nums`}>{amt(row.opening)}</td>
              <td className={`${td} text-right tabular-nums`}>{amt(row.debit)}</td>
              <td className={`${td} text-right tabular-nums`}>{amt(row.credit)}</td>
              <td className={`${td} text-right font-medium tabular-nums`}>{amt(row.closing)}</td>
            </tr>
          ))}
          {hideCosts ? (
            <tr><td className={`${td} text-xs text-amber-700`} colSpan={6}>Sin cuentas de costos (6 y 7) ni de resultado del ejercicio (36): tu rol oculta costos y utilidad.</td></tr>
          ) : (
            <tr className="border-t-2 border-slate-300 font-bold">
              <td className={td} colSpan={3}>Sumas iguales {tb.totals.debit === tb.totals.credit ? "✓" : "✗"}</td>
              <td className={`${td} text-right tabular-nums`}>{amt(tb.totals.debit)}</td>
              <td className={`${td} text-right tabular-nums`}>{amt(tb.totals.credit)}</td>
              <td className={td} />
            </tr>
          )}
        </Table>
      </Card>
    );
  } else {
    const accounts = (await ctx.db.account.findMany({ orderBy: { code: "asc" }, select: { id: true, code: true, name: true } })).filter((a) => !hideCosts || !isCostAccount(a.code));
    const accountId = accounts.find((a) => a.id === params.account)?.id;
    const lg = accountId ? await ledger(ctx, accountId, fromDate, toDate) : null;
    body = (
      <>
        <form method="get" className="mb-4 flex flex-wrap items-end gap-2">
          <input type="hidden" name="r" value="ledger" /><input type="hidden" name="from" value={from} /><input type="hidden" name="to" value={to} />
          <select name="account" defaultValue={accountId ?? ""} className={`${input} max-w-96`} aria-label="Cuenta">
            <option value="" disabled>Elige una cuenta…</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
          </select>
          <button className={btn.secondary}>Ver libro</button>
        </form>
        {lg && (
          <Card title={`${lg.account.code} · ${lg.account.name}`} padded={false}>
            <Table head={["Fecha", "Asiento", "Tercero", "Concepto", "Débito", "Crédito", "Saldo"]} right={[4, 5, 6]}>
              <tr className="bg-slate-50 text-slate-600"><td className={td} colSpan={6}>Saldo inicial</td><td className={`${td} text-right tabular-nums`}>{amt(lg.opening)}</td></tr>
              {lg.rows.map((x) => (
                <tr key={x.id}>
                  <td className={`${td} whitespace-nowrap`}>{day(x.entry.date)}</td>
                  <td className={td}><Link href={`/accounting/entries/${x.entry.id}`} className="text-[var(--ork-violet)] hover:underline">{x.entry.number}</Link></td>
                  <td className={td}>{x.partnerName}{x.partnerNit && <span className="block text-xs text-slate-400">NIT {x.partnerNit}</span>}</td>
                  <td className={`${td} text-xs text-slate-500`}>{x.description || x.entry.memo}</td>
                  <td className={`${td} text-right tabular-nums`}>{amt(x.debit)}</td>
                  <td className={`${td} text-right tabular-nums`}>{amt(x.credit)}</td>
                  <td className={`${td} text-right tabular-nums`}>{amt(x.balance)}</td>
                </tr>
              ))}
              <tr className="border-t-2 border-slate-300 font-bold"><td className={td} colSpan={6}>Saldo final</td><td className={`${td} text-right tabular-nums`}>{amt(lg.closing)}</td></tr>
            </Table>
            {lg.truncated && <p className="px-4 py-3 text-xs text-amber-700">Se muestran los primeros 500 movimientos (el saldo final sí incluye todos): acorta el rango de fechas o descarga el CSV para ver el resto.</p>}
          </Card>
        )}
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Reportes contables"
        crumbs={[{ label: "Contabilidad", href: "/accounting" }, { label: "Reportes" }]}
        actions={
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-400">Imprime o guarda en PDF con Ctrl/⌘ + P</span>
            {!(hideCosts && (r === "pl" || r === "bs")) && (r !== "ledger" || typeof params.account === "string") && (
              <a href={`/accounting/reports/export?${new URLSearchParams({ r, from, to, ...(r === "ledger" && typeof params.account === "string" ? { account: params.account } : {}) }).toString()}`} className={btn.small}>Descargar Excel (CSV)</a>
            )}
          </div>
        }
      />
      <PendingBanner pending={pending} canWrite={ctx.can("accounting.write")} />
      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.map((t) => <Link key={t.id} href={tabHref(t.id)} className={t.id === r ? btn.primary : btn.secondary}>{t.label}</Link>)}
      </div>
      <div className="mb-6"><RangeForm from={from} to={to} path="/accounting/reports" keep={{ r, ...(typeof params.account === "string" ? { account: params.account } : {}) }} /></div>
      {r === "bs" && <p className="-mt-4 mb-4 text-xs text-slate-500">El balance general toma el saldo acumulado hasta la fecha final.</p>}
      {body}
    </>
  );
}
