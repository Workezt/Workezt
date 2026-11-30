import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { stateLabel } from "@/components/workflow-bar";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date, num } from "@/lib/ui/format";
import { nowMs } from "@/lib/ui/clock";

export const metadata = { title: "Órdenes de producción" };

const activeStatuses = ["confirmed", "in_progress"];
const filters = [
  ["", "Todas"], ["active", "Activas"], ["late", "Atrasadas"], ["draft", "Borradores"], ["done", "Completadas"],
];

export default async function ProductionOrders({ searchParams }: PageProps<"/manufacturing/orders">) {
  const ctx = await requireModule("manufacturing", "manufacturing.read");
  const params = await searchParams;
  const status = typeof params.estado === "string" && filters.some(([key]) => key === params.estado) ? params.estado : "";
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 120) : "";
  const cutoff = new Date(nowMs() - 86400000);
  const match = { contains: q, mode: "insensitive" as const };
  const productFilter = q ? await ctx.db.product.findMany({
    where: { OR: [{ name: match }, { sku: match }] }, select: { id: true },
  }) : [];
  const where = {
    ...(status === "active" || status === "late" ? { status: { in: activeStatuses } } : status ? { status } : {}),
    ...(status === "late" && { scheduledAt: { lt: cutoff } }),
    ...(q && { OR: [{ number: match }, { origin: match }, { productId: { in: productFilter.map((product) => product.id) } }] }),
  };
  const [orders, total, label, warehouses] = await Promise.all([
    ctx.db.productionOrder.findMany({ where, orderBy: [{ status: "asc" }, { scheduledAt: "asc" }, { id: "asc" }], take: 300 }),
    ctx.db.productionOrder.count({ where }),
    stateLabel(ctx, "production"),
    ctx.db.warehouse.findMany({ select: { id: true, code: true } }),
  ]);
  const products = new Map((await ctx.db.product.findMany({
    where: { id: { in: orders.map((order) => order.productId) } }, select: { id: true, name: true },
  })).map((product) => [product.id, product]));
  const whs = new Map(warehouses.map((warehouse) => [warehouse.id, warehouse.code]));
  return (
    <>
      <PageHeader title="Órdenes de producción" actions={ctx.can("manufacturing.write") && <Link href="/manufacturing/orders/new" className={btn.primary}>Nueva orden</Link>} />
      <div className="mb-4">
        <Card>
          <form className="flex flex-wrap items-end gap-3">
            <Field label="Buscar orden"><input className={input} type="search" name="q" defaultValue={q} maxLength={120} placeholder="Orden, producto u origen" /></Field>
            <Field label="Estado"><select className={input} name="estado" defaultValue={status}>
              {filters.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
            </select></Field>
            <button className={btn.primary}>Filtrar</button>
            {(q || status) && <Link href="/manufacturing/orders" className={btn.secondary}>Limpiar</Link>}
          </form>
        </Card>
      </div>
      <Card title={total > orders.length ? `${orders.length} de ${total} órdenes` : `${total} órdenes`} padded={false}>
        <Table head={["Número", "Producto", "Cantidad", "Producido", "Planta", "Programada", "Origen", "Estado"]} empty={orders.length === 0}>
          {orders.map((o) => { const s = label(o.status); const late = activeStatuses.includes(o.status) && o.scheduledAt < cutoff; return (
            <tr key={o.id} className="hover:bg-slate-50">
              <td className={td}><Link href={`/manufacturing/orders/${o.id}`} className="font-medium hover:underline">{o.number}</Link></td>
              <td className={td}>{products.get(o.productId)?.name}</td>
              <td className={td}>{num(o.quantity)}</td>
              <td className={td}>{num(o.producedQty)}</td>
              <td className={td}>{whs.get(o.warehouseId)}</td>
              <td className={`${td} ${late ? "font-semibold text-[var(--ork-pink)]" : ""}`}>{date(o.scheduledAt)}</td>
              <td className={td}>{o.origin ?? "—"}</td>
              <td className={td}><Badge tone={s.color}>{s.label}</Badge></td>
            </tr>
          ); })}
        </Table>
      </Card>
    </>
  );
}
