import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { syncPostings } from "@/lib/apps/accounting";
import {
  addMonths, copyBudgetFromPrevious, createExpense, createIncome, deleteExpense, deleteIncome, ivaIncluded, loadFinance, localDay,
  markIncomeReceived, markIncomeScheduled, saveBudget, saveRecurring, updateExpense,
} from "@/lib/apps/finance";

/**
 * Gastos e ingresos de Finanzas: IVA descontable (los números de Finanzas van sin IVA), proveedor registrado, banco o
 * caja de pago, a crédito; corregir y borrar un gasto contabilizado (reversa y vuelve a contabilizar), periodo cerrado;
 * aportes de socios y préstamos fuera del resultado; fecha real de un ingreso recibido; validaciones del presupuesto
 * y gastos fijos que aún no empiezan.
 */
const SLUGS = ["test-fin-exp-a", "test-fin-exp-b"];

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  await prisma.journalEntry.deleteMany(w);
  await prisma.account.deleteMany(w);
  await prisma.accountingConfig.deleteMany(w);
  await prisma.fileObject.deleteMany(w);
  await prisma.activity.deleteMany(w);
  await prisma.finExpense.deleteMany(w);
  await prisma.finRecurringCost.deleteMany(w);
  await prisma.finIncome.deleteMany(w);
  await prisma.finBudget.deleteMany(w);
  await prisma.journal.deleteMany(w);
  await prisma.supplier.deleteMany(w);
  await prisma.customer.deleteMany(w);
  await prisma.sequence.deleteMany(w);
  await prisma.domainEvent.deleteMany(w);
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test Gastos Finanzas", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra empresa", status: "ACTIVE" } });
  try {
    const db = tenantDb(o.id), dbB = tenantDb(ob.id);
    const ctx: ExecContext = { orgId: o.id, db, actorId: null };
    const ym = localDay().slice(0, 7);
    const prevYm = addMonths(ym, -1);

    // 1. IVA descontable, proveedor, banco/caja y a crédito; Finanzas cuenta el gasto sin IVA
    const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Papelería NIT", taxId: "900123456" } });
    const supB = await dbB.supplier.create({ data: { organizationId: ob.id, name: "Proveedor ajeno" } });
    const cash = await db.journal.create({ data: { organizationId: o.id, code: "CJ2", name: "Caja menor", type: "CASH" } });
    const sale = await db.journal.create({ data: { organizationId: o.id, code: "VEN2", name: "Ventas", type: "SALE" } });
    const cashB = await dbB.journal.create({ data: { organizationId: ob.id, code: "CJB", name: "Caja ajena", type: "CASH" } });
    const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente Gastos" } });

    const e1 = await createExpense(ctx, { spentOn: `${ym}-05`, category: "supplies", amount: "1.190.000", taxRate: "19", supplierId: sup.id, vendor: "ignorado", journalId: cash.id, customerId: cust.id, description: "Resmas" });
    assert.equal(Number(e1.taxAmount), 190_000);
    assert.equal(e1.vendor, "Papelería NIT");
    assert.equal(e1.supplierId, sup.id);
    assert.equal(e1.journalId, cash.id);
    assert.equal(ivaIncluded(105_000, 5), 5_000);
    const e2 = await createExpense(ctx, { spentOn: `${ym}-06`, category: "software", amount: "500.000", taxAmount: "50.000", paid: false, journalId: cash.id, vendor: "SaaS sin registrar" });
    assert.equal(e2.paid, false);
    assert.equal(e2.journalId, null, "a crédito no sale de ningún banco");
    await assert.rejects(() => createExpense(ctx, { spentOn: `${ym}-06`, category: "software", amount: 100, taxAmount: 100 }), /menor que el valor total/);
    await assert.rejects(() => createExpense(ctx, { spentOn: `${ym}-06`, category: "software", amount: 100, taxAmount: 150 }), /menor que el valor total/);
    await assert.rejects(() => createExpense(ctx, { spentOn: `${ym}-06`, category: "software", amount: 100, taxRate: "12" }), /Tarifa de IVA/);
    await assert.rejects(() => createExpense(ctx, { spentOn: `${ym}-06`, category: "software", amount: 100, supplierId: supB.id }), /Proveedor no encontrado/);
    await assert.rejects(() => createExpense(ctx, { spentOn: `${ym}-06`, category: "software", amount: 100, journalId: cashB.id }), /banco o caja/);
    await assert.rejects(() => createExpense(ctx, { spentOn: `${ym}-06`, category: "software", amount: 100, journalId: sale.id }), /banco o caja/);

    await saveBudget(ctx, ym, { supplies: "1.000.000" });
    let f = await loadFinance(ctx, ym);
    assert.equal(f.cost.actual.supplies, 1_000_000, "presupuesto contra ejecutado sin IVA");
    assert.equal(f.cost.actual.software, 450_000);
    assert.equal(f.profitability.find((r) => r.id === cust.id)?.direct, 1_000_000, "gasto directo al cliente sin IVA");
    const row = f.expenses.find((e) => e.id === e1.id)!;
    assert.deepEqual([row.amount, row.taxAmount, row.net], [1_190_000, 190_000, 1_000_000]);
    console.log("1. IVA incluido (19 % o valor), proveedor registrado, caja, a crédito; presupuesto, costos y rentabilidad sin IVA: ok");

    // 2. Corregir: sin contabilizar se actualiza en su lugar; contabilizado se reversa y se vuelve a contabilizar con id nuevo
    const same = await updateExpense(ctx, e2.id, { spentOn: `${ym}-07`, category: "software", amount: "600.000", taxAmount: "0", paid: false });
    assert.equal(same.id, e2.id);
    assert.equal(Number(same.amount), 600_000);

    const sync1 = await syncPostings(ctx);
    const old = await db.journalEntry.findFirst({ where: { sourceType: "fin_expense", sourceId: e1.id, status: "posted" } });
    assert.ok(old, `el gasto se contabilizó (${sync1.errors.join(" | ")})`);
    await db.fileObject.create({ data: { organizationId: o.id, name: "factura.pdf", mimeType: "application/pdf", size: 3, storageKey: "db:x", entityType: "att:fin_expense", entityId: e1.id, data: Buffer.from("pdf") } });
    const edited = await updateExpense(ctx, e1.id, { spentOn: `${ym}-08`, category: "supplies", amount: "2.380.000", taxRate: "19", supplierId: sup.id, journalId: cash.id, customerId: cust.id, description: "Resmas (corregido)" });
    assert.notEqual(edited.id, e1.id, "contabilizado: se vuelve a crear con id nuevo");
    assert.equal(await db.finExpense.count({ where: { id: e1.id } }), 0);
    assert.equal((await db.journalEntry.findUniqueOrThrow({ where: { id: old.id } })).status, "reversed");
    assert.equal(await db.fileObject.count({ where: { entityType: "att:fin_expense", entityId: edited.id } }), 1, "el soporte pasa al gasto corregido");
    await syncPostings(ctx);
    const fresh = await db.journalEntry.findFirst({ where: { sourceType: "fin_expense", sourceId: edited.id, status: "posted" }, include: { lines: true } });
    assert.ok(fresh, "la sincronización contabiliza el gasto corregido");
    assert.equal(fresh.lines.reduce((a, l) => a + Number(l.debit), 0), 2_380_000);
    f = await loadFinance(ctx, ym);
    assert.equal(f.cost.actual.supplies, 2_000_000);
    console.log("2. corregir un gasto: en su lugar si no está contabilizado; si lo está, reversa + id nuevo + se vuelve a contabilizar; soporte conservado: ok");

    // 3. Borrar reversa en la misma transacción; periodo cerrado no deja cambiar ni borrar
    const e3 = await createExpense(ctx, { spentOn: `${ym}-09`, category: "marketing", amount: 300_000, description: "Volantes" });
    await syncPostings(ctx);
    const e3Entry = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "fin_expense", sourceId: e3.id } });
    await deleteExpense(ctx, e3.id);
    assert.equal((await db.journalEntry.findUniqueOrThrow({ where: { id: e3Entry.id } })).status, "reversed");
    const sync3 = await syncPostings(ctx);
    assert.equal(await db.journalEntry.count({ where: { sourceType: "fin_expense", sourceId: e3.id, status: "posted" } }), 0, "no se vuelve a contabilizar");
    assert.equal(sync3.errors.filter((x) => /Volantes/.test(x)).length, 0);

    const ePrev = await createExpense(ctx, { spentOn: `${prevYm}-10`, category: "rent", amount: 1_000 });
    await db.accountingConfig.upsert({ where: { organizationId: o.id }, create: { organizationId: o.id, lockDate: new Date(`${prevYm}-28T00:00:00.000Z`) }, update: { lockDate: new Date(`${prevYm}-28T00:00:00.000Z`) } });
    await assert.rejects(() => updateExpense(ctx, ePrev.id, { spentOn: `${ym}-02`, category: "rent", amount: 2_000 }), /periodo contable está cerrado/);
    await assert.rejects(() => deleteExpense(ctx, ePrev.id), /periodo contable está cerrado/);
    await assert.rejects(() => updateExpense(ctx, edited.id, { spentOn: `${prevYm}-05`, category: "supplies", amount: 10 }), /periodo contable está cerrado/, "tampoco se mueve un gasto a un periodo cerrado");
    await db.accountingConfig.update({ where: { organizationId: o.id }, data: { lockDate: null } });
    console.log("3. borrar un gasto contabilizado lo reversa y no se vuelve a contabilizar; periodo cerrado bloquea corregir y borrar: ok");

    // 5. Ingresos: aportes y préstamos no son ingreso; recibido con la fecha real; devolver a proyectado y borrar
    await createIncome(ctx, { receivedOn: `${ym}-03`, description: "Intereses CDT", amount: 80_000, status: "received", kind: "interest", journalId: cash.id });
    const contrib = await createIncome(ctx, { receivedOn: `${ym}-04`, description: "Aporte socio", amount: 10_000_000, status: "received", kind: "contribution", customerId: cust.id });
    await createIncome(ctx, { receivedOn: `${ym}-04`, description: "Crédito banco", amount: 5_000_000, status: "scheduled", kind: "loan" });
    await assert.rejects(() => createIncome(ctx, { receivedOn: `${ym}-04`, description: "x", amount: 1, status: "received", kind: "regalo" }), /Tipo de ingreso/);
    f = await loadFinance(ctx, ym);
    assert.equal(f.income.other, 80_000, "el aporte no suma como ingreso");
    assert.equal(f.income.total, 80_000);
    assert.equal(f.income.cashIn, 10_000_000);
    assert.equal(f.income.scheduled, 0, "un préstamo proyectado tampoco es ingreso proyectado");
    assert.equal(f.income.cashInScheduled, 5_000_000);
    assert.equal(f.profitability.find((r) => r.id === cust.id)?.other ?? 0, 0, "el aporte no es ingreso del cliente");

    const sched = await createIncome(ctx, { receivedOn: `${addMonths(ym, 1)}-15`, description: "Venta de equipo usado", amount: 400_000, status: "scheduled", kind: "asset_sale" });
    await markIncomeReceived(ctx, sched.id, `${ym}-10`);
    const rec = await db.finIncome.findUniqueOrThrow({ where: { id: sched.id } });
    assert.equal(rec.status, "received");
    assert.equal(rec.receivedOn.toISOString().slice(0, 10), `${ym}-10`, "queda con la fecha en que de verdad llegó");
    await assert.rejects(() => markIncomeReceived(ctx, sched.id), /ya está marcado/);
    await syncPostings(ctx);
    const incEntry = await db.journalEntry.findFirst({ where: { sourceType: "fin_income", sourceId: sched.id, status: "posted" } });
    const back = await markIncomeScheduled(ctx, sched.id);
    assert.equal(back.status, "scheduled");
    if (incEntry) {
      assert.notEqual(back.id, sched.id, "contabilizado: vuelve a proyectado con id nuevo");
      assert.equal((await db.journalEntry.findUniqueOrThrow({ where: { id: incEntry.id } })).status, "reversed");
    }
    await syncPostings(ctx);
    assert.equal(await db.journalEntry.count({ where: { sourceType: "fin_income", sourceId: back.id, status: "posted" } }), 0, "un proyectado no se contabiliza");
    await syncPostings(ctx);
    const cEntry = await db.journalEntry.findFirst({ where: { sourceType: "fin_income", sourceId: contrib.id, status: "posted" } });
    await deleteIncome(ctx, contrib.id);
    assert.equal(await db.finIncome.count({ where: { id: contrib.id } }), 0);
    if (cEntry) assert.equal((await db.journalEntry.findUniqueOrThrow({ where: { id: cEntry.id } })).status, "reversed");
    console.log(`5. aportes y préstamos fuera del resultado; recibido con fecha real; devolver a proyectado y borrar reversan${incEntry && cEntry ? "" : " (Contabilidad aún no contabiliza otros ingresos: reversión no verificada)"}: ok`);

    // 8. Presupuesto y gastos fijos
    await assert.rejects(() => copyBudgetFromPrevious(ctx, "2026-13"), /Mes inválido/);
    await assert.rejects(() => copyBudgetFromPrevious(ctx, "nada"), /Mes inválido/);
    await saveBudget(ctx, ym, { supplies: "1.000.000", rent: "500.000" });
    await assert.rejects(() => saveBudget(ctx, ym, { supplies: "2.000.000", rent: "quinientos" }), /valor válido/);
    f = await loadFinance(ctx, ym);
    assert.deepEqual(f.budget, { supplies: 1_000_000, rent: 500_000 }, "un valor mal escrito no deja el presupuesto a medias");
    await saveRecurring(ctx, { name: "Hosting", category: "software", amount: 120_000, frequency: "monthly", dueDay: 5, startOn: addMonths(ym, -2) });
    await saveRecurring(ctx, { name: "Seguro nuevo", category: "insurance", amount: 1_200_000, frequency: "annual", dueDay: 1, startOn: addMonths(ym, 2) });
    assert.equal((await loadFinance(ctx, ym)).fixedMonthly, 120_000, "un gasto fijo que aún no empieza no pesa");
    assert.equal((await loadFinance(ctx, addMonths(ym, 2))).fixedMonthly, 120_000 + 100_000);
    console.log("8. copiar presupuesto valida el mes; guardar presupuesto es todo o nada; gastos fijos futuros no pesan aún: ok");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
