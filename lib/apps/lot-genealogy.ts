import type { OrgContext } from "@/lib/core/context";
import { lotRecall } from "./traceability";

/**
 * Genealogía de lotes a través de fabricación (LotLink: lote consumido → lote producido en cada registro de producción).
 *
 * - Hacia atrás (origen): de qué lotes salió un lote, nivel por nivel, hasta la materia prima y el proveedor que la entregó.
 * - Hacia adelante (destino): qué lotes se fabricaron con él, nivel por nivel, y a qué clientes llegó cada uno
 *   (retiro ampliado: la lista de retiro de cada lote del árbol, con lotRecall).
 *
 * Consultas por nivel (una por nivel, no por lote), máximo 10 niveles y sin repetir un lote ya recorrido (ciclos).
 * No muestra costos.
 */
export const MAX_DEPTH = 10;
const MAX_NODES = 2000;
const n = (v: unknown) => Number(v ?? 0);
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const uniq = <T,>(xs: T[]) => [...new Set(xs)];

type Db = Pick<OrgContext, "db">;
type Link = { consumedLotId: string | null; consumedProductId: string; producedLotId: string | null; producedProductId: string; qty: unknown; productionOrderId: string };

export type SupplierReceipt = { lotId: string; document: string; transferId: string | null; supplier: string; nit: string | null; purchaseOrder: string | null; date: Date; quantity: number };
export type GenNode = {
  key: string;
  lotId: string | null; lotName: string | null;
  productId: string; productName: string; sku: string; unit: string;
  expiresAt: Date | null;
  /** Cantidad que pasó del hijo al padre (atrás: lo consumido; adelante: lo consumido de este lote para hacer el hijo) */
  qty: number | null;
  /** Órdenes de producción que unen este nodo con su padre */
  orders: { id: string; number: string }[];
  /** Solo hacia atrás: recepciones de proveedor del lote */
  receipts: SupplierReceipt[];
  children: GenNode[];
  /** El lote ya aparece más arriba en esta rama (no se repite) */
  cycle?: boolean;
  /** Llegó al máximo de niveles: hay más que no se muestra */
  truncated?: boolean;
};
export type Genealogy = { root: GenNode; lots: number; levels: number; truncated: boolean };

/** Recorre los enlaces por niveles desde un lote: atrás sigue producedLotId → consumedLotId; adelante al revés. */
async function walk(ctx: Db, lotId: string, dir: "back" | "forward") {
  const edges = new Map<string, Link[]>();
  const visited = new Set([lotId]);
  let frontier = [lotId], levels = 0;
  while (frontier.length && levels < MAX_DEPTH) {
    const links: Link[] = await ctx.db.lotLink.findMany({
      where: dir === "back" ? { producedLotId: { in: frontier } } : { consumedLotId: { in: frontier } },
      select: { consumedLotId: true, consumedProductId: true, producedLotId: true, producedProductId: true, qty: true, productionOrderId: true },
    });
    if (!links.length) break;
    levels++;
    for (const l of links) {
      const from = (dir === "back" ? l.producedLotId : l.consumedLotId)!;
      edges.set(from, [...(edges.get(from) ?? []), l]);
    }
    const next = uniq(links.map((l) => (dir === "back" ? l.consumedLotId : l.producedLotId)).filter((x): x is string => !!x && !visited.has(x)));
    for (const x of next) visited.add(x);
    frontier = next;
  }
  // Lo que quedó en la frontera al tocar el máximo tiene más niveles sin recorrer
  const more = levels >= MAX_DEPTH && frontier.length
    ? new Set((await ctx.db.lotLink.findMany({ where: dir === "back" ? { producedLotId: { in: frontier } } : { consumedLotId: { in: frontier } }, select: { consumedLotId: true, producedLotId: true } }))
      .map((l) => (dir === "back" ? l.producedLotId : l.consumedLotId)!))
    : new Set<string>();
  return { edges, visited, levels, more };
}

