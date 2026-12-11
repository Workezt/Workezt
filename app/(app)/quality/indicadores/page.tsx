import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { computeIndicators, lastMonths, manualIndicators, type IndicatorResult } from "@/lib/apps/quality/indicators";
import { saveQualityGoals } from "../actions";
import { Spark } from "../_ui/spark";

export const metadata = { title: "Indicadores del SGC" };

const MONTH = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const STATUS: Record<IndicatorResult["status"], { label: string; tone: string }> = {
  ok: { label: "Cumple", tone: "emerald" }, warn: { label: "Cerca de la meta", tone: "amber" }, bad: { label: "No cumple", tone: "rose" }, none: { label: "Sin datos", tone: "slate" },
};
const fmt = (v: number | null, unit: string) => (v === null || !Number.isFinite(v) ? "—" : `${v.toLocaleString("es-CO", { maximumFractionDigits: 1 })}${unit === "%" ? " %" : ""}`);

/** Indicadores del SGC (ISO 9001:2015 9.1): automáticos desde los registros y medidos a mano, con meta y tendencia. */
export default async function QualityIndicators() {
  const ctx = await requireModule("quality", "quality.read");
  const [auto, manual, processes] = await Promise.all([
    computeIndicators(ctx),
    manualIndicators(ctx),
    ctx.db.qualityProcess.findMany({ select: { id: true, code: true } }),
  ]);
  const months = lastMonths();
  const labels = months.map((m) => `${MONTH[Number(m.slice(5)) - 1]} ${m.slice(2, 4)}`);
  const pcode = new Map(processes.map((p) => [p.id, p.code]));
  const measured = auto.filter((i) => i.status !== "none");
  const canWrite = ctx.can("quality.write");

  return (
    <>
      <PageHeader title="Indicadores del SGC"
        subtitle="NTC-ISO 9001:2015 numeral 9.1 · se calculan solos con los registros de los últimos 12 meses. Los que no salen de la app se registran con el formato «Medición y análisis de indicador»."
        actions={canWrite && <Link href="/quality/forms/medicion/new" className={btn.primary}>Registrar medición</Link>} />

      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label="Con datos" value={`${measured.length} de ${auto.length}`} hint="Indicadores automáticos" />
        <Stat label="Cumplen la meta" value={measured.filter((i) => i.status === "ok").length} />
        <Stat label="No cumplen" value={measured.filter((i) => i.status === "bad").length} hint="Analiza la causa y abre una acción" />
        <Stat label="Medidos a mano" value={manual.length} hint={`${manual.filter((m) => !m.meets).length} fuera de meta`} />
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {auto.map((i) => (
          <Card key={i.key} className="flex flex-col">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-semibold text-[var(--ork-ink)]">{i.label}</p>
                <p className="text-xs text-slate-400">Numeral {i.clause}</p>
              </div>
              <Badge tone={STATUS[i.status].tone}>{STATUS[i.status].label}</Badge>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="font-display text-3xl font-bold text-[var(--ork-ink)]">{fmt(i.value, i.unit)}</span>
              <span className="text-xs text-slate-500">{i.unit === "#" && i.monthly ? "promedio por mes · " : ""}meta {i.better === "up" ? "≥" : "≤"} {fmt(i.goal, i.unit)}{i.unit === "#" && i.monthly ? " por mes" : ""}</span>
            </div>
            {i.monthly ? <div className="mt-2"><Spark values={i.months} goal={i.goal} unit={i.unit} labels={labels} /></div> : <div className="mt-2 h-12" />}
            <p className="mt-2 text-xs text-slate-500">{i.formula}</p>
            <div className="mt-auto flex items-center justify-between gap-2 pt-3 text-xs">
              <span className="text-slate-400">{i.unit === "#" && i.monthly ? `${i.n} ${i.n === 1 ? "registro" : "registros"} en 12 meses` : `${i.n} ${i.n === 1 ? "dato" : "datos"}`}</span>
              <span className="flex gap-3">
                {i.form && <Link href={`/quality/forms/${i.form}`} className="text-[var(--ork-violet)] hover:underline">Ver registros</Link>}
                {!i.form && <Link href="/quality/nc" className="text-[var(--ork-violet)] hover:underline">Ver no conformidades</Link>}
                {canWrite && i.status === "bad" && <Link href={`/quality/new?${new URLSearchParams({ title: `Indicador fuera de meta: ${i.label}`, origin: "Indicador fuera de meta", description: `Resultado ${fmt(i.value, i.unit)} frente a la meta ${fmt(i.goal, i.unit)} (últimos 12 meses).` })}`} className="text-rose-700 hover:underline">Abrir acción</Link>}
              </span>
            </div>
          </Card>
        ))}
      </div>

      <h2 className="mb-3 mt-10 font-display text-lg font-bold text-[var(--ork-ink)]">Indicadores medidos a mano</h2>
      <Card padded={false}>
        <Table head={["Indicador", "Proceso", "Último periodo", "Resultado", "Meta", "Estado", "Tendencia"]} empty={manual.length === 0 && "Registra objetivos de calidad e indicadores de proceso con el formato «Medición y análisis de indicador»"}>
          {manual.map((m) => {
            return (
              <tr key={m.id}>
                <td className={td}><Link href={`/quality/records/${m.id}`} className="font-medium hover:text-[var(--ork-violet)]">{m.name}</Link></td>
                <td className={td}>{m.processId ? pcode.get(m.processId) ?? "—" : "—"}</td>
                <td className={td}>{m.period}</td>
                <td className={td}>{fmt(m.value, m.unit)}{m.unit && m.unit !== "%" ? ` ${m.unit.toLowerCase()}` : ""}</td>
                <td className={td}>{m.better === "up" ? "≥" : "≤"} {fmt(m.goal, m.unit)}</td>
                <td className={td}><Badge tone={m.meets ? "emerald" : "rose"}>{m.meets ? "Cumple" : "No cumple"}</Badge></td>
                <td className={`${td} w-48`}><Spark values={m.history} goal={Number.isFinite(m.goal) ? m.goal : null} unit={m.unit === "%" ? "%" : "#"} /></td>
              </tr>
            );
          })}
        </Table>
      </Card>

      {canWrite && (
        <details className="mt-8 rounded-xl border border-slate-200 bg-white px-5 py-4">
          <summary className="cursor-pointer font-medium text-[var(--ork-ink)]">Metas de los indicadores automáticos</summary>
          <p className="mt-1 text-xs text-slate-500">Ajústalas a los objetivos de calidad de tu empresa. Vacío vuelve a la meta sugerida.</p>
          <ActionForm action={saveQualityGoals} className="mt-4 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {auto.map((i) => (
                <label key={i.key} className="block text-sm">
                  <span className="mb-1 block text-xs font-medium text-slate-600">{i.label} ({i.better === "up" ? "mínimo" : "máximo"}{i.unit === "%" ? ", %" : ""})</span>
                  <input name={`goal.${i.key}`} type="number" step="0.1" min={0} max={i.unit === "%" ? 100 : undefined} defaultValue={i.goal} className={input} />
                </label>
              ))}
            </div>
            <SubmitButton className={btn.secondary}>Guardar metas</SubmitButton>
          </ActionForm>
        </details>
      )}
    </>
  );
}
