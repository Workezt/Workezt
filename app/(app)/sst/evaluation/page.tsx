import { Fragment } from "react";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { coDate as date, coYear } from "@/lib/apps/sst/dates";
import { defaultEvalYear, EVAL_KEY, type EvalData } from "@/lib/apps/sst/engine";
import { BAND_ACTION, BAND_TONE, CYCLE_OF_GROUP, itemsFor, scoreEvaluation, suggestTier, tierReason, TIERS, type Tier } from "@/lib/apps/sst/standards";
import { createImprovementPlan, submitEvaluation } from "../actions";
import { LIVE, sstPeople } from "../_ui/data";

export const metadata = { title: "Estándares mínimos SG-SST" };

const ANSWERS = [["cumple", "Cumple"], ["no_cumple", "No cumple"], ["no_aplica", "No aplica"]] as const;

export default async function Evaluation({ searchParams }: PageProps<"/sst/evaluation">) {
  const ctx = await requireModule("sst", "sst.read");
  const sp = await searchParams;
  const [history, { active }] = await Promise.all([
    ctx.db.sstRecord.findMany({ where: { formKey: EVAL_KEY, ...LIVE }, orderBy: { createdAt: "desc" }, take: 60 }),
    sstPeople(ctx),
  ]);
  // El resultado oficial es la última autoevaluación completa (cerrada); las incompletas se ven en el historial
  const shown = (typeof sp.id === "string" && history.find((h) => h.id === sp.id)) || history.find((h) => h.status === "closed") || history[0];
  const shownData = shown?.data as (EvalData & { year: number }) | undefined;
  // Tamaño sugerido: trabajadores activos y la clase de riesgo ARL más alta entre ellos (Res. 0312 art. 3, 9 y 16)
  const maxRisk = active.reduce((m, e) => Math.max(m, e.arlRiskLevel ?? 1), 1);
  const suggested = suggestTier(active.length, maxRisk);
  const tier: Tier = (["7", "21", "60"].includes(String(sp.tier)) ? String(sp.tier) : suggested) as Tier;
  const now = new Date();
  const thisYear = coYear(now);
  const years = Array.from({ length: Math.min(6, thisYear - 2018) }, (_, i) => thisYear - i);
  const prev = history.find((h) => (h.data as unknown as EvalData).tier === tier)?.data as unknown as EvalData | undefined;
  const items = itemsFor(tier);
  const result = shownData ? scoreEvaluation(shownData.tier, shownData.answers) : null;
  const groups = shownData?.tier === "60" ? [...new Set(itemsFor("60").map((i) => i.group!))] : [];
  const canWrite = ctx.can("sst.write");

  return (
    <>
      <PageHeader title="Estándares mínimos del SG-SST" subtitle="Autoevaluación anual según la Resolución 0312 de 2019. El resultado se reporta a la ARL y define si se necesita plan de mejoramiento." />

      {shown && shownData && result && (
        <div className="mb-6 grid gap-6 lg:grid-cols-[20rem_1fr]">
          <Card>
            <div className="flex items-start justify-between gap-2">
              <p className="text-xs uppercase tracking-wide text-slate-500">{shown.code} · Año {shownData.year ?? coYear(shown.date)} · {date(shown.date)}</p>
              <Link href={`/print/sst/evaluation/${shown.id}`} target="_blank" className={btn.small}>Imprimir</Link>
            </div>
            <p className="mt-2 text-5xl font-semibold tabular-nums text-[var(--ork-ink)]">{result.score}%</p>
            <div className="mt-2"><Badge tone={BAND_TONE[result.band]}>{result.label}</Badge></div>
            <p className="mt-3 text-sm text-slate-600">{BAND_ACTION[result.band]}</p>
            <p className="mt-2 text-xs text-slate-500">La autoevaluación y el plan de mejoramiento se registran cada año en la plataforma del Fondo de Riesgos Laborales del Ministerio del Trabajo, en las fechas que fije su circular (Res. 0312/2019 art. 28).</p>
            <p className="mt-3 text-xs text-slate-400">{TIERS.find((t) => t.key === shownData.tier)?.label} · {result.answered} de {result.total} ítems calificados</p>
          </Card>
          <Card title={result.failing.length ? `No cumple (${result.failing.length})` : result.unanswered.length ? "Sin ítems que no cumplan" : "Sin pendientes"}>
            {shown.status !== "closed" && <p role="status" className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800"><Badge tone="amber">Incompleta</Badge> Faltan {result.unanswered.length} ítems por calificar: no cuenta como el resultado oficial del año.</p>}
            {groups.length > 0 && (
              <div className="mb-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                {groups.map((g) => {
                  const gi = itemsFor("60").filter((i) => i.group === g);
                  const max = gi.reduce((a, i) => a + i.weight, 0);
                  const got = gi.reduce((a, i) => a + (["cumple", "no_aplica"].includes(shownData.answers[i.code] ?? "") ? i.weight : 0), 0);
                  return <div key={g} className="rounded-lg bg-slate-50 px-3 py-2 text-xs"><p className="text-slate-500">{CYCLE_OF_GROUP[g]} · {g}</p><p className="mt-1 text-base font-semibold tabular-nums">{got} / {max}</p></div>;
                })}
              </div>
            )}
            <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
              {itemsFor(shownData.tier).filter((i) => result.failing.includes(i.code)).map((i) => (
                <li key={i.code}><span className="font-mono text-xs text-slate-400">{i.code}</span> {i.name} <span className="text-xs text-slate-400">({i.weight} pts)</span></li>
              ))}
            </ul>
            {result.unanswered.length > 0 && (
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer text-slate-500">Sin evaluar ({result.unanswered.length}) · no suman ni generan acciones</summary>
                <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-slate-500">
                  {itemsFor(shownData.tier).filter((i) => result.unanswered.includes(i.code)).map((i) => <li key={i.code}><span className="font-mono text-xs text-slate-400">{i.code}</span> {i.name}</li>)}
                </ul>
              </details>
            )}
            {canWrite && result.failing.length > 0 && (
              <ActionForm action={createImprovementPlan} className="mt-4 flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4">
                <input type="hidden" name="id" value={shown.id} />
                <Field label="Responsable del plan"><input name="owner" required className={input} /></Field>
                <Field label="Fecha límite"><input type="date" name="dueDate" required className={input} /></Field>
                <SubmitButton className={btn.secondary}>Crear plan de mejoramiento</SubmitButton>
              </ActionForm>
            )}
          </Card>
        </div>
      )}

      {canWrite && (
        <Card title="Nueva autoevaluación">
          <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-slate-500">Tamaño de la empresa:</span>
            {TIERS.map((t) => (
              <Link key={t.key} href={`/sst/evaluation?tier=${t.key}${shown ? `&id=${shown.id}` : ""}`} className={`rounded-full px-3 py-1 text-xs ${tier === t.key ? "bg-[var(--ork-ink)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{t.label}</Link>
            ))}
          </div>
          <p className="mb-4 text-xs text-slate-500">Sugerido: <b>{TIERS.find((t) => t.key === suggested)?.label}</b>. {tierReason(active.length, maxRisk)}{tier !== suggested && " Elegiste otro tamaño: verifica que corresponda a la empresa."}</p>
          <ActionForm action={submitEvaluation} className="space-y-4">
            <input type="hidden" name="tier" value={tier} />
            <Field label="Año evaluado" className="max-w-40">
              <select name="year" defaultValue={String(defaultEvalYear(now))} className={input}>
                {years.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </Field>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500"><th className="px-2 py-2">Ítem</th><th className="px-2 py-2">Estándar</th><th className="px-2 py-2 text-right">Valor</th><th className="px-2 py-2">Calificación</th><th className="px-2 py-2">Evidencia o justificación</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((i, idx) => (
                    <Fragment key={i.code}>
                      {i.group && i.group !== items[idx - 1]?.group && (
                        <tr><td colSpan={5} className="bg-slate-50 px-2 py-1.5 text-xs font-semibold text-slate-600">{CYCLE_OF_GROUP[i.group]} · {i.group}</td></tr>
                      )}
                      <tr>
                        <td className="px-2 py-2 font-mono text-xs text-slate-500">{i.code}</td>
                        <td className="px-2 py-2">{i.name}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{i.weight}</td>
                        <td className="whitespace-nowrap px-2 py-2 text-xs">
                          {ANSWERS.map(([v, l]) => <label key={v} className="mr-3 inline-flex items-center gap-1"><input type="radio" name={`a.${i.code}`} value={v} defaultChecked={prev?.answers[i.code] === v} />{l}</label>)}
                        </td>
                        <td className="px-2 py-2"><input name={`n.${i.code}`} defaultValue={prev?.notes?.[i.code] ?? ""} className={`${input} py-1 text-xs`} /></td>
                      </tr>
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-slate-400">«No aplica» exige justificación. {tier !== "60" && "Los ítems de la tabla de valores que no aplican al tamaño de la empresa reciben el puntaje máximo (Res. 0312, art. 27)."} Se precargan las respuestas de la última autoevaluación de este tamaño.</p>
            <SubmitButton className={btn.primary}>Guardar autoevaluación</SubmitButton>
          </ActionForm>
        </Card>
      )}

      {history.length > 0 && (
        <Card title="Historial" padded={false} className="mt-6">
          <Table head={["Código", "Año", "Fecha", "Tamaño", "Puntaje", "Calificación", "Estado"]}>
            {history.map((h) => {
              const d = h.data as unknown as EvalData & { year?: number; score: number; band: keyof typeof BAND_TONE };
              return (
                <tr key={h.id} className={h.id === shown?.id ? "bg-slate-50" : ""}>
                  <td className={`${td} font-mono text-xs`}><Link href={`/sst/evaluation?id=${h.id}`} className="hover:text-[var(--ork-violet)]">{h.code}</Link></td>
                  <td className={`${td} tabular-nums`}>{d.year ?? coYear(h.date)}</td>
                  <td className={td}>{date(h.date)}</td>
                  <td className={td}>{d.tier} estándares</td>
                  <td className={`${td} tabular-nums`}>{d.score}%</td>
                  <td className={td}><Badge tone={BAND_TONE[d.band]}>{scoreEvaluation(d.tier, d.answers).label}</Badge></td>
                  <td className={td}>{h.status === "closed" ? <Badge tone="emerald">Completa</Badge> : <Badge tone="amber">Incompleta</Badge>}</td>
                </tr>
              );
            })}
          </Table>
        </Card>
      )}
    </>
  );
}
