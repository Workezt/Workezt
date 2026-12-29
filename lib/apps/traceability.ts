import type { OrgContext } from "@/lib/core/context";
import { getWorkflow } from "@/lib/core/workflow";
import { canSeeOwned } from "@/lib/core/scope";
import { canSeeCustomer, canSeeTransfer, invoiceScope, paymentScope, transferScope } from "./crm";
import { TRANSFER_STATUS } from "@/lib/ui/stock-labels";
import { chainObjects, linkedRecords } from "./custom-chain";

/**
 * Trazabilidad de un negocio: cotización → pedido → producción → factura → remisión → comprobante de entrega → pago.
 * Desde cualquier documento se reconstruye la cadena completa (un pedido puede tener varias producciones,
 * entregas parciales, varias facturas y abonos). Solo se consulta lo que el rol puede ver.
 */
type DocKind = "quote" | "sales_order" | "production" | "invoice" | "delivery" | "proof" | "payment";
/** `x:<clave>`: registro de un objeto del Builder ligado al pedido o a su producción */
export type TraceKind = DocKind | `x:${string}`;
type DocStage = "quote" | "order" | "production" | "invoice" | "delivery" | "proof" | "payment";
export type StageKey = DocStage | `x:${string}`;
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

export type TraceStage = { key: StageKey; label: string; code: string; icon: string; state: StageState; nodes: TraceNode[]; hint: string; /** Objeto del Builder: se muestra, pero no cuenta en el avance */ extra?: boolean };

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

const STAGES: { key: DocStage; label: string; code: string; icon: string; hint: string }[] = [
  { key: "quote", label: "Cotización", code: "COT", icon: "sales", hint: "El pedido se creó sin cotización." },
  { key: "order", label: "Orden de venta", code: "PV", icon: "sales", hint: "Aún no hay pedido: confirma la cotización para crearlo." },
  { key: "production", label: "Orden de producción", code: "OP", icon: "manufacturing", hint: "Sin producción ligada. Desde el pedido usa «Producir faltantes» si hay que fabricar." },
  { key: "invoice", label: "Factura", code: "FAC", icon: "invoicing", hint: "Aún no se ha facturado." },
  { key: "delivery", label: "Remisión", code: "REM", icon: "inventory", hint: "Aún no hay entrega (remisión) para este pedido." },
  { key: "proof", label: "Comprobante de entrega", code: "ENT", icon: "logistics", hint: "Falta registrar quién recibió y su firma en la entrega." },
  { key: "payment", label: "Pago", code: "PAG", icon: "finance", hint: "Aún no hay pagos registrados." },
];

export type FindResult = { kind: TraceKind; id: string; message?: undefined } | { kind?: undefined; id?: undefined; message: string };

/** ¿Es una remisión, es decir, una entrega de mercancía al cliente (operación de despacho hacia la ubicación de clientes)? */
async function isCustomerDelivery(ctx: OrgContext, transferId: string) {
  const t = await ctx.db.transfer.findFirst({ where: { id: transferId }, select: { destLocationId: true, operationType: { select: { kind: true } } } });
  if (!t || t.operationType.kind !== "DELIVERY") return false;
  return !!(await ctx.db.location.findFirst({ where: { id: t.destLocationId, kind: "CUSTOMER" }, select: { id: true } }));
}

/**
 * Busca un documento por su número (COT-00001, PV-00012, FAC-…, REM/salida, ENT-…, OP-…, pago). Respeta el alcance
 * del rol: un vendedor limitado a lo suyo no encuentra facturas, cobros ni entregas de clientes ajenos. Como
 * «Remisión» solo vale una entrega al cliente; otro traslado (recepción, interno, ajuste) devuelve un mensaje.
 */
