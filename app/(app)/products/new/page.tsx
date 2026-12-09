import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { RecordTopBar } from "@/components/record/top-bar";
import { ProductForm } from "../product-form";
import { listFamilies } from "@/lib/apps/families";

const KINDS = [
  { kind: "GOODS", icon: "📦", title: "Producto físico", hint: "Se compra, se vende o se fabrica y lleva existencias.", eg: "Abrazadera, filtro, materia prima" },
  { kind: "SERVICE", icon: "🛠️", title: "Servicio o digital", hint: "Se vende por tiempo, sesión o licencia; no lleva existencias.", eg: "Mantenimiento, calibración, licencia" },
  { kind: "COMBO", icon: "🎁", title: "Kit o combo", hint: "Varios productos con un precio propio; al venderlo salen sus componentes.", eg: "Kit de repuestos, paquete promocional" },
] as const;

/** Crear: primero qué es (una sola elección), luego la ficha con solo los campos que aplican. */
export default async function NewProduct({ searchParams }: PageProps<"/products/new">) {
  const ctx = await requireModule("products", "products.write");
  const sp = await searchParams;
  const kind = KINDS.some((k) => k.kind === sp.kind) ? (sp.kind as string) : "GOODS";
  const combo = kind === "COMBO";
  const back = sp.back === "inventory" ? ("inventory" as const) : undefined;
  const [defs, cats, suppliers] = await Promise.all([
    getFieldDefs(ctx.db, "product"),
    ctx.db.product.findMany({ where: { category: { not: null } }, distinct: ["category"], select: { category: true } }),
    ctx.hasModule("purchasing") ? ctx.db.supplier.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : [],
  ]);
  const families = (await listFamilies(ctx)).options;
  return (
    <>
      <RecordTopBar listLabel={back ? "Existencias" : combo ? "Combos" : "Productos"} listHref={back ? "/inventory" : combo ? "/products/combos" : "/products"} title={combo ? "Nuevo combo" : "Nuevo"} />
      <nav aria-label="¿Qué deseas crear?" className="mx-auto mb-4 grid max-w-[1180px] gap-3 sm:grid-cols-3">
        {KINDS.map((k) => {
          const on = k.kind === kind;
          return (
            <Link key={k.kind} href={`/products/new?kind=${k.kind}${back ? `&back=${back}` : ""}`} aria-current={on ? "page" : undefined} replace scroll={false}
              className={`flex gap-3 rounded-2xl border p-4 transition ${on ? "border-[var(--brand)] bg-[var(--brand)]/[0.06] ring-1 ring-[var(--brand)]" : "border-[var(--ork-rule)] bg-white hover:border-[var(--ork-violet)]"}`}>
              <span className="text-2xl" aria-hidden="true">{k.icon}</span>
              <span className="min-w-0">
                <span className="block font-semibold">{k.title}</span>
                <span className="block text-xs text-stone-600">{k.hint}</span>
                <span className="mt-0.5 block text-[11px] text-stone-400">Ej.: {k.eg}</span>
              </span>
            </Link>
          );
        })}
      </nav>
      <div className="mx-auto max-w-[1180px]">
        {combo && <p className="mb-3 text-sm text-stone-600">Ponle nombre y precio, guarda, y luego agrega los productos que lleva: verás el ahorro para el cliente, el margen y cuántos se pueden armar hoy.</p>}
        <ProductForm families={families} key={kind} back={back} currency={ctx.org.currency} canWrite hideCost={ctx.restricted("deny:costs")} defs={defs} suppliers={suppliers} categories={cats.map((c) => c.category!)}
          product={{ sku: "", name: "", category: null, unit: kind === "SERVICE" ? "SERV" : "UND", price: 0, cost: 0, minStock: 0, taxRate: 19, vatType: "TAXED", kind, invoicePolicy: "ORDER", defaultSupplierId: null, canBeSold: true, canBePurchased: kind === "GOODS", customFields: {} }} />
      </div>
    </>
  );
}
