import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { ensureBaseRoles, applyTemplate } from "@/lib/templates/apply";
import { createTransfer, createWarehouse, operationType, qtyAt, quickMove, transferBetweenWarehouses, validateTransfer } from "@/lib/apps/stock";
import { createProduct } from "@/lib/apps/inventory";
import { lotStock, parseLotText } from "@/lib/apps/lots";
import { createBom, createProduction, produce } from "@/lib/apps/manufacturing";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";

/** Lotes y números de serie: entradas, salidas FEFO, series únicas, existencia "sin lote", traslados y producción. */
let n = 0;
const ok = (m: string) => { n++; console.log(`✔ ${m}`); };
async function rejects(p: Promise<unknown>, re: RegExp, m: string) { await assert.rejects(p, (e: Error) => re.test(e.message), m); ok(m); }

async function main() {
  await prisma.organization.deleteMany({ where: { slug: "test-lots" } });
  const o = await prisma.organization.create({ data: { slug: "test-lots", name: "Test Lotes", status: "ACTIVE" } });
  const u = await prisma.user.upsert({ where: { email: "test-f1@x.co" }, update: {}, create: { email: "test-f1@x.co", name: "Tester", passwordHash: "x" } });
  const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: u.id };
  await ensureBaseRoles(base);
  const ctx = { ...base, user: { ...u, isPlatformAdmin: false }, role: { id: "x", key: "OWNER", name: "x" }, can: () => true, restricted: () => false, hasModule: () => true } as unknown as OrgContext;
  const wh = await createWarehouse(ctx, { code: "PLT", name: "Planta" });
  const wh2 = await createWarehouse(ctx, { code: "ALM", name: "Almacén" });
  await applyTemplate(ctx, "manufacturing");
  const loc = wh.stockLocationId!;
  const receipt = async (productId: string, quantity: number, lots?: { name: string; qty: number; expiresAt?: Date }[]) => {
    const t = await createTransfer(ctx, { operationTypeId: (await operationType(ctx, wh.id, "RECEIPT")).id, lines: [{ productId, quantity }] });
    const line = await ctx.db.transferLine.findFirstOrThrow({ where: { transferId: t.id } });
    await validateTransfer(ctx, t.id, undefined, lots ? { lots: { [line.id]: lots } } : {});
    return { t, line };
  };
  const delivery = async (productId: string, quantity: number, lots?: { name: string; qty: number }[]) => {
    const t = await createTransfer(ctx, { operationTypeId: (await operationType(ctx, wh.id, "DELIVERY")).id, lines: [{ productId, quantity }] });
    const line = await ctx.db.transferLine.findFirstOrThrow({ where: { transferId: t.id } });
    return { t, line, run: () => validateTransfer(ctx, t.id, undefined, lots ? { lots: { [line.id]: lots } } : {}) };
  };
  const lotQty = async (productId: string, name: string, locationId = loc) => {
    const lot = await ctx.db.stockLot.findFirst({ where: { productId, name } });
    return lot ? Number((await ctx.db.lotQuant.findFirst({ where: { lotId: lot.id, locationId } }))?.quantity ?? 0) : null;
  };

  // Texto de lotes
  assert.deepEqual(parseLotText("L1:5, L2:3", "lot", 8), [{ name: "L1", qty: 5 }, { name: "L2", qty: 3 }]);
  assert.deepEqual(parseLotText("L9", "lot", 7), [{ name: "L9", qty: 7 }]);
  assert.deepEqual(parseLotText("SN1\nSN2", "serial", 2), [{ name: "SN1", qty: 1 }, { name: "SN2", qty: 1 }]);
  assert.throws(() => parseLotText("A, B", "lot", 4), /cantidad del lote/);
  ok("Lectura de lotes: 'L1:5, L2:3', un lote toma todo, series una por línea");

  // 1) Entrada con lotes y vencimiento
  const resin = await createProduct(ctx, { sku: "PP", name: "Polipropileno", tracking: "lot" });
  await receipt(resin.id, 30, [{ name: "R-ENE", qty: 10, expiresAt: new Date("2027-01-31") }, { name: "R-MAR", qty: 20, expiresAt: new Date("2027-03-31") }]);
  assert.equal(await lotQty(resin.id, "R-ENE"), 10);
  assert.equal(await lotQty(resin.id, "R-MAR"), 20);
  assert.equal(await qtyAt(ctx, resin.id, loc), 30);
  assert.equal(await ctx.db.stockMovement.count({ where: { productId: resin.id, lotId: { not: null } } }), 2);
  ok("Recepción con dos lotes y vencimiento: existencia por lote y un movimiento trazable por lote");

  // 2) Entrada sin lotes → lote automático con el número de la transferencia
  const { t: rAuto } = await receipt(resin.id, 5);
  assert.equal(await lotQty(resin.id, rAuto.number), 5);
  ok("Recepción sin lote: se crea el lote con el número de la transferencia");

  // 3) Salida sin lotes → FEFO (vence primero)
  const d1 = await delivery(resin.id, 12);
  await d1.run();
  assert.equal(await lotQty(resin.id, "R-ENE"), 0);
  assert.equal(await lotQty(resin.id, "R-MAR"), 18);
  const d1line = await ctx.db.transferLine.findUniqueOrThrow({ where: { id: d1.line.id } });
  assert.deepEqual((d1line.lots as { name: string; qty: number }[]).map((x) => `${x.name}:${x.qty}`), ["R-ENE:10", "R-MAR:2"]);
  ok("Despacho sin lotes: sale primero lo que vence antes (FEFO) y queda registrado en la línea");

  // 4) Lote explícito sin existencia suficiente → error y nada se mueve
  const d2 = await delivery(resin.id, 6, [{ name: rAuto.number, qty: 6 }]);
  await rejects(d2.run(), /tiene 5 en el origen/, "Despachar más de lo que tiene un lote elegido se rechaza");
  assert.equal(await qtyAt(ctx, resin.id, loc), 23);
  assert.equal((await ctx.db.transfer.findUniqueOrThrow({ where: { id: d2.t.id } })).status !== "done", true);
  ok("…y no se mueve nada (ni producto ni lotes)");
  const d3 = await delivery(resin.id, 4, [{ name: "R-MAR", qty: 3 }]);
  await rejects(d3.run(), /suman 3 y se mueven 4/, "Los lotes indicados deben sumar la cantidad movida");
  await rejects((await delivery(resin.id, 1, [{ name: "NO-EXISTE", qty: 1 }])).run(), /no existe/, "Un lote inexistente se rechaza en una salida");

  // 5) Series
  const pump = await createProduct(ctx, { sku: "BOMBA", name: "Bomba dosificadora", tracking: "serial" });
  const { t: rs } = await receipt(pump.id, 3);
  assert.equal(await ctx.db.stockLot.count({ where: { productId: pump.id } }), 3);
  assert.equal(await lotQty(pump.id, `${rs.number}-0002`), 1);
  ok("Recepción de 3 unidades con serie: se generan 3 series únicas");
  await receipt(pump.id, 2, [{ name: "SN-A", qty: 1 }, { name: "SN-B", qty: 1 }]);
  await rejects(receipt(pump.id, 1, [{ name: "SN-A", qty: 1 }]), /ya está en inventario/, "Una serie que ya está en inventario no puede volver a entrar");
  await rejects(receipt(pump.id, 1.5), /cantidad debe ser entera/, "Un producto con serie solo admite cantidades enteras");
  await rejects(receipt(pump.id, 2, [{ name: "SN-C", qty: 2 }]), /una unidad/, "Cada serie es una unidad");
  const ds = await delivery(pump.id, 1, [{ name: "SN-B", qty: 1 }]);
  await ds.run();
  assert.equal(await lotQty(pump.id, "SN-B"), 0);
  await receipt(pump.id, 1, [{ name: "SN-B", qty: 1 }]);
  assert.equal(await lotQty(pump.id, "SN-B"), 1);
  ok("Una serie despachada puede volver a entrar (devolución) y sigue siendo la misma");

  // 6) Existencia previa al seguimiento → "sin lote"
  const glue = await createProduct(ctx, { sku: "PEG", name: "Pegante", stock: 8 });
  await ctx.db.product.update({ where: { id: glue.id }, data: { tracking: "lot" } });
  await receipt(glue.id, 4, [{ name: "G1", qty: 4 }]);
  let ls = await lotStock(ctx, glue.id);
  assert.equal(ls.untracked, 8);
  assert.equal(ls.total, 12);
  await (await delivery(glue.id, 6)).run();
  ls = await lotStock(ctx, glue.id);
  assert.equal(await lotQty(glue.id, "G1"), 0);
  assert.equal(ls.untracked, 6);
  ok("Al activar el seguimiento, la existencia previa queda 'sin lote' y se usa cuando no alcanzan los lotes");

  // 7) Traslado entre almacenes conserva el lote
  await transferBetweenWarehouses(ctx, { productId: resin.id, fromWarehouseId: wh.id, toWarehouseId: wh2.id, quantity: 5, validate: true });
  const movedLots = await ctx.db.lotQuant.findMany({ where: { productId: resin.id, locationId: wh2.stockLocationId!, quantity: { gt: 0 } }, include: { lot: true } });
  assert.equal(movedLots.reduce((s, q) => s + Number(q.quantity), 0), 5);
  assert.equal(movedLots[0].lot.name, "R-MAR");
  ok("Traslado entre almacenes: el lote viaja con la mercancía");

  // 8) Ajustes rápidos y POS siguen funcionando con productos con lote
  await quickMove(ctx, resin.id, "OUT", 2, "Merma");
  assert.equal(await lotStock(ctx, resin.id, loc).then((x) => x.total), 16);
  ok("Salida rápida (merma) descuenta lotes por FEFO");

  // 9) Producción: consume componentes por FEFO y el terminado sale con lote de la transferencia
  const tank = await createProduct(ctx, { sku: "TQ", name: "Tanque", tracking: "lot" });
  await createBom(ctx, { productId: tank.id, lines: [{ componentId: resin.id, quantity: 2 }] });
  const mo = await createProduction(ctx, { productId: tank.id, quantity: 3, warehouseId: wh.id });
  const wf = await getWorkflow(ctx.db, "production");
  await executeTransition(ctx, "production", mo.id, wf!.transitions.find((t) => t.toKey === "confirmed")!.id);
  await produce(ctx, mo.id, 3);
  const tankLots = await ctx.db.stockLot.findMany({ where: { productId: tank.id } });
  assert.equal(tankLots.length, 1);
  assert.equal(await lotQty(tank.id, tankLots[0].name), 3);
  const consumed = await ctx.db.stockMovement.findMany({ where: { productId: resin.id, type: "CONSUME" } });
  assert.ok(consumed.length > 0 && consumed.every((m) => m.lotId));
  ok("Producción: componentes consumidos con su lote y terminado con lote propio");

  // 10) Aislamiento
  assert.equal(await tenantDb("otra-empresa").stockLot.count(), 0);
  ok("Lotes aislados por empresa");

  await prisma.organization.deleteMany({ where: { slug: "test-lots" } });
  console.log(`\nLotes y series: ${n} ✓`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
