import Link from "@/components/plink";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CustomFieldInputs } from "@/components/custom-fields";
import { DocLines } from "@/components/doc-lines";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { supplierPriceBook } from "@/lib/apps/supplier-prices";
import { packOf } from "@/lib/apps/units";
import { getUsdRate } from "@/lib/apps/trm";
import type { OrgContext } from "@/lib/core/context";
import { savePurchaseOrder } from "../actions";

type Draft = {
  id: string; number: string; supplierId: string; warehouseId: string; expectedAt: Date | null; notes: string | null; customFields: unknown;
  paymentTermId: string | null; currency: string; exchangeRate: unknown; deliveryAddress: string | null; terms: string | null;
  lines: { productId: string | null; description: string; quantity: unknown; unitPrice: unknown; taxRate: unknown; discountPct: unknown; isService: boolean }[];
};

const CURRENCIES = ["COP", "USD", "EUR"];

/** Formulario de la solicitud de cotización: nueva, o edición mientras no se confirme. */
export async function PurchaseOrderForm({ ctx, po, supplierId }: { ctx: OrgContext; po?: Draft; supplierId?: string }) {
  // Rol sin costos: arma la solicitud sin ver costos de productos ni precios pactados (el proveedor cotiza)
  const hideCost = ctx.restricted("deny:costs");
  const [suppliers, warehouses, products, defs, priceBook, terms, noVat, usd] = await Promise.all([
    ctx.db.supplier.findMany({ where: { OR: [{ active: true }, ...(po?.supplierId ? [{ id: po.supplierId }] : [])] }, orderBy: { name: "asc" } }),
    ctx.db.warehouse.findMany({ where: { active: true }, orderBy: { position: "asc" } }),
    ctx.db.product.findMany({ where: { active: true, canBePurchased: true, kind: { not: "COMBO" } }, orderBy: { name: "asc" } }),
    getFieldDefs(ctx.db, "purchase_order"),
    hideCost ? undefined : supplierPriceBook(ctx),
    ctx.db.paymentTerm.findMany({ where: { OR: [{ active: true, customerId: null }, ...(po?.paymentTermId ? [{ id: po.paymentTermId }] : [])] }, orderBy: { name: "asc" } }),
    // Proveedores no responsables de IVA: sus líneas van al 0 %
    ctx.db.fiscalProfile.findMany({ where: { partnerType: "supplier", vatRegime: "NO_RESPONSABLE_IVA" }, select: { partnerId: true } }),
    // TRM de hoy como sugerencia (si no hay red, queda la última conocida)
    getUsdRate("COP", new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" })).catch(() => 0),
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
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_minmax(0,.7fr)]">
            <Field label="Lugar de entrega" hint="Vacío = la dirección de la bodega">
              <input name="deliveryAddress" defaultValue={po?.deliveryAddress ?? ""} maxLength={300} placeholder="Dirección, obra o punto de entrega" className={input} />
            </Field>
            <Field label="Plazo de pago">
              <select name="paymentTermId" defaultValue={po?.paymentTermId ?? ""} className={input}>
                <option value="">El del proveedor</option>
                {terms.map((t) => <option key={t.id} value={t.id}>{t.name}{t.active ? "" : " (archivado)"}</option>)}
              </select>
            </Field>
            <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
              <Field label="Moneda">
                <select name="currency" defaultValue={po?.currency ?? "COP"} className={input}>
                  {[...new Set([...CURRENCIES, po?.currency ?? "COP"])].map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </Field>
              <Field label="TRM" hint="Solo si no es COP">
                <input name="exchangeRate" type="number" min="0" step="any" defaultValue={po?.exchangeRate ? Number(po.exchangeRate) : ""} placeholder={usd ? `USD hoy: ${Math.round(usd).toLocaleString("es-CO")}` : "Pesos por unidad"} className={input} />
              </Field>
            </div>
          </div>
          {suppliers.length === 0 && <p className="mt-3 text-sm text-slate-600">Agrega un proveedor desde <Link href="/purchasing/suppliers" className="underline">Proveedores</Link> para crear la solicitud.</p>}
        </Card>
        <Card title="Productos y servicios">
          <DocLines purchaseLayout withDiscount serviceToggle noVatSuppliers={noVat.map((p) => p.partnerId)} currencyField="currency" priceBook={priceBook} currency={po?.currency ?? "COP"}
            initial={po?.lines.map((l) => ({ productId: l.productId ?? "", description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), taxRate: Number(l.taxRate), discountPct: Number(l.discountPct), isService: l.isService }))} products={[...products, ...missing].map((p) => ({ id: p.id, sku: p.sku, name: p.name, price: hideCost ? 0 : Number(p.cost), taxRate: Number(p.taxRate), unit: p.unit, pack: packOf(p) }))} />
        </Card>
        <Card title="Notas y condiciones">
          <Field label="Notas"><textarea name="notes" rows={3} defaultValue={po?.notes ?? ""} placeholder="Especificaciones u observaciones" className={input} /></Field>
          <div className="mt-4"><Field label="Condiciones para el proveedor" hint="Salen en el documento que se le envía">
            <textarea name="terms" rows={3} maxLength={4000} defaultValue={po?.terms ?? ""} placeholder="Garantía, empaque, horario de entrega, documentos que deben llegar con la mercancía…" className={input} />
          </Field></div>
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
