import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { nitDv, saveProfile } from "@/lib/apps/tax/fiscal";
import { computeWithholdings, ensureConcepts, ensureTaxAccounts, form350, certificateData, orgUvt, proposeForBill, saveConcept, setBillWithholdings, TABLE_572, uvtFor, withheldParties } from "@/lib/apps/tax/withholding";
import { cufe, emitInvoice, emitPayroll, lastMessages, retryDocument, saveResolution, sendDocument, stamp } from "@/lib/apps/tax/einvoice";
import { PROVIDERS } from "@/lib/apps/tax/providers";
import { certificateAlert, saveCertificate, saveUvt, taxConfig } from "@/lib/apps/tax/config";
import { obligations, vatPeriods, vatSummary } from "@/lib/apps/tax/reports";
import { creditNote } from "@/lib/apps/invoicing";

/**
 * Revisión a fondo de Impuestos y DIAN: NIT escrito con DV, régimen simple y grandes contribuyentes en retenciones,
 * ReteICA en porcentaje, UVT configurable, anulados fuera de los reportes, vigencia y rango de la resolución,
 * reintento de rechazados con el mismo número, envíos simultáneos, caída del proveedor, certificado digital,
 * IVA por bimestre/cuatrimestre con horario de Colombia y aislamiento entre empresas.
 */
const SLUGS = ["test-tax-deep-a", "test-tax-deep-b"];
const MODELS = ["eDocument", "dianResolution", "eInvoiceSettings", "withholding", "withholdingConcept", "fiscalProfile", "taxDeadline", "payment", "journalEntry", "account", "journal", "accountingConfig",
  "invoice", "bill", "payslip", "employee", "customer", "supplier", "sequence", "domainEvent", "auditLog", "activity", "organizationModule", "posOrder"] as const;

async function cleanup() {
  const orgs = await prisma.organization.findMany({ where: { slug: { in: SLUGS } } });
  for (const { id } of orgs) {
    for (const m of MODELS) {
      const model = prisma[m as keyof typeof prisma] as unknown as { deleteMany?: (a: object) => Promise<unknown> } | undefined;
      if (m === "journalEntry") await prisma.journalEntryLine.deleteMany({ where: { entry: { organizationId: id } } });
      if (m === "invoice") await prisma.invoiceLine.deleteMany({ where: { invoice: { organizationId: id } } });
      if (m === "bill") await prisma.billLine.deleteMany({ where: { bill: { organizationId: id } } });
      await model?.deleteMany?.({ where: { organizationId: id } }).catch(() => undefined);
    }
  }
  await prisma.organization.deleteMany({ where: { slug: { in: SLUGS } } });
}

