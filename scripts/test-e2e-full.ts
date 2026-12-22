import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hasPermission, isRestricted, membershipPermissions, type Restriction } from "@/lib/core/permissions";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { decideApproval } from "@/lib/core/approvals";
import { applyTemplate } from "@/lib/templates/apply";
import { availableBoards, makeRange } from "@/lib/analytics/boards";
import { runRadar } from "@/lib/radar/engine";
import { createProduct } from "@/lib/apps/inventory";
import { createQuote } from "@/lib/apps/sales";
import { createSalesOrder } from "@/lib/apps/sales-orders";
import { checkAvailability, createTransfer, createWarehouse, operationType, qtyAt, validateTransfer } from "@/lib/apps/stock";
import { creditNote, invoiceFromSalesOrder, billFromPurchaseOrder, registerCustomerPayment, registerPayment } from "@/lib/apps/invoicing";
import { creditStatus } from "@/lib/apps/credit";
import { agingReport } from "@/lib/apps/aging";
import { saveProgram } from "@/lib/apps/loyalty";
import { createRequisition, rfqFromRequisition, updatePurchaseOrder } from "@/lib/apps/purchasing";
import { createBom, createProduction, productionCost, produce, workOrderAction, componentAvailability } from "@/lib/apps/manufacturing";
import { produceForOrder } from "@/lib/apps/order-production";
import { addComboItem } from "@/lib/apps/combos";
import { closeSession, createOrder, ensurePos, openSession, refundOrder } from "@/lib/apps/pos";
import { addCashMove, zReport } from "@/lib/apps/pos-extras";
import { createNonconformity } from "@/lib/apps/quality";
import { createExpense, deleteExpense, loadFinance } from "@/lib/apps/finance";
import { createEmployee, createPayslip } from "@/lib/apps/hr";
import { monthCost, payrollParams } from "@/lib/apps/payroll";
import { payProfile } from "@/lib/apps/payroll-run";
import { balanceSheet, createManualEntry, dayDate, loadSetup, localDay, setLockDate, syncPostings, trialBalance, vatReport } from "@/lib/apps/accounting";
import { nitDv, saveProfile } from "@/lib/apps/tax/fiscal";
import { addCustomerWithholding, certificateData, ensureConcepts, ensureTaxAccounts, form350, saveConcept } from "@/lib/apps/tax/withholding";
import { debitNote, emitInvoice, emitPayroll, saveResolution } from "@/lib/apps/tax/einvoice";
import { saveAgent } from "@/lib/apps/tax/config";
import { vatSummary } from "@/lib/apps/tax/reports";

/**
 * Prueba de punta a punta entre módulos: una empresa realista con todas las apps activas recorre venta, compra,
 * producción y punto de venta, y al final todas las cifras de todos los módulos deben cuadrar entre sí
 * (contabilidad, cartera, IVA, retenciones, Finanzas, Analytics, Radar, inventario y lotes).
 * Ejecutar: DB_POOL_MAX=1 npx tsx scripts/test-e2e-full.ts
 */
const SLUG = "test-e2e-full";
const EMAILS = ["duena", "gerente", "bodega"].map((k) => `${k}@${SLUG}.local`);
const DAY = 86_400_000;
const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;
const sum = <T>(xs: T[], f: (x: T) => number) => r2(xs.reduce((s, x) => s + f(x), 0));

let passed = 0;
const problems: string[] = [];
/** Cuadre entre módulos: no detiene la prueba, se acumula y se informa al final. */
function check(cond: boolean, msg: string, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${msg}`); return; }
  problems.push(`${msg}${detail ? ` — ${detail}` : ""}`);
  console.log(`  ✗ ${msg}${detail ? ` — ${detail}` : ""}`);
}
const same = (a: number, b: number, msg: string, tol = 0.011) => check(Math.abs(a - b) <= tol, msg, `${a} ≠ ${b}`);

/** Borra la empresa de prueba: tabla por tabla, reintentando lo que otra tabla todavía referencia. */
async function cleanup() {
  const orgs = await prisma.organization.findMany({ where: { slug: SLUG }, select: { id: true } });
  if (orgs.length) {
    const tables = (await prisma.$queryRaw<{ table_name: string }[]>`
      SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.column_name = 'organizationId' AND c.table_schema = current_schema() AND t.table_type = 'BASE TABLE' AND c.table_name <> 'Organization'`).map((t) => t.table_name);
    for (const { id } of orgs) {
      for (let pass = 0; pass < 12; pass++) {
        let blocked = false;
        for (const t of tables) await prisma.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "organizationId" = $1`, id).catch(() => { blocked = true; });
        if (!blocked) break;
      }
      await prisma.organization.delete({ where: { id } });
    }
  }
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

