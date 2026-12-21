import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { getEntity } from "@/lib/core/entities";
import { applyStatus, executeTransition, getWorkflow } from "@/lib/core/workflow";
import { applyTemplate } from "@/lib/templates/apply";
import { createProduct } from "@/lib/apps/inventory";
import { buyShortages, closeProduction, createBom, createProduction, produce, productionCost, workOrderAction } from "@/lib/apps/manufacturing";
import { createProductionRun, mountMold } from "@/lib/apps/plant";
import {
  completeMaintenanceOrder, consumePart, createEquipment, createMaintenanceOrder, createPart, createQuote, maintenanceCostByEquipment,
  maintenanceKpis, nextPreventiveDay, sendMoldToRepair, setQuoteStatus, startMaintenanceOrder, updateEquipment,
} from "@/lib/apps/maintenance";
import { createReport } from "@/lib/apps/ops-reports";
import { addDaysKey, civil, dayKey, instantRange, todayKey } from "@/lib/apps/ops-shared";
import { qtyAt } from "@/lib/apps/stock";

/**
 * Correcciones de Manufactura y Mantenimiento: cerrar/cancelar contra producir, mano de obra del cierre parcial,
 * desperdicio de la lista, corridas con el producto de la orden, preventivo sin corrimiento, tiempo muerto de fallas,
 * repuestos como consumo, molde a reparación todo o nada, cotizaciones, ficha del equipo e indicadores.
 */
