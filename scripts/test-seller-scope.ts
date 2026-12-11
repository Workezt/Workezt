import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import type { ApiContext } from "@/lib/core/api-auth";
import { hasPermission, isRestricted } from "@/lib/core/permissions";
import { createWarehouse } from "@/lib/apps/stock";
import { ensureBaseRoles } from "@/lib/templates/apply";
import { canSeeInvoice, canSeeTransfer, invoiceScope, paymentScope, transferScope, ValidationError, visibleInvoice, visibleTransfer } from "@/lib/apps/crm";
import { agingReport } from "@/lib/apps/aging";
import { runRadar } from "@/lib/radar/engine";
import { visibleInsightWhere } from "@/lib/radar/visibility";
import { TOOLS } from "@/lib/intelligence/tools";
import { METRICS } from "@/lib/analytics/metrics";
import { BOARDS, makeRange } from "@/lib/analytics/boards";
import { canReadResourceRow, RESOURCES } from "@/lib/core/api-v1";

/**
 * Vendedor limitado (scope:own:sales): en facturación, cartera, pagos, Radar, traslados, tableros, Ask y API
 * solo ve los documentos de sus clientes (a su nombre o sin responsable) o de sus pedidos. El admin ve todo.
 */
const SLUG = `test-seller-scope-${Date.now().toString(36)}`;
const MODULES = ["sales", "crm", "products", "inventory", "invoicing", "radar", "intelligence"];
const SELLER = ["sales.*", "crm.*", "invoicing.read", "invoicing.write", "inventory.read", "inventory.write", "radar.read", "scope:own:sales"];
const DAY = 86400000;

type U = { id: string; name: string; email: string };
function orgCtx(orgId: string, user: U, permissions: string[]): OrgContext {
  const mods = new Set(MODULES);
  return {
    orgId, db: tenantDb(orgId), actorId: user.id, user: { ...user, isPlatformAdmin: false },
    org: { id: orgId, slug: SLUG, name: "Prueba alcance", status: "ACTIVE", currency: "COP", industry: null, branding: {}, settings: {}, onboardingStep: 0, templateKey: null },
    role: { id: "r", key: "X", name: "X" }, permissions, modules: mods, flags: new Set(), memberships: [],
    can: (p) => hasPermission(permissions, p), hasModule: (k) => k === "core" || mods.has(k), restricted: (k) => isRestricted(permissions, k),
  };
}

const sorted = (xs: string[]) => [...xs].sort();
async function rejects(p: Promise<unknown>, label: string) {
  await assert.rejects(p, (e) => e instanceof ValidationError, label);
}

