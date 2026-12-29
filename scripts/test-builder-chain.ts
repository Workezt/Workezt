import "dotenv/config";
import assert from "node:assert/strict";
import { chainObjects, deliveryHold, prefillFromOrder, productionHold, relationNames, saveChainSettings, type ChainSettings } from "@/lib/apps/custom-chain";
import { createCustomEntity, createRecord, updateRecord } from "@/lib/apps/custom-objects";
import { createProduct } from "@/lib/apps/inventory";
import { setStopStatus } from "@/lib/apps/logistics";
import { closeProduction, createBom, createProduction, produce, productionLotPlan } from "@/lib/apps/manufacturing";
import { produceForOrder } from "@/lib/apps/order-production";
import { createSalesOrder } from "@/lib/apps/sales-orders";
import { createTransfer, operationType, qtyAt, validateTransfer } from "@/lib/apps/stock";
import { buildTrace, findDocument } from "@/lib/apps/traceability";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { getFieldDefs } from "@/lib/core/custom-fields";
import { tenantDb } from "@/lib/core/db";
import { hasPermission } from "@/lib/core/permissions";
import { prisma } from "@/lib/core/prisma";
import { applyStatus, executeTransition, getWorkflow } from "@/lib/core/workflow";
import { applyTemplate } from "@/lib/templates/apply";

/** Objetos del Builder en la cadena de venta: relaciones, crear desde el pedido, trazabilidad, retención hasta liberar y lotes. */
const SLUG = "test-builder-chain", MAIL = "@test-builder-chain.local";
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error & { errors?: Record<string, string> }) => { assert.match(e.errors ? Object.values(e.errors).join(" | ") : e.message, re); return true; });
const cleanup = async () => {
  await prisma.organization.deleteMany({ where: { slug: { startsWith: SLUG } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: MAIL } } });
};

async function company(suffix: string) {
  const o = await prisma.organization.create({ data: { slug: SLUG + suffix, name: `Cadena ${suffix}`, status: "ACTIVE" } });
  const db = tenantDb(o.id);
  const as = async (name: string, permissions: string[]) => {
    const user = await prisma.user.create({ data: { email: `${name}${suffix}${MAIL}`, name, passwordHash: "x" } });
    const role = await db.role.create({ data: { organizationId: o.id, key: `T_${name.toUpperCase()}`, name, permissions } });
    await db.membership.create({ data: { organizationId: o.id, userId: user.id, roleId: role.id } });
    return { orgId: o.id, db, actorId: user.id, user: { ...user, isPlatformAdmin: false }, org: o, permissions, can: (p: string) => hasPermission(permissions, p), restricted: (k: string) => permissions.includes(k), hasModule: () => true } as unknown as OrgContext;
  };
  const boss = await as("dueno", ["*"]);
  await applyTemplate(boss, "manufacturing", ["sales", "logistics"]);
  return { o, db, as, boss, base: { orgId: o.id, db, actorId: boss.user.id } as ExecContext };
}