export async function findDocument(ctx: OrgContext, raw: string): Promise<FindResult | null> {
  const q = raw.trim().toUpperCase();
  if (!q) return null;
  const eq = { equals: q, mode: "insensitive" as const };
  const tries: [TraceKind, () => Promise<{ id: string } | null>][] = [
    ["quote", () => ctx.db.quote.findFirst({ where: { number: eq }, select: { id: true } })],
    ["sales_order", () => ctx.db.salesOrder.findFirst({ where: { number: eq }, select: { id: true } })],
    ["invoice", async () => ctx.db.invoice.findFirst({ where: { AND: [{ number: eq }, await invoiceScope(ctx)] }, select: { id: true } })],
    ["production", () => ctx.db.productionOrder.findFirst({ where: { number: eq }, select: { id: true } })],
    ["delivery", async () => ctx.db.transfer.findFirst({ where: { AND: [{ number: eq }, await transferScope(ctx)] }, select: { id: true } })],
    ["proof", () => ctx.db.deliveryProof.findFirst({ where: { number: eq }, select: { id: true } })],
    ["payment", async () => ctx.db.payment.findFirst({ where: { AND: [{ number: eq }, await paymentScope(ctx)] }, select: { id: true } })],
  ];
  for (const [kind, find] of tries) {
    const hit = await find().catch(() => null);
    if (!hit) continue;
    if (kind === "delivery" && !(await isCustomerDelivery(ctx, hit.id))) {
      return { message: `${q} es un movimiento de inventario (recepción, traslado o ajuste), no una remisión a un cliente: búscalo en Inventario.` };
    }
    return { kind, id: hit.id };
  }
  for (const o of await readableObjects(ctx)) {
    const hit = await ctx.db.customRecord.findFirst({ where: { entityKey: o.ent.key, number: eq }, select: { id: true } });
    if (hit) return { kind: `x:${o.ent.key}`, id: hit.id };
  }
  return null;
}

/** Objetos del Builder ligados a la cadena de venta que este rol puede ver. */
const readableObjects = async (ctx: OrgContext) => (await chainObjects(ctx)).filter((o) => ctx.can(`custom.${o.ent.key}.read`));

