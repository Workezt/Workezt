import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { purgeNewOrganization } from "@/lib/core/purge-org";
import { ensureBaseRoles, applyTemplate } from "@/lib/templates/apply";
import { applyStatus } from "@/lib/core/workflow";
import { createWarehouse, validateTransfer } from "@/lib/apps/stock";
import { createProduct } from "@/lib/apps/inventory";
import { createBom, createProduction, produce, productionLotPlan, unbuild } from "@/lib/apps/manufacturing";
import { createPurchaseOrder, createReceipt } from "@/lib/apps/purchasing";
import { createDelivery, createSalesOrder } from "@/lib/apps/sales-orders";
import { expandedRecall, expandedRecallCsv, lotBackward, lotForward, searchLots, type GenNode } from "@/lib/apps/lot-genealogy";

/**
 * Genealogía de lotes en fabricación: dos lotes de materia prima (de un proveedor) → producción con sugerencia FEFO
 * → lote intermedio → segunda producción → lote terminado vendido a dos clientes. Retiro hacia adelante desde la
 * materia prima llega a los dos clientes; hacia atrás desde el terminado llega a la materia prima y su proveedor.
 * Ejecutar: npx tsx --env-file=.env scripts/test-lot-genealogy.ts
 */
const SLUG = `test-lotgen-${Date.now().toString(36)}`;
let passed = 0;
const ok = (m: string) => { passed++; console.log(`✔ ${m}`); };
async function rejects(p: Promise<unknown>, re: RegExp, m: string) { await assert.rejects(p, (e: Error) => re.test(e.message), m); ok(m); }
const flat = (n: GenNode): GenNode[] => [n, ...n.children.flatMap(flat)];

