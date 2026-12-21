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

/**
 * Nota crédito total o parcial: disminuye el saldo de la factura original. Nunca supera el saldo pendiente
 * y se reparte por tarifa de IVA en la misma proporción de la factura (una factura con 19 % y 0 % da una nota
 * con esas dos tarifas, no con una tarifa «promedio» que la DIAN no reconoce).
 */
export async function creditNote(ctx: ExecContext, invoiceId: string, amount?: number, reason = "Nota crédito") {
  const inv = await ctx.db.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: true } });
  if (inv.type !== "OUT_INVOICE") throw new ValidationError({ type: "Solo se acreditan facturas" });
  if (inv.status !== "issued") throw new ValidationError({ status: "Solo se acreditan facturas pendientes de pago" });
  if (amount !== undefined && (!Number.isFinite(amount) || amount <= 0)) throw new ValidationError({ amount: "Valor inválido" });
  const label = `${reason.trim().slice(0, 150) || "Nota crédito"} · ${inv.number}`;
  const nc = await ctx.db.$transaction(async (tx) => {
    await lockDoc(tx, `pay-doc:${inv.id}`);
    const cur = await tx.invoice.findFirst({ where: { id: inv.id, organizationId: ctx.orgId } });
    if (!cur || cur.status !== "issued") throw new ValidationError({ status: "La factura ya no está pendiente de pago. Recárgala." });
    const open = num(cur.balance);
    const value = r2(amount ?? open);
    if (value > open + 0.005) throw new ValidationError({ amount: `La nota crédito (${money(value)}) no puede superar el saldo pendiente de la factura (${money(open)})` });
    if (!(value > 0)) throw new ValidationError({ amount: "La factura no tiene saldo para acreditar" });
    // Reparto por tarifa según el peso (con IVA) de cada tarifa en la factura
    const byRate = new Map<number, number>();
    for (const l of inv.lines) byRate.set(num(l.taxRate), (byRate.get(num(l.taxRate)) ?? 0) + num(l.subtotal) * (1 + num(l.taxRate) / 100));
    if (!byRate.size) byRate.set(num(inv.subtotal) > 0 ? Math.round((num(inv.tax) / num(inv.subtotal)) * 10000) / 100 : 0, 1);
    const groups = [...byRate.entries()].filter(([, w]) => w > 0).sort((a, b) => b[1] - a[1]);
    const weight = groups.reduce((s, [, w]) => s + w, 0);
    let left = value;
    const lines = groups.map(([rate, w], i) => {
      const part = i === groups.length - 1 ? left : r2((value * w) / weight);
      left = r2(left - part);
      // La base que, con su IVA redondeado (base × tarifa, como lo valida la DIAN), suma lo más cerca posible a `part` sin pasarse
      const s0 = r2(part / (1 + rate / 100));
      const fit = [0, 0.01, -0.01, 0.02, -0.02, -0.03].map((d) => r2(s0 + d)).map((s) => ({ s, t: r2(s + lineTax(s, rate)) }))
        .filter((c) => c.t <= part + 0.001).sort((a, b) => b.t - a.t)[0] ?? { s: s0, t: r2(s0 + lineTax(s0, rate)) };
      if (i < groups.length - 1) left = r2(left + part - fit.t); // lo que no cupo pasa a la siguiente tarifa
      return { description: groups.length > 1 ? `${label} (IVA ${rate} %)` : label, quantity: 1, unitPrice: fit.s, taxRate: rate, subtotal: fit.s, tax: r2(fit.t - fit.s) };
    }).filter((l) => l.subtotal !== 0 || l.tax !== 0);
    const subtotal = r2(lines.reduce((s, l) => s + l.subtotal, 0));
    const tax = r2(lines.reduce((s, l) => s + l.tax, 0));
    // Si por redondeo quedó un centavo sin acreditar al acreditar todo el saldo, la factura igual queda saldada
    const credited = r2(subtotal + tax);
    const balance = amount === undefined || value >= open - 0.005 ? (open - credited < 0.05 ? 0 : r2(open - credited)) : r2(open - credited);
    await tx.invoice.update({ where: { id: cur.id }, data: { balance, ...(balance <= 0 ? { status: "paid", paidAt: new Date() } : {}) } });
    return tx.invoice.create({
      data: {
        organizationId: ctx.orgId, number: await nextNumber(tx as unknown as typeof ctx.db, ctx.orgId, "NC"), type: "OUT_REFUND", refundOfId: inv.id, customerId: inv.customerId,
        subtotal, tax, total: credited, balance: 0, dueDate: new Date(), status: "paid", paidAt: new Date(),
        lines: { create: lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, taxRate: l.taxRate, subtotal: l.subtotal })) },
      },
    });
  });
  await emitEvent(ctx, "CreditNoteIssued", "invoice", nc.id, { number: nc.number, invoice: inv.number, amount: num(nc.total) });
  return nc;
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
  const ref = supplierRef?.trim().slice(0, 60);
  if (ref) {
    const dup = await ctx.db.bill.findFirst({ where: { supplierId: po.supplierId, status: { not: "void" }, supplierRef: { equals: ref, mode: "insensitive" } }, select: { number: true } });
    if (dup) throw new ValidationError({ supplierRef: `La factura ${ref} de ${po.supplier.name} ya está registrada (${dup.number})` });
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
  const t = sumLines(rows.map((r) => ({ quantity: r.qty, unitPrice: r.price, taxRate: num(r.line.taxRate) })));
  const bill = await ctx.db.$transaction(async (tx) => {
    for (const r of rows) {
      const claimed = await tx.purchaseOrderLine.updateMany({ where: { id: r.line.id, purchaseOrderId: po.id, billedQty: r.line.billedQty }, data: { billedQty: { increment: r.qty } } });
      if (claimed.count !== 1) throw new ValidationError({ lines: "Otra persona actualizó la facturación de la compra. Recarga antes de continuar." });
    }
    if (ref) {
      // Dos personas registrando la misma factura del proveedor a la vez: una sola queda
      await lockDoc(tx, `bill-ref:${po.supplierId}:${ref.toLowerCase()}`);
      const dup = await tx.bill.findFirst({ where: { organizationId: ctx.orgId, supplierId: po.supplierId, status: { not: "void" }, supplierRef: { equals: ref, mode: "insensitive" } }, select: { number: true } });
      if (dup) throw new ValidationError({ supplierRef: `La factura ${ref} de ${po.supplier.name} ya está registrada (${dup.number})` });
    }
    return tx.bill.create({
      data: {
        organizationId: ctx.orgId, number: await nextNumber(tx as unknown as typeof ctx.db, ctx.orgId, "FP"), supplierRef: ref || null, supplierId: po.supplierId, purchaseOrderId: po.id,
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

function paymentDate(raw?: string) {
  // Fecha de calendario del formulario: mediodía de Colombia (medianoche UTC sería el día anterior allá)
  const date = !raw ? new Date() : /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T12:00:00-05:00`) : new Date(raw);
  if (Number.isNaN(date.getTime())) throw new ValidationError({ date: "Fecha de pago inválida" });
  return date;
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
  const date = paymentDate(d.date);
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
      await assertNotRepeated(tx, ctx, { invoiceId: inv.id }, amount, journal.id, !!d.date);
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
    await assertNotRepeated(tx, ctx, { billId: bill.id }, amount, journal.id, !!d.date);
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
  const date = paymentDate(d.date);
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
    if (ctx.actorId && !d.date) {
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
  await ctx.db.$transaction(async (tx) => {
    await lockDoc(tx, `pay-doc:${p.invoiceId ?? p.billId}`);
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
  });
  // El asiento del pago (si Contabilidad ya lo registró) se reversa con otro asiento espejo
  const entry = await ctx.db.journalEntry.findFirst({ where: { sourceType: "payment", sourceId: p.id, status: "posted" }, select: { id: true } });
  const entityType = p.invoiceId ? "invoice" : "bill";
  const entityId = (p.invoiceId ?? p.billId)!;
  if (entry) {
    try {
      const { reverseEntry } = await import("./accounting");
      await reverseEntry(ctx, entry.id, undefined, { keepSource: true });
    } catch (e) {
      await addActivity(ctx, entityType, entityId, `No se reversó el asiento del pago ${p.number}: ${(e as Error).message}`);
    }
  }
  await addActivity(ctx, entityType, entityId, `Pago ${p.number} por ${money(amount)} reversado: ${why}`);
  await emitEvent(ctx, "PaymentReversed", entityType, entityId, { number: p.number, amount, reason: why });
  return { number: p.number, amount };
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
