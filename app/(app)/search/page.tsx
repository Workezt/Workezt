import Link from "@/components/plink";
import { requireContext } from "@/lib/core/context";
import { ENTITIES } from "@/lib/core/entities";
import { customerScope, invoiceScope, transferScope } from "@/lib/apps/crm";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";

export const metadata = { title: "Búsqueda" };

/** Búsqueda global: solo entidades de apps activas y con permiso de lectura. */
export default async function Search({ searchParams }: PageProps<"/search">) {
  const ctx = await requireContext();
  const { q } = await searchParams;
  const query = typeof q === "string" ? q.trim() : "";
  const searchable = Object.values(ENTITIES).filter((e) => e.search && ctx.hasModule(e.module) && ctx.can(e.readPermission));
  const results = query.length >= 2 ? await Promise.all(searchable.map(async (e) => {
    let hits = await e.search!(ctx.db, query);
    // Alcance "solo sus registros": un vendedor restringido no ve documentos de otros
    if (ctx.restricted("scope:own:sales") && e.type === "opportunity") {
      const own = new Set((await ctx.db.opportunity.findMany({ where: { id: { in: hits.map((h) => h.id) }, ownerId: ctx.user.id }, select: { id: true } })).map((r) => r.id));
      hits = hits.filter((h) => own.has(h.id));
    }
    if (ctx.restricted("scope:own:sales") && (e.type === "quote" || e.type === "sales_order")) {
      const ids = hits.map((h) => h.id);
      const own = new Set((e.type === "quote"
        ? await ctx.db.quote.findMany({ where: { id: { in: ids }, ownerId: ctx.user.id }, select: { id: true } })
        : await ctx.db.salesOrder.findMany({ where: { id: { in: ids }, ownerId: ctx.user.id }, select: { id: true } })).map((r) => r.id));
      hits = hits.filter((h) => own.has(h.id));
    }
    // …ni clientes ajenos, ni sus facturas o entregas
    if (ctx.restricted("scope:own:sales") && ["customer", "invoice", "transfer"].includes(e.type)) {
      const ids = hits.map((h) => h.id);
      const seen = (e.type === "customer" ? await ctx.db.customer.findMany({ where: { AND: [{ id: { in: ids } }, customerScope(ctx)] }, select: { id: true } })
        : e.type === "invoice" ? await ctx.db.invoice.findMany({ where: { AND: [{ id: { in: ids } }, await invoiceScope(ctx)] }, select: { id: true } })
        : await ctx.db.transfer.findMany({ where: { AND: [{ id: { in: ids } }, await transferScope(ctx)] }, select: { id: true } })).map((r) => r.id);
      hits = hits.filter((h) => seen.includes(h.id));
    }
    return { e, hits };
  })) : [];
  const total = results.reduce((s, r) => s + r.hits.length, 0);
  return (
    <>
      <PageHeader title={query ? `Resultados para “${query}”` : "Búsqueda"} subtitle={query ? `${total} resultados en ${searchable.length} tipos de registro` : "Busca desde dos caracteres en los registros disponibles para tu cuenta."} />
      <form action="/search" className="mb-4 flex flex-wrap items-end gap-2">
        <Field label="Buscar registros"><input className={input} name="q" type="search" defaultValue={query} minLength={2} required /></Field>
        <button className={btn.primary}>Buscar</button>
      </form>
      <div className="space-y-4">
        {results.filter((r) => r.hits.length).map(({ e, hits }) => (
          <Card key={e.type} title={e.labelPlural} padded={false}>
            <ul className="divide-y divide-slate-100">
              {hits.map((h) => <li key={h.id}><Link href={e.path(h.id)} className="block px-5 py-2.5 hover:bg-slate-50"><p className="text-sm font-medium">{h.title}</p>{h.subtitle && <p className="text-xs text-slate-500">{h.subtitle}</p>}</Link></li>)}
            </ul>
          </Card>
        ))}
      </div>
    </>
  );
}