async function loadInfo(ctx: Db, lotIds: string[], edges: Map<string, Link[]>) {
  const lots = await ctx.db.stockLot.findMany({ where: { id: { in: lotIds } }, select: { id: true, name: true, productId: true, expiresAt: true } });
  const all = [...edges.values()].flat();
  const productIds = uniq([...lots.map((l) => l.productId), ...all.map((l) => l.consumedProductId), ...all.map((l) => l.producedProductId)]);
  const orderIds = uniq(all.map((l) => l.productionOrderId));
  const [products, orders] = await Promise.all([
    ctx.db.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, sku: true, unit: true } }),
    orderIds.length ? ctx.db.productionOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, number: true } }) : [],
  ]);
  return { lots: new Map(lots.map((l) => [l.id, l])), products: new Map(products.map((p) => [p.id, p])), orders: new Map(orders.map((o) => [o.id, o])) };
}

function buildTree(rootLotId: string, dir: "back" | "forward", w: Awaited<ReturnType<typeof walk>>, info: Awaited<ReturnType<typeof loadInfo>>, receipts?: Map<string, SupplierReceipt[]>) {
  let budget = MAX_NODES;
  const node = (key: string, lotId: string | null, productId: string, qty: number | null, orderIds: string[]): GenNode => {
    const lot = lotId ? info.lots.get(lotId) : undefined;
    const p = info.products.get(lot?.productId ?? productId);
    return {
      key, lotId, lotName: lot?.name ?? null, productId: lot?.productId ?? productId, productName: p?.name ?? "Producto", sku: p?.sku ?? "", unit: p?.unit ?? "",
      expiresAt: lot?.expiresAt ?? null, qty, orders: uniq(orderIds).map((id) => info.orders.get(id)).filter((o): o is { id: string; number: string } => !!o),
      receipts: (lotId && receipts?.get(lotId)) || [], children: [],
    };
  };
  const expand = (parent: GenNode, path: Set<string>, depth: number) => {
    const links = parent.lotId ? w.edges.get(parent.lotId) ?? [] : [];
    if (!links.length) { if (parent.lotId && w.more.has(parent.lotId)) parent.truncated = true; return; }
    if (depth >= MAX_DEPTH || budget <= 0) { parent.truncated = true; return; }
    // Un hijo por lote (o por producto/orden si no tiene lote), sumando registros y órdenes
    const groups = new Map<string, { lotId: string | null; productId: string; qty: number; orders: string[] }>();
    for (const l of links) {
      const lotId = dir === "back" ? l.consumedLotId : l.producedLotId;
      const productId = dir === "back" ? l.consumedProductId : l.producedProductId;
      // Adelante: lo que cuenta es cuánto del lote padre se consumió para el hijo
      const k = lotId ?? `p:${productId}:${dir === "forward" ? l.productionOrderId : ""}`;
      const g = groups.get(k) ?? { lotId, productId, qty: 0, orders: [] };
      g.qty = r3(g.qty + n(l.qty));
      g.orders.push(l.productionOrderId);
      groups.set(k, g);
    }
    for (const [k, g] of groups) {
      if (budget-- <= 0) { parent.truncated = true; break; }
      const child = node(`${parent.key}>${k}`, g.lotId, g.productId, g.qty, g.orders);
      parent.children.push(child);
      if (g.lotId && path.has(g.lotId)) { child.cycle = true; continue; }
      if (g.lotId) expand(child, new Set([...path, g.lotId]), depth + 1);
    }
    parent.children.sort((a, b) => a.productName.localeCompare(b.productName) || (a.lotName ?? "").localeCompare(b.lotName ?? ""));
  };
  const lot = info.lots.get(rootLotId);
  const root = node(rootLotId, rootLotId, lot?.productId ?? "", null, []);
  expand(root, new Set([rootLotId]), 0);
  return root;
}

