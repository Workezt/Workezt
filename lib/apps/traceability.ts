import type { OrgContext } from "@/lib/core/context";
import { getWorkflow } from "@/lib/core/workflow";
import { canSeeOwned } from "@/lib/core/scope";
import { TRANSFER_STATUS } from "@/lib/ui/stock-labels";

/**
 * Trazabilidad de un negocio: cotización → pedido → producción → factura → remisión → comprobante de entrega → pago.
 * Desde cualquier documento se reconstruye la cadena completa (un pedido puede tener varias producciones,
 * entregas parciales, varias facturas y abonos). Solo se consulta lo que el rol puede ver.
 */
export type TraceKind = "quote" | "sales_order" | "production" | "invoice" | "delivery" | "proof" | "payment";
export type StageKey = "quote" | "order" | "production" | "invoice" | "delivery" | "proof" | "payment";
export type StageState = "done" | "active" | "pending" | "skipped" | "hidden";

export type TraceNode = {
  kind: TraceKind;
  id: string;
  number: string;
  href: string;
  status: { label: string; tone: string };
  /** Fecha del documento (creado / emitido) */
  date: Date;
  /** Fecha en que se completó (entregado, terminado, pagado, firmado) */
  completedAt: Date | null;
  complete: boolean;
  /** Cancelado, anulado o rechazado: se muestra pero no cuenta para el avance ni los montos */
  canceled?: boolean;
  amount?: number;
  detail?: string;
  current?: boolean;
};

export type TraceStage = { key: StageKey; label: string; code: string; icon: string; state: StageState; nodes: TraceNode[]; hint: string };

export type Trace = {
  title: string;
  customer: { id: string; name: string } | null;
  stages: TraceStage[];
  events: (TraceNode & { stage: string })[];
  metrics: {
    quoted: number; ordered: number; invoiced: number; paid: number; balance: number;
    deliveredPct: number | null; invoicedPct: number | null; paidPct: number | null;
    startedAt: Date | null; finishedAt: Date | null; cycleDays: number | null;
    progress: number; stagesDone: number; stagesTotal: number;
  };
};

const n = (v: unknown) => Number(v ?? 0);
const uniq = <T,>(xs: T[]) => [...new Set(xs)];
const INVOICE: Record<string, { label: string; tone: string }> = {
  draft: { label: "Borrador", tone: "slate" }, issued: { label: "Emitida", tone: "blue" }, paid: { label: "Pagada", tone: "emerald" }, void: { label: "Anulada", tone: "rose" },
};
const SO_FALLBACK: Record<string, { label: string; tone: string }> = {
  draft: { label: "Borrador", tone: "slate" }, confirmed: { label: "Confirmado", tone: "blue" }, done: { label: "Completado", tone: "emerald" }, canceled: { label: "Cancelado", tone: "rose" },
};

const STAGES: { key: StageKey; label: string; code: string; icon: string; hint: string }[] = [
  { key: "quote", label: "Cotización", code: "COT", icon: "sales", hint: "El pedido se creó sin cotización." },
  { key: "order", label: "Orden de venta", code: "PV", icon: "sales", hint: "Aún no hay pedido: confirma la cotización para crearlo." },
  { key: "production", label: "Orden de producción", code: "OP", icon: "manufacturing", hint: "Sin producción ligada. Desde el pedido usa «Producir faltantes» si hay que fabricar." },
  { key: "invoice", label: "Factura", code: "FAC", icon: "invoicing", hint: "Aún no se ha facturado." },
  { key: "delivery", label: "Remisión", code: "REM", icon: "inventory", hint: "Aún no hay entrega (remisión) para este pedido." },
  { key: "proof", label: "Comprobante de entrega", code: "ENT", icon: "logistics", hint: "Falta registrar quién recibió y su firma en la entrega." },
  { key: "payment", label: "Pago", code: "PAG", icon: "finance", hint: "Aún no hay pagos registrados." },
];

