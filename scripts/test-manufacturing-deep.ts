import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { applyTemplate } from "@/lib/templates/apply";
import { createProduct } from "@/lib/apps/inventory";
import { createSalesOrder } from "@/lib/apps/sales-orders";
import { archiveBom, buyShortages, closeProduction, componentAvailability, createBom, createProduction, materialsPlan, produce, productionCost, unbuild, workOrderAction } from "@/lib/apps/manufacturing";
import { orderShortages, produceForOrder } from "@/lib/apps/order-production";
import { createAssemblyRun, createMold, createProductionRun, createStandardOperation, createTimeEntry, mountMold, unmountMold } from "@/lib/apps/plant";
import { createReport } from "@/lib/apps/ops-reports";
import { todayKey } from "@/lib/apps/ops-shared";
import { qtyAt } from "@/lib/apps/stock";

/**
 * Manufactura a fondo: listas (ciclos, versiones, referencias reservadas), órdenes manuales y desde pedido,
 * consumo = lista × producido, parciales, cantidades enteras, cancelación, desarme, costos, apartado entre órdenes,
 * permisos, bodega con responsable y planta (moldes, corridas, tiempos, informes).
 */
const SLUG = "test-mfg-deep", MAILS = ["mfg-deep-admin@x.co", "mfg-deep-viewer@x.co", "mfg-deep-keeper@x.co"];
const n = (v: unknown) => Number(v ?? 0);
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error & { errors?: Record<string, string> }) => {
  const msg = e.errors ? Object.values(e.errors).join(" | ") : e.message;
  assert.match(msg, re);
  return true;
});

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: { in: MAILS } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Manufactura a fondo", status: "ACTIVE" } });
  try {
    const [admin, viewer, keeper] = await Promise.all(MAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Admin", "Consulta", "Bodeguero"][i], passwordHash: "x" } })));
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: admin.id };
    const owner = { ...base, user: { ...admin, isPlatformAdmin: false }, can: () => true, restricted: () => false, hasModule: () => true } as unknown as OrgContext;
    await applyTemplate(owner, "manufacturing", ["sales"]);
    const db = base.db;
    const roleOwner = await db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const roleView = await db.role.create({ data: { organizationId: o.id, key: "MFG_VIEW", name: "Consulta planta", permissions: ["manufacturing.read"] } });
    await db.membership.create({ data: { organizationId: o.id, userId: admin.id, roleId: roleOwner.id } });
    await db.membership.create({ data: { organizationId: o.id, userId: viewer.id, roleId: roleView.id } });
    await db.membership.create({ data: { organizationId: o.id, userId: keeper.id, roleId: roleOwner.id } });
    const limited = { ...base, actorId: viewer.id, user: { ...viewer, isPlatformAdmin: false }, can: (p: string) => p === "manufacturing.read", restricted: () => false, hasModule: () => true } as unknown as OrgContext;

    const wh = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });
    const at = (productId: string) => qtyAt(base, productId, wh.stockLocationId!);
    const go = async (ctx: OrgContext, id: string, from: string, to: string) =>
      executeTransition(ctx, "production", id, (await getWorkflow(db, "production"))!.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id);
    const mo = (id: string) => db.productionOrder.findUniqueOrThrow({ where: { id }, include: { components: true, workOrders: true } });

    // Productos: lámina por hojas (no se fracciona al escribir, pero la receta lleva media), tornillo, resina en kg
    const sheet = await createProduct(owner, { sku: "LAM", name: "Lámina", unit: "HOJA", cost: 1000, stock: 10 });
    const screw = await createProduct(owner, { sku: "TOR", name: "Tornillo", unit: "UND", cost: 50, stock: 20 });
    const resin = await createProduct(owner, { sku: "RES", name: "Resina", unit: "KG", cost: 8000, stock: 5 });
    const sub = await createProduct(owner, { sku: "SUB", name: "Soporte", unit: "UND", cost: 0 });
    const fin = await createProduct(owner, { sku: "FIN", name: "Estante", unit: "UND", cost: 0, price: 50000 });
    const paste = await createProduct(owner, { sku: "PAS", name: "Pasta", unit: "KG", cost: 0 });
    const service = await createProduct(owner, { sku: "SRV", name: "Diseño", kind: "SERVICE" });
    const wc = await db.workCenter.create({ data: { organizationId: o.id, code: "ENS", name: "Ensamble", kind: "ASSEMBLY", costPerHour: 60000 } });

    // 1. Listas: subensamble, ciclos directos e indirectos, referencias reservadas, servicios, versiones
    const bomSub = await createBom(base, { productId: sub.id, lines: [{ componentId: screw.id, quantity: 2 }] });
    const bomFin = await createBom(base, { productId: fin.id, lines: [{ componentId: sheet.id, quantity: 0.5 }, { componentId: sub.id, quantity: 1 }], operations: [{ workCenterId: wc.id, name: "Armar", durationMinutes: 30 }] });
    await fails(createBom(base, { productId: fin.id, lines: [{ componentId: fin.id, quantity: 1 }] }), /sí mismo/);
    await fails(createBom(base, { productId: screw.id, lines: [{ componentId: fin.id, quantity: 1 }] }), /circular/);
    await fails(createBom(base, { productId: sub.id, lines: [{ componentId: fin.id, quantity: 1 }] }), /circular/);
    await fails(createBom(base, { productId: paste.id, code: "kit", lines: [{ componentId: resin.id, quantity: 1 }] }), /reservadas/);
    await fails(createBom(base, { productId: paste.id, lines: [{ componentId: service.id, quantity: 1 }] }), /inventario/);
    await fails(createBom(base, { productId: paste.id, lines: [{ componentId: resin.id, quantity: 0 }] }), /Cantidad/);
    console.log("1. listas: subensamble, ciclos directos e indirectos, referencias KIT/COMBO reservadas y servicios: ok");

    // 2. Orden manual: permisos, confirmación y producción parcial con cantidades enteras
    const m1 = await createProduction(base, { productId: sub.id, quantity: 5, warehouseId: wh.id });
    assert.equal(n((await mo(m1.id)).components[0].required), 10);
    await fails(go(limited, m1.id, "draft", "confirmed"), /Permiso requerido/);
    await go(owner, m1.id, "draft", "confirmed");
    await fails(produce(base, m1.id, 2.5), /entera/);
    await fails(createProduction(base, { productId: sub.id, quantity: 1.5 }), /entera/);
    await produce(base, m1.id, 2);
    assert.deepEqual([await at(screw.id), await at(sub.id), (await mo(m1.id)).status], [16, 2, "in_progress"]);
    await produce(base, m1.id);
    const d1 = await mo(m1.id);
    assert.deepEqual([d1.status, n(d1.producedQty), n(d1.components[0].consumed)], ["done", 5, 10]);
    assert.deepEqual([await at(screw.id), await at(sub.id)], [10, 5]);
    await fails(produce(base, m1.id, 1), /confirmada o en proceso/);
    console.log("2. orden manual: solo quien tiene permiso confirma, parciales enteros y consumo = lista × producido: ok");

    // 3. Receta con media lámina por unidad, mano de obra y costo
    const m2 = await createProduction(base, { productId: fin.id, quantity: 3, warehouseId: wh.id });
    await go(owner, m2.id, "draft", "confirmed");
    await produce(base, m2.id, 1);
    assert.equal(await at(sheet.id), 9.5);
    const wo = (await mo(m2.id)).workOrders[0];
    assert.equal(wo.expectedMinutes, 90);
    await workOrderAction(base, wo.id, "start");
    await workOrderAction(base, wo.id, "finish");
    await produce(base, m2.id);
    const d2 = await mo(m2.id);
    assert.deepEqual(d2.components.map((c) => [c.productId, n(c.consumed)]).sort(), [[sheet.id, 1.5], [sub.id, 3]].sort());
    assert.deepEqual([await at(sheet.id), await at(sub.id), await at(fin.id)], [8.5, 2, 3]);
    const cost = await productionCost(base, m2.id);
    // Materiales: 1,5 hojas × 1000 + 3 soportes × 100 (el soporte producido en el paso 2 quedó con su costo:
    // 2 tornillos × 50); mano de obra: 1 minuto real × 60.000/h = 1000
    assert.equal(n((await db.product.findUniqueOrThrow({ where: { id: sub.id } })).cost), 100, "el subensamble producido queda con su costo de materiales");
    assert.equal(cost.materialsUsed, 1800);
    assert.equal(cost.laborPlanned, 90000);
    assert.equal(cost.laborReal, 1000);
    assert.equal(cost.unitReal, Math.round((2800 / 3) * 100) / 100);
    console.log("3. media lámina por unidad, operación con tiempo real y costo = materiales + mano de obra: ok");

    // 4. Apartado entre órdenes: la programada antes va primero
    const early = await createProduction(base, { productId: sub.id, quantity: 4, warehouseId: wh.id, scheduledAt: "2026-01-10" });
    const late = await createProduction(base, { productId: sub.id, quantity: 6, warehouseId: wh.id, scheduledAt: "2026-01-20" });
    await go(owner, early.id, "draft", "confirmed");
    const lateScrew = (await componentAvailability(base, late.id)).find((c) => c.productId === screw.id)!;
    assert.deepEqual([lateScrew.reserved, lateScrew.available, lateScrew.missing], [8, 2, 10]);
    const earlyScrew = (await componentAvailability(base, early.id)).find((c) => c.productId === screw.id)!;
    assert.deepEqual([earlyScrew.reserved, earlyScrew.missing], [0, 0]);
    console.log("4. apartado: la orden posterior ve lo que ya comprometió la anterior: ok");

    // 5. Cancelar libera: deja de pedir materiales; sin material no queda nada a medias
    await fails(closeProduction(base, early.id, " "), /por qué/);
    assert.deepEqual((await closeProduction(base, early.id, "El cliente canceló")), { made: 0 });
    assert.equal((await mo(early.id)).status, "canceled");
    assert.equal((await componentAvailability(base, late.id)).find((c) => c.productId === screw.id)!.reserved, 0);
    await go(owner, late.id, "draft", "confirmed");
    const before = [await at(screw.id), await at(sub.id)];
    await fails(produce(base, late.id), /insuficiente/);
    assert.deepEqual([await at(screw.id), await at(sub.id), n((await mo(late.id)).producedQty)], [...before, 0]);
    await produce(base, late.id, 2);
    assert.deepEqual((await closeProduction(base, late.id, "Se acabó el tornillo")), { made: 2 });
    assert.equal((await mo(late.id)).status, "done");
    assert.ok(!(await materialsPlan(base)).some((r) => r.orders.includes(late.number) || r.orders.includes(early.number)));
    console.log("5. cancelar sin producir, cierre por lo hecho y falta de material sin movimientos a medias: ok");

    // 6. Desarme: devuelve componentes en la proporción consumida, entero en unidades
    await fails(unbuild(base, m1.id, 1.5), /entera/);
    const sBefore = await at(screw.id), subBefore = await at(sub.id);
    await unbuild(base, m1.id, 1);
    assert.deepEqual([await at(screw.id), await at(sub.id)], [sBefore + 2, subBefore - 1]);
    await fails(unbuild(base, m1.id, 5), /Solo se pueden desarmar 4/);
    console.log("6. desarme proporcional y sin pasar de lo producido: ok");

    // 7. Cantidades calculadas: en unidades enteras se piden completas; en kg se respetan decimales
    const r1 = await createProduction(base, { productId: sub.id, quantity: 2.4, roundUp: true });
    assert.equal(n(r1.quantity), 3);
    await createBom(base, { productId: paste.id, lines: [{ componentId: resin.id, quantity: 0.25 }] });
    assert.equal(n((await createProduction(base, { productId: paste.id, quantity: 2.5 })).quantity), 2.5);
    await closeProduction(base, r1.id, "prueba").catch(() => undefined);
    await db.productionOrder.updateMany({ where: { id: r1.id }, data: { status: "canceled" } });
    await db.productionOrder.updateMany({ where: { productId: paste.id }, data: { status: "canceled" } });
    console.log("7. faltantes calculados se redondean hacia arriba en unidades; kg con decimales: ok");

    // 8. Desde pedido de venta: crea la orden ligada solo por lo que falta y no la duplica
    const customer = await db.customer.create({ data: { organizationId: o.id, name: "Cliente" } });
    const so = await createSalesOrder(base, { customerId: customer.id, warehouseId: wh.id, lines: [{ productId: fin.id, description: "Estante", quantity: 9, unitPrice: 50000 }] });
    const short = (await orderShortages(base, so.id)).find((r) => r.productId === fin.id)!;
    assert.deepEqual([short.pending, short.shortage, short.canProduce], [9, 6, true]);
    const made = await produceForOrder(base, so.id);
    assert.equal(made.created.length, 1);
    const linked = await db.productionOrder.findFirstOrThrow({ where: { salesOrderId: so.id } });
    assert.deepEqual([n(linked.quantity), linked.origin], [6, so.number]);
    await fails(produceForOrder(base, so.id), /No hay faltantes/);
    console.log("8. desde pedido: orden ligada por el faltante y sin duplicar: ok");

    // 9. Planificación: el subensamble que falta se fabrica, el resto se reporta sin proveedor
    await go(owner, linked.id, "draft", "confirmed");
    const plan = await materialsPlan(base);
    assert.ok(plan.some((r) => r.productId === sub.id), JSON.stringify(plan.map((r) => [r.name, r.required, r.shortage, r.orders])));
    const out = await buyShortages(base, { canProduce: true });
    assert.ok(out.some((x) => x.startsWith("Soporte: 3 ") && x.includes("producción")), out.join(" / "));
    console.log("9. planificación: subensamble faltante va a producción: ok");

    // 10. Bodega con responsable: la producción consume y entrega sin pedir permiso al responsable
    await db.warehouse.update({ where: { id: wh.id }, data: { receiverIds: [keeper.id] } });
    const m3 = await createProduction(base, { productId: sub.id, quantity: 1, warehouseId: wh.id });
    await go(owner, m3.id, "draft", "confirmed");
    await produce(base, m3.id);
    assert.equal((await mo(m3.id)).status, "done");
    await unbuild(base, m3.id, 1);
    await db.warehouse.update({ where: { id: wh.id }, data: { receiverIds: [] } });
    console.log("10. bodega con responsable: consumo, ingreso y desarme de producción no se bloquean: ok");

    // 11. Archivar lista: las órdenes creadas con ella conservan sus componentes
    await archiveBom(base, bomFin.id);
    assert.equal((await mo(m2.id)).components.length, 2);
    await fails(createProduction(base, { productId: fin.id, quantity: 1 }), /lista de materiales/);
    void bomSub;
    console.log("11. lista archivada: no se fabrica con ella y las órdenes viejas conservan componentes: ok");

    // 12. Planta: moldes, corridas (no mueven inventario), tiempos e informe
    const machine = await db.workCenter.create({ data: { organizationId: o.id, code: "INY", name: "Inyectora", kind: "MACHINE" } });
    const mold = await createMold(base, { code: "m-1", name: "Tapa" });
    const ch = await mountMold(base, { workCenterId: machine.id, moldId: mold.id });
    await fails(mountMold(base, { workCenterId: machine.id, moldId: mold.id }), /ya tiene un molde/);
    await unmountMold(base, ch.id);
    await fails(unmountMold(base, ch.id), /ya fue cerrado/);
    const day = todayKey();
    const f = (v: Record<string, string>) => (k: string) => v[k] ?? "";
    const stockBefore = await at(sub.id);
    const run = await createProductionRun(base, f({ productionDate: day, startTime: "22:00", endTime: "02:00", workCenterId: machine.id, operatorId: admin.id, productionId: m1.id, material: "PP", produced: "100", damaged: "3", nonConforming: "2", injectionWeight: "50", pieceWeight: "10", cycle: "30", temperature: "200" }));
    await fails(createProductionRun(base, f({ productionDate: day, startTime: "08:00", endTime: "09:00", workCenterId: machine.id, operatorId: admin.id, orderNumber: "X", productId: sub.id, material: "PP", produced: "1.5", injectionWeight: "1", pieceWeight: "1", cycle: "1", temperature: "1" })), /producidas/);
    const asm = await createAssemblyRun(base, f({ productionDate: day, startTime: "08:00", endTime: "10:00", workCenterId: wc.id, productId: sub.id, leaderId: admin.id, orderNumber: "OP-X", assembled: "40", defective: "2", workerCount: "2" }));
    assert.equal(asm.laborHours, 4);
    await db.productionRun.delete({ where: { id: run.id } });
    assert.equal(await at(sub.id), stockBefore);
    const op = await createStandardOperation(base, { code: "atornillar", name: "Atornillar", family: "soporte", standardSeconds: 30 });
    await createTimeEntry(base, f({ workDate: day, startTime: "08:00", endTime: "09:00", operationId: op.id, quantity: "100", operatorId: admin.id }));
    await fails(createTimeEntry(base, f({ workDate: day, startTime: "08:30", endTime: "09:30", operationId: op.id, quantity: "10", operatorId: admin.id })), /se cruza/);
    await fails(createTimeEntry(base, f({ workDate: day, startTime: "10:00", endTime: "11:00", operationId: op.id, quantity: "10", operatorId: "otro" })), /persona activa/);
    await fails(createReport(base, "manufacturing", { from: "2026-02-31", to: day }), /Fecha inválida/);
    const rep = await createReport(base, "manufacturing", { from: day, to: day, notes: "Cierre" });
    const k = rep.kpis as Record<string, number>;
    assert.deepEqual([k.corridas, k.unidadesEnsambladas, k.unidadesBuenas, k.cambiosCompletados], [1, 40, 38, 1]);
    console.log("12. planta: un molde por máquina, corridas sin mover inventario, tiempos sin cruces e informe con fechas válidas: ok");

    // 13. Cuadre final: ninguna existencia negativa y cada orden consumió lista × producido
    assert.equal(await db.stockQuant.count({ where: { quantity: { lt: 0 } } }), 0);
    for (const m of await db.productionOrder.findMany({ where: { producedQty: { gt: 0 } }, include: { components: true } })) {
      for (const c of m.components) assert.equal(n(c.consumed), Math.round((n(c.required) * n(m.producedQty) / n(m.quantity)) * 1000) / 1000, `${m.number}: consumo descuadrado`);
    }
    console.log("13. cuadre: sin negativos y consumo = lista × producido en todas las órdenes: ok");
    console.log("Manufactura a fondo: todos los escenarios pasaron");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
