import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date, money } from "@/lib/ui/format";
import { financeFormOptions, INCOME_KIND_LABEL, INCOME_KINDS, isRealIncome, loadFinance, localDay, monthLabel, ymOf } from "@/lib/apps/finance";
import { addIncome, deleteIncome, markIncomeReceived, unreceiveIncome } from "../actions";
import { csvHref, csvNum, day, defaultDayFor, MoneyInput, MonthNav, monthParam, RowAction } from "../shared";

export const metadata = { title: "Ingresos · Finanzas" };

export default async function Income({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const ctx = await requireModule("finance", "finance.read");
  const ym = await monthParam(searchParams);
  const [f, opts] = await Promise.all([loadFinance(ctx, ym), financeFormOptions(ctx)]);
  const { customers, journals } = opts;
  const journalName = new Map(journals.map((j) => [j.id, j.name]));
  const bank = journals.find((j) => j.type === "BANK") ?? journals[0];
  const today = localDay();
  const cur = ctx.org.currency;
  const canWrite = ctx.can("finance.write");
  const customerName = new Map(customers.map((c) => [c.id, c.name]));
  const inMonth = f.otherIncome.filter((i) => ymOf(i.receivedOn) === ym);
  const other = inMonth.filter((i) => isRealIncome(i.kind));
  // Aportes de socios y préstamos: plata que entra pero no es ingreso (no suma al resultado)
  const cashIn = inMonth.filter((i) => !isRealIncome(i.kind));
  const defaultDay = defaultDayFor(ym);
  const csv = csvHref([
    ["Fecha", "Tipo", "Documento o concepto", "Cliente", "Estado", "Valor sin IVA"],
    ...f.invoices.map((i) => [localDay(i.issuedAt), i.type === "OUT_REFUND" ? "Nota crédito" : "Factura", i.number, i.customer.name, "Emitida", csvNum((i.type === "OUT_REFUND" ? -1 : 1) * i.subtotal)]),
    ...(f.income.pos ? [[ym, "Ventas de caja", "Punto de venta (neto de devoluciones)", "", "", csvNum(f.income.pos)]] : []),
    ...inMonth.map((i) => [i.receivedOn.toISOString().slice(0, 10), INCOME_KIND_LABEL[i.kind] ?? "Otro ingreso", i.description, i.customerId ? customerName.get(i.customerId) ?? "" : "", i.status === "received" ? "Recibido" : "Proyectado", csvNum(i.amount)]),
  ]);

  const rows = (list: typeof inMonth) => (
    <Table head={["Fecha", "Concepto", "Cliente", "Estado", "Valor", ""]} empty={list.length === 0}>
      {list.map((i) => (
        <tr key={i.id}>
          <td className={`${td} whitespace-nowrap`}>{day(i.receivedOn)}</td>
          <td className={td}>
            {i.description}
            <p className="text-xs text-slate-400">{INCOME_KIND_LABEL[i.kind] ?? i.kind}{i.journalId && journalName.get(i.journalId) ? ` · ${journalName.get(i.journalId)}` : ""}</p>
          </td>
          <td className={td}>{i.customerId ? customerName.get(i.customerId) ?? "—" : "—"}</td>
          <td className={td}>{i.status === "received" ? <Badge tone="emerald">Recibido</Badge> : <Badge tone="amber">Proyectado</Badge>}</td>
          <td className={`${td} text-right font-mono tabular-nums`}>{money(i.amount, cur)}</td>
          <td className={`${td} whitespace-nowrap text-right`}>
            {canWrite && (
              <span className="inline-flex items-start gap-1">
                {i.status === "scheduled" && (
                  <ActionForm action={markIncomeReceived} className="inline-flex items-center gap-1">
                    <input type="hidden" name="id" value={i.id} />
                    <input type="date" name="receivedOn" defaultValue={today} max={today} aria-label="Fecha en que llegó" className="rounded-md border border-slate-300 px-1.5 py-0.5 text-xs" />
                    <SubmitButton className={btn.small}>Recibido</SubmitButton>
                  </ActionForm>
                )}
                {i.status === "received" && <RowAction action={unreceiveIncome} fields={{ id: i.id }} label="No ha llegado" />}
                <RowAction action={deleteIncome} fields={{ id: i.id }} label="Eliminar" tone="danger" />
              </span>
            )}
          </td>
        </tr>
      ))}
    </Table>
  );

  return (
    <>
      <PageHeader title="Ingresos" subtitle="Lo facturado a clientes (sin IVA, menos notas crédito), las ventas de caja (sin IVA, menos devoluciones) y los ingresos que no pasan por Facturación." actions={<div className="flex flex-wrap items-center gap-2"><MonthNav ym={ym} path="/finance/income" /><a href={csv} download={`ingresos_${ym}.csv`} className={btn.secondary}>Exportar (CSV)</a></div>} />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title={`Facturado en ${monthLabel(ym, { month: "long" })} · ${money(f.income.invoiced, cur)}`} padded={false}>
            <Table head={["Factura", "Cliente", "Fecha", "Subtotal"]} empty={f.invoices.length === 0}>
              {f.invoices.map((i) => (
                <tr key={i.id}>
                  <td className={td}><Link href={`/invoicing/${i.id}`} className="font-medium hover:underline">{i.number}</Link>{i.type === "OUT_REFUND" && <p className="text-xs text-rose-600">Nota crédito</p>}</td>
                  <td className={td}>{i.customer.name}</td>
                  <td className={`${td} whitespace-nowrap`}>{date(i.issuedAt)}</td>
                  <td className={`${td} text-right font-mono tabular-nums ${i.type === "OUT_REFUND" ? "text-rose-600" : ""}`}>{i.type === "OUT_REFUND" ? "−" : ""}{money(i.subtotal, cur)}</td>
                </tr>
              ))}
            </Table>
          </Card>

          {f.income.pos !== 0 && (
            <Card title={`Ventas de caja en ${monthLabel(ym, { month: "long" })} · ${money(f.income.pos, cur)}`}>
              <p className="text-sm text-slate-500">Ventas del punto de venta sin IVA, ya descontadas las devoluciones. <Link href="/pos" className="text-[var(--ork-violet)] hover:underline">Ver punto de venta</Link></p>
            </Card>
          )}

          <Card title={`Otros ingresos · ${money(f.income.other, cur)}${f.income.scheduled ? ` · ${money(f.income.scheduled, cur)} proyectados` : ""}`} padded={false}>
            {rows(other)}
          </Card>

          {cashIn.length > 0 && (
            <Card title={`Entradas de caja que no son ingreso · ${money(f.income.cashIn, cur)}${f.income.cashInScheduled ? ` · ${money(f.income.cashInScheduled, cur)} proyectados` : ""}`} padded={false}>
              <p className="px-5 pt-3 text-xs text-slate-500">Aportes de socios y préstamos recibidos: aumentan la caja, pero son patrimonio y deuda, no ingreso. No suman al resultado del mes.</p>
              {rows(cashIn)}
            </Card>
          )}
        </div>

        {canWrite && (
          <Card title="Registrar otro ingreso">
            <ActionForm action={addIncome} className="space-y-3">
              <Field label="Fecha *"><input type="date" name="receivedOn" required defaultValue={defaultDay} className={input} /></Field>
              <Field label="Tipo *" hint="Aportes de socios y préstamos entran a caja, pero no son ingreso: no suman al resultado">
                <select name="kind" defaultValue="other" className={input}>
                  {INCOME_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
                </select>
              </Field>
              <Field label="Concepto *"><input name="description" required className={input} placeholder="Ej. Intereses cuenta de ahorros" /></Field>
              <Field label="Valor *"><MoneyInput name="amount" required /></Field>
              <Field label="Estado">
                <select name="status" defaultValue="received" className={input}>
                  <option value="received">Recibido</option>
                  <option value="scheduled">Proyectado (aún no llega)</option>
                </select>
              </Field>
              <Field label="Entra a">
                <select name="journalId" defaultValue={bank?.id ?? ""} className={input}>
                  {journals.length === 0 && <option value="">Banco principal</option>}
                  {journals.map((j) => <option key={j.id} value={j.id}>{j.name}{j.type === "CASH" ? " (caja)" : ""}</option>)}
                </select>
              </Field>
              <Field label="Cliente"><select name="customerId" className={input}><option value="">—</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
              <p className="text-xs text-slate-400">Las ventas a clientes se registran en Facturación y aparecen aquí solas.</p>
              <SubmitButton className={btn.primary}>Registrar ingreso</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
