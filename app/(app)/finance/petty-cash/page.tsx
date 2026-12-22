import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { localDay } from "@/lib/apps/finance";
import { expenseFormOptions, fundStatus, LOW_FUND_PCT } from "@/lib/apps/expense-reports";
import { createFundAction } from "../reports/actions";
import { MoneyInput } from "../shared";

export const metadata = { title: "Caja menor · Finanzas" };

export default async function PettyCash() {
  const ctx = await requireModule("finance", "finance.read");
  const [funds, opts] = await Promise.all([
    ctx.db.pettyCashFund.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] }),
    expenseFormOptions(ctx),
  ]);
  const status = await fundStatus(ctx.db, funds.map((f) => f.id));
  const cur = ctx.org.currency;
  const canWrite = ctx.can("finance.write");
  const hideCost = ctx.restricted("deny:costs");
  const empName = new Map(opts.employees.map((e) => [e.id, e.name]));
  const banks = opts.journals.filter((j) => j.type === "BANK");

  return (
    <>
      <PageHeader title="Caja menor" subtitle={`Fondos fijos para gastos pequeños en efectivo. Cada vale lleva su soporte; cuando queda menos del ${LOW_FUND_PCT * 100} %, se pide el reembolso.`}
        crumbs={[{ label: "Finanzas", href: "/finance" }]} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Cajas" padded={false} className="lg:col-span-2">
          <Table head={["Caja", "Custodio", "Fondo", "Disponible", "Vales en caja"]} right={[2, 3, 4]} empty={funds.length === 0 && "Aún no hay cajas menores"}>
            {funds.map((f) => {
              const st = status.get(f.id)!;
              return (
                <tr key={f.id}>
                  <td className={td}><Link href={`/finance/petty-cash/${f.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{f.name}</Link>{!f.active && <Badge>Inactiva</Badge>}</td>
                  <td className={td}>{empName.get(f.custodianId) ?? "—"}</td>
                  <td className={`${td} text-right font-mono tabular-nums`}>{hideCost ? "•••" : money(f.amount, cur)}</td>
                  <td className={`${td} text-right font-mono tabular-nums`}>{hideCost ? "•••" : money(st.available, cur)}{st.low && <p><Badge tone="rose">Pide reembolso</Badge></p>}</td>
                  <td className={`${td} text-right`}>{st.vouchers}</td>
                </tr>
              );
            })}
          </Table>
        </Card>
        {canWrite && (
          <Card title="Nueva caja menor">
            <ActionForm action={createFundAction} className="space-y-3">
              <Field label="Nombre *"><input name="name" required className={input} placeholder="Ej. Caja menor sede norte" /></Field>
              <Field label="Custodio *" hint="Quien guarda el efectivo y responde por él">
                <select name="custodianId" required defaultValue="" className={input}>
                  <option value="" disabled>Elige</option>
                  {opts.employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              </Field>
              <Field label="Valor del fondo *"><MoneyInput name="amount" required /></Field>
              <Field label="Tope por vale" hint="Opcional: un gasto más grande no sale de esta caja"><MoneyInput name="maxVoucher" /></Field>
              <Field label="Sale del banco">
                <select name="bankJournalId" defaultValue="" className={input}>
                  <option value="">Banco principal</option>
                  {banks.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
                </select>
              </Field>
              <Field label="Fecha"><input type="date" name="date" defaultValue={localDay()} className={input} /></Field>
              <p className="text-xs text-slate-400">Se crea un diario de caja propio y queda contabilizado el traslado del banco a la caja menor.</p>
              <SubmitButton className={btn.primary}>Crear caja menor</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
