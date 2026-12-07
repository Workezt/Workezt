import { notFound, redirect } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader } from "@/components/ui";
import { formOf } from "@/lib/apps/sst/catalog";
import { saveRecord } from "../../../actions";
import { FormFields, SignatureInputs } from "../../../_ui/fields";
import { canSee, sstPeople } from "../../../_ui/data";

export const metadata = { title: "Diligenciar formato" };

export default async function NewRecord({ params, searchParams }: PageProps<"/sst/forms/[form]/new">) {
  const ctx = await requireModule("sst", "sst.write");
  const { form } = await params;
  const def = formOf(form);
  if (!def) notFound();
  if (!canSee(ctx, def.key)) redirect("/forbidden?p=sst.confidential");
  const { active } = await sstPeople(ctx);
  // Valores iniciales desde la URL (?f.event=ACC-0001), p. ej. al investigar un accidente
  const sp = await searchParams;
  const initial = Object.fromEntries(def.fields.flatMap((f) => (typeof sp[`f.${f.key}`] === "string" ? [[f.key, String(sp[`f.${f.key}`]).slice(0, 200)]] : [])));
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={def.name} crumbs={[{ label: "Formatos", href: "/sst/forms" }, { label: def.name, href: `/sst/forms/${def.key}` }, { label: "Nuevo" }]}
        subtitle={<span className="text-xs">{def.norm}</span>}
        actions={<Link href={`/sst/forms/${def.key}`} className={btn.secondary}>Volver</Link>} />
      <ActionForm action={saveRecord} className="space-y-5">
        <input type="hidden" name="formKey" value={def.key} />
        <Card><FormFields def={def} values={initial} people={active} /></Card>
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
