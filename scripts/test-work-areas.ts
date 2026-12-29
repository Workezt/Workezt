import "dotenv/config";
import assert from "node:assert/strict";
import { createProduct } from "@/lib/apps/inventory";
import { createBom, createProduction, produce, productionCost, workOrderAction } from "@/lib/apps/manufacturing";
import { areaCounts, areaQueue, centerLoad, centerLoads, checkCenter, plantMap, stepChoices } from "@/lib/apps/work-areas";
import { layoutPlant, plantRoutes } from "@/lib/apps/plant-map";
import type { ExecContext } from "@/lib/core/context";
import { tenantDb } from "@/lib/core/db";
import { orgPeople } from "@/lib/core/members";
import { prisma } from "@/lib/core/prisma";
import { applyStatus } from "@/lib/core/workflow";
import { applyTemplate } from "@/lib/templates/apply";

/** Áreas de trabajo: carga según capacidad, cola, quién y en qué máquina, costo, y centros sueltos como siempre. */
const SLUG = "test-work-areas", MAIL = "@test-work-areas.local";
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error & { errors?: Record<string, string> }) => { assert.match(e.errors ? Object.values(e.errors).join(" | ") : e.message, re); return true; });
const cleanup = async () => { await prisma.organization.deleteMany({ where: { slug: { startsWith: SLUG } } }); await prisma.user.deleteMany({ where: { email: { endsWith: MAIL } } }); };

