import Link from "@/components/plink";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CustomFieldInputs } from "@/components/custom-fields";
import { DocLines } from "@/components/doc-lines";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { supplierPriceBook } from "@/lib/apps/supplier-prices";
import type { OrgContext } from "@/lib/core/context";
import { savePurchaseOrder } from "../actions";

type Draft = {
  id: string; number: string; supplierId: string; warehouseId: string; expectedAt: Date | null; notes: string | null; customFields: unknown;
  lines: { productId: string | null; description: string; quantity: unknown; unitPrice: unknown; taxRate: unknown }[];
};

/** Formulario de la solicitud de cotización: nueva, o edición mientras no se confirme. */
export async function PurchaseOrderForm({ ctx, po, supplierId }: { ctx: OrgContext; po?: Draft; supplierId?: string }) {
  // Rol sin costos: arma la solicitud sin ver costos de productos ni precios pactados (el proveedor cotiza)
  const hideCost = ctx.restricted("deny:costs");
  const [suppliers, warehouses, products, defs, priceBook] = await Promise.all([
    ctx.db.supplier.findMany({ where: { OR: [{ active: true }, ...(po?.supplierId ? [{ id: po.supplierId }] : [])] }, orderBy: { name: "asc" } }),
    ctx.db.warehouse.findMany({ where: { active: true }, orderBy: { position: "asc" } }),
    ctx.db.product.findMany({ where: { active: true, canBePurchased: true, kind: { not: "COMBO" } }, orderBy: { name: "asc" } }),
    getFieldDefs(ctx.db, "purchase_order"),
    hideCost ? undefined : supplierPriceBook(ctx),
  ]);
  const ordersHref = "/purchasing/orders";
  const back = po ? `${ordersHref}/${po.id}` : ordersHref;
  // Un producto que ya está en la solicitud sigue en la lista aunque lo hayan archivado
  const missing = po ? await ctx.db.product.findMany({ where: { id: { in: po.lines.map((l) => l.productId ?? "").filter((x) => x && !products.some((p) => p.id === x)) } } }) : [];
  return (
    <>
      <PageHeader title={po ? `Editar ${po.number}` : "Nueva solicitud de cotización"} crumbs={[{ label: "Órdenes de compra", href: ordersHref }, ...(po ? [{ label: po.number, href: back }] : []), { label: po ? "Editar" : "Nueva" }]} />
      <ActionForm action={savePurchaseOrder} className="space-y-4">
        {po && <input type="hidden" name="id" value={po.id} />}
        <Card title="Proveedor y entrega" className="border-t-4 border-t-[var(--brand)]">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_minmax(0,.7fr)]">
            <Field label="Proveedor *">
              <select name="supplierId" required defaultValue={po?.supplierId ?? supplierId ?? ""} className={input}>
                <option value="">Selecciona un proveedor</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Bodega de recepción">
              <select name="warehouseId" defaultValue={po?.warehouseId} className={input}>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}
              </select>
            </Field>
            <Field label="Llegada esperada"><input name="expectedAt" type="date" defaultValue={po?.expectedAt?.toISOString().slice(0, 10)} className={input} /></Field>
          </div>
          {suppliers.length === 0 && <p className="mt-3 text-sm text-slate-600">Agrega un proveedor desde <Link href="/purchasing/suppliers" className="underline">Proveedores</Link> para crear la solicitud.</p>}
        </Card>
        <Card title="Productos y servicios">
          <DocLines purchaseLayout priceBook={priceBook} currency={ctx.org.currency} initial={po?.lines.map((l) => ({ productId: l.productId ?? "", description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), taxRate: Number(l.taxRate) }))} products={[...products, ...missing].map((p) => ({ id: p.id, sku: p.sku, name: p.name, price: hideCost ? 0 : Number(p.cost), taxRate: Number(p.taxRate) }))} />
        </Card>
        <Card title="Notas y condiciones">
          <Field label="Notas"><textarea name="notes" rows={3} defaultValue={po?.notes ?? ""} placeholder="Especificaciones, condiciones de entrega u observaciones" className={input} /></Field>
          {defs.length > 0 && <div className="mt-5"><CustomFieldInputs defs={defs} values={(po?.customFields ?? {}) as Record<string, unknown>} /></div>}
        </Card>
        <div className="flex flex-wrap justify-end gap-2">
          <Link href={back} className={btn.secondary}>Cancelar</Link>
          <SubmitButton className={btn.primary} pendingText="Guardando…">{po ? "Guardar cambios" : "Crear solicitud"}</SubmitButton>
        </div>
      </ActionForm>
    </>
  );
}
