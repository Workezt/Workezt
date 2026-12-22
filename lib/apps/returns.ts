import type { ExecContext, OrgContext } from "@/lib/core/context";
import { nextNumber } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { addActivity } from "@/lib/core/notify";
import { canSeeCustomer, crmOwnId, ValidationError } from "./crm";
import { isTracked, type LotRequest } from "./lots";
import { assertWholeQuantities, moveInTx, operationType, virtualLocation } from "./stock";

/**
 * Devoluciones que mueven el inventario.
 *
 * Cliente (DEV-): desde un pedido entregado (o una de sus facturas) se eligen líneas, cantidades (hasta lo entregado
 * menos lo ya devuelto) y lotes (solo lotes que se le despacharon a ese cliente en ese pedido). Entra a la bodega
 * elegida (buen estado) o a la de averías (dañado, con no conformidad opcional) con una transferencia
 * `customer_return` (sourceId = pedido), al costo con el que salió (o el costo promedio actual). El pedido guarda
 * lo devuelto (returnedQty) y, si se pide, se emite la nota crédito por líneas (concepto 1) o la anulación
 * (concepto 2) cuando vuelve todo lo facturado.
 *
 * Proveedor (DVP-): desde una compra recibida se eligen líneas, cantidades (hasta lo recibido) y lotes (de los que
 * llegaron en esa compra). Sale a «Proveedores» con una transferencia `purchase_return` (sourceId = orden), baja lo
 * recibido y registra la nota crédito del proveedor (Bill IN_REFUND) sobre su factura. «Nota crédito»: la orden
 * queda por lo recibido; «Reposición»: la orden vuelve a quedar pendiente por esa cantidad.
 *
 * Todo se hace con un candado por documento (dos clics, dos pestañas: una sola devolución) y, si el formulario
 * trae su llave (`token`), el mismo envío nunca registra dos devoluciones.
 */
type Tx = Parameters<Parameters<ExecContext["db"]["$transaction"]>[0]>[0];
type Db = ExecContext["db"];
type LotLine = { lotId: string; name: string; qty: number };

