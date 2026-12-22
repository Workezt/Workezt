import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { campaignAggregate, FORMA_GROUP, suggestionKey, suggestions, type GroupBy } from "@/lib/apps/sst/psychosocial/campaign";
import { RISK_LABEL, RISK_MEANING, STRESS_LABEL, type RiskLevel, type StressLevel } from "@/lib/apps/sst/psychosocial/instruments";
import { planActionsAction } from "../../actions";

export const metadata = { title: "Resultados agregados de la batería psicosocial" };

const GROUPS: { key: GroupBy; label: string }[] = [{ key: "forma", label: "Por forma" }, { key: "area", label: "Por área" }, { key: "position", label: "Por cargo" }];
const CELL: Record<string, string> = {
  "sin-riesgo": "bg-emerald-100 text-emerald-900", "muy-bajo": "bg-emerald-100 text-emerald-900", bajo: "bg-lime-100 text-lime-900",
  medio: "bg-amber-100 text-amber-900", alto: "bg-orange-200 text-orange-900", "muy-alto": "bg-rose-300 text-rose-950",
};
const label = (key: string, l: string) => key === "stress" ? STRESS_LABEL[l as StressLevel] : RISK_LABEL[l as RiskLevel];

/** Mapa de calor por grupo (filas) y dimensión (columnas). Grupos con menos del mínimo se ocultan. */
export default async function Results({ params, searchParams }: PageProps<"/sst/psicosocial/[id]/resultados">) {
  const ctx = await requireModule("sst", "sst.read");
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const c = await ctx.db.psyCampaign.findUnique({ where: { id } });
  if (!c) notFound();
  const groupBy = (GROUPS.find((g) => g.key === sp.g)?.key ?? "forma") as GroupBy;
  const agg = await campaignAggregate(ctx, id, groupBy);
  const sugg = suggestions(agg);
  const hidden = agg.rows.filter((r) => r.suppressed).length;
  const visibleMetrics = agg.metrics.filter((m) => agg.rows.some((r) => !r.suppressed && r.cells[m.key]?.n));

  return (
    <>
      <PageHeader title={`Resultados agregados · ${c.code}`} crumbs={[{ label: "Riesgo psicosocial", href: "/sst/psicosocial" }, { label: c.code, href: `/sst/psicosocial/${id}` }]}
        subtitle={`${agg.completed} personas con la evaluación completa. Cada celda es el puntaje transformado promedio del grupo y su nivel en el baremo de la forma; entre paréntesis, cuántas personas quedaron en riesgo alto o muy alto. Solo se muestran grupos de ${agg.minGroupSize} personas o más.${c.status === "closed" ? " Resultados guardados al cerrar la aplicación." : " La aplicación sigue abierta: los resultados cambian a medida que la gente termina."}`}
        actions={<a href={`/sst/psicosocial/${id}/resultados/csv?g=${groupBy}`} className={btn.secondary}>Descargar CSV</a>} />

      <nav className="mb-4 flex gap-2">
        {GROUPS.map((g) => <Link key={g.key} href={`/sst/psicosocial/${id}/resultados?g=${g.key}`} className={g.key === groupBy ? btn.primary : btn.secondary}>{g.label}</Link>)}
      </nav>

      {hidden > 0 && <p className="mb-4 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">{hidden} {hidden === 1 ? "grupo se oculta" : "grupos se ocultan"} por confidencialidad (menos de {agg.minGroupSize} personas, o para que no se deduzca otro grupo oculto).</p>}

      <Card padded={false} className="mb-6 overflow-x-auto">
        {agg.rows.every((r) => r.suppressed) ? <p className="p-6 text-sm text-slate-500">Todavía no hay grupos con el tamaño mínimo para mostrar resultados.</p> : (
          <table className="min-w-full text-xs">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 bg-white px-3 py-2 text-left font-semibold">Grupo</th>
                {visibleMetrics.map((m) => <th key={m.key} className={`px-2 py-2 text-left align-bottom font-medium ${m.kind === "domain" || m.kind.endsWith("otal") || m.kind === "general" ? "text-slate-900" : "text-slate-500"}`}><span className="block w-28">{m.label}</span></th>)}
              </tr>
            </thead>
            <tbody>
              {agg.rows.map((r) => (
                <tr key={`${r.forma}|${r.group}`} className="border-t border-slate-100">
                  <th className="sticky left-0 z-10 bg-white px-3 py-2 text-left font-medium">
                    {groupBy === "forma" ? r.group : <>{r.group}<span className="block text-[11px] font-normal text-slate-400">Forma {r.forma} · {FORMA_GROUP[r.forma]}</span></>}
                    <span className="block text-[11px] font-normal text-slate-400">{r.suppressed ? `Oculto` : `${r.n} personas`}</span>
                  </th>
                  {visibleMetrics.map((m) => {
                    const cell = r.cells[m.key];
                    if (r.suppressed) return <td key={m.key} className="px-2 py-2 text-slate-300">—</td>;
                    if (!cell?.level) return <td key={m.key} className="px-2 py-2 text-slate-300">No aplica</td>;
                    return (
                      <td key={m.key} className="px-1 py-1">
                        <div className={`rounded px-2 py-1 ${CELL[cell.level]}`} title={label(m.key, cell.level)}>
                          <span className="font-semibold tabular-nums">{String(cell.mean).replace(".", ",")}</span> <span className="opacity-70">({cell.high})</span>
                          <span className="block text-[10px] leading-tight">{label(m.key, cell.level)}</span>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Intervención sugerida" className="lg:col-span-2">
          {sugg.length === 0 ? <p className="text-sm text-slate-500">Ningún grupo visible quedó en riesgo alto o muy alto en esta vista.</p> : (
            <ActionForm action={planActionsAction} className="space-y-3">
              <input type="hidden" name="id" value={id} /><input type="hidden" name="groupBy" value={groupBy} />
              <ul className="max-h-[28rem] space-y-2 overflow-y-auto">
                {sugg.map((s) => (
                  <li key={suggestionKey(s)} className="rounded-lg border border-slate-200 p-3 text-sm">
                    <label className="flex items-start gap-2">
                      {ctx.can("sst.write") && <input type="checkbox" name="keys" value={suggestionKey(s)} defaultChecked className="mt-1" />}
                      <span>
                        <strong>{s.label}</strong> · {label(s.metricKey, s.level)} · Forma {s.forma} · {s.group}
                        <span className="block text-slate-600">{s.action}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {ctx.can("sst.write") && (
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Responsable"><input name="owner" required defaultValue={c.psychologistName} className={input} /></Field>
                  <Field label="Fecha límite"><input type="date" name="dueDate" required className={input} /></Field>
                  <div className="flex items-end"><SubmitButton className={btn.primary}>Crear acciones en el plan del SG-SST</SubmitButton></div>
                </div>
              )}
              <p className="text-xs text-slate-400">Las sugerencias son orientativas (de Workezt). La referencia obligatoria es la Guía Técnica General y los protocolos de la Res. 2764/2022; la psicóloga define el plan de intervención.</p>
            </ActionForm>
          )}
        </Card>
        <Card title="Qué significa cada nivel">
          <ul className="space-y-2 text-xs text-slate-600">
            {(Object.keys(RISK_MEANING) as RiskLevel[]).map((l) => <li key={l}><span className={`mr-1 rounded px-1.5 py-0.5 font-medium ${CELL[l]}`}>{RISK_LABEL[l]}</span>{RISK_MEANING[l]}</li>)}
          </ul>
        </Card>
      </div>
    </>
  );
}
