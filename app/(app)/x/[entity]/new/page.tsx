import Link from "@/components/plink";
import { notFound, redirect } from "next/navigation";
import { requireContext } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { entityType, formRelations, lineType } from "@/lib/apps/custom-objects";
import { canRelate, chainOf, prefillFromOrder, SEARCHED_TARGETS } from "@/lib/apps/custom-chain";
import { orgUsers } from "@/lib/core/members";
import { Card, Empty, PageHeader } from "@/components/ui";
import { RecordForm } from "../_form";

export default async function NewCustomRecord({ params, searchParams }: PageProps<"/x/[entity]/new">) {
  const ctx = await requireContext();
  const { entity: key } = await params;
  const ent = await ctx.db.customEntity.findFirst({ where: { key, active: true } });
  if (!ent) notFound();
  if (!ctx.can(`custom.${key}.write`)) redirect(`/forbidden?p=custom.${key}.write`);
  const [defs, lineDefs, users] = await Promise.all([
    getFieldDefs(ctx.db, entityType(key)), ent.hasLines ? getFieldDefs(ctx.db, lineType(key)) : [], orgUsers(ctx),
  ]);
  // Desde un pedido: cliente, producto y cantidad ya cargados
  const { pedido, linea } = await searchParams;
  const initial = typeof pedido === "string" ? await prefillFromOrder(ctx, { ent, defs, chain: chainOf(ent, defs) }, pedido, typeof linea === "string" ? linea : undefined) ?? undefined : undefined;
  const relations = await formRelations(ctx, [...defs, ...lineDefs], initial ? [initial] : []);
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
        <RecordForm initial={initial} locked={SEARCHED_TARGETS.filter((t) => !canRelate(ctx, t))} ent={ent} defs={defs} lineDefs={lineDefs} relations={relations} users={users} />
      )}
    </>
  );
}
