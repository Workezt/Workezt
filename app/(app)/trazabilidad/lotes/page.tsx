import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Table, td } from "@/components/ui";
import { LotTree } from "@/components/trace/lot-tree";
import { expandedRecall, lotBackward, lotForward, searchLots } from "@/lib/apps/lot-genealogy";
import { date, num } from "@/lib/ui/format";

export const metadata = { title: "Trazabilidad de lotes" };

/**
 * Busca un lote o serie y muestra su genealogía: de qué se hizo (hasta el proveedor) y a qué clientes llegó
 * todo lo fabricado con él (retiro ampliado). Sin costos.
 */
export default async function LotTracePage({ searchParams }: PageProps<"/trazabilidad/lotes">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  const lotId = typeof sp.lot === "string" ? sp.lot : "";
  const found = q.trim() ? await searchLots(ctx, q) : [];
  const pickId = lotId || (found.length === 1 ? found[0].id : "");
  const lot = pickId ? await ctx.db.stockLot.findFirst({ where: { id: pickId }, select: { id: true, name: true, expiresAt: true, product: { select: { id: true, sku: true, name: true, tracking: true } } } }) : null;
  const [origin, destiny, recall] = lot ? await Promise.all([lotBackward(ctx, lot.id), lotForward(ctx, lot.id), expandedRecall(ctx, lot.id)]) : [null, null, null];

  return (
    <>
      <PageHeader title="Trazabilidad de lotes" crumbs={[{ label: "Trazabilidad", href: "/trazabilidad" }, { label: "Lotes" }]}
        subtitle="Busca un lote: de qué materias primas y proveedores salió, qué se fabricó con él y a qué clientes llegó." />
      <form className="mb-6 flex max-w-2xl gap-2" role="search">
        <label htmlFor="lot-q" className="sr-only">Lote o serie</label>
        <input id="lot-q" name="q" defaultValue={q} placeholder="Número de lote o serie, o SKU del producto" autoComplete="off"
          className="flex-1 rounded-full border border-slate-300 bg-white px-4 py-2.5 font-mono text-sm outline-none focus:border-[var(--ork-violet)] focus:ring-2 focus:ring-[var(--ork-violet)]/20" />
        <button className="rounded-full bg-[var(--ork-violet)] px-5 text-sm font-semibold text-white hover:bg-[var(--ork-purple)]">Buscar</button>
      </form>

      {q.trim() && !found.length && !lot && <p role="alert" className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">No hay lotes con <span className="font-mono font-semibold">{q}</span>.</p>}
      {found.length > 1 && (
        <Card title={`${found.length === 30 ? "Primeros 30" : found.length} lotes encontrados`} padded={false} className="mb-6">
          <Table head={["Lote", "Producto", "Vence", "Creado"]}>
            {found.map((l) => (
              <tr key={l.id} className={l.id === lot?.id ? "bg-violet-50/60" : undefined}>
                <td className={td}><Link href={`/trazabilidad/lotes?q=${encodeURIComponent(q)}&lot=${l.id}`} className="font-mono text-xs font-semibold text-[var(--ork-violet)] hover:underline">{l.name}</Link></td>
                <td className={td}>{l.product.sku} · {l.product.name}</td>
                <td className={`${td} text-xs`}>{l.expiresAt ? date(l.expiresAt) : "—"}</td>
                <td className={`${td} text-xs`}>{date(l.createdAt)}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      {lot && origin && destiny && recall && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Link href={`/inventory/lots/${lot.id}`} className="font-mono text-lg font-semibold text-[var(--ork-violet)] hover:underline">{lot.name}</Link>
            <span>{lot.product.sku} · {lot.product.name}</span>
            {lot.expiresAt && <Badge tone="slate">Vence {date(lot.expiresAt)}</Badge>}
          </div>
          <div className="mb-6 grid gap-6 lg:grid-cols-2">
            <Card title="Origen"><LotTree root={origin.root} dir="back" canLinkTransfers /></Card>
            <Card title="Destino"><LotTree root={destiny.root} dir="forward" /></Card>
          </div>
          <Card title="Retiro ampliado" padded={false}
            actions={recall.rows.length > 0 ? <a href={`/inventory/lots/${lot.id}/retiro-ampliado`} className={btn.small} download>Descargar CSV</a> : undefined}>
            <p className="px-5 pt-3 text-xs text-slate-500">
              Clientes que recibieron este lote o cualquiera de los {recall.lots - 1} {recall.lots - 1 === 1 ? "lote fabricado" : "lotes fabricados"} con él
              {recall.levels > 0 ? ` (${recall.levels} ${recall.levels === 1 ? "nivel" : "niveles"} de producción)` : ""}.{recall.truncated ? " Hay más de 10 niveles: solo se muestran los primeros." : ""}
            </p>
            {recall.untraced.length > 0 && <p className="px-5 pt-2 text-xs text-amber-700">Sin lote, no se puede seguir hasta el cliente: {recall.untraced.map((u) => `${u.product} (${u.order})`).join(", ")}.</p>}
            <Table head={["Cliente", "NIT", "Lotes", "Documentos", ""]} empty={recall.customers.length === 0 ? "Ningún cliente ha recibido este lote ni lo fabricado con él." : false}>
              {recall.customers.map((c) => (
                <tr key={c.key}>
                  <td className={td}>{c.customerId ? <Link href={`/crm/customers/${c.customerId}`} className="hover:underline">{c.name}</Link> : c.name}</td>
                  <td className={`${td} text-xs`}>{c.nit ?? "—"}</td>
                  <td className={`${td} font-mono text-xs`}>{c.lots.join(", ")}</td>
                  <td className={`${td} font-mono text-xs`}>{c.documents.join(", ")}</td>
                  <td className={td}>{c.withProduct ? <Badge tone="rose">Tiene producto</Badge> : <Badge tone="slate">Devuelto</Badge>}</td>
                </tr>
              ))}
            </Table>
            {recall.rows.length > 0 && (
              <details className="border-t border-slate-100 px-5 py-3 text-sm">
                <summary className="cursor-pointer font-medium">Detalle por documento ({recall.rows.length})</summary>
                <div className="mt-2"><Table head={["Cliente", "Lote", "Producto", "Nivel", "Documento", "Fecha", "Cantidad"]}>
                  {recall.rows.map((r, i) => (
                    <tr key={`${r.lotId}-${r.document}-${i}`}>
                      <td className={td}>{r.customer}</td><td className={`${td} font-mono text-xs`}>{r.lot}</td><td className={td}>{r.product}</td>
                      <td className={`${td} tabular-nums`}>{r.level}</td><td className={`${td} font-mono text-xs`}>{r.document}</td>
                      <td className={`${td} text-xs`}>{date(r.date)}</td><td className={`${td} tabular-nums`}>{num(r.quantity)} {r.unit}</td>
                    </tr>
                  ))}
                </Table></div>
              </details>
            )}
          </Card>
        </>
      )}
    </>
  );
}
