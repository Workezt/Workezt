import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { ensureBaseRoles, applyTemplate } from "@/lib/templates/apply";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { createWarehouse, validateTransfer } from "@/lib/apps/stock";
import { createProduct } from "@/lib/apps/inventory";
import { addToReplenishmentRfq, createPurchaseOrder, rfqFromRequisition } from "@/lib/apps/purchasing";
import { listSupplierPrices, saveSupplierPrice, supplierPriceBook } from "@/lib/apps/supplier-prices";
import { createRoute, addStop, setRouteStatus, driverScope, deleteRoute, NO_ROUTES } from "@/lib/apps/logistics";
import { todayKey } from "@/lib/apps/ops-shared";

/**
 * Decisiones de Operaciones:
 * 1. Costo promedio ponderado al recibir compras.
 * 2. Conductor ligado a su usuario: ve y maneja solo sus rutas; no las arma.
 * 3. Proveedores archivables y precios de proveedor con vigencia.
 */
let n = 0;
const ok = (m: string) => { n++; console.log(`✔ ${m}`); };
const num = (v: unknown) => Number(v ?? 0);
async function rejects(p: Promise<unknown>, re: RegExp, m: string) {
  await assert.rejects(p, (e: Error) => re.test(e.message) || re.test(JSON.stringify((e as { errors?: unknown }).errors ?? {})), m);
  ok(m);
}

const SLUG = "test-ops-decisions";
const EMAILS = ["owner", "driver1", "driver2", "planner"].map((k) => `${k}@test-ops-decisions.local`);

