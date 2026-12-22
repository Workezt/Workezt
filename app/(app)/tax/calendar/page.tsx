import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { Badge, btn, Card, PageHeader, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { OBLIGATION_LABEL, obligationLabel, obligations, SUGGESTED_NOTE } from "@/lib/apps/tax/reports";
import { fillDeadlinesAction, saveDeadlineAction } from "../actions";

export const metadata = { title: "Calendario tributario" };

export default async function Calendar({ searchParams }: PageProps<"/tax/calendar">) {
  const ctx = await requireModule("tax", "tax.read");
  const sp = await searchParams;
  const now = new Date();
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : now.getFullYear();
  const { rows, lastDigit, org } = await obligations(ctx, year);
  const canWrite = ctx.can("tax.write");
  const today = new Date(`${now.toLocaleDateString("en-CA", { timeZone: "America/Bogota" })}T00:00:00.000Z`);
  const pendingSuggested = rows.filter((r) => r.suggested && !r.deadline?.dueDate).length;
  const groups = Object.keys(OBLIGATION_LABEL).map((k) => ({ k, rows: rows.filter((r) => r.obligation === k) })).filter((g) => g.rows.length);
  return (
    <>
      <PageHeader title={`Calendario tributario ${year}`}
        subtitle={<>Las fechas las fija cada año el decreto de plazos de la DIAN según el último dígito del NIT{lastDigit ? <> (el de tu empresa: <b>{lastDigit}</b>)</> : ""}, y el municipio para el ICA. Registra cada fecha una vez y Workezt te avisa 15 días antes.</>}
        crumbs={[{ label: "Impuestos", href: "/tax" }, { label: "Calendario" }]}
        actions={<><Link href={`/tax/calendar?year=${year - 1}`} className={btn.secondary}>← {year - 1}</Link><Link href={`/tax/calendar?year=${year + 1}`} className={btn.secondary}>{year + 1} →</Link></>} />
      {!org && <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Completa los datos de la <Link href="/tax/company" className="underline">empresa</Link> para ajustar las obligaciones (periodicidad de IVA e ICA, régimen).</p>}
      {canWrite && pendingSuggested > 0 && (
        <ActionForm action={fillDeadlinesAction} className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
          <input type="hidden" name="year" value={year} />
          <span className="flex-1">Hay {pendingSuggested} fechas nacionales del calendario DIAN para el último dígito de tu NIT. Se llenan como «sugeridas»: verifícalas con el calendario oficial; puedes cambiarlas a mano.</span>
          <SubmitButton className={btn.secondary} pendingText="Llenando…">Llenar fechas sugeridas</SubmitButton>
        </ActionForm>
      )}
      <div className="space-y-6">
        {groups.map((g) => (
          <Card key={g.k} title={obligationLabel(g.k, org)} padded={false}>
            <Table head={["Periodo", "Vence", "Estado", ""]}>
              {g.rows.map((r) => {
                const d = r.deadline;
                const filed = !!d?.filedAt;
                const overdue = !filed && d?.dueDate && d.dueDate < today;
                return (
                  <tr key={r.period}>
                    <td className={td}>{r.label}<p className="text-xs text-slate-400">{r.period}</p></td>
                    <td className={td}>
                      {canWrite ? (
                        <ActionForm action={saveDeadlineAction} className="flex items-center gap-1">
                          <input type="hidden" name="obligation" value={r.obligation} /><input type="hidden" name="period" value={r.period} />
                          <input type="date" name="dueDate" defaultValue={d?.dueDate?.toISOString().slice(0, 10) ?? ""} className="rounded-full border border-slate-300 px-3 py-1 text-xs" aria-label="Fecha de vencimiento" />
                          <SubmitButton className={btn.small} pendingText="…">Guardar</SubmitButton>
                        </ActionForm>
                      ) : d?.dueDate ? date(d.dueDate) : "—"}
                      {r.autoFilled && <p className="mt-1 text-xs text-amber-700">{SUGGESTED_NOTE}</p>}
                      {!d?.dueDate && r.suggested && <p className="mt-1 text-xs text-slate-400">Fecha DIAN sugerida: {r.suggested}</p>}
                    </td>
                    <td className={td}>{filed ? <Badge tone="emerald">Presentada {date(d!.filedAt)}{d!.filingNumber ? ` · N.º ${d!.filingNumber}` : ""}</Badge> : overdue ? <Badge tone="rose">Vencida</Badge> : d?.dueDate ? <Badge tone="amber">Pendiente</Badge> : <Badge>Sin fecha</Badge>}</td>
                    <td className={td}>{canWrite && <RowAction action={saveDeadlineAction} fields={{ obligation: r.obligation, period: r.period, filed: filed ? "0" : "1" }} label={filed ? "Deshacer" : "Marcar presentada"} />}</td>
                  </tr>
                );
              })}
            </Table>
          </Card>
        ))}
      </div>
    </>
  );
}