/** Busca un documento por su número (COT-00001, PV-00012, FAC-…, REM/salida, ENT-…, OP-…, pago). */
export async function findDocument(ctx: OrgContext, raw: string): Promise<{ kind: TraceKind; id: string } | null> {
  const q = raw.trim().toUpperCase();
  if (!q) return null;
  const eq = { equals: q, mode: "insensitive" as const };
  const tries: [TraceKind, () => Promise<{ id: string } | null>][] = [
    ["quote", () => ctx.db.quote.findFirst({ where: { number: eq }, select: { id: true } })],
    ["sales_order", () => ctx.db.salesOrder.findFirst({ where: { number: eq }, select: { id: true } })],
    ["invoice", () => ctx.db.invoice.findFirst({ where: { number: eq }, select: { id: true } })],
    ["production", () => ctx.db.productionOrder.findFirst({ where: { number: eq }, select: { id: true } })],
    ["delivery", () => ctx.db.transfer.findFirst({ where: { number: eq }, select: { id: true } })],
    ["proof", () => ctx.db.deliveryProof.findFirst({ where: { number: eq }, select: { id: true } })],
    ["payment", () => ctx.db.payment.findFirst({ where: { number: eq }, select: { id: true } })],
  ];
  for (const [kind, find] of tries) {
    const hit = await find().catch(() => null);
    if (hit) return { kind, id: hit.id };
  }
  return null;
}

