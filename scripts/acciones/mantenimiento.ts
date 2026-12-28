import { type Kit, load, plus } from "./kit";
import { at, cuadre, idOf, num } from "./productos";

/** Mantenimiento: equipos, órdenes, repuestos, cotizaciones e informe. */
export async function run(k: Kit) {
  const A = await load("app/(app)/maintenance/actions.ts"), Rep = await load("app/(app)/ops-report-actions.ts"), w = "produccion" as const, db = k.db;
  const eqf = { name: "Compresor", code: "EQ-1", type: "MACHINE", location: "Planta", workCenterId: "", moldId: "", brand: "Atlas", model: "GA", serial: "S1", supplierId: k.suppliers[0].id, purchaseDate: plus(-400), purchaseCost: "5000000", warrantyEnd: plus(100), criticality: "HIGH", meterUnit: "horas", meterReading: "1200", notes: "Revisar" };
  const eq = await db.equipment.findUniqueOrThrow({ where: { id: idOf((await k.act(w, A.saveEquipment, eqf)).redirect) } });
  k.check("saveEquipment", eq.status === "OPERATIVE" && eq.criticality === "HIGH" && num(eq.purchaseCost) === 5_000_000 && num(eq.meterReading) === 1200, "ficha completa");
  await k.act(w, A.saveEquipment, eqf, { fails: /Ya existe un equipo/ });
  await k.act(w, A.saveEquipment, { ...eqf, code: "", name: "" }, { fails: /obligatorios/ });
  await k.act(w, A.saveEquipment, { ...eqf, code: "EQ-2", warrantyEnd: plus(-500) }, { fails: /garantía/ });
  await k.act(w, A.saveEquipment, { ...eqf, id: eq.id, name: "Compresor 2" });
  k.check("saveEquipment", (await db.equipment.findUniqueOrThrow({ where: { id: eq.id } })).name === "Compresor 2" && (await db.equipment.count({ where: { code: "EQ-1" } })) === 1, "editado");
  await k.act("ajeno", A.saveEquipment, { ...eqf, id: eq.id }, { fails: /no encontrad/i });
  const status = async () => (await db.equipment.findUniqueOrThrow({ where: { id: eq.id } })).status;
  await k.act(w, A.equipmentStatus, { id: eq.id, status: "DOWN" });
  k.check("equipmentStatus", (await status()) === "DOWN", "fuera de servicio");
  await k.act(w, A.equipmentStatus, { id: eq.id, status: "OPERATIVE" });
  await k.act(w, A.equipmentStatus, { id: eq.id, status: "ROTO" }, { fails: /./ });
  await k.act("ajeno", A.equipmentStatus, { id: eq.id, status: "DOWN" }, { fails: /no encontrad/i });

  // ── Repuestos ──
  await k.act(w, A.savePart, { name: "Filtro de aire", code: "rep-1", category: "Repuesto", stock: "10", minStock: "2", unit: "UND" });
  const part = await db.product.findFirstOrThrow({ where: { sku: "REP-1" } });
  k.check("savePart", (await at(k, part.id)) === 10 && !part.canBeSold && num(part.minStock) === 2, "repuesto con existencia");
  await k.act(w, A.savePart, { name: "Otro", code: "REP-1", category: "Repuesto" }, { fails: /Ya existe/ });
  await k.act(w, A.savePart, { name: "Otro", code: "REP-2", category: "Repuesto", stock: "1.5" }, { fails: /enteras/ });
  await k.act(w, A.partMove, { productId: part.id, dir: "in", quantity: "5", note: "Compra" });
  await k.act(w, A.partMove, { productId: part.id, dir: "out", quantity: "3" });
  k.check("partMove", (await at(k, part.id)) === 12, "10 + 5 − 3 = 12");
  await k.act(w, A.partMove, { productId: part.id, dir: "out", quantity: "99" }, { fails: /existencias suficientes/ });
  await k.act(w, A.partMove, { productId: k.goods[0].id, dir: "in", quantity: "1" }, { fails: /no es un repuesto/ });
  await k.act("ajeno", A.partMove, { productId: part.id, dir: "in", quantity: "1" }, { fails: /no encontrad/i });

  // ── Correctiva completa ──
  const od = { equipmentId: eq.id, type: "CORRECTIVE", priority: "HIGH", description: "No arranca", assignedToId: k.users.raso.id, scheduledAt: plus(0), repeatDays: "" };
  const id = idOf((await k.act(w, A.saveOrder, od)).redirect), ord = (x = id) => db.maintenanceOrder.findUniqueOrThrow({ where: { id: x } });
  k.check("saveOrder", (await status()) === "DOWN" && (await ord()).status === "PENDING" && (await db.notification.count({ where: { userId: k.users.raso.id, title: { contains: "Mantenimiento asignado" } } })) >= 1, "falla detiene el equipo y avisa al asignado");
  await k.act(w, A.saveOrder, { ...od, description: "" }, { fails: /Describe/ });
  await k.act(w, A.saveOrder, { ...od, type: "PREVENTIVE", repeatDays: "0" }, { fails: /repetición/ });
  await k.act("ajeno", A.saveOrder, od, { fails: /no encontrad/i });
  await k.act(w, A.planOrder, { id, assignedToId: k.users.produccion.id, priority: "LOW", scheduledAt: plus(2) });
  k.check("planOrder", (await ord()).priority === "LOW" && (await ord()).assignedToId === k.users.produccion.id, "reprogramada");
  await k.act("ajeno", A.planOrder, { id, priority: "HIGH" }, { fails: /no encontrad/i });
  const use = { id, productId: part.id, quantity: "2", warehouseId: k.wh.id };
  await k.act(w, A.usePartAction, use, { fails: /Inicia el trabajo/ });
  await k.act(w, A.orderStep, { id, op: "start" });
  k.check("orderStep", (await status()) === "MAINTENANCE", "equipo en mantenimiento");
  await k.act(w, A.orderStep, { id, op: "start" }, { fails: /cambió de estado/ });
  await k.act(w, A.equipmentStatus, { id: eq.id, status: "OPERATIVE" }, { fails: /en ejecución/ });
  await k.act(w, A.usePartAction, use);
  k.check("usePartAction", (await at(k, part.id)) === 10, "descuenta 2");
  await k.act(w, A.usePartAction, { ...use, quantity: "0" }, { fails: /mayor que cero/ });
  await k.act(w, A.usePartAction, { ...use, productId: k.goods[0].id }, { fails: /no está marcado/ });
  await k.act(w, A.usePartAction, { ...use, quantity: "500" }, { fails: /insuficiente/ });

  const q = { supplierId: k.suppliers[0].id, supplier: "", description: "Rebobinado", amount: "350000", maintenanceOrderId: id };
  await k.act(w, A.saveQuote, q);
  await k.act(w, A.saveQuote, { ...q, supplierId: "", supplier: "" }, { fails: /obligatorios/ });
  await k.act(w, A.saveQuote, { ...q, amount: "-1" }, { fails: /Monto/ });
  await k.act("ajeno", A.saveQuote, q, { fails: /no encontrad/i });
  const qt = await db.maintenanceQuote.findFirstOrThrow({ where: { maintenanceOrderId: id } });
  await k.act(w, A.quoteStatus, { id: qt.id, status: "PURCHASED" }, { fails: /Aprueba/ });
  await k.act("ajeno", A.quoteStatus, { id: qt.id, status: "APPROVED" }, { fails: /no encontrad/i });
  await k.act(w, A.quoteStatus, { id: qt.id, status: "APPROVED" });
  await k.act(w, A.quoteStatus, { id: qt.id, status: "PURCHASED" });
  await k.act(w, A.quoteStatus, { id: qt.id, status: "REJECTED" }, { fails: /ya se compró/ });
  k.check("quoteStatus", (await db.maintenanceQuote.findUniqueOrThrow({ where: { id: qt.id } })).status === "PURCHASED" && num(qt.amount) === 350_000, "comprada");

  const sig = `data:image/png;base64,${"A".repeat(3000)}`, end = { id, resolution: "Se cambió el filtro", downtimeMinutes: "45", signatureData: sig, signedByName: "Ana", executorSignatureData: sig, executorName: "Luis" };
  await k.act(w, A.completeOrder, { ...end, signatureData: "" }, { fails: /firma/ });
  await k.act(w, A.completeOrder, { ...end, resolution: "" }, { fails: /Describe/ });
  await k.act("ajeno", A.completeOrder, end, { fails: /no encontrad/i });
  await k.act(w, A.completeOrder, end);
  k.check("completeOrder", (await ord()).status === "DONE" && (await ord()).downtimeMinutes === 45 && (await status()) === "OPERATIVE", "cerrada y equipo operativo");
  await k.act(w, A.completeOrder, end, { fails: /cambió de estado/ });
  await k.act(w, A.planOrder, { id, priority: "HIGH" }, { fails: /cambió de estado/ });

  // ── Preventivo que se repite y cancelación ──
  const pid = idOf((await k.act(w, A.saveOrder, { ...od, type: "PREVENTIVE", description: "Cambio de aceite", repeatDays: "30" })).redirect);
  k.check("saveOrder", (await status()) === "OPERATIVE", "un preventivo no detiene el equipo");
  await k.act(w, A.orderStep, { id: pid, op: "start" });
  await k.act(w, A.completeOrder, { ...end, id: pid });
  const next = await db.maintenanceOrder.findMany({ where: { equipmentId: eq.id, type: "PREVENTIVE", status: "PENDING" } });
  k.check("completeOrder", next.length === 1 && next[0].scheduledAt?.toISOString().slice(0, 10) === plus(30), `siguiente preventivo a 30 días: ${next.map((x) => x.scheduledAt?.toISOString())}`);
  await k.act("ajeno", A.orderStep, { id: next[0].id, op: "cancel" }, { fails: /no encontrad/i });
  await k.act(w, A.orderStep, { id: next[0].id, op: "cancel" });
  k.check("orderStep", (await ord(next[0].id)).status === "CANCELLED" && (await status()) === "OPERATIVE", "cancelada");

  await k.act(w, Rep.saveOpsReport, { module: "maintenance", from: plus(-3), to: plus(0), notes: "" });
  const kp = (await db.operationsReport.findFirstOrThrow({ where: { module: "maintenance" } })).kpis as Record<string, number>;
  k.check("saveOpsReport", kp.completadas === 2 && kp.costoMantenimiento === 350_000, `indicadores: ${JSON.stringify(kp)}`);
  await k.act("ajeno", Rep.saveOpsReport, { module: "maintenance", from: plus(-3), to: plus(0) }, { open: true });
  k.check("saveOpsReport", (await db.operationsReport.count({ where: { module: "maintenance" } })) === 1, "el informe de otra empresa no queda en esta");
  await cuadre(k, "cuadre mantenimiento", [part.id]);
}
