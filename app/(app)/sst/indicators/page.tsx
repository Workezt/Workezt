import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader, Stat } from "@/components/ui";
import { num } from "@/lib/ui/format";
import { coMonth, coMonthStart, coYear } from "@/lib/apps/sst/dates";
import { indicators } from "@/lib/apps/sst/engine";
import { indicatorBoard } from "@/lib/apps/sst/management";
import { IndicatorBoard, IndicatorForm } from "./_board";

export const metadata = { title: "Indicadores SG-SST" };

const MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const f2 = (v: number) => v.toLocaleString("es-CO", { maximumFractionDigits: 2 });

/** Indicadores mínimos de SST (Res. 0312 de 2019, art. 30) calculados con accidentes, ausentismo y trabajadores. */
export default async function Indicators({ searchParams }: PageProps<"/sst/indicators">) {
  const ctx = await requireModule("sst", "sst.read");
  const sp = await searchParams;
  const now = new Date();
  const thisYear = coYear(now);
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : thisYear;
  const sixDays = sp.days === "6";
  const [records, emps] = await Promise.all([
    ctx.db.sstRecord.findMany({ where: { formKey: { in: ["accidente", "ausentismo"] }, date: { lt: coMonthStart(year + 1, 0) } }, select: { formKey: true, date: true, data: true, status: true } }),
    ctx.db.employee.findMany({ select: { hireDate: true, terminationDate: true, status: true } }),
  ]);
  const ind = indicators(records, emps, year, { sixDays });
  const board = await indicatorBoard(ctx, year, now);
  const canWrite = ctx.can("sst.write");
  const editing = canWrite && typeof sp.ind === "string" ? (sp.ind === "new" ? "new" : board.find((r) => r.id === sp.ind)) : undefined;
  const months = ind.months.filter((m) => year < thisYear || m.month <= coMonth(now));
  const th = "whitespace-nowrap px-3 py-2 text-right text-[11px] font-medium uppercase tracking-wide text-slate-500";
  const tc = "px-3 py-2 text-right tabular-nums";
  const q = (c: Record<string, string>) => `/sst/indicators?${new URLSearchParams({ year: String(year), days: sixDays ? "6" : "5", ...c })}`;
  return (
    <>
      <PageHeader title={`Indicadores ${year}`} subtitle="Los indicadores del SG-SST con su meta y los mínimos de la Res. 0312 de 2019 (art. 30), calculados con los reportes de accidentes y enfermedad laboral, el ausentismo y los trabajadores vinculados cada mes en Talento humano."
        actions={<>
          <Link href={q({ year: String(year - 1) })} className={btn.secondary}>← {year - 1}</Link>
          <Link href={q({ year: String(year + 1) })} className={btn.secondary}>{year + 1} →</Link>
          <Link href={q({ days: sixDays ? "5" : "6" })} className={btn.secondary}>Semana de {sixDays ? "6" : "5"} días</Link>
        </>} />
      <div className="mb-6 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Accidentes de trabajo" value={num(ind.accidents)} hint={`${num(ind.incidents)} incidentes`} />
        <Stat label="Proporción AT mortales" value={`${f2(ind.mortality)}%`} hint={`${num(ind.fatal)} mortales`} />
        <Stat label="Prevalencia EL" value={f2(ind.prevalence)} hint={`${num(ind.elCases)} casos · por 100.000`} />
        <Stat label="Incidencia EL" value={f2(ind.incidence)} hint={`${num(ind.elNew)} casos nuevos · por 100.000`} />
        <Stat label="Promedio de trabajadores" value={f2(ind.avgWorkers)} />
        <Stat label="Días perdidos por AT" value={num(ind.months.reduce((a, m) => a + m.daysLost, 0))} />
      </div>
      {editing && <IndicatorForm year={year} row={editing === "new" ? undefined : editing} />}
      <IndicatorBoard year={year} rows={board} canWrite={canWrite} />
      <Card title="Indicadores mínimos mensuales" padded={false}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-slate-200">
              <th className={`${th} text-left`}>Mes</th><th className={th}>Trabajadores</th><th className={th}>Accidentes</th><th className={th}>Frecuencia</th>
              <th className={th}>Días incap. + cargados</th><th className={th}>Severidad</th><th className={th}>Días de ausencia</th><th className={th}>Días programados</th><th className={th}>Ausentismo %</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {months.map((m) => (
                <tr key={m.month}>
                  <td className="px-3 py-2">{MONTHS[m.month]}</td>
                  <td className={tc}>{num(m.workers)}</td><td className={tc}>{num(m.accidents)}</td><td className={`${tc} font-semibold`}>{f2(m.frequency)}</td>
                  <td className={tc}>{num(m.daysLost)}</td><td className={`${tc} font-semibold`}>{f2(m.severity)}</td>
                  <td className={tc}>{num(m.absenceDays)}</td><td className={tc}>{num(m.scheduled)}</td><td className={`${tc} font-semibold`}>{f2(m.absenteeism)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card title="Fórmulas" className="mt-6">
        <ul className="space-y-1 text-sm text-slate-600">
          <li><b>Frecuencia de accidentalidad</b> = accidentes de trabajo del mes ÷ trabajadores del mes × 100</li>
          <li><b>Severidad de accidentalidad</b> = (días de incapacidad por AT + días cargados del mes) ÷ trabajadores del mes × 100</li>
          <li><b>Proporción de AT mortales</b> = AT mortales del año ÷ total de AT del año × 100</li>
          <li><b>Prevalencia de enfermedad laboral</b> = casos nuevos y antiguos de EL ÷ promedio de trabajadores × 100.000</li>
          <li><b>Incidencia de enfermedad laboral</b> = casos nuevos de EL ÷ promedio de trabajadores × 100.000</li>
          <li><b>Ausentismo por causa médica</b> = días de ausencia por incapacidad laboral o común del mes ÷ días de trabajo programados del mes × 100</li>
        </ul>
        <p className="mt-3 text-xs text-slate-400">Los datos salen de los formatos <Link href="/sst/forms/accidente" className="underline">Reporte de accidente</Link> y {ctx.can("sst.confidential") ? <Link href="/sst/forms/ausentismo" className="underline">Registro de ausentismo</Link> : "Registro de ausentismo"}. Los días programados no descuentan festivos.</p>
      </Card>
    </>
  );
}