export async function buildTrace(ctx: OrgContext, kind: TraceKind, id: string): Promise<Trace | null> {
  // 1. Del documento de partida a los pedidos y cotizaciones raíz
  let soIds: string[] = [];
  let quoteIds: string[] = [];
  let moSeed: string[] = [];
  let invoiceSeed: string[] = [];
  let transferSeed: string[] = [];
  if (kind === "quote") {
    quoteIds = [id];
  } else if (kind === "sales_order") {
    soIds = [id];
  } else if (kind === "production") {
    const mo = await ctx.db.productionOrder.findUnique({ where: { id }, select: { salesOrderId: true } });
    if (!mo) return null;
    moSeed = [id];
    if (mo.salesOrderId) soIds = [mo.salesOrderId];
  } else if (kind === "invoice" || kind === "payment") {
    const invId = kind === "invoice" ? id : (await ctx.db.payment.findUnique({ where: { id }, select: { invoiceId: true } }))?.invoiceId;
    if (!invId) return null;
    const inv = await ctx.db.invoice.findUnique({ where: { id: invId }, select: { salesOrderId: true, quoteId: true, refundOfId: true } });
    if (!inv) return null;
    invoiceSeed = [invId];
    if (inv.salesOrderId) soIds = [inv.salesOrderId];
    if (inv.quoteId) quoteIds = [inv.quoteId];
    if (inv.refundOfId) invoiceSeed.push(inv.refundOfId);
  } else if (kind === "delivery" || kind === "proof") {
    const tid = kind === "delivery" ? id : (await ctx.db.deliveryProof.findUnique({ where: { id }, select: { transferId: true } }))?.transferId;
    if (!tid) return null;
    const t = await ctx.db.transfer.findUnique({ where: { id: tid }, select: { sourceType: true, sourceId: true } });
    if (!t) return null;
    transferSeed = [tid];
    if (t.sourceType === "sales_order" && t.sourceId) soIds = [t.sourceId];
    if (t.sourceType === "production" && t.sourceId) {
      moSeed = [t.sourceId];
      const mo = await ctx.db.productionOrder.findUnique({ where: { id: t.sourceId }, select: { salesOrderId: true } });
      if (mo?.salesOrderId) soIds = [mo.salesOrderId];
    }
  }

  // 2. Completa la familia: cotización ↔ pedidos
  if (quoteIds.length && !soIds.length) soIds = (await ctx.db.salesOrder.findMany({ where: { quoteId: { in: quoteIds } }, select: { id: true } })).map((s) => s.id);
  // Cada etapa solo se consulta si el rol puede ver ese módulo (no basta con que la empresa lo tenga)
  const can = {
    sales: ctx.hasModule("sales") && ctx.can("sales.quotes.read"),
    inv: ctx.hasModule("invoicing") && ctx.can("invoicing.read"),
    mrp: ctx.hasModule("manufacturing") && ctx.can("manufacturing.read"),
    stock: ctx.hasModule("inventory") && ctx.can("inventory.read"),
  };
  const orders = soIds.length ? await ctx.db.salesOrder.findMany({ where: { id: { in: soIds } }, include: { customer: { select: { id: true, name: true } }, lines: true } }) : [];
  quoteIds = uniq([...quoteIds, ...orders.map((o) => o.quoteId).filter((x): x is string => !!x)]);

  const [quotes, mos, invoices, deliveries, quoteWf, soWf, moWf] = await Promise.all([
    quoteIds.length ? ctx.db.quote.findMany({ where: { id: { in: quoteIds } }, include: { customer: { select: { id: true, name: true } } } }) : [],
    can.mrp && (soIds.length || moSeed.length)
      ? ctx.db.productionOrder.findMany({ where: { OR: [...(soIds.length ? [{ salesOrderId: { in: soIds } }] : []), ...(moSeed.length ? [{ id: { in: moSeed } }] : [])] }, orderBy: { createdAt: "asc" } })
      : [],
    can.inv && (soIds.length || quoteIds.length || invoiceSeed.length)
      ? ctx.db.invoice.findMany({
        where: { type: { in: ["OUT_INVOICE", "OUT_REFUND"] }, OR: [...(soIds.length ? [{ salesOrderId: { in: soIds } }] : []), ...(quoteIds.length ? [{ quoteId: { in: quoteIds } }] : []), ...(invoiceSeed.length ? [{ id: { in: invoiceSeed } }, { refundOfId: { in: invoiceSeed } }] : [])] },
        include: { customer: { select: { id: true, name: true } } }, orderBy: { issuedAt: "asc" },
      })
      : [],
    can.stock && (soIds.length || transferSeed.length)
      ? ctx.db.transfer.findMany({ where: { OR: [...(soIds.length ? [{ sourceType: "sales_order", sourceId: { in: soIds } }] : []), ...(transferSeed.length ? [{ id: { in: transferSeed } }] : [])] }, include: { lines: true }, orderBy: { createdAt: "asc" } })
      : [],
    getWorkflow(ctx.db, "quote"), getWorkflow(ctx.db, "sales_order"), getWorkflow(ctx.db, "production"),
  ]);
  const [proofs, payments, moProducts] = await Promise.all([
    deliveries.length ? ctx.db.deliveryProof.findMany({ where: { transferId: { in: deliveries.map((d) => d.id) } } }) : [],
    invoices.length ? ctx.db.payment.findMany({ where: { invoiceId: { in: invoices.map((i) => i.id) } }, orderBy: { date: "asc" } }) : [],
    mos.length ? ctx.db.product.findMany({ where: { id: { in: mos.map((m) => m.productId) } }, select: { id: true, name: true, unit: true } }) : [],
  ]);
  if (!quotes.length && !orders.length && !mos.length && !invoices.length && !deliveries.length) return null;
  // Rol que solo ve sus ventas: la cadena de un pedido o cotización de otro vendedor no existe para él
  if ([...orders, ...quotes].some((d) => !canSeeOwned(ctx, "sales", d.ownerId))) return null;

  const wfState = (wf: Awaited<ReturnType<typeof getWorkflow>>, key: string, fallback?: Record<string, { label: string; tone: string }>) => {
    const st = wf?.states.find((s) => s.key === key);
    return st ? { label: st.label, tone: st.color } : fallback?.[key] ?? { label: key, tone: "slate" };
  };
  const isCurrent = (k: TraceKind, docId: string) => k === kind && docId === id;
  const pname = new Map(moProducts.map((p) => [p.id, p]));

  const quoteNodes: TraceNode[] = quotes.map((q) => ({
    kind: "quote", id: q.id, number: q.number, href: `/sales/quotes/${q.id}`, status: wfState(quoteWf, q.status), date: q.createdAt,
    completedAt: q.signedAt ?? (["approved", "converted"].includes(q.status) ? q.updatedAt : null), complete: ["approved", "converted"].includes(q.status) || !!q.signedAt, canceled: q.status === "rejected",
    amount: n(q.total), detail: q.signedAt ? `Firmada por ${q.signedName ?? "el cliente"}` : q.viewedAt ? "El cliente la vio" : undefined, current: isCurrent("quote", q.id),
  }));
  const orderNodes: TraceNode[] = orders.map((o) => {
    const ordered = o.lines.filter((l) => l.kind === "PRODUCT").reduce((s, l) => s + n(l.quantity), 0);
    const delivered = o.lines.filter((l) => l.kind === "PRODUCT").reduce((s, l) => s + n(l.deliveredQty), 0);
    return {
      kind: "sales_order", id: o.id, number: o.number, href: `/sales/orders/${o.id}`, status: wfState(soWf, o.status, SO_FALLBACK), date: o.createdAt,
      completedAt: null, complete: o.status !== "draft" && o.status !== "canceled", canceled: o.status === "canceled", amount: n(o.total),
      detail: ordered ? `${Math.round((delivered / ordered) * 100)}% entregado` : undefined, current: isCurrent("sales_order", o.id),
    };
  });
  const moNodes: TraceNode[] = mos.map((m) => {
    const p = pname.get(m.productId);
    return {
      kind: "production", id: m.id, number: m.number, href: `/manufacturing/orders/${m.id}`, status: wfState(moWf, m.status), date: m.createdAt,
      completedAt: m.doneAt, complete: m.status === "done", canceled: m.status === "canceled", detail: `${n(m.producedQty)}/${n(m.quantity)} ${p?.unit ?? ""} ${p?.name ?? ""}`.trim(), current: isCurrent("production", m.id),
    };
  });
  const invoiceNodes: TraceNode[] = invoices.map((i) => ({
    kind: "invoice", id: i.id, number: i.number, href: `/invoicing/${i.id}`,
    status: i.type === "OUT_REFUND" ? { label: "Nota crédito", tone: "rose" } : INVOICE[i.status] ?? { label: i.status, tone: "slate" },
    date: i.issuedAt, completedAt: i.paidAt, complete: i.status !== "draft" && i.status !== "void", canceled: i.status === "void", amount: i.type === "OUT_REFUND" ? -n(i.total) : n(i.total),
    detail: i.status === "issued" && n(i.balance) > 0 ? `Saldo ${Math.round(n(i.balance)).toLocaleString("es-CO")}` : undefined, current: isCurrent("invoice", i.id),
  }));
  const deliveryNodes: TraceNode[] = deliveries.map((t) => {
    const qty = t.lines.reduce((s, l) => s + (n(l.doneQty) > 0 ? n(l.doneQty) : n(l.quantity)), 0);
    return {
      kind: "delivery", id: t.id, number: t.number, href: `/inventory/transfers/${t.id}`, status: TRANSFER_STATUS[t.status] ?? { label: t.status, tone: "slate" },
      date: t.createdAt, completedAt: t.doneAt, complete: t.status === "done", canceled: t.status === "canceled", detail: `${qty.toLocaleString("es-CO")} unidades${t.partnerName ? ` · ${t.partnerName}` : ""}`, current: isCurrent("delivery", t.id),
    };
  });
  const proofNodes: TraceNode[] = proofs.map((p) => ({
    kind: "proof", id: p.id, number: p.number, href: `/inventory/transfers/${p.transferId}#comprobante`, status: { label: "Firmado", tone: "emerald" },
    date: p.deliveredAt, completedAt: p.deliveredAt, complete: true, detail: `Recibió ${p.receivedByName}${p.receivedByDocument ? ` · ${p.receivedByDocument}` : ""}`, current: isCurrent("proof", p.id),
  }));
  const paymentNodes: TraceNode[] = payments.map((p) => ({
    kind: "payment", id: p.id, number: p.number, href: p.invoiceId ? `/invoicing/${p.invoiceId}` : "/invoicing/payments", status: { label: "Recibido", tone: "emerald" },
    date: p.date, completedAt: p.date, complete: true, amount: n(p.amount), current: isCurrent("payment", p.id),
  }));

  const byStage: Record<StageKey, TraceNode[]> = { quote: quoteNodes, order: orderNodes, production: moNodes, invoice: invoiceNodes, delivery: deliveryNodes, proof: proofNodes, payment: paymentNodes };
  const visible: Record<StageKey, boolean> = { quote: can.sales, order: can.sales, production: can.mrp, invoice: can.inv, delivery: can.stock, proof: can.stock, payment: can.inv };
  const deliveredAll = deliveries.some((d) => d.status === "done");
  // Pedidos solo de servicios: no hay nada que fabricar, despachar ni firmar
  const onlyServices = orders.length > 0 && orders.every((o) => !o.lines.some((l) => l.kind === "PRODUCT" && l.productId));
  const SKIP_HINT: Partial<Record<StageKey, string>> = {
    quote: "Pedido directo, sin cotización.",
    production: onlyServices ? "Pedido de servicios: no hay nada que fabricar." : "Se despachó de inventario, sin fabricar.",
    delivery: "Pedido de servicios: no hay mercancía que despachar.",
    proof: "Pedido de servicios: no hay entrega que firmar.",
  };
  const stages: TraceStage[] = STAGES.map((s) => {
    const nodes = byStage[s.key];
    const live = nodes.filter((x) => !x.canceled);
    let state: StageState = !visible[s.key] ? "hidden" : live.length === 0 ? "pending" : live.every((x) => x.complete) ? "done" : "active";
    if (state === "pending" && onlyServices && (s.key === "production" || s.key === "delivery" || s.key === "proof")) state = "skipped";
    // Sin cotización (pedido directo) o sin producción (se despachó de inventario): la etapa no aplica
    if (state === "pending" && s.key === "quote" && orders.length) state = "skipped";
    if (state === "pending" && s.key === "production" && (deliveredAll || (orders.length && !moSeed.length && orders.every((o) => o.deliveryStatus !== "none")))) state = "skipped";
    // Una etapa con documentos solo está completa si cubre todo el negocio
    if (state === "done" && s.key === "delivery" && orders.some((o) => o.deliveryStatus !== "full")) state = "active";
    if (s.key === "proof" && state === "pending" && deliveries.some((d) => d.status === "done")) state = "active";
    if (state === "done" && s.key === "proof" && deliveries.some((d) => d.status === "done" && !proofs.some((p) => p.transferId === d.id))) state = "active";
    if (state === "done" && s.key === "invoice" && orders.some((o) => o.invoiceStatus === "to_invoice")) state = "active";
    if (state === "done" && s.key === "payment" && invoices.some((i) => i.type === "OUT_INVOICE" && i.status === "issued" && n(i.balance) > 0)) state = "active";
    const hint = state === "skipped" ? SKIP_HINT[s.key] ?? s.hint : live.length === 0 && nodes.length ? "Todos los documentos de esta etapa están cancelados o anulados." : s.hint;
    return { ...s, nodes: visible[s.key] ? nodes : [], state, hint };
  });

  const counted = stages.filter((s) => s.state !== "hidden" && s.state !== "skipped");
  const stagesDone = counted.filter((s) => s.state === "done").length;
  const sum = (xs: TraceNode[], ok: boolean) => (ok ? xs.filter((x) => !x.canceled).reduce((a, x) => a + (x.amount ?? 0), 0) : 0);
  const quoted = sum(quoteNodes, can.sales), ordered = sum(orderNodes, can.sales), invoiced = sum(invoiceNodes, can.inv), paid = sum(paymentNodes, can.inv);
  const balance = can.inv ? invoices.filter((i) => i.type === "OUT_INVOICE" && i.status === "issued").reduce((a, i) => a + n(i.balance), 0) : 0;
  const prodLines = orders.flatMap((o) => o.lines.filter((l) => l.kind === "PRODUCT"));
  const qOrdered = prodLines.reduce((a, l) => a + n(l.quantity), 0);
  const qDelivered = prodLines.reduce((a, l) => a + n(l.deliveredQty), 0);
  const all = stages.flatMap((s) => s.nodes);
  const startedAt = all.length ? new Date(Math.min(...all.map((x) => x.date.getTime()))) : null;
  const ends = all.map((x) => (x.completedAt ?? x.date).getTime());
  const complete = counted.length > 0 && stagesDone === counted.length;
  const finishedAt = complete && ends.length ? new Date(Math.max(...ends)) : null;
  const ref = finishedAt ?? new Date();
  const customer = (can.sales ? orders[0]?.customer ?? quotes[0]?.customer : null) ?? (can.inv ? invoices[0]?.customer : null) ?? null;
  const headNumber = (can.sales ? orders[0]?.number ?? quotes[0]?.number : null) ?? (can.mrp ? mos[0]?.number : null) ?? (can.inv ? invoices[0]?.number : null) ?? (can.stock ? deliveries[0]?.number : null) ?? "";

  const events = stages.flatMap((s) => s.nodes.map((x) => ({ ...x, stage: s.label }))).sort((a, b) => a.date.getTime() - b.date.getTime());

  return {
    title: headNumber, customer, stages, events,
    metrics: {
      quoted, ordered, invoiced, paid, balance,
      deliveredPct: qOrdered && can.sales ? Math.min(100, Math.round((qDelivered / qOrdered) * 100)) : null,
      invoicedPct: ordered ? Math.min(100, Math.round((invoiced / ordered) * 100)) : null,
      paidPct: invoiced ? Math.min(100, Math.round((paid / invoiced) * 100)) : null,
      startedAt, finishedAt, cycleDays: startedAt ? Math.max(0, Math.round((ref.getTime() - startedAt.getTime()) / 864e5)) : null,
      progress: counted.length ? Math.round((stagesDone / counted.length) * 100) : 0, stagesDone, stagesTotal: counted.length,
    },
  };
}