async function main() {
  const emails = ["admin", "vendedor1", "vendedor2"].map((u) => `${u}@${SLUG}.local`);
  let orgId: string | null = null;
  try {
    const o = await prisma.organization.create({ data: { slug: SLUG, name: SLUG, status: "ACTIVE" } });
    orgId = o.id;
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
    await ensureBaseRoles(base);
    for (const m of MODULES) await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: m, enabled: true } });
    const role = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const users: U[] = [];
    for (const email of emails) {
      const u = await prisma.user.create({ data: { email, name: email.split("@")[0], passwordHash: "x" } });
      await base.db.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
      users.push({ id: u.id, name: u.name, email: u.email });
    }
    const [admin, v1, v2] = users;
    const A = orgCtx(o.id, admin, ["*"]), V1 = orgCtx(o.id, v1, SELLER), V2 = orgCtx(o.id, v2, SELLER);
    const db = base.db;
    const wh = await createWarehouse({ ...base, actorId: admin.id }, { code: "WH", name: "Principal" });
    const delivery = await db.operationType.findFirstOrThrow({ where: { warehouseId: wh.id, kind: "DELIVERY" } });
    const internal = await db.operationType.findFirstOrThrow({ where: { warehouseId: wh.id, kind: { not: "DELIVERY" } } });

    // Clientes: c1 de v1, c2 de v2, c3 de v2 (pero v1 le vendió el pedido so3), c0 sin responsable
    const cust = (name: string, ownerId: string | null) => db.customer.create({ data: { organizationId: o.id, name, ownerId } });
    const [c1, c2, c3, c0] = await Promise.all([cust("Cliente Uno", v1.id), cust("Cliente Dos", v2.id), cust("Cliente Tres", v2.id), cust("Cliente Libre", null)]);
    const order = (number: string, customerId: string, ownerId: string) => db.salesOrder.create({ data: { organizationId: o.id, number, customerId, warehouseId: wh.id, ownerId, subtotal: 100, total: 100 } });
    const [so1, so2, so3] = await Promise.all([order("PV-1", c1.id, v1.id), order("PV-2", c2.id, v2.id), order("PV-3", c3.id, v1.id)]);
    const due = new Date(Date.now() - 10 * DAY);
    const inv = (number: string, customerId: string, balance: number, extra: Record<string, unknown> = {}) =>
      db.invoice.create({ data: { organizationId: o.id, number, customerId, total: balance, balance, dueDate: due, status: "issued", ...extra } });
    const i1 = await inv("FV-1", c1.id, 1000, { salesOrderId: so1.id });
    const i2 = await inv("FV-2", c2.id, 2000, { salesOrderId: so2.id });
    const i3 = await inv("FV-3", c3.id, 4000, { salesOrderId: so3.id });
    await inv("FV-0", c0.id, 8000);
    await inv("NC-2", c2.id, 0, { type: "OUT_REFUND", refundOfId: i2.id, status: "paid" });
    await inv("NC-3", c3.id, 0, { type: "OUT_REFUND", refundOfId: i3.id, status: "paid" });
    const pay = (number: string, direction: string, invoiceId: string | null) => db.payment.create({ data: { organizationId: o.id, number, direction, journalId: "j", invoiceId, partnerName: "x", amount: 10 } });
    const [p1, p2, pOut] = await Promise.all([pay("P-1", "INBOUND", i1.id), pay("P-2", "INBOUND", i2.id), pay("P-3", "OUTBOUND", null)]);
    const tr = (number: string, op: { id: string; defaultSrcId: string | null; defaultDestId: string | null }, sourceType: string | null, sourceId: string | null) =>
      db.transfer.create({ data: { organizationId: o.id, number, operationTypeId: op.id, srcLocationId: op.defaultSrcId!, destLocationId: op.defaultDestId!, sourceType, sourceId, status: "ready" } });
    const t1 = await tr("ENT-1", delivery, "sales_order", so1.id);
    const t2 = await tr("ENT-2", delivery, "sales_order", so2.id);
    const t3 = await tr("ENT-3", delivery, "sales_order", so3.id);
    const tInt = await tr("INT-1", internal, null, null);
    const tRev = await tr("DEV-2", internal, "reversal", t2.id);

    // 1. Lista de facturas
    const seeInvoices = async (c: OrgContext) => sorted((await db.invoice.findMany({ where: await invoiceScope(c), select: { number: true } })).map((i) => i.number));
    assert.deepEqual(await seeInvoices(A), sorted(["FV-1", "FV-2", "FV-3", "FV-0", "NC-2", "NC-3"]));
    assert.deepEqual(await seeInvoices(V1), sorted(["FV-1", "FV-3", "FV-0", "NC-3"]), "v1: sus clientes, el libre y lo de su pedido PV-3 (y su nota)");
    assert.deepEqual(await seeInvoices(V2), sorted(["FV-2", "FV-3", "FV-0", "NC-2", "NC-3"]), "v2: sus clientes (incluido c3) y el libre");
    console.log("1. Lista de facturas filtrada por vendedor");

    // 2. Cartera por edades: filas y totales
    const aging = async (c: OrgContext) => { const r = await agingReport(c, "customers"); return { total: r.totals.total, rows: sorted(r.rows.map((x) => x.name)) }; };
    assert.deepEqual(await aging(A), { total: 15000, rows: sorted(["Cliente Uno", "Cliente Dos", "Cliente Tres", "Cliente Libre"]) });
    assert.deepEqual(await aging(V1), { total: 13000, rows: sorted(["Cliente Uno", "Cliente Tres", "Cliente Libre"]) });
    assert.deepEqual(await aging(V2), { total: 14000, rows: sorted(["Cliente Dos", "Cliente Tres", "Cliente Libre"]) });
    assert.equal((await agingReport(base, "customers")).totals.total, 15000, "sin usuario (cron) no filtra");
    console.log("2. Cartera por edades con totales del vendedor");

    // 3. Pagos
    const seePays = async (c: OrgContext) => sorted((await db.payment.findMany({ where: await paymentScope(c), select: { number: true } })).map((p) => p.number));
    assert.deepEqual(await seePays(A), sorted([p1.number, p2.number, pOut.number]));
    assert.deepEqual(await seePays(V1), [p1.number]);
    assert.deepEqual(await seePays(V2), [p2.number]);
    console.log("3. Pagos: solo cobros de sus facturas");

    // 4. Detalle / impresión y acciones (cobrar, nota crédito, DIAN…): «no encontrada»
    assert.equal(await canSeeInvoice(V1, i2.id), false);
    assert.equal(await canSeeInvoice(V1, i3.id), true);
    assert.equal(await canSeeInvoice(A, i2.id), true);
    await rejects(visibleInvoice(V1, i2.id), "v1 no cobra FV-2");
    await rejects(visibleInvoice(V2, i1.id), "v2 no cobra FV-1");
    await rejects(visibleInvoice(V1, ""), "sin id");
    await visibleInvoice(V1, i1.id);
    await visibleInvoice(A, i1.id);
    const canReverse = async (c: OrgContext, id: string) => !!(await db.payment.findFirst({ where: { AND: [{ id }, await paymentScope(c)] } }));
    assert.equal(await canReverse(V1, p2.id), false);
    assert.equal(await canReverse(V1, p1.id), true);
    console.log("4. Detalle y acciones rechazadas en facturas ajenas");

    // 5. Traslados y entregas
    const seeTransfers = async (c: OrgContext) => sorted((await db.transfer.findMany({ where: await transferScope(c), select: { number: true } })).map((t) => t.number));
    assert.deepEqual(await seeTransfers(A), sorted(["ENT-1", "ENT-2", "ENT-3", "INT-1", "DEV-2"]));
    assert.deepEqual(await seeTransfers(V1), sorted(["ENT-1", "ENT-3", "INT-1"]), "v1 no ve la entrega de PV-2 ni su devolución");
    assert.deepEqual(await seeTransfers(V2), sorted(["ENT-2", "ENT-3", "INT-1", "DEV-2"]));
    assert.equal(await canSeeTransfer(V1, t2.id), false);
    assert.equal(await canSeeTransfer(V1, tRev.id), false);
    assert.equal(await canSeeTransfer(V1, tInt.id), true);
    await rejects(visibleTransfer(V1, t2.id), "v1 no valida la entrega de PV-2");
    await visibleTransfer(V1, t1.id);
    await visibleTransfer(A, t2.id);
    void t3;
    console.log("5. Traslados: entregas ajenas ocultas, internos visibles");

    // 6. Radar: alertas de facturas vencidas
    await runRadar({ ...base, actorId: null });
    const seeAlerts = async (c: OrgContext) => sorted((await db.insight.findMany({ where: { AND: [await visibleInsightWhere(c), { entityType: "invoice" }] }, select: { title: true } })).map((i) => i.title.split(" ")[1]));
    assert.deepEqual(await seeAlerts(A), sorted(["FV-1", "FV-2", "FV-3", "FV-0"]));
    assert.deepEqual(await seeAlerts(V1), sorted(["FV-1", "FV-3", "FV-0"]));
    assert.deepEqual(await seeAlerts(V2), sorted(["FV-2", "FV-3", "FV-0"]));
    console.log("6. Radar: facturas vencidas solo de sus clientes");

    // 7. Ask, KPI y tableros
    const overdue = TOOLS.find((t) => t.key === "overdue_receivables")!;
    assert.match((await overdue.run(V1)).answer, /en 3 factura/);
    assert.match((await overdue.run(A)).answer, /en 4 factura/);
    const metric = METRICS.find((m) => m.key === "overdue_receivables")!;
    assert.equal(await metric.compute(V2), 14000);
    assert.equal(await metric.compute(A), 15000);
    const board = BOARDS.find((b) => b.key === "receivables")!;
    const kpi = async (c: OrgContext) => (await board.compute(c, makeRange("month"))).kpis[0].value;
    assert.equal(await kpi(V1), 13000);
    assert.equal(await kpi(A), 15000);
    console.log("7. Ask, indicadores y tableros con la misma regla");

    // 8. API v1: facturas
    const api = (u: U, permissions: string[]) => ({ orgId: o.id, db, actorId: u.id, permissions, modules: new Set(MODULES), via: "session" }) as unknown as ApiContext;
    assert.equal(await canReadResourceRow(api(v1, SELLER), RESOURCES.invoices, { id: i2.id }), false);
    assert.equal(await canReadResourceRow(api(v1, SELLER), RESOURCES.invoices, { id: i1.id }), true);
    assert.equal(await canReadResourceRow(api(v1, SELLER), RESOURCES.customers, { id: c2.id }), false);
    assert.equal(await canReadResourceRow(api(admin, ["*"]), RESOURCES.invoices, { id: i2.id }), true);
    console.log("8. API v1: factura y cliente ajenos «no encontrados»");

    console.log("\nOK test-seller-scope");
  } finally {
    if (orgId) {
      await prisma.auditLog.deleteMany({ where: { organizationId: orgId } }).catch(() => {});
      await prisma.organization.delete({ where: { id: orgId } }).catch((e) => console.error("limpieza", e));
    }
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
