import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { nitDv, saveProfile, splitNit } from "@/lib/apps/tax/fiscal";
import { addCustomerWithholding, applyTable, computeWithholdings, ensureConcepts, ensureTaxAccounts, form350, setBillWithholdings, TABLE_572, uvtFor, withheldParties, certificateData } from "@/lib/apps/tax/withholding";
import { cufe, cune, debitNote, emitInvoice, emitPayroll, emitSupportDoc, resolutionAlerts, saveResolution, stamp } from "@/lib/apps/tax/einvoice";
import { exogena, icaSummary, obligations, saveDeadline, upcomingDeadlines } from "@/lib/apps/tax/reports";
import { creditNote } from "@/lib/apps/invoicing";
import { syncPostings } from "@/lib/apps/accounting";

/** Impuestos y DIAN: NIT, retenciones, contabilización, documentos electrónicos, exógena, calendario y aislamiento. */
const SLUGS = ["test-tax-a", "test-tax-b"];
const MODELS = ["eDocument", "dianResolution", "eInvoiceSettings", "withholding", "withholdingConcept", "fiscalProfile", "taxDeadline", "payment", "journalEntry", "account", "journal", "accountingConfig",
  "invoice", "bill", "payslip", "employee", "customer", "supplier", "sequence", "domainEvent", "auditLog", "activity"] as const;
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