async function main() {
  await cleanup();
  try {
    const company = async (suffix: string) => {
      const o = await prisma.organization.create({ data: { slug: SLUG + suffix, name: `Planta${suffix}`, status: "ACTIVE" } }), db = tenantDb(o.id);
      await applyTemplate({ orgId: o.id, db, actorId: null }, "manufacturing");
      const role = await db.role.findFirstOrThrow({ where: { key: "PRODUCTION" } });
      const person = async (name: string, status: "ACTIVE" | "DISABLED" = "ACTIVE") => {
        const u = await prisma.user.create({ data: { email: `${name}${suffix}${MAIL}`, name, passwordHash: "x" } });
        await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id, status: status as never } });
        return { orgId: o.id, db, actorId: u.id } as ExecContext & { actorId: string };
      };
      return { o, db, person };
    };
    const { o, db, person } = await company(""), other = await company("-b");
    const ana = await person("ana"), beto = await person("beto"), foreign = await other.person("ajeno");
    const center = (code: string, d: object = {}) => db.workCenter.create({ data: { organizationId: o.id, code, name: code, ...d } });
    const area = await center("CORTE", { kind: "AREA", capacity: 3, costPerHour: 12_000, memberIds: [ana.actorId, beto.actorId], alertDays: 1 });
    const m1 = await center("M1", { parentId: area.id, costPerHour: 60_000 }), m2 = await center("M2", { parentId: area.id }), off = await center("M3", { parentId: area.id, active: false });
    const loose = await center("SUELTO", { costPerHour: 6_000 });
    const strange = await other.db.workCenter.create({ data: { organizationId: other.o.id, code: "X", name: "X", kind: "AREA" } });

    // ── Reglas al guardar ──
    await fails(checkCenter(ana, { id: area.id, kind: "GENERAL" }), /tiene centros dentro/);
    await fails(checkCenter(ana, { kind: "AREA", parentId: area.id }), /no puede ir dentro/);
    for (const parentId of [loose.id, strange.id, "no-existe"]) await fails(checkCenter(ana, { kind: "GENERAL", parentId }), /Elige un área activa/);
    await fails(checkCenter(ana, { kind: "AREA", memberIds: [foreign.actorId] }), /no está activa en la empresa/);
    await checkCenter(ana, { id: m1.id, kind: "GENERAL", parentId: area.id });

    // ── Carga: 24 h con 3 puestos de 8 h es 1 día; avisa solo si se configuró ──
    const load = (capacity: number, minutes: number, alertDays: number | null = null) => centerLoad({ capacity, hoursPerDay: 8, alertDays }, minutes);
    assert.deepEqual([load(3, 1440).days, load(1, 1440).days, load(1, 1440).saturated, load(1, 1440, 2).saturated, load(3, 1440, 1).saturated], [1, 3, false, true, false]);

    const raw = await createProduct(ana, { sku: "LAM", name: "Lámina", unit: "UND", cost: 100, stock: 1000 }), out = await createProduct(ana, { sku: "PZA", name: "Pieza", unit: "UND" });
    await createBom(ana, { productId: out.id, lines: [{ componentId: raw.id, quantity: 1 }], operations: [{ workCenterId: area.id, name: "Cortar", durationMinutes: 60 }, { workCenterId: m2.id, name: "Perforar", durationMinutes: 30 }, { workCenterId: loose.id, name: "Empacar", durationMinutes: 10 }] });
    const make = async (quantity: number, day: string) => {
      const mo = await createProduction(ana, { productId: out.id, quantity, scheduledAt: day });
      return { mo, ops: await db.workOrder.findMany({ where: { productionId: mo.id }, orderBy: { position: "asc" } }) };
    };
    const late = await make(10, "2027-02-20"), soon = await make(2, "2027-02-10");
    const loads = async () => centerLoads(ana, await db.workCenter.findMany());
    let l = await loads();
    assert.deepEqual([l.get(area.id)!.minutes, l.get(m2.id)!.minutes, l.get(m1.id)!.minutes, l.get(loose.id)!.minutes], [12 * 90, 12 * 30, 0, 120], "el área suma lo de sus máquinas, una sola vez");
    assert.equal((await centerLoads(foreign, await other.db.workCenter.findMany())).get(strange.id)!.minutes, 0);

    // ── Cola: solo órdenes confirmadas, por fecha programada, con lo que falta antes ──
    assert.equal((await areaQueue(ana, area.id)).total, 0);
    await fails(workOrderAction(ana, soon.ops[0].id, "start"), /no está en curso/);
    for (const x of [late, soon]) await applyStatus(ana, "production", x.mo.id, "confirmed", "prueba");
    let q = await areaQueue(ana, area.id);
    assert.deepEqual(q.pending.map((w) => [w.order.number, w.name, w.waiting.join()]), [[soon.mo.number, "Cortar", ""], [soon.mo.number, "Perforar", "Cortar"], [late.mo.number, "Cortar", ""], [late.mo.number, "Perforar", "Cortar"]]);
    assert.deepEqual([(await areaQueue(ana, area.id, 1)).pending.length, (await areaQueue(ana, area.id, 1)).total], [1, 4]);
    assert.equal((await areaQueue(ana, loose.id)).total, 2);
    const spy = await areaQueue(foreign, area.id); assert.equal(spy.total + spy.running.length + spy.done.length, 0, "otra empresa no ve la cola");

    // ── Quién y en qué máquina ──
    const cut = soon.ops[0].id;
    await fails(workOrderAction(ana, cut, "start", { machineId: loose.id }), /no está activa en el área/);
    await fails(workOrderAction(ana, cut, "start", { machineId: off.id }), /no está activa en el área/);
    await fails(workOrderAction(ana, cut, "start", { machineId: strange.id }), /no está activa en el área/);
    await fails(workOrderAction(ana, cut, "start", { operatorId: foreign.actorId }), /no está activa en la empresa/);
    await fails(workOrderAction(foreign, cut, "start"), /no encontrad|No record|not found/i);
    assert.equal((await db.workOrder.findUniqueOrThrow({ where: { id: cut } })).status, "pending", "un error no la inicia");
    const both = await Promise.allSettled([workOrderAction(ana, cut, "start", { machineId: m1.id, operatorId: beto.actorId }), workOrderAction(ana, cut, "start", { machineId: m1.id, operatorId: beto.actorId })]);
    assert.equal(both.filter((r) => r.status === "fulfilled").length, 1, "dos toques la inician una vez");
    q = await areaQueue(ana, area.id);
    assert.deepEqual([q.running.length, q.running[0].machineId, q.running[0].operatorId], [1, m1.id, beto.actorId]);
    l = await loads(); assert.deepEqual([l.get(area.id)!.minutes, l.get(m1.id)!.minutes], [12 * 90, 120], "la máquina muestra lo suyo sin duplicar el área");
    const choices = await stepChoices(ana, await db.workCenter.findMany({ orderBy: { code: "asc" } }), await orgPeople(ana));
    assert.deepEqual(choices(area.id).machines.map((m) => m.name), ["M1 (en uso)", "M2"]);
    assert.deepEqual(choices(area.id).operators.map((p) => p.name).sort(), ["ana", "beto"]);
    assert.deepEqual([choices(loose.id).machines, choices(loose.id).operators], [[], []], "un centro suelto no pregunta nada");

    // ── Mapa: conexiones según la ruta, sin repetir la máquina de un área, y sin ver otra empresa ──
    const plant = await plantMap(ana, await db.workCenter.findMany(), 1), inArea = plant.areas.get(area.id)!;
    assert.deepEqual(plant.links, [{ from: area.id, to: loose.id }]);
    assert.deepEqual([inArea.running.length, inArea.next.length, inArea.waiting, plant.areas.get(loose.id)!.waiting], [1, 1, 3, 2]);
    assert.deepEqual([(await plantMap(foreign, await other.db.workCenter.findMany())).links.length], [0]);
    const counts = await areaCounts(ana, await db.workCenter.findMany());
    assert.deepEqual([counts(area.id), counts(m2.id), counts(loose.id)], [{ running: 1, waiting: 3 }, { running: 0, waiting: 2 }, { running: 0, waiting: 2 }]);
    assert.deepEqual((await areaCounts(foreign, await db.workCenter.findMany()))(area.id), { running: 0, waiting: 0 });
    // Con reproceso (B vuelve a A) y un salto (A → C) termina, y las columnas siguen la ruta
    const r = plantRoutes([["A", "B", "C"], ["A", "C"], ["A", "B", "A", "B", "C"]]), box = layoutPlant(["A", "B", "C"].map((id) => ({ id, h: 100 })), r.links, r.rank);
    assert.ok(box.at.get("A")!.x < box.at.get("B")!.x && box.at.get("B")!.x < box.at.get("C")!.x);
    assert.equal(box.paths.length, 4); assert.ok(!box.paths.some((p) => /NaN|undefined/.test(p.d)));

    // ── Costo: la máquina con costo propio manda; sin él, el del área; los sueltos como siempre ──
    await db.workOrder.update({ where: { id: cut }, data: { startedAt: new Date(Date.now() - 30 * 60_000) } });
    await workOrderAction(ana, cut, "finish");
    const done = await db.workOrder.findUniqueOrThrow({ where: { id: cut } });
    assert.deepEqual([done.status, done.realMinutes, done.operatorId, done.doneById], ["done", 30, beto.actorId, ana.actorId]);
    assert.equal((await areaQueue(ana, area.id)).done.length, 1);
    const cost = await productionCost(ana, soon.mo.id); // Cortar 0,5 h × 60.000 + Perforar 1 h × 0 + Empacar 20 min × 6.000
    assert.equal(cost.laborReal, 32_000); assert.equal(cost.laborPlanned, 2 * 12_000 + 2_000, "lo previsto usa el costo del área");
    const pack = late.ops[2].id; await workOrderAction(ana, pack, "start"); await workOrderAction(ana, pack, "finish");
    const simple = await db.workOrder.findUniqueOrThrow({ where: { id: pack } });
    assert.deepEqual([simple.machineId, simple.operatorId, simple.status], [null, ana.actorId, "done"]);
    await produce(ana, soon.mo.id);
    assert.ok((await db.workOrder.findMany({ where: { productionId: soon.mo.id } })).every((w) => w.status === "done"), "terminar la orden cierra sus operaciones");
    console.log("✓ Áreas de trabajo: carga, cola, quién y en qué máquina, costo y centros sueltos");
  } finally { await cleanup(); }
}
main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e?.errors ?? "", e); await prisma.$disconnect(); process.exit(1); });
