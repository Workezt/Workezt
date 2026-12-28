import { type Kit, load, plus } from "./kit";
import { asiento, cuadra, n, neto, r2, same, sync, ymd } from "./contabilidad";
import { addMonths } from "@/lib/apps/finance";
import { createPayslip } from "@/lib/apps/hr";

/** Dígito de verificación del NIT, calculado aparte (pesos de la DIAN). */
const dv = (nit: string) => { const w = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71], s = [...nit].reverse().reduce((t, c, i) => t + +c * w[i], 0) % 11; return String(s > 1 ? 11 - s : s); };
const HOY = () => plus(0);
let seq = 0;
type L = { amount: number; rate: number; productId?: string };
export const compra = (k: Kit, supplierId: string, lines: L[], x = {}) => {
  const sub = r2(lines.reduce((t, l) => t + l.amount, 0)), tax = r2(lines.reduce((t, l) => t + r2((l.amount * l.rate) / 100), 0)), c = ++seq;
  return k.db.bill.create({ data: { organizationId: k.org.id, number: `FPX-${c}`, supplierRef: `REF-${c}`, supplierId, subtotal: sub, tax, total: r2(sub + tax), balance: r2(sub + tax), dueDate: new Date(), lines: { create: lines.map((l) => ({ description: "Compra", quantity: 1, unitPrice: l.amount, subtotal: l.amount, taxRate: l.rate, productId: l.productId ?? null })) }, ...x } });
};
export const venta = (k: Kit, customerId: string, lines: L[], x = {}) => {
  const sub = r2(lines.reduce((t, l) => t + l.amount, 0)), tax = r2(lines.reduce((t, l) => t + r2((l.amount * l.rate) / 100), 0));
  return k.db.invoice.create({ data: { organizationId: k.org.id, number: `FVX-${++seq}`, customerId, subtotal: sub, tax, total: r2(sub + tax), balance: r2(sub + tax), dueDate: new Date(), lines: { create: lines.map((l) => ({ description: "Venta", quantity: 1, unitPrice: l.amount, subtotal: l.amount, taxRate: l.rate, productId: l.productId ?? null })) }, ...x } });
};

