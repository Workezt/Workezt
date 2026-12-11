import { PLAIN, titleOf } from "@/lib/apps/quality/guide";
import { notFound, redirect } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader } from "@/components/ui";
import { FormFields, SignatureInputs } from "@/components/forms/fields";
import { formOf } from "@/lib/apps/quality/catalog";
import { qualityLookups } from "@/lib/apps/quality/records";
import { managementReviewDraft } from "@/lib/apps/quality/review";
import { saveQualityRecord } from "../../../actions";
import { qualityPeople, canSeeForm } from "../../../_ui/data";

export const metadata = { title: "Llenar formato" };

export default async function NewQualityRecord({ params, searchParams }: PageProps<"/quality/forms/[form]/new">) {
  const ctx = await requireModule("quality", "quality.write");
  const { form } = await params;
  const def = formOf(form);
  if (!def) notFound();
  if (!canSeeForm(ctx, def.key)) redirect("/forbidden?p=quality.confidential");
  const [{ active }, lookups] = await Promise.all([qualityPeople(ctx), qualityLookups(ctx)]);
  // Valores iniciales desde la URL (?f.project=…), p. ej. al pasar del brief a producción
  const sp = await searchParams;
  const fromUrl = Object.fromEntries(def.fields.flatMap((f) => (typeof sp[`f.${f.key}`] === "string" ? [[f.key, String(sp[`f.${f.key}`]).slice(0, 200)]] : [])));
  // La revisión por la dirección llega con sus entradas armadas desde los datos del SGC
  const draft = def.key === "revision-direccion" ? await managementReviewDraft(ctx) : null;
  const initial = { ...draft, ...fromUrl };
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={titleOf(def.key, def.name)} crumbs={[{ label: "Formatos", href: "/quality/forms" }, { label: titleOf(def.key, def.name), href: `/quality/forms/${def.key}` }, { label: "Llenar" }]}
        subtitle={<>{PLAIN[def.key]?.what}<br /><span className="text-xs text-slate-400">Nombre oficial: {def.name} · {def.norm}</span></>}
        actions={<Link href={`/quality/forms/${def.key}`} className={btn.secondary}>Volver</Link>} />
      {draft && (
        <div role="status" className="mb-5 rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-sm text-violet-900">
          Ya llenamos la mayor parte con lo que pasó en los últimos 12 meses (formatos, metas y problemas). Revísalo, completa lo que falte y escribe las conclusiones y decisiones de la gerencia.
        </div>
      )}
      <ActionForm action={saveQualityRecord} className="space-y-5">
        <input type="hidden" name="formKey" value={def.key} />
        <Card><FormFields def={def} values={initial} people={active} lookups={lookups} /></Card>
        {def.signatures?.length ? (
          <Card title="Firmas">
            <p className="mb-3 text-xs text-slate-500">Pueden firmar ahora o después desde el registro. También puede imprimirse para firmar en papel.</p>
            <SignatureInputs def={def} />
          </Card>
        ) : null}
        <SubmitButton className={btn.primary}>Guardar registro</SubmitButton>
      </ActionForm>
    </div>
  );
}
