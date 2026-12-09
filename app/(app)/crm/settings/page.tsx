import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgUsers } from "@/lib/core/members";
import { getWorkflow } from "@/lib/core/workflow";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { CLOSED, crmConfig } from "@/lib/apps/crm-pipeline";
import { saveCrmSettingsAction } from "../pipeline-actions";
import { redirect } from "next/navigation";
import { crmOwnId } from "@/lib/apps/crm";

export const metadata = { title: "Configuración del CRM" };

export default async function CrmSettings() {
  const ctx = await requireModule("crm", "crm.opportunities.write");
  // La configuración es de toda la empresa: un vendedor limitado a lo suyo no la cambia
  if (crmOwnId(ctx)) redirect("/crm");
  const [cfg, users, wf] = await Promise.all([crmConfig(ctx), orgUsers(ctx), getWorkflow(ctx.db, "opportunity")]);
  const check = "h-4 w-4 accent-[var(--ork-purple)]";
  return (
    <>
      <PageHeader title="Configuración del CRM" subtitle="Cómo trabaja tu equipo comercial. Las etapas del pipeline se editan en Builder → Flujos." />
      <ActionForm action={saveCrmSettingsAction} className="grid gap-6 lg:grid-cols-2">
        <Card title="Probabilidad por etapa">
          <p className="mb-3 text-sm text-stone-600">Con esto se calcula el valor ponderado y el pronóstico. Cada oportunidad puede tener su propia probabilidad.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {(wf?.states ?? []).filter((s) => !CLOSED.includes(s.key)).map((s) => (
              <Field key={s.key} label={`${s.label} (%)`}><input name={`p_${s.key}`} type="number" min="0" max="100" defaultValue={cfg.stageProbability[s.key] ?? 10} className={input} /></Field>
            ))}
          </div>
          {ctx.can("studio.manage") && <p className="mt-3 text-xs"><Link href="/studio/workflows" className="underline">Editar etapas y transiciones →</Link></p>}
        </Card>

        <Card title="Prospectos y asignación">
          <div className="space-y-3 text-sm">
            <label className="flex items-start gap-2"><input type="checkbox" name="useLeads" defaultChecked={cfg.useLeads} className={check} /><span><b>Usar prospectos.</b> Lo que llega (web, llamadas, ferias) entra como prospecto y se califica antes de pasar al pipeline.</span></label>
            <label className="flex items-start gap-2"><input type="checkbox" name="autoAssign" defaultChecked={cfg.autoAssign} className={check} /><span><b>Asignación automática en turno</b> de lo que entra sin responsable (formularios web, alta sin vendedor).</span></label>
            <fieldset className="rounded-xl border border-[var(--ork-rule)] p-3">
              <legend className="px-1 text-xs font-medium text-stone-600">Reciben en turno</legend>
              <div className="grid gap-1 sm:grid-cols-2">{users.map((u) => <label key={u.id} className="flex items-center gap-2"><input type="checkbox" name="assignUserIds" value={u.id} defaultChecked={cfg.assignUserIds.includes(u.id)} className={check} />{u.name}</label>)}</div>
            </fieldset>
            <label className="flex items-start gap-2"><input type="checkbox" name="winOnOrder" defaultChecked={cfg.winOnOrder} className={check} /><span>Marcar <b>ganada</b> la oportunidad cuando su cotización se convierte en pedido.</span></label>
            <Field label="Días sin actividad para marcarla como estancada"><input name="staleDays" type="number" min="1" max="365" defaultValue={cfg.staleDays} className={`${input} max-w-32`} /></Field>
          </div>
        </Card>

        <Card title="Motivos de pérdida">
          <p className="mb-2 text-sm text-stone-600">Uno por línea. Se piden al marcar una oportunidad como perdida y alimentan el análisis.</p>
          <textarea name="lostReasons" rows={8} defaultValue={cfg.lostReasons.join("\n")} className={input} />
        </Card>
        <Card title="Orígenes">
          <p className="mb-2 text-sm text-stone-600">Uno por línea. De dónde llegan los negocios (para saber qué canal vende).</p>
          <textarea name="sources" rows={8} defaultValue={cfg.sources.join("\n")} className={input} />
        </Card>
        <div className="lg:col-span-2"><SubmitButton className={btn.primary}>Guardar configuración</SubmitButton></div>
      </ActionForm>
    </>
  );
}
