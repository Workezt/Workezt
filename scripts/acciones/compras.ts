import { type Kit, load, pdf, plus } from "./kit";
import { fromPacks, packOf } from "@/lib/apps/units";
import { supplierPriceBook } from "@/lib/apps/supplier-prices";
import { at, cuadre, idOf, nuevo, num, paso, prod } from "./productos";

/** Compras: proveedores, requisiciones, órdenes, empaques, moneda extranjera, facturas y devoluciones al proveedor. */
export async function run(k: Kit) {
  const A = await load("app/(app)/purchasing/actions.ts"), O = await load("app/(app)/ops-actions.ts"), E = await load("app/(app)/entity-actions.ts"), I = await load("app/(app)/inventory/actions.ts"), R = await load("app/(app)/inventory/returns/actions.ts");
  const w = "bodega" as const, S = k.suppliers[0], uniq = String(Date.now()).slice(-6);
  const po = (id: string) => k.db.purchaseOrder.findUniqueOrThrow({ where: { id }, include: { lines: true } });
  const receipt = (id: string) => k.db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: id, status: { notIn: ["done", "canceled"] } }, include: { lines: true } });
  const line = (p: { id: string; name: string }, quantity: number, unitPrice: number, more: object = {}) => ({ productId: p.id, description: p.name, quantity, unitPrice, taxRate: 19, discountPct: 0, ...more });

  // ── Proveedores ──
  const sup = { personType: "JURIDICA", idType: "31", idNumber: "900123456", dv: "", legalName: "Insumos del Norte SAS", tradeName: "InsuNorte", vatRegime: "RESPONSABLE_IVA", responsibilities: ["R-99-PN"], cityName: "Bogotá", department: "Bogotá", address: "Cra 1", country: "CO", phone: "3001234567", email: "compras@insunorte.local", contactName: "Luz", contactEmail: "luz@insunorte.local", bankName: "Banco", bankAccountType: "AHORROS", bankAccountNumber: "123", notes: "Buen trato" };
  let r = await k.act(w, O.saveSupplier, sup);
  const s2 = await k.db.supplier.findUniqueOrThrow({ where: { id: idOf(r.redirect) } });
  k.check("saveSupplier", s2.name === "InsuNorte" && s2.taxId?.startsWith("900") && s2.contactName === "Luz" && s2.bankAccountNumber === "123", `ficha: ${s2.name} ${s2.taxId}`);
  await k.act(w, O.saveSupplier, sup, { fails: /NIT|ya/ });
  await k.act(w, O.saveSupplier, { ...sup, idNumber: "", legalName: "" }, { fails: /razón social/ });
  await k.act(w, O.saveSupplier, { ...sup, idNumber: "900765432", email: "malo" }, { fails: /correo/ });
  await k.act(w, O.saveSupplier, { ...sup, id: s2.id, contactName: "Marta", notes: undefined });
  const s3 = await k.db.supplier.findUniqueOrThrow({ where: { id: s2.id } });
  k.check("saveSupplier", s3.contactName === "Marta" && s3.notes === "Buen trato" && s3.bankAccountNumber === "123", "editar no borra lo que no vino");
  await k.act("ajeno", O.saveSupplier, { ...sup, id: s2.id }, { fails: /no encontrado/ });
  await k.act(w, O.setSupplierActive, { id: s2.id, active: "0" });
  k.check("setSupplierActive", !(await k.db.supplier.findUniqueOrThrow({ where: { id: s2.id } })).active, "archivado");
  const g = await nuevo(k, "COM-A", { stock: "10" }), tela = await nuevo(k, "COM-T", { unit: "M", purchaseUnit: "Rollo", purchaseFactor: "100", cost: "0" });
  const base = { supplierId: S.id, warehouseId: k.wh.id, expectedAt: plus(5), currency: "COP", exchangeRate: "", deliveryAddress: "Bodega", terms: "Contado", notes: "Urgente", paymentTermId: "" };
  await k.act(w, A.savePurchaseOrder, { ...base, supplierId: s2.id, lines: JSON.stringify([line(g, 1, 1)]) }, { fails: /archivado/ });
  await k.act("ajeno", O.setSupplierActive, { id: s2.id, active: "1" }, { fails: /no encontrad/i });
  await k.act(w, O.setSupplierActive, { id: s2.id, active: "1" });

  // ── Requisición → aprobación → orden ──
  const rq = { area: "Ventas", neededBy: plus(7), suggestedSupplier: S.name, warehouseId: k.wh.id, notes: "Para feria", lines: JSON.stringify([{ productId: g.id, description: g.name, quantity: 5, unitPrice: 9000 }, { productId: "", description: "Cinta", quantity: 2, unitPrice: 1000 }]) };
  r = await k.act("ventas", A.saveRequisition, rq);
  const req = idOf(r.redirect), rqs = () => k.db.requisition.findUniqueOrThrow({ where: { id: req }, include: { lines: true } });
  await k.act("ventas", A.saveRequisition, { ...rq, id: req, notes: "Para la feria" });
  k.check("saveRequisition", (await rqs()).lines.length === 2 && (await rqs()).notes === "Para la feria" && (await rqs()).status === "draft", "editar no duplica líneas");
  await k.act("ventas", A.saveRequisition, { ...rq, lines: "[]" }, { fails: /línea|artículo|producto/i });
  await k.act("ajeno", A.saveRequisition, { ...rq, id: req }, { fails: /no encontrad|ya no existe/i });
  await k.act(w, A.requisitionToRfq, { id: req, supplierId: S.id }, { fails: /aprobada/ });
  await paso(k, "ventas", "requisition", req, "submitted");
  await paso(k, "ventas", "requisition", req, "approved", { fails: /permiso/i });
  await k.act("ventas", A.saveRequisition, { ...rq, id: req }, { fails: /no se han enviado/ });
  await paso(k, "gerente", "requisition", req, "rejected");
  await paso(k, "ventas", "requisition", req, "draft");
  await paso(k, "ventas", "requisition", req, "submitted");
  await paso(k, "ajeno", "requisition", req, "approved", { fails: /./ });
  await paso(k, "gerente", "requisition", req, "approved");
  await k.act(w, A.requisitionToRfq, { id: req, supplierId: "" }, { fails: /./ });
  r = await k.act(w, A.requisitionToRfq, { id: req, supplierId: S.id });
  await k.act(w, A.requisitionToRfq, { id: req, supplierId: S.id }, { fails: /aprobada|activa/ });
  let o = await po(idOf(r.redirect));
  k.check("requisitionToRfq", o.requisitionId === req && o.lines.length === 2 && (await rqs()).status === "ordered", "orden con las líneas de la requisición");
  await k.act(w, A.poAction, { id: o.id, op: "cancel", reason: "" }, { fails: /por qué/ });
  await k.act(w, A.poAction, { id: o.id, op: "cancel", reason: "Otro proveedor" });
  k.check("poAction", (await po(o.id)).status === "canceled" && (await rqs()).status === "approved", "cancelar devuelve la requisición a aprobada");

  // ── Orden: recepción parcial, costo promedio, factura, cierre ──
  const lines = JSON.stringify([line(g, 10, 12000, { discountPct: 10 }), { productId: "", description: "Transporte", quantity: 1, unitPrice: 50000, taxRate: 19, discountPct: 0, isService: true }]);
  r = await k.act(w, A.savePurchaseOrder, { ...base, lines });
  const id = idOf(r.redirect);
  o = await po(id);
  k.check("savePurchaseOrder", num(o.subtotal) === 158_000 && num(o.total) === 188_020, `10 × 10.800 + 50.000 = 158.000 + IVA: ${num(o.subtotal)} / ${num(o.total)}`);
  await k.act(w, A.savePurchaseOrder, { ...base, id, lines, notes: "Editada" });
  k.check("savePurchaseOrder", (await po(id)).lines.length === 2 && (await po(id)).notes === "Editada", "editar no duplica líneas");
  await k.act(w, A.savePurchaseOrder, { ...base, supplierId: "", lines }, { fails: /proveedor/i });
  await k.act(w, A.savePurchaseOrder, { ...base, lines: JSON.stringify([line(g, 0, 1)]) }, { fails: /Cantidad/ });
  await k.act(w, A.savePurchaseOrder, { ...base, currency: "USD", lines }, { fails: /TRM/ });
  await k.act("ajeno", A.savePurchaseOrder, { ...base, id, lines }, { fails: /./ });
  await k.act(w, A.poAction, { id, op: "receipt" }, { fails: /confirmadas/ });
  await paso(k, w, "purchase_order", id, "sent");
  await paso(k, w, "purchase_order", id, "purchase");
  k.check("transitionAction", (await po(id)).status === "purchase" && num((await k.db.supplierPrice.findFirst({ where: { productId: g.id, supplierId: S.id } }))?.price) > 0, "confirmada; aprende el precio");
  await k.act(w, A.savePurchaseOrder, { ...base, id, lines }, { fails: /no se han confirmado/ });
  const t = await receipt(id);
  k.check("transitionAction", t.lines.length === 1 && num(t.lines[0].quantity) === 10, "la recepción trae solo la mercancía");
  await k.act(w, I.validateTransferAction, { id: t.id, [`done_${t.lines[0].id}`]: "6" });
  k.check("validateTransferAction", (await at(k, g.id)) === 16 && num((await prod(k, g.id)).cost) === 10_300, `costo promedio (10×10.000 + 6×10.800)/16 = 10.300: ${num((await prod(k, g.id)).cost)}`);
  const gl = (await po(id)).lines.find((l) => l.productId === g.id)!, sv = (await po(id)).lines.find((l) => !l.productId)!;
  k.check("recepción", num(gl.receivedQty) === 6 && (await po(id)).receiptStatus === "partial", "recibido parcial");
  await k.act(w, A.poAction, { id, op: "receipt" });
  k.check("poAction", (await k.db.transfer.count({ where: { sourceId: id, status: { notIn: ["done", "canceled"] } } })) === 1, "pedir la recepción otra vez no la duplica");
  const bill = { id, op: "bill", supplierRef: `FE-${uniq}`, supplierInvoiceDate: plus(0), lineId: [gl.id, sv.id], [`qty:${gl.id}`]: "6", [`price:${gl.id}`]: "10800", [`qty:${sv.id}`]: "1", [`price:${sv.id}`]: "50000" };
  await k.act("finanzas", A.poAction, { ...bill, supplierRef: "" }, { fails: /número de la factura/ });
  await k.act("finanzas", A.poAction, { ...bill, [`qty:${gl.id}`]: "9" }, { fails: /solo hay/ });
  await k.act("finanzas", A.poAction, { ...bill, supplierInvoiceDate: plus(3) }, { fails: /futura/ });
  await k.act(w, A.poAction, bill, { fails: /permiso/i });
  r = await k.act("finanzas", A.poAction, bill);
  const b = await k.db.bill.findUniqueOrThrow({ where: { id: idOf(r.redirect) } });
  k.check("poAction", num(b.subtotal) === 114_800 && num(b.total) === 136_612, `factura 6 × 10.800 + 50.000: ${num(b.subtotal)} / ${num(b.total)}`);
  await k.act("finanzas", A.poAction, { ...bill, supplierRef: `fe ${uniq}` }, { fails: /ya está registrada/ });

  // Notas, adjuntos en la orden
  const ent = { entityType: "purchase_order", entityId: id };
  await k.act(w, E.addNoteAction, { ...ent, content: "Llamar mañana", type: "NOTE" });
  k.check("addNoteAction", await k.db.activity.count({ where: { entityId: id, content: "Llamar mañana" } }), "nota en la línea de tiempo");
  await k.act(w, E.addNoteAction, { ...ent, content: " " }, { fails: /Escribe una nota/ });
  await k.act("ajeno", E.addNoteAction, { ...ent, content: "Intruso" }, { fails: /no encontrad/i });
  await k.act(w, E.addAttachmentAction, { ...ent, files: [pdf("cotizacion.pdf"), pdf("ficha.pdf")] });
  k.check("addAttachmentAction", (await k.db.fileObject.count({ where: { entityType: "att:purchase_order", entityId: id } })) === 2, "dos adjuntos");
  await k.act(w, E.addAttachmentAction, ent, { fails: /Selecciona al menos/ });
  await k.act("ajeno", E.addAttachmentAction, { ...ent, files: [pdf()] }, { fails: /no encontrad/i });

  // Devolución al proveedor con nota crédito
  const ret = { purchaseOrderId: id, billId: b.id, [`qty:${gl.id}`]: "2", warehouseId: k.wh.id, reason: "Defectuosos", resolution: "credit", token: `p1-${k.org.slug}` };
  await k.act(w, R.purchaseReturnAction, { ...ret, reason: "" }, { fails: /motivo/ });
  await k.act(w, R.purchaseReturnAction, { ...ret, [`qty:${gl.id}`]: "50" }, { fails: /solo se han recibido/ });
  await k.act("ajeno", R.purchaseReturnAction, ret, { fails: /./ });
  r = await k.act(w, R.purchaseReturnAction, ret);
  await k.act(w, R.purchaseReturnAction, ret, { fails: /ya quedó registrada/ });
  k.check("purchaseReturnAction", (await at(k, g.id)) === 14, "salen 2 de la bodega");
  const rid = idOf(r.redirect);
  await k.act("finanzas", R.returnCreditAction, { returnId: rid, supplierRef: "", billId: b.id }, { fails: /número/ });
  await k.act("finanzas", R.returnCreditAction, { returnId: rid, supplierRef: `NC-${uniq}`, creditDate: plus(0), billId: b.id });
  const refund = await k.db.bill.findFirst({ where: { refundOfId: b.id, type: "IN_REFUND" } });
  k.check("returnCreditAction", Math.abs(num(refund?.total)) === 25_704, `nota del proveedor 2 × 10.800 + IVA = 25.704: ${num(refund?.total)}`);
  // Devolución corta desde la orden y cierre por lo recibido
  await k.act(w, A.poAction, { id, op: "return", [`qty:${gl.id}`]: "1", reason: "" }, { fails: /motivo/ });
  await k.act(w, A.poAction, { id, op: "return", [`qty:${gl.id}`]: "1", reason: "Roto" });
  k.check("poAction", (await at(k, g.id)) === 13, "sale 1 más");
  await k.act(w, A.poAction, { id, op: "close", reason: "" }, { fails: /por qué/ });
  await k.act(w, A.poAction, { id, op: "close", reason: "No llega más" });
  k.check("poAction", (await po(id)).status === "received" && (await k.db.transfer.count({ where: { sourceId: id, status: { notIn: ["done", "canceled"] } } })) === 0, "cerrada sin recepciones abiertas");
  await k.act(w, A.poAction, { id, op: "close", reason: "Otra vez" }, { fails: /siguen abiertas/ });

  // ── Empaque: 2 rollos de 100 m a 450.000 ──
  const conv = fromPacks(packOf(tela)!, 2, 450_000);
  r = await k.act(w, A.savePurchaseOrder, { ...base, lines: JSON.stringify([line(tela, conv.quantity, conv.unitPrice)]) });
  const rolls = idOf(r.redirect);
  await paso(k, w, "purchase_order", rolls, "purchase");
  await k.act(w, I.validateTransferAction, { id: (await receipt(rolls)).id });
  k.check("empaque", (await at(k, tela.id)) === 200 && num((await prod(k, tela.id)).cost) === 4500 && (await po(rolls)).status === "received", "2 rollos entran como 200 m a 4.500");
  k.check("poAction", (await k.act(w, A.poAction, { id: rolls, op: "receipt" })).ok?.includes("No hay cantidades"), "sin pendientes por recibir");

  // ── Moneda extranjera: 10 USD con TRM 4.000 = 40.000 pesos ──
  const imp = await nuevo(k, "COM-USD", { cost: "0" });
  r = await k.act(w, A.savePurchaseOrder, { ...base, currency: "USD", exchangeRate: "4000", lines: JSON.stringify([line(imp, 5, 10)]) });
  const usd = idOf(r.redirect);
  await paso(k, w, "purchase_order", usd, "purchase");
  const ut = await receipt(usd);
  await k.act(w, I.validateTransferAction, { id: ut.id });
  const cost = num((await prod(k, imp.id)).cost), mvt = await k.db.stockMovement.findFirst({ where: { transferId: ut.id } });
  k.check("compra en dólares", cost === 40_000, `el costo del producto debía ser 40.000 pesos (10 USD × 4.000) y quedó en ${cost}`);
  k.check("compra en dólares", num(mvt?.unitCost) === 40_000, `el Kardex debía valorar la entrada a 40.000 y quedó en ${num(mvt?.unitCost)}`);
  const book = (await supplierPriceBook(await k.ctx(w)))[S.id]?.[imp.id];
  k.check("compra en dólares", !book || book.price === 40_000, `el precio aprendido para la próxima orden en pesos quedó en ${book?.price}`);
  const ul = (await po(usd)).lines[0];
  r = await k.act("finanzas", A.poAction, { id: usd, op: "bill", supplierRef: `USD-${uniq}`, lineId: [ul.id], [`qty:${ul.id}`]: "5" });
  k.check("poAction", num((await k.db.bill.findUniqueOrThrow({ where: { id: idOf(r.redirect) } })).subtotal) === 200_000, "la factura sí queda en pesos: 200.000");

  // 50.000 USD × 4.000 = 200 millones de pesos: supera de sobra el tope que exige aprobación de Gerencia
  const huge = idOf((await k.act(w, A.savePurchaseOrder, { ...base, currency: "USD", exchangeRate: "4000", lines: JSON.stringify([line(imp, 1000, 50)]) })).redirect);
  await paso(k, w, "purchase_order", huge, "purchase");
  k.check("aprobación en dólares", (await po(huge)).status === "to_approve", `una orden de 200 millones de pesos en dólares quedó «${(await po(huge)).status}» sin pasar por Gerencia`);
  await k.act(w, A.poAction, { id: huge, op: (await po(huge)).status === "to_approve" ? "cancel" : "close", reason: "Prueba" });

  // ── Devolución con reposición: la orden vuelve a esperar lo devuelto ──
  const rep = await nuevo(k, "COM-REP");
  const rp = idOf((await k.act(w, A.savePurchaseOrder, { ...base, lines: JSON.stringify([line(rep, 6, 5000)]) })).redirect);
  await paso(k, w, "purchase_order", rp, "purchase");
  await k.act(w, I.validateTransferAction, { id: (await receipt(rp)).id });
  const rl = (await po(rp)).lines[0];
  await k.act(w, R.purchaseReturnAction, { purchaseOrderId: rp, [`qty:${rl.id}`]: "2", warehouseId: k.wh.id, reason: "Cambio de talla", resolution: "replacement", token: `p2-${k.org.slug}` });
  k.check("purchaseReturnAction", (await po(rp)).status === "purchase", "la orden se reabre para recibir la reposición");
  await k.act(w, A.poAction, { id: rp, op: "receipt" });
  k.check("poAction", num((await receipt(rp)).lines[0].quantity) === 2 && (await at(k, rep.id)) === 4, "queda una recepción por las 2 que repone");
  await k.act(w, I.validateTransferAction, { id: (await receipt(rp)).id });
  k.check("purchaseReturnAction", (await at(k, rep.id)) === 6 && (await po(rp)).status === "received", "repuesto y orden recibida");

  // ── Aprobación por monto ──
  const big = async () => { const x = await k.act(w, A.savePurchaseOrder, { ...base, lines: JSON.stringify([line(g, 1000, 60000)]) }); const n = idOf(x.redirect); await paso(k, w, "purchase_order", n, "purchase"); return { id: n, ap: await k.db.approval.findFirstOrThrow({ where: { entityId: n, status: "PENDING" } }) }; };
  const one = await big();
  k.check("transitionAction", (await po(one.id)).status === "to_approve", "queda por aprobar");
  await k.act(w, E.decideApprovalAction, { approvalId: one.ap.id, decision: "approve" }, { fails: /./ });
  await k.act("ajeno", E.decideApprovalAction, { approvalId: one.ap.id, decision: "approve" }, { fails: /no encontrad|Recarga/i });
  await k.act("gerente", E.decideApprovalAction, { approvalId: one.ap.id, decision: "approve", comment: "De acuerdo" });
  k.check("decideApprovalAction", (await po(one.id)).status === "purchase" && num((await receipt(one.id)).lines[0].quantity) === 1000, "aprobada y con su recepción");
  await k.act("gerente", E.decideApprovalAction, { approvalId: one.ap.id, decision: "reject" }, { fails: /ya/ });
  await k.act(w, O.setSupplierActive, { id: S.id, active: "0" }, { fails: /compra.? abierta/ });
  await k.act(w, A.poAction, { id: one.id, op: "close", reason: "No se necesita" });
  k.check("poAction", (await po(one.id)).status === "canceled", "sin nada recibido se cancela");
  const two = await big();
  await k.act("gerente", E.decideApprovalAction, { approvalId: two.ap.id, decision: "reject", comment: "Muy caro" });
  k.check("decideApprovalAction", !["purchase", "to_approve"].includes((await po(two.id)).status) && !(await k.db.transfer.count({ where: { sourceId: two.id } })), `rechazada no genera recepción (${(await po(two.id)).status})`);
  await cuadre(k, "cuadre compras", [g.id, tela.id, imp.id, rep.id]);
}