export async function buildTrace(ctx: OrgContext, kind: TraceKind, id: string): Promise<Trace | null> {
  // 1. Del documento de partida a los pedidos y cotizaciones raíz
  let soIds: string[] = [];
  let quoteIds: string[] = [];
  let moSeed: string[] = [];
  let invoiceSeed: string[] = [];
  let transferSeed: string[] = [];
  const objects = await readableObjects(ctx);
  const start = objects.find((o) => kind === `x:${o.ent.key}`);
  if (kind.startsWith("x:")) {
    const [rec] = start ? await linkedRecords(ctx, start, { self: id }) : [];
    if (!start || !rec) return null;
    const data = rec.data as Record<string, unknown>;
    const order = data[start.chain.orderField], production = data[start.chain.productionField];
    if (order) soIds = [String(order)];
    if (production) {
      const mo = await ctx.db.productionOrder.findUnique({ where: { id: String(production) }, select: { id: true, salesOrderId: true } });
      if (mo) { moSeed = [mo.id]; if (!soIds.length && mo.salesOrderId) soIds = [mo.salesOrderId]; }
    }
  } else if (kind === "quote") {
    quoteIds = [id];
  } else if (kind === "sales_order") {
    soIds = [id];
  } else if (kind === "production") {
    const mo = await ctx.db.productionOrder.findUnique({ where: { id }, select: { salesOrderId: true } });
    if (!mo) return null;
    moSeed = [id];
    if (mo.salesOrderId) soIds = [mo.salesOrderId];
  } else if (kind === "invoice" || kind === "payment") {
    // Cobros y facturas solo si el rol los puede ver (vendedor limitado: de sus clientes o pedidos)
    const pay = kind === "payment" ? await ctx.db.payment.findFirst({ where: { AND: [{ id }, await paymentScope(ctx)] }, select: { invoiceId: true } }) : null;
    const invId = kind === "invoice" ? id : pay?.invoiceId;
    if (!invId) return null;
    const inv = await ctx.db.invoice.findFirst({ where: { AND: [{ id: invId }, await invoiceScope(ctx)] }, select: { salesOrderId: true, quoteId: true, refundOfId: true } });
    if (!inv) return null;
    invoiceSeed = [invId];
    let root = inv;
    // Nota crédito: no guarda el pedido; la cadena sale de la factura que acredita (mismos totales que desde el pedido)
    if (inv.refundOfId) {
      invoiceSeed.push(inv.refundOfId);
      root = (await ctx.db.invoice.findUnique({ where: { id: inv.refundOfId }, select: { salesOrderId: true, quoteId: true, refundOfId: true } })) ?? inv;
    }
    if (root.salesOrderId) soIds = [root.salesOrderId];
    if (root.quoteId) quoteIds = [root.quoteId];
  } else if (kind === "delivery" || kind === "proof") {
    const tid = kind === "delivery" ? id : (await ctx.db.deliveryProof.findUnique({ where: { id }, select: { transferId: true } }))?.transferId;
    if (!tid) return null;
    if (!(await isCustomerDelivery(ctx, tid)) || !(await canSeeTransfer(ctx, tid))) return null;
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

  const [invScope, payScope, trScope] = await Promise.all([
    can.inv ? invoiceScope(ctx) : {}, can.inv ? paymentScope(ctx) : {}, can.stock ? transferScope(ctx) : {},
  ]);
  const [quotes, mos, invoicesFound, deliveries, quoteWf, soWf, moWf] = await Promise.all([
    quoteIds.length ? ctx.db.quote.findMany({ where: { id: { in: quoteIds } }, include: { customer: { select: { id: true, name: true } } } }) : [],
    can.mrp && (soIds.length || moSeed.length)
      ? ctx.db.productionOrder.findMany({ where: { OR: [...(soIds.length ? [{ salesOrderId: { in: soIds } }] : []), ...(moSeed.length ? [{ id: { in: moSeed } }] : [])] }, orderBy: { createdAt: "asc" } })
      : [],
    can.inv && (soIds.length || quoteIds.length || invoiceSeed.length)
      ? ctx.db.invoice.findMany({
        where: { AND: [invScope, { type: { in: ["OUT_INVOICE", "OUT_REFUND"] }, OR: [...(soIds.length ? [{ salesOrderId: { in: soIds } }] : []), ...(quoteIds.length ? [{ quoteId: { in: quoteIds } }] : []), ...(invoiceSeed.length ? [{ id: { in: invoiceSeed } }, { refundOfId: { in: invoiceSeed } }] : [])] }] },
        include: { customer: { select: { id: true, name: true } } }, orderBy: { issuedAt: "asc" },
      })
      : [],
    // Remisiones: solo entregas al cliente (las devoluciones y tránsitos ligados al pedido no son remisiones)
    can.stock && (soIds.length || transferSeed.length)
      ? ctx.db.transfer.findMany({
        where: { AND: [trScope, { operationType: { kind: "DELIVERY" } }, { OR: [...(soIds.length ? [{ sourceType: "sales_order", sourceId: { in: soIds } }] : []), ...(transferSeed.length ? [{ id: { in: transferSeed } }] : [])] }] },
        include: { lines: true }, orderBy: { createdAt: "asc" },
      })
      : [],
    getWorkflow(ctx.db, "quote"), getWorkflow(ctx.db, "sales_order"), getWorkflow(ctx.db, "production"),
  ]);
  // Notas crédito de las facturas encontradas (no guardan el pedido): así los totales son los mismos se parta de donde se parta
  const refunds = invoicesFound.length ? await ctx.db.invoice.findMany({
    where: { AND: [invScope, { type: "OUT_REFUND", refundOfId: { in: invoicesFound.map((i) => i.id) }, id: { notIn: invoicesFound.map((i) => i.id) } }] },
    include: { customer: { select: { id: true, name: true } } }, orderBy: { issuedAt: "asc" },
  }) : [];
  const invoices = [...invoicesFound, ...refunds].sort((a, b) => a.issuedAt.getTime() - b.issuedAt.getTime());
  const [proofs, payments, moProducts] = await Promise.all([
    deliveries.length ? ctx.db.deliveryProof.findMany({ where: { transferId: { in: deliveries.map((d) => d.id) } } }) : [],
    invoices.length ? ctx.db.payment.findMany({ where: { AND: [payScope, { invoiceId: { in: invoices.map((i) => i.id) } }] }, orderBy: { date: "asc" } }) : [],
    mos.length ? ctx.db.product.findMany({ where: { id: { in: mos.map((m) => m.productId) } }, select: { id: true, name: true, unit: true } }) : [],
  ]);
  // Registros de objetos del Builder ligados a estos pedidos o producciones: una etapa por objeto que tenga alguno
  const linked: { o: (typeof objects)[number]; records: Awaited<ReturnType<typeof linkedRecords>>; wf: Awaited<ReturnType<typeof getWorkflow>> }[] = [];
  for (const o of objects) {
    const records = await linkedRecords(ctx, o, { orders: soIds, productions: uniq([...moSeed, ...mos.map((m) => m.id)]), self: o === start ? id : undefined });
    if (records.length) linked.push({ o, records, wf: await getWorkflow(ctx.db, `x:${o.ent.key}`) });
  }
  if (!quotes.length && !orders.length && !mos.length && !invoices.length && !deliveries.length && !linked.length) return null;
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

  const byStage: Record<DocStage, TraceNode[]> = { quote: quoteNodes, order: orderNodes, production: moNodes, invoice: invoiceNodes, delivery: deliveryNodes, proof: proofNodes, payment: paymentNodes };
  const visible: Record<DocStage, boolean> = { quote: can.sales, order: can.sales, production: can.mrp, invoice: can.inv, delivery: can.stock, proof: can.stock, payment: can.inv };
  const deliveredAll = deliveries.some((d) => d.status === "done");
  // Pedidos solo de servicios: no hay nada que fabricar, despachar ni firmar
  const onlyServices = orders.length > 0 && orders.every((o) => !o.lines.some((l) => l.kind === "PRODUCT" && l.productId));
  const SKIP_HINT: Partial<Record<DocStage, string>> = {
    quote: "Pedido directo, sin cotización.",
    production: onlyServices ? "Pedido de servicios: no hay nada que fabricar." : "Se despachó de inventario, sin fabricar.",
    delivery: "Pedido de servicios: no hay mercancía que despachar.",
    proof: "Pedido de servicios: no hay entrega que firmar.",
  };
  const main: TraceStage[] = STAGES.map((s) => {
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

  const extras: TraceStage[] = linked.map(({ o, records, wf }) => {
    const nodes: TraceNode[] = records.map((r) => {
      const final = !!wf?.states.find((s) => s.key === r.status)?.isFinal;
      return {
        kind: `x:${o.ent.key}`, id: r.id, number: r.number, href: `/x/${o.ent.key}/${r.id}`, status: wfState(wf, r.status), date: r.createdAt,
        completedAt: final ? r.updatedAt : null, complete: final && r.status !== "canceled", canceled: r.status === "canceled", current: isCurrent(`x:${o.ent.key}`, r.id),
      };
    });
    const live = nodes.filter((x) => !x.canceled);
    return { key: `x:${o.ent.key}`, label: o.ent.label, code: o.ent.prefix, icon: o.ent.icon, hint: "", extra: true, nodes, state: live.length && live.every((x) => x.complete) ? "done" : live.length ? "active" : "skipped" };
  });
  // Van después del pedido: es el trabajo que se hace para cumplirlo
  const stages = [...main.slice(0, 2), ...extras, ...main.slice(2)];

  const counted = main.filter((s) => s.state !== "hidden" && s.state !== "skipped");
  const stagesDone = counted.filter((s) => s.state === "done").length;
  const sum = (xs: TraceNode[], ok: boolean) => (ok ? xs.filter((x) => !x.canceled).reduce((a, x) => a + (x.amount ?? 0), 0) : 0);
  const quoted = sum(quoteNodes, can.sales), ordered = sum(orderNodes, can.sales), invoiced = sum(invoiceNodes, can.inv), paid = sum(paymentNodes, can.inv);
  const balance = can.inv ? invoices.filter((i) => i.type === "OUT_INVOICE" && i.status === "issued").reduce((a, i) => a + n(i.balance), 0) : 0;
  const prodLines = orders.flatMap((o) => o.lines.filter((l) => l.kind === "PRODUCT"));
  const qOrdered = prodLines.reduce((a, l) => a + n(l.quantity), 0);
  const qDelivered = prodLines.reduce((a, l) => a + n(l.deliveredQty), 0);
  const all = (main.some((s) => s.nodes.length) ? main : stages).flatMap((s) => s.nodes);
  const startedAt = all.length ? new Date(Math.min(...all.map((x) => x.date.getTime()))) : null;
  const ends = all.map((x) => (x.completedAt ?? x.date).getTime());
  const complete = counted.length > 0 && stagesDone === counted.length;
  const finishedAt = complete && ends.length ? new Date(Math.max(...ends)) : null;
  const ref = finishedAt ?? new Date();
  const customer = (can.sales ? orders[0]?.customer ?? quotes[0]?.customer : null) ?? (can.inv ? invoices[0]?.customer : null) ?? null;
  const headNumber = (can.sales ? orders[0]?.number ?? quotes[0]?.number : null) ?? (can.mrp ? mos[0]?.number : null) ?? (can.inv ? invoices[0]?.number : null) ?? (can.stock ? deliveries[0]?.number : null) ?? linked[0]?.records[0]?.number ?? "";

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

// ───────────── Retiro de un lote del mercado (recall) ─────────────

export type RecallRow = { customerKey: string; customer: string; nit: string | null; document: string; transferId: string | null; date: Date; quantity: number };
export type RecallCustomer = { key: string; customerId: string | null; name: string; nit: string | null; dispatched: number; returned: number; net: number; documents: string[] };

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * A quién llegó un lote o serie: todos los movimientos hacia la ubicación de clientes (agregados en la base, sin
 * límite de filas), menos lo que los clientes devolvieron. Agrupa por cliente (el del pedido o venta POS que originó
 * la entrega; si no hay, el nombre de la remisión) y da una fila por documento para la lista de retiro.
 */
export async function lotRecall(ctx: Pick<OrgContext, "db"> & Partial<Pick<OrgContext, "restricted" | "user">>, lotId: string): Promise<{ rows: RecallRow[]; customers: RecallCustomer[] }> {
  const custLocs = (await ctx.db.location.findMany({ where: { kind: "CUSTOMER" }, select: { id: true } })).map((l) => l.id);
  if (!custLocs.length) return { rows: [], customers: [] };
  const agg = (where: object) => ctx.db.stockMovement.groupBy({ by: ["transferId", "reference"], where: { lotId, ...where }, _sum: { quantity: true }, _max: { createdAt: true } });
  const [out, back] = await Promise.all([agg({ toLocationId: { in: custLocs } }), agg({ fromLocationId: { in: custLocs } })]);
  const tIds = uniq([...out, ...back].map((g) => g.transferId).filter((x): x is string => !!x));
  const transfers = tIds.length ? await ctx.db.transfer.findMany({ where: { id: { in: tIds } }, select: { id: true, number: true, partnerName: true, sourceType: true, sourceId: true, doneAt: true } }) : [];
  // Devoluciones (reversal) y tránsitos apuntan a la entrega original: el cliente sale de ella
  const parentIds = uniq(transfers.filter((t) => ["reversal", "transit"].includes(t.sourceType ?? "") && t.sourceId).map((t) => t.sourceId!));
  const parents = parentIds.length ? await ctx.db.transfer.findMany({ where: { id: { in: parentIds } }, select: { id: true, number: true, partnerName: true, sourceType: true, sourceId: true, doneAt: true } }) : [];
  const tById = new Map([...transfers, ...parents].map((t) => [t.id, t]));
  const origin = (t: (typeof transfers)[number]) => (["reversal", "transit"].includes(t.sourceType ?? "") && t.sourceId && tById.get(t.sourceId)) || t;
  // Las devoluciones de cliente (customer_return) apuntan al pedido, igual que sus entregas
  const fromOrder = (t: { sourceType: string | null }) => t.sourceType === "sales_order" || t.sourceType === "customer_return";
  const soIds = uniq([...tById.values()].filter((t) => fromOrder(t) && t.sourceId).map((t) => t.sourceId!));
  const posIds = uniq([...tById.values()].filter((t) => t.sourceType === "pos_order" && t.sourceId).map((t) => t.sourceId!));
  const [orders, pos] = await Promise.all([
    soIds.length ? ctx.db.salesOrder.findMany({ where: { id: { in: soIds } }, select: { id: true, customerId: true } }) : [],
    posIds.length ? ctx.db.posOrder.findMany({ where: { id: { in: posIds } }, select: { id: true, customerId: true, customerName: true, customerDoc: true } }) : [],
  ]);
  const custIds = uniq([...orders.map((o) => o.customerId), ...pos.map((p) => p.customerId)].filter((x): x is string => !!x));
  const customers = new Map((custIds.length ? await ctx.db.customer.findMany({ where: { id: { in: custIds } }, select: { id: true, name: true, taxId: true, ownerId: true } }) : []).map((c) => [c.id, c]));
  // Vendedor limitado: los clientes de otros vendedores se suman sin nombre, para que el total del retiro siga completo
  const seen = (c: { ownerId: string | null }) => !ctx.restricted || !ctx.user || canSeeCustomer({ restricted: ctx.restricted, user: ctx.user }, c);
  const soCust = new Map(orders.map((o) => [o.id, o.customerId]));
  const posBy = new Map(pos.map((p) => [p.id, p]));

  const who = (transferId: string | null) => {
    const t0 = transferId ? tById.get(transferId) : undefined;
    const t = t0 ? origin(t0) : undefined;
    const p = t?.sourceType === "pos_order" && t.sourceId ? posBy.get(t.sourceId) : undefined;
    const cid = t && fromOrder(t) && t.sourceId ? soCust.get(t.sourceId) : p?.customerId;
    const c = cid ? customers.get(cid) : undefined;
    if (c && !seen(c)) return { key: "otros", customerId: null, name: "Otros clientes", nit: null };
    if (c) return { key: `c:${c.id}`, customerId: c.id, name: c.name, nit: c.taxId ?? null };
    const name = (p?.customerName || t?.partnerName || t0?.partnerName || "").trim();
    return name ? { key: `n:${name.toLowerCase()}`, customerId: null, name, nit: p?.customerDoc ?? null } : { key: "?", customerId: null, name: "Sin cliente identificado", nit: null };
  };

  const rows: RecallRow[] = [];
  const by = new Map<string, RecallCustomer>();
  for (const [list, sign] of [[out, 1], [back, -1]] as const) {
    for (const g of list) {
      const qty = n(g._sum.quantity);
      if (!qty) continue;
      const w = who(g.transferId);
      const t = g.transferId ? tById.get(g.transferId) : undefined;
      const doc = t?.number ?? g.reference ?? "—";
      rows.push({ customerKey: w.key, customer: w.name, nit: w.nit, document: doc, transferId: t?.id ?? null, date: t?.doneAt ?? g._max.createdAt ?? new Date(0), quantity: r3(sign * qty) });
      const c = by.get(w.key) ?? { key: w.key, customerId: w.customerId, name: w.name, nit: w.nit, dispatched: 0, returned: 0, net: 0, documents: [] };
      if (sign > 0) c.dispatched = r3(c.dispatched + qty); else c.returned = r3(c.returned + qty);
      c.net = r3(c.dispatched - c.returned);
      if (!c.documents.includes(doc)) c.documents.push(doc);
      by.set(w.key, c);
    }
  }
  rows.sort((a, b) => a.customer.localeCompare(b.customer) || a.date.getTime() - b.date.getTime());
  return { rows, customers: [...by.values()].sort((a, b) => b.net - a.net || a.name.localeCompare(b.name)) };
}

/** Lista de retiro en CSV (separador «;» y BOM para Excel en español). */
export function recallCsv(rows: RecallRow[], customers: RecallCustomer[]) {
  const cell = (v: string | number | null) => {
    if (typeof v === "number") return String(v).replace(".", ",");
    // Texto que Excel tomaría como fórmula se antepone con «'»
    const s = /^[=+\-@\t\r]/.test(v ?? "") ? `'${v}` : v ?? "";
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const net = new Map(customers.map((c) => [c.key, c.net]));
  const lines = [["Cliente", "NIT / documento", "Documento", "Fecha", "Cantidad", "Neto del cliente"].join(";")];
  for (const r of rows) lines.push([r.customer, r.nit, r.document, r.date.toLocaleDateString("en-CA", { timeZone: "America/Bogota" }), r.quantity, net.get(r.customerKey) ?? 0].map(cell).join(";"));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
