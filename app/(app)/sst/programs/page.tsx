import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { coMonth, coMonthStart, coYear } from "@/lib/apps/sst/dates";
import { efficacyOk, monthStats, MONTHS, PROGRAM_KEY, rangeStats, upTo, type ProgramData } from "@/lib/apps/sst/management";
import { loadSstTemplate } from "../actions";

export const metadata = { title: "Programas de gestión SST" };

const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)} %`);

/** Programas de gestión del año: cumplimiento, cubrimiento y eficacia frente a la meta, y avance mes a mes. */
export default async function Programs({ searchParams }: PageProps<"/sst/programs">) {
  const ctx = await requireModule("sst", "sst.read");
  const sp = await searchParams;
  const now = new Date();
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : coYear(now);
  // Hasta el mes anterior: el mes en curso todavía está en ejecución
  const closedMonths = year < coYear(now) ? 12 : year > coYear(now) ? 0 : coMonth(now);
  const recs = await ctx.db.sstRecord.findMany({ where: { formKey: PROGRAM_KEY, status: { not: "void" }, date: { gte: coMonthStart(year, 0), lt: coMonthStart(year + 1, 0) } } });
  const programs = recs.map((r) => ({ id: r.id, code: r.code, p: r.data as unknown as ProgramData })).sort((a, b) => a.p.order - b.p.order);
  const canWrite = ctx.can("sst.write");
  const stats = programs.map((x) => ({ ...x, s: rangeStats(x.p, upTo(closedMonths)) }));
  const below = stats.filter((x) => x.s.compliance != null && x.s.compliance * 100 < x.p.goalCompliance).length;

  return (
    <>
      <PageHeader title={`Programas de gestión ${year}`}
        subtitle="Cada programa con su ficha, actividades por mes e indicadores de cumplimiento, cubrimiento y eficacia. El cumplimiento solo cuenta lo programado; lo ejecutado sin programar se muestra aparte."
        actions={<>
          <Link href={`/sst/programs?year=${year - 1}`} className={btn.secondary}>← {year - 1}</Link>
          <Link href={`/sst/programs?year=${year + 1}`} className={btn.secondary}>{year + 1} →</Link>
          {canWrite && <Link href={`/sst/programs/new?year=${year}`} className={btn.primary}>Nuevo programa</Link>}
        </>} />

      {programs.length === 0 ? (
        <Card>
          <p className="text-sm text-slate-600">No hay programas de gestión en {year}.</p>
          {canWrite && (
            <ActionForm action={loadSstTemplate} className="mt-4">
              <input type="hidden" name="year" value={year} />
              <p className="mb-3 text-xs text-slate-500">La plantilla base trae 5 programas (hábitos saludables, riesgo biomecánico, riesgo psicosocial, auditorías, e inspecciones y mantenimiento), además del plan anual, 15 indicadores y los ítems del presupuesto. Solo carga lo que el año todavía no tenga.</p>
              <SubmitButton className={btn.primary} pendingText="Cargando…">Cargar plantilla base {year}</SubmitButton>
            </ActionForm>
          )}
        </Card>
      ) : (
        <>
          <div className="mb-6 grid gap-3 sm:grid-cols-3">
            <Stat label="Programas" value={String(programs.length)} />
            <Stat label="Bajo la meta de cumplimiento" value={String(below)} hint={closedMonths ? `Hasta ${MONTHS[closedMonths - 1].toLowerCase()}` : "El año no ha empezado"} />
            <Stat label="Actividades programadas en el año" value={String(programs.reduce((a, x) => a + rangeStats(x.p, upTo(12)).programmed, 0))} />
          </div>
          <Card padded={false} className="mb-6">
            <Table head={["Programa", "Cumplimiento", "Cubrimiento", "Eficacia", ""]}>
              {stats.map(({ id, code, p, s }) => {
                const effOk = efficacyOk(p, s.efficacy);
                return (
                  <tr key={id}>
                    <td className={td}><Link href={`/sst/programs/${id}`} className="font-medium hover:text-[var(--ork-violet)]">{p.name}</Link><p className="text-xs text-slate-400">{p.code || code} · {p.owner}</p></td>
                    <td className={td}><Badge tone={s.compliance == null ? "slate" : s.compliance * 100 >= p.goalCompliance ? "emerald" : "rose"}>{pct(s.compliance)}</Badge><p className="text-xs text-slate-400">{s.executed} de {s.programmed} · meta {p.goalCompliance} %</p></td>
                    <td className={td}><Badge tone={s.coverage == null ? "slate" : s.coverage * 100 >= p.goalCoverage ? "emerald" : "amber"}>{pct(s.coverage)}</Badge><p className="text-xs text-slate-400">meta {p.goalCoverage} %</p></td>
                    <td className={td}><Badge tone={effOk == null ? "slate" : effOk ? "emerald" : "rose"}>{s.efficacy == null ? "—" : p.efficacyType === "conteo" ? String(s.efficacy) : pct(s.efficacy)}</Badge><p className="text-xs text-slate-400">{p.efficacyType === "conteo" ? `${p.efficacyOp} ${p.efficacyLimit}` : `meta ${p.goalEfficacy} %`}</p></td>
                    <td className={td}><Link href={`/sst/programs/${id}`} className={btn.small}>Abrir</Link></td>
                  </tr>
                );
              })}
            </Table>
          </Card>
          <Card title="Cumplimiento por mes" padded={false}>
            <Table head={["Programa", ...MONTHS.map((m) => m.slice(0, 3))]}>
              {programs.map(({ id, p }) => (
                <tr key={id}>
                  <td className={td}>{p.name}</td>
                  {MONTHS.map((_, i) => {
                    const s = monthStats(p, i + 1);
                    const tone = !s.programmed ? "text-slate-300" : s.compliance! * 100 >= p.goalCompliance ? "text-emerald-700" : i + 1 <= closedMonths ? "text-rose-600" : "text-slate-500";
                    return <td key={i} className={`px-1 py-2 text-center text-xs tabular-nums ${tone}`}>{s.programmed ? pct(s.compliance) : "·"}</td>;
                  })}
                </tr>
              ))}
            </Table>
          </Card>
        </>
      )}
    </>
  );
}
