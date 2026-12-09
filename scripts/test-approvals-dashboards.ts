import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hasPermission, isRestricted, membershipPermissions, type Restriction } from "@/lib/core/permissions";
import { canOpenDocument, decideApproval, requestApproval } from "@/lib/core/approvals";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { getEntity } from "@/lib/core/entities";
import { applyTemplate, ensureBaseRoles } from "@/lib/templates/apply";
import { availableBoards, colombiaDayStart, makeRange } from "@/lib/analytics/boards";
import { metricValues, startOfMonth } from "@/lib/analytics/metrics";
import { createProduct } from "@/lib/apps/inventory";
import { createPurchaseOrder } from "@/lib/apps/purchasing";
import { createQuote } from "@/lib/apps/sales";

/** Aprobaciones, tableros y Analytics: permisos, alcance por vendedor, costos ocultos y fechas de Colombia. */
const SLUG = "test-appr-dash", DAY = 86_400_000, HOUR = 3_600_000;
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => { assert.match(e.message, re); return true; });

async function main() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Aprobaciones y tableros", status: "ACTIVE" } });
  const sys: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
  const db = sys.db;
  const emails: string[] = [];
  try {
    await ensureBaseRoles(sys);
    const join = async (key: string, name: string, perms?: string[]): Promise<OrgContext> => {
      const role = perms ? await db.role.create({ data: { organizationId: o.id, key, name, permissions: perms } }) : await db.role.findFirstOrThrow({ where: { key } });
      const email = `${SLUG}-${name.toLowerCase()}@x.co`; emails.push(email);
      const user = await prisma.user.upsert({ where: { email }, update: {}, create: { email, name, passwordHash: "x" } });
      const m = await prisma.membership.create({ data: { organizationId: o.id, userId: user.id, roleId: role.id }, include: { role: true } });
      const permissions = membershipPermissions(m);
      return { ...sys, actorId: user.id, user: { ...user, isPlatformAdmin: false }, org: o, role: { id: role.id, key, name: role.name }, permissions,
        can: (p: string) => hasPermission(permissions, p), restricted: (k: Restriction) => isRestricted(permissions, k), hasModule: () => true } as unknown as OrgContext;
    };
    const owner = await join("OWNER", "Duena");
    await applyTemplate(owner, "manufacturing");
    const boss = await join("MANAGEMENT", "Gerente"), buyer = await join("INVENTORY", "Comprador");
    // Puede decidir todas pero no ve compras; y un rol aprobador sin acceso al documento
    const blind = await join("CIEGO", "Ciego", ["approvals.read", "approvals.write", "approvals.override", "dashboard.read"]);
    const auditor = await join("AUDITOR", "Auditor", ["approvals.read", "approvals.write"]);
    // Vendedor limitado: solo lo suyo y sin costos, pero con tableros de compras, facturación y contabilidad
    const limited = await join("LIMITADO", "Limitado", ["dashboard.read", "analytics.read", "crm.*", "sales.quotes.read", "sales.quotes.write", "purchasing.read", "invoicing.read", "accounting.read", "approvals.read", "approvals.write", "scope:own:sales", "deny:costs"]);
    const other = await join("SALES", "Otro");

    const go = async (ctx: OrgContext, type: string, id: string, from: string, to: string) => executeTransition(ctx, type, id, (await getWorkflow(db, type))!.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id);
    const wh = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });
    const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Proveedor" } });
    const item = await createProduct(owner, { sku: "EQ", name: "Equipo", cost: 600, price: 1000, stock: 100 });
    const bigPo = async (ctx: OrgContext) => {
      const po = await createPurchaseOrder(ctx, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: item.id, description: "Equipo", quantity: 10000, unitPrice: 600, taxRate: 0 }] });
      await go(ctx, "purchase_order", po.id, "draft", "purchase");
      return { id: po.id, approval: await db.approval.findFirstOrThrow({ where: { entityId: po.id, status: "PENDING" } }) };
    };
    const status = async (id: string) => (await db.purchaseOrder.findUniqueOrThrow({ where: { id } })).status;

    // 1. Quien no puede abrir el documento no lo decide, aunque pueda decidir todas
    const a = await bigPo(buyer);
    assert.equal(canOpenDocument(blind, "purchase_order"), false);
    await fails(decideApproval(blind, a.approval.id, true), /No tienes acceso/);
    assert.equal((await db.approval.findUniqueOrThrow({ where: { id: a.approval.id } })).status, "PENDING");
    console.log("1. sin permiso de compras no decide una orden de compra: ok");

    // 2. Doble clic del mismo aprobador: una sola decisión; aprobar aplica el estado
    const twice = await Promise.allSettled([decideApproval(boss, a.approval.id, true), decideApproval(boss, a.approval.id, true)]);
    assert.equal(twice.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(await status(a.id), "purchase");
    assert.equal(await db.notification.count({ where: { userId: buyer.user.id, title: "Solicitud aprobada", link: getEntity("purchase_order").path(a.id) } }), 1);
    console.log("2. doble clic decide una vez, aprueba y avisa a quien pidió con enlace al documento: ok");

    // 3. Rechazar regresa el documento a su estado anterior
    const b = await bigPo(buyer);
    await decideApproval(boss, b.approval.id, false, "Muy caro");
    assert.equal(await status(b.id), "draft");
    console.log("3. rechazar regresa la orden a borrador: ok");

    // 4. Documento que cambió de estado por otra vía: la aprobación queda anulada y no se aplica
    const c = await bigPo(buyer);
    await getEntity("purchase_order").setStatus!(db, c.id, "draft");
    await fails(decideApproval(boss, c.approval.id, true), /cambió de estado/);
    assert.equal((await db.approval.findUniqueOrThrow({ where: { id: c.approval.id } })).status, "CANCELED");
    assert.equal(await status(c.id), "draft");
    console.log("4. documento movido por fuera del flujo: aprobación obsoleta anulada: ok");

    // 5. El aviso de aprobación solo le llega a quien puede abrir el documento
    await requestApproval(buyer, { entityType: "purchase_order", entityId: c.id, requiredRoleKey: "AUDITOR", reason: "Revisión" });
    assert.equal(await db.notification.count({ where: { userId: auditor.user.id, title: "Aprobación requerida" } }), 0);
    assert.ok(await db.notification.count({ where: { userId: owner.user.id, title: "Aprobación requerida", body: "Revisión" } }));
    console.log("5. aviso solo a aprobadores que pueden abrir el documento: ok");

    // 6. Cotización de otro vendedor: el vendedor limitado no la ve ni la decide
    const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente" } });
    const q = await createQuote(other, { customerId: cust.id, taxRate: 0, lines: [{ productId: item.id, description: "Equipo", quantity: 2, unitPrice: 1000 }] });
    await db.quote.update({ where: { id: q.id }, data: { ownerId: other.user.id } });
    const qa = await requestApproval(other, { entityType: "quote", entityId: q.id, requiredRoleKey: "LIMITADO", reason: "Descuento" });
    assert.equal(canOpenDocument(limited, "quote", { ownerId: other.user.id }), false);
    await fails(decideApproval(limited, qa.id, true), /No tienes acceso/);
    console.log("6. vendedor limitado no decide cotizaciones ajenas: ok");

    // 7. Tableros: oportunidades y pipeline solo del vendedor; sin costos para quien no debe
    await db.opportunity.createMany({ data: [
      { organizationId: o.id, title: "Mía", amount: 100, ownerId: limited.user.id },
      { organizationId: o.id, title: "Ajena", amount: 9000, ownerId: other.user.id },
    ] });
    const board = async (ctx: OrgContext, key: string, period = "30") => { const x = availableBoards(ctx).find((y) => y.key === key); assert.ok(x, key); return x.compute(ctx, makeRange(period)); };
    const kpi = (d: { kpis: { label: string; value: number }[] }, label: string) => d.kpis.find((k) => k.label === label)?.value;
    const crm = await board(limited, "crm");
    assert.equal(kpi(crm, "Pipeline abierto"), 100);
    assert.ok(!JSON.stringify(crm).includes("Ajena"));
    assert.equal(kpi(await board(owner, "crm"), "Pipeline abierto"), 9100);
    assert.equal((await metricValues(limited, ["pipeline_value"]))[0].value, 100);
    const buy = await board(limited, "purchasing");
    assert.ok(buy.kpis.every((k) => k.format !== "money"), "compras sin valores");
    assert.equal(buy.chart?.format, "number");
    assert.ok(buy.tables.every((t) => t.format === "number"));
    assert.equal(kpi(buy, "Unidades por recibir"), 10000);
    assert.ok(kpi(await board(owner, "purchasing"), "Por recibir")! > 0);
    const acc = await board(limited, "accounting");
    assert.equal(kpi(acc, "Resultado"), undefined);
    assert.equal(kpi(acc, "Costos y gastos"), undefined);
    assert.deepEqual((await metricValues(limited, ["purchases_pending", "payables"])).map((m) => m.key), []);
    assert.deepEqual((await metricValues(owner, ["purchases_pending", "payables"])).map((m) => m.key), ["purchases_pending", "payables"]);
    console.log("7. CRM solo lo suyo; compras, contabilidad e indicadores sin costos con «Ocultar costos»: ok");

    // 8. Indicadores mal configurados no tumban nada; tableros sin el módulo no aparecen
    assert.deepEqual(await metricValues(owner, ["no-existe", "quotes_open", "quotes_open"]).then((x) => x.map((m) => m.key)), ["quotes_open"]);
    assert.deepEqual(availableBoards(blind).map((x) => x.key), []);
    console.log("8. métricas desconocidas o repetidas se ignoran; sin módulo no hay tableros: ok");

    // 9. Fechas en hora de Colombia, aunque el servidor esté en UTC
    const night = new Date("2026-12-08T01:30:00.000Z"); // 7 dic, 8:30 p. m. en Colombia
    assert.equal(colombiaDayStart(night).toISOString(), "2026-12-07T05:00:00.000Z");
    const r = makeRange("30", 0, night);
    assert.equal(r.to.toISOString(), "2026-12-08T05:00:00.000Z");
    assert.ok(night >= r.from && night < r.to, "una venta de la noche cuenta hoy");
    assert.equal(startOfMonth(new Date("2026-12-01T03:00:00.000Z")).toISOString(), "2026-11-01T05:00:00.000Z"); // 30 nov, 10 p. m.
    assert.equal(startOfMonth(new Date("2026-12-01T06:00:00.000Z")).toISOString(), "2026-12-01T05:00:00.000Z");
    // Un pedido del último día del mes a las 10 p. m. cae en ese mes, no en el siguiente
    const q2 = await createQuote(owner, { customerId: cust.id, taxRate: 0, lines: [{ productId: item.id, description: "Equipo", quantity: 1, unitPrice: 1000 }] });
    for (const [x, y] of [["draft", "sent"], ["sent", "approved"], ["approved", "converted"]]) await go(owner, "quote", q2.id, x, y);
    const so = await db.salesOrder.findFirstOrThrow({ where: { quoteId: q2.id } });
    const lastMonthNight = new Date(startOfMonth().getTime() - 2 * HOUR);
    await db.salesOrder.update({ where: { id: so.id }, data: { createdAt: lastMonthNight } });
    const sales = await board(owner, "sales", "365");
    const vals = sales.chart!.series[0].values;
    assert.equal(vals[vals.length - 1], 0, "el mes actual no incluye la venta del mes pasado");
    assert.equal(vals[vals.length - 2], Number(so.total));
    // Un cobro con fecha de calendario (medianoche UTC) del primer día del periodo sí cuenta
    const r30 = makeRange("30");
    const firstDay = new Date(`${r30.from.toLocaleDateString("en-CA", { timeZone: "America/Bogota" })}T00:00:00.000Z`);
    await db.payment.create({ data: { organizationId: o.id, number: "PAY-T1", direction: "INBOUND", journalId: "x", partnerName: "Cliente", amount: 777, date: firstDay } });
    await db.payment.create({ data: { organizationId: o.id, number: "PAY-T2", direction: "INBOUND", journalId: "x", partnerName: "Cliente", amount: 5, date: new Date(firstDay.getTime() - DAY) } });
    assert.equal(kpi(await board(owner, "invoicing"), "Cobrado"), 777);
    console.log("9. periodos, meses y fechas de calendario en hora de Colombia: ok");

    console.log("Aprobaciones y tableros: todos los escenarios pasaron");
  } finally {
    await prisma.organization.deleteMany({ where: { slug: SLUG } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
