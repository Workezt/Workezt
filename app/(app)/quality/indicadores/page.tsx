import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { computeIndicators, lastMonths, manualIndicators, type IndicatorResult } from "@/lib/apps/quality/indicators";
import { saveQualityGoals } from "../actions";
import { Spark } from "../_ui/spark";

export const metadata = { title: "Metas" };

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
      <PageHeader title="Metas"
        subtitle="Se calculan solas con lo que tu equipo llena (últimos 12 meses). Si una meta se mide por fuera de la app, regístrala con «Registrar una medición». En la norma se llaman «indicadores»."
        actions={canWrite && <Link href="/quality/forms/medicion/new" className={btn.primary}>Registrar una medición</Link>} />

      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label="Con datos" value={`${measured.length} de ${auto.length}`} hint="Metas que se calculan solas" />
        <Stat label="Se cumplen" value={measured.filter((i) => i.status === "ok").length} />
        <Stat label="No se cumplen" value={measured.filter((i) => i.status === "bad").length} hint="Reporta el problema para buscar la causa" />
        <Stat label="Medidas a mano" value={manual.length} hint={`${manual.filter((m) => !m.meets).length} fuera de meta`} />
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {auto.map((i) => (
          <Card key={i.key} className="flex flex-col">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-semibold text-[var(--ork-ink)]" title={`ISO 9001 ${i.clause}`}>{i.label}</p>
              </div>
              <Badge tone={STATUS[i.status].tone}>{STATUS[i.status].label}</Badge>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="font-display text-3xl font-bold text-[var(--ork-ink)]">{fmt(i.value, i.unit)}</span>
              <span className="text-xs text-slate-500">{i.unit === "#" && i.monthly ? "promedio por mes · " : ""}lo esperado: {fmt(i.goal, i.unit)}{i.unit === "#" && i.monthly ? " por mes" : ""} {i.better === "up" ? "o más" : "o menos"}</span>
            </div>
            {i.monthly ? <div className="mt-2"><Spark values={i.months} goal={i.goal} unit={i.unit} labels={labels} /></div> : <div className="mt-2 h-12" />}
            <p className="mt-2 text-xs text-slate-500">{i.formula}</p>
            <div className="mt-auto flex items-center justify-between gap-2 pt-3 text-xs">
              <span className="text-slate-400">{i.unit === "#" && i.monthly ? `${i.n} ${i.n === 1 ? "registro" : "registros"} en 12 meses` : `${i.n} ${i.n === 1 ? "dato" : "datos"}`}</span>
              <span className="flex gap-3">
                {i.form && <Link href={`/quality/forms/${i.form}`} className="text-[var(--ork-violet)] hover:underline">Ver formatos</Link>}
                {!i.form && <Link href="/quality/nc" className="text-[var(--ork-violet)] hover:underline">Ver problemas</Link>}
                {canWrite && i.status === "bad" && <Link href={`/quality/new?${new URLSearchParams({ title: `Meta sin cumplir: ${i.label}`, origin: "Meta sin cumplir", description: `Resultado ${fmt(i.value, i.unit)}; lo esperado era ${fmt(i.goal, i.unit)} (últimos 12 meses).` })}`} className="text-rose-700 hover:underline">Reportar problema</Link>}
              </span>
            </div>
          </Card>
        ))}
      </div>

      <h2 className="mb-3 mt-10 font-display text-lg font-bold text-[var(--ork-ink)]">Metas medidas a mano</h2>
      <Card padded={false}>
        <Table head={["Meta", "Proceso", "Último periodo", "Resultado", "Esperado", "Estado", "Tendencia"]} empty={manual.length === 0 && "Registra objetivos de calidad e indicadores de proceso con el formato «Medición y análisis de indicador»"}>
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
          <summary className="cursor-pointer font-medium text-[var(--ork-ink)]">Cambiar lo esperado de cada meta</summary>
          <p className="mt-1 text-xs text-slate-500">Pon el valor que tu empresa quiere lograr. Si lo dejas vacío, se usa el sugerido.</p>
          <ActionForm action={saveQualityGoals} className="mt-4 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {auto.map((i) => (
                <label key={i.key} className="block text-sm">
                  <span className="mb-1 block text-xs font-medium text-slate-600">{i.label} ({i.better === "up" ? "mínimo" : "máximo"}{i.unit === "%" ? ", %" : ""})</span>
                  <input name={`goal.${i.key}`} type="number" step="0.1" min={0} max={i.unit === "%" ? 100 : undefined} defaultValue={i.goal} className={input} />
                </label>
              ))}
            </div>
            <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
          </ActionForm>
        </details>
      )}
    </>
  );
}