export async function run(k: Kit) {
  const T = await load("app/(app)/tax/actions.ts"), M = await load("app/(app)/tax/forms/actions.ts"), I = await load("app/(app)/invoicing/actions.ts");
  const today = HOY(), year = +today.slice(0, 4), ym = today.slice(0, 7);
  const fp = (partnerType: string, partnerId: string) => k.db.fiscalProfile.findFirstOrThrow({ where: { partnerType, partnerId } });
  const cfg = async () => (await k.db.organizationModule.findFirstOrThrow({ where: { moduleKey: "tax" } })).config as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const wh = (sourceId: string) => k.db.withholding.findMany({ where: { sourceId }, orderBy: { kind: "asc" } });
  const bill = (id: string) => k.db.bill.findUniqueOrThrow({ where: { id } }), inv = (id: string) => k.db.invoice.findUniqueOrThrow({ where: { id } });

  // ── Datos tributarios ──
  const nit = "901234567";
  const org = { partnerType: "org", personType: "JURIDICA", idType: "31", idNumber: nit, dv: dv(nit), legalName: "Empresa de Prueba SAS", tradeName: "Prueba", vatRegime: "RESPONSABLE_IVA", responsibilities: ["O-23"], incomeDeclarant: true, invoiceObligated: true, address: "Calle 1 # 2-3", cityName: "Bogotá", cityCode: "11001", department: "Bogotá D.C.", postalCode: "110111", einvoiceEmail: "facturas@ejemplo.local", phone: "6011234567", ciiu: "4690", icaRatePerMil: "9,66", vatPeriod: "BIMESTRAL", icaPeriod: "ANUAL" };
  await k.act("finanzas", T.saveProfileAction, { ...org, dv: String((+dv(nit) + 1) % 10) }, { fails: /dígito de verificación de ese NIT/ });
  await k.act("finanzas", T.saveProfileAction, { ...org, legalName: "" }, { fails: /razón social/ });
  await k.act("finanzas", T.saveProfileAction, { ...org, cityCode: "110" }, { fails: /5 dígitos/ });
  await k.act("finanzas", T.saveProfileAction, { ...org, idType: "13" }, { fails: /se identifica con NIT/ });
  await k.act("ventas", T.saveProfileAction, org, { fails: /permiso/i });
  await k.act("finanzas", T.saveProfileAction, org);
  const o = await fp("org", k.org.id), og = await k.db.organization.findUniqueOrThrow({ where: { id: k.org.id } });
  k.check("saveProfileAction", o.dv === dv(nit) && same(o.icaRatePerMil, 9.66) && o.responsibilities.join() === "O-23" && o.cityCode === "11001" && og.legalName === "Empresa de Prueba SAS" && (og.taxId ?? "").startsWith(nit), `perfil de la empresa ${og.taxId}`);
  const cli = { partnerType: "customer", partnerId: k.customers[0].id, personType: "JURIDICA", idType: "31", idNumber: `900000100-${dv("900000100")}`, legalName: "Cliente Cero SAS", vatRegime: "RESPONSABLE_IVA", invoiceObligated: true, cityCode: "05001", address: "Cra 1", einvoiceEmail: "c0@ejemplo.local" };
  await k.act("finanzas", T.saveProfileAction, cli);
  k.check("saveProfileAction", (await fp("customer", k.customers[0].id)).idNumber === "900000100" && (await fp("customer", k.customers[0].id)).dv === dv("900000100"), "el NIT con guion quedó mal");
  await k.act("ajeno", T.saveProfileAction, cli, { fails: /no encontrad/i });
  await k.act("finanzas", T.saveProfileAction, { partnerType: "supplier", partnerId: k.suppliers[0].id, personType: "JURIDICA", idType: "31", idNumber: "800000100", legalName: "Proveedor Cero SAS", vatRegime: "RESPONSABLE_IVA", invoiceObligated: true });
  await k.act("finanzas", T.saveProfileAction, { partnerType: "supplier", partnerId: k.suppliers[1].id, personType: "NATURAL", idType: "13", idNumber: "52.123.456", legalName: "Ana Vendedora", vatRegime: "NO_RESPONSABLE_IVA" });
  const s1 = await fp("supplier", k.suppliers[1].id); k.check("saveProfileAction", s1.idNumber === "52123456" && !s1.invoiceObligated && !s1.incomeDeclarant, "persona natural mal guardada");

  // ── UVT, conceptos, agente ──
  await k.act("finanzas", T.saveUvtAction, { year, value: "60.000" }); k.check("saveUvtAction", (await cfg()).uvt[year] === 60_000, "UVT propia");
  await k.act("finanzas", T.saveUvtAction, { year, value: "5" }, { fails: /UVT en pesos/ });
  await k.act("finanzas", T.saveUvtAction, { year, value: "" }); k.check("saveUvtAction", !(await cfg()).uvt[year], "vacío debía volver a la oficial");
  await k.act("finanzas", T.applyTableAction, { table: "before" });
  const con = (code: string) => k.db.withholdingConcept.findFirstOrThrow({ where: { code } });
  k.check("applyTableAction", same((await con("COMPRAS")).baseUvt, 27) && same((await con("SERVICIOS")).baseUvt, 4), "bases anteriores");
  await k.act("finanzas", T.applyTableAction, { table: "572" }); k.check("applyTableAction", same((await con("COMPRAS")).baseUvt, 10) && same((await con("SERVICIOS")).baseUvt, 2), "bases del 572");
  await k.act("finanzas", T.applyTableAction, { table: "x" }, { fails: /Tabla inválida/ });
  const ica = await con("ICA_COMPRAS"), icaF = { id: ica.id, kind: "RTEICA", code: "ICA_COMPRAS", name: ica.name, baseUvt: "0", rate: "0,966", accountCode: "2368", active: true };
  await k.act("finanzas", T.saveConceptAction, { ...icaF, rate: "9,66" }, { fails: /porcentaje/ });
  await k.act("finanzas", T.saveConceptAction, icaF); k.check("saveConceptAction", n((await con("ICA_COMPRAS")).rate) === 0.966, "tarifa ICA");
  await k.act("finanzas", T.saveConceptAction, { kind: "RTEFTE", code: "propio", name: "Concepto propio", baseUvt: "0", rate: "1,5", rateNonDeclarant: "2", accountCode: "2365", active: true });
  await k.act("finanzas", T.saveConceptAction, { kind: "RTEFTE", code: "PROPIO", name: "Repetido", baseUvt: "0", rate: "1", accountCode: "2365", active: true }, { fails: /Ya existe un concepto/ });
  await k.act("finanzas", T.saveConceptAction, { kind: "RTEFTE", code: "OTRO", name: "Sin cuenta", baseUvt: "0", rate: "1", accountCode: "9999", active: true }, { fails: /cuenta no existe/ });
  await k.act("ajeno", T.saveConceptAction, icaF, { fails: /no encontrad|no existe/i });
  await k.act("finanzas", T.saveAgentAction, { reteIca: true }); k.check("saveAgentAction", (await cfg()).agent.reteIca === true && (await cfg()).agent.naturalPerson === false, "agente");

  // ── Retenciones en compras, a mano ──
  // Bienes 1.000.000 + IVA 190.000: 2,5 % = 25.000 · 15 % del IVA = 28.500 · ICA 0,966 % = 9.660
  const b1 = await compra(k, k.suppliers[0].id, [{ amount: 1_000_000, rate: 19, productId: k.goods[0].id }]);
  await k.act("finanzas", T.billWithholdingsAction, { billId: b1.id, mode: "" });
  let w = await wh(b1.id);
  k.check("billWithholdingsAction", w.map((x) => `${x.kind}=${n(x.amount)}`).join() === "RTEFTE=25000,RTEICA=9660,RTEIVA=28500" && same((await bill(b1.id)).balance, 1_126_840), `retenciones ${w.map((x) => `${x.kind}=${n(x.amount)}`)} saldo ${(await bill(b1.id)).balance}`);
  await k.act("finanzas", T.billWithholdingsAction, { billId: b1.id, mode: "" });
  k.check("billWithholdingsAction", (await wh(b1.id)).length === 3 && same((await bill(b1.id)).balance, 1_126_840), "recalcular dos veces cambió el saldo"); w = await wh(b1.id);
  await sync(k);
  await asiento(k, "billWithholdingsAction", "bill", b1.id, { "6205": 1_000_000, "240810": 190_000, "2205": -1_190_000 });
  for (const [kind, code, v] of [["RTEFTE", "2365", 25_000], ["RTEICA", "2368", 9_660], ["RTEIVA", "2367", 28_500]] as const) await asiento(k, "billWithholdingsAction", "withholding", w.find((x) => x.kind === kind)!.id, { "2205": v, [code]: -v });
  // Servicio 200.000 ≥ 2 UVT: 4 % = 8.000 y 15 % de 38.000 = 5.700. Servicio 100.000 < 2 UVT (104.748 en 2026): nada
  const b2 = await compra(k, k.suppliers[0].id, [{ amount: 200_000, rate: 19, productId: k.service.id }]), b3 = await compra(k, k.suppliers[0].id, [{ amount: 100_000, rate: 19, productId: k.service.id }]);
  await k.act("finanzas", T.billWithholdingsAction, { billId: b2.id, mode: "" }); await k.act("finanzas", T.billWithholdingsAction, { billId: b3.id, mode: "" });
  k.check("billWithholdingsAction", same((await bill(b2.id)).balance, 238_000 - 13_700) && same((await bill(b3.id)).balance, 119_000), `servicios: ${(await bill(b2.id)).balance} y ${(await bill(b3.id)).balance}`);
  // Persona natural no declarante: 3,5 %; más ICA
  const b4 = await compra(k, k.suppliers[1].id, [{ amount: 1_000_000, rate: 0, productId: k.goods[0].id }]);
  await k.act("finanzas", T.billWithholdingsAction, { billId: b4.id, mode: "" }); k.check("billWithholdingsAction", same((await bill(b4.id)).balance, 1_000_000 - 35_000 - 9_660), `no declarante: ${(await bill(b4.id)).balance}`);
  const propio = await con("PROPIO");
  await k.act("finanzas", T.billWithholdingsAction, { billId: b2.id, mode: "manual", conceptId: [propio.id, ""], base: ["200000", ""] }); k.check("billWithholdingsAction", same((await bill(b2.id)).balance, 235_000), "manual 1,5 % de 200.000 = 3.000");
  await k.act("finanzas", T.billWithholdingsAction, { billId: b2.id, mode: "manual", conceptId: [propio.id], base: ["0"] }, { fails: /Base inválida/ });
  await k.act("finanzas", T.billWithholdingsAction, { billId: b2.id, mode: "manual", conceptId: [propio.id], base: ["900000000"] }, { fails: /superar el total/ });
  await k.act("finanzas", T.billWithholdingsAction, { billId: b2.id, mode: "none" }); k.check("billWithholdingsAction", same((await bill(b2.id)).balance, 238_000) && !(await wh(b2.id)).length, "quitar retenciones no devolvió el saldo");
  await k.act("ajeno", T.billWithholdingsAction, { billId: b2.id, mode: "" }, { fails: /no encontrad/i });
  await k.act("finanzas", I.payAction, { billId: b2.id, amount: "38000", date: today });
  await k.act("finanzas", T.billWithholdingsAction, { billId: b2.id, mode: "" }, { fails: /ya tiene pagos/ });
  // Con nota del proveedor casi total, la retención no puede dejar el saldo negativo
  const b5 = await compra(k, k.suppliers[0].id, [{ amount: 1_000_000, rate: 0, productId: k.goods[0].id }]);
  await k.act("finanzas", I.supplierCreditAction, { billId: b5.id, supplierRef: "NC-RET", date: today, amount: "990000", mode: "amount", reason: "Rebaja" });
  await k.run("finanzas", () => T.billWithholdingsAction(undefined, (() => { const f = new FormData(); f.set("billId", b5.id); f.set("mode", ""); return f; })()));
  k.check("billWithholdingsAction", n((await bill(b5.id)).balance) >= 0, `compra de 1.000.000 con nota crédito de 990.000: al calcular retenciones el saldo por pagar quedó en ${(await bill(b5.id)).balance}`);

  // ── Retención que practica el cliente ──
  const v1 = await venta(k, k.customers[0].id, [{ amount: 1_000_000, rate: 19, productId: k.goods[0].id }]);
  const cw = { invoiceId: v1.id, kind: "RTEFTE", base: "1000000", rate: "2.5" };
  await k.act("finanzas", T.customerWithholdingAction, { ...cw, base: "0" }, { fails: /Base inválida/ });
  await k.act("finanzas", T.customerWithholdingAction, { ...cw, rate: "" }, { fails: /Tarifa inválida/ });
  await k.act("finanzas", T.customerWithholdingAction, { ...cw, base: "1000000000" }, { fails: /supera el saldo/ });
  await k.act("finanzas", T.customerWithholdingAction, { ...cw, date: plus(2) }, { fails: /futura/ });
  await k.act("ajeno", T.customerWithholdingAction, cw, { fails: /no encontrad/i });
  await k.act("finanzas", T.customerWithholdingAction, cw);
  const c1 = (await wh(v1.id))[0]; await sync(k);
  k.check("customerWithholdingAction", same((await inv(v1.id)).balance, 1_165_000) && c1.partnerIdNumber === "900000100", "saldo tras retención");
  await asiento(k, "customerWithholdingAction", "withholding", c1.id, { "1355": 25_000, "1305": -25_000 });
  await k.act("ajeno", T.removeCustomerWithholdingAction, { id: c1.id, invoiceId: v1.id }, { fails: /no encontrad/i });
  await k.act("finanzas", T.removeCustomerWithholdingAction, { id: c1.id, invoiceId: v1.id }); await sync(k);
  k.check("removeCustomerWithholdingAction", same((await inv(v1.id)).balance, 1_190_000) && (await neto(k, "withholding", c1.id)).count === 0, "no devolvió el saldo o quedó su asiento");

  // ── Facturación electrónica (simulador, sin internet) ──
  const conf = { provider: "simulated", environment: "2", softwareId: "sw-1", softwarePin: "12345", apiUser: "api" };
  await k.act("finanzas", T.saveSettingsAction, { ...conf, environment: "1" }, { fails: /no emite en producción/ });
  await k.act("finanzas", T.saveSettingsAction, { ...conf, provider: "otro" }, { fails: /no disponible/ });
  await k.act("finanzas", T.saveSettingsAction, conf); k.check("saveSettingsAction", (await k.db.eInvoiceSettings.findFirstOrThrow()).softwarePin === "12345", "configuración");
  await k.act("finanzas", T.emitInvoiceAction, { invoiceId: v1.id }, { fails: /No hay resolución/ });
  const res = { docType: "INVOICE", number: "18760000001", issuedAt: `${year}-01-02`, prefix: "SETP", rangeFrom: "990000000", rangeTo: "995000000", validFrom: `${year}-01-02`, validTo: plus(300), technicalKey: "fc8eac422eba16e22ffd8c6f94b3f40a6e38162c", active: true };
  await k.act("finanzas", T.saveResolutionAction, { ...res, technicalKey: "" }, { fails: /clave técnica/ });
  await k.act("finanzas", T.saveResolutionAction, { ...res, rangeTo: "1" }, { fails: /rango final/ });
  await k.act("finanzas", T.saveResolutionAction, { ...res, prefix: "LARGO" }, { fails: /4 letras/ });
  await k.act("finanzas", T.saveResolutionAction, { ...res, validTo: plus(-1) });
  await k.act("finanzas", T.emitInvoiceAction, { invoiceId: v1.id }, { fails: /venció/ });
  const rid = (await k.db.dianResolution.findFirstOrThrow({ where: { docType: "INVOICE" } })).id;
  await k.act("ajeno", T.saveResolutionAction, { ...res, id: rid }, { fails: /no encontrad/i });
  await k.act("finanzas", T.saveResolutionAction, { ...res, id: rid });
  await k.act("finanzas", T.saveResolutionAction, { docType: "SUPPORT_DOC", number: "18760000002", prefix: "DS", rangeFrom: "1", rangeTo: "1000", validFrom: `${year}-01-02`, validTo: plus(300), active: true });
  await k.act("finanzas", T.saveCertificateAction, { certExpiresAt: plus(-1), certHolder: "Rep" });
  await k.act("finanzas", T.emitInvoiceAction, { invoiceId: v1.id }, { fails: /certificado/i });
  await k.act("finanzas", T.saveCertificateAction, { certExpiresAt: "2026-13-45", certHolder: "Rep" }, { fails: /Fecha inválida/ });
  await k.act("finanzas", T.saveCertificateAction, { certExpiresAt: plus(200), certHolder: "Rep legal" }); k.check("saveCertificateAction", (await cfg()).certificate.expiresAt === plus(200), "certificado");
  const ed = (sourceId: string) => k.db.eDocument.findMany({ where: { sourceId } });
  await k.act("finanzas", T.emitInvoiceAction, { invoiceId: v1.id });
  const e1 = await ed(v1.id); k.check("emitInvoiceAction", e1.length === 1 && e1[0].status === "accepted" && e1[0].number === "SETP990000000" && e1[0].uuid.length === 96, `documento ${e1[0]?.number} ${e1[0]?.status}`);
  await k.act("finanzas", T.emitInvoiceAction, { invoiceId: v1.id }).catch(() => 0);
  k.check("emitInvoiceAction", (await ed(v1.id)).length === 1, "emitir dos veces duplicó");
  await k.act("ajeno", T.emitInvoiceAction, { invoiceId: v1.id }, { fails: /no encontrad/i });
  await k.act("finanzas", T.saveResolutionAction, { ...res, id: rid, next: "990000000" }, { fails: /ya se emitió/ });
  // Tarifa equivocada: la rechaza; se corrige y se reenvía con el mismo número
  const v2 = await venta(k, k.customers[0].id, [{ amount: 100_000, rate: 7 }]);
  await k.act("finanzas", T.emitInvoiceAction, { invoiceId: v2.id }, { fails: /rechazado/ });
  await k.db.invoiceLine.updateMany({ where: { invoiceId: v2.id }, data: { taxRate: 19 } }); await k.db.invoice.update({ where: { id: v2.id }, data: { tax: 19_000, total: 119_000, balance: 119_000 } });
  const r2d = (await ed(v2.id))[0];
  await k.act("ajeno", T.resendAction, { id: r2d.id }, { fails: /no encontrad/i });
  await k.act("finanzas", T.resendAction, { id: r2d.id });
  const e2 = await ed(v2.id); k.check("resendAction", e2.length === 1 && e2[0].status === "accepted" && e2[0].number === r2d.number, `reenvío: ${e2.map((x) => `${x.number} ${x.status}`)}`);
  await k.act("finanzas", T.resendAction, { id: r2d.id }, { fails: /ya fue aceptado/ });
  // Documento soporte
  await k.act("finanzas", T.emitSupportDocAction, { billId: b1.id }, { fails: /obligado a facturar/ });
  await k.act("finanzas", T.emitSupportDocAction, { billId: b4.id }); k.check("emitSupportDocAction", (await ed(b4.id))[0]?.number === "DS1" && (await ed(b4.id))[0]?.status === "accepted", "documento soporte");
  await k.act("finanzas", I.voidBillAction, { billId: b4.id, reason: "Prueba de anulación" }, { fails: /documento soporte/ });

  // ── Nota débito ──
  const nd = { invoiceId: v1.id, amount: "50000", taxRate: "19", reason: "Intereses" };
  for (const [x, re] of [[{ amount: "0" }, /Valor inválido/], [{ taxRate: "8" }, /Tarifa/], [{ reason: "" }, /motivo/]] as const) await k.act("finanzas", T.debitNoteAction, { ...nd, ...x }, { fails: re });
  await k.act("finanzas", T.debitNoteAction, nd);
  const d1 = await k.db.invoice.findFirstOrThrow({ where: { refundOfId: v1.id, type: "OUT_DEBIT" } }); await sync(k);
  k.check("debitNoteAction", same(d1.total, 59_500) && same(d1.balance, 59_500), "nota débito 50.000 + 19 %");
  await asiento(k, "debitNoteAction", "invoice", d1.id, { "1305": 59_500, "4135": -50_000, "240805": -9_500 });
  await k.act("finanzas", T.emitInvoiceAction, { invoiceId: d1.id }); k.check("emitInvoiceAction", (await ed(d1.id))[0]?.docType === "DEBIT_NOTE" && (await ed(d1.id))[0]?.status === "accepted", "nota débito electrónica");
  await k.run("finanzas", () => T.debitNoteAction(undefined, (() => { const f = new FormData(); for (const [a, b] of Object.entries(nd)) f.set(a, b); return f; })()));
  k.check("debitNoteAction", (await k.db.invoice.count({ where: { refundOfId: v1.id, type: "OUT_DEBIT" } })) === 1, "enviar dos veces seguidas la misma nota débito (doble clic) creó dos y el cliente debe el doble");
  // Nota crédito electrónica sobre la factura aceptada
  await k.act("finanzas", I.creditNoteAction, { invoiceId: v2.id, correctionCode: "2", reason: "Anulación" });
  const nc = await k.db.invoice.findFirstOrThrow({ where: { refundOfId: v2.id, type: "OUT_REFUND" } });
  await k.act("finanzas", T.emitInvoiceAction, { invoiceId: nc.id }); k.check("emitInvoiceAction", (await ed(nc.id))[0]?.status === "accepted" && same((await inv(v2.id)).balance, 0), "nota crédito electrónica");

  // ── Nómina electrónica ──
  const mes = addMonths(ym, -1), emp = k.emp.raso2;
  await k.act("finanzas", T.emitPayrollAction, { month: mes }, { fails: /Selecciona al menos/ });
  if (!(await k.db.payslip.count({ where: { employeeId: emp.id, period: { startsWith: mes } } }))) await createPayslip(k.sys, { employeeId: emp.id, period: mes, grossAmount: 2_500_000, deductions: 200_000 });
  await k.act("finanzas", T.emitPayrollAction, { month: ym, employeeId: [emp.id] }, { fails: /no ha terminado/ });
  await k.act("ajeno", T.emitPayrollAction, { month: mes, employeeId: [emp.id] }, { fails: /no encontrado/ });
  await k.act("finanzas", T.emitPayrollAction, { month: mes, employeeId: [emp.id] }); await k.act("finanzas", T.emitPayrollAction, { month: mes, employeeId: [emp.id] });
  const pe = await ed(`${emp.id}:${mes}`); k.check("emitPayrollAction", pe.length === 1 && pe[0].status === "accepted" && pe[0].docType === "PAYROLL", "nómina electrónica");

  // ── Calendario y formularios ──
  await k.act("finanzas", T.fillDeadlinesAction, { year }); const dl = await k.db.taxDeadline.count({ where: { dueDate: { not: null } } });
  await k.act("finanzas", T.fillDeadlinesAction, { year }); k.check("fillDeadlinesAction", dl > 0 && dl === (await k.db.taxDeadline.count({ where: { dueDate: { not: null } } })), `fechas sugeridas: ${dl}`);
  const per = `${year}-01`, key = { obligation: "RTEFTE", period: per }, td = () => k.db.taxDeadline.findFirstOrThrow({ where: key });
  await k.act("finanzas", T.saveDeadlineAction, { ...key, dueDate: `${year}-02-20` }); k.check("saveDeadlineAction", ymd((await td()).dueDate) === `${year}-02-20` && !(await td()).filedAt, "vencimiento");
  await k.act("finanzas", T.saveDeadlineAction, { ...key, dueDate: `${year}-02-31` }, { fails: /Fecha inválida/ });
  await k.act("finanzas", T.saveDeadlineAction, { obligation: "X", period: per }, { fails: /Obligación inválida/ });
  const mf = { ...key, filingNumber: "350123456789", filedOn: today, amount: "1.250.000" };
  await k.act("finanzas", M.markFiledAction, { ...mf, filingNumber: "12" }, { fails: /número del formulario/ });
  await k.act("finanzas", M.markFiledAction, { ...mf, filedOn: plus(1) }, { fails: /futura/ });
  await k.act("finanzas", M.markFiledAction, mf);
  let t = await td(); k.check("markFiledAction", t.filingNumber === "350123456789" && same(t.filedAmount, 1_250_000) && ymd(t.filedAt) === today && ymd(t.dueDate) === `${year}-02-20`, "presentada");
  await k.act("finanzas", M.unmarkFiledAction, key); t = await td(); k.check("unmarkFiledAction", !t.filedAt && !t.filingNumber && t.filedAmount === null && !!t.dueDate, "deshacer");
  await k.act("finanzas", M.markFiledAction, mf); await k.act("finanzas", T.saveDeadlineAction, { ...key, filed: "0" }); await k.act("finanzas", T.saveDeadlineAction, { ...key, filed: "1" });
  k.check("saveDeadlineAction", !(await td()).filingNumber, `deshacer desde el calendario y volver a marcar conserva el radicado viejo ${(await td()).filingNumber}`);
  await k.act("finanzas", T.saveDeadlineAction, { ...key, filed: "0" }); k.check("saveDeadlineAction", !(await td()).filedAt, "deshacer en el calendario");
  const forms = async () => (await cfg()).forms;
  await k.act("rrhh", M.payrollWithholdingAction, { enabled: "1" }); k.check("payrollWithholdingAction", (await forms()).payrollWithholding === true, "encendida");
  await k.act("rrhh", M.payrollWithholdingAction, { enabled: "0" }); k.check("payrollWithholdingAction", (await forms()).payrollWithholding === false, "apagada");
  await k.act("rrhh", M.employeeWhAction, { employeeId: emp.id, dependent: true, housing: "500.000", prepaid: "", voluntary: "100000" });
  const dep = (await forms()).employees[emp.id]; k.check("employeeWhAction", dep.dependent === true && dep.housing === 500_000 && dep.prepaid === 0 && dep.voluntary === 100_000, `depuración ${JSON.stringify(dep)}`);
  await k.act("rrhh", M.employeeWhAction, { employeeId: emp.id, housing: "abc" }, { fails: /Valor inválido/ });
  await k.act("ajeno", M.employeeWhAction, { employeeId: emp.id }, { fails: /no encontrad/i });
  await k.act("finanzas", M.payrollWithholdingAction, { enabled: "1" }, { fails: /permiso/i });
  await k.act("finanzas", M.autoRetentionAction, { rate: "0.55", prior: "0.4" }); k.check("autoRetentionAction", (await forms()).autoRetentionRate === 0.55 && (await forms()).autoRetentionRatePrior === 0.4, "tarifas");
  await k.act("finanzas", M.autoRetentionAction, { rate: "9" }, { fails: /tarifa del Decreto/ });
  await k.act("finanzas", M.map110Action, { ordinaryIncome: "41, -4175", costs: "6" }); k.check("map110Action", (await forms()).map110.ordinaryIncome.join() === "41,-4175" && (await forms()).map110.costs.join() === "6", "mapeo");
  await k.act("finanzas", M.map110Action, { costs: "abc" }, { fails: /códigos de cuenta/ });
  await k.act("finanzas", M.map110Action, { reset: "1" }); k.check("map110Action", !Object.keys((await forms()).map110).length, "restablecer");

  // ── Borrar documentos de prueba (deja la numeración como al inicio) ──
  await k.act("finanzas", T.purgeSimulatedAction, { confirm: "si" }, { fails: /Escribe BORRAR/ });
  await k.act("finanzas", T.purgeSimulatedAction, { confirm: "borrar" });
  k.check("purgeSimulatedAction", !(await k.db.eDocument.count()) && (await k.db.dianResolution.findUniqueOrThrow({ where: { id: rid } })).next === 990_000_000 && !!(await inv(v1.id)), "quedaron documentos o no volvió la numeración");
  await k.act("finanzas", T.purgeSimulatedAction, { confirm: "BORRAR" }, { fails: /No hay documentos/ });
  await sync(k); await cuadra(k, "impuestos");
}
