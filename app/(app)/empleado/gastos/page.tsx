import NextLink from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Empty, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { ADVANCE_STATUS, advanceBalances, REPORT_STATUS } from "@/lib/apps/expense-reports";
import { StatusBadge } from "../../finance/reports/ui";
import { MoneyInput, RowAction, day } from "../../finance/shared";
import { NoProfile, portal } from "../_me";
import { myAdvanceAction, myCancelAdvanceAction, myReportAction } from "./actions";

export const metadata = { title: "Mis gastos" };

export default async function MyExpenses() {
  const { ctx, me } = await portal();
  if (!me) return <NoProfile title="Mis gastos" />;
  if (!ctx.hasModule("finance")) return <><PageHeader title="Mis gastos" /><Empty title="Los gastos no están activos en tu empresa." /></>;
  const [advances, reports] = await Promise.all([
    ctx.db.employeeAdvance.findMany({ where: { employeeId: me.id }, orderBy: { createdAt: "desc" }, take: 100 }),
    ctx.db.expenseReport.findMany({ where: { employeeId: me.id }, orderBy: { createdAt: "desc" }, take: 100 }),
  ]);
  const open = await advanceBalances(ctx.db, advances.map((a) => a.id));
  const cur = ctx.org.currency;
  const openAdvances = advances.filter((a) => a.status === "paid");

  return (
    <>
      <PageHeader title="Mis gastos" subtitle="Pide anticipos y legaliza lo que gastaste por la empresa: cada gasto con la foto de su factura o recibo." />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Mis legalizaciones" padded={false}>
            <Table head={["Número", "Nombre", "Estado", "Total", "Saldo"]} right={[3, 4]} empty={reports.length === 0 && "Aún no has legalizado gastos"}>
              {reports.map((r) => (
                <tr key={r.id}>
                  <td className={td}><NextLink href={`/empleado/gastos/${r.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{r.number}</NextLink><p className="text-xs text-slate-400">{day(r.createdAt)}</p></td>
                  <td className={td}>{r.title}{r.status === "rejected" && r.rejectReason && <p className="text-xs text-rose-600">{r.rejectReason}</p>}</td>
                  <td className={td}><StatusBadge map={REPORT_STATUS} status={r.status} /></td>
                  <td className={`${td} text-right font-mono tabular-nums`}>{money(r.total, cur)}</td>
                  <td className={`${td} text-right text-xs`}>{r.status === "approved" ? (Number(r.balance) > 0 ? `Te deben ${money(Number(r.balance), cur)}` : `Devuelves ${money(-Number(r.balance), cur)}`) : "—"}</td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card title="Mis anticipos" padded={false}>
            <Table head={["Número", "Para qué", "Estado", "Valor", "Por legalizar", ""]} right={[3, 4]} empty={advances.length === 0 && "No has pedido anticipos"}>
              {advances.map((a) => (
                <tr key={a.id}>
                  <td className={td}>{a.number}<p className="text-xs text-slate-400">{day(a.requestedOn)}</p></td>
                  <td className={td}>{a.purpose}{a.status === "rejected" && a.rejectReason && <p className="text-xs text-rose-600">{a.rejectReason}</p>}</td>
                  <td className={td}><StatusBadge map={ADVANCE_STATUS} status={a.status} /></td>
                  <td className={`${td} text-right font-mono tabular-nums`}>{money(a.amount, cur)}</td>
                  <td className={`${td} text-right font-mono tabular-nums`}>{a.status === "paid" ? money(open.get(a.id) ?? 0, cur) : "—"}</td>
                  <td className={`${td} text-right`}>{a.status === "requested" && <RowAction action={myCancelAdvanceAction} fields={{ id: a.id }} label="Anular" tone="danger" />}</td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>
        <div className="space-y-6">
          <Card title="Legalizar gastos">
            <ActionForm action={myReportAction} className="space-y-3">
              <Field label="Nombre *"><input name="title" required className={input} placeholder="Ej. Viaje a Medellín" /></Field>
              {openAdvances.length > 0 && (
                <Field label="Contra un anticipo">
                  <select name="advanceId" defaultValue="" className={input}>
                    <option value="">Sin anticipo (lo pagué yo)</option>
                    {openAdvances.map((a) => <option key={a.id} value={a.id}>{a.number} · {a.purpose} · {money(open.get(a.id) ?? 0, cur)}</option>)}
                  </select>
                </Field>
              )}
              <SubmitButton className={btn.primary}>Crear y agregar gastos</SubmitButton>
            </ActionForm>
          </Card>
          <Card title="Pedir anticipo">
            <ActionForm action={myAdvanceAction} className="space-y-3">
              <Field label="Valor *"><MoneyInput name="amount" required /></Field>
              <Field label="Para qué *"><input name="purpose" required className={input} placeholder="Ej. Viáticos visita a Cali" /></Field>
              <SubmitButton className={btn.secondary}>Pedir anticipo</SubmitButton>
            </ActionForm>
          </Card>
        </div>
      </div>
    </>
  );
}