async function main() {
  await cleanup();
  try {
    const { o, db, as, boss, base } = await company("");
    const other = await company("-b");
    const seller = await as("ventas", ["sales.quotes.read", "sales.quotes.write", "scope:own:sales", "custom.caso.read", "custom.caso.write"]);
    const plant = await as("planta", ["manufacturing.read", "manufacturing.write", "custom.caso.read", "custom.caso.write"]);
    const blind = await as("consulta", ["sales.quotes.read", "inventory.read", "manufacturing.read"]);
    const wh = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });

    const resin = await createProduct(boss, { sku: "RES", name: "Resina", unit: "UND", cost: 100, tracking: "lot" });
    const wax = await createProduct(boss, { sku: "CER", name: "Cera", unit: "UND", cost: 10, tracking: "lot" });
    const crown = await createProduct(boss, { sku: "COR", name: "Corona", unit: "UND", price: 1000 });
    const extra = await createProduct(boss, { sku: "EST", name: "Estuche", unit: "UND", price: 10, stock: 100 });
    await createBom(base, { productId: crown.id, lines: [{ componentId: resin.id, quantity: 1 }] });
    const receive = async (productId: string, lots: { name: string; qty: number; expiresAt?: Date }[]) => {
      const t = await createTransfer(base, { operationTypeId: (await operationType(base, wh.id, "RECEIPT")).id, lines: [{ productId, quantity: lots.reduce((s, l) => s + l.qty, 0) }] });
      const line = await db.transferLine.findFirstOrThrow({ where: { transferId: t.id } });
      await validateTransfer(base, t.id, undefined, { lots: { [line.id]: lots } });
    };
    await receive(resin.id, [{ name: "R-PRONTO", qty: 20, expiresAt: new Date("2030-01-01") }, { name: "R-ELEGIDO", qty: 20, expiresAt: new Date("2031-01-01") }]);
    await receive(wax.id, [{ name: "C-1", qty: 5 }]);
    const lot = async (name: string) => (await db.stockLot.findFirstOrThrow({ where: { name } })).id;
    const customer = await db.customer.create({ data: { organizationId: o.id, name: "Clínica Norte", ownerId: seller.user.id } });
    const order = (ownerId: string, lines: [string, string, number][]) => createSalesOrder({ ...base, actorId: ownerId }, { customerId: customer.id, ownerId, lines: lines.map(([productId, description, quantity]) => ({ productId, description, quantity, unitPrice: 1000, taxRate: 0 })) } as never);
    const field = (d: typeof db, orgId: string, entityType: string, key: string, type: string, options: object = []) => d.customFieldDefinition.create({ data: { organizationId: orgId, entityType, key, label: key, type, options, position: Date.now() % 1e9 } });

    // ── Objeto con relaciones hacia la cadena ──
    const ent = await createCustomEntity(base, { key: "caso", label: "Caso", labelPlural: "Casos", prefix: "ZK", hasLines: true, states: ["Creado", "Fabricación", "Liberado", "Cerrado"] });
    const L = "x:caso:line";
    for (const [k, t, target] of [["pedido", "relation", "sales_order"], ["op", "relation", "production"], ["cliente", "relation", "customer"], ["producto", "relation", "product"], ["cantidad", "number", ""]]) {
      await field(db, o.id, "x:caso", k, t, target ? { entityType: target } : []); await new Promise((r) => setTimeout(r, 2));
    }
    await field(db, o.id, L, "material", "relation", { entityType: "product" }); await field(db, o.id, L, "lote", "relation", { entityType: "lot" });
    const object = async () => (await chainObjects(base)).find((x) => x.ent.key === "caso")!;
    const settings: ChainSettings = { orderField: "pedido", productionField: "op", customerField: "cliente", productField: "producto", quantityField: "cantidad", released: ["s2", "s3"], blockProduction: false, blockDelivery: false, requireRecord: "no" };
    // Sin configurar nada ya reconoce sus campos, y no retiene nada
    assert.deepEqual((await object()).chain, { ...settings, quantityField: "", released: [] });

    const so = await order(seller.user.id, [[crown.id, "Corona", 3], [extra.id, "Estuche", 1]]);
    const mine = await db.salesOrder.findUniqueOrThrow({ where: { id: so.id }, include: { lines: true } });
    const crownLine = mine.lines.find((l) => l.productId === crown.id)!;
    const theirs = await order(boss.user.id, [[crown.id, "Corona", 1]]);
    const foreign = await other.db.customer.create({ data: { organizationId: other.o.id, name: "Ajena" } });
    const foreignOrder = await createSalesOrder(other.base, { customerId: foreign.id, lines: [{ description: "Servicio", quantity: 1, unitPrice: 1, taxRate: 0 }] } as never);

    // Permisos y coherencia de los vínculos, en el servidor
    await fails(createRecord(boss, "caso", { pedido: foreignOrder.id }), /no existe/);
    await fails(createRecord(seller, "caso", { pedido: theirs.id }), /no existe/);
    await fails(createRecord(plant, "caso", { pedido: so.id }), /tu rol no puede/);
    await fails(createRecord(boss, "caso", {}, [{ material: wax.id, lote: await lot("R-PRONTO") }]), /otro producto/);
    await fails(saveChainSettings(base, ent.id, { ...settings, orderField: "cliente" }), /otro tipo/);
    await fails(saveChainSettings(base, ent.id, { ...settings, released: [], blockDelivery: true }), /al menos un estado/);
    await fails(saveChainSettings(other.base, ent.id, settings), /./);
    await saveChainSettings(base, ent.id, settings);

    // ── Crear desde el pedido ──
    const first = await prefillFromOrder(seller, await object(), so.id, crownLine.id);
    assert.deepEqual(first, { pedido: so.id, cliente: customer.id, producto: crown.id, cantidad: 3 });
    assert.equal(await prefillFromOrder(seller, await object(), theirs.id), null, "un pedido de otro vendedor no se puede usar");
    assert.equal(await prefillFromOrder(plant, await object(), so.id), null);
    assert.equal(await prefillFromOrder(boss, await object(), foreignOrder.id), null);
    const rec = await createRecord(seller, "caso", { ...first, cantidad: 2 });
    assert.equal((await prefillFromOrder(seller, await object(), so.id, crownLine.id))!.cantidad, 1, "propone lo que falta por repartir");
    // Otro rol edita el registro sin perder el pedido que no puede elegir; y ve su número, no el cliente
    await updateRecord(plant, "caso", rec.id, { ...first, cantidad: 3 });
    const defs = await getFieldDefs(db, "x:caso"), data = async (id: string) => (await db.customRecord.findFirstOrThrow({ where: { id } })).data as Record<string, unknown>;
    assert.equal((await data(rec.id)).pedido, so.id);
    assert.deepEqual((await relationNames(plant, defs, [await data(rec.id)])).sales_order, [{ id: so.id, name: so.number }]);
    assert.equal((await relationNames(seller, defs, [await data(rec.id)])).sales_order[0].href, `/sales/orders/${so.id}`);

    // ── Orden de producción y enlace ──
    await produceForOrder(base, so.id);
    const mo = await db.productionOrder.findFirstOrThrow({ where: { salesOrderId: so.id } });
    const theirMo = await createProduction(base, { productId: crown.id, quantity: 1, salesOrderId: theirs.id });
    await fails(updateRecord(boss, "caso", rec.id, { ...first, op: theirMo.id }), /otro pedido/);

    // ── Trazabilidad ──
    for (const [kind, id] of [["sales_order", so.id], ["production", mo.id], ["x:caso", rec.id]] as const) {
      const t = (await buildTrace(boss, kind, id))!;
      const stage = t.stages.find((s) => s.key === "x:caso")!;
      assert.deepEqual(stage.nodes.map((x) => [x.number, x.status.label, !!x.current]), [[rec.number, "Creado", kind === "x:caso"]], kind);
      assert.equal(t.metrics.stagesTotal, 6, "el objeto no cambia el avance (7 etapas menos la cotización, que no aplica)");
      assert.equal(t.title, so.number);
      assert.ok(t.stages.find((s) => s.key === "production")!.nodes.some((x) => x.id === mo.id));
    }
    assert.deepEqual(await findDocument(boss, rec.number.toLowerCase()), { kind: "x:caso", id: rec.id });
    assert.equal(await findDocument(blind, rec.number), null, "sin permiso del objeto no se encuentra");
    assert.equal((await buildTrace(blind, "sales_order", so.id))!.stages.some((s) => s.key === "x:caso"), false);
    assert.equal(await buildTrace(blind, "x:caso", rec.id), null);
    assert.equal(await findDocument(other.boss, rec.number), null);
    assert.equal(await buildTrace(other.boss, "x:caso", rec.id), null);
    assert.equal((await buildTrace(boss, "sales_order", theirs.id))!.stages.length, 7, "sin registros no hay etapa nueva");
    const loose = await createRecord(boss, "caso", { cantidad: 1 });
    assert.equal((await buildTrace(boss, "x:caso", loose.id))!.title, loose.number, "un registro suelto también se encuentra");

    // ── Retención hasta liberar ──
    const steps = (await getWorkflow(db, "production"))!.transitions, flow = (await getWorkflow(db, "x:caso"))!.transitions;
    const confirm = (id: string) => executeTransition(boss, "production", id, steps.find((t) => t.fromKey === "draft" && t.toKey === "confirmed")!.id);
    const go = (id: string, from: string, to: string) => executeTransition(boss, "x:caso", id, flow.find((t) => t.fromKey === from && t.toKey === to)!.id);
    await confirm(mo.id);
    const at = (p: string) => qtyAt(base, p, wh.stockLocationId!);
    const delivery = async (orderId: string) => db.transfer.findFirstOrThrow({ where: { sourceType: "sales_order", sourceId: orderId, status: { notIn: ["done", "canceled"] } }, include: { lines: true } });
    assert.equal(await productionHold(base, mo), null, "apagado por defecto");
    await saveChainSettings(base, ent.id, { ...settings, blockProduction: true, blockDelivery: true });
    const block = new RegExp(`Falta liberar ${rec.number} \\(Creado\\)`);

    // Lotes: lo que anota el registro se sugiere primero, y anotar no descuenta inventario
    await updateRecord(boss, "caso", rec.id, { ...first, op: mo.id }, [{ material: resin.id, lote: await lot("R-ELEGIDO") }]);
    assert.equal(await at(resin.id), 40, "la línea solo registra");
    const plan = (await productionLotPlan(base, mo.id)).components[0];
    assert.deepEqual([plan.lots.map((l) => [l.name, l.recordedIn]), plan.suggested.length], [[["R-ELEGIDO", rec.number], ["R-PRONTO", null]], 1]);

    await produce(base, mo.id, 1); // parcial: permitido
    assert.equal(await at(resin.id), 39);
    await fails(produce(base, mo.id), block);
    await fails(closeProduction(base, mo.id, "cerrar por lo hecho"), block);
    await fails(applyStatus(base, "production", mo.id, "done", "Automatización"), block);
    const still = await db.productionOrder.findUniqueOrThrow({ where: { id: mo.id } });
    assert.deepEqual([await at(resin.id), Number(still.producedQty), still.status], [39, 1, "in_progress"], "retenida no consume ni cambia nada");

    // Despacho: por inventario y por la ruta de entrega
    const out = await delivery(so.id);
    const only = (productId: string) => Object.fromEntries(out.lines.map((l) => [l.id, l.productId === productId ? 1 : 0]));
    await fails(validateTransfer(base, out.id, only(crown.id)), block);
    const route = await db.deliveryRoute.create({ data: { organizationId: o.id, number: "TUR-T", date: new Date(), status: "IN_PROGRESS", createdById: boss.user.id,
      vehicleId: (await db.vehicle.create({ data: { organizationId: o.id, plate: "AAA111", type: "VAN" } as never })).id, driverId: (await db.driver.create({ data: { organizationId: o.id, fullName: "Conductor" } as never })).id,
      stops: { create: [{ salesOrderId: so.id, name: "Clínica Norte", address: "Calle 1", city: "Bogotá", position: 0 } as never] } } as never, include: { stops: true } });
    await fails(setStopStatus(base, route.id, route.stops[0].id, "DELIVERED"), block);
    assert.notEqual((await db.deliveryStop.findUniqueOrThrow({ where: { id: route.stops[0].id } })).status, "DELIVERED", "no queda entregada");
    await validateTransfer(base, out.id, only(extra.id)); // otro producto del mismo pedido sí sale
    assert.equal(await at(extra.id), 99);

    // Liberar, devolver y volver a liberar
    await go(rec.id, "draft", "s1"); await go(rec.id, "s1", "s2");
    assert.equal(await productionHold(base, mo), null);
    await prisma.workflowTransition.create({ data: { workflowId: (await getWorkflow(db, "x:caso"))!.id, fromKey: "s2", toKey: "s1", label: "Devolver", permission: "custom.caso.write", actions: [] } });
    await executeTransition(boss, "x:caso", rec.id, (await getWorkflow(db, "x:caso"))!.transitions.find((t) => t.label === "Devolver")!.id);
    await fails(produce(base, mo.id), /Falta liberar/);
    await go(rec.id, "s1", "s2");
    await produce(base, mo.id);
    assert.deepEqual([(await db.productionOrder.findUniqueOrThrow({ where: { id: mo.id } })).status, await at(resin.id)], ["done", 37], "el material se descuenta una sola vez");
    const next = await delivery(so.id);
    assert.equal(await deliveryHold(base, so.id, next.lines), null);
    await setStopStatus(base, route.id, route.stops[0].id, "DELIVERED");
    assert.equal(await at(crown.id), 0);

    // Dos registros del mismo pedido: basta uno sin liberar; los cancelados no cuentan
    const so2 = await order(boss.user.id, [[crown.id, "Corona", 2]]);
    const mk = () => createRecord(boss, "caso", { pedido: so2.id, producto: crown.id, cantidad: 1 });
    const [r1, r2] = [await mk(), await mk()];
    await go(r1.id, "draft", "s1"); await go(r1.id, "s1", "s2");
    const d2 = await delivery(so2.id);
    assert.match((await deliveryHold(base, so2.id, d2.lines))!, new RegExp(r2.number));
    await go(r2.id, "draft", "canceled");
    assert.equal(await deliveryHold(base, so2.id, d2.lines), null);

    // Sin registro: por defecto pasa; se puede exigir a lo que se fabrica o a todo
    const so3 = await order(boss.user.id, [[crown.id, "Corona", 1], [extra.id, "Estuche", 1]]), d3 = await delivery(so3.id);
    const extraOnly = d3.lines.filter((l) => l.productId === extra.id);
    assert.equal(await deliveryHold(base, so3.id, d3.lines), null);
    await saveChainSettings(base, ent.id, { ...settings, blockProduction: true, blockDelivery: true, requireRecord: "made" });
    assert.match((await deliveryHold(base, so3.id, d3.lines))!, /Falta crear y liberar «Caso» de Corona/);
    assert.equal(await deliveryHold(base, so3.id, extraOnly), null);
    await fails(validateTransfer(base, d3.id), /Falta crear y liberar/);
    const mo3 = await createProduction(base, { productId: crown.id, quantity: 1, salesOrderId: so3.id });
    assert.match((await productionHold(base, mo3))!, /Falta crear y liberar/);
    assert.equal(await productionHold(base, await createProduction(base, { productId: crown.id, quantity: 1 })), null, "una orden sin pedido (para inventario) no lo exige");
    await saveChainSettings(base, ent.id, { ...settings, blockDelivery: true, requireRecord: "all" });
    assert.match((await deliveryHold(base, so3.id, extraOnly))!, /Estuche/);

    // Otra empresa y objetos apagados no se afectan
    assert.deepEqual(await chainObjects(other.base), []);
    await db.customEntity.update({ where: { id: ent.id }, data: { active: false } });
    assert.equal(await deliveryHold(base, so3.id, d3.lines), null);
    console.log("✓ Builder en la cadena de venta: relaciones, creación desde el pedido, trazabilidad, liberación y lotes");
  } finally { await cleanup(); }
}
main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e?.errors ?? "", e); await prisma.$disconnect(); process.exit(1); });
