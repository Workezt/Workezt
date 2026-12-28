import { type Kit, load, plus } from "./kit";
import { createSalesOrder } from "@/lib/apps/sales-orders";
import { invoiceFromSalesOrder } from "@/lib/apps/invoicing";
import { at, cuadre, idOf, nuevo, num, prod } from "./productos";

/** Inventario: bodegas, traslados, lotes, conteos, reglas, entregas y devoluciones de clientes. */
export async function run(k: Kit) {
  const A = await load("app/(app)/inventory/actions.ts"), R = await load("app/(app)/inventory/returns/actions.ts"), O = await load("app/(app)/ops-actions.ts");
  const w = "bodega" as const;
  const tr = (id: string) => k.db.transfer.findUniqueOrThrow({ where: { id }, include: { lines: true } });
  const last = (productId: string, more: object = {}) => k.db.transfer.findFirstOrThrow({ where: { lines: { some: { productId } }, ...more }, orderBy: [{ createdAt: "desc" }, { number: "desc" }], include: { lines: true } });

  // ── Bodegas ──
  await k.act(w, A.saveWarehouse, { name: "Bodega sur", code: "SUR", kind: "STORE", address: "Calle 1", contact: "Ana", receivers: "1", receiverIds: [] });
  const sur = await k.db.warehouse.findFirstOrThrow({ where: { code: "SUR" } });
  k.check("saveWarehouse", sur.active && sur.stockLocationId && sur.address === "Calle 1" && (await k.db.operationType.count({ where: { warehouseId: sur.id } })) >= 3, "bodega lista con su ubicación y operaciones");
  await k.act(w, A.saveWarehouse, { name: "Otra", code: "sur" }, { fails: /Ya existe el almacén/ });
  await k.act(w, A.saveWarehouse, { name: "", code: "X" }, { fails: /nombre es obligatorio/ });
  await k.act(w, A.saveWarehouse, { name: "Larga", code: "ABCDEFGH" }, { fails: /máximo 6/ });
  await k.act("lector", A.saveWarehouse, { name: "Otra", code: "ZZ" }, { fails: /permiso/i });
  await k.act(w, A.saveWarehouse, { name: "Averías", code: "AVE", kind: "QUARANTINE" });
  const ave = await k.db.warehouse.findFirstOrThrow({ where: { code: "AVE" } });
  const upd = { id: sur.id, op: "update", name: "Bodega del sur", kind: "STORE", address: "Calle 2", contact: "", receivers: "1", receiverIds: [k.users.produccion.id] };
  await k.act(w, A.warehouseAction, upd, { fails: /quién recibe/ });
  await k.act("admin", A.warehouseAction, { id: sur.id, op: "update", name: "Bodega del sur", kind: "STORE", address: "Calle 2", contact: "", receivers: "1", receiverIds: [k.users.produccion.id] });
  const sur2 = await k.db.warehouse.findUniqueOrThrow({ where: { id: sur.id } });
  k.check("warehouseAction", sur2.name === "Bodega del sur" && sur2.address === "Calle 2" && sur2.code === "SUR" && sur2.receiverIds[0] === k.users.produccion.id, "datos editados");
  await k.act("ajeno", A.warehouseAction, { id: sur.id, op: "archive" }, { fails: /no encontrad/i });

  // ── Entradas, salidas, ajustes ──
  const p = await nuevo(k, "INV-A", { stock: "100" }), q = await nuevo(k, "INV-M", { stock: "10.5", unit: "M" });
  const io = { productId: p.id, warehouseId: k.wh.id, quantity: "20", reason: "Compra menor", note: "caja" };
  await k.act(w, A.inOutAction, { ...io, direction: "in" });
  await k.act(w, A.inOutAction, { ...io, direction: "out", quantity: "5" });
  k.check("inOutAction", (await at(k, p.id)) === 115, `100 + 20 − 5 = 115 y hay ${await at(k, p.id)}`);
  await k.act(w, A.inOutAction, { ...io, productId: q.id, direction: "in", quantity: "1,25" });
  k.check("inOutAction", (await at(k, q.id)) === 11.75, "coma decimal en metros");
  await k.act(w, A.inOutAction, { ...io, direction: "in", quantity: "1,5" }, { fails: /entera/ });
  await k.act(w, A.inOutAction, { ...io, direction: "out", quantity: "9999" }, { fails: /insuficiente/ });
  await k.act(w, A.inOutAction, { ...io, direction: "in", quantity: "" }, { fails: /./ });
  await k.act("ajeno", A.inOutAction, { ...io, direction: "in" }, { fails: /./ });
  await k.act(w, A.adjustAction, { productId: p.id, locationId: k.wh.stockLocationId, quantity: "110", reason: "Rotura" });
  k.check("adjustAction", (await at(k, p.id)) === 110 && num((await prod(k, p.id)).stock) === 110, "ajuste a 110");
  await k.act(w, A.adjustAction, { productId: p.id, locationId: k.wh.stockLocationId, quantity: "110" });
  await k.act(w, A.adjustAction, { productId: p.id, locationId: k.wh.stockLocationId, quantity: "-1" }, { fails: /./ });
  await k.act("ajeno", A.adjustAction, { productId: p.id, locationId: k.wh.stockLocationId, quantity: "0" }, { fails: /./ });
  k.check("adjustAction", (await at(k, p.id)) === 110, "los rechazos no mueven existencia");

  // ── Traslados ──
  const mv = { productId: p.id, fromWarehouseId: k.wh.id, toWarehouseId: k.wh2.id, quantity: "10" };
  await k.act(w, A.quickTransferAction, { ...mv, how: "now" });
  k.check("quickTransferAction", (await at(k, p.id)) === 100 && (await at(k, p.id, k.wh2)) === 10, "traslado inmediato");
  const done = await last(p.id);
  await k.act(w, A.transferAction, { id: done.id, op: "reverse" });
  k.check("transferAction", (await at(k, p.id)) === 110 && (await at(k, p.id, k.wh2)) === 0, "deshacer devuelve");
  await k.act(w, A.transferAction, { id: done.id, op: "reverse" }, { fails: /ya se deshizo/ });
  await k.act(w, A.quickTransferAction, { ...mv, toWarehouseId: k.wh.id }, { fails: /distintos/ });
  await k.act(w, A.quickTransferAction, { ...mv, quantity: "0" }, { fails: /mayor que cero/ });
  await k.act(w, A.quickTransferAction, { ...mv, quantity: "5000" }, { fails: /insuficiente/ });
  await k.act("ajeno", A.quickTransferAction, mv, { fails: /no encontrad/i });
  // En camino: llega una parte, el resto vuelve; otro se pierde
  await k.act(w, A.quickTransferAction, { ...mv, how: "transit" });
  let arr = await last(p.id, { sourceType: "transit" });
  k.check("quickTransferAction", (await at(k, p.id)) === 100 && (await at(k, p.id, k.wh2)) === 0 && num((await prod(k, p.id)).stock) === 100, `en camino: total ${num((await prod(k, p.id)).stock)}`);
  await k.act(w, A.transferAction, { id: arr.id, op: "cancel" }, { fails: /ya salió/ });
  const part = await k.act(w, A.validateTransferAction, { id: arr.id, [`done_${arr.lines[0].id}`]: "6" });
  k.check("validateTransferAction", part.redirect && (await at(k, p.id, k.wh2)) === 6, "llegan 6 y queda pendiente el resto");
  const rest = await tr(idOf(part.redirect));
  await k.act(w, A.transferAction, { id: rest.id, op: "return", note: "Sobró" });
  k.check("transferAction", (await at(k, p.id)) === 104, "lo que no llegó vuelve al origen");
  await k.act(w, A.transferAction, { id: rest.id, op: "return" }, { fails: /en camino/ });
  await k.act(w, A.quickTransferAction, { ...mv, quantity: "4", how: "transit" });
  arr = await last(p.id, { sourceType: "transit", status: { notIn: ["done", "canceled"] } });
  await k.act(w, A.transferAction, { id: arr.id, op: "lost", note: "Robo" });
  k.check("transferAction", (await at(k, p.id)) === 100 && num((await prod(k, p.id)).stock) === 106, "lo perdido se da de baja");
  // Bodega con responsable: solo quien recibe confirma la llegada
  await k.act(w, A.quickTransferAction, { ...mv, toWarehouseId: sur.id, quantity: "5", how: "transit" });
  arr = await last(p.id, { sourceType: "transit", status: { notIn: ["done", "canceled"] } });
  await k.act(w, A.validateTransferAction, { id: arr.id }, { fails: /puede recibir/ });
  await k.act("produccion", A.validateTransferAction, { id: arr.id });
  k.check("validateTransferAction", (await at(k, p.id, sur)) === 5, "recibe quien corresponde");
  await k.act(w, A.adjustAction, { productId: p.id, locationId: sur.stockLocationId, quantity: "1" }, { fails: /puede ajustar/ });
  await k.act(w, A.warehouseAction, { id: sur.id, op: "archive" }, { fails: /tiene existencias/ });

  // Formulario grande, pendiente y programado
  const many = { mode: "warehouses", fromWarehouseId: k.wh.id, toWarehouseId: k.wh2.id, how: "pending", scheduledAt: plus(3), origin: "Reposición", lines: JSON.stringify([{ productId: p.id, quantity: 7 }, { productId: q.id, quantity: 1.5 }]) };
  let r = await k.act(w, A.saveTransfer, many);
  let t = await tr(idOf(r.redirect));
  k.check("saveTransfer", t.lines.length === 2 && t.status !== "done" && t.scheduledAt.toISOString().slice(0, 10) === plus(3) && (await at(k, p.id)) === 95, "queda pendiente sin mover");
  await k.act(w, A.transferAction, { id: t.id, op: "check" });
  await k.act("ajeno", A.validateTransferAction, { id: t.id }, { fails: /no encontrad/i });
  await k.act(w, A.validateTransferAction, { id: t.id, ...Object.fromEntries(t.lines.map((l) => [`done_${l.id}`, "0"])) }, { fails: /al menos una cantidad/ });
  await k.act(w, A.validateTransferAction, { id: t.id, op: "dispatch" });
  k.check("validateTransferAction", (await at(k, p.id)) === 88 && (await at(k, q.id)) === 10.25, "despachado en camino");
  arr = await last(p.id, { sourceType: "transit", status: { notIn: ["done", "canceled"] } });
  await k.act(w, A.validateTransferAction, { id: arr.id });
  k.check("validateTransferAction", (await at(k, p.id, k.wh2)) === 13 && (await at(k, q.id, k.wh2)) === 1.5, "llegada completa");
  await k.act(w, A.validateTransferAction, { id: arr.id }, { fails: /ya fue validada/ });
  r = await k.act(w, A.saveTransfer, many);
  t = await tr(idOf(r.redirect));
  await k.act(w, A.transferAction, { id: t.id, op: "cancel" });
  await k.act(w, A.transferAction, { id: t.id, op: "cancel" }, { fails: /ya estaba cancelada/ });
  await k.act(w, A.validateTransferAction, { id: t.id }, { fails: /cancelada/ });
  await k.act(w, A.saveTransfer, { ...many, lines: "[]" }, { fails: /al menos un producto/ });

  // ── Lotes: recepción con lote y vencimiento, salida del que vence primero ──
  const lot = await nuevo(k, "INV-L", { tracking: "lot", requiresLotExpiry: true });
  const rec = await k.db.operationType.findFirstOrThrow({ where: { warehouseId: k.wh.id, kind: "RECEIPT" } });
  const adv = { mode: "advanced", operationTypeId: rec.id, partnerName: "Proveedor suelto", origin: "Compra", lines: JSON.stringify([{ productId: lot.id, quantity: 8 }]) };
  t = await tr(idOf((await k.act(w, A.saveTransfer, adv)).redirect));
  await k.act(w, A.validateTransferAction, { id: t.id }, { fails: /lote|vencimiento/i });
  await k.act(w, A.validateTransferAction, { id: t.id, [`lots_${t.lines[0].id}`]: "L1:5, L2:2", [`lotexp_${t.lines[0].id}`]: plus(60) }, { fails: /lote|suman/i });
  await k.act(w, A.validateTransferAction, { id: t.id, [`lots_${t.lines[0].id}`]: "L1:5, L2:3", [`lotexp_${t.lines[0].id}`]: plus(60) });
  const l1 = await k.db.stockLot.findFirstOrThrow({ where: { productId: lot.id, name: "L1" } }), l2 = await k.db.stockLot.findFirstOrThrow({ where: { productId: lot.id, name: "L2" } });
  k.check("validateTransferAction", l1.expiresAt?.toISOString().slice(0, 10) === plus(60) && (await at(k, lot.id)) === 8, "dos lotes con vencimiento");
  await k.act(w, A.saveLot, { id: l2.id, expiresAt: plus(10), notes: "Vence antes" });
  k.check("saveLot", (await k.db.stockLot.findUniqueOrThrow({ where: { id: l2.id } })).notes === "Vence antes", "nota del lote");
  await k.act(w, A.saveLot, { id: l2.id, expiresAt: "mañana" }, { fails: /Fecha/ });
  await k.act("ajeno", A.saveLot, { id: l2.id, notes: "x" }, { fails: /no encontrado/ });
  const lotAt = async (id: string) => num((await k.db.lotQuant.findFirst({ where: { lotId: id, locationId: k.wh.stockLocationId! } }))?.quantity);
  await k.act(w, A.inOutAction, { productId: lot.id, warehouseId: k.wh.id, direction: "out", quantity: "2", reason: "Muestra" });
  k.check("inOutAction", (await lotAt(l2.id)) === 1 && (await lotAt(l1.id)) === 5, "sale primero el lote que vence antes");

  // ── Conteo físico ──
  const cnt = { warehouseId: k.wh.id, [`count:${p.id}`]: "90", [`system:${p.id}`]: String(await at(k, p.id)), [`count:${q.id}`]: "10,25", [`system:${q.id}`]: "10.25", note: "Diciembre" };
  await k.act(w, A.applyCountAction, cnt);
  k.check("applyCountAction", (await at(k, p.id)) === 90 && (await at(k, q.id)) === 10.25, "ajusta solo lo distinto");
  await k.act(w, A.applyCountAction, cnt, { fails: /Hubo movimientos/ });
  await k.act(w, A.applyCountAction, { warehouseId: k.wh.id }, { fails: /al menos una/ });
  await k.act(w, A.applyCountAction, { warehouseId: k.wh.id, [`count:${p.id}`]: "-3" }, { fails: /negativas/ });
  await k.act("ajeno", A.applyCountAction, cnt, { fails: /Elige el almacén/ });

  // ── Reabastecimiento ──
  const rule = { productId: p.id, locationId: k.wh2.stockLocationId, minQty: "20", maxQty: "50", multiple: "5", trigger: "MANUAL", action: "TRANSFER", sourceLocationId: k.wh.stockLocationId, priority: "2" };
  await k.act(w, A.saveRule, rule);
  await k.act(w, A.saveRule, { ...rule, maxQty: "40" });
  const ru = await k.db.reorderRule.findFirstOrThrow({ where: { productId: p.id } });
  k.check("saveRule", (await k.db.reorderRule.count({ where: { productId: p.id } })) === 1 && num(ru.maxQty) === 40, "se actualiza la misma regla");
  await k.act(w, A.saveRule, { ...rule, maxQty: "1" }, { fails: /máximo/ });
  await k.act(w, A.saveRule, { ...rule, sourceLocationId: "" }, { fails: /origen/ });
  await k.act(w, A.saveRule, { ...rule, sourceLocationId: rule.locationId }, { fails: /iguales/ });
  await k.act("ajeno", A.saveRule, rule, { fails: /almacenes activos|no encontrad/i });
  await k.act(w, A.runRules, { ruleId: [ru.id] });
  t = await last(p.id, { sourceType: "replenishment" });
  k.check("runRules", num(t.lines[0].quantity) === 30, `de 13 hasta 40 en múltiplos de 5 = 30 y pidió ${num(t.lines[0].quantity)}`);
  await k.act(w, A.runRules, { ruleId: [ru.id] });
  k.check("runRules", (await k.db.transfer.count({ where: { sourceType: "replenishment", sourceId: ru.id } })) === 1, "repetir no pide otra vez");
  await k.act(w, A.validateTransferAction, { id: t.id });
  k.check("validateTransferAction", (await at(k, p.id, k.wh2)) === 43, "reabastecido");
  await k.act(w, A.saveRule, { productId: q.id, locationId: k.wh.stockLocationId, minQty: "50", maxQty: "100", multiple: "1", trigger: "AUTO", action: "BUY", supplierId: k.suppliers[1].id });
  const buy = await k.db.reorderRule.findFirstOrThrow({ where: { productId: q.id } });
  await k.act(w, A.runRules, { ruleId: [buy.id] });
  const rfq = await k.db.purchaseOrderLine.findFirst({ where: { productId: q.id }, include: { order: true } });
  k.check("runRules", rfq?.order.supplierId === k.suppliers[1].id && num(rfq?.quantity) === 90, `compra sugerida ${num(rfq?.quantity)} (100 − 10,25 en múltiplos de 1 = 90)`);
  await k.act("ajeno", A.deleteRule, { id: ru.id }, { plain: true, open: true });
  k.check("deleteRule", await k.db.reorderRule.count({ where: { id: ru.id } }), "otra empresa no borra la regla");
  for (const x of [ru, buy]) await k.act(w, A.deleteRule, { id: x.id }, { plain: true });
  k.check("deleteRule", !(await k.db.reorderRule.count({ where: { id: { in: [ru.id, buy.id] } } })), "reglas borradas");

  // ── Principal, archivar y restaurar ──
  await k.act(w, A.warehouseAction, { id: ave.id, op: "main" }, { fails: /averías/ });
  await k.act(w, A.warehouseAction, { id: k.wh2.id, op: "main" });
  await k.act(w, A.warehouseAction, { id: k.wh.id, op: "main" });
  const { defaultWarehouse } = await import("@/lib/apps/stock");
  k.check("warehouseAction", (await defaultWarehouse(k.sys)).id === k.wh.id, "vuelve a ser la principal");
  await k.act("produccion", A.quickTransferAction, { productId: p.id, fromWarehouseId: sur.id, toWarehouseId: k.wh.id, quantity: "5", how: "now" });
  await k.act(w, A.warehouseAction, { id: sur.id, op: "archive" });
  await k.act(w, A.quickTransferAction, { ...mv, toWarehouseId: sur.id }, { fails: /activos/ });
  await k.act(w, A.warehouseAction, { id: sur.id, op: "restore" });
  k.check("warehouseAction", (await k.db.warehouse.findUniqueOrThrow({ where: { id: sur.id } })).active, "restaurada");

  // ── Pedido: reserva, entrega parcial, comprobante, factura y devolución ──
  const ventas = await k.ctx("ventas"), fin = await k.ctx("finanzas");
  const libre = await at(k, p.id);
  const so = await k.run("ventas", () => createSalesOrder(ventas, { customerId: k.customers[0].id, warehouseId: k.wh.id, lines: [{ productId: p.id, description: p.name, quantity: 10, unitPrice: 20000 }, { productId: lot.id, description: lot.name, quantity: 3, unitPrice: 20000 }] }));
  const { reservedQty } = await import("@/lib/apps/stock");
  k.check("reservas", (await reservedQty(k.sys, [p.id], k.wh.stockLocationId!)).get(p.id) === 10, "el pedido aparta 10");
  await k.act(w, A.quickTransferAction, { ...mv, quantity: String(libre - 5), how: "now" }, { fails: /apartadas/ });
  await k.act(w, A.quickTransferAction, { ...mv, quantity: String(libre - 5), how: "now", force: "1" });
  k.check("quickTransferAction", (await at(k, p.id)) === 5, "«usar lo apartado» lo mueve");
  await k.act(w, A.quickTransferAction, { productId: p.id, fromWarehouseId: k.wh2.id, toWarehouseId: k.wh.id, quantity: String(libre - 5), how: "now" });
  let d = await last(p.id, { sourceType: "sales_order", sourceId: so.id });
  const sig = `data:image/png;base64,${"A".repeat(3000)}`, proof = { transferId: d.id, receivedByName: "Carlos Recibe", receivedByDocument: "123", signature: sig, notes: "Ok" };
  await k.act(w, A.saveDeliveryProof, proof, { fails: /Valida primero/ });
  const lp = d.lines.find((l) => l.productId === p.id)!, ll = d.lines.find((l) => l.productId === lot.id)!;
  await k.act(w, A.validateTransferAction, { id: d.id, mode: "scan", [`done_${lp.id}`]: "4", [`done_${ll.id}`]: "3" }, { fails: /escaneo/ });
  r = await k.act(w, A.validateTransferAction, { id: d.id, [`done_${lp.id}`]: "4", [`done_${ll.id}`]: "3", [`lots_${ll.id}`]: "L1:3" });
  k.check("validateTransferAction", (await at(k, p.id)) === libre - 4 && (await lotAt(l1.id)) === 2, "entrega parcial con lote elegido");
  await k.act(w, A.saveDeliveryProof, { ...proof, receivedByName: "" }, { fails: /quien recibe/ });
  await k.act(w, A.saveDeliveryProof, { ...proof, signature: "" }, { fails: /firma/ });
  await k.act("ajeno", A.saveDeliveryProof, proof, { fails: /no encontrad/i });
  await k.act(w, A.saveDeliveryProof, proof);
  k.check("saveDeliveryProof", (await k.db.deliveryProof.findUnique({ where: { transferId: d.id } }))?.receivedByName === "Carlos Recibe", "comprobante guardado");
  await k.act(w, A.saveDeliveryProof, proof, { fails: /ya tiene comprobante/ });
  d = await tr(idOf(r.redirect));
  await k.act(w, A.validateTransferAction, { id: d.id, mode: "scan", [`done_${d.lines[0].id}`]: "6" });
  const inv = await k.run("finanzas", () => invoiceFromSalesOrder(fin, so.id));
  // Pago simple desde la factura
  await k.act("finanzas", O.savePayment, { invoiceId: inv.id, amount: "50000" });
  k.check("savePayment", num((await k.db.invoice.findUniqueOrThrow({ where: { id: inv.id } })).balance) === num(inv.total) - 50_000, "el saldo baja 50.000");
  await k.act("finanzas", O.savePayment, { invoiceId: inv.id, amount: "0" }, { fails: /./ });
  await k.act("ajeno", O.savePayment, { invoiceId: inv.id, amount: "1" }, { fails: /no encontrad/i });

  const sol = await k.db.salesOrderLine.findMany({ where: { salesOrderId: so.id } }), sp = sol.find((l) => l.productId === p.id)!, sl = sol.find((l) => l.productId === lot.id)!;
  const back = { salesOrderId: so.id, invoiceId: inv.id, [`qty:${sp.id}`]: "2", [`qty:${sl.id}`]: "1", [`lots:${sl.id}`]: "L1:1", warehouseId: k.wh.id, condition: "good", reason: "No le sirvió", creditNote: true, token: `t1-${k.org.slug}` };
  const before = await at(k, p.id);
  await k.act(w, R.customerReturnAction, { ...back, reason: "" }, { fails: /motivo/ });
  await k.act(w, R.customerReturnAction, { ...back, [`qty:${sp.id}`]: "99" }, { fails: /quedan/ });
  await k.act(w, R.customerReturnAction, { ...back, [`lots:${sl.id}`]: "L9:1" }, { fails: /L9/ });
  await k.act("ajeno", R.customerReturnAction, back, { fails: /no encontrad/i });
  r = await k.act(w, R.customerReturnAction, back);
  await k.act(w, R.customerReturnAction, back, { fails: /ya quedó registrada/ });
  const dev = await k.db.stockReturn.findUniqueOrThrow({ where: { id: idOf(r.redirect) } });
  k.check("customerReturnAction", (await at(k, p.id)) === before + 2 && (await lotAt(l1.id)) === 3 && dev.condition === "good", "lo devuelto entra a la bodega con su lote");
  k.check("customerReturnAction", dev.creditStatus !== "done", `quien no factura deja la nota pendiente (${dev.creditStatus})`);
  await k.act("finanzas", R.returnCreditAction, { returnId: dev.id });
  const note = await k.db.invoice.findMany({ where: { refundOfId: inv.id, type: "OUT_REFUND" } });
  k.check("returnCreditAction", note.length === 1 && Math.abs(num(note[0].total)) === 71_400, `nota crédito de 3 × 20.000 + IVA = 71.400: ${note.map((n) => num(n.total))}`);
  await k.act("finanzas", R.returnCreditAction, { returnId: dev.id });
  k.check("returnCreditAction", (await k.db.invoice.count({ where: { refundOfId: inv.id, type: "OUT_REFUND" } })) === 1, "repetir no emite otra nota");
  await k.act("ajeno", R.returnCreditAction, { returnId: dev.id }, { fails: /no encontrada/ });
  // Dañado: va a averías, con no conformidad y nota crédito de una vez (el dueño factura)
  r = await k.act("dueno", R.customerReturnAction, { salesOrderId: so.id, invoiceId: inv.id, [`qty:${sp.id}`]: "1", condition: "damaged", reason: "Llegó roto", creditNote: true, nonconformity: true, token: `t2-${k.org.slug}` });
  const bad = await k.db.stockReturn.findUniqueOrThrow({ where: { id: idOf(r.redirect) } });
  k.check("customerReturnAction", bad.nonconformityId && bad.creditNoteIds.length === 1 && (await at(k, p.id, ave)) === 1, "dañado en averías, con no conformidad y nota crédito");

  // ── No conformidad rápida ──
  await k.act("calidad", O.saveNonconformity, { title: "Lote con manchas", description: "Revisar", productId: lot.id, supplierId: k.suppliers[0].id, severity: "HIGH" });
  const nc = await k.db.nonconformity.findFirst({ where: { title: "Lote con manchas" } });
  k.check("saveNonconformity", nc?.productId === lot.id && nc.severity === "HIGH", "queda con producto y gravedad");
  await k.act("calidad", O.saveNonconformity, { title: "" }, { fails: /./ });
  await k.act("ajeno", O.saveNonconformity, { title: "Cruzada", productId: lot.id }, { fails: /./ });
  // ── Combo que se arma al vender: aparta y entrega sus componentes ──
  const Pr = await load("app/(app)/products/actions.ts");
  const c1 = await nuevo(k, "INV-C1", { stock: "20" }), c2 = await nuevo(k, "INV-C2", { stock: "30", unit: "M" }), combo = await nuevo(k, "INV-COMBO", { kind: "COMBO" });
  await k.act(w, Pr.addComboItemAction, { comboId: combo.id, component: "INV-C1", quantity: "2" });
  await k.act(w, Pr.addComboItemAction, { comboId: combo.id, component: "INV-C2", quantity: "1.5" });
  const cs = await k.run("ventas", () => createSalesOrder(ventas, { customerId: k.customers[0].id, warehouseId: k.wh.id, lines: [{ productId: combo.id, description: combo.name, quantity: 4, unitPrice: 20000 }] }));
  const held = await reservedQty(k.sys, [c1.id, c2.id], k.wh.stockLocationId!);
  k.check("combo", held.get(c1.id) === 8 && held.get(c2.id) === 6, `4 combos apartan 8 y 6: ${held.get(c1.id)} y ${held.get(c2.id)}`);
  await k.act(w, A.validateTransferAction, { id: (await last(c1.id, { sourceId: cs.id })).id });
  const cl = await k.db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: cs.id } });
  k.check("combo", (await at(k, c1.id)) === 12 && (await at(k, c2.id)) === 24 && num(cl.deliveredQty) === 4, `entrega 4 combos: quedan ${await at(k, c1.id)} y ${await at(k, c2.id)}, entregado ${num(cl.deliveredQty)}`);

  // ── Series: una por unidad, no se repiten ──
  const ser = await nuevo(k, "INV-S", { tracking: "serial" });
  const recv = async (n: number) => tr(idOf((await k.act(w, A.saveTransfer, { ...adv, lines: JSON.stringify([{ productId: ser.id, quantity: n }]) })).redirect));
  t = await recv(2);
  await k.act(w, A.validateTransferAction, { id: t.id, [`lots_${t.lines[0].id}`]: "S-1" }, { fails: /seri|suman/i });
  await k.act(w, A.validateTransferAction, { id: t.id, [`lots_${t.lines[0].id}`]: "S-1\nS-2" });
  k.check("series", (await k.db.lotQuant.count({ where: { productId: ser.id, quantity: 1 } })) === 2, "dos series de una unidad");
  t = await recv(1);
  await k.act(w, A.validateTransferAction, { id: t.id, [`lots_${t.lines[0].id}`]: "s-1" }, { fails: /ya está en inventario/ });
  await k.act(w, A.transferAction, { id: t.id, op: "cancel" });

  // ── Regla que fabrica ──
  const M = await load("app/(app)/manufacturing/actions.ts"), made = await nuevo(k, "INV-F", { cost: "0" });
  await k.act("produccion", M.saveBom, { productId: made.id, type: "NORMAL", quantity: "1", lines: JSON.stringify([{ productId: c1.id, quantity: 1 }]) });
  await k.act(w, A.saveRule, { productId: made.id, locationId: k.wh.stockLocationId, minQty: "2", maxQty: "6", multiple: "1", trigger: "AUTO", action: "MANUFACTURE" });
  const mr = await k.db.reorderRule.findFirstOrThrow({ where: { productId: made.id } });
  await k.act(w, A.runRules, { ruleId: [mr.id] });
  await k.act(w, A.runRules, { ruleId: [mr.id] });
  const mos = await k.db.productionOrder.findMany({ where: { productId: made.id } });
  k.check("runRules", mos.length === 1 && num(mos[0].quantity) === 6, `una orden de producción por 6 (${mos.map((x) => num(x.quantity))})`);
  await cuadre(k, "cuadre inventario", [p.id, q.id, lot.id, c1.id, c2.id, ser.id]);
}
