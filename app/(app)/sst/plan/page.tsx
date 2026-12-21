import Link from "@/components/plink";
import { RowAction } from "@/components/row-action";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { money, num } from "@/lib/ui/format";
import { coDate as date, coDay, coMonth, coMonthStart, coYear } from "@/lib/apps/sst/dates";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { loadSstTemplate, toggleRecord } from "../actions";

export const metadata = { title: "Plan anual de trabajo SG-SST" };

const MONTHS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

/** Plan anual de trabajo: actividades del año con su cronograma y cumplimiento (cerradas = ejecutadas). */
export default async function Plan({ searchParams }: PageProps<"/sst/plan">) {
  const ctx = await requireModule("sst", "sst.read");
  const sp = await searchParams;
  const now = new Date();
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : coYear(now);
  const today = coDay(now);
  const acts = await ctx.db.sstRecord.findMany({
    where: { formKey: "plan", status: { not: "void" }, date: { gte: coMonthStart(year, 0), lt: coMonthStart(year + 1, 0) } },
    orderBy: { date: "asc" },
  });
  const done = acts.filter((a) => a.status === "closed").length;
  // Programadas hasta hoy (en Colombia); una actividad se atrasa al día siguiente de su fecha
  const due = acts.filter((a) => coDay(a.date) <= today);
  const dueDone = due.filter((a) => a.status === "closed").length;
  const budget = acts.reduce((s, a) => s + (Number((a.data as Record<string, unknown>).budget) || 0), 0);
  const canWrite = ctx.can("sst.write");
  return (
    <>
      <PageHeader title={`Plan anual de trabajo ${year}`} subtitle="Actividades del SG-SST con responsable, recursos y fecha. Cierra cada actividad al ejecutarla para medir el cumplimiento."
        actions={<>
          <Link href={`/sst/plan?year=${year - 1}`} className={btn.secondary}>← {year - 1}</Link>
          <Link href={`/sst/plan?year=${year + 1}`} className={btn.secondary}>{year + 1} →</Link>
          {canWrite && <Link href="/sst/forms/plan/new" className={btn.primary}>Agregar actividad</Link>}
        </>} />
      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label="Actividades" value={num(acts.length)} />
        <Stat label="Ejecutadas" value={num(done)} hint={acts.length ? `${Math.round((done / acts.length) * 100)}% del plan` : undefined} />
        <Stat label="Cumplimiento a la fecha" value={due.length ? `${Math.round((dueDone / due.length) * 100)}%` : "—"} hint={`${num(dueDone)} de ${num(due.length)} programadas a hoy`} />
        <Stat label="Presupuesto" value={money(budget)} />
      </div>
      {acts.length === 0 && canWrite && (
        <Card className="mb-6">
          <ActionForm action={loadSstTemplate}>
            <input type="hidden" name="year" value={year} />
            <p className="mb-3 text-sm text-slate-600">El plan {year} está vacío. La plantilla base trae 47 actividades de estructura, proceso y resultado (Res. 0312/2019) y 13 capacitaciones repartidas en el año, además de 15 indicadores, los ítems del presupuesto y 5 programas de gestión. Luego ajusta responsables y meses.</p>
            <SubmitButton className={btn.primary} pendingText="Cargando…">Cargar plantilla base {year}</SubmitButton>
          </ActionForm>
        </Card>
      )}
      <Card padded={false}>
        <Table head={["Actividad", "Ciclo", "Responsable", ...MONTHS, "Estado", ""]} empty={acts.length === 0}>
          {acts.map((a) => {
            const d = a.data as Record<string, string>;
            const late = a.status === "open" && coDay(a.date) < today;
            return (
              <tr key={a.id}>
                <td className={td}><Link href={`/sst/records/${a.id}`} className="font-medium hover:text-[var(--ork-violet)]">{a.title}</Link><p className="text-xs text-slate-400">{date(a.date)}</p></td>
                <td className={td}>{d.cycle}{d.group && <p className="text-xs text-slate-400">{d.group}</p>}</td>
                <td className={td}>{d.owner}</td>
                {MONTHS.map((_, m) => (
                  <td key={m} className="px-0.5 py-2.5 text-center">
                    {coMonth(a.date) === m && <span className={`inline-block h-3 w-5 rounded ${a.status === "closed" ? "bg-emerald-500" : late ? "bg-rose-500" : "bg-amber-400"}`} title={a.status === "closed" ? "Ejecutada" : late ? "Atrasada" : "Programada"} />}
                  </td>
                ))}
                <td className={td}><Badge tone={a.status === "closed" ? "emerald" : late ? "rose" : "amber"}>{a.status === "closed" ? "Ejecutada" : late ? "Atrasada" : "Programada"}</Badge></td>
                <td className={td}>{canWrite && <RowAction action={toggleRecord} fields={{ id: a.id, status: a.status === "closed" ? "open" : "closed" }} label={a.status === "closed" ? "Reabrir" : "Ejecutada"} />}</td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </>
  );
}
