import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { checkProfile, getProfile, profileFromForm, saveProfile, storeProfile } from "@/lib/apps/tax/fiscal";
import { legalFromForm } from "@/lib/apps/partner-legal";
import { addCustomerWithholding, ensureConcepts, ensureTaxAccounts, proposeForBill } from "@/lib/apps/tax/withholding";
import { eDocStatusLabel, emitInvoice, emitPayroll, HR_DOC_TYPE, payrollDocType, purgeSimulated, saveResolution, saveSettings, sendDocument, simulatedSummary, stamp } from "@/lib/apps/tax/einvoice";
import { PROVIDERS, prevalidate } from "@/lib/apps/tax/providers";
import { saveAgent } from "@/lib/apps/tax/config";
import { auxiliaryByPartner, fillSuggestedDeadlines, obligationLabel, obligations, saveDeadline, SUGGESTED_NOTE, suggestedDueDate } from "@/lib/apps/tax/reports";

/**
 * Revisión de Finanzas › Impuestos: perfil del RUT parcial (Compras/CRM no borran CIIU, ICA ni concepto), borrado de
 * documentos simulados con la numeración de vuelta, etiqueta «Simulado (sin validez)», consulta de estado antes de
 * reenviar, ReteICA solo para agentes, nómina con el tipo de documento de la ficha y mes sin terminar, fecha de las
 * retenciones de clientes, auxiliar por tercero sin tope de 5.000 líneas (por NIT), concepto de corrección en notas
 * y calendario DIAN sugerido.
 */
const SLUGS = ["test-finance-tax-a", "test-finance-tax-b"];
const MODELS = ["eDocument", "dianResolution", "eInvoiceSettings", "withholding", "withholdingConcept", "fiscalProfile", "taxDeadline", "payment", "journalEntry", "account", "journal",
  "invoice", "bill", "payslip", "employee", "customer", "supplier", "product", "sequence", "domainEvent", "auditLog", "activity", "organizationModule"] as const;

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

