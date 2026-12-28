import { type Kit, load, plus } from "./kit";
import { asiento, cuadra, journal, n, neto, r2, saldo, same, sync } from "./contabilidad";
import { compra, venta } from "./impuestos";
import { createSalesOrder } from "@/lib/apps/sales-orders";
import { createPurchaseOrder } from "@/lib/apps/purchasing";
import { billFromPurchaseOrder, invoiceFromSalesOrder } from "@/lib/apps/invoicing";
import { checkAvailability, validateTransfer } from "@/lib/apps/stock";
import { decideApproval } from "@/lib/core/approvals";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { agingReport } from "@/lib/apps/aging";

export async function run(k: Kit) {
  const I = await load("app/(app)/invoicing/actions.ts"), T = await load("app/(app)/tax/actions.ts"), P = await load("app/(app)/sales/payment-term-actions.ts");
  const bank = await journal(k, "BANK"), cash = await journal(k, "CASH"), today = plus(0);
  const inv = (id: string) => k.db.invoice.findUniqueOrThrow({ where: { id }, include: { lines: true } }), bill = (id: string) => k.db.bill.findUniqueOrThrow({ where: { id }, include: { lines: true } });
  const pagos = (x: object) => k.db.payment.findMany({ where: x, orderBy: { number: "asc" } });
  const aprobar = async (id: string) => { for (const a of await k.db.approval.findMany({ where: { entityId: id, status: "PENDING" } })) await k.run("dueno", async () => decideApproval(await k.ctx("dueno"), a.id, true)); };
  const mover = async (sourceType: string, sourceId: string) => { for (const t of await k.db.transfer.findMany({ where: { sourceType, sourceId, status: { notIn: ["done", "canceled"] } } })) { await checkAvailability(k.sys, t.id); await validateTransfer(k.sys, t.id); } };

  // ── Escenarios de pago ──
  const plan = JSON.stringify([{ percent: 40, trigger: "order", days: 0 }, { percent: 60, trigger: "invoice", days: 30 }]);
  const esc = { name: "40/60", lines: plan, description: "Anticipo y saldo", isDefault: true };
  await k.act("admin", P.savePaymentTermAction, esc);
  const t1 = await k.db.paymentTerm.findFirstOrThrow({ where: { name: "40/60" } });
  k.check("savePaymentTermAction", t1.isDefault && (await k.db.paymentTerm.count({ where: { isDefault: true } })) === 1 && (t1.lines as object[]).length === 2, "debía quedar un solo escenario por defecto");
  await k.act("admin", P.savePaymentTermAction, { ...esc, id: t1.id, name: "40/60 bis" }); k.check("savePaymentTermAction", (await k.db.paymentTerm.findUniqueOrThrow({ where: { id: t1.id } })).description === "Anticipo y saldo", "editar borró la descripción");
  await k.act("admin", P.savePaymentTermAction, { ...esc, name: "" }, { fails: /nombre/ });
  await k.act("admin", P.savePaymentTermAction, { ...esc, lines: JSON.stringify([{ percent: 90, trigger: "invoice", days: 0 }]) }, { fails: /deben sumar 100/ });
  await k.act("admin", P.savePaymentTermAction, { ...esc, lines: "" }, { fails: /al menos un pago/ });
  await k.act("ventas", P.savePaymentTermAction, esc, { fails: /permiso/i });
  await k.act("ajeno", P.savePaymentTermAction, { ...esc, id: t1.id }, { fails: /no encontrad/i });
  await k.act("gerente", P.savePaymentTermAction, { name: "Especial C2", lines: JSON.stringify([{ percent: 100, trigger: "invoice", days: 60 }]), customerId: k.customers[2].id, makeCustomerDefault: true });
  const t2 = await k.db.paymentTerm.findFirstOrThrow({ where: { name: "Especial C2" } });
  const def = await k.call("ventas", P.customerDefaultTerm, [k.customers[2].id]); k.check("customerDefaultTerm", def.value === t2.id, "el escenario del cliente");
  await k.act("ventas", P.setCustomerTermAction, { customerId: k.customers[0].id, termId: t2.id }, { fails: /no disponible/ });
  await k.act("ajeno", P.setCustomerTermAction, { customerId: k.customers[0].id, termId: "" }, { fails: /no encontrado/ });
  await k.act("ventas", P.setCustomerTermAction, { customerId: k.customers[1].id, termId: t1.id }); k.check("setCustomerTermAction", (await k.db.customer.findUniqueOrThrow({ where: { id: k.customers[1].id } })).paymentTermId === t1.id, "no cambió");
  await k.act("ajeno", P.archivePaymentTermAction, { id: t1.id }, { fails: /no encontrad/i });
  await k.act("admin", P.archivePaymentTermAction, { id: t1.id });
  k.check("archivePaymentTermAction", !(await k.db.paymentTerm.findUniqueOrThrow({ where: { id: t1.id } })).active && !(await k.db.customer.findUniqueOrThrow({ where: { id: k.customers[1].id } })).paymentTermId, "archivar debía soltar al cliente");

  // ── Configuración ──
  await k.act("finanzas", I.saveConfig, { kind: "tax", name: "INC 8 %", rate: "8", scope: "SALE" }); await k.act("finanzas", I.saveConfig, { kind: "tax", name: "inc 8 %", rate: "8", scope: "SALE" }, { fails: /Ya existe/ });
  await k.act("finanzas", I.saveConfig, { kind: "tax", name: "Malo", rate: "120", scope: "SALE" }, { fails: /entre 0 y 100/ });
  await k.act("finanzas", I.saveConfig, { kind: "term", name: "50/50", lines: "50@0, 50@30" }); k.check("saveConfig", JSON.stringify((await k.db.paymentTerm.findFirstOrThrow({ where: { name: "50/50" } })).lines).includes("30"), "plazo");
  await k.act("finanzas", I.saveConfig, { kind: "term", name: "Mal", lines: "50@0" }, { fails: /sumar 100/ });
  await k.act("finanzas", I.saveConfig, { kind: "journal", code: "ZB2", name: "Banco dos", type: "BANK" }); await k.act("finanzas", I.saveConfig, { kind: "journal", code: "zb2", name: "Otro", type: "BANK" }, { fails: /Ya existe un diario/ });
  await k.act("finanzas", I.saveConfig, { kind: "journal", code: "Q", name: "" }, { fails: /nombre/ });
  await k.act("lector", I.saveConfig, { kind: "tax", name: "X1", rate: "1", scope: "SALE" }, { fails: /permiso/i });

  // ── Venta real: pedido → entrega → factura; devolución por cantidades ──
  const so = await createSalesOrder(await k.ctx("ventas"), { customerId: k.customers[1].id, warehouseId: k.wh.id, lines: [{ productId: k.goods[0].id, description: "Producto 0", quantity: 10, unitPrice: 10_000, taxRate: 19 }, { productId: k.goods[1].id, description: "Producto 1", quantity: 3, unitPrice: 20_000, taxRate: 19 }] });
  await aprobar(so.id); await mover("sales_order", so.id);
  const f1 = await invoiceFromSalesOrder(await k.ctx("finanzas"), so.id), i1 = await inv(f1.id), sub1 = r2(i1.lines.reduce((s, l) => s + n(l.quantity) * n(l.unitPrice), 0)), iva1 = r2(i1.lines.reduce((s, l) => s + r2(n(l.quantity) * n(l.unitPrice) * n(l.taxRate) / 100), 0));
  k.check("invoiceFromSalesOrder", same(i1.subtotal, 160_000) && same(i1.subtotal, sub1) && same(i1.tax, iva1) && same(i1.total, r2(sub1 + iva1)) && same(i1.balance, r2(sub1 + iva1)), `factura ${i1.subtotal} + ${i1.tax} = ${i1.total}`);
  await sync(k); await asiento(k, "invoiceFromSalesOrder", "invoice", i1.id, { "1305": r2(sub1 + iva1), "4135": -sub1, ...(iva1 ? { "240805": -iva1 } : {}) });
  const l0 = i1.lines.find((l) => l.productId === k.goods[0].id)!, tr = n(l0.taxRate), nc1 = r2(20_000 * (1 + tr / 100));
  const ncF = { invoiceId: i1.id, correctionCode: "1", amount: "", reason: "Devolución de 2", [`qty:${l0.id}`]: "2" };
  await k.act("finanzas", I.creditNoteAction, { ...ncF, correctionCode: "" }, { fails: /Elige el concepto/ });
  await k.act("finanzas", I.creditNoteAction, { ...ncF, reason: "x" }, { fails: /motivo/ });
  await k.act("finanzas", I.creditNoteAction, { ...ncF, [`qty:${l0.id}`]: "11" }, { fails: /solo quedan/ });
  await k.act("ajeno", I.creditNoteAction, ncF, { fails: /no encontrad/i });
  await k.act("finanzas", I.creditNoteAction, ncF);
  const n1 = await k.db.invoice.findFirstOrThrow({ where: { refundOfId: i1.id, type: "OUT_REFUND" } });
  k.check("creditNoteAction", same(n1.total, nc1) && same((await inv(i1.id)).balance, r2(sub1 + iva1 - nc1)) && n((await k.db.salesOrderLine.findUniqueOrThrow({ where: { id: l0.salesOrderLineId! } })).invoicedQty) === 8, `nota ${n1.total}`);
  await sync(k); await asiento(k, "creditNoteAction", "invoice", n1.id, { "1305": -nc1, "4175": 20_000, ...(tr ? { "240805": r2(nc1 - 20_000) } : {}) });

  // ── Cobros ──
  const v1 = await venta(k, k.customers[0].id, [{ amount: 1_000_000, rate: 19 }, { amount: 200_000, rate: 5 }]); // 1.400.000
  k.check("venta", same(v1.total, 1_400_000), "base del guion");
  const pay = { invoiceId: v1.id, amount: "400000.55", journalId: cash.id, date: plus(-1), reference: "Efectivo" };
  for (const [x, re] of [[{ amount: "0" }, /Valor inválido/], [{ amount: "abc" }, /Valor inválido/], [{ amount: "1400001" }, /supera el saldo/], [{ date: plus(1) }, /futura/], [{ date: "2026-02-31" }, /inválida/], [{ journalId: "x" }, /diario activo/]] as const) await k.act("finanzas", I.payAction, { ...pay, ...x }, { fails: re });
  await k.act("ajeno", I.payAction, { ...pay, journalId: "" }, { fails: /no encontrada|diario/ });
  await k.act("ventas", I.payAction, pay, { fails: /permiso/i });
  await k.act("finanzas", I.payAction, pay);
  const p1 = (await pagos({ invoiceId: v1.id }))[0]; k.check("payAction", same((await inv(v1.id)).balance, 999_999.45) && p1.reference === "Efectivo" && p1.direction === "INBOUND", "saldo tras abono");
  await sync(k); await asiento(k, "payAction", "payment", p1.id, { "1105": 400_000.55, "1305": -400_000.55 });
  await k.act("finanzas", I.payAction, { invoiceId: v1.id, amount: "100000", journalId: bank.id, date: today }); await k.act("finanzas", I.payAction, { invoiceId: v1.id, amount: "100000", journalId: bank.id, date: today }, { fails: /hace un momento/ });
  await k.act("finanzas", I.reversePaymentAction, { paymentId: p1.id, reason: "" }, { fails: /motivo/ });
  await k.act("ajeno", I.reversePaymentAction, { paymentId: p1.id, reason: "Cheque" }, { fails: /no encontrado/ });
  await k.act("finanzas", I.reversePaymentAction, { paymentId: p1.id, reason: "Cheque devuelto" });
  k.check("reversePaymentAction", same((await inv(v1.id)).balance, 1_300_000) && (await neto(k, "payment", p1.id)).count === 0, `saldo ${(await inv(v1.id)).balance}`);
  await k.act("finanzas", I.reversePaymentAction, { paymentId: p1.id, reason: "Cheque devuelto" }, { fails: /ya fue reversado/ });
  // Nota parcial: 140.000 de 1.400.000 = 10 % de cada tarifa → base 120.000, IVA 20.000
  await k.act("finanzas", I.creditNoteAction, { invoiceId: v1.id, correctionCode: "3", amount: "140000", reason: "Descuento" });
  const n2 = await k.db.invoice.findFirstOrThrow({ where: { refundOfId: v1.id, type: "OUT_REFUND" } }); k.check("creditNoteAction", same(n2.total, 140_000) && same(n2.subtotal, 120_000) && same(n2.tax, 20_000) && same((await inv(v1.id)).balance, 1_160_000), `nota parcial ${n2.subtotal} + ${n2.tax}`);
  await k.act("finanzas", I.creditNoteAction, { invoiceId: v1.id, correctionCode: "3", amount: "1260001", reason: "De más" }, { fails: /no puede superar/ });
  await k.act("finanzas", I.creditNoteAction, { invoiceId: n2.id, correctionCode: "2", reason: "Nota de nota" }, { fails: /Solo se acreditan facturas/ });
  // Un cobro para varias facturas del cliente: primero la que vence antes
  const c2 = k.customers[2].id, a = await venta(k, c2, [{ amount: 100_000, rate: 19 }], { dueDate: new Date(plus(-20)) }), b = await venta(k, c2, [{ amount: 200_000, rate: 19 }]);
  const cp = { customerId: c2, amount: "200000", journalId: bank.id, date: today, reference: "Consignación" };
  await k.act("finanzas", I.customerPaymentAction, { ...cp, amount: "999999999" }, { fails: /supera lo que debe/ });
  await k.act("finanzas", I.customerPaymentAction, { ...cp, customerId: "" }, { fails: /Cliente no encontrado/ });
  await k.act("ajeno", I.customerPaymentAction, { ...cp, journalId: "" }, { fails: /Cliente no encontrado/ });
  await k.act("finanzas", I.customerPaymentAction, cp);
  k.check("customerPaymentAction", (await inv(a.id)).status === "paid" && same((await inv(a.id)).balance, 0) && same((await inv(b.id)).balance, 157_000), `quedaron ${(await inv(a.id)).balance} y ${(await inv(b.id)).balance}`);
  await k.act("finanzas", I.customerPaymentAction, cp, { fails: /supera lo que debe|hace un momento/ });
  k.check("customerPaymentAction", (await pagos({ invoiceId: { in: [a.id, b.id] } })).reduce((s, p) => s + n(p.amount), 0) === 200_000, "los pagos no suman lo recibido");

  // ── Compra real: orden → recepción → factura del proveedor ──
  const po = await createPurchaseOrder(await k.ctx("bodega"), { supplierId: k.suppliers[0].id, warehouseId: k.wh.id, lines: [{ productId: k.goods[0].id, description: "Producto 0", quantity: 20, unitPrice: 4_000, taxRate: 19 }] });
  const tn = (await getWorkflow(k.db, "purchase_order"))!.transitions.find((t) => t.fromKey === "draft" && t.toKey === "purchase")!;
  await k.run("bodega", async () => executeTransition(await k.ctx("bodega"), "purchase_order", po.id, tn.id)); await aprobar(po.id); await mover("purchase_order", po.id);
  const facturar = async (ref: string) => { const x = await billFromPurchaseOrder(await k.ctx("finanzas"), po.id, ref); await k.act("finanzas", T.billWithholdingsAction, { billId: x.id, mode: "none" }); return bill(x.id); };
  const g1 = await facturar("FE-10"); k.check("billFromPurchaseOrder", same(g1.subtotal, 80_000) && same(g1.tax, 15_200) && same(g1.balance, 95_200), `factura de proveedor ${g1.total}`);
  await sync(k);
  await k.act("finanzas", I.voidBillAction, { billId: g1.id, reason: "no" }, { fails: /motivo/ });
  await k.act("ajeno", I.voidBillAction, { billId: g1.id, reason: "Mal registrada" }, { fails: /no encontrada/ });
  await k.act("finanzas", I.voidBillAction, { billId: g1.id, reason: "Mal registrada" });
  const poL = await k.db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po.id } });
  k.check("voidBillAction", (await bill(g1.id)).status === "void" && same((await bill(g1.id)).balance, 0) && n(poL.billedQty) === 0 && (await neto(k, "bill", g1.id)).count === 0, "anular no liberó la orden o el asiento");
  await k.act("finanzas", I.voidBillAction, { billId: g1.id, reason: "Mal registrada" }, { fails: /ya está anulada/ });
  const g2 = await facturar("FE-10"); await sync(k); await asiento(k, "billFromPurchaseOrder", "bill", g2.id, { "6205": 80_000, "240810": 15_200, "2205": -95_200 });

  // ── Nota crédito del proveedor, saldo a favor y pagos ──
  const sc = { billId: g2.id, supplierRef: "NCP-1", date: today, amount: "9520", mode: "amount", reason: "Rebaja" };
  for (const [x, re] of [[{ supplierRef: "" }, /número de la nota/], [{ amount: "" }, /Escribe el valor/], [{ amount: "95201" }, /no puede superar/], [{ reason: "" }, /motivo/]] as const) await k.act("finanzas", I.supplierCreditAction, { ...sc, ...x }, { fails: re });
  await k.act("ajeno", I.supplierCreditAction, sc, { fails: /no encontrad/i });
  await k.act("finanzas", I.supplierCreditAction, sc); await k.act("finanzas", I.supplierCreditAction, sc, { fails: /ya está registrada/ });
  const s1 = await k.db.bill.findFirstOrThrow({ where: { supplierRef: "NCP-1" } }); await sync(k);
  k.check("supplierCreditAction", same(s1.total, -9_520) && same(s1.subtotal, -8_000) && same((await bill(g2.id)).balance, 85_680), `nota del proveedor ${s1.total}`);
  await asiento(k, "supplierCreditAction", "bill", s1.id, { "2205": 9_520, "6205": -8_000, "240810": -1_520 });
  await k.act("finanzas", I.voidBillAction, { billId: g2.id, reason: "Mal registrada" }, { fails: /notas crédito/ });
  await k.act("finanzas", I.payAction, { billId: g2.id, amount: "85680", journalId: bank.id, date: today, reference: "Transf" });
  const p2 = (await pagos({ billId: g2.id }))[0]; await sync(k); k.check("payAction", (await bill(g2.id)).status === "paid" && p2.direction === "OUTBOUND", "pago a proveedor");
  await asiento(k, "payAction", "payment", p2.id, { "2205": 85_680, "1110": -85_680 });
  await k.act("finanzas", I.payAction, { billId: g2.id, amount: "1", journalId: bank.id, date: today }, { fails: /no está pendiente/ });
  // Ya pagada: la nota queda a favor y se aplica a otra factura
  await k.act("finanzas", I.supplierCreditAction, { ...sc, supplierRef: "NCP-2", amount: "", mode: "total" });
  const s2 = await k.db.bill.findFirstOrThrow({ where: { supplierRef: "NCP-2" } }); k.check("supplierCreditAction", s2.status === "credit" && same(s2.balance, -85_680), `saldo a favor ${s2.balance}`);
  const o1 = await compra(k, k.suppliers[0].id, [{ amount: 50_000, rate: 0 }]), o2 = await compra(k, k.suppliers[1].id, [{ amount: 50_000, rate: 0 }]);
  await k.act("finanzas", I.applySupplierCreditAction, { creditBillId: s2.id, billId: o2.id, amount: "1000" }, { fails: /mismo proveedor/ });
  await k.act("finanzas", I.applySupplierCreditAction, { creditBillId: s2.id, billId: o1.id, amount: "90000" }, { fails: /supera el saldo a favor/ });
  await k.act("ajeno", I.applySupplierCreditAction, { creditBillId: s2.id, billId: o1.id, amount: "" }, { fails: /no encontrada/ });
  await k.act("finanzas", I.applySupplierCreditAction, { creditBillId: s2.id, billId: o1.id, amount: "" });
  k.check("applySupplierCreditAction", (await bill(o1.id)).status === "paid" && same((await bill(o1.id)).balance, 0) && same((await bill(s2.id)).balance, -35_680), `quedan ${(await bill(s2.id)).balance}`);
  await k.act("finanzas", I.reversePaymentAction, { paymentId: p2.id, reason: "Pago devuelto" }); k.check("reversePaymentAction", same((await bill(g2.id)).balance, 85_680) && (await bill(g2.id)).status === "posted", "no volvió el saldo");

  // ── Cartera y contabilidad dicen lo mismo ──
  await sync(k);
  const ab = await k.db.invoice.findMany({ where: { status: "issued", type: { in: ["OUT_INVOICE", "OUT_DEBIT"] } } }), vivo = r2(ab.reduce((s, i) => s + n(i.balance), 0)), age = await agingReport(k.sys, "customers");
  k.check("cartera", same(age.totals.total, vivo) && same(await saldo(k, "1305"), vivo), `facturas ${vivo}, vencimientos ${age.totals.total}, cuenta 1305 ${await saldo(k, "1305")}`);
  await cuadra(k, "facturacion");

  // Factura con retención del cliente y nota crédito total: al quitar la retención no puede volver a deber
  const v3 = await venta(k, k.customers[0].id, [{ amount: 1_000_000, rate: 19 }]);
  await k.act("finanzas", T.customerWithholdingAction, { invoiceId: v3.id, kind: "RTEFTE", base: "1000000", rate: "2.5" });
  await k.act("finanzas", I.creditNoteAction, { invoiceId: v3.id, correctionCode: "2", reason: "Anulada" });
  k.check("creditNoteAction", same((await inv(v3.id)).balance, 0) && same((await k.db.invoice.findFirstOrThrow({ where: { refundOfId: v3.id } })).total, 1_190_000), "nota total");
  const w3 = await k.db.withholding.findFirstOrThrow({ where: { sourceId: v3.id } });
  await k.act("finanzas", T.removeCustomerWithholdingAction, { id: w3.id, invoiceId: v3.id });
  k.check("removeCustomerWithholdingAction", same((await inv(v3.id)).balance, 0), `factura anulada con nota crédito total: al quitar la retención el cliente vuelve a deber ${(await inv(v3.id)).balance}`);
}
