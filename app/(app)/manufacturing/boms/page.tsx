import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { RowAction } from "@/components/row-action";
import { archiveBomAction } from "../actions";
import { Badge, btn, Card, Empty, PageHeader } from "@/components/ui";
import { num } from "@/lib/ui/format";

export const metadata = { title: "Listas de materiales" };

export default async function Boms({ searchParams }: PageProps<"/manufacturing/boms">) {
  const ctx = await requireModule("manufacturing", "manufacturing.read");
  const old = (await searchParams).ver === "anteriores";
  const canWrite = ctx.can("manufacturing.write");
  const boms = await ctx.db.bom.findMany({ where: { active: !old }, include: { lines: true, operations: { orderBy: { position: "asc" } } } });
  const products = new Map((await ctx.db.product.findMany()).map((p) => [p.id, p]));
  const centers = new Map((await ctx.db.workCenter.findMany()).map((c) => [c.id, c.name]));
  return (
    <>
      <PageHeader title="Listas de materiales" subtitle={old ? "Versiones que ya no se usan. Las órdenes creadas con ellas conservan sus componentes." : "Fabricar: se produce con una orden de producción. Kit: no se fabrica; al venderlo se entregan sus componentes."}
        actions={<>
          <Link href={old ? "/manufacturing/boms" : "/manufacturing/boms?ver=anteriores"} className={btn.secondary}>{old ? "Ver vigentes" : "Versiones anteriores"}</Link>
          {canWrite && <Link href="/manufacturing/boms/new" className={btn.primary}>Nueva lista</Link>}
        </>} />
      {boms.length === 0 && <Empty title={old ? "No hay versiones anteriores" : "Aún no hay listas de materiales"}>{old ? "Aparecen aquí cuando editas o archivas una lista." : "Crea la primera con los componentes que lleva cada producto que fabricas."}</Empty>}
      <div className="grid gap-4 lg:grid-cols-2">
        {boms.map((b) => {
          const p = products.get(b.productId);
          const cost = b.lines.reduce((s, l) => s + Number(l.quantity) * (1 + Number(l.scrapPct) / 100) * Number(products.get(l.componentId)?.cost ?? 0), 0) / Number(b.quantity);
          return (
            <Card key={b.id} title={<span className="flex items-center gap-2">{p?.name}<Badge tone={b.type === "KIT" ? "amber" : "violet"}>{b.type === "KIT" ? "Kit" : "Fabricar"}</Badge></span>}
              actions={canWrite && !old ? (
                <div className="flex flex-wrap justify-end gap-1">
                  {b.type === "NORMAL" && <Link href={`/manufacturing/orders/new?productId=${b.productId}`} className={btn.small}>Producir</Link>}
                  {["KIT", "COMBO"].includes(b.code ?? "") ? <Link href={`/products/${b.productId}`} className={btn.small}>Abrir kit</Link> : <>
                    <Link href={`/manufacturing/boms/new?desde=${b.id}`} className={btn.small}>Editar</Link>
                    <RowAction action={archiveBomAction} fields={{ id: b.id }} label="Archivar" tone="danger" />
                  </>}
                </div>
              ) : null}>
              <p className="mb-2 text-xs text-slate-500">Produce {num(b.quantity)} {p?.unit}{!ctx.restricted("deny:costs") && <> · costo de materiales ≈ {Math.round(cost).toLocaleString("es-CO")} c/u</>}</p>
              <ul className="space-y-1 text-sm">{b.lines.map((l) => <li key={l.id} className="flex justify-between"><span>{products.get(l.componentId)?.name}</span><span className="text-slate-500">{num(l.quantity)} {products.get(l.componentId)?.unit}{Number(l.scrapPct) > 0 && <> · +{num(l.scrapPct)} % desperdicio</>}</span></li>)}</ul>
              {b.operations.length > 0 && <p className="mt-3 border-t border-slate-100 pt-2 text-xs text-slate-500">Ruta: {b.operations.map((o) => `${o.name} (${centers.get(o.workCenterId)}, ${o.durationMinutes} min)`).join(" → ")}</p>}
            </Card>
          );
        })}
      </div>
    </>
  );
}
