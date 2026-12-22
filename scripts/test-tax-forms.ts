import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { saveProfile } from "@/lib/apps/tax/fiscal";
import { ensureConcepts, ensureTaxAccounts } from "@/lib/apps/tax/withholding";
import { draft350 } from "@/lib/apps/tax/forms/f350";
import { draft300 } from "@/lib/apps/tax/forms/f300";
import { draft110 } from "@/lib/apps/tax/forms/f110";
import { certificates220 } from "@/lib/apps/tax/forms/f220";
import { markFiled, round1000 } from "@/lib/apps/tax/forms/common";
import { art383Uvt, salaryWithholding } from "@/lib/apps/tax/forms/salary-withholding";
import { autoRateFor, saveAutoRetention, saveEmployeeWh, saveMap110, savePayrollWithholding } from "@/lib/apps/tax/forms/settings";
import { buildExogena, foldMinor, recordAttrs } from "@/lib/apps/tax/exogena/build";
import { splitPersonName } from "@/lib/apps/tax/exogena/thirds";
import { exoFileName, exoXml } from "@/lib/apps/tax/exogena/xml";
import { runPayroll } from "@/lib/apps/payroll-run";

/**
 * Borradores de formularios DIAN (350, 300, 110, 220) y exógena: totales desde retenciones, facturas, notas, compras,
 * gastos, punto de venta, contabilidad y nómina; retención por salarios (procedimiento 1) contra valores calculados a
 * mano; nómina sin cambios con la opción apagada; cuantías menores; datos faltantes de terceros; aislamiento.
 * Ejecutar: npx tsx --env-file=.env scripts/test-tax-forms.ts
 */
const SLUGS = ["test-tax-forms-a", "test-tax-forms-b"];
const MODELS = ["withholding", "withholdingConcept", "fiscalProfile", "taxDeadline", "payment", "journalEntry", "account", "posOrder", "posSession", "posRegister", "journal",
  "invoice", "bill", "finExpense", "finIncome", "payslip", "employee", "product", "customer", "supplier", "sequence", "domainEvent", "auditLog", "activity", "notification", "organizationModule"] as const;

async function cleanup() {
  const orgs = await prisma.organization.findMany({ where: { slug: { in: SLUGS } } });
  for (const { id } of orgs) {
    for (const m of MODELS) {
      const model = prisma[m as keyof typeof prisma] as unknown as { deleteMany?: (a: object) => Promise<unknown> } | undefined;
      if (m === "journalEntry") await prisma.journalEntryLine.deleteMany({ where: { entry: { organizationId: id } } });
      if (m === "invoice") await prisma.invoiceLine.deleteMany({ where: { invoice: { organizationId: id } } });
      if (m === "bill") await prisma.billLine.deleteMany({ where: { bill: { organizationId: id } } });
      if (m === "posOrder") await prisma.posOrderLine.deleteMany({ where: { order: { organizationId: id } } });
      await model?.deleteMany?.({ where: { organizationId: id } }).catch(() => undefined);
    }
  }
  await prisma.organization.deleteMany({ where: { slug: { in: SLUGS } } });
}

const box = (d: { boxes: { key?: string; value: number }[] }, k: string) => {
  const b = d.boxes.find((x) => x.key === k);
  assert.ok(b, `falta el renglón ${k}`);
  return b.value;
};
const at = (day: string) => new Date(`${day}T12:00:00-05:00`);
const dayUtc = (day: string) => new Date(`${day}T00:00:00.000Z`);
const U26 = 52_374;

