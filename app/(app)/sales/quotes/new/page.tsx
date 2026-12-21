import { requireModule } from "@/lib/core/context";
import { RecordTopBar } from "@/components/record/top-bar";
import { saveQuote } from "../../actions";
import { QuoteEditor } from "../quote-editor";
import { CustomFieldInputs } from "@/components/custom-fields";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { nowMs } from "@/lib/ui/clock";
import { editorOptions, editorStock, productTax } from "../editor-data";
import { bogotaKey } from "@/lib/ui/quote-validity";
import { allTermOptions } from "@/lib/apps/payment-terms";

export default async function NewQuote({ searchParams }: PageProps<"/sales/quotes/new">) {
  const ctx = await requireModule("sales", "sales.quotes.write");
  const { customerId, opportunityId } = await searchParams;
  const [products, customer, terms, pricelists, defs, opts] = await Promise.all([
    ctx.db.product.findMany({ where: { active: true, canBeSold: true }, orderBy: { name: "asc" } }),
    typeof customerId === "string" ? ctx.db.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true, paymentTermId: true } }) : null,
    allTermOptions(ctx),
    ctx.db.pricelist.findMany({ select: { id: true, name: true } }),
    getFieldDefs(ctx.db, "quote"),
    editorOptions(ctx),
  ]);
  const opp = typeof opportunityId === "string" ? await ctx.db.opportunity.findUnique({ where: { id: opportunityId }, select: { id: true, title: true } }) : null;
  const stock = await editorStock(ctx, products);
  return (
    <>
      <RecordTopBar listLabel="Cotizaciones" listHref="/sales/quotes" title="Nueva" />
      <h1 className="mb-5 text-2xl font-semibold">Nueva cotización</h1>
      <div className="rounded-2xl border border-[var(--ork-rule)] bg-white p-6">
        <QuoteEditor {...opts} stock={stock} showMargin={!ctx.restricted("deny:costs")} action={saveQuote}
          initial={{ customerId: typeof customerId === "string" ? customerId : "", validUntil: bogotaKey(nowMs() + 30 * 86400000), paymentTermId: "", pricelistId: "", terms: "Oferta válida por 30 días. Precios en pesos colombianos, IVA discriminado.", notes: "",
            lines: [{ kind: "PRODUCT", productId: "", description: "", quantity: 1, unitPrice: 0, discountPct: 0, taxRate: 19 }] }}
          products={products.map((p) => ({ id: p.id, sku: p.sku, name: p.name, price: Number(p.price), cost: ctx.restricted("deny:costs") ? 0 : Number(p.cost), taxRate: productTax(p), unit: p.unit, salesDescription: p.salesDescription }))}
          extra={(defs.length > 0 || opp) && <>
            {opp && <p className="text-sm text-stone-600"><input type="hidden" name="opportunityId" value={opp.id} />Oportunidad del CRM: <b>{opp.title}</b></p>}
            {defs.length > 0 && <CustomFieldInputs defs={defs} legend="Despacho y facturación" wide />}
          </>}
          customer={customer ? { id: customer.id, name: customer.name } : null} customerTermId={customer?.paymentTermId ?? null} canCreateCustomer={ctx.can("crm.customers.write")} terms={terms} pricelists={pricelists} />
      </div>
    </>
  );
}
