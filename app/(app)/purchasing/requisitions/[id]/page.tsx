import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { plain } from "@/lib/core/entities";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { orgUsers } from "@/lib/core/members";
import { WorkflowBar } from "@/components/workflow-bar";
import { ActivityTimeline } from "@/components/activity";
import { CustomFieldValues } from "@/components/custom-fields";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { requisitionEstimate } from "@/lib/apps/purchasing";
import { requisitionToRfq } from "../../actions";

export default async function RequisitionDetail({ params }: PageProps<"/purchasing/requisitions/[id]">) {
  const ctx = await requireModule("purchasing", "purchasing.requisitions.read");
  const { id } = await params;
  const r = await ctx.db.requisition.findUnique({ where: { id }, include: { lines: true } });
  if (!r) notFound();
  const [users, suppliers, pos, wh, defs, products] = await Promise.all([
    orgUsers(ctx), ctx.db.supplier.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    ctx.db.purchaseOrder.findMany({ where: { requisitionId: r.id } }),
    r.warehouseId ? ctx.db.warehouse.findUnique({ where: { id: r.warehouseId } }) : null,
    getFieldDefs(ctx.db, "requisition"),
    ctx.db.product.findMany({ where: { id: { in: r.lines.map((l) => l.productId ?? "") } }, select: { id: true, sku: true } }),
  ]);
  const sku = new Map(products.map((p) => [p.id, p.sku]));
  const hideCost = ctx.restricted("deny:costs");
  const estimate = hideCost ? 0 : requisitionEstimate(r.lines);
  const umap = new Map(users.map((u) => [u.id, u.name]));
  return (
    <>
      <PageHeader title={`Requisición ${r.number}`} crumbs={[{ label: "Requisiciones", href: "/purchasing/requisitions" }, { label: r.number }]}
        subtitle={`${umap.get(r.requesterId) ?? ""} · ${r.area ?? "Sin área"} · necesaria para ${date(r.neededBy)} · entregar en ${wh?.name ?? "—"}`}
        actions={<>
          {r.status === "draft" && ctx.can("purchasing.requisitions.write") && <Link href={`/purchasing/requisitions/new?editar=${r.id}`} className={btn.secondary}>Editar</Link>}
          <a href={`/print/requisitions/${r.id}`} target="_blank" rel="noopener" className={btn.secondary}>Imprimir RQ</a>
        </>} />
      <div className="mb-6"><WorkflowBar ctx={ctx} entityType="requisition" entity={plain(r)} /></div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Productos solicitados" padded={false}>
            <Table head={["Producto", "Descripción", "Cantidad", ...(hideCost ? [] : ["Costo est.", "Subtotal est."])]}>
              {r.lines.map((l) => (
                <tr key={l.id}>
                  <td className={`${td} font-mono text-xs`}>{(l.productId && sku.get(l.productId)) || "—"}</td>
                  <td className={td}>{l.description}</td>
                  <td className={`${td} tabular-nums`}>{num(l.quantity)}</td>
                  {!hideCost && <td className={`${td} tabular-nums`}>{Number(l.estimatedCost) ? money(l.estimatedCost) : "—"}</td>}
                  {!hideCost && <td className={`${td} tabular-nums`}>{Number(l.estimatedCost) ? money(Number(l.quantity) * Number(l.estimatedCost)) : "—"}</td>}
                </tr>
              ))}
            </Table>
            {estimate > 0 && <p className="border-t border-slate-100 px-5 py-3 text-right text-sm font-semibold tabular-nums">Total estimado {money(estimate)}</p>}
          </Card>
          {(r.suggestedSupplier || r.notes || defs.length > 0) && (
            <Card title="Detalle">
              {r.suggestedSupplier && <p className="text-sm"><span className="text-slate-500">Proveedor sugerido:</span> {r.suggestedSupplier}</p>}
              {r.notes && <p className="mt-1 text-sm"><span className="text-slate-500">Observaciones:</span> {r.notes}</p>}
              <div className="mt-3"><CustomFieldValues defs={defs} values={r.customFields as Record<string, unknown>} users={umap} /></div>
            </Card>
          )}
          {r.status === "approved" && ctx.can("purchasing.write") && (
            <Card title="Generar solicitud de cotización">
              <ActionForm action={requisitionToRfq} className="flex flex-wrap items-end gap-3">
                <input type="hidden" name="id" value={r.id} />
                <Field label="Proveedor"><select name="supplierId" required defaultValue={suppliers.find((s) => s.name.toLowerCase() === r.suggestedSupplier?.trim().toLowerCase())?.id ?? ""} className={`${input} min-w-64`}><option value="">Selecciona un proveedor</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
                <SubmitButton className={btn.primary}>Crear SdC</SubmitButton>
              </ActionForm>
            </Card>
          )}
          {pos.length > 0 && (
            <Card title="Órdenes de compra">
              {pos.map((p) => <p key={p.id} className="text-sm"><Link href={`/purchasing/orders/${p.id}`} className="font-medium text-[var(--ork-violet)] underline">{p.number}</Link></p>)}
            </Card>
          )}
        </div>
        <ActivityTimeline ctx={ctx} entityType="requisition" entityId={r.id} canWrite={ctx.can("purchasing.requisitions.write")} />
      </div>
    </>
  );
}