/** Recepciones de proveedor de unos lotes (movimientos desde la ubicación de proveedores), con el proveedor de la orden de compra. */
export async function supplierReceipts(ctx: Db, lotIds: string[]) {
  const out = new Map<string, SupplierReceipt[]>();
  if (!lotIds.length) return out;
  const supLocs = (await ctx.db.location.findMany({ where: { kind: "SUPPLIER" }, select: { id: true } })).map((l) => l.id);
  if (!supLocs.length) return out;
  const groups = await ctx.db.stockMovement.groupBy({ by: ["lotId", "transferId", "reference"], where: { lotId: { in: lotIds }, fromLocationId: { in: supLocs } }, _sum: { quantity: true }, _max: { createdAt: true } });
  const tIds = uniq(groups.map((g) => g.transferId).filter((x): x is string => !!x));
  const transfers = tIds.length ? await ctx.db.transfer.findMany({ where: { id: { in: tIds } }, select: { id: true, number: true, partnerName: true, sourceType: true, sourceId: true, doneAt: true } }) : [];
  const poIds = uniq(transfers.filter((t) => t.sourceType === "purchase_order" && t.sourceId).map((t) => t.sourceId!));
  const pos = poIds.length ? await ctx.db.purchaseOrder.findMany({ where: { id: { in: poIds } }, select: { id: true, number: true, supplierId: true } }) : [];
  const sups = pos.length ? await ctx.db.supplier.findMany({ where: { id: { in: uniq(pos.map((p) => p.supplierId)) } }, select: { id: true, name: true, taxId: true } }) : [];
  const tBy = new Map(transfers.map((t) => [t.id, t])), poBy = new Map(pos.map((p) => [p.id, p])), supBy = new Map(sups.map((s) => [s.id, s]));
  for (const g of groups) {
    if (!g.lotId) continue;
    const t = g.transferId ? tBy.get(g.transferId) : undefined;
    const po = t?.sourceType === "purchase_order" && t.sourceId ? poBy.get(t.sourceId) : undefined;
    const s = po ? supBy.get(po.supplierId) : undefined;
    out.set(g.lotId, [...(out.get(g.lotId) ?? []), {
      lotId: g.lotId, document: t?.number ?? g.reference ?? "—", transferId: t?.id ?? null, supplier: s?.name ?? t?.partnerName ?? "Proveedor sin identificar", nit: s?.taxId ?? null,
      purchaseOrder: po?.number ?? null, date: t?.doneAt ?? g._max.createdAt ?? new Date(0), quantity: r3(n(g._sum.quantity)),
    }]);
  }
  return out;
}

/** Origen de un lote: árbol de los lotes que se consumieron para hacerlo (recursivo) y de qué proveedor llegó cada uno. */
export async function lotBackward(ctx: Db, lotId: string): Promise<Genealogy> {
  const w = await walk(ctx, lotId, "back");
  const [info, receipts] = await Promise.all([loadInfo(ctx, [...w.visited], w.edges), supplierReceipts(ctx, [...w.visited])]);
  const root = buildTree(lotId, "back", w, info, receipts);
  return { root, lots: w.visited.size, levels: w.levels, truncated: w.more.size > 0 };
}

/** Destino de un lote: árbol de los lotes que se fabricaron con él (recursivo). */
export async function lotForward(ctx: Db, lotId: string): Promise<Genealogy> {
  const w = await walk(ctx, lotId, "forward");
  const info = await loadInfo(ctx, [...w.visited], w.edges);
  const root = buildTree(lotId, "forward", w, info);
  return { root, lots: w.visited.size, levels: w.levels, truncated: w.more.size > 0 };
}

export type ExpandedRecallRow = { customerKey: string; customer: string; nit: string | null; lotId: string; lot: string; product: string; sku: string; unit: string; level: number; document: string; transferId: string | null; date: Date; quantity: number };
export type ExpandedRecallCustomer = { key: string; customerId: string | null; name: string; nit: string | null; lots: string[]; documents: string[]; withProduct: boolean };

/**
 * Retiro ampliado: a quién llegó el lote y todo lo que se fabricó con él, por todos los niveles de producción.
 * Una fila por cliente, lote y documento (despachos en positivo, devoluciones en negativo).
 * Productos fabricados sin lote no se pueden seguir hasta el cliente: se devuelven en `untraced`.
 */
