import { centerLabel } from "@/lib/apps/work-areas";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { DocLines } from "@/components/doc-lines";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { saveBom } from "../../actions";

export const metadata = { title: "Lista de materiales" };

/** Nueva lista, o nueva versión de una existente (?desde=<id>): al guardar, la anterior se archiva. */
export default async function NewBom({ searchParams }: PageProps<"/manufacturing/boms/new">) {
  const ctx = await requireModule("manufacturing", "manufacturing.write");
  const { desde } = await searchParams;
  const from = typeof desde === "string" ? await ctx.db.bom.findUnique({ where: { id: desde }, include: { lines: true, operations: { orderBy: { position: "asc" } } } }) : null;
  const [products, centers] = await Promise.all([ctx.db.product.findMany({ where: { OR: [{ active: true, kind: { not: "SERVICE" } }, { id: { in: from ? [from.productId, ...from.lines.map((l) => l.componentId)] : [] } }] }, orderBy: { name: "asc" } }), ctx.db.workCenter.findMany({ where: { active: true } })]);
  const areas = new Map(centers.map((c) => [c.id, c]));
  const goods = products.filter((p) => p.kind === "GOODS");
  const rows = Math.min(20, Math.max(4, (from?.operations.length ?? 0) + 2));
  return (
    <>
      <PageHeader title={from ? "Editar lista de materiales" : "Nueva lista de materiales"} subtitle={from ? "Se guarda como versión vigente. Las órdenes ya creadas conservan los componentes con los que nacieron." : undefined} crumbs={[{ label: "Listas de materiales", href: "/manufacturing/boms" }, { label: from ? "Editar" : "Nueva" }]} />
      <Card>
        <ActionForm action={saveBom} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label="Producto"><select name="productId" required defaultValue={from?.productId ?? ""} className={input}><option value="">Selecciona…</option>{(from ? products.filter((p) => p.id === from.productId) : products).map((p) => <option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}</select></Field>
            <Field label="Tipo"><select name="type" defaultValue={from?.type} className={input}>{from?.type !== "KIT" && <option value="NORMAL">Fabricar este producto</option>}{from?.type !== "NORMAL" && <option value="KIT">Kit</option>}</select></Field>
            <Field label="Cantidad que produce"><input name="quantity" type="number" step="any" min="0.001" defaultValue={Number(from?.quantity ?? 1)} className={input} /></Field>
            <Field label="Referencia"><input name="code" defaultValue={from?.code ?? ""} className={input} /></Field>
          </div>
          <div><p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">Componentes</p>
            <DocLines initial={from?.lines.map((l) => ({ productId: l.componentId, description: "", quantity: Number(l.quantity), unitPrice: 0, taxRate: 0 }))} products={goods.map((p) => ({ id: p.id, sku: p.sku, name: p.name, price: 0 }))} withPrice={false} freeText={false} />
          </div>
          {from && from.type === "NORMAL" && from.lines.length > 0 && (
            <div><p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">Desperdicio esperado por componente (%)</p>
              <div className="grid gap-2 sm:grid-cols-2">{from.lines.map((l) => (
                <Field key={l.id} label={goods.find((p) => p.id === l.componentId)?.name ?? "Componente"}>
                  <input name={`scrap_${l.componentId}`} type="number" min="0" max="100" step="0.01" defaultValue={Number(l.scrapPct)} className={input} />
                </Field>
              ))}</div>
              <p className="mt-1 text-xs text-slate-500">La orden pide esa parte de más: 10 unidades con 5 % de desperdicio son 10,5. A un componente que agregues ahora le fijas el desperdicio al volver a Editar.</p>
            </div>
          )}
          {!from && <p className="text-xs text-slate-500">Después de guardar, en Editar puedes fijar el desperdicio esperado de cada componente.</p>}
          {centers.length > 0 && (
            <div><p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">Operaciones (opcional)</p>
              <div className="space-y-2">{Array.from({ length: rows }, (_, i) => i).map((i) => (
                <div key={i} className="grid grid-cols-3 gap-2">
                  <input name={`op_name_${i}`} aria-label={`Operación ${i + 1}`} defaultValue={from?.operations[i]?.name} placeholder={`Operación ${i + 1}`} className={input} />
                  <select name={`op_wc_${i}`} aria-label={`Centro de trabajo ${i + 1}`} defaultValue={from?.operations[i]?.workCenterId ?? ""} className={input}><option value="">Centro de trabajo…</option>{centers.map((c) => <option key={c.id} value={c.id}>{centerLabel(c, areas)}</option>)}</select>
                  <input name={`op_min_${i}`} aria-label={`Minutos ${i + 1}`} defaultValue={from?.operations[i]?.durationMinutes} type="number" min="0" placeholder="Minutos" className={input} />
                </div>
              ))}</div>
            </div>
          )}
          <SubmitButton className={btn.primary}>Guardar lista</SubmitButton>
        </ActionForm>
      </Card>
    </>
  );
}
