import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, Card, PageHeader, Table, td } from "@/components/ui";
import { date, money, num } from "@/lib/ui/format";
import { CREDIT_STATUS, RETURN_KIND, returnScope } from "@/lib/apps/returns";

export const metadata = { title: "Devoluciones" };
const VIEWS = [["", "Todas"], ["CUSTOMER", "De clientes"], ["SUPPLIER", "A proveedores"], ["problem", "Nota crédito pendiente"]] as const;

/** Devoluciones de clientes y a proveedores: lo que entró o salió, su nota crédito y el comprobante. */
export default async function Returns({ searchParams }: PageProps<"/inventory/returns">) {
  const ctx = await requireModule("inventory", "inventory.read");
  const sp = await searchParams;
  const view = VIEWS.some(([k]) => k === sp.kind) ? String(sp.kind ?? "") : "";
  const hideCost = ctx.restricted("deny:costs");
  const rows = await ctx.db.stockReturn.findMany({
    where: { AND: [await returnScope(ctx), view === "problem" ? { creditStatus: { in: ["pending", "failed"] } } : view ? { kind: view } : {}] },
    include: { lines: { select: { quantity: true } } }, orderBy: { createdAt: "desc" }, take: 300,
  });
  const [orders, pos] = await Promise.all([
    ctx.db.salesOrder.findMany({ where: { id: { in: rows.map((r) => r.salesOrderId ?? "") } }, select: { id: true, number: true } }),
    ctx.db.purchaseOrder.findMany({ where: { id: { in: rows.map((r) => r.purchaseOrderId ?? "") } }, select: { id: true, number: true } }),
  ]);
  const docNumber = new Map([...orders, ...pos].map((d) => [d.id, d.number]));
  return (
    <>
      <PageHeader title="Devoluciones" subtitle="Lo que devuelven los clientes y lo que se le devuelve a los proveedores. Se registran desde el pedido, la factura, la orden de compra o la factura del proveedor." />
      <div className="mb-4 flex flex-wrap gap-2">
        {VIEWS.map(([k, label]) => <Link key={k} href={k ? `/inventory/returns?kind=${k}` : "/inventory/returns"} className={`rounded-full border px-3 py-1 text-xs ${view === k ? "border-[var(--ork-violet)] bg-[var(--ork-violet)] text-white" : "border-stone-300 bg-white hover:border-[var(--ork-violet)]"}`}>{label}</Link>)}
      </div>
      <Card padded={false}>
        <Table head={["Devolución", "Tipo", "Tercero", "Documento", "Unidades", ...(hideCost ? [] : ["Valor a costo"]), "Nota crédito", "Fecha"]} empty={rows.length === 0 ? "Sin devoluciones" : false}>
          {rows.map((r) => {
            const st = CREDIT_STATUS[r.creditStatus] ?? CREDIT_STATUS.none;
            const doc = r.salesOrderId ?? r.purchaseOrderId;
            return (
              <tr key={r.id}>
                <td className={td}><Link href={`/inventory/returns/${r.id}`} className="font-mono text-xs font-semibold text-[var(--ork-violet)] underline">{r.number}</Link></td>
                <td className={td}>{RETURN_KIND[r.kind as keyof typeof RETURN_KIND]}{r.condition === "damaged" ? " · dañado" : ""}{r.resolution === "replacement" ? " · repone" : ""}</td>
                <td className={td}>{r.partnerName}</td>
                <td className={td}>{doc ? docNumber.get(doc) ?? "—" : "—"}</td>
                <td className={td}>{num(r.lines.reduce((s, l) => s + Number(l.quantity), 0))}</td>
                {!hideCost && <td className={td}>{money(r.costValue)}</td>}
                <td className={td}><Badge tone={st.tone}>{st.label}</Badge></td>
                <td className={td}>{date(r.createdAt)}</td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </>
  );
}
