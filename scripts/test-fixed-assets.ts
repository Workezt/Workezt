import "dotenv/config";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { dayDate, loadSetup, setLockDate, syncPostings, trialBalance } from "@/lib/apps/accounting";
import {
  createAsset, deleteAsset, disposeAsset, expectedAccumulated, listAssets, revertLastRun, runDepreciation, runStatus, schedule,
  serviceMonths, totalsByCategory, updateCategory,
} from "@/lib/apps/fixed-assets";

/**
 * Activos fijos: registro (consecutivo sin repetidos a la vez), compra contabilizada, depreciación mensual en línea
 * recta con prorrateo por días, tope en costo − residual, una corrida por mes (también con varias a la vez), meses en
 * orden, periodo cerrado, revertir la última corrida, menor cuantía en un mes, baja o venta con utilidad o pérdida y
 * asientos cuadrados. Ejecutar: npx tsx --env-file=.env scripts/test-fixed-assets.ts
 */
const SLUGS = ["test-fixed-assets-a", "test-fixed-assets-b"];

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  await prisma.fixedAssetDepLine.deleteMany(w);
  await prisma.fixedAssetDepRun.deleteMany(w);
  await prisma.fixedAsset.deleteMany(w);
  await prisma.fixedAssetCategory.deleteMany(w);
  await prisma.journalEntry.deleteMany(w);
  await prisma.account.deleteMany(w);
  await prisma.accountingConfig.deleteMany(w);
  await prisma.bill.deleteMany(w);
  await prisma.journal.deleteMany(w);
  await prisma.supplier.deleteMany(w);
  await prisma.sequence.deleteMany(w);
  await prisma.auditLog.deleteMany(w);
  await prisma.domainEvent.deleteMany(w);
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
}

async function assertAllBalanced(orgId: string) {
  const entries = await prisma.journalEntry.findMany({ where: { organizationId: orgId }, include: { lines: true } });
  for (const e of entries) {
    const d = e.lines.reduce((s, l) => s + Math.round(Number(l.debit) * 100), 0);
    const c = e.lines.reduce((s, l) => s + Math.round(Number(l.credit) * 100), 0);
    assert.equal(d, c, `El asiento ${e.number} no cuadra: ${d / 100} ≠ ${c / 100}`);
  }
  return entries.length;
}

const rejects = async (p: Promise<unknown>, re: RegExp, msg: string) => {
  try { await p; } catch (e) {
    const err = e as Error & { errors?: Record<string, string> };
    const text = err.errors ? Object.values(err.errors).join(" ") : err.message;
    assert.match(text, re, `${msg}: ${text}`);
    return;
  }
  assert.fail(`${msg}: debía fallar`);
};

function actionsRequirePermission() {
  const src = readFileSync("app/(app)/accounting/assets/actions.ts", "utf8");
  const fns = src.split(/export async function /).slice(1);
  assert.ok(fns.length >= 6);
  for (const f of fns) assert.match(f, /const ctx = await write\(\)/, `La acción ${f.slice(0, f.indexOf("("))} no valida permisos`);
  assert.match(src, /actionContext\("accounting\.write", "accounting"\)/);
  assert.match(src, /restricted\("deny:costs"\)/);
}

