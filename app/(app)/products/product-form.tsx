import type { ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Tabs } from "@/components/record/tabs";
import { thumbLook } from "@/components/product-thumb";
import { ImagePicker } from "./image-picker";
import { KindSync } from "./kind-sync";
import { FamilySpecs } from "./family-specs";
import { CustomFieldInputs } from "@/components/custom-fields";
import type { FieldDef } from "@/lib/core/custom-fields";
import { saveProductForm, similarProducts } from "./actions";
import { SimilarProducts } from "./similar-products";
import { PricePreview, UnitSelect } from "./product-extras";

type P = { id?: string; sku: string; barcode?: string | null; name: string; category: string | null; unit: string; price: unknown; cost: unknown; minStock: unknown; taxRate: unknown; kind: string; invoicePolicy: string; tracking?: string; defaultSupplierId: string | null; canBeSold: boolean; canBePurchased: boolean; customFields: unknown; imageFileId?: string | null; familyId?: string | null; specs?: unknown;
  vatType?: string; brand?: string | null; manufacturerRef?: string | null; salesDescription?: string | null; internalNotes?: string | null;
  weightKg?: unknown; volumeL?: unknown; lengthCm?: unknown; widthCm?: unknown; heightCm?: unknown };

const field = "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm outline-none focus:border-[var(--ork-violet)]";
function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="grid items-center gap-1 text-sm sm:grid-cols-[170px_1fr] sm:gap-3">
      <span className="font-semibold text-stone-800">{label}</span>
      <span>{children}{hint && <span className="mt-1 block text-xs text-stone-500">{hint}</span>}</span>
    </label>
  );
}

/** Campos que solo aplican a productos con inventario: se ocultan para servicios y kits. */
/** Opción del selector de IVA para lo guardado («TAXED:19», «EXEMPT:0»…). */
const vatChoice = (p: { vatType?: string; taxRate: unknown }) => `${p.vatType ?? "TAXED"}:${p.vatType && p.vatType !== "TAXED" ? 0 : Number(p.taxRate)}`;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="border-b border-stone-100 pb-1.5 text-xs font-semibold uppercase tracking-wider text-stone-500">{title}</h3>
      {children}
    </section>
  );
}

const goodsOnly = "group-data-[kind=SERVICE]/pf:hidden group-data-[kind=COMBO]/pf:hidden";

