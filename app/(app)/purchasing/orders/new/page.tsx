import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CustomFieldInputs } from "@/components/custom-fields";
import { DocLines } from "@/components/doc-lines";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { supplierPriceBook } from "@/lib/apps/supplier-prices";
import { savePurchaseOrder } from "../../actions";

export default async function NewPurchaseOrder({ searchParams }: PageProps<"/purchasing/orders/new">) {
  const ctx = await requireModule("purchasing", "purchasing.write");
  const { supplierId: pre } = await searchParams;
  const [suppliers, warehouses, products, defs, priceBook] = await Promise.all([
    ctx.db.supplier.findMany({ orderBy: { name: "asc" } }),
    ctx.db.warehouse.findMany({ where: { active: true }, orderBy: { position: "asc" } }),
    ctx.db.product.findMany({ where: { active: true, canBePurchased: true }, orderBy: { name: "asc" } }),
    getFieldDefs(ctx.db, "purchase_order"),
    supplierPriceBook(ctx),
  ]);
  const ordersHref = "/purchasing/orders";
  return (
    <>
      <PageHeader title="Nueva solicitud de cotización" crumbs={[{ label: "Órdenes de compra", href: ordersHref }, { label: "Nueva" }]} />
      <ActionForm action={savePurchaseOrder} className="space-y-4">
        <Card title="Proveedor y entrega" className="border-t-4 border-t-[var(--brand)]">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_minmax(0,.7fr)]">
            <Field label="Proveedor *">
              <select name="supplierId" required defaultValue={typeof pre === "string" ? pre : ""} className={input}>
                <option value="">Selecciona un proveedor</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Bodega de recepción">
              <select name="warehouseId" className={input}>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}
              </select>
            </Field>
            <Field label="Llegada esperada"><input name="expectedAt" type="date" className={input} /></Field>
          </div>
          {suppliers.length === 0 && <p className="mt-3 text-sm text-slate-600">Agrega un proveedor desde <Link href="/purchasing/suppliers" className="underline">Proveedores</Link> para crear la solicitud.</p>}
        </Card>
        <Card title="Productos y servicios">
          <DocLines purchaseLayout priceBook={priceBook} currency={ctx.org.currency} products={products.map((p) => ({ id: p.id, sku: p.sku, name: p.name, price: Number(p.cost), taxRate: Number(p.taxRate) }))} />
        </Card>
        <Card title="Notas y condiciones">
          <Field label="Notas"><textarea name="notes" rows={3} placeholder="Especificaciones, condiciones de entrega u observaciones" className={input} /></Field>
          {defs.length > 0 && <div className="mt-5"><CustomFieldInputs defs={defs} /></div>}
        </Card>
        <div className="flex flex-wrap justify-end gap-2">
          <Link href={ordersHref} className={btn.secondary}>Cancelar</Link>
          <SubmitButton className={btn.primary} pendingText="Creando solicitud…">Crear solicitud</SubmitButton>
        </div>
      </ActionForm>
    </>
  );
}