async function main() {
  await cleanup();

  // NIT y dígito de verificación (DIAN, Bancolombia, Ecopetrol)
  assert.equal(nitDv("800197268"), "4");
  assert.equal(nitDv("890903938"), "8");
  assert.equal(nitDv("899999068"), "1");
  assert.deepEqual(splitNit("900.123.456-7"), { number: "900123456", dv: "7" });

  // CUFE: ejemplo del anexo técnico de factura electrónica de la DIAN
  const c = cufe({ number: "323200000129", date: "2019-01-16", time: "10:53:10-05:00", subtotal: 1500000, iva: 285000, inc: 0, ica: 0, total: 1785000, issuerNit: "700085371", buyerId: "800199436", key: "693ff6f2a553c3646a063436fd4dd9ded0311471", env: "1" });
  assert.equal(c, "8bb918b19ba22a694f1da11c643b5e9de39adf60311cf179179e9b33381030bcd4c3c3f156c506ed5908f9276f5bd9b4", "CUFE igual al ejemplo del anexo");
  assert.match(cune({ number: "NE1", date: "2026-01-31", time: "10:00:00-05:00", earned: 2000000, deducted: 160000, net: 1840000, employerNit: "900", employeeDoc: "1", pin: "p", env: "2" }), /^[0-9a-f]{96}$/);
  assert.equal(stamp(new Date("2026-03-01T03:30:00Z")).date, "2026-02-28", "la fecha de emisión es la de Colombia");

  // UVT
  assert.equal(uvtFor(2026).value, 52_374);
  assert.equal(uvtFor(2025).value, 49_799);
  assert.equal(uvtFor(2030).official, false);

  // Cálculo de retenciones (sin base de datos)
  const concepts = TABLE_572.map((x, i) => ({ id: `c${i}`, kind: x.kind, code: x.code, name: x.name, baseUvt: x.baseUvt, rate: x.rate, rateNonDeclarant: x.rateNonDeclarant ?? null, accountCode: x.accountCode, active: x.active ?? true }));
  const uvt = 52_374;
  const svc = [{ amount: 1_000_000, tax: 190_000, service: true }];
  assert.deepEqual(amounts(computeWithholdings({ buyer: party({ responsibilities: ["O-13"] }), seller: party(), concepts, lines: svc, uvt })), { RTEFTE: 40_000, RTEIVA: 28_500 }, "servicios: 4 % renta + 15 % del IVA");
  assert.deepEqual(amounts(computeWithholdings({ buyer: party(), seller: party(), concepts, lines: svc, uvt })), { RTEFTE: 40_000 }, "sin O-13/O-23 no hay ReteIVA");
  assert.deepEqual(amounts(computeWithholdings({ buyer: party({ responsibilities: ["O-13"] }), seller: party({ responsibilities: ["O-15"] }), concepts, lines: svc, uvt })), { RTEIVA: 28_500 }, "autorretenedor: no se le retiene renta");
  assert.deepEqual(amounts(computeWithholdings({ buyer: party({ responsibilities: ["O-13"] }), seller: party({ responsibilities: ["O-13"] }), concepts, lines: svc, uvt })), { RTEFTE: 40_000 }, "gran contribuyente a gran contribuyente: sin ReteIVA");
  assert.deepEqual(amounts(computeWithholdings({ buyer: party(), seller: party({ vatRegime: "SIMPLE" }), concepts, lines: svc, uvt })), {}, "régimen simple: sin retención en la fuente");
  assert.deepEqual(amounts(computeWithholdings({ buyer: party(), seller: party({ personType: "NATURAL", incomeDeclarant: false }), concepts, lines: svc, uvt })), { RTEFTE: 60_000 }, "no declarante: 6 %");
  assert.deepEqual(amounts(computeWithholdings({ buyer: party(), seller: party(), concepts, lines: [{ amount: 500_000, tax: 95_000, service: false }], uvt })), {}, "compra bajo 10 UVT");
  assert.deepEqual(amounts(computeWithholdings({ buyer: party(), seller: party(), concepts, lines: [{ amount: 600_000, tax: 114_000, service: false }], uvt })), { RTEFTE: 15_000 }, "compra sobre 10 UVT: 2,5 %");
  assert.deepEqual(amounts(computeWithholdings({ buyer: party({ personType: "NATURAL" }), seller: party(), concepts, lines: svc, uvt })), {}, "persona natural no agente: no retiene");
  const hon = concepts.find((x) => x.code === "HONORARIOS_PJ")!;
  assert.deepEqual(amounts(computeWithholdings({ buyer: party(), seller: party(), concepts, defaultConceptId: hon.id, lines: [{ amount: 50_000, tax: 0, service: true }], uvt })), { RTEFTE: 5_500 }, "honorarios: sin base mínima, 11 %");

  // ───────── Flujo con base de datos ─────────
  const orgA = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Tax A", status: "ACTIVE" } });
  const orgB = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Tax B", status: "ACTIVE" } });
  const a: ExecContext = { orgId: orgA.id, db: tenantDb(orgA.id), actorId: null };
  const b: ExecContext = { orgId: orgB.id, db: tenantDb(orgB.id), actorId: null };

  await assert.rejects(saveProfile(a, "org", a.orgId, { personType: "JURIDICA", idType: "31", idNumber: "800197268", dv: "5", legalName: "Tax A SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: ["O-13"], incomeDeclarant: true, invoiceObligated: true }), /dígito de verificación/);
  await saveProfile(a, "org", a.orgId, { personType: "JURIDICA", idType: "31", idNumber: "800.197.268", legalName: "Tax A SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: ["O-13"], incomeDeclarant: true, invoiceObligated: true, address: "Cra 7 # 1-1", cityCode: "11001", cityName: "Bogotá", department: "Bogotá D.C.", icaRatePerMil: 9.66, einvoiceEmail: "fe@a.test" });
  await ensureTaxAccounts(a);
  await ensureConcepts(a);
  await ensureConcepts(a);
  assert.equal(await a.db.withholdingConcept.count(), TABLE_572.length, "conceptos sembrados una sola vez");

  const sup = await a.db.supplier.create({ data: { organizationId: a.orgId, name: "Servicios SAS", taxId: "890903938-8" } });
  // Una línea sin producto ahora retiene como compra de bienes (antes, como servicio): el mantenimiento va con su producto de servicio
  const maint = await a.db.product.create({ data: { organizationId: a.orgId, sku: "MANT", name: "Mantenimiento", kind: "SERVICE" } });
  const bill = await a.db.bill.create({ data: { organizationId: a.orgId, number: "FP-1", supplierId: sup.id, subtotal: 1_000_000, tax: 190_000, total: 1_190_000, balance: 1_190_000, dueDate: new Date(),
    lines: { create: [{ productId: maint.id, description: "Mantenimiento", quantity: 1, unitPrice: 1_000_000, taxRate: 19, subtotal: 1_000_000 }] } } });
  const r = await setBillWithholdings(a, bill.id);
  assert.equal(r.total, 68_500);
  assert.equal(Number((await a.db.bill.findUniqueOrThrow({ where: { id: bill.id } })).balance), 1_121_500, "el saldo por pagar descuenta lo retenido");
  const r2 = await setBillWithholdings(a, bill.id);
  assert.equal(r2.balance, 1_121_500, "recalcular no descuenta dos veces");

  const sync1 = await syncPostings(a);
  assert.deepEqual(sync1.errors, []);
  const whEntries = await a.db.journalEntry.findMany({ where: { sourceType: "withholding" }, include: { lines: { include: { account: true } } } });
  assert.equal(whEntries.length, 2);
  const credited = whEntries.flatMap((e) => e.lines.filter((l) => Number(l.credit) > 0).map((l) => l.account.code)).sort();
  assert.deepEqual(credited, ["2365", "2367"], "renta a 2365 e IVA retenido a 2367");
  const payable = (await a.db.journalEntryLine.findMany({ where: { entry: { organizationId: a.orgId }, account: { code: "2205" } } })).reduce((s, l) => s + Number(l.credit) - Number(l.debit), 0);
  assert.equal(payable, 1_121_500, "proveedores queda por lo que se le paga");

  await setBillWithholdings(a, bill.id, []);
  const sync2 = await syncPostings(a);
  assert.equal(sync2.reversed, 2, "quitar retenciones reversa sus asientos");

  await setBillWithholdings(a, bill.id);
  const f350 = await form350(a, new Date().getFullYear(), new Date().getMonth() + 1);
  assert.equal(f350.renta, 40_000);
  assert.equal(f350.iva, 28_500);
  const parties = await withheldParties(a, new Date(Date.UTC(new Date().getFullYear(), 0, 1)), new Date(Date.UTC(new Date().getFullYear() + 1, 0, 1)));
  assert.equal(parties.length, 2);
  assert.equal(parties[0].idNumber, "890903938");
  const cert = await certificateData(a, { partnerIdNumber: "890903938", partnerName: "", kind: "RTEFTE", from: new Date(Date.UTC(2000, 0, 1)), to: new Date(Date.UTC(2100, 0, 1)) });
  assert.equal(cert.amount, 40_000);

  await applyTable(a, "before");
  assert.equal(Number((await a.db.withholdingConcept.findFirstOrThrow({ where: { code: "SERVICIOS" } })).baseUvt), 4);
  await applyTable(a, "572");

  // Factura electrónica
  const cus = await a.db.customer.create({ data: { organizationId: a.orgId, name: "Cliente SA", taxId: "899999068-1" } });
  const inv = await a.db.invoice.create({ data: { organizationId: a.orgId, number: "FV-1", customerId: cus.id, subtotal: 2_000_000, tax: 380_000, total: 2_380_000, balance: 2_380_000, dueDate: new Date(Date.now() + 30 * 86_400_000),
    lines: { create: [{ description: "Producto", quantity: 2, unitPrice: 1_000_000, taxRate: 19, subtotal: 2_000_000 }] } } });
  await assert.rejects(emitInvoice(a, inv.id), /Correo de facturación electrónica del cliente/);
  await saveProfile(a, "customer", cus.id, { personType: "JURIDICA", idType: "31", idNumber: "899999068", legalName: "Cliente SA", vatRegime: "RESPONSABLE_IVA", responsibilities: ["O-13"], incomeDeclarant: true, invoiceObligated: true, einvoiceEmail: "fe@cliente.test" });
  await assert.rejects(emitInvoice(a, inv.id), /No hay resolución/);
  const today = new Date().toISOString().slice(0, 10);
  await assert.rejects(saveResolution(a, { docType: "INVOICE", number: "18760000001", prefix: "SETP", rangeFrom: 990000000, rangeTo: 995000000, validFrom: "2026-01-01", validTo: "2027-12-31", active: true }), /clave técnica/);
  await saveResolution(a, { docType: "INVOICE", number: "18760000001", prefix: "SETP", rangeFrom: 990000000, rangeTo: 995000000, validFrom: "2019-01-19", validTo: "2030-01-19", technicalKey: "fc8eac422eba16e22ffd8c6f94b3f40a6e38162c", active: true });
  const doc = await emitInvoice(a, inv.id);
  assert.equal(doc.status, "accepted");
  assert.equal(doc.number, "SETP990000000");
  assert.match(doc.uuid, /^[0-9a-f]{96}$/);
  assert.match(doc.qrData, /catalogo-vpfe-hab\.dian\.gov\.co\/document\/searchqr\?documentkey=/);
  assert.equal((await emitInvoice(a, inv.id)).id, doc.id, "emitir dos veces devuelve el mismo documento");
  assert.equal((await a.db.dianResolution.findFirstOrThrow({ where: { docType: "INVOICE" } })).next, 990000001);

  // Retención que nos practica el cliente
  await addCustomerWithholding(a, inv.id, { kind: "RTEFTE", base: 2_000_000, rate: 2.5 });
  assert.equal(Number((await a.db.invoice.findUniqueOrThrow({ where: { id: inv.id } })).balance), 2_330_000);

  // Notas crédito y débito electrónicas
  const nc = await creditNote(a, inv.id, 238_000, "Devolución");
  const ncDoc = await emitInvoice(a, nc.id);
  assert.equal(ncDoc.docType, "CREDIT_NOTE");
  assert.equal((ncDoc.payload as { reference: { uuid: string } }).reference.uuid, doc.uuid, "la nota referencia el CUFE");
  const nd = await debitNote(a, inv.id, { amount: 100_000, taxRate: 19, reason: "Intereses de mora" });
  assert.equal(Number(nd.total), 119_000);
  assert.equal((await emitInvoice(a, nd.id)).docType, "DEBIT_NOTE");
  const sync3 = await syncPostings(a);
  assert.deepEqual(sync3.errors, []);
  const anticipo = (await a.db.journalEntryLine.findMany({ where: { entry: { organizationId: a.orgId }, account: { code: "1355" } } })).reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0);
  assert.equal(anticipo, 50_000, "la retención del cliente queda como anticipo de impuestos");

  // Documento soporte
  await assert.rejects(emitSupportDoc(a, bill.id), /obligado a facturar/);
  await saveProfile(a, "supplier", sup.id, { personType: "NATURAL", idType: "13", idNumber: "79123456", legalName: "Juan Pérez", vatRegime: "NO_RESPONSABLE_IVA", responsibilities: [], incomeDeclarant: false, invoiceObligated: false });
  await assert.rejects(emitSupportDoc(a, bill.id), /resolución de numeración activa para Documento soporte/);
  await saveResolution(a, { docType: "SUPPORT_DOC", number: "18760000002", prefix: "DS", rangeFrom: 1, rangeTo: 1000, validFrom: "2026-01-01", validTo: "2030-12-31", active: true });
  const ds = await emitSupportDoc(a, bill.id);
  assert.equal(ds.number, "DS1");
  assert.equal(ds.status, "accepted");

  // Nómina electrónica
  const emp = await a.db.employee.create({ data: { organizationId: a.orgId, name: "Ana", hireDate: new Date(2025, 0, 1) } });
  await a.db.payslip.create({ data: { organizationId: a.orgId, employeeId: emp.id, period: "2026-10", grossAmount: 2_000_000, deductions: 160_000, netAmount: 1_840_000, epsAmount: 80_000, pensionAmount: 80_000 } });
  await assert.rejects(emitPayroll(a, emp.id, "2026-10"), /no tiene número de documento/);
  await a.db.employee.update({ where: { id: emp.id }, data: { documentNumber: "1020304050" } });
  const ne = await emitPayroll(a, emp.id, "2026-10");
  assert.equal(ne.status, "accepted");
  assert.equal(ne.number, "NE1");
  await assert.rejects(emitPayroll(a, emp.id, "2026-09"), /no tiene desprendibles/);

  // Resoluciones: alertas
  assert.equal(resolutionAlerts([{ docType: "INVOICE", prefix: "F", number: "1", next: 95, rangeFrom: 1, rangeTo: 100, validTo: new Date(Date.now() + 10 * 86_400_000), active: true }]).length, 2, "vence pronto y quedan pocos números");

  // Exógena e ICA
  const year = new Date().getFullYear();
  const exo = await exogena(a, year);
  const row = exo.f1001.find((x) => x.id === "79123456");
  assert.ok(row, "el proveedor aparece en el 1001 con su documento");
  assert.equal(row.values.retFuente, 40_000, "se reporta la retención practicada");
  assert.equal(row.values.retIva, 28_500);
  assert.ok(exo.f1007.some((x) => x.id === "899999068" && x.values.ingresos === 2_100_000 && x.values.devoluciones === 200_000));
  const ica = await icaSummary(a, new Date(Date.UTC(year, 0, 1)), new Date(Date.UTC(year + 1, 0, 1)));
  assert.equal(ica.base, 1_900_000);
  assert.equal(ica.tax, Math.round((1_900_000 * 9.66) / 1000));

  // Calendario
  const ob = await obligations(a, 2027);
  assert.equal(ob.lastDigit, "8");
  assert.equal(ob.rows.filter((x) => x.obligation === "RTEFTE").length, 12);
  assert.equal(ob.rows.filter((x) => x.obligation === "IVA").length, 6);
  await saveDeadline(a, { obligation: "RTEFTE", period: "2026-11", dueDate: "2026-12-01" });
  await saveDeadline(a, { obligation: "IVA", period: "2026-B6", dueDate: today });
  const up = await upcomingDeadlines(a, new Date());
  assert.ok(up.some((d) => d.obligation === "RTEFTE" && d.overdue));
  await saveDeadline(a, { obligation: "RTEFTE", period: "2026-11", filed: true });
  assert.ok(!(await upcomingDeadlines(a, new Date())).some((d) => d.obligation === "RTEFTE"), "presentada ya no alerta");
  await assert.rejects(saveDeadline(a, { obligation: "XX", period: "2026" }), /Obligación inválida/);

  // Aislamiento entre empresas
  assert.equal(await b.db.withholding.count(), 0);
  assert.equal(await b.db.eDocument.count(), 0);
  assert.equal(await b.db.fiscalProfile.count(), 0);
  await assert.rejects(setBillWithholdings(b, bill.id));
  await assert.rejects(emitInvoice(b, inv.id));

  await cleanup();
  console.log("✓ Impuestos y DIAN: NIT, CUFE, retenciones, contabilización, documentos electrónicos, exógena, ICA, calendario y aislamiento");
}

main().catch(async (e) => { console.error(e); await cleanup().catch(() => undefined); process.exit(1); }).finally(() => prisma.$disconnect());
