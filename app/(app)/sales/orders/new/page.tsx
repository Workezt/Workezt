import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { DocLines } from "@/components/doc-lines";
import { TaxModeScope, TaxModeToggle } from "@/components/tax-mode";
import { CustomFieldInputs } from "@/components/custom-fields";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { RecordPicker } from "@/components/record-picker";
import { orgPeople } from "@/lib/core/members";
import { lookupCustomers, quickCreateCustomer } from "../../../lookup-actions";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { saveSalesOrder } from "../../order-actions";
import { PAYMENT_METHODS, SALES_CHANNELS } from "@/lib/apps/sales-extras";
import { salesSettings } from "@/lib/apps/sales-controls";
import { productTax } from "../../quotes/editor-data";
import { randomUUID } from "node:crypto";

export default async function NewSalesOrder() {
  const ctx = await requireModule("sales", "sales.quotes.write");
  const [products, warehouses, pricelists, terms, defs, people, teams, campaigns, settings] = await Promise.all([
    ctx.db.product.findMany({ where: { active: true, canBeSold: true }, orderBy: { name: "asc" } }),
    ctx.db.warehouse.findMany({ where: { active: true, kind: { not: "QUARANTINE" } }, orderBy: { position: "asc" } }),
    ctx.db.pricelist.findMany(), ctx.db.paymentTerm.findMany({ where: { active: true, customerId: null }, orderBy: { name: "asc" } }), getFieldDefs(ctx.db, "sales_order"), orgPeople(ctx),
    ctx.db.salesTeam.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    !ctx.hasModule("campaigns") ? [] : ctx.db.campaign.findMany({ where: { status: "ACTIVE" }, orderBy: { name: "asc" }, select: { id: true, name: true, platform: true } }),
    salesSettings(ctx.orgId),
  ]);
  return (
    <>
      <PageHeader title="Nuevo pedido de venta" crumbs={[{ label: "Pedidos", href: "/sales/orders" }, { label: "Nuevo" }]} subtitle={`Al confirmar se genera la orden de entrega. Los precios se ajustan a la lista de precios vigente del cliente. Requiere aprobación si el precio queda por debajo de la lista, el descuento supera el ${settings.maxDiscountPct} %, el cliente supera su cupo o tiene facturas vencidas.`} />
      <Card>
        <ActionForm action={saveSalesOrder} className="space-y-5">
          {/* Un mismo envío (doble clic o reintento) da un solo pedido */}
          <input type="hidden" name="clientKey" value={randomUUID()} />
          <TaxModeScope>
          <TaxModeToggle />
          <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-7">
            <Field label="Cliente *" className="sm:col-span-2"><RecordPicker name="customerId" label="Cliente" required search={lookupCustomers} create={ctx.can("crm.customers.write") ? quickCreateCustomer : undefined} placeholder="Nombre, NIT o teléfono…" /></Field>
            <Field label="Vendedor"><select name="ownerId" defaultValue={ctx.user.id} className={input}>{people.filter((p) => !ctx.restricted("scope:own:sales") || p.id === ctx.user.id).map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? "" : " (sin acceso)"}</option>)}</select></Field>
            <Field label="Despachar desde"><select name="warehouseId" className={input}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></Field>
            <Field label="Lista de precios"><select name="pricelistId" className={input}><option value="">La del cliente</option>{pricelists.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
            <Field label="Plazo de pago"><select name="paymentTermId" className={input}><option value="">El del cliente</option>{terms.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
            <Field label="Fecha compromiso"><input name="commitmentAt" type="date" className={input} /></Field>
            <Field label="Método de pago"><select name="paymentMethod" className={input}><option value="">Sin definir</option>{PAYMENT_METHODS.map((m) => <option key={m}>{m}</option>)}</select></Field>
            <Field label="Canal"><select name="channel" className={input}><option value="">Sin definir</option>{SALES_CHANNELS.map((m) => <option key={m}>{m}</option>)}</select></Field>
            {campaigns.length > 0 && <Field label="Campaña"><select name="campaignId" className={input}><option value="">Ninguna</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.platform}</option>)}</select></Field>}
            <Field label="OC del cliente"><input name="customerPoRef" maxLength={60} className={input} placeholder="Opcional" /></Field>
            <Field label="Lugar de entrega" className="sm:col-span-2"><input name="deliveryPlace" maxLength={200} className={input} placeholder="Dirección, bodega u obra" /></Field>
            <Field label="Tiempo de entrega"><input name="deliveryTime" maxLength={120} className={input} placeholder="P. ej. 8 días hábiles" /></Field>
            <Field label="Descuento global %"><input name="globalDiscountPct" type="number" min="0" max="100" step="any" defaultValue={0} className={input} /></Field>
            {ctx.can("sales.settings") && <Field label="Comisión vendedor %"><input name="commissionPct" type="number" min="0" max="100" step="any" className={input} placeholder="Sin comisión" /></Field>}
            {teams.length > 0 && <Field label="Equipo"><select name="teamId" className={input}><option value="">El del vendedor</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>}
          </div>
          {defs.length > 0 && <div className="rounded-xl border border-[var(--ork-rule)] bg-[var(--ork-paper-light)] p-4"><CustomFieldInputs defs={defs} legend="Despacho y facturación" wide /></div>}
          <DocLines withDiscount products={products.map((p) => ({ id: p.id, sku: p.sku, name: p.name, price: Number(p.price), taxRate: productTax(p), salesDescription: p.salesDescription }))} />
          </TaxModeScope>
          <SubmitButton className={btn.primary}>Confirmar pedido</SubmitButton>
        </ActionForm>
      </Card>
    </>
  );
}
