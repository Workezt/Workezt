import Link from "@/components/plink";
import { notFound, redirect } from "next/navigation";
import { requireContext } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { entityType, lineType, relationChoices } from "@/lib/apps/custom-objects";
import { orgUsers } from "@/lib/core/members";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CustomFieldInputs } from "@/components/custom-fields";
import { CustomLines } from "@/components/custom-lines";
import { btn, Card, Empty, PageHeader } from "@/components/ui";
import { saveRecord } from "../../actions";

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
        <ActionForm action={saveRecord} className="max-w-4xl overflow-hidden rounded-2xl border border-[var(--ork-rule)] bg-white/90 shadow-sm">
          <input type="hidden" name="entityKey" value={key} />
          <section className="border-t-4 border-[var(--brand)] px-5 py-6 sm:px-8 sm:py-7">
            <h2 className="font-display text-lg font-semibold text-[var(--ork-ink)]">Datos del registro</h2>
            {defs.some((d) => d.required) && <p className="mt-1 text-sm text-slate-500">Los campos con * son obligatorios.</p>}
            <div className="mt-5">
              <CustomFieldInputs defs={defs} users={users} relations={relations} legend={null} recordLayout />
            </div>
          </section>
          {ent.hasLines && (
            <section className="border-t border-[var(--ork-rule)] px-5 py-6 sm:px-8">
              <h2 className="mb-3 font-display text-lg font-semibold text-[var(--ork-ink)]">Líneas del registro</h2>
              <CustomLines defs={lineDefs.map((d) => ({ key: d.key, label: d.label, type: d.type, options: d.options, required: d.required }))} relations={relations} />
            </section>
          )}
          <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--ork-rule)] px-5 py-4 sm:px-8">
            <Link href={listHref} className={btn.secondary}>Cancelar</Link>
            <SubmitButton className={btn.primary} pendingText="Guardando…">Crear registro</SubmitButton>
          </div>
        </ActionForm>
      )}
    </>
  );
}
