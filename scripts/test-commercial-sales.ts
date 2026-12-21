import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { applyTemplate } from "@/lib/templates/apply";
import { BASE_ROLES } from "@/lib/templates/industries";
import { hasPermission } from "@/lib/core/permissions";
import { createProduct } from "@/lib/apps/inventory";
import { createQuote, invoiceFromQuote, updateQuote } from "@/lib/apps/sales";
import { createSalesOrder, placeOrder, priceFor, salesOrderFromQuote } from "@/lib/apps/sales-orders";
import { invoiceFromSalesOrder } from "@/lib/apps/invoicing";
import { acceptQuote, shareQuote } from "@/lib/apps/sales-extras";
import { creditStatus } from "@/lib/apps/credit";
import { saveSalesSettings, salesSettings } from "@/lib/apps/sales-controls";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { decideApproval } from "@/lib/core/approvals";
import { bogotaKey, expiredWhere, isQuoteExpired, validDayKey } from "@/lib/ui/quote-validity";

/**
 * Controles comerciales de Ventas: precio y IVA en el servidor, totales como la factura, precio mínimo y descuento
 * máximo (regla B), cupo y mora con aprobación (regla A, con concurrencia), conversión que no deja la cotización
 * colgada, pedido directo con los mismos controles, anti doble clic, factura desde la cotización, vigencia por día
 * de Bogotá, listas con vigencia y permisos de configuración.
 */
const SLUG = "test-commercial-sales";
const EMAILS = ["owner@test-commercial-sales.local", "seller@test-commercial-sales.local", "boss@test-commercial-sales.local"];
const SIG = "data:image/png;base64," + "iVBORw0KGgo".repeat(40);
const n = (v: unknown) => Number(v ?? 0);
let count = 0;
const ok = (m: string) => { count++; console.log(`✔ ${m}`); };
async function rejects(p: Promise<unknown>, re: RegExp, m: string) {
  await assert.rejects(p, (e: Error) => re.test(e.message) || re.test(JSON.stringify((e as { fields?: unknown; errors?: unknown }).errors ?? (e as { fields?: unknown }).fields ?? {})), m);
  ok(m);
}

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