async function main() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
  const org = await prisma.organization.create({ data: { slug: SLUG, name: "Decisiones Ops", status: "ACTIVE" } });
  try {
    const [owner, d1u, d2u, planner] = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Olga", "Diego", "Dora", "Pablo"][i], passwordHash: "x" } })));
    const base: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: owner.id };
    await ensureBaseRoles(base);
    const ownerRole = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const logi = await base.db.role.create({ data: { organizationId: org.id, key: "LOGI", name: "Logística", permissions: ["logistics.read", "logistics.write"] } });
    for (const [u, r] of [[owner, ownerRole], [d1u, logi], [d2u, logi], [planner, logi]] as const) await base.db.membership.create({ data: { organizationId: org.id, userId: u.id, roleId: r.id } });
    const as = (u: typeof owner, roleKey: string): OrgContext => ({
      ...base, actorId: u.id, user: { ...u, isPlatformAdmin: false }, role: { id: "x", key: roleKey, name: roleKey },
      can: () => true, restricted: () => false, hasModule: () => true,
    }) as unknown as OrgContext;
    const O = as(owner, "OWNER"), D1 = as(d1u, "LOGI"), P = as(planner, "LOGI");
    await applyTemplate(O, "manufacturing");
    const wh = await createWarehouse(O, { code: "PRI", name: "Principal" });

    // ── 1. Costo promedio ponderado ──
    const sup = await O.db.supplier.create({ data: { organizationId: org.id, name: "Resinas SAS" } });
    const resin = await createProduct(O, { sku: "PP", name: "Polipropileno", unit: "KG", cost: 1000, taxRate: 19 });
    const freight = await createProduct(O, { sku: "FL", name: "Flete", kind: "SERVICE", cost: 50, taxRate: 0 });
    const wfP = (await getWorkflow(O.db, "purchase_order"))!;
    const tp = (from: string, to: string) => wfP.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id;
    const buyAndReceive = async (lines: { productId: string; quantity: number; unitPrice: number }[], receive?: (lineProduct: string) => number) => {
      const po = await createPurchaseOrder(O, { supplierId: sup.id, warehouseId: wh.id, lines: lines.map((l) => ({ ...l, description: "x", taxRate: 19 })) });
      await executeTransition(O, "purchase_order", po.id, tp("draft", "purchase"));
      const t = await O.db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: po.id, status: { notIn: ["done", "canceled"] } }, include: { lines: true } });
      await validateTransfer(O, t.id, receive ? Object.fromEntries(t.lines.map((l) => [l.id, receive(l.productId)])) : undefined);
      return po;
    };
    const cost = async (id: string) => num((await O.db.product.findUniqueOrThrow({ where: { id } })).cost);

    await buyAndReceive([{ productId: resin.id, quantity: 10, unitPrice: 1200 }, { productId: freight.id, quantity: 1, unitPrice: 90000 }]);
    assert.equal(await cost(resin.id), 1200, "sin existencia previa el costo pasa a ser el precio de compra");
    assert.equal(await cost(freight.id), 50, "un servicio no cambia de costo");
    ok("Primera compra: el costo pasa al precio de compra; los servicios no se tocan");

    await buyAndReceive([{ productId: resin.id, quantity: 10, unitPrice: 1800 }]);
    assert.equal(await cost(resin.id), 1500, "(10×1200 + 10×1800) / 20");
    ok("Segunda compra: costo promedio ponderado (10×1.200 + 10×1.800) / 20 = 1.500");

    // Recepción parcial: solo lo que entra pesa en el promedio
    const po3 = await buyAndReceive([{ productId: resin.id, quantity: 20, unitPrice: 3000 }], () => 5);
    assert.equal(await cost(resin.id), 1800, "(20×1500 + 5×3000) / 25");
    ok("Recepción parcial: promedia solo lo recibido (20×1.500 + 5×3.000) / 25 = 1.800");
    // El resto llega después
    const back = await O.db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: po3.id, status: { notIn: ["done", "canceled"] } } });
    await validateTransfer(O, back.id);
    assert.equal(await cost(resin.id), 2250, "(25×1800 + 15×3000) / 40");
    ok("El pendiente que llega después también promedia (25×1.800 + 15×3.000) / 40 = 2.250");

    // Una línea regalada (precio 0) no baja el costo
    await buyAndReceive([{ productId: resin.id, quantity: 5, unitPrice: 0 }]);
    assert.equal(await cost(resin.id), 2250);
    ok("Una línea sin precio (regalo) no baja el costo");
    const act = await O.db.activity.findFirst({ where: { entityType: "product", entityId: resin.id, content: { contains: "Costo promedio" } } });
    assert.ok(act && !/\d/.test(act.content.replace(/OC-?\d+|\d{4,}/g, "")), "el historial no muestra cifras (lo ven roles sin costos)");
    ok("El historial del producto registra el cambio de costo sin mostrar cifras");

    // ── 2. Proveedores archivables y vigencia de precios ──
    const sup2 = await O.db.supplier.create({ data: { organizationId: org.id, name: "Plásticos Ltda" } });
    await saveSupplierPrice(O, { productId: resin.id, supplierId: sup2.id, price: "900" });
    const tomorrow = new Date(Date.now() + 864e5 - 5 * 3600_000).toISOString().slice(0, 10);
    await rejects(saveSupplierPrice(O, { productId: resin.id, supplierId: sup.id, price: "1000", validUntil: "2020-01-01" }), /fecha pasada/, "La vigencia no puede quedar en el pasado");
    await saveSupplierPrice(O, { productId: resin.id, supplierId: sup.id, price: "1000", validUntil: tomorrow });
    let book = await supplierPriceBook(O);
    assert.equal(book[sup.id][resin.id].price, 1000);
    ok("Un precio con vigencia futura se sugiere en compras");
    // Vence: se simula moviendo la fecha a ayer
    await O.db.supplierPrice.updateMany({ where: { supplierId: sup.id, productId: resin.id }, data: { validUntil: new Date(`${new Date(Date.now() - 864e5 - 5 * 3600_000).toISOString().slice(0, 10)}T12:00:00.000Z`) } });
    book = await supplierPriceBook(O);
    assert.notEqual(book[sup.id]?.[resin.id]?.price, 1000, "el precio vencido no se sugiere (queda el último precio de compra)");
    const rows = await listSupplierPrices(O, resin.id);
    const expired = rows.find((r) => r.supplierId === sup.id)!;
    assert.equal(expired.expired, true);
    assert.equal(rows[rows.length - 1].supplierId, sup.id, "el vencido va al final");
    ok("Un precio vencido no se sugiere y aparece marcado al final de la ficha");
    // Confirmar una compra nueva vuelve a dejarlo vigente
    await buyAndReceive([{ productId: resin.id, quantity: 1, unitPrice: 1100 }]);
    const fresh = await O.db.supplierPrice.findFirstOrThrow({ where: { supplierId: sup.id, productId: resin.id } });
    assert.equal(fresh.validUntil, null); assert.equal(num(fresh.price), 1100);
    ok("Una compra confirmada deja el precio pactado vigente otra vez");

    // Archivar: con compras abiertas no; sin ellas sí; archivado no se elige
    const open = await createPurchaseOrder(O, { supplierId: sup2.id, warehouseId: wh.id, lines: [{ productId: resin.id, description: "x", quantity: 1, unitPrice: 900, taxRate: 19 }] });
    const openCount = await O.db.purchaseOrder.count({ where: { supplierId: sup2.id, status: { notIn: ["received", "done", "canceled"] } } });
    assert.equal(openCount, 1, "la regla de archivo ve la compra abierta");
    await O.db.purchaseOrder.update({ where: { id: open.id }, data: { status: "canceled" } });
    await O.db.supplier.update({ where: { id: sup2.id }, data: { active: false } });
    await rejects(createPurchaseOrder(O, { supplierId: sup2.id, warehouseId: wh.id, lines: [{ description: "x", quantity: 1, unitPrice: 1 }] }), /archivado/, "No se crea una compra a un proveedor archivado");
    await rejects(addToReplenishmentRfq(O, { supplierId: sup2.id, warehouseId: wh.id, productId: resin.id, description: "x", quantity: 1, unitPrice: 1, taxRate: 19 }), /archivado/, "El reabastecimiento no le pide a un proveedor archivado");
    await rejects(rfqFromRequisition(O, "no-existe", sup2.id), /archivado/, "Una requisición no se pide a un proveedor archivado");
    await rejects(saveSupplierPrice(O, { productId: resin.id, supplierId: sup2.id, price: "800" }), /archivado/, "No se guardan precios nuevos de un proveedor archivado");
    book = await supplierPriceBook(O);
    assert.equal(book[sup2.id]?.[resin.id], undefined, "su precio viejo no se sugiere");
    ok("Los precios de un proveedor archivado no se sugieren");

    // ── 3. Conductor ligado a su usuario ──
    const veh = await O.db.vehicle.create({ data: { organizationId: org.id, plate: "ABC123", type: "TRUCK" } });
    const [dr1, dr2] = await Promise.all([
      O.db.driver.create({ data: { organizationId: org.id, fullName: "Diego", userId: d1u.id } }),
      O.db.driver.create({ data: { organizationId: org.id, fullName: "Dora", userId: d2u.id } }),
    ]);
    await assert.rejects(O.db.driver.create({ data: { organizationId: org.id, fullName: "Otro Diego", userId: d1u.id } }), /Unique|P2002/);
    ok("Un usuario es conductor una sola vez por empresa");
    assert.equal(await driverScope(O), null, "el propietario no queda limitado");
    assert.equal(await driverScope(P), null, "quien no es conductor no queda limitado");
    assert.equal(await driverScope(D1), dr1.id);
    ok("Solo un usuario ligado a un conductor queda limitado a sus rutas");

    const today = todayKey();
    const cust = await O.db.customer.create({ data: { organizationId: org.id, name: "Cliente ruta", address: "Calle 1", city: "Bogotá" } });
    await rejects(createRoute(D1, { date: today, vehicleId: veh.id, driverId: dr1.id, salesOrderIds: [] }), /conductor/, "Un conductor no arma rutas");
    const r1 = await createRoute(P, { date: today, vehicleId: veh.id, driverId: dr1.id, salesOrderIds: [] });
    const r2 = await createRoute(P, { date: today, vehicleId: veh.id, driverId: dr2.id, salesOrderIds: [] });
    await addStop(P, r1.id, { customerId: cust.id });
    await addStop(P, r2.id, { customerId: cust.id });
    await rejects(addStop(D1, r1.id, { customerId: cust.id }), /conductor/, "Un conductor no agrega paradas");
    await rejects(deleteRoute(D1, r1.id), /conductor/, "Un conductor no borra rutas");
    await rejects(setRouteStatus(D1, r2.id, "IN_PROGRESS"), /no está asignada a ti/, "Un conductor no maneja la ruta de otro");
    await setRouteStatus(D1, r1.id, "IN_PROGRESS");
    assert.equal((await O.db.deliveryRoute.findUniqueOrThrow({ where: { id: r1.id } })).status, "IN_PROGRESS");
    ok("El conductor sí inicia su propia ruta");
    // Un conductor desactivado sigue limitado y ya no ve ninguna ruta (antes recuperaba acceso a todo)
    await O.db.driver.update({ where: { id: dr1.id }, data: { active: false } });
    assert.equal(await driverScope(D1), NO_ROUTES);
    await rejects(setRouteStatus(D1, r1.id, "DONE"), /no está asignada a ti/, "Un conductor desactivado no maneja rutas");
    ok("Un conductor desactivado no recupera acceso a todas las rutas");

    console.log(`\n${n} comprobaciones OK`);
  } finally {
    await prisma.organization.deleteMany({ where: { slug: SLUG } });
    await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
