import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { CATEGORY_LABEL, financeFormOptions, loadFinance, monthLabel } from "@/lib/apps/finance";
import { addExpense, deleteExpense } from "../actions";
import { csvHref, csvNum, day, defaultDayFor, ExpenseFields, MonthNav, monthParam, RowAction } from "../shared";

export const metadata = { title: "Gastos · Finanzas" };

export default async function Expenses({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const ctx = await requireModule("finance", "finance.read");
  const ym = await monthParam(searchParams);
  const [f, opts] = await Promise.all([loadFinance(ctx, ym), financeFormOptions(ctx)]);
  // Soportes adjuntos de los gastos del mes
  const files = f.expenses.length
    ? await ctx.db.fileObject.groupBy({ by: ["entityId"], where: { entityType: "att:fin_expense", entityId: { in: f.expenses.map((e) => e.id) } }, _count: true })
    : [];
  const cur = ctx.org.currency;
  const canWrite = ctx.can("finance.write");
  // «Ocultar costos, márgenes y utilidad»: ve qué se gastó y en qué, pero no cuánto
  const hideCost = ctx.restricted("deny:costs");
  const customerName = new Map(opts.customers.map((c) => [c.id, c.name]));
  const fileCount = new Map(files.map((x) => [x.entityId, x._count]));
  const net = f.expenses.reduce((a, e) => a + e.net, 0);
  const iva = f.expenses.reduce((a, e) => a + e.taxAmount, 0);
  const auto = [
    { label: "Compras a proveedores", value: f.cost.by.purchases ?? 0, href: "/invoicing/bills", hint: "Facturas de proveedor, sin IVA" },
    { label: "Nómina", value: f.cost.by.payroll ?? 0, href: "/hr/payroll", hint: f.cost.payrollEstimated ? "Estimada con las fichas: salario, seguridad social y prestaciones (aún sin desprendibles)" : "Costo para la empresa: salario, seguridad social y prestaciones" },
    { label: "Flota y transporte", value: f.cost.by.fleet ?? 0, href: "/logistics", hint: "Costos de vehículos en Logística" },
  ];
  const csv = csvHref([
    ["Fecha", "Descripción", "Proveedor", "Categoría", "Cliente", "Gasto fijo", "Estado", ...(hideCost ? [] : ["Valor total", "IVA", "Valor sin IVA"])],
    ...f.expenses.map((e) => [
      e.spentOn.toISOString().slice(0, 10), e.description, e.vendor, CATEGORY_LABEL[e.category] ?? e.category, e.customerId ? customerName.get(e.customerId) ?? "" : "",
      e.recurringId ? "Sí" : "", e.paid ? "Pagado" : "Por pagar", ...(hideCost ? [] : [csvNum(e.amount), csvNum(e.taxAmount), csvNum(e.net)]),
    ]),
  ]);

  return (
    <>
      <PageHeader title="Gastos" subtitle="Lo que se gastó en el mes. Compras, nómina y flota llegan solos desde sus apps; aquí registras lo demás." actions={<div className="flex flex-wrap items-center gap-2"><MonthNav ym={ym} path="/finance/expenses" />{f.expenses.length > 0 && <a href={csv} download={`gastos_${ym}.csv`} className={btn.secondary}>Exportar (CSV)</a>}</div>} />

      {!hideCost && (
        <div className="mb-6 grid gap-3 sm:grid-cols-3">
          {auto.map((a) => (
            <Link key={a.label} href={a.href} className="rounded-2xl border border-slate-200 bg-white p-4 transition hover:border-[var(--ork-violet)]">
              <p className="text-xs text-slate-500">{a.label} <span className="text-slate-400">· automático</span></p>
              <p className="mt-1 font-mono text-lg font-semibold tabular-nums">{money(a.value, cur)}</p>
              <p className="text-xs text-slate-400">{a.hint}</p>
            </Link>
          ))}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title={`Gastos registrados · ${monthLabel(ym, { month: "long" })}${hideCost ? "" : ` · ${money(net, cur)} sin IVA${iva ? ` (+ ${money(iva, cur)} de IVA descontable)` : ""}`}`} padded={false} className="lg:col-span-2">
          <Table head={["Fecha", "Concepto", "Categoría", "Cliente", ...(hideCost ? [] : ["Valor"]), ""]} empty={f.expenses.length === 0}>
            {f.expenses.map((e) => (
              <tr key={e.id}>
                <td className={`${td} whitespace-nowrap`}>{day(e.spentOn)}</td>
                <td className={td}>
                  <Link href={`/finance/expenses/${e.id}`} className="font-medium hover:underline">{e.description || e.vendor || "—"}</Link>
                  {e.description && e.vendor && <p className="text-xs text-slate-400">{e.vendor}</p>}
                  <p className="flex flex-wrap gap-1.5 text-xs">
                    {e.recurringId && <span className="text-[var(--ork-violet)]">Gasto fijo</span>}
                    {!e.paid && <Badge tone="amber">Por pagar</Badge>}
                    {fileCount.get(e.id) ? <span className="text-slate-500">📎 {fileCount.get(e.id)}</span> : null}
                  </p>
                </td>
                <td className={td}>{CATEGORY_LABEL[e.category] ?? e.category}</td>
                <td className={td}>{e.customerId ? customerName.get(e.customerId) ?? "—" : "—"}</td>
                {!hideCost && (
                  <td className={`${td} text-right font-mono tabular-nums`}>
                    {money(e.amount, cur)}
                    {e.taxAmount > 0 && <p className="text-xs text-slate-400">IVA {money(e.taxAmount, cur)}</p>}
                  </td>
                )}
                <td className={`${td} whitespace-nowrap text-right`}>
                  <span className="inline-flex gap-1">
                    <Link href={`/finance/expenses/${e.id}`} className={btn.small}>{canWrite && !hideCost ? "Editar" : "Ver"}</Link>
                    {canWrite && <RowAction action={deleteExpense} fields={{ id: e.id }} label="Eliminar" tone="danger" />}
                  </span>
                </td>
              </tr>
            ))}
          </Table>
        </Card>

        {canWrite && (
          <Card title="Registrar gasto">
            <ActionForm action={addExpense} className="space-y-3">
              <ExpenseFields opts={opts} d={{ spentOn: defaultDayFor(ym) }} cur={cur} />
              <p className="text-xs text-slate-400">Después de registrarlo, ábrelo para adjuntar la factura o el recibo.</p>
              <SubmitButton className={btn.primary}>Registrar gasto</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
