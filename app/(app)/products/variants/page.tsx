import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { makeVariants, upsertAttribute } from "@/app/(app)/sales/config-actions";

export const metadata = { title: "Variantes · Productos" };

export default async function Variants({ searchParams }: { searchParams: Promise<{ product?: string }> }) {
  const ctx = await requireModule("products", "products.read");
  const { product } = await searchParams;
  const [attrs, bases, variants] = await Promise.all([
    ctx.db.productAttribute.findMany({ orderBy: { name: "asc" } }),
    ctx.db.product.findMany({ where: { parentId: null, active: true, kind: { not: "COMBO" } }, orderBy: { name: "asc" }, select: { id: true, sku: true, name: true }, take: 3000 }),
    ctx.db.product.findMany({ where: { parentId: { not: null } }, orderBy: { sku: "asc" }, select: { id: true, sku: true, name: true, price: true, stock: true, parentId: true }, take: 1000 }),
  ]);
  const canWrite = ctx.can("products.write");
  const parentName = new Map(bases.map((b) => [b.id, b.name]));
  const shown = product ? variants.filter((v) => v.parentId === product) : variants;

  return (
    <>
      <PageHeader title="Variantes de producto" subtitle={<>Lo más fácil es abrir el producto y usar su sección <b>Variantes</b>: ahí creas tallas, medidas o colores y agrupas los productos sueltos que ya existen. Aquí ves todas las variantes y administras las características.</>} crumbs={[{ label: "Productos", href: "/products" }, { label: "Variantes" }]} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {canWrite && attrs.length > 0 && (
            <Card title="Generar variantes">
              <ActionForm action={makeVariants} className="space-y-4">
                <Field label="Producto principal *">
                  <select name="productId" required defaultValue={product ?? ""} className={input}><option value="" disabled>Elige…</option>{bases.map((b) => <option key={b.id} value={b.id}>[{b.sku}] {b.name}</option>)}</select>
                </Field>
                {attrs.map((a) => (
                  <fieldset key={a.id}>
                    <legend className="mb-1 text-sm font-medium">{a.name}</legend>
                    <div className="flex flex-wrap gap-2">{a.values.map((v) => <label key={v} className="flex items-center gap-1.5 rounded-full border border-slate-300 px-3 py-1 text-sm"><input type="checkbox" name={`attr:${a.name}`} value={v} /> {v}</label>)}</div>
                  </fieldset>
                ))}
                <SubmitButton className={btn.primary} pendingText="Creando…">Crear combinaciones</SubmitButton>
                <p className="text-xs text-slate-500">Las variantes copian precio, costo, IVA y categoría del principal; luego puedes ajustar cada una en Productos.</p>
              </ActionForm>
            </Card>
          )}
          <Card title={`${shown.length} variante(s)${product ? ` de ${parentName.get(product) ?? ""}` : ""}`} padded={false} actions={product ? <Link href="/products/variants" className={btn.small}>Ver todas</Link> : undefined}>
            <Table head={["SKU", "Variante", "Producto principal", "Precio", "Existencias"]} right={[3, 4]} empty={shown.length === 0}>
              {shown.map((v) => (
                <tr key={v.id}>
                  <td className={`${td} font-mono text-xs`}>{v.sku}</td>
                  <td className={td}><Link href={`/products/${v.id}`} className="text-[var(--ork-violet)] hover:underline">{v.name}</Link></td>
                  <td className={`${td} text-xs`}><Link href={`/products/${v.parentId}`} className="hover:underline">{parentName.get(v.parentId!) ?? "—"}</Link></td>
                  <td className={`${td} text-right tabular-nums`}>{money(v.price)}</td>
                  <td className={`${td} text-right tabular-nums`}>{Number(v.stock).toLocaleString("es-CO")}</td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>
        <div className="space-y-6">
          {attrs.map((a) => (
            <Card key={a.id} title={a.name}>
              {canWrite ? (
                <ActionForm action={upsertAttribute} className="space-y-2">
                  <input type="hidden" name="id" value={a.id} /><input type="hidden" name="name" value={a.name} />
                  <Field label="Valores (separados por coma)"><textarea name="values" rows={2} defaultValue={a.values.join(", ")} className={input} /></Field>
                  <SubmitButton className={btn.small}>Guardar</SubmitButton>
                </ActionForm>
              ) : <p className="text-sm">{a.values.join(", ")}</p>}
            </Card>
          ))}
          {canWrite && (
            <Card title="Nuevo atributo">
              <ActionForm action={upsertAttribute} className="space-y-3">
                <Field label="Nombre *"><input name="name" required className={input} placeholder="Color" /></Field>
                <Field label="Valores *" hint="Separados por coma"><textarea name="values" rows={2} required className={input} placeholder="Rojo, Azul, Negro" /></Field>
                <SubmitButton className={btn.primary}>Crear</SubmitButton>
              </ActionForm>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
