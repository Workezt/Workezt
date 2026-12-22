import Link from "@/components/plink";
import { Badge } from "@/components/ui";
import { date, num } from "@/lib/ui/format";
import type { GenNode } from "@/lib/apps/lot-genealogy";

/** Árbol de genealogía de un lote (origen o destino). Sin costos: solo lotes, productos, cantidades y documentos. */
export function LotTree({ root, dir, canLinkTransfers }: { root: GenNode; dir: "back" | "forward"; canLinkTransfers?: boolean }) {
  if (!root.children.length && !root.receipts.length) {
    return <p className="text-sm text-slate-500">{dir === "back" ? "Este lote no salió de una producción registrada con lotes ni de una compra." : "Con este lote no se ha fabricado nada (registrado con lotes)."}</p>;
  }
  return (
    <>
      <Receipts node={root} canLinkTransfers={canLinkTransfers} />
      {root.children.length > 0 && <ul className="space-y-1 text-sm">{root.children.map((c) => <Branch key={c.key} node={c} dir={dir} canLinkTransfers={canLinkTransfers} />)}</ul>}
    </>
  );
}

function Receipts({ node, canLinkTransfers }: { node: GenNode; canLinkTransfers?: boolean }) {
  if (!node.receipts.length) return null;
  return (
    <ul className="mb-1 ml-1 space-y-0.5 text-xs text-slate-600">
      {node.receipts.map((r, i) => (
        <li key={`${r.transferId}-${i}`}>
          Recibido de <span className="font-medium">{r.supplier}</span>{r.nit ? ` (NIT ${r.nit})` : ""} · {canLinkTransfers && r.transferId ? <Link href={`/inventory/transfers/${r.transferId}`} className="font-mono hover:underline">{r.document}</Link> : <span className="font-mono">{r.document}</span>}
          {r.purchaseOrder ? ` · ${r.purchaseOrder}` : ""} · {date(r.date)} · {num(r.quantity)}
        </li>
      ))}
    </ul>
  );
}

function Branch({ node, dir, canLinkTransfers }: { node: GenNode; dir: "back" | "forward"; canLinkTransfers?: boolean }) {
  return (
    <li className="border-l border-slate-200 pl-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-0.5">
        {node.lotId
          ? <Link href={`/inventory/lots/${node.lotId}`} className="font-mono text-xs font-semibold text-[var(--ork-violet)] hover:underline">{node.lotName}</Link>
          : <span className="text-xs text-slate-500">{dir === "back" ? "sin lote" : "terminado sin lote"}</span>}
        <span>{node.sku ? `${node.sku} · ` : ""}{node.productName}</span>
        {node.qty !== null && <span className="tabular-nums text-slate-600">{num(node.qty)} {node.unit}</span>}
        {node.expiresAt && <span className="text-xs text-slate-500">vence {date(node.expiresAt)}</span>}
        {node.orders.map((o) => <Link key={o.id} href={`/manufacturing/orders/${o.id}`} className="font-mono text-[11px] text-slate-500 hover:underline">{o.number}</Link>)}
        {node.cycle && <Badge tone="amber">Ya aparece arriba</Badge>}
        {node.truncated && <Badge tone="slate">Hay más niveles</Badge>}
      </div>
      <Receipts node={node} canLinkTransfers={canLinkTransfers} />
      {node.children.length > 0 && <ul className="ml-2 space-y-1">{node.children.map((c) => <Branch key={c.key} node={c} dir={dir} canLinkTransfers={canLinkTransfers} />)}</ul>}
    </li>
  );
}