const fd = (o: Record<string, string | string[]>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) for (const x of [v].flat()) f.append(k, x); return f; };
const today = () => stamp(new Date()).date;
const shift = (days: number) => new Date(Date.parse(`${today()}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function main() {
  await cleanup();
  const org = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Finanzas Tax A", status: "ACTIVE" } });
  const a: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: null };
  const original = { send: PROVIDERS[0].send, getStatus: PROVIDERS[0].getStatus };
  try {
    await prisma.organizationModule.create({ data: { organizationId: org.id, moduleKey: "tax" } });
    await ensureTaxAccounts(a); await ensureConcepts(a);
    await saveProfile(a, "org", a.orgId, { personType: "JURIDICA", idType: "31", idNumber: "800197268", legalName: "Finanzas Tax A SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: [], incomeDeclarant: true, invoiceObligated: true, address: "Cra 7", cityCode: "11001", cityName: "Bogotá", einvoiceEmail: "fe@a.test", ciiu: "6201", icaRatePerMil: 9.66 });

    // ───── 1. Editar la ficha desde Compras o CRM no borra el perfil fiscal ─────
    const concept = await a.db.withholdingConcept.findFirstOrThrow({ where: { code: "HONORARIOS_PJ" } });
    const sup = await a.db.supplier.create({ data: { organizationId: a.orgId, name: "Consultores SAS", taxId: "890903938-8" } });
    await saveProfile(a, "supplier", sup.id, { personType: "JURIDICA", idType: "31", idNumber: "890903938", legalName: "Consultores SAS", vatRegime: "RESPONSABLE_IVA", responsibilities: [], incomeDeclarant: true, invoiceObligated: true, ciiu: "7020", icaRatePerMil: 6.9, defaultConceptId: concept.id });
    // Formulario compartido (PartnerLegalFields + PartnerContactFields): sin CIIU, sin ICA, sin concepto por defecto
    const shared = fd({ personType: "JURIDICA", idType: "31", idNumber: "890903938", dv: "", legalName: "Consultores Asociados SAS", tradeName: "", vatRegime: "RESPONSABLE_IVA", responsibilities: "O-15",
      invoiceObligated: "on", incomeDeclarant: "on", address: "Calle 1", cityName: "Medellín", department: "Antioquia", cityCode: "05001", postalCode: "", phone: "", email: "x@y.test", einvoiceEmail: "" });
    const raw = profileFromForm(shared);
    assert.equal(raw.ciiu, undefined); assert.equal(raw.icaRatePerMil, undefined); assert.equal(raw.defaultConceptId, undefined);
    const legal = await legalFromForm(a, shared);
    await storeProfile(a, "supplier", sup.id, legal.profile!);
    const after = await getProfile(a, "supplier", sup.id);
    assert.deepEqual([after?.legalName, after?.responsibilities, after?.cityName], ["Consultores Asociados SAS", ["O-15"], "Medellín"], "lo que trae el formulario sí se guarda");
    assert.deepEqual([after?.ciiu, Number(after?.icaRatePerMil), after?.defaultConceptId], ["7020", 6.9, concept.id], "CIIU, tarifa de ICA y concepto por defecto no se borran");
    // El formulario de Impuestos sí los cambia (los trae) y vacío = Automático
    await storeProfile(a, "supplier", sup.id, await checkProfile(a, profileFromForm(fd({ personType: "JURIDICA", idType: "31", idNumber: "890903938", legalName: "Consultores Asociados SAS", vatRegime: "RESPONSABLE_IVA", invoiceObligated: "on", defaultConceptId: "" }))));
    assert.equal((await getProfile(a, "supplier", sup.id))?.defaultConceptId, null, "el formulario de Impuestos con «Automático» quita el concepto");
    assert.equal((await getProfile(a, "supplier", sup.id))?.ciiu, "7020");
    console.log("1. Perfil del RUT parcial: la ficha de Compras/CRM no borra CIIU, ICA ni concepto por defecto");

    // ───── 3. Etiqueta de los simulados ─────
    assert.equal(eDocStatusLabel({ status: "accepted", provider: "simulated" }), "Simulado (sin validez)");
    assert.equal(eDocStatusLabel({ status: "accepted", provider: "real" }), "Aceptado DIAN");
    assert.equal(eDocStatusLabel({ status: "rejected", provider: "simulated" }), "Rechazado");

    // ───── 12. Notas: concepto de corrección y referencia ─────
    const cus = await a.db.customer.create({ data: { organizationId: a.orgId, name: "Cliente SA", taxId: "899999068-1" } });
    await saveProfile(a, "customer", cus.id, { personType: "JURIDICA", idType: "31", idNumber: "899999068", legalName: "Cliente SA", vatRegime: "RESPONSABLE_IVA", responsibilities: [], incomeDeclarant: true, invoiceObligated: true, einvoiceEmail: "fe@cliente.test" });
    const mkInv = (number: string, subtotal: number, extra: Record<string, unknown> = {}, issuedAt = new Date()) => a.db.invoice.create({ data: { organizationId: a.orgId, number, customerId: cus.id, subtotal, tax: subtotal * 0.19, total: subtotal * 1.19, balance: subtotal * 1.19, dueDate: new Date(Date.now() + 30 * 86_400_000), issuedAt, ...extra,
      lines: { create: [{ description: "Servicio", quantity: 1, unitPrice: subtotal, taxRate: 19, subtotal }] } } });
    const KEY = "fc8eac422eba16e22ffd8c6f94b3f40a6e38162c";
    const res = await saveResolution(a, { docType: "INVOICE", number: "18760000001", prefix: "SETP", rangeFrom: 1, rangeTo: 100, validFrom: shift(-30), validTo: shift(300), technicalKey: KEY, active: true });
    const inv1 = await mkInv("FV-1", 100_000);
    const d1 = await emitInvoice(a, inv1.id);
    assert.deepEqual([d1.status, d1.provider, d1.number], ["accepted", "simulated", "SETP1"]);
    assert.equal(eDocStatusLabel(d1), "Simulado (sin validez)", "un documento del simulador nunca dice «Aceptado DIAN»");
    const full = await mkInv("NC-1", 100_000, { type: "OUT_REFUND", refundOfId: inv1.id });
    const nc = await emitInvoice(a, full.id);
    const pay = nc.payload as { correction: { code: string }; reference: { uuid: string; number: string; algorithm: string } };
    assert.equal(pay.correction.code, "2", "nota por el total de la factura: anulación");
    assert.deepEqual([pay.reference.number, pay.reference.uuid, pay.reference.algorithm], [d1.number, d1.uuid, "CUFE-SHA384"]);
    const part = await mkInv("NC-2", 10_000, { type: "OUT_REFUND", refundOfId: inv1.id });
    assert.equal(((await emitInvoice(a, part.id)).payload as { correction: { code: string } }).correction.code, "1", "parcial: devolución parcial");
    const coded = await mkInv("NC-3", 5_000, { type: "OUT_REFUND", refundOfId: inv1.id, correctionCode: "3" });
    assert.equal(((await emitInvoice(a, coded.id)).payload as { correction: { code: string } }).correction.code, "3", "se respeta el concepto de la factura");
    assert.ok(prevalidate({ docType: "CREDIT_NOTE", number: "X", uuid: "a".repeat(96), environment: "2", payload: { ...(nc.payload as object), correction: null } }).some((e) => /concepto de corrección/.test(e)));
    console.log("3/12. Simulados etiquetados «Simulado (sin validez)»; notas con concepto de corrección y referencia");

    // ───── 10. INC 8 % y exentos/excluidos ─────
    const rest = await a.db.product.create({ data: { organizationId: a.orgId, sku: "MENU", name: "Menú", taxRate: 8, incRate: 8 } });
    const incInv = await a.db.invoice.create({ data: { organizationId: a.orgId, number: "FV-INC", customerId: cus.id, subtotal: 100_000, tax: 8_000, total: 108_000, balance: 108_000, dueDate: new Date(),
      lines: { create: [{ description: "Menú", quantity: 1, unitPrice: 100_000, taxRate: 8, subtotal: 100_000, productId: rest.id }] } } });
    const incDoc = await emitInvoice(a, incInv.id);
    assert.equal(incDoc.status, "accepted", "el impuesto al consumo del 8 % pasa la prevalidación");
    assert.deepEqual((incDoc.payload as { taxes: { code: string; rate: number }[] }).taxes.map((t) => [t.code, t.rate]), [["04", 8]]);
    console.log("10. INC 8 % aceptado con código de tributo 04");

    // ───── 4. Consulta de estado antes de reenviar un documento «enviado» ─────
    const inv2 = await mkInv("FV-2", 200_000);
    PROVIDERS[0].send = async () => ({ status: "sent", providerRef: "REF-2", messages: ["En proceso"] });
    const sent = await emitInvoice(a, inv2.id);
    assert.equal(sent.status, "sent");
    let sends = 0, queries = 0;
    PROVIDERS[0].send = async () => { sends++; return { status: "accepted", messages: [] }; };
    PROVIDERS[0].getStatus = async () => { queries++; return { status: "accepted", providerRef: "REF-2", messages: ["Validado"] }; };
    const again = await sendDocument(a, sent.id);
    assert.deepEqual([again.status, sends, queries], ["accepted", 0, 1], "un documento enviado se consulta, no se retransmite");
    PROVIDERS[0].send = original.send; PROVIDERS[0].getStatus = original.getStatus;
    console.log("4. Reenviar un documento enviado consulta el estado y no lo retransmite");

    // ───── 2. Borrar documentos simulados y reiniciar la numeración ─────
    await assert.rejects(saveResolution(a, { id: res.id, docType: "INVOICE", number: "18760000001", prefix: "SETP", rangeFrom: 1, rangeTo: 100, next: 1, validFrom: shift(-30), validTo: shift(300), technicalKey: KEY, active: true }), /documentos simulados/, "con el simulador activo los números simulados siguen protegidos");
    // Un documento real (de otro proveedor) en SETP5 marca el piso de la numeración
    await a.db.eDocument.create({ data: { organizationId: a.orgId, docType: "INVOICE", sourceType: "invoice", sourceId: "real-doc", prefix: "SETP", consecutive: 5, number: "SETP5", provider: "real-test", status: "accepted", uuid: "r".repeat(96) } });
    await a.db.dianResolution.update({ where: { id: res.id }, data: { next: 6 } });
    const inv6 = await mkInv("FV-6", 100_000);
    assert.equal((await emitInvoice(a, inv6.id)).number, "SETP6");
    const before = await simulatedSummary(a);
    assert.ok(before.total >= 6, `hay documentos simulados (${before.total})`);
    const orgB = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Finanzas Tax B", status: "ACTIVE" } });
    await prisma.eDocument.create({ data: { organizationId: orgB.id, docType: "INVOICE", sourceType: "invoice", sourceId: "b-doc", prefix: "SETP", consecutive: 1, number: "SETP1", provider: "simulated", status: "accepted" } });
    await assert.rejects(purgeSimulated(a, "borra"), /Escribe BORRAR/);
    const pr = await purgeSimulated(a, "BORRAR");
    assert.equal(pr.count, before.total);
    assert.equal((await simulatedSummary(a)).total, 0);
    assert.equal(await a.db.eDocument.count({ where: { provider: "real-test" } }), 1, "los documentos reales no se tocan");
    assert.equal(await prisma.eDocument.count({ where: { organizationId: orgB.id } }), 1, "los simulados de otra empresa no se tocan");
    assert.equal((await a.db.dianResolution.findUniqueOrThrow({ where: { id: res.id } })).next, 6, "la resolución sigue después del último real (SETP5)");
    assert.equal((await a.db.sequence.findFirst({ where: { key: "E-CREDIT_NOTE" } }))?.value ?? 0, 0, "el consecutivo propio de notas vuelve a cero");
    assert.ok(await a.db.auditLog.findFirst({ where: { action: "edocument.simulated_purged" } }), "queda en la auditoría");
    const re = await emitInvoice(a, inv1.id);
    assert.deepEqual([re.status, re.number], ["accepted", "SETP6"], "la factura se puede emitir de nuevo");
    // Con proveedor real, bajar el «siguiente» por encima de lo real libera los números simulados
    const fake = { key: "real-test", name: "Proveedor real (prueba)", production: true, send: original.send, getStatus: original.getStatus };
    PROVIDERS.push(fake);
    await saveSettings(a, { provider: "real-test", environment: "2", softwareId: "", softwarePin: "", apiUser: "", autoSend: false });
    await assert.rejects(saveResolution(a, { id: res.id, docType: "INVOICE", number: "18760000001", prefix: "SETP", rangeFrom: 1, rangeTo: 100, next: 5, validFrom: shift(-30), validTo: shift(300), technicalKey: KEY, active: true }), /SETP5 ya se emitió/, "un número real nunca se reutiliza");
    await saveResolution(a, { id: res.id, docType: "INVOICE", number: "18760000001", prefix: "SETP", rangeFrom: 1, rangeTo: 100, next: 6, validFrom: shift(-30), validTo: shift(300), technicalKey: KEY, active: true });
    assert.equal(await a.db.eDocument.count({ where: { number: "SETP6" } }), 0, "el simulado que ocupaba SETP6 se liberó");
    PROVIDERS.splice(PROVIDERS.indexOf(fake), 1);
    await saveSettings(a, { provider: "simulated", environment: "2", softwareId: "", softwarePin: "", apiUser: "", autoSend: false });
    console.log("2. Documentos simulados borrados con confirmación y auditoría; numeración real desde donde la deja la resolución");

    // ───── 5. ReteICA solo para agentes; persona natural agente ─────
    const ica = await a.db.withholdingConcept.findFirstOrThrow({ where: { code: "ICA_SERVICIOS" } });
    await a.db.withholdingConcept.update({ where: { id: ica.id }, data: { rate: 0.966, active: true } });
    await a.db.fiscalProfile.updateMany({ where: { partnerType: "supplier", partnerId: sup.id }, data: { responsibilities: [] } });
    const svc = await a.db.product.create({ data: { organizationId: a.orgId, sku: "SVC", name: "Consultoría", kind: "SERVICE" } });
    const bill = await a.db.bill.create({ data: { organizationId: a.orgId, number: "FP-1", supplierId: sup.id, subtotal: 1_000_000, tax: 190_000, total: 1_190_000, balance: 1_190_000, dueDate: new Date(),
      lines: { create: [{ description: "Consultoría", quantity: 1, unitPrice: 1_000_000, taxRate: 19, subtotal: 1_000_000, productId: svc.id }] } } });
    const p0 = await proposeForBill(a, bill.id);
    assert.ok(!p0.proposed.some((w) => w.kind === "RTEICA"), "sin ser agente de ICA no se practica ReteICA");
    assert.ok(p0.gaps.some((g) => /agente de retención de ICA/.test(g)), "y se avisa");
    await saveAgent(a, { reteIca: true });
    assert.equal((await proposeForBill(a, bill.id)).proposed.find((w) => w.kind === "RTEICA")?.amount, 9_660, "agente de ICA: 9,66 por mil");
    await a.db.fiscalProfile.updateMany({ where: { partnerType: "org" }, data: { personType: "NATURAL", idType: "13" } });
    assert.ok(!(await proposeForBill(a, bill.id)).proposed.some((w) => w.kind === "RTEFTE"), "persona natural no agente: sin retención en la fuente");
    await saveAgent(a, { naturalPerson: true });
    assert.ok((await proposeForBill(a, bill.id)).proposed.some((w) => w.kind === "RTEFTE"), "persona natural marcada como agente: retiene");
    assert.equal(obligationLabel("RENTA", { personType: "NATURAL" }), "Renta personas naturales (formulario 210)");
    await a.db.fiscalProfile.updateMany({ where: { partnerType: "org" }, data: { personType: "JURIDICA", idType: "31" } });
    assert.equal(obligationLabel("RENTA", { personType: "JURIDICA" }), "Renta personas jurídicas (formulario 110)");
    console.log("5. ReteICA solo si la empresa es agente; persona natural agente de retención configurable");

    // ───── 6. Nómina electrónica: tipo de documento de la ficha y mes terminado ─────
    assert.deepEqual(["CC", "CE", "TI", "PASAPORTE", "PEP", "PPT", "NIT"].map(payrollDocType), ["13", "22", "12", "41", "47", "48", "31"]);
    assert.equal(HR_DOC_TYPE.PA, "41");
    const emp = await a.db.employee.create({ data: { organizationId: a.orgId, name: "Carla", hireDate: new Date(2025, 0, 1), documentNumber: "E123456", documentType: "CE" } });
    const thisMonth = today().slice(0, 7);
    await a.db.payslip.create({ data: { organizationId: a.orgId, employeeId: emp.id, period: thisMonth, grossAmount: 2_000_000, deductions: 160_000, netAmount: 1_840_000, status: "PUBLISHED" } });
    await assert.rejects(emitPayroll(a, emp.id, thisMonth), /todavía no ha terminado/, "el mes en curso no se transmite");
    await a.db.payslip.create({ data: { organizationId: a.orgId, employeeId: emp.id, period: "2026-10", grossAmount: 2_000_000, deductions: 160_000, netAmount: 1_840_000, epsAmount: 80_000, pensionAmount: 80_000, status: "PUBLISHED" } });
    const ne = await emitPayroll(a, emp.id, "2026-10");
    assert.equal((ne.payload as { employee: { docType: string } }).employee.docType, "22", "cédula de extranjería → 22");
    console.log("6. Nómina electrónica con el tipo de documento de la ficha; mes en curso bloqueado");

    // ───── 8. Retención de cliente con la fecha de la factura o del certificado ─────
    const march = await mkInv("FV-MAR", 1_000_000, {}, new Date("2026-03-15T15:00:00Z"));
    await addCustomerWithholding(a, march.id, { kind: "RTEFTE", base: 1_000_000, rate: 4 });
    const w1 = await a.db.withholding.findFirstOrThrow({ where: { sourceId: march.id } });
    assert.equal(w1.date.toISOString().slice(0, 10), "2026-03-15", "sin certificado: la fecha de la factura, no la de hoy");
    await addCustomerWithholding(a, march.id, { kind: "RTEIVA", base: 190_000, rate: 15, date: "2026-04-02" });
    assert.equal((await a.db.withholding.findFirstOrThrow({ where: { sourceId: march.id, kind: "RTEIVA" } })).date.toISOString().slice(0, 10), "2026-04-02", "con certificado: su fecha");
    await assert.rejects(addCustomerWithholding(a, march.id, { kind: "RTEICA", base: 1_000, rate: 1, date: shift(5) }), /no puede ser futura/);
    console.log("8. Retenciones de clientes fechadas con la factura o el certificado");

    // ───── 11. Auxiliar por tercero: sin tope silencioso y agrupado por NIT ─────
    const acc = await a.db.account.create({ data: { organizationId: a.orgId, code: "130505", name: "Clientes nacionales", type: "ASSET" } });
    const cash = await a.db.account.create({ data: { organizationId: a.orgId, code: "110505", name: "Caja", type: "ASSET" } });
    const day = new Date("2026-05-10T00:00:00Z");
    for (let i = 0; i < 6; i++) {
      await a.db.journalEntry.create({ data: { organizationId: a.orgId, number: `AS-${i}`, date: day, total: 100, lines: { create: [
        { accountId: acc.id, partnerName: i % 2 ? "Cliente S.A." : "CLIENTE SA", partnerNit: "899999068", debit: 100, credit: 0 },
        { accountId: cash.id, partnerName: "", debit: 0, credit: 100 },
      ] } } });
    }
    await a.db.journalEntry.create({ data: { organizationId: a.orgId, number: "AS-X", date: day, total: 50, lines: { create: [{ accountId: acc.id, partnerName: "Sin NIT", debit: 50, credit: 0 }, { accountId: cash.id, debit: 0, credit: 50 }] } } });
    const aux = await auxiliaryByPartner(a, "1305", new Date("2026-05-01T00:00:00Z"), new Date("2026-06-01T00:00:00Z"), undefined, { lineCap: 3 });
    const byNit = aux.rows.find((r) => r.nit === "899999068")!;
    assert.equal(aux.rows.length, 2, "el mismo NIT con dos nombres es un solo tercero");
    assert.equal(byNit.closing, 600, "el saldo incluye todas las líneas aunque el detalle se corte");
    assert.equal(byNit.count, 6);
    assert.ok(aux.truncated && aux.shown === 3 && aux.total === 7, "se avisa que el detalle está cortado");
    assert.equal(aux.rows.reduce((s, r) => s + r.lines.length + r.hidden, 0), 7);
    const all = await auxiliaryByPartner(a, "1305", new Date("2026-05-01T00:00:00Z"), new Date("2026-06-01T00:00:00Z"));
    assert.ok(!all.truncated && all.rows.find((r) => r.nit === "899999068")!.lines.length === 6);
    console.log("11. Auxiliar por tercero: totales en la base sin tope, detalle por páginas, agrupado por NIT");

    // ───── 9. Calendario DIAN sugerido ─────
    // NIT 800197268 → último dígito 8
    assert.equal(suggestedDueDate("RTEFTE", "2026-01", { idNumber: "800197268", personType: "JURIDICA", responsibilities: [] }), "2026-02-19");
    assert.equal(suggestedDueDate("RENTA", "2025", { idNumber: "800197268", personType: "JURIDICA", responsibilities: [] }), "2026-05-22");
    assert.equal(suggestedDueDate("RENTA", "2025", { idNumber: "800197268", personType: "JURIDICA", responsibilities: ["O-13"] }), "2026-04-23");
    assert.equal(suggestedDueDate("EXOGENA", "2025", { idNumber: "800197268", personType: "JURIDICA", responsibilities: [] }), "2026-06-03", "exógena por los dos últimos dígitos (68 → 66-70)");
    assert.equal(suggestedDueDate("ICA", "2025", { idNumber: "800197268", personType: "JURIDICA", responsibilities: [] }), null, "ICA es municipal: sin fecha sugerida");
    await saveDeadline(a, { obligation: "RTEFTE", period: "2026-02", dueDate: "2026-03-18" });
    const fill = await fillSuggestedDeadlines(a, 2026);
    assert.ok(fill.filled > 10);
    const rows = (await obligations(a, 2026)).rows;
    const jan = rows.find((r) => r.obligation === "RTEFTE" && r.period === "2026-01")!;
    assert.deepEqual([jan.deadline?.dueDate?.toISOString().slice(0, 10), jan.autoFilled], ["2026-02-19", true]);
    assert.equal(rows.find((r) => r.obligation === "RTEFTE" && r.period === "2026-02")!.deadline?.dueDate?.toISOString().slice(0, 10), "2026-03-18", "no pisa la fecha escrita a mano");
    assert.ok(rows.some((r) => r.obligation === "RENTA" && r.period === "2025-Q2"), "persona jurídica: segunda cuota de renta");
    await saveDeadline(a, { obligation: "RTEFTE", period: "2026-01", dueDate: "2026-02-20" });
    assert.notEqual((await a.db.taxDeadline.findFirstOrThrow({ where: { obligation: "RTEFTE", period: "2026-01" } })).notes, SUGGESTED_NOTE, "cambiada a mano ya no es sugerida");
    console.log("9. Calendario: fechas DIAN 2026 sugeridas por último dígito, sin pisar las manuales");

    console.log("✓ Finanzas › Impuestos: todo en orden");
  } finally {
    PROVIDERS[0].send = original.send; PROVIDERS[0].getStatus = original.getStatus;
    await cleanup();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