async function main() {
  actionsRequirePermission();
  console.log("1. permisos: toda acción exige accounting.write y bloquea «Ocultar costos»: ok");

  // ── Cálculo puro ──
  assert.equal(serviceMonths("2026-01-16", "2026-01-31"), 16 / 31);
  assert.equal(serviceMonths("2026-01-16", "2026-03-15"), 16 / 31 + 1 + 15 / 31);
  assert.equal(serviceMonths("2026-01-01", "2026-12-31"), 12);
  assert.equal(serviceMonths("2026-02-01", "2026-01-31"), 0);
  const pure = { inServiceDate: dayDate("2026-01-16"), cost: 6_000_000, salvageValue: 0, usefulLifeMonths: 60, oneMonth: false };
  const sch = schedule(pure);
  assert.equal(sch.length, 61, "Con primer mes parcial termina en el mes 61");
  assert.equal(Math.round(sch.reduce((s, r) => s + r.amount, 0) * 100), 600_000_000, "La tabla suma exactamente la base");
  assert.equal(sch[sch.length - 1].bookValue, 0);
  console.log("2. cálculo: prorrateo por días, tabla de 61 meses que suma la base exacta: ok");

  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test activos fijos", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra empresa", status: "ACTIVE" } });
  try {
    const db = tenantDb(o.id);
    const ctx: ExecContext = { orgId: o.id, db, actorId: null };
    const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };
    await syncPostings(ctx);
    const bank = await db.journal.findFirstOrThrow({ where: { type: "BANK" } });
    const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Tecnología SAS", taxId: "900123456-7" } });
    const setup = await loadSetup(ctx);
    const acc = async (code: string) => (await db.account.findFirst({ where: { code } }))?.id;

    // ── 3. Registro con compra de contado ──
    const pc = await createAsset(ctx, {
      name: "Portátil", categoryKey: "computers", acquisitionDate: "2026-01-10", inServiceDate: "2026-01-16", cost: 6_000_000,
      acquisition: "bank", journalId: bank.id, supplierId: sup.id,
    });
    assert.equal(pc.code, "AF-0001");
    assert.equal(pc.usefulLifeMonths, 60, "Cómputo: 5 años por defecto");
    assert.equal(pc.assetAccountId, await acc("1528"));
    assert.equal(pc.accumAccountId, await acc("1592"), "Sin subcuenta 159220 usa la 1592");
    assert.equal(pc.expenseAccountId, await acc("5160"));
    const acq = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "asset_acquisition", sourceId: pc.id }, include: { lines: true } });
    assert.equal(acq.date.toISOString().slice(0, 10), "2026-01-10");
    assert.equal(Number(acq.lines.find((l) => l.accountId === pc.assetAccountId)!.debit), 6_000_000);
    assert.equal(Number(acq.lines.find((l) => l.accountId === setup.roles.bank.id)!.credit), 6_000_000);
    // Edificio: la 1516 no está en el plan base → se crea
    const bld = await createAsset(ctx, { name: "Bodega", categoryKey: "buildings", acquisitionDate: "2026-01-01", inServiceDate: "2026-01-01", cost: 540_000_000, salvageValue: 0, acquisition: "payable", supplierId: sup.id });
    assert.equal(bld.usefulLifeMonths, 540);
    assert.ok(await acc("1516"), "Se crea la cuenta 1516");
    const bldEntry = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "asset_acquisition", sourceId: bld.id }, include: { lines: true } });
    assert.ok(bldEntry.lines.some((l) => l.accountId === setup.roles.payable.id && Number(l.credit) === 540_000_000 && l.partnerNit === "900123456"));
    // Reclasificación desde una factura de proveedor
    const bill = await db.bill.create({ data: { organizationId: o.id, number: "FP-1", supplierId: sup.id, subtotal: 1_200_000, tax: 228_000, total: 1_428_000, balance: 1_428_000, issuedAt: new Date("2026-01-05T15:00:00Z"), dueDate: new Date("2026-02-05T15:00:00Z") } });
    const desk = await createAsset(ctx, { name: "Escritorio", categoryKey: "furniture", acquisitionDate: "2026-01-05", inServiceDate: "2026-01-05", cost: 1_200_000, acquisition: "bill", billId: bill.id, usefulLifeMonths: 120 });
    const re = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "asset_acquisition", sourceId: desk.id }, include: { lines: true } });
    assert.ok(re.lines.some((l) => l.accountId === setup.roles.purchases.id && Number(l.credit) === 1_200_000), "Reclasifica desde compras (6205)");
    await rejects(createAsset(ctx, { name: "X", categoryKey: "computers", acquisitionDate: "2026-01-05", inServiceDate: "2026-01-01", cost: 1 }), /antes de comprarlo/, "Uso antes de la compra");
    await rejects(createAsset(ctx, { name: "X", categoryKey: "computers", acquisitionDate: "2026-01-05", inServiceDate: "2026-01-05", cost: 100, salvageValue: 100 }), /residual/, "Residual = costo");
    console.log("3. registro: AF-0001, cuentas por categoría (crea 1516), compra de contado, a crédito y reclasificación desde factura: ok");

    // ── 4. Consecutivo sin repetidos con registros a la vez ──
    const many = await Promise.all([1, 2, 3, 4, 5].map((i) => createAsset(ctx, { name: `Silla ${i}`, categoryKey: "furniture", acquisitionDate: "2026-01-20", inServiceDate: "2026-02-01", cost: 300_000 })));
    assert.equal(new Set(many.map((m) => m.code)).size, 5);
    assert.deepEqual(many.map((m) => m.code).sort(), ["AF-0004", "AF-0005", "AF-0006", "AF-0007", "AF-0008"]);
    console.log("4. consecutivo: 5 registros a la vez, sin repetidos: ok");

    // ── 5. Menor cuantía y tope ──
    await rejects(createAsset(ctx, { name: "Impresora cara", categoryKey: "computers", acquisitionDate: "2026-02-01", inServiceDate: "2026-02-01", cost: 3_000_000, oneMonth: true }), /menor cuantía/, "Más de 50 UVT no se deprecia en un mes");
    const phone = await createAsset(ctx, { name: "Celular", categoryKey: "computers", acquisitionDate: "2026-02-10", inServiceDate: "2026-02-10", cost: 2_000_000, oneMonth: true });
    const tool = await createAsset(ctx, { name: "Taladro", categoryKey: "machinery", acquisitionDate: "2026-01-01", inServiceDate: "2026-01-01", cost: 1_000_000, salvageValue: 100_000, usefulLifeMonths: 2 });
    console.log("5. menor cuantía: más de 50 UVT se rechaza; hasta 50 UVT se registra para depreciar en un mes: ok");

    // ── 6. Corridas mensuales ──
    const st0 = await runStatus(ctx);
    assert.equal(st0.next, "2026-01");
    await rejects(runDepreciation(ctx, "2099-01"), /aún no empieza/, "Mes futuro");
    const jan = await runDepreciation(ctx, "2026-01");
    const line = async (runId: string, assetId: string) => Number((await db.fixedAssetDepLine.findFirst({ where: { runId, assetId } }))?.amount ?? 0);
    assert.equal(await line(jan.id, pc.id), 51_612.9, "Portátil: 16/31 de 100.000");
    assert.equal(await line(jan.id, bld.id), 1_000_000);
    assert.equal(await line(jan.id, desk.id), 8_709.68, "Escritorio: 27/31 de 10.000");
    assert.equal(await line(jan.id, tool.id), 450_000);
    assert.equal(await line(jan.id, phone.id), 0, "El celular empieza en febrero");
    assert.equal(await line(jan.id, many[0].id), 0);
    const janEntry = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "asset_depreciation", sourceId: jan.id }, include: { lines: true } });
    assert.equal(janEntry.date.toISOString().slice(0, 10), "2026-01-31");
    assert.equal(Number(janEntry.total), Number(jan.total));
    assert.ok(janEntry.lines.every((l) => /AF-\d{4}/.test(l.description)), "Cada línea lleva el código del activo");
    await rejects(runDepreciation(ctx, "2026-01"), /ya está registrada/, "Doble corrida");
    await rejects(runDepreciation(ctx, "2026-03"), /Primero registra febrero/, "Mes salteado");
    // Varias corridas del mismo mes a la vez: solo una
    const results = await Promise.allSettled([1, 2, 3].map(() => runDepreciation(ctx, "2026-02")));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "Solo una corrida de febrero");
    for (const r of results) if (r.status === "rejected") assert.match(String((r.reason as { errors?: object }).errors ? Object.values((r.reason as { errors: Record<string, string> }).errors).join() : r.reason), /ya está registrada/);
    const feb = await db.fixedAssetDepRun.findFirstOrThrow({ where: { period: "2026-02" } });
    assert.equal(await db.journalEntry.count({ where: { sourceType: "asset_depreciation", sourceId: feb.id } }), 1);
    assert.equal(await line(feb.id, pc.id), 100_000);
    assert.equal(await line(feb.id, phone.id), 2_000_000, "Menor cuantía: todo en el mes en que empieza a usarse");
    assert.equal(await line(feb.id, tool.id), 450_000);
    assert.equal(await line(feb.id, many[0].id), 2_500, "Silla: 300.000 / 120");
    const toolNow = await db.fixedAsset.findFirstOrThrow({ where: { id: tool.id } });
    assert.equal(Number(toolNow.accumulated), 900_000, "Tope: costo − residual");
    assert.equal(toolNow.status, "fully_depreciated");
    assert.equal((await db.fixedAsset.findFirstOrThrow({ where: { id: phone.id } })).status, "fully_depreciated");
    console.log("6. corridas: prorrateo del primer mes, menor cuantía en un mes, tope en costo − residual, sin doble corrida (3 a la vez → 1), meses en orden: ok");

    // ── 7. Periodo cerrado y revertir ──
    await setLockDate(ctx, "2026-03-31");
    await rejects(runDepreciation(ctx, "2026-03"), /cerrado/, "Mes cerrado");
    await rejects(revertLastRun(ctx, feb.id), /cerrado/, "Revertir en periodo cerrado");
    await setLockDate(ctx, "2026-01-31");
    await rejects(revertLastRun(ctx, jan.id), /Solo se revierte la última/, "Revertir una que no es la última");
    await revertLastRun(ctx, feb.id);
    assert.equal(await db.fixedAssetDepRun.count({ where: { period: "2026-02" } }), 0);
    const febEntry = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "asset_depreciation", sourceId: feb.id } });
    assert.equal(febEntry.status, "reversed");
    const tool2 = await db.fixedAsset.findFirstOrThrow({ where: { id: tool.id } });
    assert.equal(Number(tool2.accumulated), 450_000);
    assert.equal(tool2.status, "active", "Vuelve a estar en uso");
    assert.equal((await runStatus(ctx)).next, "2026-02");
    const feb2 = await runDepreciation(ctx, "2026-02");
    assert.equal(Number(feb2.total), Number(feb.total), "Rehacer febrero da lo mismo");
    await rejects(revertLastRun(ctx, jan.id), /Solo se revierte la última|cerrado/, "Enero ya cerrado y no es la última");
    console.log("7. periodo cerrado: no se corre ni se revierte; revertir la última reversa el asiento, devuelve lo acumulado y se puede rehacer: ok");

    // ── 8. Baja con pérdida (venta) y con utilidad ──
    await rejects(disposeAsset(ctx, pc.id, { date: "2026-01-20", reason: "Venta" }), /cerrado|febrero/, "Baja con fecha antes de una corrida registrada");
    await setLockDate(ctx, null);
    await rejects(disposeAsset(ctx, pc.id, { date: "2026-01-20", reason: "Venta" }), /febrero/, "Baja antes de una corrida registrada para el activo");
    const sale = await disposeAsset(ctx, pc.id, { date: "2026-03-15", reason: "Venta a empleado", proceeds: 5_500_000, journalId: bank.id });
    // Hasta el 15-mar: 16/31 + 1 + 15/31 = 2 meses → 200.000; registrado 151.612,90 → ajuste 48.387,10
    assert.equal(sale.catchUp, 48_387.1);
    assert.equal(sale.accumulated, 200_000);
    assert.equal(sale.bookValue, 5_800_000);
    assert.equal(sale.result, -300_000);
    const se = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "asset_disposal", sourceId: pc.id }, include: { lines: true } });
    assert.ok(se.lines.some((l) => l.accountId === pc.assetAccountId && Number(l.credit) === 6_000_000));
    assert.ok(se.lines.some((l) => l.accountId === pc.accumAccountId && Number(l.debit) === 200_000));
    assert.ok(se.lines.some((l) => l.accountId === setup.roles.bank.id && Number(l.debit) === 5_500_000));
    const loss = await acc("5310");
    assert.ok(loss, "Se crea la 5310 para la pérdida");
    assert.ok(se.lines.some((l) => l.accountId === loss && Number(l.debit) === 300_000));
    assert.ok(se.lines.some((l) => l.accountId === pc.expenseAccountId && Number(l.debit) === 48_387.1), "El ajuste hasta la fecha va al gasto");
    await rejects(disposeAsset(ctx, pc.id, { date: "2026-03-20", reason: "Otra vez" }), /ya se dio de baja/, "Doble baja");
    await rejects(revertLastRun(ctx, feb2.id), /ya se dio de baja/, "No se revierte una corrida con un activo dado de baja después");
    // Venta con utilidad a cobrar: el taladro ya depreciado (valor en libros 100.000) se vende en 400.000
    const g = await disposeAsset(ctx, tool.id, { date: "2026-03-01", reason: "Venta", proceeds: 400_000, proceedsTo: "receivable" });
    assert.equal(g.catchUp, 0);
    assert.equal(g.result, 300_000);
    const ge = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "asset_disposal", sourceId: tool.id }, include: { lines: { include: { account: true } } } });
    assert.ok(ge.lines.some((l) => l.account.code === "4245" && Number(l.credit) === 300_000));
    assert.ok(ge.lines.some((l) => l.account.code === "1380" && Number(l.debit) === 400_000));
    // Baja sin venta (robo) de una silla: pérdida igual al valor en libros
    const chair = await disposeAsset(ctx, many[0].id, { date: "2026-03-31", reason: "Robo" });
    assert.equal(chair.accumulated, 5_000);
    assert.equal(chair.result, -295_000);
    // La corrida de marzo ya no incluye los dados de baja
    const mar = await runDepreciation(ctx, "2026-03");
    assert.equal(await line(mar.id, pc.id), 0);
    assert.equal(await line(mar.id, tool.id), 0);
    assert.equal(await line(mar.id, many[0].id), 0);
    assert.equal(await line(mar.id, many[1].id), 2_500);
    console.log("8. baja: ajuste de depreciación hasta la fecha, pérdida a 5310, utilidad a 4245, por cobrar a 1380, robo sin venta, no se deprecia más: ok");

    // ── 9. Cuadre contra la contabilidad ──
    const n = await assertAllBalanced(o.id);
    assert.ok(n >= 10);
    const tb = await trialBalance(ctx, dayDate("2026-01-01"), dayDate("2026-12-31"));
    const bal = (id: string) => tb.rows.find((r) => r.id === id)?.closing ?? 0;
    const live = (await listAssets(ctx)).filter((a) => a.status !== "disposed");
    const accSum = Math.round(live.reduce((s, a) => s + Number(a.accumulated), 0) * 100) / 100;
    assert.equal(Math.abs(bal(pc.accumAccountId)), accSum, "La 1592 cuadra con el registro de activos");
    const totals = totalsByCategory(await listAssets(ctx));
    assert.equal(totals.get("computers")!.count, 1, "Sin el portátil vendido");
    assert.equal(totals.get("computers")!.book, 0);
    assert.equal(expectedAccumulated(bld, "2026-03-31"), 3_000_000);
    console.log("9. todos los asientos cuadran; la depreciación acumulada del balance = la del registro: ok");

    // ── 10. Categorías, borrar y aislamiento ──
    await rejects(updateCategory(ctx, "computers", { name: "Cómputo", usefulLifeMonths: 36, assetCode: "9999", accumCode: "1592", expenseCode: "5160", expenseSalesCode: "5260" }), /no corresponde/, "Cuenta de activo inválida");
    await updateCategory(ctx, "computers", { name: "Cómputo", usefulLifeMonths: 36, assetCode: "1528", accumCode: "1592", expenseCode: "5160", expenseSalesCode: "5260" });
    const tab = await createAsset(ctx, { name: "Tableta", categoryKey: "computers", acquisitionDate: "2026-04-01", inServiceDate: "2026-04-01", cost: 900_000, acquisition: "bank", journalId: bank.id });
    assert.equal(tab.usefulLifeMonths, 36, "Vida útil editada de la categoría");
    await deleteAsset(ctx, tab.id);
    assert.equal((await db.journalEntry.findFirstOrThrow({ where: { sourceType: "asset_acquisition", sourceId: tab.id } })).status, "reversed");
    await rejects(deleteAsset(ctx, desk.id), /depreciación/, "No se borra con depreciación");
    assert.equal((await listAssets(ctxB)).length, 0, "Otra empresa no ve los activos");
    await rejects(revertLastRun(ctxB, mar.id), /no encontrada/, "Otra empresa no revierte corridas ajenas");
    await rejects(disposeAsset(ctxB, desk.id, { date: "2026-04-01", reason: "x" }), /no encontrado/, "Otra empresa no da de baja activos ajenos");
    await assertAllBalanced(o.id);
    console.log("10. categorías editables, borrar reversa la compra, aislamiento entre empresas: ok");
    console.log("\nActivos fijos: todo ok");
  } finally {
    await cleanup();
  }
}

main().then(() => prisma.$disconnect()).catch(async (e) => {
  console.error(e);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
