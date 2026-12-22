import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { ACCOUNT_TYPE_LABEL, ACCOUNT_TYPES, balances, ensureAccounting, groupName, isCostAccount, isDebitNature } from "@/lib/apps/accounting";
import { addAccount, removeAccount, switchAccount } from "../actions";
import { amt } from "../shared";

export const metadata = { title: "Plan de cuentas · Contabilidad" };

export default async function Accounts({ searchParams }: { searchParams: Promise<{ q?: string; type?: string }> }) {
  const ctx = await requireModule("accounting", "accounting.read");
  await ensureAccounting(ctx);
  const { q = "", type = "" } = await searchParams;
  const [accounts, sums] = await Promise.all([
    ctx.db.account.findMany({
      where: {
        ...(type ? { type } : {}),
        ...(q ? { OR: [{ code: { startsWith: q } }, { name: { contains: q, mode: "insensitive" as const } }] } : {}),
      },
      orderBy: { code: "asc" },
    }),
    balances(ctx),
  ]);
  const canWrite = ctx.can("accounting.write");
  // «Ocultar costos»: sin saldo de cuentas de costo (6, 7) ni de resultado del ejercicio (36)
  const hideCosts = ctx.restricted("deny:costs");

  return (
    <>
      <PageHeader title="Plan de cuentas" subtitle="Basado en el PUC colombiano. Agrega subcuentas (p. ej. 111005 Bancolombia) para tener más detalle." crumbs={[{ label: "Contabilidad", href: "/accounting" }, { label: "Plan de cuentas" }]} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title={`${accounts.length} cuenta(s)`} padded={false} className="lg:col-span-2">
          <form method="get" className="flex flex-wrap gap-2 border-b border-slate-100 px-4 py-3">
            <input name="q" defaultValue={q} placeholder="Código o nombre" className={`${input} max-w-56`} />
            <select name="type" defaultValue={type} className={`${input} max-w-44`}><option value="">Todos los tipos</option>{ACCOUNT_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
            <button className={btn.secondary}>Filtrar</button>
          </form>
          <Table head={["Código", "Cuenta", "Tipo", "Saldo", ""]} right={[3]} empty={accounts.length === 0}>
            {accounts.flatMap((a, i) => {
              const g = a.code.slice(0, 2);
              const s = sums.get(a.id) ?? { debit: 0, credit: 0 };
              const bal = isDebitNature(a.type) ? s.debit - s.credit : s.credit - s.debit;
              const rows = [];
              if (i === 0 || accounts[i - 1].code.slice(0, 2) !== g) {
                rows.push(<tr key={`g${g}`} className="bg-slate-50"><td className={`${td} text-xs font-semibold text-slate-600`} colSpan={5}>{g} · {groupName(a.code)}</td></tr>);
              }
              rows.push(
                <tr key={a.id} className={a.active ? "" : "text-slate-400"}>
                  <td className={`${td} font-mono`}>{a.code}</td>
                  <td className={td}>
                    <Link href={`/accounting/reports?r=ledger&account=${a.id}`} className="hover:underline">{a.name}</Link>
                    {a.reconcile && <span className="ml-2"><Badge tone="cyan">Concilia</Badge></span>}
                    {!a.active && <span className="ml-2"><Badge>Inactiva</Badge></span>}
                  </td>
                  <td className={`${td} text-xs`}>{ACCOUNT_TYPE_LABEL[a.type]}</td>
                  <td className={`${td} text-right tabular-nums`}>{hideCosts && isCostAccount(a.code) ? <span className="text-slate-300">—</span> : amt(Math.round(bal * 100) / 100)}</td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {canWrite && <RowAction action={switchAccount} fields={{ id: a.id }} label={a.active ? "Desactivar" : "Activar"} />}
                    {/* Solo se borra lo que nunca tuvo movimientos; lo demás se desactiva */}
                    {canWrite && !sums.has(a.id) && <RowAction action={removeAccount} fields={{ id: a.id }} label="Borrar" tone="danger" />}
                  </td>
                </tr>,
              );
              return rows;
            })}
          </Table>
        </Card>
        {canWrite && (
          <Card title="Nueva cuenta">
            <ActionForm action={addAccount} className="space-y-3">
              <Field label="Código *" hint="Solo números, mínimo 4 dígitos. Ej. 111005. El primer dígito define el tipo (1 activo, 2 pasivo, 3 patrimonio, 4 ingreso, 5-7 gasto o costo)."><input name="code" required inputMode="numeric" className={input} /></Field>
              <Field label="Nombre *"><input name="name" required className={input} placeholder="Ej. Bancolombia cuenta corriente" /></Field>
              <Field label="Tipo *"><select name="type" required className={input}>{ACCOUNT_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></Field>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="reconcile" /> Se concilia (cartera, proveedores, anticipos)</label>
              <SubmitButton className={btn.primary}>Crear cuenta</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
