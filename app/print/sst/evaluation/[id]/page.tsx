import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { PrintButton } from "@/components/print-button";
import { coDate, coYear } from "@/lib/apps/sst/dates";
import { EVAL_KEY, type EvalData } from "@/lib/apps/sst/engine";
import { BAND_ACTION, CYCLE_OF_GROUP, itemsFor, scoreEvaluation, TIERS } from "@/lib/apps/sst/standards";

export const metadata = { title: "Autoevaluación de estándares mínimos" };

const th = "border border-stone-400 bg-stone-100 px-2 py-1 text-left font-semibold";
const tc = "border border-stone-300 px-2 py-1 align-top";
const ANSWER = { cumple: "Cumple", no_cumple: "No cumple", no_aplica: "No aplica" } as const;

/** Autoevaluación de estándares mínimos (Res. 0312 de 2019) lista para imprimir, firmar o anexar al reporte a la ARL. */
export default async function PrintEvaluation({ params }: PageProps<"/print/sst/evaluation/[id]">) {
  const ctx = await requireModule("sst", "sst.read");
  const { id } = await params;
  const rec = await ctx.db.sstRecord.findUnique({ where: { id } });
  if (!rec || rec.formKey !== EVAL_KEY) notFound();
  const d = rec.data as unknown as EvalData & { year?: number };
  const items = itemsFor(d.tier);
  const s = scoreEvaluation(d.tier, d.answers);
  const outside = d.tier === "60" ? 0 : Math.round((100 - items.reduce((a, i) => a + i.weight, 0)) * 100) / 100;
  return (
    <main className="mx-auto max-w-[900px] bg-white p-8 text-xs text-stone-900 print:p-0">
      <header className="mb-5 flex items-end justify-between gap-4 border-b-2 border-stone-800 pb-2">
        <div>
          <p className="uppercase tracking-widest text-stone-500">{ctx.org.name} · Sistema de Gestión de SST</p>
          <h1 className="font-display text-2xl leading-tight">Autoevaluación de estándares mínimos {d.year ?? coYear(rec.date)}</h1>
          <p className="mt-1">Código {rec.code} · {coDate(rec.date)} · Resolución 0312 de 2019 · {TIERS.find((t) => t.key === d.tier)?.label}{rec.status === "void" ? " · ANULADA" : ""}</p>
        </div>
        <span className="print:hidden"><PrintButton /></span>
      </header>
      <table className="mb-4 w-full border-collapse">
        <thead><tr><th className={th}>Ítem</th><th className={th}>Estándar</th><th className={`${th} text-right`}>Valor</th><th className={th}>Calificación</th><th className={`${th} text-right`}>Puntaje</th><th className={th}>Evidencia o justificación</th></tr></thead>
        <tbody>
          {items.map((i, idx) => {
            const a = d.answers[i.code];
            const got = a === "cumple" || a === "no_aplica" ? i.weight : 0;
            return [
              i.group && i.group !== items[idx - 1]?.group ? <tr key={`${i.code}-g`}><td colSpan={6} className={`${tc} bg-stone-50 font-semibold`}>{CYCLE_OF_GROUP[i.group]} · {i.group}</td></tr> : null,
              <tr key={i.code} className="break-inside-avoid">
                <td className={`${tc} font-mono`}>{i.code}</td>
                <td className={tc}>{i.name}</td>
                <td className={`${tc} text-right tabular-nums`}>{i.weight}</td>
                <td className={tc}>{a ? ANSWER[a] : "Sin calificar"}</td>
                <td className={`${tc} text-right tabular-nums`}>{got}</td>
                <td className={tc}>{d.notes?.[i.code]}</td>
              </tr>,
            ];
          })}
          {outside > 0 && (
            <tr><td className={tc} colSpan={4}>Ítems de la tabla de valores que no aplican al tamaño de la empresa (puntaje máximo, art. 27)</td><td className={`${tc} text-right tabular-nums`}>{outside}</td><td className={tc} /></tr>
          )}
          <tr><td className={`${tc} font-semibold`} colSpan={4}>Total</td><td className={`${tc} text-right font-semibold tabular-nums`}>{s.score}%</td><td className={`${tc} font-semibold`}>{s.label}</td></tr>
        </tbody>
      </table>
      <p className="mb-1"><b>Calificación:</b> menos de 60 % crítico · 60 a 85 % moderadamente aceptable · más de 85 % aceptable (art. 28).</p>
      <p className="mb-1"><b>Qué sigue:</b> {BAND_ACTION[s.band]}</p>
      <p>{s.answered} de {s.total} ítems calificados.</p>
      <footer className="mt-16 grid grid-cols-2 gap-10">
        {["Representante legal", "Responsable del SG-SST"].map((r) => (
          <div key={r} className="border-t border-stone-500 pt-1"><p className="font-medium">{r}</p><p className="text-stone-500">Nombre, firma y fecha</p></div>
        ))}
      </footer>
    </main>
  );
}