/** Ficha editable del producto — se usa para crear y editar. */
export function ProductForm({ product, categories, suppliers, defs, canWrite, salesTab, purchaseTab, inventoryTab, hideCost, families = [], kitMode, back, currency = "COP" }: {
  product: P; categories: string[]; suppliers: { id: string; name: string }[]; defs: (FieldDef & { id: string })[]; canWrite: boolean; hideCost?: boolean;
  /** Si es un kit, el tipo lo define «Cómo se arma» (no se edita aquí) */
  kitMode?: "virtual" | "assembled";
  families?: { id: string; label: string; fields: { key: string; label: string; type: "text" | "number" | "select"; options?: string[]; unit?: string }[] }[];
  salesTab?: ReactNode; purchaseTab?: ReactNode; inventoryTab?: ReactNode;
  /** Al crear, a dónde volver después de guardar (p. ej. «inventory» si se abrió desde Existencias) */
  back?: "inventory";
  /** Moneda de la empresa para el resumen de precio */
  currency?: string;
}) {
  const num = (v: unknown) => (v === null || v === undefined ? "" : String(Number(v)));
  return (
    <ActionForm action={saveProductForm} className="group/pf rounded-2xl border border-[var(--ork-rule)] bg-white p-6">
      <KindSync />
      {product.id && <input type="hidden" name="id" value={product.id} />}
      {!product.id && back && <input type="hidden" name="back" value={back} />}
      <fieldset disabled={!canWrite} className="contents">
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-3">
            <input name="name" defaultValue={product.name} required placeholder="Nombre del producto" aria-label="Nombre del producto"
              className="w-full border-b border-transparent bg-transparent text-3xl font-semibold tracking-tight outline-none hover:border-stone-200 focus:border-[var(--ork-violet)]" />
            <div className="flex flex-wrap gap-5 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" name="canBeSold" defaultChecked={product.canBeSold} className="h-4 w-4 accent-[var(--ork-violet)]" /> Disponible para venta</label>
              <label className="flex items-center gap-2"><input type="checkbox" name="canBePurchased" defaultChecked={product.canBePurchased} className="h-4 w-4 accent-[var(--ork-violet)]" /> Disponible para compra</label>
            </div>
            {!product.id && product.kind !== "COMBO" && <SimilarProducts search={similarProducts} />}
          </div>
          <ImagePicker currentUrl={product.imageFileId ? `/files/${product.imageFileId}` : undefined} disabled={!canWrite} {...thumbLook(product.name || "Nuevo", product.category)} />
        </div>

        <Tabs tabs={[
          { key: "general", label: "Datos generales", content: (
            <div className="space-y-6">
              <div className="grid gap-x-10 gap-y-6 md:grid-cols-2">
                <div className="space-y-6">
                <Section title="Identificación">
                  {kitMode ? (
                    <Row label="Tipo de producto" hint="Se cambia en «Cómo se arma», en la sección del kit.">
                      <input type="hidden" name="kind" value={product.kind} />
                      <p className={`${field} bg-stone-50`}>{kitMode === "assembled" ? "Kit preensamblado · se guarda armado" : "Kit / combo · se arma al vender"}</p>
                    </Row>
                  ) : (
                    <Row label="Tipo de producto" hint="Con inventario lleva existencias; un servicio no; un kit entrega sus componentes.">
                      <select name="kind" defaultValue={product.kind} className={field}><option value="GOODS">Producto con inventario</option><option value="SERVICE">Servicio</option><option value="COMBO">Kit / combo</option></select>
                    </Row>
                  )}
                  <Row label="Categoría">
                    <input name="category" list="product-categories" defaultValue={product.category ?? ""} className={field} placeholder="Ej.: Repuestos" />
                    <datalist id="product-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
                  </Row>
                  <Row label="Marca"><input name="brand" defaultValue={product.brand ?? ""} maxLength={80} className={field} placeholder="Opcional" /></Row>
                  <Row label="Código (SKU)" hint={product.id ? undefined : "Si lo dejas vacío se crea solo a partir del nombre."}><input name="sku" defaultValue={product.sku} required={!!product.id} placeholder={product.id ? undefined : "Automático"} className={`${field} font-mono`} /></Row>
                  <Row label="Ref. del fabricante" hint="Número de parte o referencia del proveedor."><input name="manufacturerRef" defaultValue={product.manufacturerRef ?? ""} maxLength={80} className={`${field} font-mono`} placeholder="Opcional" /></Row>
                  <Row label="Código de barras" hint="Puedes leerlo con un escáner. La referencia SKU también sirve para preparar despachos.">
                    <input name="barcode" defaultValue={product.barcode ?? ""} maxLength={100} className={`${field} font-mono`} autoComplete="off" />
                  </Row>
                </Section>
                <Section title="Unidad y medidas">
                  <Row label="Unidad de medida"><span className="block"><UnitSelect value={product.unit} /></span></Row>
                  <div className={`space-y-3 ${goodsOnly}`}>
                    <Row label="Peso (kg)"><input name="weightKg" type="number" step="any" min="0" defaultValue={num(product.weightKg)} className={`${field} text-right`} placeholder="Opcional" /></Row>
                    <Row label="Volumen (litros)"><input name="volumeL" type="number" step="any" min="0" defaultValue={num(product.volumeL)} className={`${field} text-right`} placeholder="Opcional" /></Row>
                    <Row label="Medidas (cm)" hint="Largo × ancho × alto del producto empacado.">
                      <span className="grid grid-cols-3 gap-2">
                        {([["lengthCm", "Largo"], ["widthCm", "Ancho"], ["heightCm", "Alto"]] as const).map(([k, l]) => <input key={k} name={k} type="number" step="any" min="0" aria-label={`${l} en cm`} placeholder={l} defaultValue={num(product[k])} className={`${field} text-right`} />)}
                      </span>
                    </Row>
                  </div>
                </Section>
                </div>

                <div className="space-y-6">
                  <Section title="Precio e impuestos">
                    <Row label="Precio de venta" hint="Antes de IVA."><input name="price" type="number" step="any" min="0" defaultValue={num(product.price)} className={`${field} text-right`} /></Row>
                    <Row label="IVA">
                      <select name="vatChoice" defaultValue={vatChoice(product)} className={field}>
                        <option value="TAXED:19">19 % · tarifa general</option>
                        <option value="TAXED:5">5 % · tarifa reducida</option>
                        <option value="EXEMPT:0">0 % · exento</option>
                        <option value="EXCLUDED:0">Excluido de IVA</option>
                        {!["TAXED:19", "TAXED:5", "EXEMPT:0", "EXCLUDED:0"].includes(vatChoice(product)) && <option value={vatChoice(product)}>{Number(product.taxRate)} % · tarifa actual (revísala)</option>}
                      </select>
                    </Row>
                    {!hideCost && <Row label="Costo" hint="Promedio ponderado: se actualiza solo con cada compra recibida. Se usa para margen, valor de inventario y reabastecimiento."><input name="cost" type="number" step="any" min="0" defaultValue={num(product.cost)} className={`${field} text-right`} /></Row>}
                    <PricePreview currency={currency} showCost={!hideCost} />
                    <Row label="Facturar según">
                      <select name="invoicePolicy" defaultValue={product.invoicePolicy} className={field}><option value="ORDER">Lo pedido</option><option value="DELIVERY">Lo entregado</option></select>
                    </Row>
                  </Section>

                  <div className={goodsOnly}>
                    <Section title="Inventario">
                      <Row label="Trazabilidad" hint="Por lotes (p. ej. materia prima, fechas de vencimiento) o por número de serie (una serie por unidad).">
                        <select name="tracking" defaultValue={product.tracking ?? "none"} className={field}><option value="none">Sin seguimiento</option><option value="lot">Por lotes</option><option value="serial">Por número de serie</option></select>
                      </Row>
                      {!product.id && <Row label="Existencia inicial" hint="Entra como ajuste al almacén principal."><input name="stock" type="number" step="any" min="0" className={`${field} text-right`} /></Row>}
                    </Section>
                  </div>
                <Section title="Descripciones">
                  <Row label="Para el cliente" hint="Sale debajo del nombre en cotizaciones, pedidos y facturas."><textarea name="salesDescription" rows={3} maxLength={2000} defaultValue={product.salesDescription ?? ""} className={field} placeholder="Ej.: Filtro de aire para motor diésel, incluye empaque." /></Row>
                  <Row label="Notas internas" hint="Solo las ve tu equipo."><textarea name="internalNotes" rows={3} maxLength={2000} defaultValue={product.internalNotes ?? ""} className={field} placeholder="Ej.: Pedir con 15 días de anticipación." /></Row>
                </Section>
                </div>


              </div>
              {(families.length > 0 || defs.length > 0) && <div className="border-t border-stone-100 pt-3"><FamilySpecs options={families} familyId={product.familyId ?? null} values={(product.specs ?? {}) as Record<string, unknown>} custom={defs.map((d) => {
                const v = ((product.customFields ?? {}) as Record<string, unknown>)[d.key];
                return { key: d.key, label: d.label, value: v === undefined || v === null ? "" : String(v), node: <CustomFieldInputs defs={[d]} values={(product.customFields ?? {}) as Record<string, unknown>} legend={null} /> };
              })} /></div>}
            </div>
          ) },
          { key: "sales", label: "Ventas", content: salesTab ?? <p className="text-sm text-stone-500">Guarda el producto para ver su historial de ventas.</p> },
          { key: "purchase", label: "Compras", content: (
            <div className="space-y-5">
              <div className="max-w-xl"><Row label="Proveedor por defecto" hint="Lo usa el reabastecimiento automático (regla «Comprar»).">
                <select name="defaultSupplierId" defaultValue={product.defaultSupplierId ?? ""} className={field}><option value="">—</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
              </Row></div>
              {purchaseTab}
            </div>
          ) },
          { key: "inventory", label: "Inventario", content: (
            <div className="space-y-5">
              <div className={`max-w-xl ${goodsOnly}`}><Row label="Stock mínimo (alerta)" hint="Radar avisa cuando la existencia total cae por debajo."><input name="minStock" type="number" step="any" min="0" defaultValue={num(product.minStock)} className={`${field} text-right`} /></Row></div>
              {inventoryTab}
            </div>
          ) },
        ]} />

        {canWrite && <div className="mt-6 flex justify-end border-t border-stone-100 pt-4"><SubmitButton className="rounded-lg bg-[var(--ork-purple)] px-5 py-2 text-sm font-medium text-white hover:bg-[var(--ork-violet)]" pendingText="Guardando…">Guardar</SubmitButton></div>}
      </fieldset>
    </ActionForm>
  );
}
