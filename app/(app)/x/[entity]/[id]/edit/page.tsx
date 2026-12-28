import { notFound, redirect } from "next/navigation";
import { requireContext } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { entityType, isFinalState, lineType, relationChoices } from "@/lib/apps/custom-objects";
import { orgPeople } from "@/lib/core/members";
import { PageHeader } from "@/components/ui";
import { RecordForm } from "../../_form";

export default async function EditCustomRecord({ params }: PageProps<"/x/[entity]/[id]/edit">) {
  const ctx = await requireContext();
  const { entity: key, id } = await params;
  const ent = await ctx.db.customEntity.findFirst({ where: { key, active: true } });
  if (!ent) notFound();
  if (!ctx.can(`custom.${key}.write`)) redirect(`/forbidden?p=custom.${key}.write`);
  const rec = await ctx.db.customRecord.findFirst({ where: { id, entityKey: key }, include: { lines: { orderBy: { position: "asc" } } } });
  if (!rec) notFound();
  if (await isFinalState(ctx, key, rec.status)) redirect(`/x/${key}/${id}`);
  const [defs, lineDefs, relations, people] = await Promise.all([
    getFieldDefs(ctx.db, entityType(key)), ent.hasLines ? getFieldDefs(ctx.db, lineType(key)) : [], relationChoices(ctx), orgPeople(ctx),
  ]);
  const data = rec.data as Record<string, unknown>;
  const chosen = new Set([data, ...rec.lines.map((l) => l.data as Record<string, unknown>)].flatMap((d) => Object.values(d)));
  return (
    <>
      <PageHeader title={`Editar ${rec.number}`} crumbs={[{ label: ent.labelPlural, href: `/x/${key}` }, { label: rec.number, href: `/x/${key}/${id}` }, { label: "Editar" }]} />
      <RecordForm ent={ent} defs={defs} lineDefs={lineDefs} relations={relations} users={people.filter((p) => p.active || chosen.has(p.id))}
        record={{ id, data, lines: rec.lines.map((l) => l.data as Record<string, unknown>) }} />
    </>
  );
}
