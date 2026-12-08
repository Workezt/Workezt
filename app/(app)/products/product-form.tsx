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

type P = { id?: string; sku: string; barcode?: string | null; name: string; category: string | null; unit: string; price: unknown; cost: unknown; minStock: unknown; taxRate: unknown; kind: string; invoicePolicy: string; tracking?: string; defaultSupplierId: string | null; canBeSold: boolean; canBePurchased: boolean; customFields: unknown; imageFileId?: string | null; familyId?: string | null; specs?: unknown };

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
const goodsOnly = "group-data-[kind=SERVICE]/pf:hidden group-data-[kind=COMBO]/pf:hidden";

/** Ficha editable del producto — se usa para crear y editar. */
export function ProductForm({ product, categories, suppliers, defs, canWrite, salesTab, purchaseTab, inventoryTab, hideCost, families = [], kitMode, back }: {
  product: P; categories: string[]; suppliers: { id: string; name: string }[]; defs: (FieldDef & { id: string })[]; canWrite: boolean; hideCost?: boolean;
  /** Si es un kit, el tipo lo define «Cómo se arma» (no se edita aquí) */
  kitMode?: "virtual" | "assembled";
  families?: { id: string; label: string; fields: { key: string; label: string; type: "text" | "number" | "select"; options?: string[]; unit?: string }[] }[];
  salesTab?: ReactNode; purchaseTab?: ReactNode; inventoryTab?: ReactNode;
  /** Al crear, a dónde volver después de guardar (p. ej. «inventory» si se abrió desde Existencias) */
  back?: "inventory";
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
            <div className="grid gap-x-10 gap-y-3 md:grid-cols-2">
              <div className="space-y-3">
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
                <Row label="Trazabilidad" hint="Por lotes (p. ej. materia prima, fechas de vencimiento) o por número de serie (una serie por unidad).">
                  <select name="tracking" defaultValue={product.tracking ?? "none"} className={field}><option value="none">Sin seguimiento</option><option value="lot">Por lotes</option><option value="serial">Por número de serie</option></select>
                </Row>
                <Row label="Facturar según">
                  <select name="invoicePolicy" defaultValue={product.invoicePolicy} className={field}><option value="ORDER">Lo pedido</option><option value="DELIVERY">Lo entregado</option></select>
                </Row>
                <Row label="Unidad de medida"><input name="unit" defaultValue={product.unit} className={field} /></Row>
                <Row label="Categoría">
                  <input name="category" list="product-categories" defaultValue={product.category ?? ""} className={field} />
                  <datalist id="product-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
                </Row>
                <Row label="Código (SKU)" hint={product.id ? undefined : "Si lo dejas vacío se crea solo a partir del nombre."}><input name="sku" defaultValue={product.sku} required={!!product.id} placeholder={product.id ? undefined : "Automático"} className={`${field} font-mono`} /></Row>
                <Row label="Código de barras" hint="Puedes leerlo con un escáner. La referencia SKU también sirve para preparar despachos.">
                  <input name="barcode" defaultValue={product.barcode ?? ""} maxLength={100} className={`${field} font-mono`} autoComplete="off" />
                </Row>
              </div>
              <div className="space-y-3">
                <Row label="Precio de venta"><input name="price" type="number" step="any" min="0" defaultValue={num(product.price)} className={`${field} text-right`} /></Row>
                <Row label="Impuesto (IVA %)"><input name="taxRate" type="number" step="any" min="0" max="100" defaultValue={num(product.taxRate)} className={`${field} text-right`} /></Row>
                {!hideCost && <Row label="Costo" hint="Se usa para margen, valor de inventario y reabastecimiento."><input name="cost" type="number" step="any" min="0" defaultValue={num(product.cost)} className={`${field} text-right`} /></Row>}
                {!product.id && <div className={goodsOnly}><Row label="Existencia inicial" hint="Entra como ajuste al almacén principal."><input name="stock" type="number" step="any" min="0" className={`${field} text-right`} /></Row></div>}
              </div>
              {(families.length > 0 || defs.length > 0) && <div className="border-t border-stone-100 pt-3 md:col-span-2"><FamilySpecs options={families} familyId={product.familyId ?? null} values={(product.specs ?? {}) as Record<string, unknown>} custom={defs.map((d) => {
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
