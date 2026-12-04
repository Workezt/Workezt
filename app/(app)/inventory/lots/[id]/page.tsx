import Link from "@/components/plink";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date, dateTime, num } from "@/lib/ui/format";
import { nowMs } from "@/lib/ui/clock";
import { saveLot } from "../../actions";

export const metadata = { title: "Trazabilidad de lote" };
const TYPE_LABEL: Record<string, string> = { IN: "Recepción", OUT: "Despacho", ADJUST: "Ajuste", INTERNAL: "Traslado", PRODUCE: "Producción", CONSUME: "Consumo" };

/** Trazabilidad de un lote o serie: dónde está hoy, de dónde vino y a quién/dónde fue (como el informe de trazabilidad de Odoo). */
export default async function LotDetail({ params }: PageProps<"/inventory/lots/[id]">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const { id } = await params;
  const lot = await ctx.db.stockLot.findUnique({ where: { id }, include: { product: true, quants: { where: { quantity: { not: 0 } } } } });
  if (!lot) notFound();
  const [moves, locations] = await Promise.all([
    ctx.db.stockMovement.findMany({ where: { lotId: lot.id }, orderBy: { createdAt: "asc" }, take: 500 }),
    ctx.db.location.findMany({ select: { id: true, name: true, kind: true } }),
  ]);
  const loc = new Map(locations.map((l) => [l.id, l]));
  const transfers = new Map((await ctx.db.transfer.findMany({ where: { id: { in: moves.map((m) => m.transferId ?? "") } }, select: { id: true, number: true, partnerName: true, origin: true } })).map((t) => [t.id, t]));
  const inStock = lot.quants.filter((q) => loc.get(q.locationId)?.kind === "INTERNAL");
  const qty = inStock.reduce((s, q) => s + Number(q.quantity), 0);
  const expired = lot.expiresAt && lot.expiresAt.getTime() < nowMs();
  const customers = [...new Set(moves.filter((m) => m.type === "OUT").map((m) => transfers.get(m.transferId ?? "")?.partnerName).filter(Boolean))];
  const serial = lot.product.tracking === "serial";

  return (
    <>
      <PageHeader title={`${serial ? "Serie" : "Lote"} ${lot.name}`} crumbs={[{ label: "Lotes y series", href: "/inventory/lots" }, { label: lot.name }]}
        subtitle={<span className="flex flex-wrap items-center gap-2"><Link href={`/products/${lot.product.id}`} className="hover:underline">{lot.product.sku} · {lot.product.name}</Link>
          {lot.expiresAt && <Badge tone={expired ? "rose" : "slate"}>{expired ? "Vencido" : "Vence"} {date(lot.expiresAt)}</Badge>}</span>} />
      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-[var(--ork-rule)] bg-white/90 p-4"><p className="text-[11px] uppercase tracking-[0.12em] text-slate-500">Existencia</p><p className="mt-1 text-xl font-semibold">{num(qty)} {lot.product.unit}</p></div>
        <div className="rounded-2xl border border-[var(--ork-rule)] bg-white/90 p-4"><p className="text-[11px] uppercase tracking-[0.12em] text-slate-500">Dónde está</p><p className="mt-1 text-sm">{inStock.length ? inStock.map((q) => `${loc.get(q.locationId)?.name}: ${num(q.quantity)}`).join(" · ") : "Sin existencia"}</p></div>
        <div className="rounded-2xl border border-[var(--ork-rule)] bg-white/90 p-4"><p className="text-[11px] uppercase tracking-[0.12em] text-slate-500">Despachado a</p><p className="mt-1 text-sm">{customers.length ? customers.join(", ") : "—"}</p></div>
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
