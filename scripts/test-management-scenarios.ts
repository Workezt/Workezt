import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hasPermission, isRestricted, membershipPermissions, type Restriction } from "@/lib/core/permissions";
import { decideApproval, requestApproval } from "@/lib/core/approvals";
import { applyStatus, executeTransition, getWorkflow } from "@/lib/core/workflow";
import { applyTemplate, ensureBaseRoles } from "@/lib/templates/apply";
import { availableBoards, makeRange } from "@/lib/analytics/boards";
import { metricValues } from "@/lib/analytics/metrics";
import { createProduct } from "@/lib/apps/inventory";
import { creditNote, invoiceFromSalesOrder } from "@/lib/apps/invoicing";
import { createPurchaseOrder } from "@/lib/apps/purchasing";
import { createQuote } from "@/lib/apps/sales";
import { validateTransfer } from "@/lib/apps/stock";
import { ask } from "@/lib/intelligence/tools";
import { closedStatus, lastScan, refreshRadar, runRadar } from "@/lib/radar/engine";
import { visibleInsightWhere } from "@/lib/radar/visibility";

/** Gerencia: aprobaciones, Radar, tableros, Analytics y Ask con lo que pasa en una empresa con varios roles. */
const SLUG = "test-ger", DAY = 86_400_000;
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error & { errors?: object }) => { assert.match(`${e.message} ${JSON.stringify(e.errors ?? "")}`, re); return true; });