async function main() {
  await cleanup();
  const org = await prisma.organization.create({ data: { slug: SLUG, name: "Comercial", status: "ACTIVE" } });
  await prisma.organizationModule.create({ data: { organizationId: org.id, moduleKey: "sales", enabled: true } });
  try {
    const [owner, seller, boss] = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Olga", "Sergio", "Gina"][i], passwordHash: "x" } })));
    const base: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: owner.id };
    await applyTemplate(base, "manufacturing");
    const roles = Object.fromEntries((await base.db.role.findMany()).map((r) => [r.key, r]));
    for (const [u, key] of [[owner, "OWNER"], [seller, "SALES"], [boss, "MANAGEMENT"]] as const) await base.db.membership.create({ data: { organizationId: org.id, userId: u.id, roleId: roles[key].id } });
    const asUser = (u: { id: string; name: string; email: string }, key: string): OrgContext => {
      const perms = [...roles[key].permissions, "approvals.read", "approvals.write"];
      return { ...base, actorId: u.id, user: { ...u, isPlatformAdmin: false }, role: { id: roles[key].id, key, name: roles[key].name }, can: (p: string) => hasPermission(perms, p), restricted: (k: string) => perms.includes(k), hasModule: () => true } as unknown as OrgContext;
    };
    const O = asUser(owner, "OWNER"), S = asUser(seller, "SALES"), B = asUser(boss, "MANAGEMENT");
    const db = O.db;
    const wf = (await getWorkflow(db, "quote"))!;
    const tr = (from: string, to: string) => wf.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id;
    const pendingOf = (entityType: string, entityId: string) => db.approval.findFirst({ where: { entityType, entityId, status: "PENDING" } });

    const widget = await createProduct(O, { sku: "W-1", name: "Widget", price: 10_000, cost: 6_000, stock: 1000, taxRate: 19 });
    const service = await createProduct(O, { sku: "S-1", name: "Asesoría", price: 3_333.33, cost: 0, kind: "SERVICE", taxRate: 19 });
    const reduced = await createProduct(O, { sku: "R-1", name: "Tarifa 5", price: 1_000, cost: 100, kind: "SERVICE", taxRate: 5 });
    const exempt = await createProduct(O, { sku: "E-1", name: "Exento", price: 2_000, cost: 100, vatType: "EXEMPT", kind: "SERVICE" });
    const cust = await db.customer.create({ data: { organizationId: org.id, name: "Cliente Libre", ownerId: seller.id } });
    const line = (p: { id: string; name: string; price: unknown }, quantity: number, extra: object = {}) =>
      ({ kind: "PRODUCT" as const, productId: p.id, description: p.name, quantity, unitPrice: n(p.price), discountPct: 0, taxRate: 19, ...extra });
    const approveQuote = async (id: string) => executeTransition(S, "quote", id, tr("sent", "approved"));

    // ── 1. Precio, IVA y validaciones en el servidor (bug 3) ──
    {
      const pl = await db.pricelist.create({ data: { organizationId: org.id, name: "Mayoristas", items: { create: [{ productId: widget.id, fixedPrice: 9_000 }] } } });
      await db.customer.update({ where: { id: cust.id }, data: { pricelistId: pl.id } });
      const q = await createQuote(S, { customerId: cust.id, lines: [line(widget, 1, { taxRate: 0 }), line(exempt, 1, { taxRate: 19 }), line(reduced, 1, { taxRate: 19 }), { kind: "PRODUCT", description: "Instalación", quantity: 1, unitPrice: 50_000, taxRate: 5 }] });
      const ls = await db.quoteLine.findMany({ where: { quoteId: q.id }, orderBy: { position: "asc" } });
      assert.deepEqual(ls.map((l) => [n(l.unitPrice), n(l.taxRate), n(l.listPrice)]), [[9_000, 19, 9_000], [2_000, 0, 2_000], [1_000, 5, 1_000], [50_000, 5, 0]].map(([a, b, c], i) => (i === 3 ? [a, b, n(ls[3].listPrice)] : [a, b, c])));
      assert.equal(ls[3].listPrice, null, "la línea libre no tiene precio de lista");
      ok("El precio sale de la lista vigente del cliente y el IVA de la ficha del producto (no el del navegador)");
      await rejects(createQuote(S, { customerId: cust.id, lines: [line(widget, 1), { kind: "PRODUCT", description: "Libre", quantity: 1, unitPrice: 100, taxRate: 7 }] }), /solo puede ser 0, 5 o 19/, "Una línea libre solo acepta IVA 0, 5 o 19 %");
      await rejects(createQuote(S, { customerId: cust.id, lines: [line(widget, -2)] }), /Cantidad inválida/, "Cantidad negativa rechazada");
      await rejects(createQuote(S, { customerId: cust.id, lines: [line(widget, 1, { unitPrice: -5 })] }), /Precio inválido/, "Precio negativo rechazado en un producto");
      await rejects(createQuote(S, { customerId: cust.id, lines: [line(widget, 1), { kind: "DISCOUNT", description: "Desc", quantity: 1, unitPrice: 500 }] }), /debe ser negativo/, "Un descuento positivo se rechaza");
      await rejects(createSalesOrder(S, { customerId: cust.id, lines: [line(widget, 0)] }), /Cantidad inválida/, "Pedido directo: cantidad cero rechazada (antes se descartaba en silencio)");
      const clamp = await createQuote(S, { customerId: cust.id, lines: [line(widget, 1, { discountPct: 150 })] });
      const cl = await db.quoteLine.findFirstOrThrow({ where: { quoteId: clamp.id } });
      assert.equal(n(cl.discountPct), 100);
      assert.equal(n(clamp.total), 0);
      assert.ok(clamp.approvalReasons?.includes("supera el máximo"));
      ok("El descuento por línea se ajusta a 0–100 % y un 100 % pide aprobación");
      await db.customer.update({ where: { id: cust.id }, data: { pricelistId: null } });
    }

    // ── 2. Totales con sumLines: cotización = pedido = facturas (bug 5) + descuento global ──
    {
      const q = await createQuote(S, { customerId: cust.id, globalDiscountPct: 5, lines: [line(service, 3, { discountPct: 4.5 }), line(widget, 7, { discountPct: 3 }), line(reduced, 2)] });
      // Neto unitario redondeado después de los dos descuentos, IVA por línea (como la factura electrónica)
      const r2 = (v: number) => Math.round(v * 100) / 100;
      const nets = [[3, r2(3_333.33 * 0.955 * 0.95), 19], [7, r2(10_000 * 0.97 * 0.95), 19], [2, r2(1_000 * 0.95), 5]];
      const subs = nets.map(([qq, u]) => r2(qq * u));
      const sub = r2(subs.reduce((s, v) => s + v, 0));
      const tax = r2(subs.reduce((s, v, i) => s + Math.round(v * nets[i][2]) / 100, 0));
      assert.equal(n(q.subtotal), sub); assert.equal(n(q.tax), tax); assert.equal(n(q.total), r2(sub + tax));
      ok(`Cotización con descuento de línea y global: ${n(q.total)} con el redondeo de la factura`);
      await db.quote.update({ where: { id: q.id }, data: { status: "sent" } });
      assert.equal(q.approvalReasons, null, "4,5 % + 5 % global = 9,3 %: dentro del máximo");
      await approveQuote(q.id);
      const so = await salesOrderFromQuote(O, q.id);
      assert.equal(so.status, "confirmed");
      assert.equal(n(so.total), n(q.total)); assert.equal(n(so.globalDiscountPct), 5);
      // La parte de bienes se factura por lo pedido (política por defecto)
      const inv = await invoiceFromSalesOrder(O, so.id);
      assert.equal(n(inv.total), n(q.total), "factura = pedido = cotización");
      ok("Cotización = pedido = factura, al centavo, con descuento global");
    }

    // ── 3. Regla B: precio bajo la lista, descuento máximo y bajo el costo ──
    {
      assert.equal((await salesSettings(org.id)).maxDiscountPct, 10, "por defecto 10 %");
      const q1 = await createQuote(S, { customerId: cust.id, lines: [line(widget, 1, { discountPct: 10 })] });
      assert.equal(q1.approvalReasons, null, "10 % exacto no pide aprobación");
      const q2 = await createQuote(S, { customerId: cust.id, lines: [line(widget, 1, { unitPrice: 9_500 })] });
      assert.match(q2.approvalReasons ?? "", /por debajo de la lista/);
      const q3 = await createQuote(S, { customerId: cust.id, globalDiscountPct: 12, lines: [line(widget, 1)] });
      assert.match(q3.approvalReasons ?? "", /Descuento global del 12 % supera el máximo/);
      const q4 = await createQuote(S, { customerId: cust.id, lines: [line(widget, 10), { kind: "DISCOUNT", description: "Descuento especial", quantity: 1, unitPrice: -20_000, taxRate: 19 }] });
      assert.match(q4.approvalReasons ?? "", /Descuento total del documento/);
      ok("Bajo la lista, descuento global y descuento en valor por encima del máximo quedan marcados");
      const q5 = await createQuote(S, { customerId: cust.id, lines: [line(widget, 1, { discountPct: 9 }), line(widget, 1)] });
      await updateQuote(S, q5.id, { customerId: cust.id, globalDiscountPct: 0, lines: [line(widget, 1, { unitPrice: 5_000 })] });
      const q5b = await db.quote.findUniqueOrThrow({ where: { id: q5.id } });
      assert.match(q5b.approvalReasons ?? "", /este precio requiere aprobación/);
      assert.ok(!/6\.000|6000/.test(q5b.approvalReasons ?? ""), "el texto no revela el costo");
      ok("Bajo el costo: aprobación obligatoria y el motivo no muestra el costo (vendedor con costos ocultos)");
      // Aceptar sin superar el monto, pero con precio especial → pide aprobación; Gerencia aprueba
      await db.quote.update({ where: { id: q2.id }, data: { status: "sent" } });
      const r = await approveQuote(q2.id);
      assert.equal(r.pendingApproval, true);
      assert.equal((await db.quote.findUniqueOrThrow({ where: { id: q2.id } })).status, "pending_approval");
      const ap = (await pendingOf("quote", q2.id))!;
      assert.match(ap.reason, /por debajo de la lista/);
      await assert.rejects(decideApproval(S, ap.id, true), /Solo|Gerencia/);
      await decideApproval(B, ap.id, true);
      assert.equal((await db.quote.findUniqueOrThrow({ where: { id: q2.id } })).status, "approved");
      ok("Cotización con precio especial: queda por aprobar, el vendedor no aprueba, Gerencia sí");
      // Convertida: el precio ya aprobado no vuelve a pedir aprobación
      const so = await salesOrderFromQuote(O, q2.id);
      assert.equal(so.status, "confirmed");
      ok("Al convertir una cotización aprobada, el precio pactado no pide otra aprobación");
      await saveSalesSettings(O, { maxDiscountPct: 15 });
      const q6 = await createQuote(S, { customerId: cust.id, globalDiscountPct: 12, lines: [line(widget, 1)] });
      assert.equal(q6.approvalReasons, null);
      await rejects(saveSalesSettings(O, { maxDiscountPct: 120 }), /0 a 100/, "El descuento máximo configurable va de 0 a 100 %");
      await saveSalesSettings(O, { maxDiscountPct: 10 });
      ok("El descuento máximo es configurable (15 % deja pasar un 12 %)");
    }

    // ── 4. Conversión: si el pedido falla, la cotización y la oportunidad no cambian (bug 1) ──
    {
      const opp = await db.opportunity.create({ data: { organizationId: org.id, title: "Proyecto grande", ownerId: seller.id } });
      const q = await createQuote(S, { customerId: cust.id, lines: [line(widget, 2)] });
      await db.quote.update({ where: { id: q.id }, data: { status: "approved", opportunityId: opp.id } });
      const whs = await db.warehouse.findMany({ where: { active: true }, select: { id: true } });
      await db.warehouse.updateMany({ where: { id: { in: whs.map((w) => w.id) } }, data: { active: false } });
      await assert.rejects(executeTransition(S, "quote", q.id, tr("approved", "converted")), /almac/i);
      await db.warehouse.updateMany({ where: { id: { in: whs.map((w) => w.id) } }, data: { active: true } });
      assert.equal((await db.quote.findUniqueOrThrow({ where: { id: q.id } })).status, "approved");
      assert.equal(await db.salesOrder.count({ where: { quoteId: q.id } }), 0);
      const o1 = await db.opportunity.findUniqueOrThrow({ where: { id: opp.id } });
      assert.notEqual(o1.status, "won");
      ok("Si no se puede crear el pedido, la cotización sigue aprobada y la oportunidad no se gana");
      await executeTransition(S, "quote", q.id, tr("approved", "converted"));
      assert.equal((await db.quote.findUniqueOrThrow({ where: { id: q.id } })).status, "converted");
      assert.equal(await db.salesOrder.count({ where: { quoteId: q.id } }), 1);
      assert.equal((await db.opportunity.findUniqueOrThrow({ where: { id: opp.id } })).status, "won");
      ok("Al reintentar: un pedido, cotización convertida y oportunidad ganada");
    }

    // ── 5. Regla A: cupo y mora con aprobación, también al convertir (bugs 2 y A) ──
    const tight = await db.customer.create({ data: { organizationId: org.id, name: "Cliente con cupo", creditLimit: 100_000, ownerId: seller.id } });
    {
      const r = await placeOrder(S, { customerId: tight.id, lines: [line(widget, 10)] }); // 119.000 > 100.000
      assert.equal(r.so.status, "to_approve");
      assert.match(r.reasons.join(), /Supera el cupo en \$\s?19\.000/);
      assert.equal(await db.transfer.count({ where: { sourceType: "sales_order", sourceId: r.so.id } }), 0, "no aparta ni entrega");
      await rejects(invoiceFromSalesOrder(O, r.so.id), /confirmados/, "Un pedido por aprobar no se factura");
      const ap = (await pendingOf("sales_order", r.so.id))!;
      assert.match(ap.reason, /Supera el cupo/);
      const cs = await creditStatus(O, tight.id);
      assert.equal(cs.pendingOrders, 119_000, "el pedido por aprobar cuenta en lo usado");
      await decideApproval(B, ap.id, true);
      const so = await db.salesOrder.findUniqueOrThrow({ where: { id: r.so.id } });
      assert.equal(so.status, "confirmed");
      assert.equal(await db.transfer.count({ where: { sourceType: "sales_order", sourceId: so.id } }), 1, "aprobado: genera la entrega");
      ok("Pedido directo que supera el cupo: por aprobar, sin entrega; aprobado por Gerencia → confirmado con entrega");
      // Rechazo → cancelado
      const r2 = await placeOrder(S, { customerId: tight.id, lines: [line(widget, 1)] });
      assert.equal(r2.so.status, "to_approve");
      await rejects(decideApproval(B, (await pendingOf("sales_order", r2.so.id))!.id, false), /por qué/, "Rechazar exige el motivo");
      await decideApproval(B, (await pendingOf("sales_order", r2.so.id))!.id, false, "Cliente sin cupo");
      assert.equal((await db.salesOrder.findUniqueOrThrow({ where: { id: r2.so.id } })).status, "canceled");
      ok("Pedido rechazado en la aprobación queda cancelado");
      // Mora: factura vencida
      const late = await db.customer.create({ data: { organizationId: org.id, name: "Cliente en mora", ownerId: seller.id } });
      await db.invoice.create({ data: { organizationId: org.id, number: "FV-MORA", customerId: late.id, total: 50_000, balance: 50_000, dueDate: new Date(Date.now() - 10 * 86_400_000) } });
      const q = await createQuote(S, { customerId: late.id, lines: [line(widget, 1)] });
      await db.quote.update({ where: { id: q.id }, data: { status: "approved" } });
      const so2 = await salesOrderFromQuote(S, q.id);
      assert.equal(so2.status, "to_approve");
      assert.match(so2.approvalReasons ?? "", /Tiene facturas vencidas por \$\s?50\.000/);
      ok("Cotización de un cliente en mora: el pedido convertido queda por aprobar con el motivo");
      await rejects(invoiceFromQuote(S, q.id), /pendiente de aprobación/, "Facturar desde la cotización espera la aprobación del pedido");
    }

    // ── 6. Regla A con concurrencia: dos pedidos a la vez no pasan el cupo los dos ──
    {
      const c = await db.customer.create({ data: { organizationId: org.id, name: "Cupo justo", creditLimit: 150_000 } });
      const rs = await Promise.all([1, 2, 3].map(() => placeOrder(S, { customerId: c.id, lines: [line(widget, 5)] }))); // 59.500 c/u
      const st = rs.map((r) => r.so.status).sort();
      assert.deepEqual(st, ["confirmed", "confirmed", "to_approve"], "solo caben dos de 59.500 en 150.000");
      ok("Tres confirmaciones simultáneas: dos caben en el cupo y la tercera queda por aprobar");
    }

    // ── 7. Monto que exige aprobación también en pedidos directos ──
    {
      const big = await db.customer.create({ data: { organizationId: org.id, name: "Gran cliente" } });
      const r = await placeOrder(S, { customerId: big.id, lines: [line(widget, 5_000)] }); // 59,5 M > 50 M
      assert.equal(r.so.status, "to_approve");
      assert.match(r.reasons[0], /Pedido directo por/);
      const r2 = await placeOrder(S, { customerId: big.id, lines: [line(widget, 5, { unitPrice: 9_000 })] });
      assert.equal(r2.so.status, "to_approve");
      assert.match(r2.reasons.join(), /por debajo de la lista/);
      ok("Pedido directo: el monto de la cotización y el precio mínimo también exigen aprobación");
    }

    // ── 8. Doble clic y reintento sin duplicar (bug 7) ──
    {
      const c = await db.customer.create({ data: { organizationId: org.id, name: "Doble clic" } });
      const key = "k_" + Math.random().toString(36).slice(2) + "abcdefghij";
      const [a, b] = await Promise.all([placeOrder(S, { customerId: c.id, clientKey: key, lines: [line(widget, 2)] }), placeOrder(S, { customerId: c.id, clientKey: key, lines: [line(widget, 2)] })]);
      assert.equal(a.so.id, b.so.id);
      assert.equal(await db.salesOrder.count({ where: { customerId: c.id } }), 1);
      ok("Dos envíos con la misma clave a la vez dan un solo pedido");
      // Simula un fallo después de guardar: sin entrega. El reintento con la misma clave completa la entrega
      await db.transfer.deleteMany({ where: { sourceType: "sales_order", sourceId: a.so.id } });
      const again = await placeOrder(S, { customerId: c.id, clientKey: key, lines: [line(widget, 2)] });
      assert.equal(again.so.id, a.so.id);
      assert.equal(again.existing, true);
      assert.equal(await db.transfer.count({ where: { sourceType: "sales_order", sourceId: a.so.id } }), 1);
      assert.equal(await db.salesOrder.count({ where: { customerId: c.id } }), 1);
      ok("Reintento tras un fallo: mismo pedido y la entrega se genera una vez");
      await rejects(placeOrder(S, { customerId: cust.id, clientKey: key, lines: [line(widget, 2)] }), /repetida/, "La misma clave con otro cliente se rechaza");
    }

    // ── 9. Factura desde la cotización: pedido primero, con líneas, sin duplicar (bug 6) ──
    {
      const q = await createQuote(S, { customerId: cust.id, lines: [line(service, 2), line(reduced, 1)] });
      await rejects(invoiceFromQuote(O, q.id), /aprobadas o convertidas/, "Una cotización en borrador no se factura");
      await db.quote.update({ where: { id: q.id }, data: { status: "approved" } });
      const [i1, i2] = await Promise.all([invoiceFromQuote(O, q.id), invoiceFromQuote(O, q.id)]);
      assert.equal(i1.id, i2.id);
      const inv = await db.invoice.findUniqueOrThrow({ where: { id: i1.id }, include: { lines: true } });
      assert.equal(inv.lines.length, 2, "la factura tiene sus líneas");
      assert.ok(inv.salesOrderId);
      assert.equal(n(inv.total), n(q.total));
      assert.equal(await db.invoice.count({ where: { quoteId: q.id } }), 1);
      ok("«Crear factura» en la cotización: crea el pedido y factura por líneas, una sola vez aunque se pida dos veces");
    }

    // ── 10. Vigencia por día de Bogotá (bug 8) ──
    {
      const q = await createQuote(S, { customerId: cust.id, validUntil: "2026-01-10", lines: [line(widget, 1)] });
      assert.equal(q.validUntil!.toISOString(), "2026-01-11T04:59:59.999Z", "fin del día en Bogotá");
      assert.equal(validDayKey(q.validUntil), "2026-01-10");
      assert.equal(isQuoteExpired(q.validUntil, Date.parse("2026-01-11T04:30:00Z")), false, "a las 11:30 p. m. de Bogotá sigue vigente");
      assert.equal(isQuoteExpired(q.validUntil, Date.parse("2026-01-11T05:00:00Z")), true);
      assert.equal(isQuoteExpired(new Date("2026-01-10T00:00:00Z"), Date.parse("2026-01-11T03:00:00Z")), false, "antiguas (medianoche UTC) vencen al final de su día");
      ok("La vigencia vence al terminar el día en Bogotá (también las antiguas)");
      const today = bogotaKey();
      const qt = await createQuote(S, { customerId: cust.id, validUntil: today, lines: [line(widget, 1)] });
      await db.quote.update({ where: { id: qt.id }, data: { status: "sent" } });
      const legacyToday = await createQuote(S, { customerId: cust.id, lines: [line(widget, 1)] });
      await db.quote.update({ where: { id: legacyToday.id }, data: { validUntil: new Date(`${today}T00:00:00.000Z`) } });
      const expiredIds = (await db.quote.findMany({ where: { validUntil: expiredWhere(), customerId: cust.id }, select: { id: true } })).map((x) => x.id);
      assert.ok(expiredIds.includes(q.id) && !expiredIds.includes(qt.id) && !expiredIds.includes(legacyToday.id));
      ok("El filtro «vencidas» no incluye las que vencen hoy (nuevas ni antiguas)");
      const tok = (await shareQuote(O, qt.id, "http://x", "link")).url.split("/f/q/")[1];
      await acceptQuote(tok, { name: "Ana Pérez", signature: SIG, accept: true });
      ok("El cliente puede aceptar en línea el último día de vigencia");
    }

    // ── 11. Pedido con productos repetidos: cada línea del pedido sale de su línea de la cotización (bug 9) ──
    {
      const q = await createQuote(S, { customerId: cust.id, lines: [line(widget, 1), { kind: "SECTION", description: "Fase 2", quantity: 0, unitPrice: 0 }, line(widget, 4, { discountPct: 5 })] });
      await db.quote.update({ where: { id: q.id }, data: { status: "approved" } });
      const so = await salesOrderFromQuote(O, q.id);
      const ql = await db.quoteLine.findMany({ where: { quoteId: q.id }, orderBy: { position: "asc" } });
      const sl = await db.salesOrderLine.findMany({ where: { salesOrderId: so.id }, orderBy: { position: "asc" } });
      assert.deepEqual(sl.map((l) => [l.position, n(l.quantity), n(l.total)]), ql.map((l) => [l.position, n(l.quantity), n(l.total)]));
      ok("Las líneas del pedido conservan la posición de la cotización (el detalle las cruza por línea, no por producto)");
    }

    // ── 12. Listas de precios con vigencia y lista por defecto ──
    {
      const def = await db.pricelist.create({ data: { organizationId: org.id, name: "General", isDefault: true, items: { create: [{ productId: widget.id, fixedPrice: 9_800 }] } } });
      const old = await db.pricelist.create({ data: { organizationId: org.id, name: "Promo vencida", validTo: new Date(Date.now() - 86_400_000), items: { create: [{ productId: widget.id, fixedPrice: 7_000 }] } } });
      const future = await db.pricelist.create({ data: { organizationId: org.id, name: "Promo futura", validFrom: new Date(Date.now() + 86_400_000), items: { create: [{ productId: widget.id, fixedPrice: 6_500 }] } } });
      assert.equal(await priceFor(O, old.id, widget.id, 1), 9_800, "vencida → lista por defecto");
      assert.equal(await priceFor(O, future.id, widget.id, 1), 9_800, "aún no vigente → lista por defecto");
      assert.equal(await priceFor(O, null, widget.id, 1), 9_800, "sin lista → la por defecto");
      await db.pricelist.update({ where: { id: def.id }, data: { validTo: new Date(Date.now() - 1000) } });
      assert.equal(await priceFor(O, old.id, widget.id, 1), 10_000, "sin listas vigentes → precio del producto");
      await db.pricelist.update({ where: { id: def.id }, data: { isDefault: false, validTo: null } });
      ok("Listas de precios: fuera de vigencia rige la lista por defecto y, si no, el precio del producto");
    }

    // ── 13. Permisos de configuración de Ventas (bug 4) ──
    {
      const perms = (k: string) => BASE_ROLES.find((r) => r.key === k)!.permissions;
      assert.equal(hasPermission(perms("ADMIN"), "sales.settings"), true);
      assert.equal(hasPermission(perms("MANAGEMENT"), "sales.settings"), true);
      assert.equal(hasPermission(perms("SALES"), "sales.settings"), false);
      assert.equal(hasPermission(roles.MANAGEMENT.permissions, "sales.settings"), true, "los roles ya creados (sales.*) lo heredan");
      ok("sales.settings: Administrador y Gerencia sí (por sales.*), el vendedor no");
    }

    // ── 14. Campos nuevos: OC del cliente, entrega, comisión pasan de la cotización al pedido ──
    {
      const q = await createQuote(S, { customerId: cust.id, customerPoRef: "OC-778", deliveryPlace: "Bodega Funza", deliveryTime: "8 días hábiles", commissionPct: 3, lines: [line(widget, 1)] });
      await db.quote.update({ where: { id: q.id }, data: { status: "approved" } });
      const so = await salesOrderFromQuote(O, q.id);
      assert.deepEqual([so.customerPoRef, so.deliveryPlace, so.deliveryTime, n(so.commissionPct)], ["OC-778", "Bodega Funza", "8 días hábiles", 3]);
      ok("OC del cliente, lugar y tiempo de entrega y comisión pasan al pedido");
    }

    console.log(`\nOK: test-commercial-sales (${count} comprobaciones)`);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