const num = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const lock = (tx: Tx, key: string) => tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))::text`;
const lotsOf = (v: unknown): LotLine[] => (Array.isArray(v) ? (v as LotLine[]).filter((x) => x && x.qty > 0) : []);
/** Ventana para reconocer el mismo envío repetido (doble clic sin llave del formulario). */
const REPEAT_MS = 20_000;

export const RETURN_KIND = { CUSTOMER: "De cliente", SUPPLIER: "A proveedor" } as const;
export const RETURN_CONDITION: Record<string, string> = { good: "Buen estado (vuelve a existencias)", damaged: "Dañado (a averías)" };
export const RETURN_RESOLUTION: Record<string, string> = { credit: "Nota crédito del proveedor", replacement: "El proveedor repone" };
export const CREDIT_STATUS: Record<string, { label: string; tone: string }> = {
  none: { label: "Sin nota crédito", tone: "slate" }, issued: { label: "Nota crédito emitida", tone: "emerald" },
  pending: { label: "Nota crédito pendiente", tone: "amber" }, failed: { label: "Nota crédito con problema", tone: "rose" },
};

export type ReturnLineInput = { lineId: string; quantity: number; lots?: LotRequest[] };

/** Firma de un envío para reconocer el mismo formulario repetido. */
const signature = (lines: { lineId: string; quantity: number }[]) => lines.map((l) => `${l.lineId}:${r3(l.quantity)}`).sort().join("|");

async function assertNotRepeated(tx: Tx, ctx: ExecContext, where: { salesOrderId?: string; purchaseOrderId?: string }, token: string | null | undefined, lines: { lineId: string; quantity: number }[], reason: string) {
  if (token) {
    const same = await tx.stockReturn.findFirst({ where: { organizationId: ctx.orgId, token }, select: { number: true } });
    if (same) throw new ValidationError({ token: `Esa devolución ya quedó registrada (${same.number}).` });
  }
  if (!ctx.actorId) return;
  const recent = await tx.stockReturn.findMany({ where: { organizationId: ctx.orgId, ...where, reason, createdById: ctx.actorId, createdAt: { gte: new Date(Date.now() - REPEAT_MS) } }, include: { lines: true } });
  const sig = signature(lines);
  const twin = recent.find((r) => signature(r.lines.map((l) => ({ lineId: l.sourceLineId, quantity: num(l.quantity) }))) === sig);
  if (twin) throw new ValidationError({ token: `Esa devolución ya quedó registrada hace un momento (${twin.number}). Si es otra, espera unos segundos y vuelve a intentarlo.` });
}

/** Lotes pedidos para una línea: cada nombre una vez, cantidades > 0 que suman lo devuelto. */
function cleanLots(lots: LotRequest[] | undefined, qty: number, what: string) {
  const out = (lots ?? []).map((l) => ({ name: String(l.name ?? "").trim(), qty: r3(Number(l.qty)) })).filter((l) => l.name);
  if (!out.length) return [];
  if (out.some((l) => !Number.isFinite(l.qty) || l.qty <= 0)) throw new ValidationError({ lots: `Cantidad de lote inválida en ${what}` });
  const total = r3(out.reduce((s, l) => s + l.qty, 0));
  if (total !== r3(qty)) throw new ValidationError({ lots: `Los lotes de ${what} suman ${total} y se devuelven ${r3(qty)}` });
  return out;
}

/** Suma por lote (nombre en minúsculas → cantidad). */
function lotTotals(rows: LotLine[][]) {
  const m = new Map<string, { name: string; qty: number }>();
  for (const l of rows.flat()) {
    const k = l.name.toLowerCase();
    const cur = m.get(k) ?? { name: l.name, qty: 0 };
    cur.qty = r3(cur.qty + l.qty);
    m.set(k, cur);
  }
  return m;
}

/**
 * Elige los lotes de una línea entre los «candidatos» (lo que se le despachó al cliente o llegó del proveedor, menos lo ya
 * devuelto). Pedidos: cada uno debe estar entre los candidatos y no pasar de lo que queda. Sin pedir: si hay un solo
 * candidato que alcanza, ese; si hay varios, hay que indicarlos; sin candidatos (salió sin lote), lo resuelve inventario.
 */
function pickLots(asked: { name: string; qty: number }[], candidates: Map<string, { name: string; qty: number }>, qty: number, what: string, where: string): LotRequest[] | undefined {
  const free = [...candidates.values()].filter((c) => c.qty > 0);
  if (asked.length) {
    for (const a of asked) {
      const c = candidates.get(a.name.toLowerCase());
      if (!c) throw new ValidationError({ lots: `El lote ${a.name} no ${where} en ${what}${free.length ? ` (lotes posibles: ${free.map((f) => `${f.name}: ${f.qty}`).join(", ")})` : ""}` });
      if (a.qty > c.qty + 1e-9) throw new ValidationError({ lots: `Del lote ${c.name} de ${what} solo quedan ${c.qty} por devolver` });
    }
    return asked.map((a) => ({ name: candidates.get(a.name.toLowerCase())!.name, qty: a.qty }));
  }
  if (!free.length) return undefined;
  if (free.length === 1 && free[0].qty >= qty - 1e-9) return [{ name: free[0].name, qty }];
  throw new ValidationError({ lots: `${what}: indica de qué lote${free.length > 1 ? "s" : ""} es lo devuelto (${free.map((f) => `${f.name}: ${f.qty}`).join(", ")})` });
}

/** Bodega y ubicación interna donde entra (o de donde sale) la mercancía. */
async function placeFor(db: Db, d: { warehouseId?: string | null; locationId?: string | null }, fallbackWarehouseId: string | null, purpose: string) {
  if (d.locationId) {
    const loc = await db.location.findFirst({ where: { id: d.locationId }, include: { warehouse: true } });
    if (!loc || loc.kind !== "INTERNAL" || !loc.warehouse || !loc.active) throw new ValidationError({ locationId: "Elige una ubicación de una bodega" });
    if (!loc.warehouse.active) throw new ValidationError({ locationId: `${loc.warehouse.name} está archivada` });
    return { wh: loc.warehouse, locationId: loc.id };
  }
  const whId = d.warehouseId || fallbackWarehouseId;
  const wh = whId ? await db.warehouse.findFirst({ where: { id: whId } }) : null;
  if (!wh) throw new ValidationError({ warehouseId: `Elige la bodega ${purpose}` });
  if (!wh.active || !wh.stockLocationId) throw new ValidationError({ warehouseId: `${wh.name} está archivada` });
  return { wh, locationId: wh.stockLocationId };
}

// ───────────────────────────── Devolución de cliente ─────────────────────────────

export type CustomerReturnInput = {
  salesOrderId: string;
  /** Desde una factura: la nota crédito se emite sobre esa factura */
  invoiceId?: string | null;
  lines: ReturnLineInput[];
  /** Bodega donde entra; sin ella: la del pedido (buen estado) o la de averías (dañado) */
  warehouseId?: string | null;
  locationId?: string | null;
  condition?: "good" | "damaged";
  reason: string;
  /** Emitir la nota crédito de lo devuelto que ya estaba facturado (por defecto sí) */
  creditNote?: boolean;
  /** Dañado: abrir una no conformidad en Calidad */
  nonconformity?: boolean;
  token?: string | null;
};

/** Lo que se puede devolver de cada línea de un pedido: entregado − devuelto, con los lotes despachados que quedan. */
export async function customerReturnable(ctx: ExecContext, soId: string) {
  const so = await ctx.db.salesOrder.findUniqueOrThrow({ where: { id: soId }, include: { lines: { orderBy: { position: "asc" } }, customer: true } });
  return { so, lines: await returnableLines(ctx.db, so.id, so.lines) };
}

async function returnableLines(db: Db, soId: string, soLines: { id: string; productId: string | null; description: string; kind: string; quantity: unknown; deliveredQty: unknown; returnedQty: unknown; unitPrice: unknown; discountPct: unknown; taxRate: unknown }[]) {
  const deliveries = await db.transfer.findMany({ where: { sourceType: "sales_order", sourceId: soId, status: "done" }, include: { lines: true } });
  const returns = await db.stockReturn.findMany({ where: { kind: "CUSTOMER", salesOrderId: soId }, include: { lines: true } });
  const products = new Map((await db.product.findMany({ where: { id: { in: soLines.map((l) => l.productId ?? "") } }, select: { id: true, name: true, kind: true, tracking: true, cost: true, unit: true } })).map((p) => [p.id, p]));
  return soLines.filter((l) => l.kind === "PRODUCT" && l.productId).map((l) => {
    const p = products.get(l.productId!);
    // Solo lo que salió como el mismo producto (los kits salen como componentes: no se devuelven por aquí)
    const out = deliveries.flatMap((t) => t.lines.filter((x) => x.sourceLineId?.split("|")[0] === l.id && x.productId === l.productId).map((x) => ({ t, x })));
    const sent = lotTotals(out.map(({ x }) => lotsOf(x.lots)));
    const back = lotTotals(returns.flatMap((r) => r.lines.filter((x) => x.sourceLineId === l.id)).map((x) => lotsOf(x.lots)));
    for (const [k, b] of back) { const s = sent.get(k); if (s) s.qty = r3(s.qty - b.qty); }
    const returnable = p?.kind === "GOODS" && out.length ? Math.max(0, r3(num(l.deliveredQty) - num(l.returnedQty))) : 0;
    return { line: l, product: p ?? null, delivered: num(l.deliveredQty), returned: num(l.returnedQty), returnable, lots: sent, deliveryIds: [...new Set(out.map(({ t }) => t.id))] };
  });
}

/** Costo con el que salió (promedio ponderado de sus movimientos de entrega, del lote si se indica); si no, el costo actual. */
async function deliveredCost(db: Db, deliveryIds: string[], productId: string, lotNames: string[], fallback: number) {
  if (!deliveryIds.length) return fallback;
  const lotIds = lotNames.length ? (await db.stockLot.findMany({ where: { productId, name: { in: lotNames } }, select: { id: true } })).map((l) => l.id) : [];
  const moves = await db.stockMovement.findMany({ where: { transferId: { in: deliveryIds }, productId, ...(lotIds.length ? { lotId: { in: lotIds } } : {}) }, select: { quantity: true, unitCost: true } });
  const qty = moves.reduce((s, m) => s + num(m.quantity), 0);
  const value = moves.reduce((s, m) => s + num(m.quantity) * num(m.unitCost), 0);
  return qty > 0 && value > 0 ? r2(value / qty) : fallback;
}

/**
 * Costo promedio después de una entrada que no es compra (devolución de cliente): lo que había al costo actual
 * más lo que vuelve a su costo. Se llama dentro de la transacción, con la existencia ya incluyendo lo devuelto.
 */
async function blendCost(tx: Db, productId: string, qty: number, unitCost: number) {
  if (!(qty > 0) || !(unitCost > 0)) return;
  await tx.product.updateMany({ where: { id: productId, kind: "GOODS" }, data: { cost: { increment: 0 } } }); // bloquea el producto
  const p = await tx.product.findFirst({ where: { id: productId }, select: { cost: true } });
  if (!p) return;
  const own = (await tx.location.findMany({ where: { kind: { in: ["INTERNAL", "TRANSIT"] } }, select: { id: true } })).map((l) => l.id);
  const held = num((await tx.stockQuant.aggregate({ where: { productId, locationId: { in: own } }, _sum: { quantity: true } }))._sum.quantity);
  const before = Math.max(0, held - qty), old = num(p.cost);
  const cost = before > 0 && old > 0 ? r2((before * old + qty * unitCost) / (before + qty)) : r2(unitCost);
  if (cost !== old) await tx.product.update({ where: { id: productId }, data: { cost } });
}

export async function registerCustomerReturn(ctx: ExecContext, d: CustomerReturnInput) {
  const reason = d.reason?.trim().replace(/\s+/g, " ").slice(0, 250) ?? "";
  if (reason.length < 3) throw new ValidationError({ reason: "Escribe el motivo de la devolución" });
  const condition = d.condition === "damaged" ? "damaged" : "good";
  const asked = (d.lines ?? []).map((l) => ({ ...l, quantity: r3(Number(l.quantity)) })).filter((l) => l.quantity !== 0);
  if (!asked.length) throw new ValidationError({ lines: "Indica cuánto devuelve el cliente" });
  if (asked.some((l) => !Number.isFinite(l.quantity) || l.quantity < 0)) throw new ValidationError({ lines: "Cantidad inválida" });
  if (new Set(asked.map((l) => l.lineId)).size !== asked.length) throw new ValidationError({ lines: "Una línea aparece dos veces" });
  const so = await ctx.db.salesOrder.findUnique({ where: { id: d.salesOrderId }, include: { customer: true } });
  if (!so) throw new ValidationError({ salesOrderId: "Pedido no encontrado" });
  if (!["confirmed", "done"].includes(so.status)) throw new ValidationError({ status: "Solo se reciben devoluciones de pedidos confirmados o terminados" });
  if (d.invoiceId) {
    const inv = await ctx.db.invoice.findFirst({ where: { id: d.invoiceId, salesOrderId: so.id, type: "OUT_INVOICE" }, select: { id: true } });
    if (!inv) throw new ValidationError({ invoiceId: "La factura no es de este pedido" });
  }
  // Dañado: a la bodega de averías (si no se eligió otra); en buen estado: a la del pedido
  let fallback: string | null = so.warehouseId;
  if (condition === "damaged" && !d.warehouseId && !d.locationId) {
    const q = await ctx.db.warehouse.findFirst({ where: { kind: "QUARANTINE", active: true }, orderBy: { position: "asc" } });
    if (!q) throw new ValidationError({ warehouseId: "No hay bodega de averías: crea una de tipo «Averías y cuarentena» en Inventario → Almacenes o elige a qué bodega entra" });
    fallback = q.id;
  }
  const place = await placeFor(ctx.db, d, fallback, "a la que entra la devolución");
  const [customerLoc, op] = [await virtualLocation(ctx, "CUSTOMER"), await operationType(ctx, place.wh.id, "RECEIPT")];
  const soLinesPre = await ctx.db.salesOrderLine.findMany({ where: { salesOrderId: so.id } });
  await assertWholeQuantities(ctx, asked.map((l) => ({ productId: soLinesPre.find((x) => x.id === l.lineId)?.productId ?? null, quantity: l.quantity })));

  const r = await ctx.db.$transaction(async (t) => {
    const tx = t as unknown as Db;
    await lock(t, `return-so:${so.id}`);
    await assertNotRepeated(t, ctx, { salesOrderId: so.id }, d.token, asked, reason);
    // Se vuelve a leer todo con el candado: dos devoluciones a la vez no pasan de lo entregado
    const soLines = await tx.salesOrderLine.findMany({ where: { salesOrderId: so.id } });
    const avail = await returnableLines(tx, so.id, soLines);
    const plan = [] as { a: (typeof avail)[number]; qty: number; lots?: LotRequest[]; unitCost: number; unitPrice: number }[];
    for (const l of asked) {
      const a = avail.find((x) => x.line.id === l.lineId);
      if (!a) throw new ValidationError({ lines: "Una de las líneas no es de este pedido o no es un producto" });
      const what = a.product?.name ?? a.line.description;
      if (a.product?.kind !== "GOODS") throw new ValidationError({ lines: `${what} no maneja inventario: corrígelo con una nota crédito` });
      if (!(a.returnable > 0)) throw new ValidationError({ lines: `${what}: no hay nada entregado por devolver` });
      if (l.quantity > a.returnable + 1e-9) throw new ValidationError({ lines: `${what}: se entregaron ${a.delivered} y ya se devolvieron ${a.returned}; solo quedan ${a.returnable} por devolver` });
      const lots = isTracked(a.product.tracking) ? pickLots(cleanLots(l.lots, l.quantity, what), a.lots, l.quantity, what, "se le despachó al cliente") : undefined;
      const unitCost = await deliveredCost(tx, a.deliveryIds, a.product.id, (lots ?? []).map((x) => x.name), num(a.product.cost));
      const unitPrice = r2(num(a.line.unitPrice) * (1 - num(a.line.discountPct) / 100) * (1 - num(so.globalDiscountPct) / 100));
      plan.push({ a, qty: l.quantity, lots, unitCost, unitPrice });
    }
    for (const p of plan) {
      const c = await tx.salesOrderLine.updateMany({ where: { id: p.a.line.id, salesOrderId: so.id, returnedQty: num(p.a.line.returnedQty) }, data: { returnedQty: { increment: p.qty } } });
      if (c.count !== 1) throw new ValidationError({ lines: "El pedido cambió mientras registrabas la devolución. Recarga." });
    }
    const number = await nextNumber(tx as unknown as ExecContext["db"], ctx.orgId, "DEV");
    const inTx: ExecContext = { ...ctx, db: tx };
    const move = await moveInTx(inTx, {
      operationTypeId: op.id, srcLocationId: customerLoc.id, destLocationId: place.locationId,
      origin: `${number} · Devolución ${so.number}: ${reason.slice(0, 100)}`, sourceType: "customer_return", sourceId: so.id, partnerName: so.customer.name,
      lines: plan.map((p) => ({ productId: p.a.product!.id, quantity: p.qty, description: p.a.line.description, sourceLineId: p.a.line.id })),
    }, (lines) => ({
      lots: Object.fromEntries((lines as unknown as { id: string; sourceLineId: string | null }[]).flatMap((tl) => {
        const p = plan.find((x) => x.a.line.id === tl.sourceLineId);
        return p?.lots ? [[tl.id, p.lots]] : [];
      })),
    }));
    // Kardex: lo devuelto entra al costo con el que salió; el costo promedio se mezcla con lo que hay
    const byProduct = new Map<string, { qty: number; value: number }>();
    for (const p of plan) {
      const cur = byProduct.get(p.a.product!.id) ?? { qty: 0, value: 0 };
      cur.qty += p.qty; cur.value += p.qty * p.unitCost;
      byProduct.set(p.a.product!.id, cur);
    }
    for (const [productId, v] of byProduct) {
      const unitCost = v.qty > 0 ? r2(v.value / v.qty) : 0;
      await tx.stockMovement.updateMany({ where: { transferId: move.transfer.id, productId }, data: { unitCost } });
      await blendCost(tx, productId, v.qty, unitCost);
    }
    const moved = await tx.transferLine.findMany({ where: { transferId: move.transfer.id } });
    const ret = await tx.stockReturn.create({
      data: {
        organizationId: ctx.orgId, number, kind: "CUSTOMER", salesOrderId: so.id, invoiceId: d.invoiceId || null, customerId: so.customerId, partnerName: so.customer.name,
        transferId: move.transfer.id, warehouseId: place.wh.id, locationId: place.locationId, reason, condition,
        creditStatus: d.creditNote === false ? "none" : "pending", costValue: r2(plan.reduce((s, p) => s + p.qty * p.unitCost, 0)),
        token: d.token || null, createdById: ctx.actorId,
        lines: { create: plan.map((p) => ({
          productId: p.a.product!.id, description: p.a.line.description, sourceLineId: p.a.line.id, quantity: p.qty, unitCost: p.unitCost, unitPrice: p.unitPrice, taxRate: num(p.a.line.taxRate),
          lots: lotsOf(moved.find((m) => m.sourceLineId === p.a.line.id)?.lots) as object[],
        })) },
      },
    });
    return { ret, after: move.after, transfer: move.transfer };
  }, { timeout: 30_000 });
  await r.after(ctx);
  const { recomputeInvoiceStatus } = await import("./sales-orders");
  await recomputeInvoiceStatus(ctx, so.id);
  const ret = await ctx.db.stockReturn.findUniqueOrThrow({ where: { id: r.ret.id }, include: { lines: true } });
  await addActivity(ctx, "sales_order", so.id, `Devolución ${ret.number} del cliente: ${ret.lines.map((l) => `${num(l.quantity)} × ${l.description}`).join(", ")} · ${condition === "damaged" ? "dañado, a averías" : "en buen estado"} · ${reason}`);
  await emitEvent(ctx, "CustomerReturnRegistered", "sales_order", so.id, { number: ret.number, transfer: r.transfer.number, condition });

  let nonconformity: string | null = null;
  if (condition === "damaged" && d.nonconformity) {
    try {
      const { createNonconformity } = await import("./quality/nc");
      const nc = await createNonconformity(ctx, {
        title: `Devolución ${ret.number} de ${so.customer.name}: producto dañado`.slice(0, 200),
        description: `${ret.lines.map((l) => `${num(l.quantity)} × ${l.description}${lotsOf(l.lots).length ? ` (lotes ${lotsOf(l.lots).map((x) => x.name).join(", ")})` : ""}`).join("\n")}\nMotivo: ${reason}\nPedido ${so.number}`,
        productId: ret.lines[0]?.productId ?? null, origin: "Queja o reclamo de un cliente", sourceRef: ret.number, severity: "MEDIUM",
      });
      nonconformity = nc.code;
      await ctx.db.stockReturn.update({ where: { id: ret.id }, data: { nonconformityId: nc.id } });
    } catch (e) {
      await addActivity(ctx, "sales_order", so.id, `No se abrió la no conformidad de la devolución ${ret.number}: ${(e as Error).message}`);
    }
  }
  const credit = d.creditNote === false ? null : await creditCustomerReturn(ctx, ret.id);
  return { ...ret, nonconformity, credit };
}

/**
 * Nota crédito de una devolución de cliente por lo que ya estaba facturado y no se ha acreditado.
 * Se reparte por factura (la elegida primero; luego la más reciente): si vuelve todo lo que queda de una factura,
 * es una anulación (concepto 2); si no, una devolución parcial por líneas (concepto 1). Si una nota no se puede emitir
 * (factura sin aceptar en la DIAN, cobros que no dejan saldo…), la devolución queda «con problema» con el motivo y se
 * puede reintentar.
 */
export async function creditCustomerReturn(ctx: ExecContext, returnId: string) {
  const { creditNote } = await import("./invoicing");
  const ret = await ctx.db.stockReturn.findUnique({ where: { id: returnId }, include: { lines: true } });
  if (!ret || ret.kind !== "CUSTOMER" || !ret.salesOrderId) throw new ValidationError({ returnId: "Devolución no encontrada" });
  const want = new Map(ret.lines.map((l) => [l.sourceLineId, r3(num(l.quantity) - num(l.creditedQty))]).filter(([, q]) => (q as number) > 0) as [string, number][]);
  if (!want.size) {
    if (ret.creditStatus === "pending" || ret.creditStatus === "failed") await ctx.db.stockReturn.update({ where: { id: ret.id }, data: { creditStatus: ret.creditNoteIds.length ? "issued" : "none", creditError: null } });
    return { notes: [] as { id: string; number: string; total: number }[], error: null as string | null, uncredited: 0 };
  }
  const invoices = await ctx.db.invoice.findMany({ where: { salesOrderId: ret.salesOrderId, type: "OUT_INVOICE", status: { in: ["issued", "paid"] } }, include: { lines: true }, orderBy: { issuedAt: "desc" } });
  invoices.sort((a, b) => (a.id === ret.invoiceId ? -1 : b.id === ret.invoiceId ? 1 : 0));
  const notes: { id: string; number: string; total: number }[] = [];
  const errors: string[] = [];
  for (const inv of invoices) {
    if (![...want.values()].some((q) => q > 0)) break;
    const prior = await ctx.db.invoice.findMany({ where: { refundOfId: inv.id, type: "OUT_REFUND", status: { not: "void" } }, include: { lines: true } });
    if (num(inv.total) - prior.reduce((s, p) => s + num(p.total), 0) <= 0.005) continue;
    const priorLines = prior.flatMap((p) => p.lines);
    const left = (l: (typeof inv.lines)[number]) => r3(num(l.quantity) - priorLines.filter((p) => p.salesOrderLineId === l.salesOrderLineId).reduce((s, p) => s + num(p.quantity), 0));
    const take: { invoiceLineId: string; soLineId: string; quantity: number }[] = [];
    for (const l of inv.lines) {
      const q = l.salesOrderLineId ? want.get(l.salesOrderLineId) ?? 0 : 0;
      if (!(q > 0) || !(num(l.quantity) > 0)) continue;
      const n = Math.min(q, left(l));
      if (n > 0) take.push({ invoiceLineId: l.id, soLineId: l.salesOrderLineId!, quantity: r3(n) });
    }
    if (!take.length) continue;
    // ¿Vuelve todo lo facturado en esta factura? (sin líneas sueltas ni descuentos que queden vivos)
    const whole = inv.lines.every((l) => {
      if (!(num(l.subtotal) !== 0)) return true;
      if (!l.salesOrderLineId || num(l.unitPrice) < 0) return false;
      const t = take.find((x) => x.invoiceLineId === l.id);
      return left(l) <= 0 || (!!t && Math.abs(t.quantity - left(l)) < 1e-9);
    });
    try {
      const why = `Devolución ${ret.number}: ${ret.reason}`.slice(0, 150);
      const nc = whole
        ? await creditNote(ctx, inv.id, undefined, why, { correctionCode: "2" })
        : await creditNote(ctx, inv.id, undefined, why, { correctionCode: "1", lines: take.map((x) => ({ invoiceLineId: x.invoiceLineId, quantity: x.quantity })) });
      notes.push({ id: nc.id, number: nc.number, total: num(nc.total) });
      // La anulación no baja lo facturado del pedido (no va por líneas): lo devuelto ya lo deja resuelto
      for (const x of take) {
        want.set(x.soLineId, r3((want.get(x.soLineId) ?? 0) - x.quantity));
        const line = ret.lines.find((l) => l.sourceLineId === x.soLineId)!;
        await ctx.db.stockReturnLine.update({ where: { id: line.id }, data: { creditedQty: { increment: x.quantity } } });
      }
    } catch (e) {
      errors.push(`${inv.number}: ${(e as Error).message}`);
    }
  }
  const uncredited = r3([...want.values()].reduce((s, q) => s + Math.max(0, q), 0));
  const ids = [...ret.creditNoteIds, ...notes.map((n) => n.id)];
  const error = errors.length ? errors.join(" · ").slice(0, 500) : null;
  // Lo devuelto que no estaba facturado no lleva nota (ya no se facturará): solo queda pendiente si algo falló
  const status = error ? "failed" : ids.length ? "issued" : "none";
  await ctx.db.stockReturn.update({ where: { id: ret.id }, data: { creditNoteIds: ids, creditStatus: status, creditError: error } });
  if (notes.length) await addActivity(ctx, "sales_order", ret.salesOrderId, `Devolución ${ret.number}: nota${notes.length > 1 ? "s" : ""} crédito ${notes.map((n) => n.number).join(", ")}`);
  if (error) await addActivity(ctx, "sales_order", ret.salesOrderId, `Devolución ${ret.number}: no se emitió la nota crédito (${error}). Corrígelo y reintenta desde la devolución.`);
  return { notes, error, uncredited };
}

// ───────────────────────────── Devolución a proveedor ─────────────────────────────

export type PurchaseReturnInput = {
  purchaseOrderId: string;
  /** Factura de proveedor que se acredita (si la orden tiene varias, es obligatoria para la nota crédito) */
  billId?: string | null;
  lines: ReturnLineInput[];
  /** Bodega o ubicación de donde sale; sin ella: la de la orden */
  warehouseId?: string | null;
  locationId?: string | null;
  reason: string;
  /** credit: el proveedor da nota crédito y la orden queda por lo recibido · replacement: el proveedor repone */
  resolution?: "credit" | "replacement";
  /** Nota crédito del proveedor (solo con resolution credit y la compra ya facturada) */
  credit?: { supplierRef: string; date?: string | null } | null;
  token?: string | null;
};

/** Lo que se puede devolver de cada línea de una compra: lo recibido, con los lotes que llegaron en ella y siguen sin devolver. */
export async function purchaseReturnable(ctx: ExecContext, poId: string) {
  const po = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { lines: true, supplier: true } });
  return { po, lines: await purchaseLines(ctx.db, po.id, po.lines) };
}

async function purchaseLines(db: Db, poId: string, poLines: { id: string; productId: string | null; description: string; quantity: unknown; receivedQty: unknown; billedQty: unknown; unitPrice: unknown; discountPct: unknown; taxRate: unknown }[]) {
  const receipts = await db.transfer.findMany({ where: { sourceType: "purchase_order", sourceId: poId, status: "done" }, include: { lines: true } });
  const returns = await db.transfer.findMany({ where: { sourceType: "purchase_return", sourceId: poId, status: "done" }, include: { lines: true } });
  const products = new Map((await db.product.findMany({ where: { id: { in: poLines.map((l) => l.productId ?? "") } }, select: { id: true, name: true, kind: true, tracking: true, cost: true, unit: true } })).map((p) => [p.id, p]));
  return poLines.filter((l) => l.productId).map((l) => {
    const p = products.get(l.productId!);
    const got = lotTotals(receipts.flatMap((t) => t.lines.filter((x) => x.sourceLineId === l.id)).map((x) => lotsOf(x.lots)));
    const back = lotTotals(returns.flatMap((t) => t.lines.filter((x) => x.sourceLineId === l.id)).map((x) => lotsOf(x.lots)));
    for (const [k, b] of back) { const s = got.get(k); if (s) s.qty = r3(s.qty - b.qty); }
    return { line: l, product: p ?? null, received: num(l.receivedQty), returnable: p?.kind === "GOODS" ? Math.max(0, num(l.receivedQty)) : 0, lots: got };
  });
}

export async function registerPurchaseReturn(ctx: ExecContext, d: PurchaseReturnInput) {
  const reason = d.reason?.trim().replace(/\s+/g, " ").slice(0, 250) ?? "";
  if (reason.length < 3) throw new ValidationError({ reason: "Escribe el motivo de la devolución" });
  const resolution = d.resolution === "replacement" ? "replacement" : "credit";
  const asked = (d.lines ?? []).map((l) => ({ ...l, quantity: r3(Number(l.quantity)) })).filter((l) => l.quantity !== 0);
  if (!asked.length) throw new ValidationError({ lines: "Indica cuánto le devuelves al proveedor" });
  if (asked.some((l) => !Number.isFinite(l.quantity) || l.quantity < 0)) throw new ValidationError({ lines: "Cantidad inválida" });
  if (new Set(asked.map((l) => l.lineId)).size !== asked.length) throw new ValidationError({ lines: "Una línea aparece dos veces" });
  const po = await ctx.db.purchaseOrder.findUnique({ where: { id: d.purchaseOrderId }, include: { supplier: true } });
  if (!po) throw new ValidationError({ purchaseOrderId: "Orden de compra no encontrada" });
  if (!["purchase", "received"].includes(po.status)) throw new ValidationError({ status: "Solo se devuelve mercancía de órdenes confirmadas o recibidas" });
  // La factura que se acredita: la elegida, o la única de la orden que tenga esas líneas
  let billId = d.billId || null;
  const wantsCredit = resolution === "credit" && !!d.credit?.supplierRef?.trim();
  if (billId) {
    const b = await ctx.db.bill.findFirst({ where: { id: billId, purchaseOrderId: po.id, type: "IN_INVOICE", status: { in: ["posted", "paid"] } }, select: { id: true } });
    if (!b) throw new ValidationError({ billId: "La factura no es de esta orden o no está vigente" });
  } else if (wantsCredit) {
    const bills = await ctx.db.bill.findMany({ where: { purchaseOrderId: po.id, type: "IN_INVOICE", status: { in: ["posted", "paid"] }, lines: { some: { purchaseOrderLineId: { in: asked.map((l) => l.lineId) } } } }, select: { id: true, number: true } });
    if (bills.length > 1) throw new ValidationError({ billId: `La orden tiene varias facturas (${bills.map((b) => b.number).join(", ")}): elige a cuál corresponde la nota crédito` });
    if (!bills.length) throw new ValidationError({ billId: "La compra aún no tiene factura registrada: registra la devolución sin nota y la nota crédito cuando llegue la factura" });
    billId = bills[0].id;
  }
  const place = await placeFor(ctx.db, d, po.warehouseId, "de la que sale la devolución");
  const [supplierLoc, op] = [await virtualLocation(ctx, "SUPPLIER"), await operationType(ctx, place.wh.id, "DELIVERY")];
  const poLinesPre = await ctx.db.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
  await assertWholeQuantities(ctx, asked.map((l) => ({ productId: poLinesPre.find((x) => x.id === l.lineId)?.productId ?? null, quantity: l.quantity })));

  const r = await ctx.db.$transaction(async (t) => {
    const tx = t as unknown as Db;
    await lock(t, `return-po:${po.id}`);
    await assertNotRepeated(t, ctx, { purchaseOrderId: po.id }, d.token, asked, reason);
    const poLines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
    const avail = await purchaseLines(tx, po.id, poLines);
    const trm = po.currency && po.currency !== "COP" ? num(po.exchangeRate) || 1 : 1;
    const plan = [] as { a: (typeof avail)[number]; qty: number; lots?: LotRequest[]; unitPrice: number }[];
    for (const l of asked) {
      const a = avail.find((x) => x.line.id === l.lineId);
      if (!a) throw new ValidationError({ lines: "Una de las líneas no es de esta orden o no es un producto" });
      const what = a.product?.name ?? a.line.description;
      if (a.product?.kind !== "GOODS") throw new ValidationError({ lines: `${what} no maneja inventario: pide la nota crédito al proveedor sin devolución` });
      if (l.quantity > a.returnable + 1e-9) throw new ValidationError({ lines: `De ${what} solo se han recibido ${a.received}` });
      const lots = isTracked(a.product.tracking) ? pickLots(cleanLots(l.lots, l.quantity, what), a.lots, l.quantity, what, "llegó en esta compra") : undefined;
      plan.push({ a, qty: l.quantity, lots, unitPrice: r2(num(a.line.unitPrice) * (1 - num(a.line.discountPct) / 100) * trm) });
    }
    for (const p of plan) {
      const c = await tx.purchaseOrderLine.updateMany({ where: { id: p.a.line.id, purchaseOrderId: po.id, receivedQty: { gte: p.qty } }, data: { receivedQty: { decrement: p.qty } } });
      if (c.count !== 1) throw new ValidationError({ lines: "Lo recibido cambió mientras devolvías. Recarga la página." });
    }
    const number = await nextNumber(tx as unknown as ExecContext["db"], ctx.orgId, "DVP");
    const move = await moveInTx({ ...ctx, db: tx }, {
      operationTypeId: op.id, srcLocationId: place.locationId, destLocationId: supplierLoc.id,
      origin: `${number} · Devolución ${po.number}: ${reason.slice(0, 100)}`, sourceType: "purchase_return", sourceId: po.id, partnerName: po.supplier.name,
      lines: plan.map((p) => ({ productId: p.a.product!.id, quantity: p.qty, description: p.a.line.description, sourceLineId: p.a.line.id })),
    }, (lines) => ({
      lots: Object.fromEntries((lines as unknown as { id: string; sourceLineId: string | null }[]).flatMap((tl) => {
        const p = plan.find((x) => x.a.line.id === tl.sourceLineId);
        return p?.lots ? [[tl.id, p.lots]] : [];
      })),
    }));
    const moved = await tx.transferLine.findMany({ where: { transferId: move.transfer.id } });
    // Sale al costo promedio (el que usa el Kardex); el precio de compra queda para la nota crédito
    const costs = new Map((await tx.product.findMany({ where: { id: { in: plan.map((p) => p.a.product!.id) } }, select: { id: true, cost: true } })).map((p) => [p.id, num(p.cost)]));
    const ret = await tx.stockReturn.create({
      data: {
        organizationId: ctx.orgId, number, kind: "SUPPLIER", purchaseOrderId: po.id, billId, supplierId: po.supplierId, partnerName: po.supplier.name,
        transferId: move.transfer.id, warehouseId: place.wh.id, locationId: place.locationId, reason, resolution,
        creditStatus: resolution === "credit" ? "pending" : "none", costValue: r2(plan.reduce((s, p) => s + p.qty * (costs.get(p.a.product!.id) ?? 0), 0)),
        token: d.token || null, createdById: ctx.actorId,
        lines: { create: plan.map((p) => ({
          productId: p.a.product!.id, description: p.a.line.description, sourceLineId: p.a.line.id, quantity: p.qty, unitCost: costs.get(p.a.product!.id) ?? 0, unitPrice: p.unitPrice, taxRate: num(p.a.line.taxRate),
          lots: lotsOf(moved.find((m) => m.sourceLineId === p.a.line.id)?.lots) as object[],
        })) },
      },
    });
    return { ret, after: move.after, transfer: move.transfer };
  }, { timeout: 30_000 });
  await r.after(ctx);
  const ret = await ctx.db.stockReturn.findUniqueOrThrow({ where: { id: r.ret.id }, include: { lines: true } });
  await addActivity(ctx, "purchase_order", po.id, `Devolución ${ret.number} al proveedor: ${ret.lines.map((l) => `${num(l.quantity)} × ${l.description}`).join(", ")} · ${resolution === "credit" ? "con nota crédito" : "el proveedor repone"} · ${reason}`);
  await emitEvent(ctx, "PurchaseReturnRegistered", "purchase_order", po.id, { number: ret.number, transfer: r.transfer.number, resolution });

  let credit: Awaited<ReturnType<typeof creditPurchaseReturn>> | null = null;
  if (wantsCredit && billId) credit = await creditPurchaseReturn(ctx, ret.id, { supplierRef: d.credit!.supplierRef, date: d.credit!.date ?? null, billId });
  // Con nota crédito fallida la orden no se recorta todavía: se recorta cuando la nota quede registrada (reintento)
  await settlePurchaseOrder(ctx, po.id, resolution === "credit" && !credit?.error, ret);
  return { ...ret, credit };
}

/**
 * La orden después de la devolución. Reposición: vuelve a quedar pendiente por lo devuelto (como «Devolver al proveedor»).
 * Nota crédito: la cantidad pedida baja en lo devuelto (sin bajar de lo recibido ni de lo facturado), así no queda
 * esperando una reposición que no llegará.
 */
async function settlePurchaseOrder(ctx: ExecContext, poId: string, cut: boolean, ret: { number: string; lines: { sourceLineId: string; quantity: unknown }[] }) {
  const { finishPurchase, refreshTotals } = await import("./purchasing");
  const po = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { lines: true } });
  if (cut) {
    for (const rl of ret.lines) {
      const l = po.lines.find((x) => x.id === rl.sourceLineId);
      if (!l) continue;
      const keep = Math.max(r3(num(l.quantity) - num(rl.quantity)), num(l.receivedQty), num(l.billedQty));
      if (keep < num(l.quantity)) await ctx.db.purchaseOrderLine.update({ where: { id: l.id }, data: { quantity: keep } });
    }
    await refreshTotals(ctx, po.id);
  }
  const fresh = await ctx.db.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
  const goods = new Set((await ctx.db.product.findMany({ where: { id: { in: fresh.map((l) => l.productId ?? "") }, kind: "GOODS" }, select: { id: true } })).map((p) => p.id));
  const tracked = fresh.filter((l) => l.productId && goods.has(l.productId));
  const full = tracked.every((l) => num(l.receivedQty) >= num(l.quantity));
  const any = tracked.some((l) => num(l.receivedQty) > 0);
  const billed = fresh.every((l) => num(l.billedQty) >= num(l.quantity));
  await ctx.db.purchaseOrder.update({ where: { id: po.id }, data: { receiptStatus: full ? "full" : any ? "partial" : "none", billStatus: billed ? "billed" : fresh.some((l) => num(l.billedQty) > 0) ? "partial" : "none" } });
  if (!full && po.status === "received") {
    // Recibida → vuelve a orden abierta para recibir la reposición (sin «confirmarla» otra vez)
    await ctx.db.purchaseOrder.update({ where: { id: po.id }, data: { status: "purchase" } });
    const { statusChangedEvent } = await import("@/lib/core/workflow");
    await addActivity(ctx, "purchase_order", po.id, `Estado: Recibida → Orden de compra · Devolución ${ret.number} al proveedor`, "TRACKING");
    await emitEvent(ctx, statusChangedEvent("purchase_order"), "purchase_order", po.id, { from: "received", to: "purchase" });
  } else if (full && po.status === "purchase") {
    await finishPurchase(ctx, po.id, `Devolución ${ret.number} con nota crédito`);
  }
}

/** Nota crédito del proveedor por lo devuelto (por líneas de su factura). Si falla, la devolución queda «con problema». */
export async function creditPurchaseReturn(ctx: ExecContext, returnId: string, d: { supplierRef: string; date?: string | null; billId?: string | null }) {
  const { supplierCreditNote } = await import("./invoicing");
  const ret = await ctx.db.stockReturn.findUnique({ where: { id: returnId }, include: { lines: true } });
  if (!ret || ret.kind !== "SUPPLIER" || !ret.purchaseOrderId) throw new ValidationError({ returnId: "Devolución no encontrada" });
  const billId = d.billId || ret.billId;
  if (!billId) throw new ValidationError({ billId: "Elige la factura del proveedor que se acredita" });
  const bill = await ctx.db.bill.findFirst({ where: { id: billId, purchaseOrderId: ret.purchaseOrderId, type: "IN_INVOICE" }, include: { lines: true } });
  if (!bill) throw new ValidationError({ billId: "La factura no es de esta orden" });
  const lines = ret.lines.flatMap((l) => {
    const q = r3(num(l.quantity) - num(l.creditedQty));
    const bl = bill.lines.find((x) => x.purchaseOrderLineId === l.sourceLineId);
    return q > 0 && bl ? [{ billLineId: bl.id, quantity: Math.min(q, num(bl.quantity)), returnLineId: l.id }] : [];
  });
  if (!lines.length) throw new ValidationError({ lines: `Lo devuelto no está en la factura ${bill.number} o ya se acreditó` });
  try {
    const nc = await supplierCreditNote(ctx, bill.id, { supplierRef: d.supplierRef, date: d.date ?? null, reason: `Devolución ${ret.number}: ${ret.reason}`, lines: lines.map((l) => ({ billLineId: l.billLineId, quantity: l.quantity })) });
    for (const l of lines) await ctx.db.stockReturnLine.update({ where: { id: l.returnLineId }, data: { creditedQty: { increment: l.quantity } } });
    await ctx.db.stockReturn.update({ where: { id: ret.id }, data: { billId: bill.id, creditNoteIds: [...ret.creditNoteIds, nc.id], creditStatus: "issued", creditError: null } });
    // Reintento después de una nota fallida: ahora sí la orden queda por lo recibido
    if (ret.creditStatus === "failed" && ret.resolution === "credit") await settlePurchaseOrder(ctx, ret.purchaseOrderId, true, ret);
    return { note: { id: nc.id, number: nc.number, total: Math.abs(num(nc.total)), applied: nc.applied, inFavor: nc.inFavor }, error: null as string | null };
  } catch (e) {
    const msg = (e as Error).message;
    // Datos de la nota mal escritos (número repetido, fecha): se corrigen y se reintenta; la devolución ya quedó hecha
    await ctx.db.stockReturn.update({ where: { id: ret.id }, data: { billId: bill.id, creditStatus: "failed", creditError: msg.slice(0, 500) } });
    return { note: null, error: msg };
  }
}

// ───────────────────────────── Consultas ─────────────────────────────

/** Vendedor limitado (solo sus registros): el pedido debe ser suyo o de un cliente suyo. */
export async function orderVisible(ctx: OrgContext, soId: string) {
  const so = soId ? await ctx.db.salesOrder.findUnique({ where: { id: soId }, select: { ownerId: true, customer: { select: { ownerId: true } } } }) : null;
  if (!so) return false;
  const me = crmOwnId(ctx);
  return !me || so.ownerId === me || (!!so.customer.ownerId && canSeeCustomer(ctx, so.customer));
}

/** Filtro de la lista de devoluciones: el vendedor limitado solo ve las de sus pedidos (no las de proveedores). */
export async function returnScope(ctx: OrgContext) {
  const me = crmOwnId(ctx);
  if (!me) return {};
  const orders = (await ctx.db.salesOrder.findMany({ where: { OR: [{ ownerId: me }, { customer: { ownerId: me } }] }, select: { id: true } })).map((o) => o.id);
  return { kind: "CUSTOMER", salesOrderId: { in: orders } };
}

/** Una devolución con lo necesario para verla o imprimirla. */
export async function returnDetail(ctx: ExecContext, id: string) {
  const ret = await ctx.db.stockReturn.findUnique({ where: { id }, include: { lines: true } });
  if (!ret) return null;
  const [transfer, warehouse, location, so, po, notes, bills, products] = [
    ret.transferId ? await ctx.db.transfer.findUnique({ where: { id: ret.transferId }, select: { id: true, number: true, status: true, doneAt: true } }) : null,
    await ctx.db.warehouse.findUnique({ where: { id: ret.warehouseId }, select: { id: true, code: true, name: true, kind: true, address: true } }),
    await ctx.db.location.findUnique({ where: { id: ret.locationId }, select: { id: true, name: true } }),
    ret.salesOrderId ? await ctx.db.salesOrder.findUnique({ where: { id: ret.salesOrderId }, select: { id: true, number: true, ownerId: true, customer: { select: { id: true, name: true, taxId: true, ownerId: true } } } }) : null,
    ret.purchaseOrderId ? await ctx.db.purchaseOrder.findUnique({ where: { id: ret.purchaseOrderId }, select: { id: true, number: true, supplier: { select: { id: true, name: true, taxId: true } } } }) : null,
    ret.kind === "CUSTOMER" && ret.creditNoteIds.length ? await ctx.db.invoice.findMany({ where: { id: { in: ret.creditNoteIds } }, select: { id: true, number: true, total: true, correctionCode: true } }) : [],
    ret.kind === "SUPPLIER" && (ret.creditNoteIds.length || ret.billId) ? await ctx.db.bill.findMany({ where: { id: { in: [...ret.creditNoteIds, ret.billId ?? ""] } }, select: { id: true, number: true, supplierRef: true, total: true, balance: true, status: true, type: true } }) : [],
    await ctx.db.product.findMany({ where: { id: { in: ret.lines.map((l) => l.productId) } }, select: { id: true, sku: true, name: true, unit: true } }),
  ];
  return { ret, transfer, warehouse, location, so, po, notes, bills, products: new Map(products.map((p) => [p.id, p])) };
}