async function main() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Gerencia de prueba", status: "ACTIVE" } });
  const sys: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
  const db = sys.db;
  await ensureBaseRoles(sys);
  const join = async (key: string, name: string): Promise<OrgContext> => {
    const role = await db.role.findFirstOrThrow({ where: { key } });
    const user = await prisma.user.upsert({ where: { email: `test-ger-${name}@x.co` }, update: {}, create: { email: `test-ger-${name}@x.co`, name, passwordHash: "x" } });
    const m = await prisma.membership.create({ data: { organizationId: o.id, userId: user.id, roleId: role.id }, include: { role: true } });
    const permissions = membershipPermissions(m);
    return { ...sys, actorId: user.id, user: { ...user, isPlatformAdmin: false }, org: o, role: { id: role.id, key, name: role.name }, permissions,
      can: (p: string) => hasPermission(permissions, p), restricted: (k: Restriction) => isRestricted(permissions, k), hasModule: () => true } as unknown as OrgContext;
  };
  const owner = await join("OWNER", "duena");
  await applyTemplate(owner, "manufacturing");
  const go = async (ctx: OrgContext, type: string, id: string, from: string, to: string) => executeTransition(ctx, type, id, (await getWorkflow(db, type))!.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id);
  const wh = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });
  const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Proveedor" } });
  const item = await createProduct(owner, { sku: "EQ", name: "Equipo", cost: 600, price: 1000, stock: 100 });
  const service = await createProduct(owner, { sku: "SV", name: "Asesoría", kind: "SERVICE", price: 100 });
  const bigPo = async (ctx: OrgContext) => {
    const po = await createPurchaseOrder(ctx, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: item.id, description: "Equipo", quantity: 10000, unitPrice: 600, taxRate: 0 }] });
    await go(ctx, "purchase_order", po.id, "draft", "purchase");
    return { id: po.id, approval: await db.approval.findFirstOrThrow({ where: { entityId: po.id, status: "PENDING" } }) };
  };
  const status = async (id: string) => (await db.purchaseOrder.findUniqueOrThrow({ where: { id } })).status;

  // 1. Empresa con una sola persona: se le avisa y puede decidir
  const solo = await bigPo(owner);
  assert.equal(await db.notification.count({ where: { userId: owner.user.id, title: "Aprobación requerida" } }), 1);
  await decideApproval(owner, solo.approval.id, true);
  assert.equal(await status(solo.id), "purchase");
  console.log("1. empresa de una sola persona: recibe el aviso y aprueba: ok");

  // 2. Con varios roles
  const sales = await db.role.findFirstOrThrow({ where: { key: "SALES" } });
  await db.role.update({ where: { id: sales.id }, data: { permissions: [...sales.permissions, "scope:own:sales"] } }); // opción "solo sus ventas"
  const boss = await join("MANAGEMENT", "gerente"), buyer = await join("INVENTORY", "comprador"), seller = await join("SALES", "vendedor"), seller2 = await join("SALES", "vendedor2");
  const a = await bigPo(buyer);
  assert.equal(await db.notification.count({ where: { userId: boss.user.id, title: "Aprobación requerida" } }), 1);
  await fails(decideApproval(buyer, a.approval.id, true), /Solo Gerencia/);
  await fails(decideApproval(boss, a.approval.id, false, "  "), /por qué/);
  await decideApproval(boss, a.approval.id, false, "Muy caro");
  assert.equal(await status(a.id), "draft");
  assert.match((await db.notification.findFirstOrThrow({ where: { userId: buyer.user.id, title: "Solicitud rechazada" } })).body ?? "", /Muy caro/);
  await fails(decideApproval(boss, a.approval.id, true), /ya decidió/);
  const b = await bigPo(buyer);
  const race = await Promise.allSettled([decideApproval(boss, b.approval.id, true), decideApproval(owner, b.approval.id, false, "No")]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  const mine = await requestApproval(boss, { entityType: "purchase_order", entityId: solo.id, requiredRoleKey: "MANAGEMENT", reason: "Propia" });
  await fails(decideApproval(boss, mine.id, true), /otra persona/);
  await decideApproval(owner, mine.id, true);
  const gone = await requestApproval(buyer, { entityType: "purchase_order", entityId: "no-existe", requiredRoleKey: "MANAGEMENT", reason: "Borrada" });
  await fails(decideApproval(boss, gone.id, true), /ya no existe/);
  assert.equal((await db.approval.findUniqueOrThrow({ where: { id: gone.id } })).status, "CANCELED");
  const c = await bigPo(buyer);
  await applyStatus(buyer, "purchase_order", c.id, "canceled", "prueba");
  await fails(decideApproval(boss, c.approval.id, true), /ya decidió|cambió/);
  console.log("2. aprobaciones: rechazo con motivo, dos personas a la vez, solicitud propia, documento borrado o cancelado: ok");

  // 3. Ventas, notas crédito y alcance por rol
  const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente | Uno" } });
  const sell = async (ctx: OrgContext, quantity: number) => {
    const q = await createQuote(ctx, { customerId: cust.id, taxRate: 0, lines: [{ productId: item.id, description: "Equipo", quantity, unitPrice: 1000 }] });
    for (const [x, y] of [["draft", "sent"], ["sent", "approved"], ["approved", "converted"]]) await go(ctx, "quote", q.id, x, y);
    const so = await db.salesOrder.findFirstOrThrow({ where: { quoteId: q.id } });
    await db.salesOrder.update({ where: { id: so.id }, data: { ownerId: ctx.user.id } });
    return so;
  };
  const s1 = await sell(seller, 5), s2 = await sell(seller2, 3);
  for (const s of [s1, s2]) await validateTransfer(owner, (await db.transfer.findFirstOrThrow({ where: { sourceType: "sales_order", sourceId: s.id } })).id);
  const inv = await invoiceFromSalesOrder(owner, s1.id);
  await creditNote(owner, inv.id, 1000, "Descuento");
  const board = async (ctx: OrgContext, key: string, period = "30") => { const x = availableBoards(ctx).find((y) => y.key === key); assert.ok(x, key); return x.compute(ctx, makeRange(period)); };
  const kpi = (d: { kpis: { label: string; value: number }[] }, label: string) => d.kpis.find((k) => k.label === label)?.value;
  const net = Number(inv.total) - 1000;
  assert.equal(kpi(await board(owner, "invoicing"), "Facturado"), net);
  assert.equal((await metricValues(owner, ["sales_month"]))[0].value, net);
  assert.equal(kpi(await board(owner, "sales"), "Pedidos"), 2);
  assert.equal(kpi(await board(seller, "sales"), "Pedidos"), 1);
  assert.equal(kpi(await board(seller, "products"), "Unidades vendidas"), 5);
  const noCost = { ...owner, restricted: (k: Restriction) => k === "deny:costs" } as OrgContext;
  assert.equal(kpi(await board(noCost, "products"), "Margen bruto"), undefined);
  assert.equal(kpi(await board(noCost, "inventory"), "Valor del inventario"), undefined);
  assert.notEqual(kpi(await board(owner, "products"), "Margen bruto"), undefined);
  console.log("3. tableros: facturado neto de notas crédito, cada vendedor ve lo suyo y sin costos para quien no debe: ok");

  // 4. Compras por recibir: solo lo que falta, sin servicios
  const before = (await metricValues(owner, ["purchases_pending"]))[0].value;
  const po = await createPurchaseOrder(owner, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: item.id, description: "Equipo", quantity: 10, unitPrice: 100, taxRate: 0 }, { productId: service.id, description: "Asesoría", quantity: 1, unitPrice: 500, taxRate: 0 }] });
  await go(owner, "purchase_order", po.id, "draft", "purchase");
  const t = await db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: po.id }, include: { lines: true } });
  await validateTransfer(owner, t.id, { [t.lines[0].id]: 4 });
  assert.equal((await metricValues(owner, ["purchases_pending"]))[0].value - before, 600);
  for (const x of availableBoards(owner)) for (const p of ["30", "365"]) await x.compute(owner, makeRange(p, 999999));
  assert.equal(makeRange("30", -5).offset, 0);
  assert.equal(makeRange("30", NaN).offset, 0);
  console.log("4. compras: solo cuenta lo que falta por recibir; todos los tableros abren en cualquier periodo: ok");

  // 5. Radar
  await db.auditLog.deleteMany({ where: { action: "RadarScanned" } });
  const s3 = await sell(seller, 2);
  const inv3 = await (async () => { await validateTransfer(owner, (await db.transfer.findFirstOrThrow({ where: { sourceType: "sales_order", sourceId: s3.id } })).id); return invoiceFromSalesOrder(owner, s3.id); })();
  await db.invoice.update({ where: { id: inv3.id }, data: { dueDate: new Date(Date.now() - 5 * DAY) } });
  const today = new Date(`${new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" })}T00:00:00.000Z`);
  await db.purchaseOrder.update({ where: { id: po.id }, data: { expectedAt: today } });
  await refreshRadar(owner);
  const alert = (fingerprint: string) => db.insight.findFirst({ where: { fingerprint } });
  const od = `overdue:${inv3.id}`;
  assert.equal((await alert(od))?.status, "OPEN", "Vence sola, sin ningún evento");
  assert.equal(await alert(`late-po:${po.id}`), null, "Lo que llega hoy no está atrasado");
  const scan = await lastScan(owner);
  await refreshRadar(owner);
  assert.deepEqual(await lastScan(owner), scan, "Una revisión al día");
  await db.insight.updateMany({ where: { fingerprint: od }, data: { status: closedStatus("invoicing.overdue") } });
  await runRadar(owner);
  assert.equal((await alert(od))?.status, "DISMISSED", "Descartada: no vuelve a molestar");
  await db.invoice.update({ where: { id: inv3.id }, data: { dueDate: new Date(Date.now() - 40 * DAY) } });
  await runRadar(owner);
  assert.equal((await alert(od))?.status, "OPEN", "Empeoró: vuelve a avisar");
  await db.insight.updateMany({ where: { fingerprint: od }, data: { status: "ACKNOWLEDGED", responsibleUserId: boss.user.id } });
  await runRadar(owner);
  assert.equal((await alert(od))?.responsibleUserId, boss.user.id, "Quien la tomó sigue a cargo");
  await db.invoice.update({ where: { id: inv3.id }, data: { balance: 0, status: "paid" } });
  await runRadar(owner);
  assert.equal((await alert(od))?.status, "RESOLVED", "Se pagó: se cierra sola");
  await db.salesOrder.update({ where: { id: s2.id }, data: { status: "confirmed", deliveryStatus: "none", commitmentAt: new Date(today.getTime() - 3 * DAY) } });
  await runRadar(owner);
  const seen = async (ctx: OrgContext) => db.insight.count({ where: { ...(await visibleInsightWhere(ctx)), fingerprint: `late-so:${s2.id}` } });
  assert.deepEqual([await seen(owner), await seen(seller2), await seen(seller)], [1, 1, 0]);
  console.log("5. Radar: vencimientos sin eventos, descartar, empeorar, asignar, cierre automático y alcance por vendedor: ok");

  // 6. Ask sin IA
  const says = async (ctx: OrgContext, q: string) => { const r = await ask(ctx, q); return `${r.tool ?? "-"} ${r.answer}`; };
  assert.match(await says(owner, "¿Cuánto vendimos este mes?"), /^sales_this_month .*nota/);
  assert.match(await says(owner, "¿Cuáles son los productos más vendidos?"), /^tablero \*\*Productos/);
  assert.match(await says(owner, "¿Cuánto hemos comprado este trimestre?"), /^tablero \*\*Compras\*\* · últimos 90/);
  assert.match(await says(owner, "¿Cuál fue la utilidad del año?"), /Contabilidad.*12 meses/);
  assert.match(await says(owner, "¿Cuánto tenemos en cartera vencida?"), /^overdue_receivables/);
  assert.match(await says(owner, "¿Qué alertas tenemos?"), /^radar_summary/);
  assert.match(await says(seller, "¿Cuál fue la utilidad del año?"), /No puedes consultar/);
  assert.match(await says(owner, "cuéntame un chiste"), /Todavía no sé/);
  console.log("6. Ask responde con los datos correctos y respeta el rol: ok");

  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  console.log("Gerencia: todos los escenarios pasaron");
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