const party = (o: Partial<{ personType: string; vatRegime: string; responsibilities: string[]; incomeDeclarant: boolean }> = {}) => ({ personType: "JURIDICA", vatRegime: "RESPONSABLE_IVA", responsibilities: [] as string[], incomeDeclarant: true, ...o });
const amounts = (r: { kind: string; amount: number }[]) => Object.fromEntries(r.map((w) => [w.kind, w.amount]));
const bogotaToday = () => stamp(new Date()).date;
const shift = (days: number) => new Date(Date.parse(`${bogotaToday()}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function main() {
  await cleanup();
  const orgA = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Deep A", status: "ACTIVE" } });
  const orgB = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Deep B", status: "ACTIVE" } });
  const a: ExecContext = { orgId: orgA.id, db: tenantDb(orgA.id), actorId: null };
  const b: ExecContext = { orgId: orgB.id, db: tenantDb(orgB.id), actorId: null };
  const original = PROVIDERS[0].send;
  try {
    for (const o of [orgA, orgB]) await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: "tax" } });

    // ───── 1. NIT y dígito de verificación ─────
    assert.equal(nitDv("860034313"), "7", "Davivienda");
    assert.equal(nitDv("800197268"), "4", "DIAN");
    const orgData = { personType: "JURIDICA", idType: "31", legalName: "Deep A SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: ["O-23"], incomeDeclarant: true, invoiceObligated: true, address: "Cra 7", cityCode: "11001", cityName: "Bogotá", einvoiceEmail: "fe@a.test" };
    const p1 = await saveProfile(a, "org", a.orgId, { ...orgData, idNumber: "800.197.268-4" });
    assert.equal(p1.idNumber, "800197268", "el DV escrito con guion no queda pegado al NIT");
    assert.equal(p1.dv, "4");
    await assert.rejects(saveProfile(a, "org", a.orgId, { ...orgData, idNumber: "800197268-5" }), /dígito de verificación de ese NIT es 4/);
    await assert.rejects(saveProfile(a, "org", a.orgId, { ...orgData, idNumber: "800197268-4", dv: "3" }), /no coincide/);
    await assert.rejects(saveProfile(a, "org", a.orgId, { ...orgData, idNumber: "1234567890123456" }), /máximo 15/);
    assert.equal((await obligations(a, 2027)).lastDigit, "8", "el calendario usa el último dígito del NIT, no el DV");
    console.log("1. NIT con DV escrito: separado y validado; calendario con el dígito correcto");

    // ───── 2. Retenciones: reglas ─────
    const concepts = TABLE_572.map((x, i) => ({ id: `c${i}`, kind: x.kind, code: x.code, name: x.name, baseUvt: x.baseUvt, rate: x.rate, rateNonDeclarant: x.rateNonDeclarant ?? null, accountCode: x.accountCode, active: x.active ?? true }));
    const uvt = 52_374;
    const svc = [{ amount: 1_000_000, tax: 190_000, service: true }];
    assert.deepEqual(amounts(computeWithholdings({ buyer: party({ vatRegime: "SIMPLE", responsibilities: ["O-47"] }), seller: party(), concepts, lines: svc, uvt })), {}, "el régimen simple no practica retención en la fuente (art. 911 E.T.)");
    assert.deepEqual(amounts(computeWithholdings({ buyer: party({ responsibilities: ["O-23"] }), seller: party({ responsibilities: ["O-13"] }), concepts, lines: svc, uvt })), { RTEFTE: 40_000 }, "a un gran contribuyente no se le retiene IVA");
    assert.deepEqual(amounts(computeWithholdings({ buyer: party({ responsibilities: ["O-23"] }), seller: party(), concepts, lines: svc, uvt })), { RTEFTE: 40_000, RTEIVA: 28_500 }, "agente de IVA a responsable: 15 % del IVA");
    assert.deepEqual(amounts(computeWithholdings({ buyer: party(), seller: party({ vatRegime: "NO_RESPONSABLE_IVA" }), concepts, lines: svc, uvt })), { RTEFTE: 40_000 }, "no responsable de IVA: sin ReteIVA");
    assert.deepEqual(amounts(computeWithholdings({ buyer: party({ responsibilities: ["O-23"] }), seller: party(), concepts, lines: [{ amount: 100_000, tax: 19_000, service: true }], uvt })), {}, "bajo la base mínima no hay renta ni ReteIVA");
    assert.equal(computeWithholdings({ buyer: party(), seller: party(), concepts, lines: [{ amount: 1_234_567, tax: 0, service: true }], uvt })[0].amount, 49_383, "redondeo al peso (1.234.567 × 4 % = 49.382,68)");
    const ica = concepts.map((c) => (c.code === "ICA_SERVICIOS" ? { ...c, rate: 0.966, active: true } : c));
    assert.equal(amounts(computeWithholdings({ buyer: { ...party(), icaAgent: true }, seller: party(), concepts: ica, lines: svc, uvt })).RTEICA, 9_660, "ReteICA de Bogotá 9,66 por mil sobre 1.000.000");

    await ensureTaxAccounts(a); await ensureConcepts(a);
    await assert.rejects(saveConcept(a, { kind: "RTEICA", code: "ICA_SERVICIOS", name: "ICA", baseUvt: 4, rate: 9.66, accountCode: "2368", active: true }), /va en porcentaje.*0\.966/);
    console.log("2. Retenciones: régimen simple, gran contribuyente, ReteIVA, base mínima, redondeo y ReteICA en %");

    // ───── 3. UVT configurable por empresa ─────
    assert.equal(uvtFor(2027).official, false);
    await saveUvt(a, 2027, 55_000);
    assert.deepEqual([(await orgUvt(a, 2027)).value, (await orgUvt(a, 2027)).custom], [55_000, true]);
    assert.equal((await orgUvt(a, 2028)).value, 55_000, "un año sin valor usa el último conocido (también el de la empresa)");
    assert.equal((await orgUvt(b, 2027)).value, 52_374, "la UVT de una empresa no cambia la de otra");
    await assert.rejects(saveUvt(a, 2027, 55), /valor de la UVT/);
    const sup = await a.db.supplier.create({ data: { organizationId: a.orgId, name: "Proveedor SAS", taxId: "890903938-8" } });
    const mkBill = (number: string, subtotal: number, issuedAt = new Date()) => a.db.bill.create({ data: { organizationId: a.orgId, number, supplierId: sup.id, subtotal, tax: subtotal * 0.19, total: subtotal * 1.19, balance: subtotal * 1.19, dueDate: issuedAt, issuedAt,
      lines: { create: [{ description: "Insumo", quantity: 1, unitPrice: subtotal, taxRate: 19, subtotal, productId: "bien-sin-ficha" }] } } });
    // 540.000 en 2027: con la UVT de la empresa (10 × 55.000 = 550.000) no llega a la base de compras; con la de 2026 sí llegaría
    const b27 = await mkBill("FP-27", 540_000, new Date("2027-02-01T15:00:00Z"));
    const prop = await proposeForBill(a, b27.id);
    assert.equal(prop.uvt.value, 55_000);
    assert.ok(!prop.proposed.some((w) => w.kind === "RTEFTE"), "la base mínima usa la UVT configurada (540.000 < 10 × 55.000)");
    await saveUvt(a, 2027, null);
    assert.equal((await taxConfig(a)).uvt["2027"], undefined, "vacío vuelve a la oficial");
    console.log("3. UVT configurable por empresa y año, aislada entre empresas");

    // ───── 4. Retenciones de documentos anulados fuera de 350, certificados y terceros ─────
    const bill1 = await mkBill("FP-1", 1_000_000);
    const bill2 = await mkBill("FP-2", 1_000_000);
    await setBillWithholdings(a, bill1.id); await setBillWithholdings(a, bill2.id);
    const now = new Date();
    const f1 = await form350(a, Number(bogotaToday().slice(0, 4)), Number(bogotaToday().slice(5, 7)));
    await a.db.bill.update({ where: { id: bill2.id }, data: { status: "void" } });
    const f2 = await form350(a, Number(bogotaToday().slice(0, 4)), Number(bogotaToday().slice(5, 7)));
    assert.equal(f2.total * 2, f1.total, "la compra anulada sale del formulario 350");
    const yearRange = { from: new Date(Date.UTC(now.getUTCFullYear() - 1, 0, 1)), to: new Date(Date.UTC(now.getUTCFullYear() + 2, 0, 1)) };
    const cert = await certificateData(a, { partnerIdNumber: "890903938", partnerName: "", kind: "RTEFTE", ...yearRange });
    assert.equal(cert.amount, f2.renta, "el certificado no incluye la compra anulada");
    assert.equal((await certificateData(a, { partnerIdNumber: "", partnerName: "", kind: "RTEFTE", ...yearRange })).amount, 0, "sin tercero no se suma a todos los proveedores");
    assert.equal((await withheldParties(a, yearRange.from, yearRange.to)).find((p) => p.kind === "RTEFTE")?.amount, f2.renta);
    console.log("4. Anulados fuera del 350, certificados y lista de terceros; certificado exige tercero");

    // ───── 5. Resolución: vigencia (días de Colombia), rango y números usados ─────
    const cus = await a.db.customer.create({ data: { organizationId: a.orgId, name: "Cliente SA", taxId: "899999068-1" } });
    await saveProfile(a, "customer", cus.id, { personType: "JURIDICA", idType: "31", idNumber: "899999068", legalName: "Cliente SA", vatRegime: "RESPONSABLE_IVA", responsibilities: [], incomeDeclarant: true, invoiceObligated: true, einvoiceEmail: "fe@cliente.test" });
    const mkInv = (number: string, subtotal: number, taxRate = 19, issuedAt = new Date()) => a.db.invoice.create({ data: { organizationId: a.orgId, number, customerId: cus.id, subtotal, tax: Math.round(subtotal * taxRate) / 100, total: subtotal + Math.round(subtotal * taxRate) / 100, balance: subtotal + Math.round(subtotal * taxRate) / 100, dueDate: new Date(Date.now() + 30 * 86_400_000), issuedAt,
      lines: { create: [{ description: "Producto", quantity: 1, unitPrice: subtotal, taxRate, subtotal }] } } });
    const KEY = "fc8eac422eba16e22ffd8c6f94b3f40a6e38162c";
    const res = { docType: "INVOICE", number: "18760000001", prefix: "SETP", technicalKey: KEY, active: true };
    const inv0 = await mkInv("FV-0", 100_000);
    const r1 = await saveResolution(a, { ...res, rangeFrom: 1, rangeTo: 3, validFrom: shift(-30), validTo: shift(-1) });
    await assert.rejects(emitInvoice(a, inv0.id), /venció el/);
    await saveResolution(a, { ...res, id: r1.id, rangeFrom: 1, rangeTo: 3, validFrom: shift(1), validTo: shift(300) });
    await assert.rejects(emitInvoice(a, inv0.id), /todavía no está vigente/);
    await saveResolution(a, { ...res, id: r1.id, rangeFrom: 1, rangeTo: 3, validFrom: shift(-30), validTo: bogotaToday() });
    const d0 = await emitInvoice(a, inv0.id);
    assert.equal(d0.status, "accepted", "el último día de vigencia (hora de Colombia) todavía se puede facturar");
    assert.equal(d0.number, "SETP1");
    await assert.rejects(saveResolution(a, { ...res, id: r1.id, rangeFrom: 1, rangeTo: 3, next: 1, validFrom: shift(-30), validTo: shift(300) }), /SETP1 ya se emitió.*2 o mayor/);
    await saveResolution(a, { ...res, id: r1.id, rangeFrom: 1, rangeTo: 3, next: 2, validFrom: shift(-30), validTo: shift(300) });

    // CUFE consistente con número, fecha, valores y clave técnica
    const pay = d0.payload as { number: string; issueDate: string; issueTime: string; totals: { lineExtension: number; payable: number }; taxes: { amount: number }[]; issuer: { id: string }; customer: { id: string } };
    assert.equal(pay.number, d0.number);
    assert.equal(cufe({ number: pay.number, date: pay.issueDate, time: pay.issueTime, subtotal: pay.totals.lineExtension, iva: pay.taxes.reduce((s, t) => s + t.amount, 0), inc: 0, ica: 0, total: pay.totals.payable, issuerNit: pay.issuer.id, buyerId: pay.customer.id, key: KEY, env: "2" }), d0.uuid, "el CUFE corresponde al número y valores del documento");
    assert.ok(d0.qrData.endsWith(d0.uuid));

    // Dos emisiones al tiempo de la misma factura: un solo documento
    const inv1 = await mkInv("FV-1", 200_000);
    const [x, y] = await Promise.all([emitInvoice(a, inv1.id), emitInvoice(a, inv1.id)]);
    assert.equal(x.id, y.id, "la misma factura no se emite dos veces");
    assert.equal(await a.db.eDocument.count({ where: { sourceId: inv1.id } }), 1);
    console.log("5. Resolución: vigencia por día de Colombia, números usados protegidos, CUFE consistente, sin doble emisión");

    // ───── 6. Rechazo con mensaje claro y reintento con el mismo número ─────
    const used = (await a.db.dianResolution.findUniqueOrThrow({ where: { id: r1.id } })).next;
    await saveResolution(a, { ...res, id: r1.id, rangeFrom: 1, rangeTo: 50, next: used, validFrom: shift(-30), validTo: shift(300) });
    const bad = await mkInv("FV-2", 100_000, 16);
    const rej = await emitInvoice(a, bad.id);
    assert.equal(rej.status, "rejected");
    assert.match(lastMessages(rej).join(" "), /Tarifa de IVA no válida para la DIAN: 16 %/, "el rechazo explica la causa");
    await prisma.invoiceLine.updateMany({ where: { invoiceId: bad.id }, data: { taxRate: 19 } });
    await a.db.invoice.update({ where: { id: bad.id }, data: { tax: 19_000, total: 119_000, balance: 119_000 } });
    const fixed = await retryDocument(a, rej.id);
    assert.equal(fixed.id, rej.id);
    assert.equal(fixed.status, "accepted", "corregida la factura, el reintento la regenera y la DIAN (simulada) la acepta");
    assert.equal(fixed.number, rej.number, "se reutiliza el número del rechazado");
    assert.notEqual(fixed.uuid, rej.uuid, "el CUFE se recalcula con los datos corregidos");
    assert.equal((await a.db.dianResolution.findUniqueOrThrow({ where: { id: r1.id } })).next, used + 1, "el reintento no gasta otro número");
    await assert.rejects(sendDocument(a, fixed.id), /ya fue aceptado/);

    // Proveedor caído: queda pendiente con mensaje y se reintenta
    const inv3 = await mkInv("FV-3", 300_000);
    PROVIDERS[0].send = async () => { throw new Error("ECONNREFUSED"); };
    const down = await emitInvoice(a, inv3.id);
    assert.equal(down.status, "draft", "una caída del proveedor no marca el documento como rechazado");
    assert.match(lastMessages(down).join(" "), /No se pudo comunicar con el proveedor tecnológico \(ECONNREFUSED\)/);
    // Envío lento: un segundo clic mientras tanto no transmite dos veces
    let calls = 0;
    PROVIDERS[0].send = async (doc, cfg) => { calls++; await new Promise((r) => setTimeout(r, 300)); return original.call(PROVIDERS[0], doc, cfg); };
    const both = await Promise.allSettled([sendDocument(a, down.id), new Promise((r) => setTimeout(r, 100)).then(() => sendDocument(a, down.id))]);
    assert.equal(calls, 1, "solo un envío llega al proveedor");
    assert.equal(both.filter((s) => s.status === "rejected").length, 1);
    assert.match(String((both.find((s) => s.status === "rejected") as PromiseRejectedResult).reason.message), /se está enviando/);
    PROVIDERS[0].send = original;
    assert.equal((await a.db.eDocument.findUniqueOrThrow({ where: { id: down.id } })).status, "accepted");
    console.log("6. Rechazo con causa visible, reintento con el mismo número, caída del proveedor y doble clic");

    // ───── 7. Notas crédito referencian la factura aceptada ─────
    const nc = await creditNote(a, inv1.id, 23_800, "Devolución");
    const ncDoc = await emitInvoice(a, nc.id);
    assert.equal(ncDoc.docType, "CREDIT_NOTE");
    const ref = (ncDoc.payload as { reference: { uuid: string; number: string } }).reference;
    assert.deepEqual([ref.number, ref.uuid], [x.number, x.uuid], "la nota referencia número y CUFE de la factura");
    console.log("7. Nota crédito con referencia a la factura");

    // ───── 8. Certificado digital ─────
    assert.equal(certificateAlert({ expiresAt: shift(10), holder: "" })?.tone, "amber");
    assert.equal(certificateAlert({ expiresAt: shift(90), holder: "" }), null);
    await saveCertificate(a, shift(-1), "Certicámara");
    const inv4 = await mkInv("FV-4", 100_000);
    await assert.rejects(emitInvoice(a, inv4.id), /certificado de firma digital venció/);
    assert.equal(await a.db.eDocument.count({ where: { sourceId: inv4.id } }), 0, "no se gasta un número con el certificado vencido");
    await saveCertificate(a, shift(200));
    assert.equal((await emitInvoice(a, inv4.id)).status, "accepted");
    await assert.rejects(saveCertificate(a, "31/12/2027"), /Fecha inválida/);
    console.log("8. Certificado digital: aviso a 30 días y bloqueo si venció");

    // ───── 9. Nómina electrónica ─────
    const emp = await a.db.employee.create({ data: { organizationId: a.orgId, name: "Ana", hireDate: new Date(2025, 0, 1), documentNumber: "1020304050" } });
    const future = shift(70).slice(0, 7);
    await a.db.payslip.create({ data: { organizationId: a.orgId, employeeId: emp.id, period: future, grossAmount: 2_000_000, deductions: 160_000, netAmount: 1_840_000 } });
    await assert.rejects(emitPayroll(a, emp.id, future), /todavía no ha empezado/);
    await a.db.payslip.create({ data: { organizationId: a.orgId, employeeId: emp.id, period: "2026-10", grossAmount: 2_000_000, deductions: 160_000, netAmount: 1_840_000, epsAmount: 80_000, pensionAmount: 80_000 } });
    const ne = await emitPayroll(a, emp.id, "2026-10");
    assert.equal(ne.status, "accepted");
    assert.equal((await emitPayroll(a, emp.id, "2026-10")).id, ne.id, "una nómina por empleado y mes");
    console.log("9. Nómina electrónica: mes futuro bloqueado, una por empleado y mes");

    // ───── 10. IVA generado contra descontable por periodo ─────
    assert.equal(vatPeriods(2026, "BIMESTRAL").length, 6);
    assert.equal(vatPeriods(2026, "CUATRIMESTRAL").length, 3);
    // Factura de las 10 p. m. del 28 de febrero en Colombia (3 a. m. UTC del 1 de marzo): es del bimestre enero-febrero
    await mkInv("FV-FEB", 1_000_000, 19, new Date("2026-03-01T03:00:00Z"));
    await mkInv("FV-MAR", 500_000, 5, new Date("2026-03-01T06:00:00Z"));
    await a.db.bill.create({ data: { organizationId: a.orgId, number: "FP-FEB", supplierId: sup.id, subtotal: 400_000, tax: 76_000, total: 476_000, balance: 476_000, dueDate: new Date(), issuedAt: new Date("2026-02-10T15:00:00Z") } });
    await a.db.bill.create({ data: { organizationId: a.orgId, number: "FP-VOID", supplierId: sup.id, subtotal: 400_000, tax: 76_000, total: 476_000, balance: 476_000, dueDate: new Date(), issuedAt: new Date("2026-02-10T15:00:00Z"), status: "void" } });
    const [b1, b2] = vatPeriods(2026, "BIMESTRAL");
    const v1 = await vatSummary(a, b1.from, b1.to);
    assert.deepEqual([v1.generated, v1.deductible, v1.balance], [190_000, 76_000, 114_000], "bimestre 1: IVA generado − descontable (sin anuladas)");
    const v2 = await vatSummary(a, b2.from, b2.to);
    assert.equal(v2.generated, 25_000, "la factura de marzo al 5 % va en el bimestre 2");
    const c1 = await vatSummary(a, vatPeriods(2026, "CUATRIMESTRAL")[0].from, vatPeriods(2026, "CUATRIMESTRAL")[0].to);
    assert.equal(c1.generated, 215_000, "el cuatrimestre suma los dos bimestres");
    console.log("10. IVA por bimestre y cuatrimestre con hora de Colombia, sin documentos anulados");

    // ───── 11. Aislamiento entre empresas ─────
    await assert.rejects(retryDocument(b, rej.id));
    await assert.rejects(sendDocument(b, down.id));
    await assert.rejects(saveResolution(b, { ...res, id: r1.id, rangeFrom: 1, rangeTo: 50, validFrom: shift(-30), validTo: shift(300) }));
    assert.equal((await a.db.dianResolution.findUniqueOrThrow({ where: { id: r1.id } })).rangeTo, 50, "otra empresa no cambia la resolución");
    assert.equal((await taxConfig(b)).certificate, null);
    assert.equal((await vatSummary(b, b1.from, b1.to)).generated, 0);
    assert.equal((await form350(b, Number(bogotaToday().slice(0, 4)), Number(bogotaToday().slice(5, 7)))).total, 0);
    assert.equal((await certificateData(b, { partnerIdNumber: "890903938", partnerName: "", kind: "RTEFTE", ...yearRange })).amount, 0);
    console.log("11. Aislamiento: otra empresa no reenvía, no edita resoluciones ni ve cifras");

    console.log("✓ Impuestos y DIAN (revisión a fondo): todo en orden");
  } finally {
    PROVIDERS[0].send = original;
    await cleanup();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
