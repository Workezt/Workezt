import { Badge } from "@/components/ui";
import { RecordView as BaseRecordView, type Person } from "@/components/forms/fields";
import type { FormDef } from "@/lib/apps/sst/catalog";
import { riskOf } from "@/lib/apps/sst/engine";

/** Vistas de formatos del SG-SST: las del motor compartido (components/forms) más el nivel de riesgo GTC 45. */
export { FormFields, SignatureInputs, SignaturesView, fieldText, type Person } from "@/components/forms/fields";

export function RecordView({ def, data, people, print = false }: { def: FormDef; data: Record<string, unknown>; people: Person[]; print?: boolean }) {
  const risk = def.key === "peligro" ? riskOf(data) : null;
  const summary = risk && (
    <div className={`${print ? "border border-stone-300" : "rounded-lg border border-slate-200"} flex flex-wrap items-center gap-4 p-3`}>
      <span>NP = {risk.nd} × {risk.ne} = <b>{risk.np}</b> ({risk.npLabel})</span>
      <span>NR = {risk.np} × {risk.nc} = <b>{risk.nr}</b></span>
      <span>Nivel de riesgo <b>{risk.level}</b></span>
      {print ? <b>{risk.acceptability}</b> : <Badge tone={risk.tone}>{risk.acceptability}</Badge>}
    </div>
  );
  return <BaseRecordView def={def} data={data} people={people} print={print} summary={summary} />;
}
