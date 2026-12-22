import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, input, PageHeader } from "@/components/ui";
import { DEFAULT_MAP_110, draft110, MAP_110_KEYS } from "@/lib/apps/tax/forms/f110";
import { BOX_110 } from "@/lib/apps/tax/forms/boxes";
import { filingOf } from "@/lib/apps/tax/forms/common";
import { formsConfig } from "@/lib/apps/tax/forms/settings";
import { DraftView } from "../_ui/draft-view";
import { map110Action } from "../actions";

export const metadata = { title: "Formulario 110 · borrador" };

export default async function Form110({ searchParams }: PageProps<"/tax/forms/110">) {
  const ctx = await requireModule("tax", "tax.read");
  if (ctx.restricted("deny:costs")) return <p className="text-sm text-slate-500">Tu rol no permite ver costos, márgenes ni utilidad (Ocultar costos): el borrador de renta los muestra.</p>;
  const sp = await searchParams;
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : new Date().getFullYear() - 1;
  const [d, cfg] = await Promise.all([draft110(ctx, year), formsConfig(ctx)]);
  // La renta se declara con la primera cuota: el periodo del calendario es el año gravable
  const deadline = await filingOf(ctx, "RENTA", String(year));
  const map = { ...DEFAULT_MAP_110, ...cfg.map110 };
  return (
    <>
      <PageHeader title={`Formulario 110 · año gravable ${year}`} subtitle="Renta y complementario de personas jurídicas" crumbs={[{ label: "Impuestos", href: "/tax" }, { label: "Formularios", href: "/tax/forms" }, { label: "110" }]}
        actions={<><Link href={`/tax/forms/110?year=${year - 1}`} className={btn.secondary}>← {year - 1}</Link><Link href={`/tax/forms/110?year=${year + 1}`} className={btn.secondary}>{year + 1} →</Link></>} />
      <DraftView d={d} deadline={deadline} canWrite={ctx.can("tax.write")} csvHref={`/tax/forms/export?form=110&year=${year}`} />
      <Card title="Cuentas que alimentan cada renglón" className="mt-6">
        <p className="mb-3 text-sm text-slate-600">Prefijos del plan de cuentas (PUC) separados por coma; con «-» delante se restan (por ejemplo «41, -4175»). Cambiarlos no toca la contabilidad: solo el borrador.</p>
        {ctx.can("tax.write") ? (
          <ActionForm action={map110Action} className="grid gap-2 md:grid-cols-2">
            {MAP_110_KEYS.map((k) => (
              <label key={k} className="text-xs text-slate-600">{BOX_110[k as keyof typeof BOX_110].box} · {BOX_110[k as keyof typeof BOX_110].label}
                <input name={k} defaultValue={map[k].join(", ")} className={`${input} w-full`} />
              </label>
            ))}
            <div className="flex gap-2 md:col-span-2"><SubmitButton className={btn.secondary}>Guardar mapeo</SubmitButton></div>
          </ActionForm>
        ) : <ul className="text-sm">{MAP_110_KEYS.map((k) => <li key={k}>{BOX_110[k as keyof typeof BOX_110].label}: {map[k].join(", ") || "—"}</li>)}</ul>}
        {ctx.can("tax.write") && Object.keys(cfg.map110).length > 0 && (
          <ActionForm action={map110Action} className="mt-2"><input type="hidden" name="reset" value="1" /><SubmitButton className={btn.small}>Volver al mapeo por defecto</SubmitButton></ActionForm>
        )}
      </Card>
    </>
  );
}
