import { notFound, redirect } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader } from "@/components/ui";
import { formOf, visibleData, visibleDef } from "@/lib/apps/sst/catalog";
import { saveRecord } from "../../../actions";
import { FormFields } from "../../../_ui/fields";
import { canConfidential, canSee, sstPeople } from "../../../_ui/data";

export const metadata = { title: "Editar registro" };

export default async function EditRecord({ params }: PageProps<"/sst/records/[id]/edit">) {
  const ctx = await requireModule("sst", "sst.write");
  const { id } = await params;
  const rec = await ctx.db.sstRecord.findUnique({ where: { id } });
  if (!rec) notFound();
  const def = formOf(rec.formKey);
  if (!def) notFound();
  if (!canSee(ctx, def.key)) redirect("/forbidden?p=sst.confidential");
  if (rec.status !== "open") redirect(`/sst/records/${rec.id}`);
  const { all, active } = await sstPeople(ctx);
  const data = rec.data as Record<string, unknown>;
  // Conserva en las listas a trabajadores ya retirados que estén en el registro
  const used = new Set(Object.values(data).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v): v is string => typeof v === "string"));
  const people = [...active, ...all.filter((p) => p.status === "TERMINATED" && used.has(p.id))];
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={`Editar ${rec.code}`} crumbs={[{ label: def.name, href: `/sst/forms/${def.key}` }, { label: rec.code, href: `/sst/records/${rec.id}` }, { label: "Editar" }]}
        actions={<Link href={`/sst/records/${rec.id}`} className={btn.secondary}>Cancelar</Link>} />
      <ActionForm action={saveRecord} className="space-y-5">
        <input type="hidden" name="id" value={rec.id} />
        {/* Sin sst.confidential no se muestran los campos de salud; al guardar conservan su valor */}
        <Card><FormFields def={visibleDef(def, canConfidential(ctx))} values={visibleData(def, data, canConfidential(ctx))} people={people} /></Card>
        <SubmitButton className={btn.primary}>Guardar cambios</SubmitButton>
      </ActionForm>
    </div>
  );
}
