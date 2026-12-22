import { notFound, redirect } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader } from "@/components/ui";
import { FormFields } from "@/components/forms/fields";
import { formOf } from "@/lib/apps/quality/catalog";
import { qualityLookups } from "@/lib/apps/quality/records";
import { saveQualityRecord } from "../../../actions";
import { qualityPeople, canSeeForm } from "../../../_ui/data";

export const metadata = { title: "Editar formato" };

export default async function EditQualityRecord({ params }: PageProps<"/quality/records/[id]/edit">) {
  const ctx = await requireModule("quality", "quality.write");
  const { id } = await params;
  const rec = await ctx.db.qualityRecord.findUnique({ where: { id } });
  if (!rec) notFound();
  const def = formOf(rec.formKey);
  if (!def) notFound();
  if (!canSeeForm(ctx, def.key)) redirect("/forbidden?p=quality.confidential");
  if (rec.status !== "open") redirect(`/quality/records/${rec.id}`);
  const [{ all, active }, lookups] = await Promise.all([qualityPeople(ctx), qualityLookups(ctx)]);
  const data = rec.data as Record<string, unknown>;
  // Conserva en las listas a trabajadores retirados y procesos inactivos que ya estén en el registro
  const used = new Set(Object.values(data).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v): v is string => typeof v === "string"));
  const people = [...active, ...all.filter((p) => p.status === "TERMINATED" && used.has(p.id))];
  if (rec.processId && !lookups.process?.some((p) => p.value === rec.processId)) {
    const p = await ctx.db.qualityProcess.findUnique({ where: { id: rec.processId }, select: { id: true, code: true, name: true } });
    if (p) lookups.process = [...(lookups.process ?? []), { value: p.id, label: `${p.code} · ${p.name} (retirado)` }];
  }
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={`Editar ${rec.code}`} crumbs={[{ label: def.name, href: `/quality/forms/${def.key}` }, { label: rec.code, href: `/quality/records/${rec.id}` }, { label: "Editar" }]}
        actions={<Link href={`/quality/records/${rec.id}`} className={btn.secondary}>Cancelar</Link>} />
      <ActionForm action={saveQualityRecord} className="space-y-5">
        <input type="hidden" name="id" value={rec.id} />
        <input type="hidden" name="loadedAt" value={rec.updatedAt.toISOString()} />
        <Card><FormFields def={def} values={data} people={people} lookups={lookups} /></Card>
        <SubmitButton className={btn.primary}>Guardar cambios</SubmitButton>
      </ActionForm>
    </div>
  );
}
