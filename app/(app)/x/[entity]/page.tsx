import Link from "@/components/plink";
import { notFound, redirect } from "next/navigation";
import { requireContext } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { formatFieldValue } from "@/lib/core/custom-fields";
import { relationNames } from "@/lib/apps/custom-chain";
import { entityType } from "@/lib/apps/custom-objects";
import { orgPeople } from "@/lib/core/members";
import { stateLabel } from "@/components/workflow-bar";
import { Badge, btn, Card, Empty, PageHeader, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";

export default async function CustomList({ params }: PageProps<"/x/[entity]">) {
  const ctx = await requireContext();
  const { entity: key } = await params;
  const ent = await ctx.db.customEntity.findFirst({ where: { key, active: true } });
  if (!ent) notFound();
  if (!ctx.can(`custom.${key}.read`)) redirect(`/forbidden?p=custom.${key}.read`);
  const [records, defs, label, users] = await Promise.all([
    ctx.db.customRecord.findMany({ where: { entityKey: key }, orderBy: { createdAt: "desc" }, take: 300 }),
    getFieldDefs(ctx.db, entityType(key)), stateLabel(ctx, entityType(key)), orgPeople(ctx),
  ]);
  const cols = defs.slice(0, 4);
  const relations = await relationNames(ctx, cols, records.map((r) => r.data));
  const umap = new Map(users.map((u) => [u.id, u.name]));
  const canWrite = ctx.can(`custom.${key}.write`);
  const createHref = `/x/${key}/new`;
  return (
    <>
      <PageHeader title={ent.labelPlural} actions={records.length > 0 && canWrite && <Link href={createHref} className={btn.primary}>Nuevo registro</Link>} />
      {records.length === 0 ? (
        <Card className="max-w-4xl">
          <Empty title="Todavía no hay registros">
            {canWrite && <Link href={createHref} className={btn.primary}>Crear primer registro</Link>}
          </Empty>
        </Card>
      ) : <Card title={records.length === 300 ? "Últimos 300 registros" : `${records.length} ${records.length === 1 ? "registro" : "registros"}`} padded={false}>
        <Table head={["Número", ...cols.map((c) => c.label), "Creado", "Estado"]} empty={records.length === 0}>
          {records.map((r) => { const s = label(r.status); return (
            <tr key={r.id} className="hover:bg-slate-50">
              <td className={td}><Link href={`/x/${key}/${r.id}`} className="font-semibold text-[var(--brand)] hover:underline">{r.number}</Link></td>
              {cols.map((d) => <td key={d.id} className={td}><span className={d.type === "textarea" ? "line-clamp-2 max-w-md break-words" : undefined}>{formatFieldValue(d, (r.data as Record<string, unknown>)[d.key], umap, relations)}</span></td>)}
              <td className={td}>{date(r.createdAt)}</td>
              <td className={td}><Badge tone={s.color}>{s.label}</Badge></td>
            </tr>
          ); })}
        </Table>
      </Card>}
    </>
  );
}
