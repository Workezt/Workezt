import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader } from "@/components/ui";
import { FORMS, DUTIES } from "@/lib/apps/quality/catalog";
import { INDICATORS } from "@/lib/apps/quality/indicators";
import { STANDARDS } from "@/lib/apps/quality/systems";
import { saveQualityStandards } from "../actions";
import { qualityStandards } from "../_ui/data";

export const metadata = { title: "Normas" };

/**
 * Sistema integrado: la empresa marca las normas que maneja. Cada una suma sus formatos, tareas y metas;
 * documentos, auditorías, problemas, matriz legal y revisión de la gerencia son comunes.
 */
export default async function QualityStandards() {
  const ctx = await requireModule("quality", "quality.read");
  const enabled = qualityStandards(ctx);
  const canWrite = ctx.can("quality.write");
  const countOf = (key: string) => ({
    forms: FORMS.filter((f) => (f.standard ?? "iso9001") === key).length,
    duties: DUTIES.filter((d) => (d.standard ?? "iso9001") === key).length,
    goals: INDICATORS.filter((i) => (i.standard ?? "iso9001") === key).length,
  });
  return (
    <>
      <PageHeader title="Normas"
        subtitle="Marca las normas que maneja tu empresa. Cada una suma sus formatos, tareas y metas; los documentos, las auditorías, los problemas, las leyes que aplican y la revisión de la gerencia sirven para todas." />
      <ActionForm action={saveQualityStandards} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          {STANDARDS.map((st) => {
            const c = countOf(st.key);
            const on = enabled.includes(st.key);
            return (
              <Card key={st.key} className="flex flex-col">
                <label className={`flex items-start gap-3 ${st.always || !canWrite ? "" : "cursor-pointer"}`}>
                  <input type="checkbox" name="standard" value={st.key} defaultChecked={on} disabled={st.always || !canWrite}
                    className="mt-1 h-4 w-4 accent-[var(--ork-violet)]" />
                  <span>
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[var(--ork-ink)]">{st.label}</span>
                      <span className="text-xs text-slate-400">{st.short}</span>
                      {st.always ? <Badge tone="violet">Siempre activa</Badge> : on ? <Badge tone="emerald">Activa</Badge> : null}
                    </span>
                    <span className="mt-1 block text-sm text-slate-600">{st.what}</span>
                  </span>
                </label>
                <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600"><span className="font-medium">¿Es obligatoria?</span> {st.law}</p>
                <p className="mt-auto pt-3 text-xs text-slate-500">
                  {c.forms} {c.forms === 1 ? "formato" : "formatos"} · {c.duties} {c.duties === 1 ? "tarea que se repite" : "tareas que se repiten"} · {c.goals} {c.goals === 1 ? "meta" : "metas"}
                  {st.key === "iso45001" && <> · usa <Link href="/sst" className="text-[var(--ork-violet)] hover:underline">SG-SST</Link></>}
                </p>
              </Card>
            );
          })}
        </div>
        {canWrite && <SubmitButton className={btn.primary}>Guardar normas</SubmitButton>}
      </ActionForm>
      <p className="mt-6 text-xs text-slate-400">
        Quitar una norma no borra nada: sus registros siguen en el Historial y vuelven a aparecer si la activas de nuevo.
        Los reportes a la UIAF, las señales de alerta y las declaraciones de conflicto de interés son reservados: solo los ve quien tenga el permiso «Ver información reservada de Calidad».
      </p>
    </>
  );
}
