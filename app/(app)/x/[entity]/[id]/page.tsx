import Link from "@/components/plink";
import { notFound, redirect } from "next/navigation";
import { requireContext } from "@/lib/core/context";
import { formatFieldValue, getFieldDefs } from "@/lib/core/custom-fields";
import { entityType, isFinalState, lineType } from "@/lib/apps/custom-objects";
import { chainOf, relationNames } from "@/lib/apps/custom-chain";
import { TracePanel } from "@/components/trace/trace-panel";
import { orgPeople } from "@/lib/core/members";
import { getEntity } from "@/lib/core/entities";
import { WorkflowBar } from "@/components/workflow-bar";
import { ActivityTimeline } from "@/components/activity";
import { CustomFieldValues, FieldValue } from "@/components/custom-fields";
import { btn, Card, PageHeader, Table, td } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";

export default async function CustomRecordDetail({ params }: PageProps<"/x/[entity]/[id]">) {
  const ctx = await requireContext();
  const { entity: key, id } = await params;
  const ent = await ctx.db.customEntity.findFirst({ where: { key, active: true } });
  if (!ent) notFound();
  if (!ctx.can(`custom.${key}.read`)) redirect(`/forbidden?p=custom.${key}.read`);
  const rec = await ctx.db.customRecord.findFirst({ where: { id, entityKey: key }, include: { lines: { orderBy: { position: "asc" } } } });
  if (!rec) notFound();
  const [defs, lineDefs, users, facts] = await Promise.all([
    getFieldDefs(ctx.db, entityType(key)), ent.hasLines ? getFieldDefs(ctx.db, lineType(key)) : [], orgPeople(ctx),
    getEntity(entityType(key)).load(ctx.db, rec.id),
  ]);
  const values = rec.data as Record<string, unknown>;
  const relations = await relationNames(ctx, [...defs, ...lineDefs], [values, ...rec.lines.map((l) => l.data)]);
  const chain = chainOf(ent, defs);
  const linked = Boolean(values[chain.orderField] || values[chain.productionField]);
  const titleDef = defs.find((field) => field.key === ent.titleField);
  const umap = new Map(users.map((u) => [u.id, u.name]));
  const recordTitle = titleDef ? formatFieldValue(titleDef, values[titleDef.key], umap, relations) : "";
  const hasTitle = recordTitle && recordTitle !== "—";
  const owner = rec.ownerId ? umap.get(rec.ownerId) : undefined;
  const editable = ctx.can(`custom.${key}.write`) && !(await isFinalState(ctx, key, rec.status));
  return (
    <>
      <PageHeader actions={editable && <Link href={`/x/${key}/${id}/edit`} className={btn.secondary}>Editar</Link>} title={hasTitle ? recordTitle : `${ent.label} · ${rec.number}`} crumbs={[{ label: ent.labelPlural, href: `/x/${key}` }, { label: rec.number }]}
        subtitle={[hasTitle ? rec.number : null, dateTime(rec.createdAt), owner ? `Creado por ${owner}` : null].filter(Boolean).join(" · ")} />
      <div className="mb-6"><WorkflowBar ctx={ctx} entityType={entityType(key)} entity={facts ?? {}} /></div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Datos del registro"><CustomFieldValues defs={defs} values={values} users={umap} relations={relations} recordLayout /></Card>
          {ent.hasLines && (
            <Card title="Líneas" padded={false}>
              <Table head={lineDefs.map((d) => d.label)} empty={rec.lines.length === 0}>
                {rec.lines.map((l) => <tr key={l.id}>{lineDefs.map((d) => <td key={d.id} className={td}><FieldValue def={d} value={(l.data as Record<string, unknown>)[d.key]} users={umap} relations={relations} /></td>)}</tr>)}
              </Table>
            </Card>
          )}
        </div>
        <div className="space-y-6">
          {linked && <TracePanel ctx={ctx} kind={`x:${key}`} id={rec.id} />}
          <ActivityTimeline ctx={ctx} entityType={entityType(key)} entityId={rec.id} canWrite={ctx.can(`custom.${key}.write`)} />
        </div>
      </div>
    </>
  );
}
