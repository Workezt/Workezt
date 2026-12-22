import type { ExecContext } from "@/lib/core/context";
import { nextNumber } from "@/lib/core/db";
import { emitEvent } from "@/lib/core/events";
import { addActivity } from "@/lib/core/notify";
import { money } from "@/lib/ui/format";
import { ValidationError } from "./crm";
import { invoiceableLines, recomputeInvoiceStatus } from "./sales-orders";
import { afterBillPosted, afterInvoiceIssued } from "./tax/hooks";

/**
 * Facturación: facturas de cliente desde pedidos (según política), notas crédito,
 * facturas de proveedor desde órdenes de compra (lo recibido), pagos por diario
 * con abonos parciales y vencimientos calculados por plazo de pago.
 */
import { readLines } from "@/lib/ui/payment-plan";

const num = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;
/** IVA de una línea, redondeado igual que en el documento electrónico (TaxTotal por línea). */
const lineTax = (subtotal: number, rate: number) => Math.round(subtotal * rate) / 100;
const DAY = 86400000;
type Tx = Parameters<Parameters<ExecContext["db"]["$transaction"]>[0]>[0];
/** Un documento a la vez: dos cobros (o un cobro y una nota crédito) sobre la misma factura se atienden en fila. */
const lockDoc = (tx: Tx, key: string) => tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))::text`;

/** Día de calendario de Colombia ("YYYY-MM-DD") de un momento. */
const bogotaKey = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
type AnyDb = ExecContext["db"] | Tx;

/** Fecha de cierre contable (nada con fecha igual o anterior se registra ni se modifica), como "YYYY-MM-DD". */
async function lockKey(db: AnyDb, orgId: string) {
  // AccountingConfig no pasa por el filtro de empresa: se filtra a mano
  const cfg = await (db as ExecContext["db"]).accountingConfig.findUnique({ where: { organizationId: orgId }, select: { lockDate: true } });
  return cfg?.lockDate ? cfg.lockDate.toISOString().slice(0, 10) : null;
}

/** Rechaza una fecha que cae en un periodo contable cerrado. */
async function assertOpenPeriod(db: AnyDb, orgId: string, d: Date, field: string, what: string) {
  const lock = await lockKey(db, orgId);
  if (lock && bogotaKey(d) <= lock) throw new ValidationError({ [field]: `${what} (${bogotaKey(d)}) cae en un periodo contable cerrado (hasta el ${lock}). Usa una fecha posterior o pide que se abra el periodo.` });
}

/** Referencia de la factura del proveedor para comparar: «FE-123», «fe 123» y «FE.123» son la misma. */
export const normalizeSupplierRef = (ref: string) => ref.toUpperCase().replace(/[\s.\-_/]+/g, "");

export type TermLine = { percent: number; days: number };

export async function dueDateFor(ctx: ExecContext, paymentTermId: string | null | undefined, from = new Date()) {
  if (!paymentTermId) return new Date(from.getTime() + 30 * DAY);
  const t = await ctx.db.paymentTerm.findUnique({ where: { id: paymentTermId } });
  // Solo las cuotas a crédito corren desde la factura; anticipos y contra entrega vencen al facturar
  const lines = readLines(t?.lines ?? [{ percent: 100, days: 30 }]);
  return new Date(from.getTime() + Math.max(0, ...lines.filter((l) => l.trigger === "invoice").map((l) => l.days)) * DAY);
}

/**
 * Totales al centavo: precio unitario a 2 decimales, subtotal = cantidad × precio, IVA por línea.
 * Así lo que se guarda cuadra con lo que se envía a la DIAN (base e IVA por tarifa).
 */
export function sumLines(lines: { quantity: number; unitPrice: number; taxRate: number }[]) {
  const rows = lines.map((l) => {
    const unitPrice = r2(l.unitPrice);
    return { ...l, unitPrice, subtotal: r2(l.quantity * unitPrice) };
  });
  const subtotal = r2(rows.reduce((s, l) => s + l.subtotal, 0));
  const tax = r2(rows.reduce((s, l) => s + lineTax(l.subtotal, l.taxRate), 0));
  return { rows, subtotal, tax, total: r2(subtotal + tax) };
}

/** Acción CREATE_INVOICE sobre pedido: factura lo facturable según la política de cada producto. */
export async function invoiceFromSalesOrder(ctx: ExecContext, soId: string) {
  const so = await ctx.db.salesOrder.findUniqueOrThrow({ where: { id: soId } });
  if (!["confirmed", "done"].includes(so.status)) throw new ValidationError({ status: "Solo se facturan pedidos confirmados" });
  // Las facturas se emiten en pesos: un pedido en otra moneda quedaría registrado como si fueran pesos
  if (so.currency && so.currency !== "COP") throw new ValidationError({ currency: `El pedido está en ${so.currency}: la facturación en otra moneda aún no está disponible. Factúralo en pesos con la TRM del día.` });
  const all = (await invoiceableLines(ctx, soId)).filter((r) => r.line.kind === "PRODUCT" || r.line.kind === "DISCOUNT");
  const products = all.filter((r) => r.line.kind === "PRODUCT" && r.qty > 0);
  if (!products.length) throw new ValidationError({ lines: "No hay nada por facturar (revisa lo entregado si el producto factura por entrega)" });
  // Los descuentos del pedido se reparten en proporción a lo que se factura: una entrega parcial
  // no se lleva todo el descuento (ni sale una factura negativa) y la última factura toma lo que falte.
  // Descuento global del pedido: va en el precio neto de cada línea de producto (igual que en la cotización y el pedido)
  const g = num(so.globalDiscountPct);
  const net = (l: (typeof all)[number]["line"]) => num(l.unitPrice) * (1 - num(l.discountPct) / 100) * (l.kind === "PRODUCT" ? 1 - g / 100 : 1);
  const gross = (l: (typeof all)[number]["line"], q: number) => q * net(l) * (1 + num(l.taxRate) / 100);
  const productLines = all.filter((r) => r.line.kind === "PRODUCT");
  const orderValue = productLines.reduce((s, r) => s + gross(r.line, num(r.line.quantity)), 0);
  const nowValue = products.reduce((s, r) => s + gross(r.line, r.qty), 0);
  const closesOrder = productLines.every((r) => num(r.line.invoicedQty) + (products.find((p) => p.line.id === r.line.id)?.qty ?? 0) >= num(r.line.quantity) - 1e-6);
  const discounts = all.filter((r) => r.line.kind === "DISCOUNT").map((r) => {
    const left = Math.max(0, num(r.line.quantity) - num(r.line.invoicedQty));
    const qty = closesOrder ? left : Math.min(left, Math.round((orderValue > 0 ? (num(r.line.quantity) * nowValue) / orderValue : 0) * 1000) / 1000);
    return { line: r.line, qty };
  }).filter((r) => r.qty > 0);
  const rows = [...products, ...discounts];
  const t = sumLines(rows.map((r) => ({ quantity: r.qty, unitPrice: net(r.line), taxRate: num(r.line.taxRate) })));
  if (t.total < 0) throw new ValidationError({ lines: "Los descuentos superan el valor de lo que se va a facturar" });
  const inv = await ctx.db.$transaction(async (tx) => {
    for (const r of rows) {
      const claimed = await tx.salesOrderLine.updateMany({ where: { id: r.line.id, salesOrderId: so.id, invoicedQty: r.line.invoicedQty }, data: { invoicedQty: { increment: r.qty } } });
      if (claimed.count !== 1) throw new ValidationError({ lines: "Otra persona actualizó la facturación del pedido. Recarga antes de continuar." });
    }
    return tx.invoice.create({
      data: {
        organizationId: ctx.orgId, number: await nextNumber(tx as unknown as typeof ctx.db, ctx.orgId, "FV"), customerId: so.customerId, salesOrderId: so.id, quoteId: so.quoteId,
        paymentTermId: so.paymentTermId, subtotal: t.subtotal, tax: t.tax, total: t.total, balance: t.total,
        // Datos comerciales del pedido que el cliente necesita ver en su factura
        customerPoRef: so.customerPoRef || null, paymentMethod: so.paymentMethod || null,
        notes: [so.deliveryPlace && `Lugar de entrega: ${so.deliveryPlace}`, so.deliveryTime && `Tiempo de entrega: ${so.deliveryTime}`].filter(Boolean).join(" · ").slice(0, 500),
        dueDate: await dueDateFor({ ...ctx, db: tx as unknown as typeof ctx.db }, so.paymentTermId),
        lines: { create: rows.map((r, i) => ({ productId: r.line.productId, salesOrderLineId: r.line.id, description: r.line.description, quantity: r.qty, unitPrice: t.rows[i].unitPrice, taxRate: num(r.line.taxRate), subtotal: t.rows[i].subtotal })) },
      },
    });
  });
  await recomputeInvoiceStatus(ctx, so.id);
  await addActivity(ctx, "sales_order", so.id, `Factura ${inv.number} emitida`);
  await emitEvent(ctx, "InvoiceIssued", "invoice", inv.id, { number: inv.number, total: t.total });
  await afterInvoiceIssued(ctx, inv.id, so.id);
  return inv;
}

/** Conceptos de corrección de la DIAN (Anexo técnico 1.9, tabla 13.2.4/13.2.5). */
export const CREDIT_NOTE_CODES: Record<string, string> = {
  "1": "Devolución parcial de los bienes o no aceptación parcial del servicio",
  "2": "Anulación de la factura",
  "3": "Rebaja o descuento parcial o total",
  "4": "Ajuste de precio",
  "5": "Otros",
};
export const DEBIT_NOTE_CODES: Record<string, string> = { "1": "Intereses", "2": "Gastos por cobrar", "3": "Cambio del valor", "4": "Otros" };

export type CreditNoteOptions = {
  /** Concepto de corrección DIAN (1 a 5). Sin él: 1 si es por líneas, 2 si acredita todo, 5 en otro caso. */
  correctionCode?: string;
  /** Devolución por líneas: cantidad devuelta de cada línea de la factura que viene de un pedido. */
  lines?: { invoiceLineId: string; quantity: number }[];
};

/** ¿La empresa emite factura electrónica? (módulo de impuestos activo y ya emitió o envía automáticamente) */
async function einvoicingActive(ctx: ExecContext) {
  const { prisma } = await import("@/lib/core/prisma");
  if (!(await prisma.organizationModule.findFirst({ where: { organizationId: ctx.orgId, moduleKey: "tax", enabled: true }, select: { id: true } }))) return false;
  const [doc, cfg] = await Promise.all([
    ctx.db.eDocument.findFirst({ where: { sourceType: "invoice", docType: "INVOICE" }, select: { id: true } }),
    ctx.db.eInvoiceSettings.findFirst({ select: { autoSend: true } }),
  ]);
  return !!doc || !!cfg?.autoSend;
}

/**
 * Nota crédito total o parcial sobre una factura vigente (pendiente o pagada).
 * - Tope: lo que queda por acreditar = total de la factura − notas crédito anteriores (no el saldo).
 * - Se calcula sobre el valor bruto (base + IVA) en la proporción de cada tarifa; acreditar todo reversa el
 *   subtotal y el IVA completos (línea por línea si no hubo notas antes).
 * - Lo que supera el saldo pendiente solo se acepta si lo cubren las retenciones que el cliente registró:
 *   no hay saldos a favor del cliente, así que si la factura ya tiene cobros hay que reversar el cobro
 *   (el reembolso) antes de acreditar esa parte.
 * - Por líneas (devolución): cantidad por línea del pedido; el pedido vuelve a quedar por facturar en esa cantidad.
 */
export async function creditNote(ctx: ExecContext, invoiceId: string, amount?: number, reason = "Nota crédito", opts: CreditNoteOptions = {}) {
  const inv = await ctx.db.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: true } });
  if (inv.type !== "OUT_INVOICE") throw new ValidationError({ type: "Solo se acreditan facturas" });
  if (!["issued", "paid"].includes(inv.status)) throw new ValidationError({ status: "Solo se acreditan facturas vigentes" });
  if (amount !== undefined && (!Number.isFinite(amount) || amount <= 0)) throw new ValidationError({ amount: "Valor inválido" });
  const byLines = !!opts.lines?.length;
  if (byLines && amount !== undefined) throw new ValidationError({ amount: "Indica el valor o las cantidades devueltas, no ambos" });
  const code = opts.correctionCode?.trim() || (byLines ? "1" : amount === undefined ? "2" : "5");
  if (!CREDIT_NOTE_CODES[code]) throw new ValidationError({ correctionCode: "Elige el concepto de la nota crédito" });
  if (byLines && code !== "1") throw new ValidationError({ correctionCode: "La nota por cantidades devueltas es una devolución (concepto 1)" });
  // Con factura electrónica, la nota referencia el CUFE de la factura: sin factura aceptada no se puede transmitir
  if (await einvoicingActive(ctx)) {
    const orig = await ctx.db.eDocument.findFirst({ where: { docType: "INVOICE", sourceType: "invoice", sourceId: inv.id }, select: { status: true } });
    if (orig?.status !== "accepted") {
      throw new ValidationError({ status: `La factura ${inv.number} ${orig ? `está «${orig.status === "rejected" ? "rechazada" : "pendiente"}» ante la DIAN` : "no se ha emitido ante la DIAN"}: la nota crédito debe referenciar una factura electrónica aceptada. Emítela o corrígela primero.` });
    }
  }
  const label = `${reason.trim().slice(0, 150) || "Nota crédito"} · ${inv.number}`;
  const r = await ctx.db.$transaction(async (tx) => {
    await lockDoc(tx, `pay-doc:${inv.id}`);
    const cur = await tx.invoice.findFirst({ where: { id: inv.id, organizationId: ctx.orgId } });
    if (!cur || !["issued", "paid"].includes(cur.status)) throw new ValidationError({ status: "La factura ya no está vigente. Recárgala." });
    const prior = await tx.invoice.findMany({ where: { organizationId: ctx.orgId, refundOfId: inv.id, type: "OUT_REFUND", status: { not: "void" } }, include: { lines: true } });
    const creditable = r2(num(cur.total) - prior.reduce((s, p) => s + num(p.total), 0));
    if (!(creditable > 0.005)) throw new ValidationError({ amount: "La factura ya está acreditada por completo" });
    const priorLines = prior.flatMap((p) => p.lines);

    type NcLine = { description: string; quantity: number; unitPrice: number; taxRate: number; subtotal: number; productId?: string | null; salesOrderLineId?: string | null };
    let lines: NcLine[];
    const returned: { soLineId: string; qty: number }[] = [];
    if (byLines) {
      lines = opts.lines!.map((w) => {
        const l = inv.lines.find((x) => x.id === w.invoiceLineId);
        if (!l) throw new ValidationError({ lines: "Una de las líneas no es de esta factura" });
        if (!l.salesOrderLineId || !(num(l.quantity) > 0)) throw new ValidationError({ lines: `${l.description}: solo se devuelven por cantidad las líneas de producto que vienen del pedido` });
        const q = Math.round(Number(w.quantity) * 1000) / 1000;
        if (!Number.isFinite(q) || q <= 0) throw new ValidationError({ lines: `Cantidad inválida en ${l.description}` });
        const done = priorLines.filter((p) => p.salesOrderLineId === l.salesOrderLineId);
        const left = Math.round((num(l.quantity) - done.reduce((s, p) => s + num(p.quantity), 0)) * 1000) / 1000;
        if (q > left + 1e-9) throw new ValidationError({ lines: `${l.description}: solo quedan ${left.toLocaleString("es-CO")} por devolver` });
        returned.push({ soLineId: l.salesOrderLineId, qty: q });
        // Devolver todo lo que queda de la línea reversa su subtotal exacto (sin centavos sueltos)
        const subtotal = Math.abs(q - left) < 1e-9 ? r2(num(l.subtotal) - done.reduce((s, p) => s + num(p.subtotal), 0)) : r2(q * num(l.unitPrice));
        return { description: `Devolución: ${l.description}`, quantity: q, unitPrice: num(l.unitPrice), taxRate: num(l.taxRate), subtotal, productId: l.productId, salesOrderLineId: l.salesOrderLineId };
      });
    } else {
      const value = r2(amount ?? creditable);
      if (value > creditable + 0.005) throw new ValidationError({ amount: `La nota crédito (${money(value)}) no puede superar lo que queda por acreditar de la factura (${money(creditable)})` });
      if (code === "2" && value < creditable - 0.005) throw new ValidationError({ correctionCode: "La anulación acredita todo lo que queda de la factura: para un valor parcial elige otro concepto" });
      if (value >= creditable - 0.005 && !prior.length) {
        // Anulación o nota total: las mismas líneas de la factura (subtotal e IVA completos, por tarifa)
        lines = inv.lines.map((l) => ({ description: l.description, quantity: num(l.quantity), unitPrice: num(l.unitPrice), taxRate: num(l.taxRate), subtotal: num(l.subtotal), productId: l.productId }));
      } else if (value >= creditable - 0.005) {
        // Lo que falta por acreditar, tarifa por tarifa (base de la factura − base ya acreditada)
        const base = new Map<number, number>();
        for (const l of inv.lines) base.set(num(l.taxRate), (base.get(num(l.taxRate)) ?? 0) + num(l.subtotal));
        for (const l of priorLines) base.set(num(l.taxRate), (base.get(num(l.taxRate)) ?? 0) - num(l.subtotal));
        lines = [...base.entries()].map(([rate, b]) => ({ rate, b: r2(b) })).filter((x) => x.b > 0)
          .map(({ rate, b }) => ({ description: base.size > 1 ? `${label} (IVA ${rate} %)` : label, quantity: 1, unitPrice: b, taxRate: rate, subtotal: b }));
      } else {
        lines = proportional(inv, value, label);
      }
    }
    const subtotal = r2(lines.reduce((s, l) => s + l.subtotal, 0));
    const tax = r2(lines.reduce((s, l) => s + lineTax(l.subtotal, l.taxRate), 0));
    const credited = r2(subtotal + tax);
    if (!(credited > 0)) throw new ValidationError({ amount: "La nota crédito no tiene valor" });
    if (credited > creditable + 0.05) throw new ValidationError({ amount: `La nota crédito (${money(credited)}) no puede superar lo que queda por acreditar de la factura (${money(creditable)})` });

    // Lo que excede el saldo: solo lo cubren las retenciones del cliente (no hay saldo a favor del cliente)
    const open = num(cur.balance);
    const withheld = r2((await tx.withholding.findMany({ where: { organizationId: ctx.orgId, sourceType: "invoice", sourceId: inv.id }, select: { amount: true } })).reduce((s, w) => s + num(w.amount), 0));
    if (credited > open + withheld + 0.05) {
      const paid = r2((await tx.payment.findMany({ where: { organizationId: ctx.orgId, invoiceId: inv.id, amount: { gt: 0 } }, select: { amount: true } })).reduce((s, p) => s + num(p.amount), 0));
      throw new ValidationError({ amount: `La nota crédito (${money(credited)}) no puede superar el saldo pendiente de la factura (${money(open)}${withheld ? ` más ${money(withheld)} de retenciones` : ""})${paid ? `: ya tiene cobros por ${money(paid)}` : ""}. Si le devolviste el dinero al cliente (reembolso), reversa primero el cobro con el motivo «Reembolso por nota crédito» y vuelve a emitir la nota.` });
    }
    const left = r2(open - credited);
    const balance = left < 0.05 ? 0 : left;
    await tx.invoice.update({ where: { id: cur.id }, data: { balance, ...(balance <= 0 && cur.status === "issued" ? { status: "paid", paidAt: new Date() } : {}) } });
    for (const x of returned) {
      const back = await tx.salesOrderLine.updateMany({ where: { id: x.soLineId, invoicedQty: { gte: x.qty } }, data: { invoicedQty: { decrement: x.qty } } });
      if (back.count !== 1) throw new ValidationError({ lines: "El pedido de la factura cambió. Recarga antes de continuar." });
    }
    const nc = await tx.invoice.create({
      data: {
        organizationId: ctx.orgId, number: await nextNumber(tx as unknown as typeof ctx.db, ctx.orgId, "NC"), type: "OUT_REFUND", refundOfId: inv.id, customerId: inv.customerId,
        subtotal, tax, total: credited, balance: 0, dueDate: new Date(), status: "paid", paidAt: new Date(), correctionCode: code, notes: label,
        customerPoRef: inv.customerPoRef, paymentMethod: inv.paymentMethod,
        lines: { create: lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, taxRate: l.taxRate, subtotal: l.subtotal, productId: l.productId ?? null, salesOrderLineId: l.salesOrderLineId ?? null })) },
      },
    });
    return { nc, overWithholding: credited > open + 0.05 ? r2(credited - open) : 0 };
  });
  const nc = r.nc;
  if (isLineNote(opts) && inv.salesOrderId) await recomputeInvoiceStatus(ctx, inv.salesOrderId);
  if (r.overWithholding > 0) {
    await addActivity(ctx, "invoice", inv.id, `La nota crédito ${nc.number} cubre ${money(r.overWithholding)} que el cliente había retenido. Las retenciones siguen registradas en la factura: si el cliente anula o corrige su certificado, ajústalas aparte.`);
  }
  await emitEvent(ctx, "CreditNoteIssued", "invoice", nc.id, { number: nc.number, invoice: inv.number, amount: num(nc.total), correctionCode: nc.correctionCode });
  // Igual que las facturas: si la empresa envía automáticamente, la nota sale a la DIAN
  await afterInvoiceIssued(ctx, nc.id, inv.salesOrderId);
  return nc;
}
const isLineNote = (o: CreditNoteOptions) => !!o.lines?.length;

/**
 * Nota parcial por valor: se reparte por tarifa de IVA en la misma proporción (con IVA) de la factura
 * (una factura con 19 % y 0 % da una nota con esas dos tarifas, no con una tarifa «promedio» que la DIAN no reconoce).
 */
function proportional(inv: { subtotal: unknown; tax: unknown; lines: { taxRate: unknown; subtotal: unknown }[] }, value: number, label: string) {
  const byRate = new Map<number, number>();
  for (const l of inv.lines) byRate.set(num(l.taxRate), (byRate.get(num(l.taxRate)) ?? 0) + num(l.subtotal) * (1 + num(l.taxRate) / 100));
  if (!byRate.size) byRate.set(num(inv.subtotal) > 0 ? Math.round((num(inv.tax) / num(inv.subtotal)) * 10000) / 100 : 0, 1);
  const groups = [...byRate.entries()].filter(([, w]) => w > 0).sort((a, b) => b[1] - a[1]);
  const weight = groups.reduce((s, [, w]) => s + w, 0);
  let left = value;
  return groups.map(([rate, w], i) => {
    const part = i === groups.length - 1 ? left : r2((value * w) / weight);
    left = r2(left - part);
    // La base que, con su IVA redondeado (base × tarifa, como lo valida la DIAN), suma lo más cerca posible a `part` sin pasarse
    const s0 = r2(part / (1 + rate / 100));
    const fit = [0, 0.01, -0.01, 0.02, -0.02, -0.03].map((d) => r2(s0 + d)).map((s) => ({ s, t: r2(s + lineTax(s, rate)) }))
      .filter((c) => c.t <= part + 0.001).sort((a, b) => b.t - a.t)[0] ?? { s: s0, t: r2(s0 + lineTax(s0, rate)) };
    if (i < groups.length - 1) left = r2(left + part - fit.t); // lo que no cupo pasa a la siguiente tarifa
    return { description: groups.length > 1 ? `${label} (IVA ${rate} %)` : label, quantity: 1, unitPrice: fit.s, taxRate: rate, subtotal: fit.s };
  }).filter((l) => l.subtotal !== 0);
}

export type BillFromPoOptions = {
  /** Fecha de la factura del proveedor ("2026-03-31"): rige el periodo de retenciones, la UVT y el vencimiento */
  supplierInvoiceDate?: string | Date | null;
  /** Lo que trae la factura del proveedor, por línea de la orden. Si se envía, solo se registran estas líneas. */
  lines?: { lineId: string; quantity?: number; unitPrice?: number }[];
};

/** Fecha de calendario de Colombia (mediodía, para que no cambie de día con la zona horaria). Nunca en el futuro. */
function supplierDate(raw: string | Date | null | undefined) {
  if (!raw) return null;
  const key = raw instanceof Date ? raw.toLocaleDateString("en-CA", { timeZone: "America/Bogota" }) : raw.slice(0, 10);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(key) ? new Date(`${key}T12:00:00-05:00`) : new Date(NaN);
  if (Number.isNaN(d.getTime())) throw new ValidationError({ supplierInvoiceDate: "La fecha de la factura no es válida" });
  if (key > new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" })) throw new ValidationError({ supplierInvoiceDate: "La fecha de la factura no puede ser futura" });
  return d;
}

/**
 * Factura de proveedor desde la OC: lo recibido (bienes) o lo pedido (servicios y líneas libres) aún no facturado.
 * El precio por línea se puede corregir con el de la factura real (queda la diferencia en la actividad);
 * la cantidad nunca pasa de lo recibido o pedido pendiente.
 */
export async function billFromPurchaseOrder(ctx: ExecContext, poId: string, supplierRef?: string, opts: BillFromPoOptions = {}) {
  const po = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { lines: true, supplier: true } });
  if (!["purchase", "received"].includes(po.status)) throw new ValidationError({ status: "Solo se facturan órdenes de compra confirmadas" });
  // La factura queda en pesos: una orden en otra moneda se convierte con la TRM pactada en la orden
  const foreign = !!po.currency && po.currency !== "COP";
  const trm = foreign ? num(po.exchangeRate) : 1;
  if (foreign && !(trm > 0)) throw new ValidationError({ currency: `La orden está en ${po.currency} y no tiene TRM: no se puede pasar a pesos. Las órdenes en otra moneda necesitan la TRM al crearlas.` });
  const invoiceDate = supplierDate(opts.supplierInvoiceDate);
  // La misma factura del proveedor registrada dos veces es un pago doble
  // (se compara normalizada: «FE-123», «fe 123» y «FE123» son la misma factura)
  const ref = supplierRef?.trim().replace(/\s+/g, " ").slice(0, 60) ?? "";
  const refKey = normalizeSupplierRef(ref);
  const findDup = async (db: AnyDb) => {
    const same = await (db as ExecContext["db"]).bill.findMany({ where: { organizationId: ctx.orgId, supplierId: po.supplierId, status: { not: "void" }, supplierRef: { not: null } }, select: { number: true, supplierRef: true } });
    return same.find((b) => normalizeSupplierRef(b.supplierRef ?? "") === refKey) ?? null;
  };
  if (refKey) {
    const dup = await findDup(ctx.db);
    if (dup) throw new ValidationError({ supplierRef: `La factura ${dup.supplierRef} de ${po.supplier.name} ya está registrada (${dup.number})` });
  }
  const services = new Set((await ctx.db.product.findMany({ where: { id: { in: po.lines.map((l) => l.productId ?? "") }, kind: "SERVICE" }, select: { id: true } })).map((p) => p.id));
  const pending = (l: (typeof po.lines)[number]) => Math.max(0, Math.round(((!l.productId || services.has(l.productId) ? num(l.quantity) : num(l.receivedQty)) - num(l.billedQty)) * 1000) / 1000);
  /** Precio de la orden en pesos: con su descuento y la TRM */
  const poPrice = (l: (typeof po.lines)[number]) => r2(r2(num(l.unitPrice) * (1 - num(l.discountPct) / 100)) * trm);
  const wanted = opts.lines ? new Map(opts.lines.map((x) => [x.lineId, x])) : null;
  if (wanted && [...wanted.keys()].some((id) => !po.lines.some((l) => l.id === id))) throw new ValidationError({ lines: "Una de las líneas no es de esta orden" });
  const rows = po.lines.flatMap((l) => {
    const open = pending(l);
    const w = wanted?.get(l.id);
    if (wanted && !w) return [];
    const qty = w?.quantity === undefined ? open : Math.round(Number(w.quantity) * 1000) / 1000;
    if (!Number.isFinite(qty) || qty < 0) throw new ValidationError({ lines: `Cantidad inválida en ${l.description}` });
    if (qty > open + 1e-9) throw new ValidationError({ lines: `${l.description}: solo hay ${open.toLocaleString("es-CO")} ${!l.productId || services.has(l.productId) ? "pedidas" : "recibidas"} sin facturar` });
    const price = w?.unitPrice === undefined ? poPrice(l) : Number(w.unitPrice);
    if (!Number.isFinite(price) || price < 0) throw new ValidationError({ lines: `Precio inválido en ${l.description}` });
    return qty > 0 ? [{ line: l, qty, price, expected: poPrice(l) }] : [];
  });
  if (!rows.length) throw new ValidationError({ lines: wanted ? "Indica cuánto trae la factura del proveedor" : "No hay cantidades recibidas pendientes de facturar" });
  // Sin el número de la factura del proveedor no hay cómo detectar la misma factura registrada dos veces
  if (!refKey) throw new ValidationError({ supplierRef: "Escribe el número de la factura del proveedor (como aparece en su factura)" });
  const t = sumLines(rows.map((r) => ({ quantity: r.qty, unitPrice: r.price, taxRate: num(r.line.taxRate) })));
  const bill = await ctx.db.$transaction(async (tx) => {
    for (const r of rows) {
      const claimed = await tx.purchaseOrderLine.updateMany({ where: { id: r.line.id, purchaseOrderId: po.id, billedQty: r.line.billedQty }, data: { billedQty: { increment: r.qty } } });
      if (claimed.count !== 1) throw new ValidationError({ lines: "Otra persona actualizó la facturación de la compra. Recarga antes de continuar." });
    }
    // Dos personas registrando la misma factura del proveedor a la vez: una sola queda
    await lockDoc(tx, `bill-ref:${po.supplierId}:${refKey}`);
    const dup = await findDup(tx);
    if (dup) throw new ValidationError({ supplierRef: `La factura ${dup.supplierRef} de ${po.supplier.name} ya está registrada (${dup.number})` });
    return tx.bill.create({
      data: {
        organizationId: ctx.orgId, number: await nextNumber(tx as unknown as typeof ctx.db, ctx.orgId, "FP"), supplierRef: ref, supplierId: po.supplierId, purchaseOrderId: po.id,
        ...(invoiceDate ? { issuedAt: invoiceDate, supplierInvoiceDate: invoiceDate } : {}),
        subtotal: t.subtotal, tax: t.tax, total: t.total, balance: t.total,
        // Vence según el plazo pactado en la orden (o el del proveedor), contado desde la fecha de su factura
        dueDate: await dueDateFor({ ...ctx, db: tx as unknown as typeof ctx.db }, po.paymentTermId ?? po.supplier.paymentTermId, invoiceDate ?? new Date()),
        lines: { create: rows.map((r, i) => ({ productId: r.line.productId, purchaseOrderLineId: r.line.id, description: r.line.description, quantity: r.qty, unitPrice: t.rows[i].unitPrice, taxRate: num(r.line.taxRate), subtotal: t.rows[i].subtotal })) },
      },
    });
  });
  const fresh = await ctx.db.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
  const billed = fresh.every((l) => num(l.billedQty) >= num(l.quantity));
  await ctx.db.purchaseOrder.update({ where: { id: po.id }, data: { billStatus: billed ? "billed" : "partial" } });
  const diffs = rows.flatMap((r, i) => (Math.abs(t.rows[i].unitPrice - r.expected) >= 0.01 ? [`${r.line.description}: ${money(r.expected)} → ${money(t.rows[i].unitPrice)}`] : []));
  await addActivity(ctx, "purchase_order", po.id, `Factura de proveedor ${bill.number} registrada${diffs.length ? ` · precio distinto al de la orden: ${diffs.join(" · ")}` : ""}`);
  if (billed) await (await import("./purchasing")).onPurchaseBilled(ctx, po.id);
  await emitEvent(ctx, "BillPosted", "bill", bill.id, { number: bill.number, total: t.total });
  await afterBillPosted(ctx, bill.id, po.id);
  return bill;
}

async function paymentJournal(ctx: ExecContext, journalId?: string) {
  const journal = journalId
    ? await ctx.db.journal.findUnique({ where: { id: journalId } })
    : await ctx.db.journal.findFirst({ where: { type: "BANK", active: true } });
  if (!journal || !journal.active || !["BANK", "CASH"].includes(journal.type)) throw new ValidationError({ journalId: "Selecciona un diario activo de banco o caja" });
  return journal;
}

/**
 * Fecha del pago: la del formulario (día de Colombia, a mediodía para que no cambie de día) o ahora.
 * No puede ser futura ni caer en un periodo contable cerrado. `explicit`: el usuario eligió otro día distinto de hoy.
 */
async function paymentDate(ctx: ExecContext, raw?: string) {
  const today = bogotaKey(new Date());
  const ymd = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
  // Hoy (lo que trae el formulario por defecto) se guarda con la hora real: los pagos del día quedan en orden
  const date = !raw || ymd === today ? new Date() : ymd ? new Date(`${ymd}T12:00:00-05:00`) : new Date(raw);
  if (Number.isNaN(date.getTime()) || (ymd && bogotaKey(date) !== ymd)) throw new ValidationError({ date: "Fecha de pago inválida" });
  if (bogotaKey(date) > today) throw new ValidationError({ date: "La fecha del pago no puede ser futura" });
  await assertOpenPeriod(ctx.db, ctx.orgId, date, "date", "La fecha del pago");
  return { date, explicit: !!raw && bogotaKey(date) !== today };
}

/** Un mismo pago enviado dos veces seguidas (doble clic, reenvío del formulario) se registra una sola vez. */
async function assertNotRepeated(tx: Tx, ctx: ExecContext, where: { invoiceId?: string; billId?: string }, amount: number, journalId: string, explicitDate: boolean) {
  if (!ctx.actorId || explicitDate) return;
  const recent = await tx.payment.findFirst({
    where: { organizationId: ctx.orgId, ...where, amount, journalId, createdById: ctx.actorId, date: { gte: new Date(Date.now() - 20_000) } },
    select: { number: true },
  });
  if (recent) throw new ValidationError({ amount: `Ese pago ya quedó registrado hace un momento (${recent.number}). Si es otro pago, espera unos segundos y vuelve a intentarlo.` });
}

/**
 * Cobro de una factura de cliente (o nota débito) o pago de una factura de proveedor.
 * `strict`: rechaza un valor mayor al saldo (desde la pantalla); sin él, el valor se ajusta al saldo.
 */
export async function registerPayment(ctx: ExecContext, d: { invoiceId?: string; billId?: string; amount: number; journalId?: string; date?: string; reference?: string; strict?: boolean }) {
  if (!Number.isFinite(d.amount) || !(d.amount > 0)) throw new ValidationError({ amount: "Valor inválido" });
  if (!!d.invoiceId === !!d.billId) throw new ValidationError({ document: "Selecciona una sola factura para el pago" });
  const journal = await paymentJournal(ctx, d.journalId);
  const { date, explicit } = await paymentDate(ctx, d.date);
  const reference = d.reference?.trim().slice(0, 120) || null;
  const over = (amount: number, open: number) => {
    if (d.strict && amount > open + 0.005) throw new ValidationError({ amount: `El valor (${money(amount)}) supera el saldo pendiente (${money(open)}). Registra como máximo el saldo.` });
  };

  if (d.invoiceId) {
    const id = d.invoiceId;
    const r = await ctx.db.$transaction(async (tx) => {
      await lockDoc(tx, `pay-doc:${id}`);
      const inv = await tx.invoice.findFirst({ where: { id, organizationId: ctx.orgId }, include: { customer: true } });
      if (!inv) throw new ValidationError({ document: "Factura no encontrada" });
      if (inv.type === "OUT_REFUND") throw new ValidationError({ status: "Una nota crédito no se cobra" });
      if (inv.status !== "issued") throw new ValidationError({ status: "La factura no está pendiente de pago" });
      const open = num(inv.balance);
      over(d.amount, open);
      const amount = r2(Math.min(d.amount, open));
      if (!(amount > 0)) throw new ValidationError({ amount: "La factura no tiene saldo pendiente" });
      await assertNotRepeated(tx, ctx, { invoiceId: inv.id }, amount, journal.id, explicit);
      const balance = r2(open - amount);
      await tx.invoice.update({ where: { id: inv.id }, data: { balance, status: balance <= 0 ? "paid" : "issued", paidAt: balance <= 0 ? date : null } });
      const p = await tx.payment.create({ data: { organizationId: ctx.orgId, number: await nextNumber(tx as unknown as typeof ctx.db, ctx.orgId, "REC"), direction: "INBOUND", journalId: journal.id, invoiceId: inv.id, partnerName: inv.customer.name, amount, date, reference, createdById: ctx.actorId } });
      return { amount, balance, payment: p };
    });
    await emitEvent(ctx, "PaymentReceived", "invoice", id, { amount: r.amount, balance: r.balance, journal: journal.name });
    return r;
  }
  const id = d.billId!;
  const r = await ctx.db.$transaction(async (tx) => {
    await lockDoc(tx, `pay-doc:${id}`);
    const bill = await tx.bill.findFirst({ where: { id, organizationId: ctx.orgId }, include: { supplier: true } });
    if (!bill) throw new ValidationError({ document: "Factura de proveedor no encontrada" });
    if (bill.status !== "posted") throw new ValidationError({ status: "La factura de proveedor no está pendiente" });
    const open = num(bill.balance);
    over(d.amount, open);
    const amount = r2(Math.min(d.amount, open));
    if (!(amount > 0)) throw new ValidationError({ amount: "La factura no tiene saldo pendiente" });
    await assertNotRepeated(tx, ctx, { billId: bill.id }, amount, journal.id, explicit);
    const balance = r2(open - amount);
    await tx.bill.update({ where: { id: bill.id }, data: { balance, status: balance <= 0 ? "paid" : "posted", paidAt: balance <= 0 ? date : null } });
    const p = await tx.payment.create({ data: { organizationId: ctx.orgId, number: await nextNumber(tx as unknown as typeof ctx.db, ctx.orgId, "PAG"), direction: "OUTBOUND", journalId: journal.id, billId: bill.id, partnerName: bill.supplier.name, amount, date, reference, createdById: ctx.actorId } });
    return { amount, balance, payment: p };
  });
  await emitEvent(ctx, "PaymentSent", "bill", id, { amount: r.amount, balance: r.balance, journal: journal.name });
  return r;
}

/**
 * Un cobro que cubre varias facturas del mismo cliente (una consignación por el total): se aplica a las
 * facturas elegidas (o a todas las abiertas) de la más antigua a la más nueva. Queda un recibo por factura,
 * todos con la misma referencia. No acepta más de lo que el cliente debe.
 */
export async function registerCustomerPayment(ctx: ExecContext, d: { customerId: string; amount: number; journalId?: string; date?: string; reference?: string; invoiceIds?: string[] }) {
  if (!Number.isFinite(d.amount) || !(d.amount > 0)) throw new ValidationError({ amount: "Valor inválido" });
  const customer = await ctx.db.customer.findUnique({ where: { id: d.customerId }, select: { id: true, name: true } });
  if (!customer) throw new ValidationError({ customerId: "Cliente no encontrado" });
  const journal = await paymentJournal(ctx, d.journalId);
  const { date, explicit } = await paymentDate(ctx, d.date);
  const value = r2(d.amount);
  const reference = d.reference?.trim().slice(0, 120) || null;
  const applied = await ctx.db.$transaction(async (tx) => {
    await lockDoc(tx, `pay-customer:${customer.id}`);
    const open = await tx.invoice.findMany({
      where: { organizationId: ctx.orgId, customerId: customer.id, type: { in: ["OUT_INVOICE", "OUT_DEBIT"] }, status: "issued", balance: { gt: 0 }, ...(d.invoiceIds?.length ? { id: { in: d.invoiceIds } } : {}) },
      orderBy: [{ dueDate: "asc" }, { issuedAt: "asc" }],
    });
    if (!open.length) throw new ValidationError({ customerId: `${customer.name} no tiene facturas pendientes` });
    const owed = r2(open.reduce((s, i) => s + num(i.balance), 0));
    if (value > owed + 0.005) throw new ValidationError({ amount: `El valor (${money(value)}) supera lo que debe ${customer.name} en esas facturas (${money(owed)})` });
    // Doble clic o reenvío del formulario: el mismo cobro (misma persona, cliente, diario, referencia y valor) hace unos segundos
    if (ctx.actorId && !explicit) {
      const recent = await tx.payment.findMany({ where: { organizationId: ctx.orgId, journalId: journal.id, createdById: ctx.actorId, direction: "INBOUND", reference, partnerName: customer.name, invoiceId: { not: null }, date: { gte: new Date(Date.now() - 20_000) } }, select: { amount: true, number: true } });
      if (recent.length && Math.abs(r2(recent.reduce((s, p) => s + num(p.amount), 0)) - value) < 0.005) {
        throw new ValidationError({ amount: `Ese cobro ya quedó registrado hace un momento (${recent.map((p) => p.number).join(", ")}). Si es otro cobro, espera unos segundos y vuelve a intentarlo.` });
      }
    }
    let left = value;
    const out: { invoiceId: string; number: string; amount: number; balance: number; payment: string }[] = [];
    for (const i of open) {
      if (left <= 0) break;
      await lockDoc(tx, `pay-doc:${i.id}`);
      const cur = await tx.invoice.findFirst({ where: { id: i.id, organizationId: ctx.orgId, status: "issued" } });
      if (!cur || !(num(cur.balance) > 0)) continue;
      const amount = r2(Math.min(left, num(cur.balance)));
      const balance = r2(num(cur.balance) - amount);
      await tx.invoice.update({ where: { id: cur.id }, data: { balance, status: balance <= 0 ? "paid" : "issued", paidAt: balance <= 0 ? date : null } });
      const p = await tx.payment.create({ data: { organizationId: ctx.orgId, number: await nextNumber(tx as unknown as typeof ctx.db, ctx.orgId, "REC"), direction: "INBOUND", journalId: journal.id, invoiceId: cur.id, partnerName: customer.name, amount, date, reference, createdById: ctx.actorId } });
      out.push({ invoiceId: cur.id, number: cur.number, amount, balance, payment: p.number });
      left = r2(left - amount);
    }
    if (left > 0.005) throw new ValidationError({ amount: "El saldo de las facturas cambió mientras registrabas el cobro. Recarga e intenta de nuevo." });
    return out;
  });
  for (const a of applied) await emitEvent(ctx, "PaymentReceived", "invoice", a.invoiceId, { amount: a.amount, balance: a.balance, journal: journal.name });
  return applied;
}

/**
 * Reversa un cobro o pago registrado por error: el documento vuelve a quedar con su saldo y el recibo queda
 * en cero con la marca «Reversado» (no se borra: el consecutivo no deja huecos). Si ya estaba contabilizado,
 * se reversa también el asiento. Un pago conciliado con el extracto bancario se desconcilia primero.
 */
export async function reversePayment(ctx: ExecContext, paymentId: string, reason: string) {
  const why = reason.trim().slice(0, 150);
  if (why.length < 3) throw new ValidationError({ reason: "Escribe el motivo de la reversión" });
  const p = await ctx.db.payment.findUnique({ where: { id: paymentId } });
  if (!p) throw new ValidationError({ paymentId: "Pago no encontrado" });
  if (!(num(p.amount) > 0)) throw new ValidationError({ paymentId: "Este pago ya fue reversado" });
  if (!p.invoiceId && !p.billId) throw new ValidationError({ paymentId: "Este pago no está ligado a una factura" });
  if (await ctx.db.bankStatementLine.findFirst({ where: { paymentId: p.id }, select: { id: true } })) {
    throw new ValidationError({ paymentId: "Está conciliado con un movimiento del banco. Desconcílialo primero en Contabilidad → Conciliación." });
  }
  const amount = num(p.amount);
  const entityType = p.invoiceId ? "invoice" : "bill";
  const entityId = (p.invoiceId ?? p.billId)!;
  const { reverseSourceEntry } = await import("./accounting");
  await ctx.db.$transaction(async (tx) => {
    await lockDoc(tx, `pay-doc:${entityId}`);
    const claimed = await tx.payment.updateMany({ where: { id: p.id, organizationId: ctx.orgId, amount: p.amount }, data: { amount: 0, reference: `Reversado (era ${money(amount)}): ${why}`.slice(0, 250) } });
    if (claimed.count !== 1) throw new ValidationError({ paymentId: "Este pago ya fue reversado" });
    if (p.invoiceId) {
      const inv = await tx.invoice.findFirst({ where: { id: p.invoiceId, organizationId: ctx.orgId } });
      if (!inv || inv.status === "void") throw new ValidationError({ paymentId: "La factura del pago está anulada" });
      const balance = r2(Math.min(num(inv.total), num(inv.balance) + amount));
      await tx.invoice.update({ where: { id: inv.id }, data: { balance, status: "issued", paidAt: null } });
    } else {
      const bill = await tx.bill.findFirst({ where: { id: p.billId!, organizationId: ctx.orgId } });
      if (!bill || bill.status === "void") throw new ValidationError({ paymentId: "La factura de proveedor del pago está anulada" });
      const balance = r2(Math.min(num(bill.total), num(bill.balance) + amount));
      await tx.bill.update({ where: { id: bill.id }, data: { balance, status: "posted", paidAt: null } });
    }
    // El asiento del pago (si Contabilidad ya lo registró) se reversa en la misma transacción, después de dejar el pago
    // en cero (la sincronización lo relee con bloqueo y ya no lo contabiliza): si algo falla, no se reversa nada
    await reverseSourceEntry(ctx, tx as unknown as typeof ctx.db, "payment", p.id, { memo: `Pago ${p.number} reversado: ${why}` });
  });
  await addActivity(ctx, entityType, entityId, `Pago ${p.number} por ${money(amount)} reversado: ${why}`);
  await emitEvent(ctx, "PaymentReversed", entityType, entityId, { number: p.number, amount, reason: why });
  return { number: p.number, amount };
}

/**
 * Anula una factura de proveedor registrada por error (o que el proveedor anuló): queda en «Anulada» con el motivo,
 * se reversa su asiento y las cantidades vuelven a quedar por facturar en la orden de compra.
 * No se anula si tiene pagos vigentes, si sus retenciones ya se declararon (formulario 350 presentado: el
 * certificado del proveedor ya las incluye) o si su fecha cae en un periodo contable cerrado.
 */
export async function voidBill(ctx: ExecContext, billId: string, reason: string) {
  const why = reason.trim().replace(/\s+/g, " ").slice(0, 250);
  if (why.length < 5) throw new ValidationError({ reason: "Escribe el motivo de la anulación" });
  const { reverseSourceEntry } = await import("./accounting");
  const r = await ctx.db.$transaction(async (tx) => {
    await lockDoc(tx, `pay-doc:${billId}`);
    const bill = await tx.bill.findFirst({ where: { id: billId, organizationId: ctx.orgId }, include: { lines: true } });
    if (!bill) throw new ValidationError({ billId: "Factura de proveedor no encontrada" });
    if (bill.status === "void") throw new ValidationError({ status: "La factura ya está anulada" });
    const paid = await tx.payment.findMany({ where: { organizationId: ctx.orgId, billId: bill.id, amount: { gt: 0 } }, select: { number: true } });
    if (paid.length) throw new ValidationError({ status: `La factura tiene pagos (${paid.map((p) => p.number).join(", ")}): reversa los pagos antes de anularla` });
    await assertOpenPeriod(tx, ctx.orgId, bill.supplierInvoiceDate ?? bill.issuedAt, "status", "La fecha de la factura");
    // Retenciones ya declaradas: el certificado del proveedor y el 350 ya las incluyen
    const wh = await tx.withholding.findMany({ where: { organizationId: ctx.orgId, sourceType: "bill", sourceId: bill.id }, select: { date: true, kind: true } });
    const months = [...new Set(wh.filter((w) => w.kind !== "RTEICA").map((w) => w.date.toISOString().slice(0, 7)))];
    if (months.length) {
      const filed = await tx.taxDeadline.findFirst({ where: { organizationId: ctx.orgId, obligation: "RTEFTE", period: { in: months }, filedAt: { not: null } }, select: { period: true } });
      if (filed) throw new ValidationError({ status: `Las retenciones de esta factura ya se declararon (retención en la fuente de ${filed.period}) y figuran en el certificado del proveedor: corrige con una nota del proveedor en lugar de anular` });
    }
    // Documento soporte ya transmitido: la DIAN lo conoce y se corrige con una nota de ajuste, no anulando la compra aquí
    const support = await tx.eDocument.findFirst({ where: { organizationId: ctx.orgId, docType: "SUPPORT_DOC", sourceType: "bill", sourceId: bill.id, status: { in: ["accepted", "sent", "sending"] } }, select: { number: true } });
    if (support) throw new ValidationError({ status: `La compra tiene el documento soporte ${support.number} transmitido a la DIAN: se corrige con una nota de ajuste al documento soporte, no anulando la factura` });
    const done = await tx.bill.updateMany({ where: { id: bill.id, status: bill.status, balance: bill.balance }, data: { status: "void", voidedAt: new Date(), voidReason: why, balance: 0 } });
    if (done.count !== 1) throw new ValidationError({ status: "La factura cambió mientras la anulabas. Recarga." });
    // Lo facturado vuelve a quedar pendiente en la orden (se puede registrar la factura correcta)
    for (const l of bill.lines) {
      if (!l.purchaseOrderLineId || !(num(l.quantity) > 0)) continue;
      await tx.purchaseOrderLine.updateMany({ where: { id: l.purchaseOrderLineId, billedQty: { gte: l.quantity } }, data: { billedQty: { decrement: l.quantity } } });
    }
    if (bill.purchaseOrderId) {
      const fresh = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: bill.purchaseOrderId, order: { organizationId: ctx.orgId } } });
      const status = fresh.length && fresh.every((l) => num(l.billedQty) >= num(l.quantity)) ? "billed" : fresh.some((l) => num(l.billedQty) > 0) ? "partial" : "none";
      await tx.purchaseOrder.updateMany({ where: { id: bill.purchaseOrderId, organizationId: ctx.orgId }, data: { billStatus: status } });
    }
    const reversed = await reverseSourceEntry(ctx, tx as unknown as typeof ctx.db, "bill", bill.id, { memo: `Factura de proveedor ${bill.number} anulada: ${why}` });
    return { bill, reversed };
  });
  const note = `Factura de proveedor ${r.bill.number}${r.bill.supplierRef ? ` (${r.bill.supplierRef})` : ""} anulada: ${why}`;
  await addActivity(ctx, "bill", r.bill.id, note);
  if (r.bill.purchaseOrderId) await addActivity(ctx, "purchase_order", r.bill.purchaseOrderId, `${note}. Lo facturado volvió a quedar pendiente.`);
  await emitEvent(ctx, "BillVoided", "bill", r.bill.id, { number: r.bill.number, reason: why, reversedEntry: r.reversed?.reversedId ?? null });
  return { number: r.bill.number, reversed: !!r.reversed };
}

/** Configuración contable inicial (idempotente). */
export async function ensureAccountingDefaults(ctx: ExecContext) {
  if ((await ctx.db.journal.count()) === 0) {
    await ctx.db.journal.createMany({ data: [
      { organizationId: ctx.orgId, code: "VEN", name: "Facturas de cliente", type: "SALE" },
      { organizationId: ctx.orgId, code: "COM", name: "Facturas de proveedor", type: "PURCHASE" },
      { organizationId: ctx.orgId, code: "BNK", name: "Banco", type: "BANK" },
      { organizationId: ctx.orgId, code: "CAJ", name: "Efectivo", type: "CASH" },
    ] });
  }
  if ((await ctx.db.tax.count()) === 0) {
    await ctx.db.tax.createMany({ data: [
      { organizationId: ctx.orgId, name: "IVA 19%", rate: 19, scope: "SALE" }, { organizationId: ctx.orgId, name: "IVA 5%", rate: 5, scope: "SALE" },
      { organizationId: ctx.orgId, name: "Excluido 0%", rate: 0, scope: "SALE" }, { organizationId: ctx.orgId, name: "IVA 19% compras", rate: 19, scope: "PURCHASE" },
      { organizationId: ctx.orgId, name: "IVA 5% compras", rate: 5, scope: "PURCHASE" },
    ] });
  }
  if ((await ctx.db.paymentTerm.count()) === 0) {
    await ctx.db.paymentTerm.createMany({ data: [
      { organizationId: ctx.orgId, name: "Contado", lines: [{ percent: 100, trigger: "order", days: 0 }] },
      { organizationId: ctx.orgId, name: "Contra entrega", lines: [{ percent: 100, trigger: "delivery", days: 0 }] },
      { organizationId: ctx.orgId, name: "50% anticipo, 50% contra entrega", lines: [{ percent: 50, trigger: "order", days: 0 }, { percent: 50, trigger: "delivery", days: 0 }] },
      { organizationId: ctx.orgId, name: "15 días", lines: [{ percent: 100, days: 15 }] },
      { organizationId: ctx.orgId, name: "30 días", lines: [{ percent: 100, days: 30 }], isDefault: true },
      { organizationId: ctx.orgId, name: "60 días", lines: [{ percent: 100, days: 60 }] },
      { organizationId: ctx.orgId, name: "30% anticipo, saldo a 60 días", lines: [{ percent: 30, trigger: "order", days: 0 }, { percent: 70, trigger: "invoice", days: 60 }] },
    ] });
  }
  if ((await ctx.db.pricelist.count()) === 0) {
    await ctx.db.pricelist.create({ data: { organizationId: ctx.orgId, name: "Lista pública", isDefault: true } });
  }
}

/**
 * Estado del documento electrónico para mostrarlo junto a la factura. Un proveedor «simulado» nunca dice
 * «Aceptado DIAN»: no tiene validez fiscal. `warn` marca lo que hay que atender (rechazado, sin enviar, sin emitir).
 */
export function einvoiceBadge(doc: { status: string; provider: string } | null | undefined): { label: string; tone: "slate" | "blue" | "emerald" | "rose" | "amber"; warn: string | null } {
  if (!doc) return { label: "Sin emitir", tone: "slate", warn: "No se ha emitido ante la DIAN." };
  if (doc.status === "accepted") {
    return doc.provider === "simulated" ? { label: "Simulado", tone: "amber", warn: null } : { label: "Aceptado DIAN", tone: "emerald", warn: null };
  }
  if (doc.status === "rejected") return { label: "Rechazado", tone: "rose", warn: "La DIAN rechazó el documento: corrígelo y vuelve a enviarlo." };
  if (doc.status === "sent" || doc.status === "sending") return { label: "Enviado, sin respuesta", tone: "blue", warn: "Enviado, pero la DIAN aún no lo valida: revisa o reenvía." };
  return { label: "Por enviar", tone: "slate", warn: "Quedó pendiente de envío a la DIAN (falló la comunicación o no se ha enviado)." };
}

const UNITS = ["", "un", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "trece", "catorce", "quince", "dieciséis", "diecisiete", "dieciocho", "diecinueve", "veinte",
  "veintiún", "veintidós", "veintitrés", "veinticuatro", "veinticinco", "veintiséis", "veintisiete", "veintiocho", "veintinueve"];
const TENS = ["", "", "", "treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"];
const HUNDREDS = ["", "ciento", "doscientos", "trescientos", "cuatrocientos", "quinientos", "seiscientos", "setecientos", "ochocientos", "novecientos"];

function under1000(n: number): string {
  if (n === 0) return "";
  if (n === 100) return "cien";
  const h = Math.floor(n / 100), rest = n % 100;
  const tail = rest < 30 ? UNITS[rest] : `${TENS[Math.floor(rest / 10)]}${rest % 10 ? ` y ${UNITS[rest % 10]}` : ""}`;
  return [HUNDREDS[h], tail].filter(Boolean).join(" ");
}

/** Número entero en letras (español de Colombia): 1.250.000 → «un millón doscientos cincuenta mil». */
function intWords(n: number): string {
  if (n === 0) return "cero";
  const parts: string[] = [];
  const billions = Math.floor(n / 1e12), millions = Math.floor((n % 1e12) / 1e6), thousands = Math.floor((n % 1e6) / 1000), rest = n % 1000;
  if (billions) parts.push(billions === 1 ? "un billón" : `${intWords(billions)} billones`);
  if (millions) parts.push(millions === 1 ? "un millón" : `${intWords(millions)} millones`);
  if (thousands) parts.push(thousands === 1 ? "mil" : `${under1000(thousands)} mil`);
  if (rest) parts.push(under1000(rest));
  return parts.join(" ");
}

/** Valor en letras para la factura: «UN MILLÓN DE PESOS M/CTE», «CIENTO DIECINUEVE MIL PESOS CON 50/100 M/CTE». */
export function amountInWords(value: number) {
  const v = Math.round(Math.abs(value) * 100);
  const int = Math.floor(v / 100), cents = v % 100;
  const words = intWords(int);
  // «un millón de pesos», «dos millones de pesos» (cifra redonda en millones lleva «de»)
  const de = int > 0 && int % 1e6 === 0 ? " de" : "";
  return `${words}${de} ${int === 1 ? "peso" : "pesos"}${cents ? ` con ${String(cents).padStart(2, "0")}/100` : ""} M/CTE`.toUpperCase();
}
