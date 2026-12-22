import { PLAIN, titleOf } from "@/lib/apps/quality/guide";
import { notFound, redirect } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader } from "@/components/ui";
import { FormFields, SignatureInputs } from "@/components/forms/fields";
import { formOf } from "@/lib/apps/quality/catalog";
import { qualityLookups } from "@/lib/apps/quality/records";
import { managementReviewDraft, reviewPeriod } from "@/lib/apps/quality/review";
import { coDate } from "@/lib/apps/sst/dates";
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
  // Reevaluación (riesgos): parte de la valoración anterior, con la fecha de hoy; la anterior queda reemplazada al guardar
  const prevId = def.reevaluable && typeof sp.reevaluar === "string" ? sp.reevaluar : null;
  const prev = prevId ? await ctx.db.qualityRecord.findFirst({ where: { id: prevId, formKey: def.key, status: { notIn: ["void", "superseded"] } } }) : null;
  const fromPrev = prev ? Object.fromEntries(Object.entries(prev.data as Record<string, unknown>).filter(([k]) => !k.startsWith("_") && k !== def.dateField)) : {};
  const initial = { ...draft, ...fromPrev, ...fromUrl };
  const period = draft ? await reviewPeriod(ctx) : null;
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={titleOf(def.key, def.name)} crumbs={[{ label: "Formatos", href: "/quality/forms" }, { label: titleOf(def.key, def.name), href: `/quality/forms/${def.key}` }, { label: "Llenar" }]}
        subtitle={<>{PLAIN[def.key]?.what}<br /><span className="text-xs text-slate-400">Nombre oficial: {def.name} · {def.norm}</span></>}
        actions={<Link href={`/quality/forms/${def.key}`} className={btn.secondary}>Volver</Link>} />
      {draft && (
        <div role="status" className="mb-5 rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-sm text-violet-900">
          Ya llenamos la mayor parte con lo que pasó {period?.lastRvd ? <>desde la revisión anterior ({period.lastRvd.code}, {coDate(period.lastRvd.date)})</> : "en los últimos 12 meses"}: <b>{period?.label}</b> (formatos, metas y problemas). Revísalo, completa lo que falte y escribe las conclusiones y decisiones de la gerencia.
        </div>
      )}
      {prev && (
        <div role="status" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Reevaluación de {prev.code}: ajusta la valoración con lo que pasa hoy. Al guardar, {prev.code} queda como reemplazado y solo cuenta esta nueva valoración.
        </div>
      )}
      <ActionForm action={saveQualityRecord} className="space-y-5">
        <input type="hidden" name="formKey" value={def.key} />
        {prev && <input type="hidden" name="supersedes" value={prev.id} />}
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
