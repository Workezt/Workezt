import { notFound, redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CustomFieldInputs } from "@/components/custom-fields";
import { DocLines } from "@/components/doc-lines";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { saveRequisition } from "../../actions";

export const metadata = { title: "Requisición" };

/** Nueva requisición, o corrección de una en borrador (?editar=<id>). */
export default async function NewRequisition({ searchParams }: PageProps<"/purchasing/requisitions/new">) {
  const ctx = await requireModule("purchasing", "purchasing.requisitions.write");
  const { editar } = await searchParams;
  const r = typeof editar === "string" ? await ctx.db.requisition.findUnique({ where: { id: editar }, include: { lines: true } }) : null;
  if (editar && !r) notFound();
  if (r && r.status !== "draft") redirect(`/purchasing/requisitions/${r.id}`);
  const [products, warehouses, areas, defs] = await Promise.all([
    ctx.db.product.findMany({ where: { active: true, canBePurchased: true, kind: { not: "COMBO" } }, orderBy: { name: "asc" } }),
    ctx.db.warehouse.findMany({ where: { active: true }, orderBy: { position: "asc" } }),
    ctx.db.orgUnit.findMany({ where: { kind: "DEPARTMENT" }, orderBy: { name: "asc" } }),
    getFieldDefs(ctx.db, "requisition"),
  ]);
  // Rol sin costos: pide cantidades; el costo estimado lo pone compras
  const hideCost = ctx.restricted("deny:costs");
  return (
    <>
      <PageHeader title={r ? `Editar ${r.number}` : "Nueva requisición"} crumbs={[{ label: "Requisiciones", href: "/purchasing/requisitions" }, { label: r ? "Editar" : "Nueva" }]} />
      <Card>
        <ActionForm action={saveRequisition} className="space-y-5">
          {r && <input type="hidden" name="id" value={r.id} />}
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label="Área">
              {areas.length ? <select name="area" defaultValue={r?.area ?? ""} className={input}><option value="">—</option>{r?.area && !areas.some((a) => a.name === r.area) && <option>{r.area}</option>}{areas.map((a) => <option key={a.id}>{a.name}</option>)}</select> : <input name="area" defaultValue={r?.area ?? ""} className={input} />}
            </Field>
            <Field label="Necesaria para"><input name="neededBy" type="date" defaultValue={r?.neededBy?.toISOString().slice(0, 10)} className={input} /></Field>
            <Field label="Entregar en"><select name="warehouseId" defaultValue={r?.warehouseId ?? undefined} className={input}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></Field>
            <Field label="Proveedor sugerido"><input name="suggestedSupplier" defaultValue={r?.suggestedSupplier ?? ""} className={input} /></Field>
          </div>
          <DocLines products={products.map((p) => ({ id: p.id, sku: p.sku, name: p.name, price: hideCost ? 0 : Number(p.cost) }))} withTax={false} withPrice={!hideCost} priceLabel="Costo estimado" initial={r?.lines.map((l) => ({ productId: l.productId ?? "", description: l.description, quantity: Number(l.quantity), unitPrice: hideCost ? 0 : Number(l.estimatedCost), taxRate: 0 }))} />
          <Field label="Observaciones"><textarea name="notes" rows={2} defaultValue={r?.notes ?? ""} className={input} /></Field>
          <CustomFieldInputs defs={defs} values={(r?.customFields ?? {}) as Record<string, unknown>} />
          <SubmitButton className={btn.primary}>{r ? "Guardar cambios" : "Crear requisición"}</SubmitButton>
        </ActionForm>
      </Card>
    </>
  );
}