export async function expandedRecall(ctx: Db, lotId: string) {
  const w = await walk(ctx, lotId, "forward");
  const info = await loadInfo(ctx, [...w.visited], w.edges);
  // Nivel de cada lote (0 = el lote buscado)
  const level = new Map<string, number>([[lotId, 0]]);
  for (let frontier = [lotId], d = 0; frontier.length && d < MAX_DEPTH; d++) {
    const next: string[] = [];
    for (const id of frontier) for (const l of w.edges.get(id) ?? []) if (l.producedLotId && !level.has(l.producedLotId)) { level.set(l.producedLotId, d + 1); next.push(l.producedLotId); }
    frontier = next;
  }
  const untraced = uniq([...w.edges.values()].flat().filter((l) => !l.producedLotId).map((l) => `${l.productionOrderId}|${l.producedProductId}`))
    .map((k) => { const [o, p] = k.split("|"); return { order: info.orders.get(o)?.number ?? "—", product: info.products.get(p)?.name ?? "Producto" }; });
  const ids = [...level.keys()];
  const rows: ExpandedRecallRow[] = [];
  const by = new Map<string, ExpandedRecallCustomer & { net: Map<string, number> }>();
  // La lista de retiro de cada lote del árbol (de a pocos para no saturar la base)
  for (let i = 0; i < ids.length; i += 4) {
    const chunk = ids.slice(i, i + 4);
    const recalls = await Promise.all(chunk.map((id) => lotRecall(ctx, id)));
    chunk.forEach((id, j) => {
      const lot = info.lots.get(id);
      const p = info.products.get(lot?.productId ?? "");
      for (const r of recalls[j].rows) {
        rows.push({ customerKey: r.customerKey, customer: r.customer, nit: r.nit, lotId: id, lot: lot?.name ?? "—", product: p?.name ?? "", sku: p?.sku ?? "", unit: p?.unit ?? "", level: level.get(id) ?? 0, document: r.document, transferId: r.transferId, date: r.date, quantity: r.quantity });
        const c = by.get(r.customerKey) ?? { key: r.customerKey, customerId: null, name: r.customer, nit: r.nit, lots: [] as string[], documents: [] as string[], withProduct: false, net: new Map<string, number>() };
        if (!c.lots.includes(lot?.name ?? "—")) c.lots.push(lot?.name ?? "—");
        if (!c.documents.includes(r.document)) c.documents.push(r.document);
        c.net.set(id, r3((c.net.get(id) ?? 0) + r.quantity));
        by.set(r.customerKey, c);
      }
      for (const rc of recalls[j].customers) { const c = by.get(rc.key); if (c && rc.customerId) c.customerId = rc.customerId; }
    });
  }
  rows.sort((a, b) => a.customer.localeCompare(b.customer) || a.level - b.level || a.date.getTime() - b.date.getTime());
  const customers: ExpandedRecallCustomer[] = [...by.values()].map(({ net, ...c }) => ({ ...c, withProduct: [...net.values()].some((q) => q > 0) }))
    .sort((a, b) => Number(b.withProduct) - Number(a.withProduct) || a.name.localeCompare(b.name));
  return { rows, customers, lots: ids.length, levels: w.levels, truncated: w.more.size > 0, untraced };
}

/** Retiro ampliado en CSV (separador «;» y BOM para Excel en español). */
export function expandedRecallCsv(rows: ExpandedRecallRow[]) {
  const cell = (v: string | number | null) => {
    if (typeof v === "number") return String(v).replace(".", ",");
    // Texto que Excel tomaría como fórmula se antepone con «'»
    const s = /^[=+\-@\t\r]/.test(v ?? "") ? `'${v}` : v ?? "";
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [["Cliente", "NIT / documento", "Lote", "Producto", "Nivel", "Documento", "Fecha", "Cantidad", "Unidad"].join(";")];
  for (const r of rows) lines.push([r.customer, r.nit, r.lot, r.sku ? `${r.sku} · ${r.product}` : r.product, r.level, r.document, r.date.toLocaleDateString("en-CA", { timeZone: "America/Bogota" }), r.quantity, r.unit].map(cell).join(";"));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** Búsqueda de lotes por nombre (o SKU del producto) para la pantalla de trazabilidad. */
export async function searchLots(ctx: Db, q: string) {
  const term = q.trim().slice(0, 80);
  if (!term) return [];
  return ctx.db.stockLot.findMany({
    where: { OR: [{ name: { contains: term, mode: "insensitive" } }, { product: { sku: { equals: term, mode: "insensitive" } } }] },
    select: { id: true, name: true, expiresAt: true, createdAt: true, product: { select: { id: true, name: true, sku: true, tracking: true } } },
    orderBy: [{ createdAt: "desc" }], take: 30,
  });
}
