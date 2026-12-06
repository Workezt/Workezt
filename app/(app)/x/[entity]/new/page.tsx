import Link from "@/components/plink";
import { notFound, redirect } from "next/navigation";
import { requireContext } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { entityType, lineType, relationChoices } from "@/lib/apps/custom-objects";
import { orgUsers } from "@/lib/core/members";
import { Card, Empty, PageHeader } from "@/components/ui";
import { RecordForm } from "../_form";

export default async function NewCustomRecord({ params }: PageProps<"/x/[entity]/new">) {
  const ctx = await requireContext();
  const { entity: key } = await params;
  const ent = await ctx.db.customEntity.findFirst({ where: { key, active: true } });
  if (!ent) notFound();
  if (!ctx.can(`custom.${key}.write`)) redirect(`/forbidden?p=custom.${key}.write`);
  const [defs, lineDefs, relations, users] = await Promise.all([
    getFieldDefs(ctx.db, entityType(key)), ent.hasLines ? getFieldDefs(ctx.db, lineType(key)) : [], relationChoices(ctx), orgUsers(ctx),
  ]);
  const listHref = `/x/${key}`;
  return (
    <>
      <PageHeader title={`Crear ${ent.label}`} crumbs={[{ label: ent.labelPlural, href: listHref }, { label: "Nuevo registro" }]} />
      {defs.length === 0 ? (
        <Card className="max-w-4xl">
          <Empty title="Este objeto aún no tiene campos">
            {ctx.can("studio.manage") ? <Link href="/studio/fields" className="underline">Configurar campos en Builder</Link> : "Solicita a un administrador que configure los campos."}
          </Empty>
        </Card>
      ) : (
        <RecordForm ent={ent} defs={defs} lineDefs={lineDefs} relations={relations} users={users} />
      )}
    </>
  );
}