async function main() {
  await cleanup();
  const org = await prisma.organization.create({ data: { slug: SLUG, name: "Aromas del Valle SAS", status: "ACTIVE" } });
  try {
    const sys: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: null };
    const db = sys.db;
    await applyTemplate(sys, "manufacturing", ["pos", "accounting", "hr", "helpdesk", "surveys", "appraisals", "campaigns", "documents", "employee_portal"]);
    const join = async (key: string, name: string, email: string, perms?: string[]): Promise<OrgContext> => {
      const role = perms ? await db.role.create({ data: { organizationId: org.id, key, name, permissions: perms } }) : await db.role.findFirstOrThrow({ where: { key } });
      const user = await prisma.user.create({ data: { email, name, passwordHash: "x" } });
      const m = await prisma.membership.create({ data: { organizationId: org.id, userId: user.id, roleId: role.id }, include: { role: true } });
      const permissions = membershipPermissions(m);
      return { ...sys, actorId: user.id, user: { ...user, isPlatformAdmin: false }, org, role: { id: role.id, key, name: role.name }, permissions,
        can: (p: string) => hasPermission(permissions, p), restricted: (k: Restriction) => isRestricted(permissions, k), hasModule: () => true } as unknown as OrgContext;
    };
    const owner = await join("OWNER", "Daniela Dueña", EMAILS[0]);
    const boss = await join("MANAGEMENT", "Gustavo Gerente", EMAILS[1]);
    const keeper = await join("BODEGA", "Kevin Bodega", EMAILS[2], ["purchasing.read", "inventory.*", "products.read"]);
    const ctx: ExecContext = owner;
    const go = async (c: OrgContext, type: string, id: string, from: string, to: string) =>
      executeTransition(c, type, id, (await getWorkflow(db, type))!.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id);
    const today = localDay();
    const ym = today.slice(0, 7);
    const main = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });
    const mp = await createWarehouse(owner, { code: "MP", name: "Materias primas", receiverIds: [keeper.actorId!] });

    // ───────────── Datos tributarios, resolución DIAN y retenciones ─────────────
    const orgNit = "901234567";
    await saveProfile(ctx, "org", org.id, { personType: "JURIDICA", idType: "31", idNumber: `${orgNit}-${nitDv(orgNit)}`, legalName: "Aromas del Valle SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: ["O-23"], incomeDeclarant: true, invoiceObligated: true, address: "Cra 7 # 10-20", cityCode: "11001", cityName: "Bogotá", einvoiceEmail: "fe@aromas.test" });
    await saveResolution(ctx, { docType: "INVOICE", number: "18760000001", prefix: "SETP", technicalKey: "fc8eac422eba16e22ffd8c6f94b3f40a6e38162c", active: true, rangeFrom: 1, rangeTo: 5000, validFrom: "2026-01-01", validTo: "2027-12-31" });
    await ensureTaxAccounts(ctx); await ensureConcepts(ctx);
    const icaC = await db.withholdingConcept.findFirstOrThrow({ where: { code: "ICA_COMPRAS" } });
    await saveConcept(ctx, { id: icaC.id, kind: "RTEICA", code: "ICA_COMPRAS", name: icaC.name, baseUvt: 0, rate: 0.414, accountCode: "2368", active: true });
    await saveAgent(ctx, { reteIca: true }); // la empresa es agente de retención de ICA

    // ───────────── Catálogo ─────────────
    const crema = await createProduct(ctx, { sku: "CRE", name: "Crema corporal", price: 10_000, cost: 4_000, tracking: "lot", invoicePolicy: "DELIVERY", category: "Cuidado" });
    const leche = await createProduct(ctx, { sku: "LEC", name: "Leche de almendras", price: 3_000, cost: 2_000, stock: 60, vatType: "EXEMPT", invoicePolicy: "DELIVERY", category: "Alimentos" });
    const pan = await createProduct(ctx, { sku: "PAN", name: "Pan artesanal", price: 2_000, cost: 800, stock: 30, vatType: "EXCLUDED", category: "Alimentos" });
    const asesoria = await createProduct(ctx, { sku: "ASE", name: "Asesoría de imagen", price: 200_000, kind: "SERVICE", vatType: "EXCLUDED" });
    const esencia = await createProduct(ctx, { sku: "ESE", name: "Esencia de lavanda", price: 6_000, cost: 3_000, category: "Insumos" });
    const aceite = await createProduct(ctx, { sku: "ACE", name: "Aceite base", cost: 3_000, stock: 50, category: "Insumos" });
    const frasco = await createProduct(ctx, { sku: "FRA", name: "Frasco de vidrio", cost: 1_000, stock: 100, category: "Insumos" });
    const base = await createProduct(ctx, { sku: "BAS", name: "Base aromática (subensamble)", cost: 0 });
    const difusor = await createProduct(ctx, { sku: "DIF", name: "Difusor de lavanda", price: 50_000, cost: 0, category: "Hogar" });
    const combo = await createProduct(ctx, { sku: "CMB", name: "Combo spa", price: 12_000, kind: "COMBO", category: "Cuidado" });
    await addComboItem(ctx, combo.id, crema.id, 1);
    await addComboItem(ctx, combo.id, leche.id, 1);
    for (const p of [crema, leche, pan]) assert.equal(n(p.taxRate), p.vatType === "TAXED" ? 19 : 0, `${p.name}: IVA según su tipo`);
    // Existencia inicial de la crema por lotes con vencimiento (FEFO)
    const opening = await createTransfer(ctx, { operationTypeId: (await operationType(ctx, main.id, "RECEIPT")).id, lines: [{ productId: crema.id, quantity: 28 }], origin: "Inventario inicial" });
    const openLine = await db.transferLine.findFirstOrThrow({ where: { transferId: opening.id } });
    await validateTransfer(ctx, opening.id, undefined, { lots: { [openLine.id]: [{ name: "L-ENE", qty: 8, expiresAt: new Date("2027-01-31") }, { name: "L-MAR", qty: 20, expiresAt: new Date("2027-03-31") }] } });
    const lotQty = async (name: string, loc = main.stockLocationId!) => {
      const lot = await db.stockLot.findFirstOrThrow({ where: { productId: crema.id, name } });
      return n((await db.lotQuant.findFirst({ where: { lotId: lot.id, locationId: loc } }))?.quantity);
    };
    const program = await saveProgram(ctx, { name: "Puntos Aromas", type: "loyalty", active: true, pos: true, earnPoints: 1, earnPerAmount: 1_000, pointValue: 10, minRedeem: 0 });

    // ═════════════ 1. Ciclo de venta completo ═════════════
    console.log("\n1. Ciclo de venta");
    const term30 = await db.paymentTerm.findFirstOrThrow({ where: { name: "30 días" } });
    const pl = await db.pricelist.create({ data: { organizationId: org.id, name: "Distribuidores", items: { create: [{ minQty: 0, discountPct: 5 }] } } });
    const custNit = "900555111";
    const cust = await db.customer.create({ data: { organizationId: org.id, name: "Spa Bienestar SAS", taxId: `${custNit}-${nitDv(custNit)}`, creditLimit: 2_000_000, pricelistId: pl.id, paymentTermId: term30.id } });
    await saveProfile(ctx, "customer", cust.id, { personType: "JURIDICA", idType: "31", idNumber: custNit, legalName: "Spa Bienestar SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: ["O-13"], incomeDeclarant: true, invoiceObligated: true, einvoiceEmail: "fe@spa.test" });
    // La aprobación de cotizaciones grandes aplica desde 300.000 en esta empresa
    const qwf = (await getWorkflow(db, "quote"))!;
    const qApproval = qwf.transitions.find((t) => t.fromKey === "sent" && t.toKey === "approved")!;
    const appr = qApproval.approval as { when: { all: { field: string; op: string; value: number }[] } };
    appr.when.all[0].value = 300_000;
    await prisma.workflowTransition.update({ where: { id: qApproval.id }, data: { approval: appr } });

    const L = (p: { id: string; name: string; price: unknown; taxRate: unknown }, quantity: number, discountPct = 0) => ({ kind: "PRODUCT" as const, productId: p.id, description: p.name, quantity, unitPrice: n(p.price), discountPct, taxRate: n(p.taxRate) });
    const quote = await createQuote(owner, { customerId: cust.id, lines: [L(crema, 10), L(leche, 20, 10), L(asesoria, 1), { kind: "DISCOUNT", description: "Descuento por volumen", quantity: 1, unitPrice: -10_000, taxRate: 19 }] });
    const ql = await db.quoteLine.findMany({ where: { quoteId: quote.id }, orderBy: { position: "asc" } });
    assert.deepEqual(ql.map((l) => n(l.unitPrice)), [9_500, 2_850, 190_000, -10_000], "la lista de precios del cliente (−5 %) aplica a productos y servicios");
    assert.deepEqual(ql.map((l) => n(l.taxRate)), [19, 0, 0, 19], "IVA mixto: gravado, exento, excluido y el descuento al 19 %");
    assert.equal(n(quote.subtotal), 95_000 + 51_300 + 190_000 - 10_000);
    assert.equal(n(quote.tax), r2((95_000 - 10_000) * 0.19));
    const cs0 = await creditStatus(owner, cust.id, { adding: n(quote.total) });
    assert.equal(cs0.exceeds, false, "la cotización cabe en el cupo");
    await go(owner, "quote", quote.id, "draft", "sent");
    const tr = await go(owner, "quote", quote.id, "sent", "approved");
    assert.equal((tr as { pendingApproval?: boolean }).pendingApproval, true, "supera 300.000: requiere aprobación");
    const qa = await db.approval.findFirstOrThrow({ where: { entityType: "quote", entityId: quote.id, status: "PENDING" } });
    await decideApproval(boss, qa.id, true);
    assert.equal((await db.quote.findUniqueOrThrow({ where: { id: quote.id } })).status, "approved");
    await go(owner, "quote", quote.id, "approved", "converted");
    const so = await db.salesOrder.findFirstOrThrow({ where: { quoteId: quote.id }, include: { lines: true } });
    assert.equal(n(so.total), n(quote.total), "el pedido conserva el total de la cotización");
    console.log("  cotización con lista de precios, IVA mixto y descuento → aprobación de Gerencia → pedido: ok");

    const del1 = await db.transfer.findFirstOrThrow({ where: { sourceType: "sales_order", sourceId: so.id }, include: { lines: true } });
    assert.equal(del1.status, "ready", "la entrega queda reservada");
    const lineOf = (t: typeof del1, pid: string) => t.lines.find((l) => l.productId === pid)!;
    const v1 = await validateTransfer(ctx, del1.id, { [lineOf(del1, crema.id).id]: 9, [lineOf(del1, leche.id).id]: 10 });
    assert.ok(v1.backorderId);
    const fefo = (await db.transferLine.findUniqueOrThrow({ where: { id: lineOf(del1, crema.id).id } })).lots as { name: string; qty: number }[];
    assert.deepEqual(fefo.map((x) => `${x.name}:${x.qty}`), ["L-ENE:8", "L-MAR:1"], "FEFO: primero el lote que vence antes");
    const costAtSale = { crema: n((await db.product.findUniqueOrThrow({ where: { id: crema.id } })).cost) };
    const inv1 = await invoiceFromSalesOrder(ctx, so.id);
    const inv1l = await db.invoiceLine.findMany({ where: { invoiceId: inv1.id } });
    assert.deepEqual(inv1l.filter((l) => l.productId).map((l) => [l.productId, n(l.quantity)]).sort(), [[crema.id, 9], [leche.id, 10], [asesoria.id, 1]].sort(), "se factura lo entregado y el servicio");
    const doc1 = await emitInvoice(ctx, inv1.id);
    assert.equal(doc1.status, "accepted", "DIAN (simulada) acepta la factura");
    await assert.rejects(invoiceFromSalesOrder(ctx, so.id), /No hay nada por facturar/);
    await validateTransfer(ctx, v1.backorderId!);
    const inv2 = await invoiceFromSalesOrder(ctx, so.id);
    assert.equal((await emitInvoice(ctx, inv2.id)).status, "accepted");
    same(r2(n(inv1.total) + n(inv2.total)), n(so.total), "las dos facturas suman el pedido (descuento repartido)");
    const soDone = await db.salesOrder.findUniqueOrThrow({ where: { id: so.id } });
    assert.deepEqual([soDone.deliveryStatus, soDone.invoiceStatus, soDone.status], ["full", "invoiced", "done"]);
    const nc = await creditNote(ctx, inv1.id, 50_000, "Devolución parcial de crema");
    const ncDoc = await emitInvoice(ctx, nc.id);
    assert.equal(ncDoc.docType, "CREDIT_NOTE"); assert.equal(ncDoc.status, "accepted");
    await debitNote(ctx, inv2.id, { amount: 10_000, taxRate: 19, reason: "Intereses de mora" });
    // El cliente (gran contribuyente) nos practica retención en la fuente y de IVA sobre la segunda factura
    await addCustomerWithholding(ctx, inv2.id, { kind: "RTEFTE", base: n(inv2.subtotal), rate: 2.5 });
    const wIva = await addCustomerWithholding(ctx, inv2.id, { kind: "RTEIVA", base: n(inv2.tax), rate: 15 });
    await registerPayment(ctx, { invoiceId: inv1.id, amount: 100_000, strict: true, reference: "Abono" });
    const owedNow = sum(await db.invoice.findMany({ where: { customerId: cust.id, status: "issued", type: { in: ["OUT_INVOICE", "OUT_DEBIT"] } } }), (i) => n(i.balance));
    await registerCustomerPayment(ctx, { customerId: cust.id, amount: owedNow, reference: "Pago total" });
    assert.equal(await db.invoice.count({ where: { customerId: cust.id, status: "issued" } }), 0, "cliente a paz y salvo");
    console.log("  entrega parcial FEFO → factura → DIAN → resto → factura → nota crédito → nota débito → retenciones del cliente → abono y pago total: ok");

    // ═════════════ 2. Ciclo de compra completo ═════════════
    console.log("\n2. Ciclo de compra");
    const supNit = "900123456";
    const sup = await db.supplier.create({ data: { organizationId: org.id, name: "Insumos Andinos SAS", taxId: `${supNit}-${nitDv(supNit)}`, paymentTermId: term30.id } });
    await saveProfile(ctx, "supplier", sup.id, { personType: "JURIDICA", idType: "31", idNumber: supNit, legalName: "Insumos Andinos SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: [], incomeDeclarant: true, invoiceObligated: true, einvoiceEmail: "fe@andinos.test" });
    const rq = await createRequisition(owner, { area: "Producción", warehouseId: mp.id, lines: [{ productId: crema.id, description: crema.name, quantity: 100, unitPrice: 5_000 }, { productId: esencia.id, description: esencia.name, quantity: 50, unitPrice: 3_000 }] });
    await go(owner, "requisition", rq.id, "draft", "submitted");
    await go(boss, "requisition", rq.id, "submitted", "approved");
    const rfq = await rfqFromRequisition(owner, rq.id, sup.id);
    await updatePurchaseOrder(owner, rfq.id, { supplierId: sup.id, warehouseId: mp.id, lines: [
      { productId: crema.id, description: crema.name, quantity: 300, unitPrice: 5_000, taxRate: 19 },
      { productId: esencia.id, description: esencia.name, quantity: 200, unitPrice: 3_000, taxRate: 19 },
    ] });
    const poTr = await go(owner, "purchase_order", rfq.id, "draft", "purchase");
    assert.equal((poTr as { pendingApproval?: boolean }).pendingApproval, true, "OC de 2.499.000 > 2.000.000 queda por aprobar");
    const pa = await db.approval.findFirstOrThrow({ where: { entityType: "purchase_order", entityId: rfq.id, status: "PENDING" } });
    await decideApproval(boss, pa.id, true);
    assert.equal((await db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id } })).status, "purchase");
    const rec = await db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: rfq.id, status: { notIn: ["done", "canceled"] } }, include: { lines: true } });
    await assert.rejects(validateTransfer(owner, rec.id, { [lineOf(rec, crema.id).id]: 120, [lineOf(rec, esencia.id).id]: 200 }), /Solo Kevin/);
    const before = await db.product.findUniqueOrThrow({ where: { id: crema.id } });
    const rv = await validateTransfer(keeper, rec.id, { [lineOf(rec, crema.id).id]: 120, [lineOf(rec, esencia.id).id]: 200 }, { lots: { [lineOf(rec, crema.id).id]: [{ name: "L-JUN", qty: 120, expiresAt: new Date("2027-06-30") }] } });
    assert.ok(rv.backorderId, "lo pendiente queda como backorder");
    const avg = r2((n(before.stock) * n(before.cost) + 120 * 5_000) / (n(before.stock) + 120));
    same(n((await db.product.findUniqueOrThrow({ where: { id: crema.id } })).cost), avg, `costo promedio ponderado de la crema (${n(before.stock)} a ${n(before.cost)} + 120 a 5.000)`);
    same(n((await db.product.findUniqueOrThrow({ where: { id: esencia.id } })).cost), 3_000, "costo de la esencia (sin existencia previa = precio de compra)");
    const bill1 = await billFromPurchaseOrder(ctx, rfq.id, "FE-7001");
    await assert.rejects(billFromPurchaseOrder(ctx, rfq.id, "FE-7002"), /No hay cantidades recibidas/);
    await validateTransfer(keeper, rv.backorderId!);
    await assert.rejects(billFromPurchaseOrder(ctx, rfq.id, "fe-7001"), /ya está registrada/);
    const bill2 = await billFromPurchaseOrder(ctx, rfq.id, "FE-7003");
    assert.equal((await db.purchaseOrder.findUniqueOrThrow({ where: { id: rfq.id } })).billStatus, "billed");
    const whs = await db.withholding.findMany({ where: { sourceType: "bill" } });
    const conc = new Map((await db.withholdingConcept.findMany()).map((c) => [c.code, n(c.rate)]));
    for (const b of [bill1, bill2]) {
      const mine = whs.filter((w) => w.sourceId === b.id);
      const by = (k: string) => n(mine.find((w) => w.kind === k)?.amount);
      check(by("RTEFTE") === Math.round(n(b.subtotal) * conc.get("COMPRAS")! / 100), `${b.number}: retefuente compras 2,5 %`, `${by("RTEFTE")}`);
      check(by("RTEIVA") === Math.round(n(b.tax) * 0.15), `${b.number}: reteIVA 15 % del IVA (somos agente O-23)`, `${by("RTEIVA")}`);
      check(by("RTEICA") === Math.round(n(b.subtotal) * 0.414 / 100), `${b.number}: reteICA 4,14 por mil`, `${by("RTEICA")}`);
      const fresh = await db.bill.findUniqueOrThrow({ where: { id: b.id } });
      same(n(fresh.balance), r2(n(b.total) - sum(mine, (w) => n(w.amount))), `${b.number}: saldo por pagar = total − retenciones`);
    }
    const b1 = await db.bill.findUniqueOrThrow({ where: { id: bill1.id } });
    await registerPayment(ctx, { billId: b1.id, amount: n(b1.balance), strict: true, reference: "Transferencia" });
    const yr = { from: new Date(Date.UTC(Number(today.slice(0, 4)), 0, 1)), to: new Date(Date.UTC(Number(today.slice(0, 4)) + 1, 0, 1)) };
    const cert = await certificateData(ctx, { partnerIdNumber: supNit, partnerName: "", kind: "RTEFTE", ...yr });
    same(cert.amount, sum(whs.filter((w) => w.kind === "RTEFTE"), (w) => n(w.amount)), "certificado de retención del proveedor = retefuente de sus dos facturas");
    const f350 = await form350(ctx, Number(today.slice(0, 4)), Number(today.slice(5, 7)));
    same(f350.renta, cert.amount, "formulario 350: renta = retefuente practicada");
    same(f350.iva, sum(whs.filter((w) => w.kind === "RTEIVA"), (w) => n(w.amount)), "formulario 350: IVA = reteIVA practicada");
    console.log("  requisición → aprobación → SdC → OC con aprobación → recepción parcial (responsable) → backorder → facturas sin duplicar → pago: ok");

    // ═════════════ 3. Producción ═════════════
    console.log("\n3. Producción");
    const wc = await db.workCenter.create({ data: { organizationId: org.id, code: "ENS", name: "Ensamble", kind: "ASSEMBLY", costPerHour: 60_000 } });
    await createBom(ctx, { productId: base.id, lines: [{ componentId: aceite.id, quantity: 2 }, { componentId: frasco.id, quantity: 1 }] });
    await createBom(ctx, { productId: difusor.id, lines: [{ componentId: base.id, quantity: 1 }, { componentId: frasco.id, quantity: 1 }], operations: [{ workCenterId: wc.id, name: "Ensamblar", durationMinutes: 20 }] });
    const hotel = await db.customer.create({ data: { organizationId: org.id, name: "Hotel Las Palmas", taxId: "800999111", paymentTermId: term30.id } });
    const soP = await createSalesOrder(ctx, { customerId: hotel.id, warehouseId: main.id, lines: [L(difusor, 3)] });
    const made = await produceForOrder(ctx, soP.id);
    assert.equal(made.created.length, 1, "una orden de producción para el difusor");
    const moD = await db.productionOrder.findFirstOrThrow({ where: { salesOrderId: soP.id } });
    assert.equal(n((await componentAvailability(ctx, moD.id)).find((c) => c.productId === base.id)!.missing), 3, "falta el subensamble");
    const moB = await createProduction(ctx, { productId: base.id, quantity: 3, warehouseId: main.id, origin: moD.number });
    await go(owner, "production", moB.id, "draft", "confirmed");
    await produce(ctx, moB.id);
    await go(owner, "production", moD.id, "draft", "confirmed");
    const wo = await db.workOrder.findFirstOrThrow({ where: { productionId: moD.id } });
    await workOrderAction(ctx, wo.id, "start");
    await workOrderAction(ctx, wo.id, "finish");
    await produce(ctx, moD.id);
    assert.deepEqual([await qtyAt(ctx, aceite.id, main.stockLocationId!), await qtyAt(ctx, frasco.id, main.stockLocationId!), await qtyAt(ctx, base.id, main.stockLocationId!), await qtyAt(ctx, difusor.id, main.stockLocationId!)], [44, 94, 0, 3], "consumo: 6 aceites, 6 frascos (3 de la base + 3 del difusor); terminado 3");
    const costB = await productionCost(ctx, moB.id);
    const costD = await productionCost(ctx, moD.id);
    same(costB.materialsUsed, 3 * (2 * 3_000 + 1_000), "costo de materiales del subensamble");
    const baseCost = n((await db.product.findUniqueOrThrow({ where: { id: base.id } })).cost);
    same(baseCost, 7_000, "el subensamble queda con su costo de producción (7.000 c/u) para valorar su consumo");
    same(costD.materialsUsed, 3 * (7_000 + 1_000), "costo de materiales del difusor incluye el subensamble a su costo");
    const difCost = n((await db.product.findUniqueOrThrow({ where: { id: difusor.id } })).cost);
    same(difCost, 8_000, "el difusor queda con su costo de producción (materiales) para la rentabilidad");
    const delP = await db.transfer.findFirstOrThrow({ where: { sourceType: "sales_order", sourceId: soP.id, status: { notIn: ["done", "canceled"] } } });
    await checkAvailability(ctx, delP.id);
    await validateTransfer(ctx, delP.id);
    const invP = await invoiceFromSalesOrder(ctx, soP.id);
    assert.equal((await db.salesOrder.findUniqueOrThrow({ where: { id: soP.id } })).status, "done");
    console.log("  lista con subensamble → OP desde el pedido → consumo y terminado → costo → entrega y factura: ok");

    // ═════════════ 4. Punto de venta ═════════════
    console.log("\n4. Punto de venta");
    await ensurePos(ctx);
    const reg = await db.posRegister.findFirstOrThrow();
    const stock0 = new Map((await db.product.findMany({ where: { id: { in: [crema.id, leche.id, pan.id] } } })).map((p) => [p.id, n(p.stock)]));
    const session = await openSession(ctx, reg.id, 100_000);
    const s1 = await createOrder(ctx, session.id, { customerId: cust.id, lines: [{ productId: combo.id, quantity: 2 }, { productId: crema.id, quantity: 1 }], payments: [{ method: "cash", amount: 20_000 }, { method: "card", amount: r2(2 * 12_000 * 1.19 + 11_900 - 20_000) }], clientKey: "e2e-full-sale-0001" });
    assert.equal(n(s1.order.total), r2(2 * 14_280 + 11_900));
    const again = await createOrder(ctx, session.id, { customerId: cust.id, lines: [{ productId: combo.id, quantity: 2 }, { productId: crema.id, quantity: 1 }], payments: [{ method: "cash", amount: 50_000 }], clientKey: "e2e-full-sale-0001" });
    assert.equal(again.replayed, true, "el reintento del cobro no vende dos veces");
    await createOrder(ctx, session.id, { lines: [{ productId: leche.id, quantity: 3 }, { productId: pan.id, quantity: 2 }], payments: [{ method: "transfer", amount: 13_000 }] });
    const cremaLine = (await db.posOrderLine.findMany({ where: { orderId: s1.order.id } })).find((l) => l.productId === crema.id)!;
    const refund = await refundOrder(ctx, s1.order.id, "cash", [{ lineId: cremaLine.id, quantity: 1 }]);
    assert.equal(n(refund.total), -11_900);
    await addCashMove(ctx, session.id, { kind: "EXPENSE", amount: 5_000, reason: "Domicilio", accountCode: "5195" });
    const closed = await closeSession(ctx, session.id, 100_000 + 20_000 - 11_900 - 5_000 - 500, "faltaron 500");
    same(closed.difference, -500, "arqueo: faltante de 500");
    const z = await zReport(ctx, session.id);
    const posOrders = await db.posOrder.findMany({ where: { sessionId: session.id } });
    same(sum(z.byTax, (t) => t.base), sum(posOrders, (o) => n(o.subtotal)), "informe Z: bases por tarifa = ventas netas sin IVA");
    same(sum(z.byTax, (t) => t.tax), sum(posOrders, (o) => n(o.tax)), "informe Z: IVA por tarifa = IVA de las ventas");
    same(z.net, sum(posOrders, (o) => n(o.total)), "informe Z: neto = ventas − devoluciones");
    check(z.byTax.some((t) => t.key === "exempt") && z.byTax.some((t) => t.key === "excluded"), "informe Z separa exento y excluido");
    same(z.byMethod.cash, 20_000 - 11_900, "informe Z: efectivo neto");
    const stock1 = new Map((await db.product.findMany({ where: { id: { in: [crema.id, leche.id, pan.id] } } })).map((p) => [p.id, n(p.stock)]));
    same(stock0.get(crema.id)! - stock1.get(crema.id)!, 2 + 1 - 1, "POS: crema descontada una sola vez (2 en combos + 1 − 1 devuelta)");
    same(stock0.get(leche.id)! - stock1.get(leche.id)!, 2 + 3, "POS: leche descontada una sola vez (2 en combos + 3)");
    same(stock0.get(pan.id)! - stock1.get(pan.id)!, 2, "POS: pan descontado");
    for (const o of posOrders) check((await db.transfer.count({ where: { sourceType: "pos_order", sourceId: o.id } })) === 1, `POS ${o.number}: un solo movimiento de inventario`);
    console.log("  turno → combo y varios medios de pago → reintento sin doble venta → devolución → gasto de caja → cierre con arqueo e informe Z: ok");

    // ═════════════ 5. Otros: Radar, calidad, gasto, nómina ═════════════
    console.log("\n5. Radar, calidad, gasto y nómina");
    await db.invoice.update({ where: { id: invP.id }, data: { dueDate: new Date(Date.now() - 40 * DAY) } });
    await runRadar(ctx);
    const overdueInsight = await db.insight.findFirst({ where: { detectorKey: "invoicing.overdue", entityId: invP.id } });
    check(!!overdueInsight && overdueInsight.severity === "HIGH", "Radar: la factura vencida hace 40 días aparece como riesgo alto", overdueInsight?.severity ?? "no apareció");
    await createNonconformity(ctx, { title: "Esencia con olor rancio", supplierId: sup.id, productId: esencia.id, severity: "HIGH" });
    const expense = await createExpense(ctx, { spentOn: today, category: "rent", amount: 1_500_000, vendor: "Inmobiliaria Centro", description: "Arriendo bodega" });
    const { employee: emp } = await createEmployee(ctx, { name: "Laura Operaria", position: "Operaria", hireDate: new Date("2025-01-15"), documentNumber: "1020304050", salaryAmount: 1_800_000 });
    await createPayslip(ctx, { employeeId: emp.id, period: ym, grossAmount: 2_000_000, deductions: 160_000, epsAmount: 80_000, pensionAmount: 80_000 });
    // La nómina electrónica solo se transmite cuando el mes terminó: se emite la del mes anterior
    const prevYm = (() => { const [y, m] = ym.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; })();
    await createPayslip(ctx, { employeeId: emp.id, period: prevYm, grossAmount: 2_000_000, deductions: 160_000, epsAmount: 80_000, pensionAmount: 80_000 });
    check((await emitPayroll(ctx, emp.id, prevYm)).status === "accepted", "nómina electrónica del mes anterior aceptada");
    let monthOpen = false; try { await emitPayroll(ctx, emp.id, ym); } catch { monthOpen = true; }
    check(monthOpen, "la nómina electrónica del mes en curso se rechaza");

    // ═════════════ Contabilización y cuadres ═════════════
    console.log("\nCuadres entre módulos");
    const sync = await syncPostings(ctx);
    check(sync.errors.length === 0, "contabilización automática sin errores", sync.errors.join(" | "));
    check(sync.pending === 0, "no queda nada por contabilizar", `${sync.pending}`);
    const setup = await loadSetup(ctx);
    const far = { from: dayDate("2000-01-01"), to: dayDate("2100-12-31") };
    const tb = await trialBalance(ctx, far.from, far.to);
    same(tb.totals.debit, tb.totals.credit, "balance de prueba: débitos = créditos");
    same(sum(tb.rows, (r) => (["ASSET", "EXPENSE"].includes(r.type) ? r.closing : -r.closing)), 0, "balance de prueba: saldos suman cero");
    const bal = (id: string) => tb.rows.find((r) => r.id === id)?.closing ?? 0;

    // Cartera
    const openInv = await db.invoice.findMany({ where: { type: { in: ["OUT_INVOICE", "OUT_DEBIT"] }, status: "issued" } });
    const agingC = await agingReport(ctx, "customers");
    same(agingC.totals.total, sum(openInv, (i) => n(i.balance)), "cartera por edades = saldos abiertos de facturas");
    same(bal(setup.roles.receivable.id), agingC.totals.total, "cuenta de clientes (contabilidad) = cartera por edades");
    check(agingC.totals.d60 > 0 || agingC.totals.d30 > 0, "la factura vencida está en una franja vencida de la cartera");
    const openBills = await db.bill.findMany({ where: { status: "posted" } });
    const agingS = await agingReport(ctx, "suppliers");
    same(agingS.totals.total, sum(openBills, (b) => n(b.balance)), "cuentas por pagar por edades = saldos de facturas de proveedor");
    same(bal(setup.roles.payable.id), agingS.totals.total, "cuenta de proveedores (contabilidad) = cuentas por pagar");

    // IVA
    const allInv = await db.invoice.findMany({ where: { status: { notIn: ["void", "draft"] } } });
    const allPos = await db.posOrder.findMany();
    const allBills = await db.bill.findMany({ where: { status: { not: "void" } } });
    const ivaDocs = r2(sum(allInv.filter((i) => i.type !== "OUT_REFUND"), (i) => n(i.tax)) - sum(allInv.filter((i) => i.type === "OUT_REFUND"), (i) => n(i.tax)) + sum(allPos, (o) => n(o.tax)));
    const now = new Date();
    const vs = await vatSummary(ctx, new Date(now.getTime() - 400 * DAY), new Date(now.getTime() + 2 * DAY));
    same(vs.generated, ivaDocs, "informe de IVA: generado = IVA de facturas y notas débito − notas crédito + caja");
    same(vs.deductible, sum(allBills, (b) => n(b.tax)), "informe de IVA: descontable = IVA de compras");
    same(vs.withheld, n(wIva.amount), "informe de IVA: reteIVA que nos practicó el cliente");
    const vr = await vatReport(ctx, far.from, far.to);
    same(vr.generated, vs.generated, "IVA generado: contabilidad = informe de Impuestos");
    same(vr.deductible, vs.deductible, "IVA descontable: contabilidad = informe de Impuestos");

    // Finanzas: ingresos, costos y rentabilidad
    const fin = await loadFinance(ctx, ym);
    const products = new Map((await db.product.findMany()).map((p) => [p.id, p]));
    const kit = async (id: string) => (await db.bom.findFirst({ where: { productId: id, type: "KIT", active: true }, include: { lines: true } }));
    const unitCost = async (id: string | null) => {
      if (!id) return 0;
      const p = products.get(id)!;
      if (p.kind !== "COMBO") return n(p.cost);
      const k = await kit(id);
      return k ? k.lines.reduce((s, l) => s + (n(l.quantity) / (n(k.quantity) || 1)) * n(products.get(l.componentId)?.cost), 0) : 0;
    };
    const invLines = await db.invoiceLine.findMany({ where: { invoice: { organizationId: org.id, status: { in: ["issued", "paid"] } } }, include: { invoice: { select: { type: true } } } });
    const posLines = await db.posOrderLine.findMany({ where: { order: { organizationId: org.id } } });
    let expCogs = 0;
    for (const l of invLines) expCogs += (l.invoice.type === "OUT_REFUND" ? -1 : 1) * n(l.quantity) * (await unitCost(l.productId));
    for (const l of posLines) expCogs += n(l.quantity) * (await unitCost(l.productId));
    const salesNet = r2(sum(allInv, (i) => (i.type === "OUT_REFUND" ? -1 : 1) * n(i.subtotal)));
    same(fin.income.invoiced, salesNet, "Finanzas: ingresos facturados = facturas + notas débito − notas crédito (sin IVA)");
    same(fin.income.pos, sum(allPos, (o) => n(o.subtotal)), "Finanzas: ventas de caja sin IVA, netas de devoluciones");
    same(sum(fin.profitability, (r) => r.revenue), r2(fin.income.invoiced + fin.income.pos + fin.income.other), "Finanzas: la rentabilidad por cliente suma los ingresos");
    same(sum(fin.profitability, (r) => r.cogs), r2(expCogs), "Finanzas: costo de lo vendido = cantidades × costo (los combos al costo de sus componentes)");
    same(sum(fin.profitability, (r) => r.grossMargin), r2(fin.income.invoiced + fin.income.pos - expCogs), "Finanzas: margen bruto = ventas − costo de lo vendido");
    same(sum(fin.productProfitability, (r) => r.cogs), sum(fin.profitability, (r) => r.cogs), "Finanzas: costo por producto = costo por cliente");
    const cogsDrift = r2(9 * (n(products.get(crema.id)!.cost) - costAtSale.crema));
    if (Math.abs(cogsDrift) > 0.01) console.log(`  ⚠ la crema vendida antes de la compra se costea hoy al promedio nuevo (${costAtSale.crema} → ${n(products.get(crema.id)!.cost)}): la rentabilidad de esa venta cambió ${cogsDrift} (no hay costo histórico por movimiento)`);
    same(n(fin.cost.actual.purchases ?? 0), sum(allBills, (b) => n(b.subtotal)), "Finanzas: compras = facturas de proveedor sin IVA");
    same(n(fin.cost.actual.rent ?? 0), 1_500_000, "Finanzas: el arriendo registrado");
    // Nómina en Finanzas = costo total para la empresa según la ficha (salario, auxilio, seguridad social, parafiscales y prestaciones)
    const empRow = await db.employee.findUniqueOrThrow({ where: { id: emp.id } });
    const orgSettings = (await prisma.organization.findUniqueOrThrow({ where: { id: org.id }, select: { settings: true } })).settings;
    const payrollCost = monthCost(payProfile(empRow), payrollParams(orgSettings, Number(ym.slice(0, 4))), ym)?.cost ?? 0;
    check(payrollCost > 1_800_000 * 1.3 && payrollCost < 1_800_000 * 1.7, "Nómina: el costo empresa de un salario de 1,8 M queda entre 1,3 y 1,7 veces el salario", String(payrollCost));
    same(n(fin.cost.actual.payroll ?? 0), payrollCost, "Finanzas: nómina = costo empresa de la ficha");
    same(fin.receivable, sum(openInv, (i) => n(i.balance)), "Finanzas: cartera = saldos abiertos (incluye notas débito)");
    same(fin.payable, agingS.totals.total, "Finanzas: por pagar = cuentas por pagar");

    // Analytics
    const board = async (key: string) => { const b = availableBoards(owner).find((x) => x.key === key); assert.ok(b, key); return b.compute(owner, makeRange("30")); };
    const kpi = (d: { kpis: { label: string; value: number }[] }, label: string) => d.kpis.find((k) => k.label === label)?.value ?? NaN;
    const bInv = await board("invoicing");
    same(kpi(bInv, "Facturado"), r2(sum(allInv, (i) => (i.type === "OUT_REFUND" ? -1 : 1) * n(i.total))), "Analytics: facturado (con IVA, menos notas crédito)");
    same(kpi(bInv, "Cartera"), agingC.totals.total, "Analytics: cartera = cartera por edades");
    same(kpi(bInv, "Cobrado"), sum(await db.payment.findMany({ where: { direction: "INBOUND" } }), (p) => n(p.amount)), "Analytics: cobrado = cobros registrados");
    const bRec = await board("receivables");
    same(kpi(bRec, "Cartera total"), agingC.totals.total, "Analytics: cartera total = cartera por edades");
    same(kpi(bRec, "Vencida"), agingC.totals.overdue, "Analytics: cartera vencida = vencida de la cartera por edades");
    const bPos = await board("pos");
    same(kpi(bPos, "Ventas netas"), sum(allPos, (o) => n(o.total)), "Analytics: ventas netas de caja = informe Z");
    same(kpi(bPos, "Diferencias de caja"), -500, "Analytics: diferencia de caja = arqueo");
    const bAcc = await board("accounting");
    same(kpi(bAcc, "Ingresos"), r2(salesNet + fin.income.pos), "Analytics (contabilidad): ingresos = ventas netas facturadas + caja");
    const bQ = await board("quality");
    same(kpi(bQ, "Proveedores afectados"), 1, "Analytics: proveedor con no conformidad");
    const bPur = await board("purchasing");
    same(kpi(bPur, "Cuentas por pagar"), agingS.totals.total, "Analytics: cuentas por pagar = cartera de proveedores");
    const bInvt = await board("inventory");
    const goods = (await db.product.findMany({ where: { kind: "GOODS", active: true } }));
    same(kpi(bInvt, "Valor del inventario"), sum(goods, (p) => Math.max(0, n(p.stock)) * n(p.cost)), "Analytics: valor del inventario = existencias × costo");

    // Fidelización: puntos del pedido + caja (la devolución parcial no los quita)
    const card = await db.loyaltyCard.findFirstOrThrow({ where: { programId: program.id, customerId: cust.id } });
    same(n(card.points), Math.floor(n(so.total) / 1_000) + Math.floor(n(s1.order.total) / 1_000), "puntos: 1 por cada 1.000 del pedido y de la venta de caja");
    console.log("  ⚠ la nota crédito parcial y la devolución parcial de caja no descuentan los puntos ganados (solo la devolución total o la cancelación los revierte)");

    // Un asiento vivo por documento
    const live = async (sourceType: string, ids: string[]) => {
      const entries = await db.journalEntry.findMany({ where: { sourceType, status: "posted", sourceId: { in: ids } }, select: { sourceId: true } });
      const count = new Map<string, number>();
      for (const e of entries) count.set(e.sourceId!, (count.get(e.sourceId!) ?? 0) + 1);
      const bad = ids.filter((id) => count.get(id) !== 1);
      check(bad.length === 0, `cada ${sourceType} tiene exactamente un asiento vivo (${ids.length})`, `${bad.length} con ${bad.map((id) => count.get(id) ?? 0).join(",")}`);
    };
    await live("invoice", allInv.filter((i) => n(i.total) > 0).map((i) => i.id));
    await live("bill", allBills.map((b) => b.id));
    await live("payment", (await db.payment.findMany({ where: { amount: { gt: 0 } } })).map((p) => p.id));
    await live("pos_order", allPos.map((o) => o.id));
    await live("pos_cash_move", (await db.posCashMove.findMany()).map((m) => m.id));
    await live("withholding", (await db.withholding.findMany()).map((w) => w.id));
    await live("fin_expense", (await db.finExpense.findMany()).map((e) => e.id));

    // ═════════════ Cierre de mes ═════════════
    console.log("\nCierre de mes");
    await setLockDate(ctx, today);
    const acc = new Map((await db.account.findMany()).map((a) => [a.code, a.id]));
    await assert.rejects(createManualEntry(ctx, { date: today, memo: "Ajuste tardío", lines: [{ accountId: acc.get("5195")!, debit: 1_000 }, { accountId: setup.roles.expensesPayable.id, credit: 1_000 }] }), /cerrado/);
    console.log("  periodo cerrado: no se registran asientos con fecha cerrada: ok");
    // Un gasto de un periodo cerrado ya no se borra (se corrige con un asiento en Contabilidad)
    await assert.rejects(deleteExpense(ctx, expense.id), /cerrado/);
    check(!!(await db.finExpense.findUnique({ where: { id: expense.id } })), "un gasto de un periodo cerrado no se puede borrar");
    const late = await createExpense(ctx, { spentOn: today, category: "utilities", amount: 300_000, vendor: "Energía", description: "Luz" });
    await syncPostings(ctx);
    const lateEntry = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "fin_expense", sourceId: late.id } });
    check(lateEntry.date.getTime() > dayDate(today).getTime(), "un gasto con fecha de un periodo cerrado se contabiliza en el primer día abierto", lateEntry.date.toISOString().slice(0, 10));
    await setLockDate(ctx, null);

    // ═════════════ Cuadre global ═════════════
    console.log("\nCuadre global");
    const [quants, moves, internal, lotQuants, allProducts] = await Promise.all([
      db.stockQuant.findMany(), db.stockMovement.findMany(), db.location.findMany({ where: { kind: "INTERNAL" } }), db.lotQuant.findMany(), db.product.findMany(),
    ]);
    const internalIds = new Set(internal.map((l) => l.id));
    let kardexBad = 0;
    for (const q of quants) {
      const inQ = sum(moves.filter((m) => m.productId === q.productId && m.toLocationId === q.locationId), (m) => n(m.quantity));
      const outQ = sum(moves.filter((m) => m.productId === q.productId && m.fromLocationId === q.locationId), (m) => n(m.quantity));
      if (Math.abs(inQ - outQ - n(q.quantity)) > 1e-6) kardexBad++;
    }
    check(kardexBad === 0, `Kardex = existencias en cada producto y ubicación (${quants.length} saldos)`, `${kardexBad} descuadres`);
    const cacheBad = allProducts.filter((p) => Math.abs(sum(quants.filter((q) => q.productId === p.id && internalIds.has(q.locationId)), (q) => n(q.quantity)) - n(p.stock)) > 1e-6);
    check(cacheBad.length === 0, "existencia del producto = suma de sus bodegas", cacheBad.map((p) => p.sku).join(","));
    const lotBad = quants.filter((q) => internalIds.has(q.locationId) && sum(lotQuants.filter((l) => l.productId === q.productId && l.locationId === q.locationId), (l) => n(l.quantity)) > n(q.quantity) + 1e-6);
    check(lotBad.length === 0, "lotes ≤ existencias en cada bodega");
    check(lotQuants.every((l) => n(l.quantity) >= -1e-9), "ningún lote en negativo");
    same(await lotQty("L-ENE"), 0, "lote L-ENE agotado (FEFO)");
    const negatives = quants.filter((q) => internalIds.has(q.locationId) && n(q.quantity) < -1e-9);
    check(negatives.length === 0, "sin existencias negativas", negatives.map((q) => allProducts.find((p) => p.id === q.productId)?.sku).join(","));
    const open = await db.transfer.findMany({ where: { status: { in: ["draft", "waiting", "ready"] } } });
    check(open.length === 0, "sin reservas ni entregas colgadas", open.map((t) => `${t.number}(${t.sourceType})`).join(", "));
    const entries = await db.journalEntry.findMany({ include: { lines: true } });
    const unbalanced = entries.filter((e) => Math.round(sum(e.lines, (l) => n(l.debit)) * 100) !== Math.round(sum(e.lines, (l) => n(l.credit)) * 100));
    check(unbalanced.length === 0, `todo asiento cuadra (${entries.length})`, unbalanced.map((e) => e.number).join(","));
    const bs = await balanceSheet(ctx, far.to);
    check(bs.balanced, "balance general: activo = pasivo + patrimonio", `${bs.totalAssets} vs ${bs.totalLiabilities} + ${bs.totalEquity}`);
    const tb2 = await trialBalance(ctx, far.from, far.to);
    same(tb2.totals.debit, tb2.totals.credit, "balance de prueba final en cero");

    console.log(`\n${passed} cuadres correctos, ${problems.length} descuadres`);
    if (problems.length) {
      console.log("Descuadres:\n - " + problems.join("\n - "));
      process.exitCode = 1;
    } else console.log("✔ Punta a punta: todas las cifras cuadran entre módulos");
  } finally {
    await cleanup();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