const SLUG = "test-ops-mfg-mant", MAILS = ["jefe@test-ops-mfg-mant.local"];
const n = (v: unknown) => Number(v ?? 0);
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error & { errors?: Record<string, string> }) => {
  assert.match(e.errors ? Object.values(e.errors).join(" | ") : e.message, re);
  return true;
});
const sign = { resolution: "Listo", signatureData: "data:image/png;base64,AA", signedByName: "Recibe", executorSignatureData: "data:image/png;base64,AA", executorName: "Técnico" };

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: { in: MAILS } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Correcciones planta y mantenimiento", status: "ACTIVE" } });
  try {
    const admin = await prisma.user.create({ data: { email: MAILS[0], name: "Jefe", passwordHash: "x" } });
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: admin.id };
    const ctx = { ...base, user: { ...admin, isPlatformAdmin: false }, can: () => true, restricted: () => false, hasModule: () => true } as unknown as OrgContext;
    await applyTemplate(ctx, "manufacturing", ["sales"]);
    const db = base.db;
    const role = await db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    await db.membership.create({ data: { organizationId: o.id, userId: admin.id, roleId: role.id } });
    const wh = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });
    const at = (productId: string) => qtyAt(base, productId, wh.stockLocationId!);
    const mo = (id: string) => db.productionOrder.findUniqueOrThrow({ where: { id }, include: { components: true, workOrders: { orderBy: { position: "asc" } } } });
    const confirm = (id: string) => applyStatus(ctx, "production", id, "confirmed", "prueba");

    const sheet = await createProduct(ctx, { sku: "LAM", name: "Lámina", unit: "UND", cost: 1000, stock: 500 });
    const fin = await createProduct(ctx, { sku: "MES", name: "Mesa", unit: "UND", cost: 0 });
    const other = await createProduct(ctx, { sku: "SIL", name: "Silla", unit: "UND", cost: 0 });
    const wc = await db.workCenter.create({ data: { organizationId: o.id, code: "ENS", name: "Ensamble", kind: "ASSEMBLY", costPerHour: 60000 } });
    const bom = await createBom(base, {
      productId: fin.id, lines: [{ componentId: sheet.id, quantity: 2, scrapPct: 5 }],
      operations: [{ workCenterId: wc.id, name: "Cortar", durationMinutes: 60 }, { workCenterId: wc.id, name: "Armar", durationMinutes: 60 }],
    });

    // 1. Desperdicio de la lista: 10 mesas × 2 láminas × 1,05 = 21; las listas viejas quedan en 0
    assert.equal(n((await db.bomLine.findFirstOrThrow({ where: { bomId: bom.id } })).scrapPct), 5);
    const m1 = await createProduction(base, { productId: fin.id, quantity: 10, warehouseId: wh.id });
    assert.equal(n((await mo(m1.id)).components[0].required), 21);
    await fails(createBom(base, { productId: other.id, lines: [{ componentId: sheet.id, quantity: 1, scrapPct: 120 }] }), /0 a 100/);
    const plain = await createBom(base, { productId: other.id, lines: [{ componentId: sheet.id, quantity: 1 }] });
    assert.equal(n((await db.bomLine.findFirstOrThrow({ where: { bomId: plain.id } })).scrapPct), 0);
    console.log("1. desperdicio por línea: la orden pide de más y las listas sin desperdicio quedan en 0: ok");

    // 2. Cierre parcial: solo carga la mano de obra trabajada y el costo al inventario queda rotulado aparte
    await confirm(m1.id);
    const [op1, op2] = (await mo(m1.id)).workOrders;
    await workOrderAction(base, op1.id, "start");
    await db.workOrder.update({ where: { id: op1.id }, data: { startedAt: new Date(Date.now() - 30 * 60000) } });
    await workOrderAction(base, op1.id, "finish");
    assert.equal((await mo(m1.id)).status, "in_progress");
    await produce(base, m1.id, 4);
    assert.deepEqual(await closeProduction(base, m1.id, "Se acabó la madera"), { made: 4 });
    const closed = await mo(m1.id);
    assert.equal(closed.status, "done");
    assert.ok(closed.workOrders.every((w) => w.status === "done"), "las operaciones quedan cerradas");
    assert.equal(closed.workOrders[1].realMinutes, 0, "la operación que no empezó no carga tiempo");
    assert.equal(op2.id, closed.workOrders[1].id);
    const cost = await productionCost(base, m1.id);
    assert.equal(cost.laborReal, 30000, "solo los 30 minutos trabajados a 60.000/h");
    assert.equal(cost.unitInventory, Math.round((cost.materialsUsed / 4) * 100) / 100);
    assert.equal(cost.unitReal, Math.round(((cost.materialsUsed + 30000) / 4) * 100) / 100);
    console.log("2. cierre parcial: operaciones cerradas con lo trabajado, mano de obra real y costo de inventario rotulado: ok");

    // 3. Cerrar/cancelar contra producir
    await fails(produce(base, m1.id, 1), /confirmada o en proceso/);
    const m2 = await createProduction(base, { productId: fin.id, quantity: 5, warehouseId: wh.id });
    await confirm(m2.id);
    await produce(base, m2.id, 1);
    const wf = (await getWorkflow(db, "production"))!;
    const cancelT = wf.transitions.find((t) => t.fromKey === "in_progress" && t.toKey === "canceled");
    if (cancelT) await fails(executeTransition(ctx, "production", m2.id, cancelT.id), /unidades producidas/);
    // Lectura vieja: quien creyó que estaba en 0 no la cancela; quien creyó que seguía confirmada no la cambia
    await fails(getEntity("production").setStatus!(db, m2.id, "canceled", "in_progress"), /unidades producidas/);
    await fails(getEntity("production").setStatus!(db, m2.id, "done", "confirmed"), /cambió mientras tanto/);
    assert.equal((await mo(m2.id)).status, "in_progress");
    // Un cambio automático a «en proceso» no reabre una orden terminada
    await closeProduction(base, m2.id, "Basta");
    await applyStatus(ctx, "production", m2.id, "in_progress", "prueba", "confirmed");
    assert.equal((await mo(m2.id)).status, "done");
    // A la vez: producir y cerrar una orden sin producción. Nunca queda cancelada con unidades hechas.
    for (let i = 0; i < 3; i++) {
      const race = await createProduction(base, { productId: fin.id, quantity: 2, warehouseId: wh.id });
      await confirm(race.id);
      const stock = await at(fin.id);
      await Promise.allSettled([produce(base, race.id, 2), closeProduction(base, race.id, "Carrera")]);
      const r = await mo(race.id);
      assert.ok(["done", "canceled"].includes(r.status), `estado final ${r.status}`);
      if (r.status === "canceled") assert.equal(n(r.producedQty), 0, "cancelada sin unidades");
      assert.equal(await at(fin.id), stock + n(r.producedQty), "el inventario cuadra con lo producido");
    }
    console.log("3. cerrar, cancelar y producir a la vez: no se cancela con producción ni se reabre lo cerrado: ok");

    // 4. Corridas de inyección: el producto debe ser el de la orden
    const machine = await db.workCenter.create({ data: { organizationId: o.id, code: "INY", name: "Inyectora", kind: "MACHINE" } });
    const f = (v: Record<string, string>) => (k: string) => v[k] ?? "";
    const runData = { productionDate: todayKey(), startTime: "08:00", endTime: "10:00", workCenterId: machine.id, operatorId: admin.id, productionId: m2.id, material: "PP", produced: "10", injectionWeight: "5", pieceWeight: "1", cycle: "30", temperature: "200" };
    await fails(createProductionRun(base, f({ ...runData, productId: other.id })), /no es el de la orden/);
    assert.equal((await createProductionRun(base, f({ ...runData, productId: fin.id }))).productId, fin.id);
    console.log("4. corrida de inyección con el producto de la orden: ok");

    // 5. Faltantes: sin permiso de producir no se crean órdenes de producción
    const before = await db.productionOrder.count();
    const big = await createProduction(base, { productId: fin.id, quantity: 1000, warehouseId: wh.id });
    await confirm(big.id);
    const sub = await createProduct(ctx, { sku: "SUB", name: "Subensamble", unit: "UND", cost: 0 });
    await createBom(base, { productId: sub.id, lines: [{ componentId: sheet.id, quantity: 1 }] });
    await createBom(base, { productId: fin.id, lines: [{ componentId: sub.id, quantity: 1 }] });
    const big2 = await createProduction(base, { productId: fin.id, quantity: 5, warehouseId: wh.id });
    await confirm(big2.id);
    await buyShortages(base, { canProduce: false });
    assert.equal(await db.productionOrder.count(), before + 2, "sin Manufactura no se crea producción");
    console.log("5. faltantes sin Manufactura no crean órdenes de producción: ok");

    // 6. Ficha del equipo
    const supplier = await db.supplier.create({ data: { organizationId: o.id, name: "Haitian Colombia" } });
    const press = await createEquipment(base, {
      name: "Inyectora 250", code: "iny-250", type: "MACHINE", brand: "Haitian", model: "MA2500", serial: "SN-1", supplierId: supplier.id,
      purchaseDate: "2024-01-15", purchaseCost: "250000000", warrantyEnd: "2026-01-15", criticality: "HIGH", meterUnit: "horas", meterReading: "1520.5", notes: "Aceite ISO 46",
    });
    assert.deepEqual([press.brand, press.model, press.serial, press.supplierId, dayKey(press.purchaseDate!), n(press.purchaseCost), press.criticality, press.meterUnit, n(press.meterReading)],
      ["Haitian", "MA2500", "SN-1", supplier.id, "2024-01-15", 250000000, "HIGH", "horas", 1520.5]);
    await fails(updateEquipment(base, press.id, { name: "x", code: "X", type: "MACHINE", purchaseDate: "2024-01-15", warrantyEnd: "2023-01-01" }), /garantía/);
    await fails(updateEquipment(base, press.id, { name: "x", code: "X", type: "MACHINE", criticality: "CRITICA" }), /criticidad/i);
    await fails(updateEquipment(base, press.id, { name: "x", code: "X", type: "MACHINE", meterUnit: "litros" }), /medidor/);
    const minimal = await createEquipment(base, { name: "Compresor", code: "CMP", type: "MACHINE" });
    assert.deepEqual([minimal.criticality, minimal.brand, minimal.purchaseCost], ["MEDIUM", null, null]);
    console.log("6. ficha del equipo: marca, serie, proveedor, compra, garantía, criticidad y medidor: ok");

    // 7. Falla: el tiempo muerto se cuenta desde que se reportó (el equipo quedó detenido), no desde que se empezó
    const fix = await createMaintenanceOrder(base, { equipmentId: press.id, type: "CORRECTIVE", priority: "HIGH", description: "Fuga" });
    await db.maintenanceOrder.update({ where: { id: fix.id }, data: { reportedAt: new Date(Date.now() - 180 * 60000) } });
    await startMaintenanceOrder(base, fix.id);
    // Repuestos: solo los marcados como repuesto; salen como consumo de la orden (no como ajuste)
    const oil = await createPart(base, { name: "Aceite", code: "ACE", category: "Repuesto", stock: 10, minStock: 1 });
    await fails(consumePart(base, fix.id, sheet.id, 1, wh.id), /no está marcado como repuesto/);
    const t = await consumePart(base, fix.id, oil.id, 2, wh.id);
    const moved = await db.transfer.findUniqueOrThrow({ where: { id: t.id } });
    assert.equal((await db.location.findUniqueOrThrow({ where: { id: moved.destLocationId } })).kind, "PRODUCTION");
    const mv = await db.stockMovement.findFirstOrThrow({ where: { transferId: t.id } });
    assert.equal(mv.type, "CONSUME");
    assert.match(mv.reference ?? "", new RegExp(`mantenimiento ${fix.number}`));
    assert.equal(await at(oil.id), 8);
    await completeMaintenanceOrder(base, fix.id, sign);
    const fixed = await db.maintenanceOrder.findUniqueOrThrow({ where: { id: fix.id } });
    assert.ok(Math.abs(fixed.downtimeMinutes! - 180) <= 1, `tiempo muerto ${fixed.downtimeMinutes}`);
    console.log("7. falla: tiempo muerto desde el reporte; repuestos solo de la lista y como consumo de la orden: ok");

    // 8. Preventivo: el siguiente sale de la fecha programada (no de hoy), salta al futuro y no se duplica
    const today = todayKey();
    assert.equal(nextPreventiveDay(civil(addDaysKey(today, -10)), 30), addDaysKey(today, 20));
    assert.equal(nextPreventiveDay(civil(addDaysKey(today, -45)), 30), addDaysKey(today, 15));
    assert.equal(nextPreventiveDay(civil(addDaysKey(today, -60)), 30), today);
    assert.equal(nextPreventiveDay(null, 7), addDaysKey(today, 7));
    const prev = await createMaintenanceOrder(base, { equipmentId: minimal.id, type: "PREVENTIVE", priority: "LOW", description: "Cambio de filtro", scheduledAt: addDaysKey(today, -10), repeatDays: 30 });
    await startMaintenanceOrder(base, prev.id);
    await completeMaintenanceOrder(base, prev.id, sign);
    const next = await db.maintenanceOrder.findFirstOrThrow({ where: { equipmentId: minimal.id, status: "PENDING", type: "PREVENTIVE" } });
    assert.equal(dayKey(next.scheduledAt!), addDaysKey(today, 20));
    const prevDowntime = (await db.maintenanceOrder.findUniqueOrThrow({ where: { id: prev.id } })).downtimeMinutes;
    assert.ok(prevDowntime !== null && prevDowntime <= 1, "un preventivo cuenta desde que empezó");
    // Otra orden del mismo plan pendiente: al completar una copia no se crea un tercero
    const copy = await createMaintenanceOrder(base, { equipmentId: minimal.id, type: "PREVENTIVE", priority: "LOW", description: "Cambio de filtro", scheduledAt: today, repeatDays: 30 });
    await startMaintenanceOrder(base, copy.id);
    await completeMaintenanceOrder(base, copy.id, sign);
    assert.equal(await db.maintenanceOrder.count({ where: { equipmentId: minimal.id, status: "PENDING", type: "PREVENTIVE" } }), 1, "no se duplica el siguiente");
    console.log("8. preventivo: fecha programada + frecuencia, salta al futuro y sin duplicados: ok");

    // 9. Molde a reparación: reutiliza el equipo creado a mano con su código, código ocupado por otro molde, todo o nada
    const moldA = await db.mold.create({ data: { organizationId: o.id, code: "M1", name: "Tapa" } });
    const manual = await createEquipment(base, { name: "Molde tapa (a mano)", code: "MOL-M1", type: "MOLD" });
    const r1 = await sendMoldToRepair(ctx, moldA.id);
    assert.ok(r1);
    assert.equal(r1.equipmentId, manual.id, "usa el equipo que ya tenía ese código");
    assert.equal((await db.equipment.findUniqueOrThrow({ where: { id: manual.id } })).moldId, moldA.id);
    assert.equal((await db.mold.findUniqueOrThrow({ where: { id: moldA.id } })).status, "MAINTENANCE");
    const moldB = await db.mold.create({ data: { organizationId: o.id, code: "M2", name: "Base" } });
    const moldC = await db.mold.create({ data: { organizationId: o.id, code: "M3", name: "Asa" } });
    await db.equipment.create({ data: { organizationId: o.id, code: "MOL-M2", name: "Molde de otro", type: "MOLD", moldId: moldC.id } });
    const r2 = await sendMoldToRepair(ctx, moldB.id);
    assert.equal((await db.equipment.findUniqueOrThrow({ where: { id: r2!.equipmentId } })).code, "MOL-M2-2");
    // Molde montado: no cambia de estado ni queda una orden suelta
    await mountMold(base, { workCenterId: machine.id, moldId: moldC.id });
    const ordersBefore = await db.maintenanceOrder.count();
    await fails(sendMoldToRepair(ctx, moldC.id), /montado/);
    assert.equal(await db.maintenanceOrder.count(), ordersBefore);
    assert.equal((await db.mold.findUniqueOrThrow({ where: { id: moldC.id } })).status, "IN_USE");
    console.log("9. molde a reparación: reutiliza el equipo, evita el código ocupado y es todo o nada: ok");

    // 10. Cotizaciones: pasos con sentido
    const q = await createQuote(base, { supplier: "Taller", description: "Rectificado", amount: 50000, maintenanceOrderId: fix.id });
    await fails(setQuoteStatus(base, q.id, "PURCHASED"), /Aprueba/);
    await setQuoteStatus(base, q.id, "APPROVED");
    await setQuoteStatus(base, q.id, "PURCHASED");
    await fails(setQuoteStatus(base, q.id, "REQUESTED"), /ya se compró/);
    const q2 = await createQuote(base, { supplier: "Taller", description: "Otro", amount: 1000 });
    await setQuoteStatus(base, q2.id, "REJECTED");
    await fails(setQuoteStatus(base, q2.id, "APPROVED"), /no pasa a/);
    await setQuoteStatus(base, q2.id, "REQUESTED");
    console.log("10. cotizaciones: comprada no vuelve atrás y solo se compra lo aprobado: ok");

    // 11. Indicadores en un periodo controlado (marzo de 2026, días de Bogotá)
    const e1 = await createEquipment(base, { name: "Torno", code: "TOR", type: "MACHINE" });
    const e2 = await createEquipment(base, { name: "Fresa", code: "FRE", type: "MACHINE" });
    const all = await db.equipment.findMany({ select: { id: true } });
    await db.equipment.updateMany({ where: { id: { in: all.map((x) => x.id) } }, data: { createdAt: new Date("2025-01-01T00:00:00Z") } });
    const mk = (d: Record<string, unknown>) => db.maintenanceOrder.create({ data: { organizationId: o.id, number: `K-${Math.random().toString(36).slice(2, 8)}`, priority: "MEDIUM", description: "x", reportedById: admin.id, ...d } as never });
    const a = await mk({ equipmentId: e1.id, type: "CORRECTIVE", status: "DONE", reportedAt: new Date("2026-03-05T15:00:00Z"), startedAt: new Date("2026-03-05T15:30:00Z"), completedAt: new Date("2026-03-05T17:00:00Z"), downtimeMinutes: 120 });
    await mk({ equipmentId: e1.id, type: "CORRECTIVE", status: "DONE", reportedAt: new Date("2026-03-06T01:00:00Z"), startedAt: new Date("2026-03-06T02:00:00Z"), completedAt: new Date("2026-03-06T05:00:00Z"), downtimeMinutes: 240 });
    await mk({ equipmentId: e2.id, type: "PREVENTIVE", status: "DONE", scheduledAt: civil("2026-03-10"), reportedAt: new Date("2026-03-01T15:00:00Z"), startedAt: new Date("2026-03-10T14:00:00Z"), completedAt: new Date("2026-03-10T15:00:00Z"), downtimeMinutes: 60 });
    await mk({ equipmentId: e2.id, type: "PREVENTIVE", status: "DONE", scheduledAt: civil("2026-03-12"), reportedAt: new Date("2026-03-01T15:00:00Z"), startedAt: new Date("2026-03-14T14:00:00Z"), completedAt: new Date("2026-03-14T15:00:00Z"), downtimeMinutes: 60 });
    await mk({ equipmentId: e2.id, type: "PREVENTIVE", status: "PENDING", scheduledAt: civil("2026-03-20"), reportedAt: new Date("2026-03-01T15:00:00Z") });
    // Costo: repuesto usado en la falla (movimiento de marzo) + cotización aprobada de marzo
    await db.maintenanceOrder.update({ where: { id: a.id }, data: { status: "IN_PROGRESS" } });
    await db.product.update({ where: { id: oil.id }, data: { cost: 15000 } });
    const used = await consumePart(base, a.id, oil.id, 2, wh.id);
    await db.transfer.update({ where: { id: used.id }, data: { doneAt: new Date("2026-03-05T16:00:00Z") } });
    await db.maintenanceOrder.update({ where: { id: a.id }, data: { status: "DONE" } });
    const qa = await createQuote(base, { supplier: "Taller", description: "Bobinado", amount: 70000, maintenanceOrderId: a.id });
    await setQuoteStatus(base, qa.id, "APPROVED");
    await db.maintenanceQuote.update({ where: { id: qa.id }, data: { createdAt: new Date("2026-03-05T18:00:00Z") } });

    const march = instantRange("2026-03-01", "2026-03-31");
    const k = await maintenanceKpis(base, march);
    assert.equal(k.mttrHoras, 3, "(2 h + 4 h) / 2");
    assert.equal(k.mtbfHoras, 10, "10 h entre la primera y la segunda falla del torno");
    const eqCount = await db.equipment.count();
    const expectAvail = Math.round(1000 * (1 - 8 / (31 * 24 * eqCount))) / 10;
    assert.equal(k.disponibilidadPct, expectAvail, "8 h detenidas sobre el tiempo de todos los equipos");
    assert.equal(k.preventivosProgramados, 3);
    assert.equal(k.cumplimientoPreventivoPct, 33.3, "1 de 3 a tiempo");
    assert.equal(k.costoMantenimiento, 2 * 15000 + 70000);
    const byEq = await maintenanceCostByEquipment(base, march);
    assert.deepEqual(byEq.map((c) => [c.equipmentId, c.parts, c.quotes, c.total]), [[e1.id, 30000, 70000, 100000]]);
    assert.equal(k.costoPorEquipo, 100000);
    console.log("11. indicadores: tiempo de reparación, tiempo entre fallas, disponibilidad, costo por equipo y cumplimiento preventivo: ok");

    // 12. Zona horaria: una falla a las 10 p. m. de Bogotá cuenta en su día (en UTC ya es el siguiente)
    await mk({ equipmentId: e1.id, type: "CORRECTIVE", status: "CANCELLED", reportedAt: new Date("2026-05-11T03:00:00Z") });
    const rep = await createReport(base, "maintenance", { from: "2026-05-10", to: "2026-05-10" });
    assert.equal((rep.kpis as Record<string, number>).correctivas, 1);
    const rep2 = await createReport(base, "maintenance", { from: "2026-05-11", to: "2026-05-11" });
    assert.equal((rep2.kpis as Record<string, number>).correctivas, 0);
    console.log("12. informes y tablero con días de Bogotá: ok");

    console.log("Correcciones de Manufactura y Mantenimiento: todos los escenarios pasaron");
  } finally {
    await cleanup();
  }
}

main().then(() => prisma.$disconnect()).catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