async function main() {
  const orgIds: string[] = [];
  const email = `${SLUG}@x.local`;
  try {
    const o = await prisma.organization.create({ data: { slug: SLUG, name: "Test Genealogía", status: "ACTIVE" } });
    const o2 = await prisma.organization.create({ data: { slug: `${SLUG}-b`, name: "Otra", status: "ACTIVE" } });
    orgIds.push(o.id, o2.id);
    const u = await prisma.user.create({ data: { email, name: "Tester", passwordHash: "x" } });
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: u.id };
    await ensureBaseRoles(base);
    for (const m of ["inventory", "manufacturing", "sales", "purchasing", "products"]) await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: m, enabled: true } });
    await base.db.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: (await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } })).id } });
    const ctx = { ...base, user: { ...u, isPlatformAdmin: false }, role: { id: "x", key: "OWNER", name: "x" }, can: () => true, restricted: () => false, hasModule: () => true } as unknown as OrgContext;
    const other = { orgId: o2.id, db: tenantDb(o2.id), actorId: u.id } as unknown as OrgContext;
    const wh = await createWarehouse(ctx, { code: "PLT", name: "Planta" });
    await applyTemplate(ctx, "manufacturing");
    const db = ctx.db;

    // Materia prima con lote, recibida de un proveedor con dos lotes (el de enero vence primero)
    const harina = await createProduct(ctx, { sku: "HAR", name: "Harina", tracking: "lot" });
    const azucar = await createProduct(ctx, { sku: "AZU", name: "Azúcar" }); // sin lote
    const masa = await createProduct(ctx, { sku: "MAS", name: "Masa", tracking: "lot" });
    const galleta = await createProduct(ctx, { sku: "GAL", name: "Galleta", tracking: "lot", price: 1000 });
    const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Molinos del Valle", taxId: "900555444" } });
    const po = await createPurchaseOrder(ctx, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: harina.id, description: "Harina", quantity: 30, unitPrice: 100, taxRate: 0 }, { productId: azucar.id, description: "Azúcar", quantity: 50, unitPrice: 50, taxRate: 0 }] });
    await applyStatus(ctx, "purchase_order", po.id, "purchase", "Prueba");
    const rec = await createReceipt(ctx, po.id);
    const recLines = await db.transferLine.findMany({ where: { transferId: rec!.id } });
    const hl = recLines.find((l) => l.productId === harina.id)!;
    await validateTransfer(ctx, rec!.id, undefined, { lots: { [hl.id]: [{ name: "H-MAR", qty: 20, expiresAt: new Date("2027-03-31") }, { name: "H-ENE", qty: 10, expiresAt: new Date("2027-01-31") }] } });
    const hEne = await db.stockLot.findFirstOrThrow({ where: { productId: harina.id, name: "H-ENE" } });
    const hMar = await db.stockLot.findFirstOrThrow({ where: { productId: harina.id, name: "H-MAR" } });
    ok("Recepción de compra con dos lotes de harina");

    // Nivel 1: Masa = 3 harina + 1 azúcar
    await createBom(ctx, { productId: masa.id, lines: [{ componentId: harina.id, quantity: 3 }, { componentId: azucar.id, quantity: 1 }] });
    const mo1 = await createProduction(ctx, { productId: masa.id, quantity: 5, warehouseId: wh.id });
    await applyStatus(ctx, "production", mo1.id, "confirmed", "Prueba");
    const plan = await productionLotPlan(ctx, mo1.id, 5);
    const ph = plan.components.find((c) => c.productId === harina.id)!;
    assert.equal(ph.need, 15);
    assert.deepEqual(ph.suggested, [{ lotId: hEne.id, qty: 10 }, { lotId: hMar.id, qty: 5 }], "FEFO: primero el que vence antes");
    assert.ok(!plan.components.some((c) => c.productId === azucar.id), "el azúcar no lleva lote");
    assert.ok(plan.finished.suggestedName?.startsWith("MAS-"), "lote sugerido SKU-fecha-consecutivo");
    assert.equal(plan.finished.suggestedExpiry?.toISOString().slice(0, 10), "2027-01-31", "vence con el primero de sus materiales");
    ok("Sugerencia FEFO de lotes de componentes y lote del terminado");

    await rejects(produce(ctx, mo1.id, 5, { requireLots: true }), /Elige de qué lotes de Harina/, "Con lote obligatorio: sin elegir lotes no produce");
    await rejects(produce(ctx, mo1.id, 5, { requireLots: true, lots: { [harina.id]: [{ lotId: hEne.id, qty: 10 }, { lotId: hMar.id, qty: 4 }] } }), /suman 14 y se consumen 15/, "Los lotes elegidos deben sumar el consumo");
    const foreign = await other.db.stockLot.create({ data: { organizationId: o2.id, productId: (await other.db.product.create({ data: { organizationId: o2.id, sku: "X", name: "X", tracking: "lot" } })).id, name: "AJENO" } });
    await rejects(produce(ctx, mo1.id, 5, { requireLots: true, lots: { [harina.id]: [{ lotId: foreign.id, qty: 15 }] } }), /no es de Harina/, "Un lote de otra empresa no se puede elegir");
    assert.equal(Number((await db.productionOrder.findUniqueOrThrow({ where: { id: mo1.id } })).producedQty), 0, "nada quedó producido");

    await produce(ctx, mo1.id, 5, { requireLots: true, lots: { [harina.id]: ph.suggested }, producedLot: { name: "MASA-A" } });
    const masaLot = await db.stockLot.findFirstOrThrow({ where: { productId: masa.id, name: "MASA-A" } });
    assert.equal(masaLot.expiresAt?.toISOString().slice(0, 10), "2027-01-31");
    const links1 = await db.lotLink.findMany({ where: { productionOrderId: mo1.id } });
    assert.deepEqual(links1.filter((l) => l.consumedLotId).map((l) => [l.consumedLotId, Number(l.qty), l.producedLotId]).sort(), [[hEne.id, 10, masaLot.id], [hMar.id, 5, masaLot.id]].sort());
    assert.ok(links1.some((l) => !l.consumedLotId && l.consumedProductId === azucar.id && Number(l.qty) === 5), "el azúcar sin lote queda registrado por producto");
    const cons = await db.stockMovement.findMany({ where: { productId: harina.id, type: "CONSUME" } });
    assert.deepEqual(cons.map((m) => [m.lotId, Number(m.quantity)]).sort(), [[hEne.id, 10], [hMar.id, 5]].sort(), "el consumo sale de los lotes elegidos");
    ok("Producción con lotes elegidos: consumo por lote, lote del terminado y genealogía en la misma operación");

    // Nivel 2: Galleta = 1 masa (consume el lote intermedio), lote automático
    await createBom(ctx, { productId: galleta.id, lines: [{ componentId: masa.id, quantity: 1 }] });
    const mo2 = await createProduction(ctx, { productId: galleta.id, quantity: 4, warehouseId: wh.id });
    await applyStatus(ctx, "production", mo2.id, "confirmed", "Prueba");
    const plan2 = await productionLotPlan(ctx, mo2.id, 2);
    assert.deepEqual(plan2.components[0].suggested, [{ lotId: masaLot.id, qty: 2 }]);
    await produce(ctx, mo2.id, 2, { requireLots: true, lots: { [masa.id]: plan2.components[0].suggested } });
    await produce(ctx, mo2.id, 2); // segundo registro parcial, FEFO automático (llamada programática)
    const galLots = await db.stockLot.findMany({ where: { productId: galleta.id }, orderBy: { name: "asc" } });
    assert.equal(galLots.length, 2, "cada registro parcial crea su propio lote");
    assert.ok(galLots.every((l) => /^GAL-\d{8}-0[12]$/.test(l.name)), `lotes consecutivos: ${galLots.map((l) => l.name)}`);
    assert.equal(await db.lotLink.count({ where: { productionOrderId: mo2.id, consumedLotId: masaLot.id } }), 2);
    ok("Segundo nivel: el lote intermedio se consume; registros parciales con lotes consecutivos");

    // Venta del terminado a dos clientes
    const c1 = await db.customer.create({ data: { organizationId: o.id, name: "Tienda Uno", taxId: "800111222" } });
    const c2 = await db.customer.create({ data: { organizationId: o.id, name: "Tienda Dos", taxId: "800333444" } });
    for (const [c, q] of [[c1, 3], [c2, 1]] as const) {
      const so = await createSalesOrder(ctx, { customerId: c.id, warehouseId: wh.id, lines: [{ kind: "PRODUCT", productId: galleta.id, description: "Galleta", quantity: q, unitPrice: 1000, taxRate: 19 }] });
      if ((await db.salesOrder.findUniqueOrThrow({ where: { id: so.id } })).status !== "confirmed") await applyStatus(ctx, "sales_order", so.id, "confirmed", "Prueba");
      const del = (await db.transfer.findFirst({ where: { sourceType: "sales_order", sourceId: so.id, status: { notIn: ["done", "canceled"] } } })) ?? (await createDelivery(ctx, so.id));
      await validateTransfer(ctx, del!.id);
    }
    ok("Galletas despachadas a dos clientes");

    // Hacia adelante desde la harina de enero
    const fwd = await lotForward(ctx, hEne.id);
    const fwdLots = flat(fwd.root).map((x) => x.lotName);
    assert.ok(fwdLots.includes("MASA-A") && galLots.every((g) => fwdLots.includes(g.name)), `destino: ${fwdLots}`);
    assert.equal(fwd.levels, 2);
    const rc = await expandedRecall(ctx, hEne.id);
    const names = rc.customers.filter((c) => c.withProduct).map((c) => c.name).sort();
    assert.deepEqual(names, ["Tienda Dos", "Tienda Uno"], "el retiro ampliado llega a los dos clientes");
    assert.equal(rc.rows.reduce((s, r) => s + r.quantity, 0), 4);
    assert.equal(rc.customers.find((c) => c.name === "Tienda Uno")!.nit, "800111222");
    const csv = expandedRecallCsv(rc.rows).replace(/^\uFEFF/, "").trim().split("\r\n");
    assert.equal(csv[0], "Cliente;NIT / documento;Lote;Producto;Nivel;Documento;Fecha;Cantidad;Unidad");
    assert.ok(csv.some((l) => l.startsWith("Tienda Uno;800111222;GAL-") && l.includes(";GAL · Galleta;2;")), csv.join("\n"));
    ok("Retiro ampliado desde la materia prima: dos niveles de producción hasta los dos clientes (CSV con NIT, lote, producto, documento)");

    // Hacia atrás desde una galleta
    const back = await lotBackward(ctx, galLots[0].id);
    const all = flat(back.root);
    const raw = all.filter((x) => x.productId === harina.id);
    assert.deepEqual(raw.map((x) => x.lotName).sort(), ["H-ENE", "H-MAR"]);
    assert.ok(raw.every((x) => x.receipts.some((r) => r.supplier === "Molinos del Valle" && r.nit === "900555444" && r.purchaseOrder === po.number)), "proveedor y orden de compra de cada lote");
    assert.ok(all.some((x) => x.productId === azucar.id && !x.lotId), "componente sin lote aparece por producto");
    assert.ok(all.some((x) => x.lotName === "MASA-A" && x.orders.some((op) => op.number === mo2.number)));
    ok("Origen desde el terminado: lote intermedio, lotes de harina y su proveedor");

    // Ciclo artificial: no se repite ni se cuelga
    await db.lotLink.create({ data: { organizationId: o.id, productionOrderId: mo1.id, consumedLotId: galLots[0].id, consumedProductId: galleta.id, qty: 1, producedLotId: hEne.id, producedProductId: harina.id, producedQty: 1 } });
    const cyc = await lotBackward(ctx, galLots[0].id);
    assert.ok(flat(cyc.root).some((x) => x.cycle), "el ciclo queda marcado");
    await db.lotLink.deleteMany({ where: { consumedLotId: galLots[0].id, producedLotId: hEne.id } });
    ok("Ciclos en la genealogía: se marcan y no se recorren de nuevo");

    // Desarme: el lote vuelve a sus orígenes y la genealogía se reduce
    const mo3 = await createProduction(ctx, { productId: masa.id, quantity: 2, warehouseId: wh.id });
    await applyStatus(ctx, "production", mo3.id, "confirmed", "Prueba");
    const p3 = await productionLotPlan(ctx, mo3.id);
    await produce(ctx, mo3.id, undefined, { requireLots: true, lots: { [harina.id]: p3.components[0].suggested } });
    const m3lot = (await db.lotLink.findFirstOrThrow({ where: { productionOrderId: mo3.id, producedLotId: { not: null } } })).producedLotId!;
    const marBefore = Number((await db.lotQuant.findFirstOrThrow({ where: { lotId: hMar.id, locationId: wh.stockLocationId! } })).quantity);
    await unbuild(ctx, mo3.id, 1);
    const marAfter = Number((await db.lotQuant.findFirstOrThrow({ where: { lotId: hMar.id, locationId: wh.stockLocationId! } })).quantity);
    assert.equal(marAfter - marBefore, 3, "la harina vuelve al lote de donde salió");
    const l3 = await db.lotLink.findMany({ where: { productionOrderId: mo3.id, consumedLotId: hMar.id } });
    assert.equal(l3.reduce((s, l) => s + Number(l.qty), 0), 3, "el enlace queda por lo que no se desarmó");
    await unbuild(ctx, mo3.id, 1);
    assert.equal(await db.lotLink.count({ where: { productionOrderId: mo3.id, producedLotId: m3lot } }), 0, "desarmado todo, sin enlaces");
    ok("Desarme: componentes a sus lotes de origen y genealogía reducida");

    // Aislamiento
    assert.equal(await other.db.lotLink.count(), 0);
    assert.equal((await lotForward(other, hEne.id)).root.children.length, 0, "otra empresa no ve la genealogía");
    assert.equal((await expandedRecall(other, hEne.id)).rows.length, 0);
    assert.equal((await searchLots(other, "H-ENE")).length, 0);
    assert.equal((await searchLots(ctx, "h-ene")).length, 1);
    ok("Genealogía y búsqueda aisladas por empresa");

    console.log(`\nGenealogía de lotes: ${passed} ✓`);
    // KEEP=1: deja la empresa para revisar las pantallas (se borra con la siguiente corrida sin KEEP)
    if (process.env.KEEP === "1") {
      const open = await createProduction(ctx, { productId: masa.id, quantity: 2, warehouseId: wh.id });
      await applyStatus(ctx, "production", open.id, "confirmed", "Prueba");
      console.log(JSON.stringify({ email, orgs: orgIds, lot: hEne.id, finished: galLots[0].id, mo: mo2.id, open: open.id }));
      orgIds.length = 0;
    }
  } finally {
    for (const id of orgIds) if (!(await purgeNewOrganization(id))) console.error(`No se pudo borrar la empresa ${id}`);
    if (orgIds.length) await prisma.user.deleteMany({ where: { email } });
  }
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