async function main() {
  await cleanup();
  const orgA = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Forms A", status: "ACTIVE" } });
  const orgB = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Forms B", status: "ACTIVE" } });
  const a: ExecContext = { orgId: orgA.id, db: tenantDb(orgA.id), actorId: null };
  const b: ExecContext = { orgId: orgB.id, db: tenantDb(orgB.id), actorId: null };
  try {
    for (const o of [orgA, orgB]) await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: "tax" } });

    // ───── 1. Retención por salarios: procedimiento 1 contra valores hechos a mano (UVT 2026 = 52.374) ─────
    assert.equal(art383Uvt(95), 0, "hasta 95 UVT no hay retención");
    assert.equal(art383Uvt(150).toFixed(4), (55 * 0.19).toFixed(4), "95–150 UVT: 19 % marginal");
    assert.equal(art383Uvt(360).toFixed(4), (210 * 0.28 + 10).toFixed(4));
    // 3.000.000: subtotal 2.760.000 − 25 % = 2.070.000 (39,5 UVT) → 0
    assert.equal(salaryWithholding({ uvt: U26, earnings: 3_000_000, health: 120_000, pension: 120_000 }).amount, 0);
    // 10.000.000: aportes 900.000 (salud 4 %, pensión 4 % + solidaridad 1 %); 25 % de 9.100.000 = 2.275.000; base 6.825.000
    // = 130,3127 UVT → (130,3127 − 95) × 19 % = 6,7094 UVT × 52.374 = 351.399
    const r10 = salaryWithholding({ uvt: U26, earnings: 10_000_000, health: 400_000, pension: 500_000 });
    assert.equal(r10.base, 6_825_000); assert.equal(r10.amount, 351_399);
    // 20.000.000 con dependientes (tope 32 UVT = 1.675.968), prepagada 500.000 y vivienda 1.000.000: el 25 % (3.756.008)
    // topa en 790/12 UVT = 3.447.955; base 11.576.077 → 1.565.334
    const r20 = salaryWithholding({ uvt: U26, earnings: 20_000_000, health: 800_000, pension: 1_000_000, dependent: true, prepaidHealth: 500_000, housingInterest: 1_000_000 });
    assert.equal(r20.base, 11_576_077); assert.equal(r20.amount, 1_565_334); assert.equal(r20.limited, false);
    // Límite del 40 %: 5.000.000 con voluntarios 1.500.000, dependientes y vivienda: lo restado (3.400.000) topa en 1.840.000
    const r40 = salaryWithholding({ uvt: U26, earnings: 5_000_000, health: 200_000, pension: 200_000, voluntary: 1_500_000, dependent: true, housingInterest: 1_000_000 });
    assert.equal(r40.limited, true); assert.equal(r40.base, 2_760_000);
    assert.equal(round1000(351_399), 351_000); assert.equal(round1000(28_500), 29_000, "art. 577 E.T.: 500 o más sube");
    console.log("1. Procedimiento 1: tabla del art. 383, 25 % con tope de 790 UVT/12 y límite del 40 % cuadran con lo hecho a mano");

    // ───── Datos de la empresa A (marzo de 2026) ─────
    await saveProfile(a, "org", a.orgId, { personType: "JURIDICA", idType: "31", idNumber: "800197268", legalName: "Forms A SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: ["O-23"], incomeDeclarant: true, invoiceObligated: true, address: "Cra 7 # 1-1", cityCode: "11001", cityName: "Bogotá", ciiu: "6201" });
    await ensureTaxAccounts(a); await ensureConcepts(a);
    const concept = async (code: string) => (await a.db.withholdingConcept.findFirstOrThrow({ where: { code } })).id;
    const c1 = await a.db.customer.create({ data: { organizationId: a.orgId, name: "Cliente Uno SAS", taxId: "860034313-7" } });
    await saveProfile(a, "customer", c1.id, { personType: "JURIDICA", idType: "31", idNumber: "860034313", legalName: "Cliente Uno SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: [], incomeDeclarant: true, invoiceObligated: true, address: "Cl 1", cityCode: "05001" });
    const c2 = await a.db.customer.create({ data: { organizationId: a.orgId, name: "Cliente Sin Datos" } });
    const s1 = await a.db.supplier.create({ data: { organizationId: a.orgId, name: "Servicios SAS" } });
    await saveProfile(a, "supplier", s1.id, { personType: "JURIDICA", idType: "31", idNumber: "900123456", legalName: "Servicios SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: [], incomeDeclarant: true, invoiceObligated: true, address: "Cl 2", cityCode: "11001" });
    const s2 = await a.db.supplier.create({ data: { organizationId: a.orgId, name: "Laura Gómez" } });
    await saveProfile(a, "supplier", s2.id, { personType: "NATURAL", idType: "13", idNumber: "52123456", legalName: "Laura Gómez Ruiz", vatRegime: "NO_RESPONSABLE_IVA", responsibilities: [], incomeDeclarant: true, invoiceObligated: true, address: "Cl 3", cityCode: "11001" });
    const s3 = await a.db.supplier.create({ data: { organizationId: a.orgId, name: "Tienda Pequeña", taxId: "900555111" } });
    const p19 = await a.db.product.create({ data: { organizationId: a.orgId, sku: "P19", name: "Gravado", taxRate: 19 } });
    const p5 = await a.db.product.create({ data: { organizationId: a.orgId, sku: "P5", name: "Al 5", taxRate: 5 } });
    const pex = await a.db.product.create({ data: { organizationId: a.orgId, sku: "PEX", name: "Exento", taxRate: 0, vatType: "EXEMPT" } });
    const pexc = await a.db.product.create({ data: { organizationId: a.orgId, sku: "PEXC", name: "Excluido", taxRate: 0, vatType: "EXCLUDED" } });
    const svc = await a.db.product.create({ data: { organizationId: a.orgId, sku: "SVC", name: "Servicio", taxRate: 19, kind: "SERVICE" } });
    const day = at("2026-03-15");
    const fv1 = await a.db.invoice.create({ data: { organizationId: a.orgId, number: "FV-1", customerId: c1.id, subtotal: 1_200_000, tax: 200_000, total: 1_400_000, balance: 1_400_000, issuedAt: day, dueDate: day, status: "issued",
      lines: { create: [{ productId: p19.id, description: "A", quantity: 1, unitPrice: 1_000_000, taxRate: 19, subtotal: 1_000_000 }, { productId: p5.id, description: "B", quantity: 1, unitPrice: 200_000, taxRate: 5, subtotal: 200_000 }] } } });
    await a.db.invoice.create({ data: { organizationId: a.orgId, number: "FV-2", customerId: c2.id, subtotal: 400_000, tax: 0, total: 400_000, balance: 400_000, issuedAt: day, dueDate: day, status: "issued",
      lines: { create: [{ productId: pex.id, description: "C", quantity: 1, unitPrice: 300_000, taxRate: 0, subtotal: 300_000 }, { productId: pexc.id, description: "D", quantity: 1, unitPrice: 100_000, taxRate: 0, subtotal: 100_000 }] } } });
    await a.db.invoice.create({ data: { organizationId: a.orgId, number: "NC-1", type: "OUT_REFUND", refundOfId: fv1.id, customerId: c1.id, subtotal: 100_000, tax: 19_000, total: 119_000, balance: 0, issuedAt: day, dueDate: day, status: "paid",
      lines: { create: [{ productId: p19.id, description: "Dev", quantity: 1, unitPrice: 100_000, taxRate: 19, subtotal: 100_000 }] } } });
    // Una factura anulada no cuenta
    await a.db.invoice.create({ data: { organizationId: a.orgId, number: "FV-9", customerId: c1.id, subtotal: 9_000_000, tax: 1_710_000, total: 10_710_000, balance: 0, issuedAt: day, dueDate: day, status: "void",
      lines: { create: [{ productId: p19.id, description: "X", quantity: 1, unitPrice: 9_000_000, taxRate: 19, subtotal: 9_000_000 }] } } });
    const cash = await a.db.journal.create({ data: { organizationId: a.orgId, code: "CAJ", name: "Caja", type: "CASH" } });
    const reg = await a.db.posRegister.create({ data: { organizationId: a.orgId, name: "Caja 1", cashJournalId: cash.id } });
    const ses = await a.db.posSession.create({ data: { organizationId: a.orgId, number: "T-1", registerId: reg.id } });
    const pos1 = await a.db.posOrder.create({ data: { organizationId: a.orgId, number: "POS-1", sessionId: ses.id, subtotal: 500_000, tax: 95_000, total: 595_000, status: "paid", createdAt: day, customerDoc: "222222222222", customerName: "Consumidor final",
      lines: { create: [{ productId: p19.id, description: "A", quantity: 1, unitPrice: 500_000, taxRate: 19, subtotal: 500_000, total: 595_000 }] } } });
    await a.db.posOrder.create({ data: { organizationId: a.orgId, number: "POS-2", sessionId: ses.id, subtotal: 400_000, tax: 76_000, total: 476_000, status: "paid", createdAt: day, customerDocType: "CC", customerDoc: "1020304050", customerName: "Pedro Pablo León Díaz",
      lines: { create: [{ productId: p19.id, description: "A", quantity: 1, unitPrice: 400_000, taxRate: 19, subtotal: 400_000, total: 476_000 }] } } });
    await a.db.posOrder.create({ data: { organizationId: a.orgId, number: "POS-3", sessionId: ses.id, refundOfId: pos1.id, subtotal: -50_000, tax: -9_500, total: -59_500, status: "paid", createdAt: day,
      lines: { create: [{ productId: p19.id, description: "A", quantity: -1, unitPrice: 50_000, taxRate: 19, subtotal: -50_000, total: -59_500 }] } } });
    const b1 = await a.db.bill.create({ data: { organizationId: a.orgId, number: "FP-1", supplierId: s1.id, subtotal: 2_000_000, tax: 380_000, total: 2_380_000, balance: 2_243_000, issuedAt: day, dueDate: day, status: "posted",
      lines: { create: [{ productId: svc.id, description: "Soporte", quantity: 1, unitPrice: 2_000_000, taxRate: 19, subtotal: 2_000_000 }] } } });
    const b2 = await a.db.bill.create({ data: { organizationId: a.orgId, number: "FP-2", supplierId: s2.id, subtotal: 1_000_000, tax: 0, total: 1_000_000, balance: 900_000, issuedAt: day, dueDate: day, status: "posted",
      lines: { create: [{ description: "Honorarios", quantity: 1, unitPrice: 1_000_000, taxRate: 0, subtotal: 1_000_000 }] } } });
    await a.db.bill.create({ data: { organizationId: a.orgId, number: "FP-3", supplierId: s3.id, subtotal: 100_000, tax: 19_000, total: 119_000, balance: 119_000, issuedAt: day, dueDate: day, status: "posted",
      lines: { create: [{ productId: p19.id, description: "Insumo", quantity: 1, unitPrice: 100_000, taxRate: 19, subtotal: 100_000 }] } } });
    const wd = dayUtc("2026-03-15");
    await a.db.withholding.createMany({ data: [
      { organizationId: a.orgId, sourceType: "bill", sourceId: b1.id, kind: "RTEFTE", conceptId: await concept("SERVICIOS"), conceptName: "Servicios generales", base: 2_000_000, rate: 4, amount: 80_000, partnerName: "Servicios SAS", partnerIdNumber: "900123456", date: wd },
      { organizationId: a.orgId, sourceType: "bill", sourceId: b1.id, kind: "RTEIVA", conceptId: await concept("RETEIVA"), conceptName: "ReteIVA", base: 380_000, rate: 15, amount: 57_000, partnerName: "Servicios SAS", partnerIdNumber: "900123456", date: wd },
      { organizationId: a.orgId, sourceType: "bill", sourceId: b2.id, kind: "RTEFTE", conceptId: await concept("HONORARIOS_PN"), conceptName: "Honorarios PN", base: 1_000_000, rate: 10, amount: 100_000, partnerName: "Laura Gómez Ruiz", partnerIdNumber: "52123456", date: wd },
      { organizationId: a.orgId, sourceType: "invoice", sourceId: fv1.id, kind: "RTEFTE", conceptName: "Retención por servicios", base: 1_200_000, rate: 4, amount: 48_000, partnerName: "Cliente Uno SAS", partnerIdNumber: "860034313", date: wd },
      { organizationId: a.orgId, sourceType: "invoice", sourceId: fv1.id, kind: "RTEIVA", conceptName: "Retención de IVA", base: 200_000, rate: 15, amount: 30_000, partnerName: "Cliente Uno SAS", partnerIdNumber: "860034313", date: wd },
    ] });
    await a.db.finExpense.create({ data: { organizationId: a.orgId, spentOn: wd, category: "Servicios", vendor: "Servicios SAS", amount: 119_000, taxAmount: 19_000, supplierId: s1.id } });
    const emp = await a.db.employee.create({ data: { organizationId: a.orgId, name: "Ana María Pérez Gómez", documentType: "CC", documentNumber: "1020304050", contractType: "INDEFINITE", salaryAmount: 10_000_000, hireDate: new Date("2025-01-01T00:00:00Z") } });
    await a.db.payslip.create({ data: { organizationId: a.orgId, employeeId: emp.id, period: "2026-03", grossAmount: 10_000_000, deductions: 1_251_399, netAmount: 8_748_601, epsAmount: 400_000, pensionAmount: 500_000, withholdingAmount: 351_399, status: "PUBLISHED",
      lines: [{ label: "Salario", amount: 9_000_000, kind: "earning" }, { label: "Bono extra", amount: 1_000_000, kind: "earning" }, { label: "Salud (4%)", amount: 400_000, kind: "deduction" }, { label: "Pensión (4%)", amount: 400_000, kind: "deduction" }, { label: "Fondo de solidaridad (1%)", amount: 100_000, kind: "deduction" }, { label: "Retención en la fuente (procedimiento 1)", amount: 351_399, kind: "deduction" }] } });
    await saveAutoRetention(a, 1.1, 0.8);

    // Empresa B: datos propios que A nunca debe ver
    const cb = await b.db.customer.create({ data: { organizationId: b.orgId, name: "Cliente B" } });
    await b.db.invoice.create({ data: { organizationId: b.orgId, number: "FV-1", customerId: cb.id, subtotal: 7_000_000, tax: 1_330_000, total: 8_330_000, balance: 8_330_000, issuedAt: day, dueDate: day, status: "issued",
      lines: { create: [{ description: "B", quantity: 1, unitPrice: 7_000_000, taxRate: 19, subtotal: 7_000_000 }] } } });

    // ───── 2. Formulario 350 ─────
    assert.deepEqual(autoRateFor({ autoRetentionRate: 1.1, autoRetentionRatePrior: 0.8 }, 2026, 5), { rate: 0.8, prior: true, split: true }, "mayo de 2026: suspensión del Decreto 572");
    assert.equal(autoRateFor({ autoRetentionRate: 1.1, autoRetentionRatePrior: 0.8 }, 2025, 3).rate, 0.8, "antes de junio de 2025: tarifa anterior");
    const f350 = await draft350(a, 2026, 3);
    assert.equal(box(f350, "serviciosBasePJ"), 2_000_000); assert.equal(box(f350, "serviciosWhPJ"), 80_000);
    assert.equal(box(f350, "honorariosBasePN"), 1_000_000); assert.equal(box(f350, "honorariosWhPN"), 100_000, "persona natural según su RUT");
    assert.equal(box(f350, "laborBase"), 10_000_000); assert.equal(box(f350, "laborWh"), 351_000, "retención por salarios redondeada a miles");
    // Ingresos de marzo: facturas 1.600.000 − nota 100.000 + POS 850.000 = 2.350.000 × 1,1 % = 25.850 → 26.000
    assert.equal(box(f350, "autoBase"), 2_350_000); assert.equal(box(f350, "auto"), 26_000);
    assert.equal(box(f350, "rentaTotal"), 557_000); assert.equal(box(f350, "reteIva"), 57_000);
    assert.equal(box(f350, "total"), 614_000); assert.equal(f350.payable, 614_000);
    assert.equal(f350.boxes.find((x) => x.key === "laborWh")?.box, "93"); assert.equal(f350.boxes.find((x) => x.key === "auto")?.box, "68");
    assert.equal(box(await draft350(a, 2026, 4), "total"), 0, "abril sin movimientos");
    assert.equal(box(await draft350(b, 2026, 3), "total"), 0, "la empresa B no ve las retenciones de A");
    console.log("2. 350: retenciones por concepto (PJ/PN), salarios, autorretención 1,1 % y ReteIVA; totales con renglones redondeados");

    // ───── 3. Formulario 300 (bimestre marzo–abril) ─────
    const f300 = await draft300(a, 2026, 2);
    assert.equal(f300.period, "2026-B2");
    assert.equal(box(f300, "g19"), 1_900_000); assert.equal(box(f300, "g5"), 200_000);
    assert.equal(box(f300, "exempt"), 300_000); assert.equal(box(f300, "excluded"), 100_000);
    assert.equal(box(f300, "grossIncome"), 2_500_000); assert.equal(box(f300, "returns"), 150_000); assert.equal(box(f300, "netIncome"), 2_350_000);
    assert.equal(box(f300, "iva19"), 361_000); assert.equal(box(f300, "iva5"), 10_000); assert.equal(box(f300, "generated"), 371_000);
    assert.equal(box(f300, "buySvc19"), 2_100_000, "servicio de la factura + base del gasto con IVA"); assert.equal(box(f300, "buyGoods19"), 100_000); assert.equal(box(f300, "buyOther"), 1_000_000);
    assert.equal(box(f300, "dedSvc19"), 399_000); assert.equal(box(f300, "dedGoods19"), 19_000); assert.equal(box(f300, "deductibleTotal"), 418_000);
    assert.equal(box(f300, "ivaReturns"), 29_000, "IVA de nota crédito y devolución POS (28.500 → 29.000)");
    assert.equal(box(f300, "deductibleNet"), 447_000);
    assert.equal(box(f300, "periodFavor"), 76_000); assert.equal(box(f300, "withheld"), 30_000);
    assert.equal(box(f300, "favor"), 106_000); assert.equal(box(f300, "payable"), 0);
    assert.equal(box(await draft300(b, 2026, 2), "g19"), 7_000_000, "B solo ve lo suyo");
    console.log("3. 300: ingresos por tarifa, exentos y excluidos, devoluciones, IVA descontable de compras y gastos, ReteIVA como anticipo");

    // ───── 4. Formulario 110 (año 2026) ─────
    const acc = async (code: string, type: string) => (await a.db.account.findFirst({ where: { code } })) ?? a.db.account.create({ data: { organizationId: a.orgId, code, name: code, type } });
    const ids = { cash: await acc("1105", "ASSET"), sup: await acc("2205", "LIABILITY"), cap: await acc("3105", "EQUITY"), inc: await acc("4135", "INCOME"), ret: await acc("4175", "INCOME"), fin: await acc("4210", "INCOME"), cost: await acc("6135", "EXPENSE"), adm: await acc("5105", "EXPENSE"), fx: await acc("5305", "EXPENSE") };
    await a.db.journalEntry.create({ data: { organizationId: a.orgId, number: "AS-1", date: dayUtc("2026-06-30"), memo: "Resumen", total: 11_600_000, lines: { create: [
      { accountId: ids.cash.id, debit: 5_000_000, credit: 0 }, { accountId: ids.ret.id, debit: 500_000, credit: 0 }, { accountId: ids.cost.id, debit: 4_000_000, credit: 0 }, { accountId: ids.adm.id, debit: 2_000_000, credit: 0 }, { accountId: ids.fx.id, debit: 100_000, credit: 0 },
      { accountId: ids.sup.id, debit: 0, credit: 1_000_000 }, { accountId: ids.inc.id, debit: 0, credit: 10_000_000 }, { accountId: ids.fin.id, debit: 0, credit: 200_000 }, { accountId: ids.cap.id, debit: 0, credit: 400_000 },
    ] } } });
    const f110 = await draft110(a, 2026);
    assert.equal(box(f110, "cash"), 5_000_000); assert.equal(box(f110, "grossEquity"), 5_000_000); assert.equal(box(f110, "liabilities"), 1_000_000); assert.equal(box(f110, "netEquity"), 4_000_000);
    assert.equal(box(f110, "ordinaryIncome"), 10_000_000, "41 sin 4175"); assert.equal(box(f110, "financialIncome"), 200_000); assert.equal(box(f110, "otherIncome"), 0);
    assert.equal(box(f110, "grossIncome"), 10_200_000); assert.equal(box(f110, "returns"), 500_000); assert.equal(box(f110, "netIncome"), 9_700_000);
    assert.equal(box(f110, "costs"), 4_000_000); assert.equal(box(f110, "adminExpenses"), 2_000_000); assert.equal(box(f110, "financialExpenses"), 100_000); assert.equal(box(f110, "totalCosts"), 6_100_000);
    assert.equal(box(f110, "ordinaryProfit"), 3_600_000); assert.equal(box(f110, "incomeTax"), 1_260_000, "35 %");
    assert.equal(box(f110, "selfWithholdings"), 26_000, "autorretención del año (solo marzo tuvo ingresos)"); assert.equal(box(f110, "otherWithholdings"), 48_000, "retención que le practicó el cliente");
    assert.equal(box(f110, "totalWithholdings"), 74_000); assert.equal(box(f110, "payable"), 1_186_000);
    assert.equal(f110.boxes.find((x) => x.key === "taxableIncome")?.box, "79");
    await saveMap110(a, { cash: [], otherAssets: ["11"] });
    const f110b = await draft110(a, 2026);
    assert.equal(box(f110b, "cash"), 0); assert.equal(box(f110b, "otherAssets"), 5_000_000, "el mapeo de cuentas es editable por empresa");
    await assert.rejects(saveMap110(a, { cash: ["11a"] }), /códigos de cuenta/);
    assert.equal(box(await draft110(b, 2026), "grossEquity"), 0, "B no ve la contabilidad de A");
    console.log("4. 110: patrimonio, ingresos, costos y gastos desde la contabilidad con el mapeo PUC editable; 35 % y créditos");

    // ───── 5. Formulario 220 ─────
    const c220 = await certificates220(a, 2026);
    assert.equal(c220.rows.length, 1);
    assert.deepEqual({ ...c220.rows[0].income }, { salaries: 9_000_000, benefits: 0, severance: 0, otherPayments: 1_000_000, gross: 10_000_000, health: 400_000, pension: 500_000, voluntary: 0, afc: 0, withholding: 351_399, slips: 1 });
    assert.equal((await certificates220(b, 2026)).rows.length, 0);
    console.log("5. 220: salarios, otros pagos, aportes y retención desde los desprendibles publicados");

    // ───── 6. Nómina: apagado no cambia nada; encendido descuenta la retención ─────
    const run1 = await runPayroll(a, "2026-04", {});
    assert.equal(run1.drafts, 1);
    const off = await a.db.payslip.findFirstOrThrow({ where: { employeeId: emp.id, period: "2026-04" } });
    assert.equal(off.withholdingAmount, null, "con la opción apagada no se calcula");
    assert.ok(!(off.lines as { label: string }[]).some((l) => /Retención/.test(l.label)));
    assert.equal(Number(off.deductions), 900_000, "solo salud, pensión y solidaridad");
    await savePayrollWithholding(a, true);
    await saveEmployeeWh(a, emp.id, { dependent: false, housing: 0, prepaid: 0, voluntary: 0 });
    const run2 = await runPayroll(a, "2026-05", {});
    assert.equal(run2.drafts, 1);
    const on = await a.db.payslip.findFirstOrThrow({ where: { employeeId: emp.id, period: "2026-05" } });
    assert.equal(Number(on.withholdingAmount), 351_399, "10.000.000 → 351.399 (procedimiento 1)");
    assert.equal(Number(on.deductions), 900_000 + 351_399);
    assert.equal(Number(on.netAmount), 10_000_000 - 900_000 - 351_399);
    await saveEmployeeWh(a, emp.id, { dependent: true, housing: 0, prepaid: 0, voluntary: 0 });
    await runPayroll(a, "2026-06", {});
    const dep = await a.db.payslip.findFirstOrThrow({ where: { employeeId: emp.id, period: "2026-06" } });
    assert.ok(Number(dep.withholdingAmount) < 351_399, "los dependientes bajan la retención");
    await savePayrollWithholding(a, false);
    console.log("6. Nómina: apagada por defecto (sin cambios); encendida descuenta 351.399 en un salario de 10.000.000");

    // ───── 7. Exógena ─────
    const e = await buildExogena(a, 2026);
    const f1001 = e.formats["1001"];
    const s1Row = f1001.find((r) => r.cpt === "5004" && r.third.id === "900123456");
    assert.ok(s1Row); assert.equal(s1Row.values.pago, 2_000_000); assert.equal(s1Row.values.retp, 80_000); assert.equal(s1Row.values.comun, 57_000);
    const s2Row = f1001.find((r) => r.cpt === "5002");
    assert.equal(s2Row?.third.id, "52123456"); assert.equal(s2Row?.values.retp, 100_000);
    assert.equal(s2Row?.third.natural, true); assert.equal(recordAttrs("1001", s2Row!).apl1, "Gómez", "persona natural: apellidos y nombres, sin razón social");
    assert.equal(recordAttrs("1001", s2Row!).raz, "");
    // Bajo 3 UVT (157.122) y sin retención: cuantías menores
    const minor = f1001.filter((r) => r.third.id === "222222222");
    assert.deepEqual(minor.map((r) => [r.cpt, r.values.pago]).sort(), [["5007", 100_000], ["5016", 100_000]]);
    assert.ok(minor.every((r) => r.third.idType === "43"));
    const f1007 = e.formats["1007"];
    assert.equal(f1007.find((r) => r.third.id === "860034313")?.values.ibru, 1_200_000);
    assert.equal(f1007.find((r) => r.third.id === "860034313")?.values.dred, 100_000);
    assert.equal(f1007.find((r) => r.third.id === "1020304050")?.values.ibru, 400_000, "cliente identificado en el punto de venta");
    const fc = f1007.find((r) => r.third.id === "222222222");
    assert.equal(fc?.values.ibru, 500_000, "consumidor final del POS agrupado en 222222222"); assert.equal(fc?.values.dred, 50_000);
    assert.equal(e.formats["1006"].find((r) => r.third.id === "222222222")?.values.imp, 95_000);
    assert.equal(e.formats["1005"].find((r) => r.third.id === "900123456")?.values.vimp, 399_000, "IVA de la factura y del gasto");
    assert.deepEqual(e.formats["1003"].map((r) => [r.cpt, r.values.valor, r.values.ret]).sort(), [["1303", 1_200_000, 48_000], ["1309", 200_000, 30_000]]);
    // Saldos al 31 de diciembre: FV-1 1.400.000 − 78.000 retenciones − 119.000 nota = 1.203.000 (≥ 12 UVT); FV-2 400.000 < 628.488 → menores
    const f1008 = e.formats["1008"];
    assert.equal(f1008.find((r) => r.third.id === "860034313")?.values.sal, 1_203_000);
    assert.equal(f1008.find((r) => r.third.id === "222222222")?.values.sal, 400_000);
    assert.equal(e.formats["1009"].find((r) => r.third.id === "900123456")?.values.sal, 2_243_000);
    const r2276 = e.formats["2276"].find((r) => r.third.id === "1020304050");
    assert.equal(r2276?.values.pasa, 9_000_000); assert.equal(r2276?.values.vare, 351_399); assert.equal(r2276?.values.tingbtp, 10_000_000);
    assert.equal(recordAttrs("2276", r2276!).tdocb, "13");
    // Terceros con datos incompletos
    const gapC2 = e.gaps.find((g) => g.third.name === "Cliente Sin Datos");
    assert.ok(gapC2?.missing.includes("número de documento"), "cliente sin NIT");
    assert.ok(e.gaps.find((g) => g.third.kind === "employee")?.missing.includes("dirección"), "colaborador sin dirección");
    assert.ok(!e.gaps.some((g) => g.third.id === "900123456"), "proveedor con RUT completo no aparece");
    assert.deepEqual(splitPersonName("Ana María Pérez Gómez"), { first1: "Ana", first2: "María", last1: "Pérez", last2: "Gómez" });
    assert.equal(e.obligated.agent, true, "practicó retenciones: obligada (num. 6)");
    // XML del 1001: encabezado con CantReg y ValorTotal (suma de conceptos, como pide el anexo)
    const xml = exoXml("1001", 2026, f1001, { consecutive: 1, now: new Date("2027-04-01T15:00:00Z") });
    assert.match(xml, /<CantReg>4<\/CantReg>/);
    assert.match(xml, new RegExp(`<ValorTotal>${f1001.reduce((s, r) => s + Number(r.cpt), 0)}</ValorTotal>`));
    assert.match(xml, /<pagos cpt="5002" tdoc="13" nid="52123456" apl1="Gómez" apl2="Ruiz" nom1="Laura"/);
    assert.match(xml, /<Formato>1001<\/Formato><Version>11<\/Version>/, "año gravable 2026: versión 11");
    assert.equal(exoFileName("1001", 2025, { sendYear: 2026, consecutive: 3 }), "Dmuisca_0101001102026" + "00000003.xml");
    assert.equal(foldMinor([], () => true).length, 0);
    const eb = await buildExogena(b, 2026);
    assert.ok(!eb.formats["1007"].some((r) => r.third.id === "860034313") && eb.formats["2276"].length === 0, "B no ve terceros ni nómina de A");
    console.log("7. Exógena: 1001 con cuantías menores (3 UVT), 1003, 1005, 1006, 1007 con POS y consumidor final, 1008/1009 (12 UVT), 2276, terceros incompletos y XML");

    // ───── 8. Marcar como presentado ─────
    await assert.rejects(markFiled(a, { obligation: "RTEFTE", period: "2026-03", filingNumber: "abc" }), /número del formulario/);
    await assert.rejects(markFiled(a, { obligation: "RTEFTE", period: "2026-03", filingNumber: "3500612345678", filedOn: "2999-01-01" }), /futura/);
    await markFiled(a, { obligation: "RTEFTE", period: "2026-03", filingNumber: "3500612345678", filedOn: "2026-04-10", amount: 614_000 });
    const dl = await a.db.taxDeadline.findFirstOrThrow({ where: { obligation: "RTEFTE", period: "2026-03" } });
    assert.equal(dl.filingNumber, "3500612345678"); assert.equal(dl.filedAt?.toISOString().slice(0, 10), "2026-04-10"); assert.equal(Number(dl.filedAmount), 614_000);
    assert.equal(await b.db.taxDeadline.count(), 0, "B no ve los vencimientos de A");
    await markFiled(a, { obligation: "RTEFTE", period: "2026-03", undo: true });
    assert.equal((await a.db.taxDeadline.findFirstOrThrow({ where: { obligation: "RTEFTE", period: "2026-03" } })).filedAt, null);
    console.log("8. Marcar como presentado: número del formulario, fecha y valor en el calendario; deshacer");

    console.log("\nOK test-tax-forms");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
