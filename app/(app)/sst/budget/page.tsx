import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, Field, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { coMonth, coYear } from "@/lib/apps/sst/dates";
import { budgetMonth, budgetToDate, getBudget, MONTHS } from "@/lib/apps/sst/management";
import { deleteBudgetItem, loadSstTemplate, saveBudget, saveBudgetGoal } from "../actions";

export const metadata = { title: "Presupuesto SST" };

const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)} %`);

/** Presupuesto del SG-SST: lo programado y lo ejecutado por ítem y por mes (Res. 0312/2019 est. 1.1.3). */
export default async function Budget({ searchParams }: PageProps<"/sst/budget">) {
  const ctx = await requireModule("sst", "sst.read");
  const sp = await searchParams;
  const now = new Date();
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : coYear(now);
  const found = await getBudget(ctx.db, year);
  const b = found?.data ?? null;
  const canWrite = ctx.can("sst.write") && found?.rec.status !== "void";
  const toMonth = year < coYear(now) ? 12 : year > coYear(now) ? 0 : coMonth(now) + 1;
  const ytd = budgetToDate(b, toMonth), total = budgetToDate(b, 12);
  const goal = b?.goal ?? 90;
  const editing = typeof sp.item === "string" ? (sp.item === "new" ? { id: "", category: "", item: "", planned: Array(12).fill(0), spent: Array(12).fill(0) } : b?.items.find((i) => i.id === sp.item)) : undefined;
  const categories = [...new Set((b?.items ?? []).map((i) => i.category))];
  const sum = (xs: number[]) => xs.reduce((a, v) => a + (Number(v) || 0), 0);

  return (
    <>
      <PageHeader title={`Presupuesto SST ${year}`}
        subtitle="Recursos financieros del SG-SST: programa cada ítem por mes y registra lo ejecutado. La ejecución se compara solo con lo programado hasta la fecha."
        actions={<>
          <Link href={`/sst/budget?year=${year - 1}`} className={btn.secondary}>← {year - 1}</Link>
          <Link href={`/sst/budget?year=${year + 1}`} className={btn.secondary}>{year + 1} →</Link>
          {canWrite && <Link href={`/sst/budget?year=${year}&item=new`} className={btn.primary}>Agregar ítem</Link>}
        </>} />

      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label="Programado en el año" value={money(total.planned)} />
        <Stat label="Ejecutado en el año" value={money(total.spent)} />
        <Stat label="Ejecución a la fecha" value={pct(ytd.pct)} hint={`${money(ytd.spent)} de ${money(ytd.planned)} · meta ${goal} %`} />
        <Stat label="Mes en curso" value={toMonth >= 1 && toMonth <= 12 ? pct(budgetMonth(b, toMonth).pct) : "—"} hint={toMonth >= 1 && toMonth <= 12 ? MONTHS[toMonth - 1] : undefined} />
      </div>

      {editing && canWrite && (
        <Card title={editing.id ? `Editar: ${editing.item}` : "Nuevo ítem"} className="mb-6 border-[var(--ork-violet)]">
          <ActionForm action={saveBudget} className="space-y-4">
            <input type="hidden" name="year" value={year} />
            <input type="hidden" name="itemId" value={editing.id} />
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Categoría">
                <input name="category" list="budget-categories" defaultValue={editing.category} className={input} />
                <datalist id="budget-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
              </Field>
              <Field label="Ítem *" className="sm:col-span-2"><input name="item" required defaultValue={editing.item} className={input} /></Field>
            </div>
            <div className="overflow-x-auto">
              <table className="text-xs">
                <thead><tr><th className="pr-2 text-left text-slate-500" />{MONTHS.map((m) => <th key={m} className="px-1 text-slate-500">{m.slice(0, 3)}</th>)}</tr></thead>
                <tbody>
                  {([["p", "Programado", editing.planned], ["e", "Ejecutado", editing.spent]] as const).map(([k, label, vals]) => (
                    <tr key={k}>
                      <th className="pr-2 text-left font-medium text-slate-600">{label}</th>
                      {MONTHS.map((m, i) => <td key={m} className="px-0.5 py-1"><input name={`${k}.${i + 1}`} inputMode="numeric" defaultValue={vals[i] || ""} aria-label={`${label} ${m}`} className={`${input} w-24 px-2 py-1 text-right`} /></td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex gap-2">
              <SubmitButton className={btn.primary}>Guardar ítem</SubmitButton>
              <Link href={`/sst/budget?year=${year}`} className={btn.secondary}>Cancelar</Link>
            </div>
          </ActionForm>
        </Card>
      )}

      {!b || b.items.length === 0 ? (
        <Card>
          <p className="text-sm text-slate-600">El presupuesto de {year} no tiene ítems.</p>
          {canWrite && (
            <ActionForm action={loadSstTemplate} className="mt-4">
              <input type="hidden" name="year" value={year} />
              <p className="mb-3 text-xs text-slate-500">La plantilla base trae 22 ítems típicos (liderazgo, capacitación, medicina del trabajo, emergencias, EPP, señalización…), sin valores: cada empresa pone los suyos. También carga el plan, los indicadores y los programas si el año no los tiene.</p>
              <SubmitButton className={btn.primary} pendingText="Cargando…">Cargar plantilla base {year}</SubmitButton>
            </ActionForm>
          )}
        </Card>
      ) : (
        <Card padded={false}>
          <Table head={["Ítem", ...MONTHS.map((m) => m.slice(0, 3)), "Total", ""]}>
            {categories.flatMap((cat) => [
              <tr key={`c-${cat}`} className="bg-slate-50"><td colSpan={15} className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">{cat}</td></tr>,
              ...b.items.filter((i) => i.category === cat).map((it) => (
                <tr key={it.id}>
                  <td className={td}>{canWrite ? <Link href={`/sst/budget?year=${year}&item=${it.id}`} className="font-medium hover:text-[var(--ork-violet)]">{it.item}</Link> : it.item}</td>
                  {MONTHS.map((m, i) => (
                    <td key={m} className="px-1 py-2 text-right text-[11px] tabular-nums leading-tight">
                      {it.planned[i] || it.spent[i] ? <><span className="block text-slate-500">{money(it.planned[i])}</span><span className={`block ${it.spent[i] >= it.planned[i] ? "text-emerald-700" : i + 1 < toMonth ? "text-rose-600" : "text-slate-700"}`}>{money(it.spent[i])}</span></> : <span className="text-slate-300">·</span>}
                    </td>
                  ))}
                  <td className="px-2 py-2 text-right text-xs tabular-nums"><span className="block text-slate-500">{money(sum(it.planned))}</span><span className="block font-medium">{money(sum(it.spent))}</span></td>
                  <td className={td}>{canWrite && !it.spent.some((v) => v > 0) && <RowAction action={deleteBudgetItem} fields={{ year: String(year), itemId: it.id }} label="Quitar" tone="danger" />}</td>
                </tr>
              )),
            ])}
            <tr className="bg-slate-50 font-medium">
              <td className={td}>Total del mes</td>
              {MONTHS.map((m, i) => { const s = budgetMonth(b, i + 1); return <td key={m} className="px-1 py-2 text-right text-[11px] tabular-nums leading-tight"><span className="block text-slate-500">{money(s.planned)}</span><span className="block">{money(s.spent)}</span><Badge tone={s.pct == null ? "slate" : s.pct * 100 >= goal ? "emerald" : "amber"}>{pct(s.pct)}</Badge></td>; })}
              <td className="px-2 py-2 text-right text-xs tabular-nums"><span className="block text-slate-500">{money(total.planned)}</span><span className="block">{money(total.spent)}</span></td>
              <td />
            </tr>
          </Table>
          <p className="px-4 py-3 text-xs text-slate-500">En cada mes: arriba lo programado, abajo lo ejecutado. Toca un ítem para editarlo. Un ítem con ejecución no se puede quitar.</p>
        </Card>
      )}

      {canWrite && b && (
        <Card title="Meta de ejecución" className="mt-6 max-w-md">
          <ActionForm action={saveBudgetGoal} className="flex items-end gap-2">
            <input type="hidden" name="year" value={year} />
            <Field label="Meta (%)"><input name="goal" type="number" min={1} max={100} defaultValue={goal} className={input} /></Field>
            <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
          </ActionForm>
        </Card>
      )}
    </>
  );
}
