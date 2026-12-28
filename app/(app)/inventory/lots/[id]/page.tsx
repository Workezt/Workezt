import { transferScope } from "@/lib/apps/crm";
import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date, dateTime, num } from "@/lib/ui/format";
import { nowMs } from "@/lib/ui/clock";
import { saveLot } from "../../actions";
import { lotRecall } from "@/lib/apps/traceability";
import { lotBackward, lotForward } from "@/lib/apps/lot-genealogy";
import { LotTree } from "@/components/trace/lot-tree";

export const metadata = { title: "Trazabilidad de lote" };
const TYPE_LABEL: Record<string, string> = { IN: "Recepción", OUT: "Despacho", ADJUST: "Ajuste", INTERNAL: "Traslado", PRODUCE: "Producción", CONSUME: "Consumo" };

/** Trazabilidad de un lote o serie: dónde está hoy, de dónde vino y a quién/dónde fue (como el informe de trazabilidad de Odoo). */
const PAGE = 100;

export default async function LotDetail({ params, searchParams }: PageProps<"/inventory/lots/[id]">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const { id } = await params;
  const sp = await searchParams;
  const show = Math.min(5000, Math.max(PAGE, Number(typeof sp.mov === "string" ? sp.mov : PAGE) || PAGE));
  const lot = await ctx.db.stockLot.findUnique({ where: { id }, include: { product: true, quants: { where: { quantity: { not: 0 } } } } });
  if (!lot) notFound();
  // Movimientos: los más recientes primero, por páginas. «Despachado a» sale de todos los despachos (agregado), no de esta página
  const [moves, totalMoves, locations, recall, origin, destiny] = await Promise.all([
    ctx.db.stockMovement.findMany({ where: { lotId: lot.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: show }),
    ctx.db.stockMovement.count({ where: { lotId: lot.id } }),
    ctx.db.location.findMany({ select: { id: true, name: true, kind: true } }),
    lotRecall(ctx, lot.id),
    lotBackward(ctx, lot.id),
    lotForward(ctx, lot.id),
  ]);
  const loc = new Map(locations.map((l) => [l.id, l]));
  const transfers = new Map((await ctx.db.transfer.findMany({ where: { AND: [{ id: { in: moves.map((m) => m.transferId ?? "") } }, await transferScope(ctx)] }, select: { id: true, number: true, partnerName: true, origin: true } })).map((t) => [t.id, t]));
  const inStock = lot.quants.filter((q) => loc.get(q.locationId)?.kind === "INTERNAL");
  const qty = inStock.reduce((s, q) => s + Number(q.quantity), 0);
  const expired = lot.expiresAt && lot.expiresAt.getTime() < nowMs();
  const customers = recall.customers;
  const serial = lot.product.tracking === "serial";

  return (
    <>
      <PageHeader title={`${serial ? "Serie" : "Lote"} ${lot.name}`} crumbs={[{ label: "Lotes y series", href: "/inventory/lots" }, { label: lot.name }]}
        subtitle={<span className="flex flex-wrap items-center gap-2"><Link href={`/products/${lot.product.id}`} className="hover:underline">{lot.product.sku} · {lot.product.name}</Link>
          {lot.expiresAt && <Badge tone={expired ? "rose" : "slate"}>{expired ? "Vencido" : "Vence"} {date(lot.expiresAt)}</Badge>}</span>} />
      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-[var(--ork-rule)] bg-white/90 p-4"><p className="text-[11px] uppercase tracking-[0.12em] text-slate-500">Existencia</p><p className="mt-1 text-xl font-semibold">{num(qty)} {lot.product.unit}</p></div>
        <div className="rounded-2xl border border-[var(--ork-rule)] bg-white/90 p-4"><p className="text-[11px] uppercase tracking-[0.12em] text-slate-500">Dónde está</p><p className="mt-1 text-sm">{inStock.length ? inStock.map((q) => `${loc.get(q.locationId)?.name}: ${num(q.quantity)}`).join(" · ") : "Sin existencia"}</p></div>
        <div className="rounded-2xl border border-[var(--ork-rule)] bg-white/90 p-4"><p className="text-[11px] uppercase tracking-[0.12em] text-slate-500">Despachado a</p><p className="mt-1 text-sm">{customers.length ? `${customers.filter((c) => c.net > 0).length} ${customers.filter((c) => c.net > 0).length === 1 ? "cliente" : "clientes"} con producto · ${num(customers.reduce((s, c) => s + c.net, 0))} ${lot.product.unit}` : "—"}</p></div>
      </div>
      {customers.length > 0 && (
        <Card title="Despachado a (lista de retiro)" padded={false} className="mb-6"
          actions={<a href={`/inventory/lots/${lot.id}/retiro`} className={btn.small} download>Descargar CSV</a>}>
          <Table head={["Cliente", "NIT", "Despachado", "Devuelto", "Neto", "Documentos"]}>
            {customers.map((c) => (
              <tr key={c.key}>
                <td className={td}>{c.customerId ? <Link href={`/crm/customers/${c.customerId}`} className="hover:underline">{c.name}</Link> : c.name}</td>
                <td className={`${td} text-xs`}>{c.nit ?? "—"}</td>
                <td className={`${td} tabular-nums`}>{num(c.dispatched)}</td>
                <td className={`${td} tabular-nums`}>{c.returned ? num(c.returned) : "—"}</td>
                <td className={`${td} tabular-nums font-medium`}>{num(c.net)}</td>
                <td className={`${td} font-mono text-xs`}>{c.documents.join(", ")}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
      <div className="mb-6 grid gap-6 lg:grid-cols-2">
        <Card title="Origen" actions={origin.levels > 0 ? <span className="text-xs text-slate-500">{origin.levels} {origin.levels === 1 ? "nivel" : "niveles"} de producción</span> : undefined}>
          <p className="mb-3 text-xs text-slate-500">De qué lotes se hizo y de qué proveedor llegó cada uno.</p>
          <LotTree root={origin.root} dir="back" canLinkTransfers />
        </Card>
        <Card title="Destino" actions={destiny.root.children.length > 0 ? <a href={`/inventory/lots/${lot.id}/retiro-ampliado`} className={btn.small} download>Retiro ampliado (CSV)</a> : undefined}>
          <p className="mb-3 text-xs text-slate-500">Qué lotes se fabricaron con este. El retiro ampliado lista a todos los clientes que recibieron este lote o algo hecho con él, en todos los niveles.</p>
          <LotTree root={destiny.root} dir="forward" />
        </Card>
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Trazabilidad" padded={false} className="lg:col-span-2">
          <Table head={["Fecha", "Movimiento", "Desde", "Hacia", "Cantidad", "Documento"]} empty={moves.length === 0}>
            {moves.map((m) => {
              const t = m.transferId ? transfers.get(m.transferId) : undefined;
              return (
                <tr key={m.id}>
                  <td className={`${td} whitespace-nowrap text-xs`}>{dateTime(m.createdAt)}</td>
                  <td className={td}>{TYPE_LABEL[m.type] ?? m.type}</td>
                  <td className={`${td} text-xs`}>{m.fromLocationId ? loc.get(m.fromLocationId)?.name : "—"}</td>
                  <td className={`${td} text-xs`}>{m.toLocationId ? loc.get(m.toLocationId)?.name : "—"}</td>
                  <td className={`${td} tabular-nums`}>{num(m.quantity)}</td>
                  <td className={`${td} text-xs`}>{t ? <Link href={`/inventory/transfers/${t.id}`} className="font-mono text-[var(--ork-violet)] hover:underline">{t.number}</Link> : m.reference}{t?.origin ? ` · ${t.origin}` : ""}{t?.partnerName ? ` · ${t.partnerName}` : ""}</td>
                </tr>
              );
            })}
          </Table>
          {totalMoves > moves.length && (
            <p className="border-t border-slate-100 px-5 py-3 text-sm">
              <span className="text-slate-500">Mostrando {moves.length} de {totalMoves} movimientos · </span>
              <Link href={`/inventory/lots/${lot.id}?mov=${show + PAGE}`} scroll={false} className="font-medium text-[var(--ork-violet)] hover:underline">Ver más</Link>
            </p>
          )}
        </Card>
        {ctx.can("inventory.write") && (
          <Card title="Datos del lote">
            <ActionForm action={saveLot} className="space-y-3">
              <input type="hidden" name="id" value={lot.id} />
              <Field label="Vencimiento"><input type="date" name="expiresAt" defaultValue={lot.expiresAt ? lot.expiresAt.toISOString().slice(0, 10) : ""} className={input} /></Field>
              <Field label="Notas"><textarea name="notes" rows={3} defaultValue={lot.notes ?? ""} maxLength={1000} className={input} /></Field>
              <SubmitButton className={btn.primary}>Guardar</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
