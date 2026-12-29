import { type Kit, load, plus } from "./kit";
import { at, cuadre, idOf, nuevo, num, paso, prod } from "./productos";

/** Producción y planta: centros, listas de materiales, órdenes, operaciones, desarme, faltantes, moldes, corridas y tiempos. */
export async function run(k: Kit) {
  const M = await load("app/(app)/manufacturing/actions.ts"), P = await load("app/(app)/manufacturing/plant-actions.ts"), Rep = await load("app/(app)/ops-report-actions.ts"), I = await load("app/(app)/inventory/actions.ts");
  const w = "produccion" as const, db = k.db, mo = (id: string) => db.productionOrder.findUniqueOrThrow({ where: { id }, include: { components: true, workOrders: { orderBy: { position: "asc" } } } });

  // ── Centros de trabajo ──
  const wc = async (code: string, kind: string) => { await k.act(w, M.saveWorkCenter, { code, name: `Centro ${code}`, kind, costPerHour: "12000", capacity: "2", brand: "Marca", model: "M1", location: "Planta" }); return db.workCenter.findFirstOrThrow({ where: { code } }); };
  const gen = await wc("CT-GEN", "GENERAL"), maq = await wc("CT-MAQ", "MACHINE"), ens = await wc("CT-ENS", "ASSEMBLY");
  k.check("saveWorkCenter", maq.kind === "MACHINE" && num(maq.costPerHour) === 12_000 && maq.capacity === 2 && maq.active, "centro creado con sus datos");
  await k.act(w, M.saveWorkCenter, { code: "ct-gen", name: "Otro" }, { fails: /Ya existe/ });
  await k.act(w, M.saveWorkCenter, { code: "", name: "" }, { fails: /obligatorios/ });
  await k.act(w, M.saveWorkCenter, { code: "CT-X", name: "X", costPerHour: "-1" }, { fails: /./ });
  await k.act(w, M.saveWorkCenter, { id: gen.id, code: "CT-GEN", name: "Mesa", kind: "GENERAL", costPerHour: "15000", capacity: "1", active: true });
  k.check("saveWorkCenter", (await db.workCenter.findUniqueOrThrow({ where: { id: gen.id } })).name === "Mesa" && (await db.workCenter.count({ where: { code: "CT-GEN" } })) === 1, "editado");
  // Área con máquina dentro; editar sin enviar el área no la quita
  await k.act(w, M.saveWorkCenter, { code: "AR-1", name: "Área 1", kind: "AREA", capacity: "2", hoursPerDay: "8", alertDays: "3" });
  const area = await db.workCenter.findFirstOrThrow({ where: { code: "AR-1" } });
  await k.act(w, M.saveWorkCenter, { code: "AR-1M", name: "Máquina del área", kind: "GENERAL", parentId: area.id });
  const inside = await db.workCenter.findFirstOrThrow({ where: { code: "AR-1M" } });
  await k.act(w, M.saveWorkCenter, { id: inside.id, code: "AR-1M", name: "Máquina 1", kind: "GENERAL", active: true });
  k.check("saveWorkCenter", (await db.workCenter.findUniqueOrThrow({ where: { id: inside.id } })).parentId === area.id && area.alertDays === 3, "la máquina sigue en su área");
  await k.act(w, M.saveWorkCenter, { id: area.id, code: "AR-1", name: "Área 1", kind: "GENERAL", active: true }, { fails: /centros dentro/ });
  await k.act(w, M.saveWorkCenter, { code: "AR-2", name: "Mal", kind: "AREA", hoursPerDay: "30" }, { fails: /entre 1 y 24/ });
  await k.act("ajeno", M.saveWorkCenter, { id: gen.id, code: "ROBO", name: "Robo", active: true }, { fails: /no encontrad/i });

  // ── Lista de materiales ──
  const a = await nuevo(k, "PRO-A", { cost: "1000", stock: "100" }), t = await nuevo(k, "PRO-T", { unit: "M", cost: "2000", stock: "50" }), fin = await nuevo(k, "PRO-F", { cost: "0" });
  const mp = await nuevo(k, "PRO-L", { tracking: "lot", cost: "500" });
  const rec = await db.operationType.findFirstOrThrow({ where: { warehouseId: k.wh.id, kind: "RECEIPT" } });
  let r = await k.act("bodega", I.saveTransfer, { mode: "advanced", operationTypeId: rec.id, lines: JSON.stringify([{ productId: mp.id, quantity: 30 }]) });
  const tl = await db.transferLine.findFirstOrThrow({ where: { transferId: idOf(r.redirect) } });
  await k.act("bodega", I.validateTransferAction, { id: tl.transferId, [`lots_${tl.id}`]: "MA:20, MB:10", [`lotexp_${tl.id}`]: plus(90) });
  const la = await db.stockLot.findFirstOrThrow({ where: { productId: mp.id, name: "MA" } });
  const bom = { productId: fin.id, code: "BOM-1", type: "NORMAL", quantity: "1", lines: JSON.stringify([{ productId: a.id, quantity: 2 }, { productId: t.id, quantity: 0.5 }, { productId: mp.id, quantity: 1 }]), [`scrap_${t.id}`]: "0", op_wc_0: gen.id, op_name_0: "Corte", op_min_0: "30", op_wc_1: ens.id, op_name_1: "Ensamble", op_min_1: "15" };
  await k.act(w, M.saveBom, bom);
  const b1 = await db.bom.findFirstOrThrow({ where: { productId: fin.id, active: true }, include: { lines: true, operations: true } });
  k.check("saveBom", b1.lines.length === 3 && b1.operations.length === 2, "3 componentes y 2 operaciones");
  await k.act(w, M.saveBom, { ...bom, lines: "[]" }, { fails: /componente/i });
  await k.act(w, M.saveBom, { ...bom, lines: JSON.stringify([{ productId: fin.id, quantity: 1 }]) }, { fails: /sí mismo/ });
  await k.act(w, M.saveBom, { ...bom, op_min_0: "" }, { fails: /Completa nombre/ });
  await k.act(w, M.saveBom, { ...bom, lines: JSON.stringify([{ productId: k.service.id, quantity: 1 }]) }, { fails: /con inventario/ });
  await k.act("ajeno", M.saveBom, bom, { fails: /ya no existe|no encontrad/i });
  await k.act(w, M.saveBom, { ...bom, code: "BOM-2" });
  const b2 = await db.bom.findMany({ where: { productId: fin.id, active: true } });
  k.check("saveBom", b2.length === 1 && b2[0].code === "BOM-2", `una sola lista activa (hay ${b2.length})`);

  // ── Orden completa: confirmar, operar, producir con lote elegido, desarmar ──
  const ord = { productId: fin.id, quantity: "10", warehouseId: k.wh.id, scheduledAt: plus(1), origin: "Plan semanal" };
  r = await k.act(w, M.saveProduction, ord);
  const id = idOf(r.redirect);
  let o = await mo(id);
  k.check("saveProduction", o.status === "draft" && num(o.components.find((c) => c.productId === a.id)?.required) === 20 && o.workOrders.length === 2 && o.workOrders[0].expectedMinutes === 300, `componentes y operaciones para 10: ${o.workOrders.map((x) => x.expectedMinutes)}`);
  await k.act(w, M.saveProduction, { ...ord, quantity: "0" }, { fails: /mayor que cero/ });
  await k.act(w, M.saveProduction, { ...ord, productId: a.id }, { fails: /lista de materiales/ });
  await k.act(w, M.saveProduction, { ...ord, quantity: "1.5" }, { fails: /entera/ });
  await k.act("ajeno", M.saveProduction, ord, { fails: /./ });
  await k.act(w, M.produceAction, { id, quantity: "1" }, { fails: /confirmada o en proceso/ });
  await paso(k, w, "production", id, "confirmed");
  await k.act(w, M.workOrderStep, { id: o.workOrders[0].id, op: "start", productionId: id });
  await k.act(w, M.workOrderStep, { id: o.workOrders[0].id, op: "start", productionId: id }, { fails: /ya cambió/ });
  await k.act(w, M.workOrderStep, { id: o.workOrders[0].id, op: "finish", productionId: id });
  await k.act("ajeno", M.workOrderStep, { id: o.workOrders[1].id, op: "start", productionId: id }, { fails: /no encontrad/i });
  o = await mo(id);
  k.check("workOrderStep", o.status === "in_progress" && o.workOrders[0].status === "done" && o.workOrders[0].realMinutes >= 1, "iniciar la operación pone la orden en proceso");
  await k.act(w, M.produceAction, { id, quantity: "4" }, { fails: /Elige de qué lotes/ });
  await k.act(w, M.produceAction, { id, quantity: "4", [`lot:${mp.id}:${la.id}`]: "3" }, { fails: /suman/ });
  await k.act(w, M.produceAction, { id, quantity: "11", [`lot:${mp.id}:${la.id}`]: "11" }, { fails: /le faltan/ });
  await k.act(w, M.produceAction, { id, quantity: "4", [`lot:${mp.id}:${la.id}`]: "4" });
  k.check("produceAction", (await at(k, fin.id)) === 4 && (await at(k, a.id)) === 92 && (await at(k, t.id)) === 48 && (await at(k, mp.id)) === 26, `consumo de 4: ${await at(k, a.id)}, ${await at(k, t.id)}, ${await at(k, mp.id)}`);
  k.check("produceAction", num((await prod(k, fin.id)).cost) === 3500, `costo 2×1.000 + 0,5×2.000 + 500 = 3.500 y quedó ${num((await prod(k, fin.id)).cost)}`);
  await k.act("ajeno", M.produceAction, { id, quantity: "1" }, { fails: /no encontrad/i });
  await k.act(w, M.produceAction, { id, quantity: "6", [`lot:${mp.id}:${la.id}`]: "6" });
  o = await mo(id);
  k.check("produceAction", o.status === "done" && num(o.producedQty) === 10 && (await at(k, fin.id)) === 10 && o.workOrders.every((x) => x.status === "done"), "orden terminada");
  await k.act(w, M.produceAction, { id, quantity: "1", [`lot:${mp.id}:${la.id}`]: "1" }, { fails: /confirmada o en proceso/ });
  await k.act(w, M.unbuildAction, { id, quantity: "3" });
  k.check("unbuildAction", (await at(k, fin.id)) === 7 && (await at(k, a.id)) === 86 && (await at(k, mp.id)) === 23, `desarmar 3 devuelve materiales: ${await at(k, fin.id)}, ${await at(k, a.id)}, ${await at(k, mp.id)}`);
  await k.act(w, M.unbuildAction, { id, quantity: "8" }, { fails: /Solo se pueden desarmar/ });
  await k.act("ajeno", M.unbuildAction, { id, quantity: "1" }, { fails: /no encontrad/i });

  // Terminado con lote propio
  const fl = await nuevo(k, "PRO-FL", { tracking: "lot", cost: "0" });
  await k.act(w, M.saveBom, { productId: fl.id, code: "", type: "NORMAL", quantity: "1", lines: JSON.stringify([{ productId: a.id, quantity: 1 }]) });
  const lotOrder = idOf((await k.act(w, M.saveProduction, { ...ord, productId: fl.id, quantity: "5" })).redirect);
  await paso(k, w, "production", lotOrder, "confirmed");
  await k.act(w, M.produceAction, { id: lotOrder, quantity: "3", producedLot: "TERM-1", producedLotExpiry: plus(200) });
  const made = await db.stockLot.findFirst({ where: { productId: fl.id, name: "TERM-1" } });
  k.check("produceAction", made?.expiresAt?.toISOString().slice(0, 10) === plus(200), "lote del terminado con vencimiento");
  await k.act(w, M.closeProductionAction, { id: lotOrder, reason: "" }, { fails: /por qué/ });
  await k.act("ajeno", M.closeProductionAction, { id: lotOrder, reason: "x" }, { fails: /no encontrad/i });
  await k.act(w, M.closeProductionAction, { id: lotOrder, reason: "Se acabó el pedido" });
  k.check("closeProductionAction", (await mo(lotOrder)).status === "done", "cierra por lo producido");
  await k.act(w, M.closeProductionAction, { id: lotOrder, reason: "Otra vez" }, { fails: /Solo se cierran/ });

  // ── Faltantes: compra lo que no alcanza ──
  await db.product.update({ where: { id: a.id }, data: { defaultSupplierId: k.suppliers[0].id } });
  const big = idOf((await k.act(w, M.saveProduction, { ...ord, quantity: "50" })).redirect);
  await paso(k, w, "production", big, "confirmed");
  const have = await at(k, a.id), buy = await k.act("bodega", M.buyShortagesAction);
  const pol = await db.purchaseOrderLine.findFirst({ where: { productId: a.id }, include: { order: true } });
  k.check("buyShortagesAction", num(pol?.quantity) === 100 - have && pol?.order.supplierId === k.suppliers[0].id, `faltaban ${100 - have} y pidió ${num(pol?.quantity)} (${buy.ok})`);
  await k.act("bodega", M.buyShortagesAction);
  k.check("buyShortagesAction", num((await db.purchaseOrderLine.findMany({ where: { productId: a.id } })).reduce((s, x) => s + num(x.quantity), 0)) === 100 - have, "repetir no pide de más");
  await k.act("lector", M.buyShortagesAction, {}, { fails: /permiso/i });
  await k.act(w, M.produceAction, { id: big, quantity: "50", [`lot:${mp.id}:${la.id}`]: "50" }, { fails: /insuficiente|lote/i });
  k.check("produceAction", num((await mo(big)).producedQty) === 0 && (await at(k, a.id)) === have, "sin materiales no queda nada a medias");
  await k.act(w, M.closeProductionAction, { id: big, reason: "Sin material" });
  k.check("closeProductionAction", (await mo(big)).status === "canceled", "sin producción se cancela");
  await k.act("ajeno", M.archiveBomAction, { id: b2[0].id }, { fails: /no encontrad/i });
  await k.act(w, M.archiveBomAction, { id: b2[0].id });
  k.check("archiveBomAction", !(await db.bom.findUniqueOrThrow({ where: { id: b2[0].id } })).active, "lista archivada");
  await k.act(w, M.saveProduction, ord, { fails: /lista de materiales/ });

  // ── Moldes ──
  await k.act(w, P.saveMold, { code: "mol-1", name: "Tapa" });
  await k.act(w, P.saveMold, { code: "MOL-2", name: "Base" });
  await k.act(w, P.saveMold, { code: "MOL-1", name: "Repetido" }, { fails: /Ya existe/ });
  await k.act(w, P.saveMold, { code: "", name: "" }, { fails: /obligatorios/ });
  const [m1, m2] = [await db.mold.findFirstOrThrow({ where: { code: "MOL-1" } }), await db.mold.findFirstOrThrow({ where: { code: "MOL-2" } })];
  const st = async (x: string) => (await db.mold.findUniqueOrThrow({ where: { id: x } })).status;
  await k.act(w, P.mountMoldAction, { workCenterId: maq.id, moldId: m1.id, notes: "Turno 1" });
  k.check("mountMoldAction", (await st(m1.id)) === "IN_USE", "molde en uso");
  await k.act(w, P.mountMoldAction, { workCenterId: maq.id, moldId: m2.id }, { fails: /ya tiene un molde/ });
  await k.act("ajeno", P.mountMoldAction, { workCenterId: maq.id, moldId: m2.id }, { fails: /no encontrad/i });
  await k.act(w, P.moldStep, { op: "repair", moldId: m1.id }, { fails: /montado/ });
  await k.act(w, M.saveWorkCenter, { id: maq.id, code: "CT-MAQ", name: "Máquina", kind: "MACHINE" }, { fails: /molde montado/ });
  const ch = await db.moldChange.findFirstOrThrow({ where: { moldId: m1.id, finishedAt: null } });
  await k.act("ajeno", P.moldStep, { op: "unmount", changeId: ch.id }, { fails: /./ });
  await k.act(w, P.moldStep, { op: "unmount", changeId: ch.id });
  await k.act(w, P.moldStep, { op: "unmount", changeId: ch.id }, { fails: /ya fue cerrado/ });
  k.check("moldStep", (await st(m1.id)) === "AVAILABLE", "desmontado queda disponible");
  await k.act(w, P.moldStep, { op: "repair", moldId: m1.id });
  k.check("moldStep", (await st(m1.id)) === "MAINTENANCE" && (await db.maintenanceOrder.count({ where: { type: "CORRECTIVE", equipment: { moldId: m1.id } } })) === 1, "a reparación con su orden");
  await k.act(w, P.moldStep, { op: "available", moldId: m1.id }, { fails: /reparación/ });

  // ── Corridas y tiempos ──
  const inj = { productionDate: plus(-1), startTime: "08:00", endTime: "12:00", workCenterId: maq.id, operatorId: k.users.produccion.id, moldId: m2.id, productId: fin.id, orderNumber: "OP-9", material: "Polipropileno", injectionWeight: "50", pieceWeight: "12", cycle: "30", cycleUnit: "seconds", cavities: "2", zone1: "200", zone2: "210", produced: "900", damaged: "10", nonConforming: "5", downtimeMinutes: "15", materialQuantityKg: "12.5", observations: "Bien" };
  await k.act(w, P.saveInjectionRun, inj);
  const run1 = await db.productionRun.findFirstOrThrow({ where: { orderNumber: "OP-9" } });
  k.check("saveInjectionRun", run1.produced === 900 && run1.temperature === 205 && run1.temperatureType === "zones", "corrida con zonas");
  await k.act(w, P.saveInjectionRun, { ...inj, damaged: "9999" }, { fails: /no pueden superar/ });
  await k.act(w, P.saveInjectionRun, { ...inj, workCenterId: ens.id }, { fails: /máquina activa/ });
  await k.act(w, P.saveInjectionRun, { ...inj, material: "" }, { fails: /material/ });
  await k.act("ajeno", P.saveInjectionRun, inj, { fails: /no encontrad/i });
  const asm = { productionDate: plus(-1), startTime: "13:00", endTime: "17:00", workCenterId: ens.id, productId: fin.id, leaderId: k.users.produccion.id, assembled: "200", defective: "3", nonConforming: "1", reworked: "2", workerCount: "2", laborHours: "", defectReason: "Rayones", orderNumber: "OP-9", observations: "" };
  await k.act(w, P.saveAssemblyRun, asm);
  const run2 = await db.assemblyRun.findFirstOrThrow({ where: { orderNumber: "OP-9" } });
  k.check("saveAssemblyRun", run2.assembled === 200 && run2.laborHours === 8, `4 h × 2 personas = 8: ${run2.laborHours}`);
  await k.act(w, P.saveAssemblyRun, { ...asm, workerCount: "0" }, { fails: /una persona/ });
  await k.act(w, P.saveAssemblyRun, { ...asm, orderNumber: "" }, { fails: /orden de producción/ });
  await k.act(w, P.saveStandardOperation, { code: "op-1", name: "Empacar", family: "Empaque", standardSeconds: "20" });
  await k.act(w, P.saveStandardOperation, { code: "OP-1", name: "Otra", family: "X", standardSeconds: "1" }, { fails: /Ya existe/ });
  await k.act(w, P.saveStandardOperation, { code: "OP-2", name: "", family: "", standardSeconds: "1" }, { fails: /obligatorios/ });
  const op = await db.standardOperation.findFirstOrThrow({ where: { code: "OP-1" } });
  const te = { workDate: plus(-1), startTime: "08:00", endTime: "09:00", operatorId: k.users.raso.id, operationId: op.id, section: "EMPAQUE", quantity: "150", sharedBy: "1", observations: "" };
  await k.act(w, P.saveTimeEntry, te);
  const e1 = await db.productionTimeEntry.findFirstOrThrow({ where: { operationId: op.id } });
  k.check("saveTimeEntry", e1.section === "EMPAQUE" && e1.quantity === 150 && e1.standardSeconds === 20, "tiempo registrado");
  await k.act(w, P.saveTimeEntry, { ...te, startTime: "08:30", endTime: "09:30" }, { fails: /se cruza/ });
  await k.act(w, P.toggleStandardOperation, { id: op.id, active: "0" });
  await k.act(w, P.saveTimeEntry, { ...te, startTime: "10:00", endTime: "11:00" }, { fails: /inactiva/ });
  await k.act("ajeno", P.toggleStandardOperation, { id: op.id, active: "1" }, { fails: /no encontrad/i });
  await k.act(w, P.toggleStandardOperation, { id: op.id, active: "1" });
  k.check("toggleStandardOperation", (await db.standardOperation.findUniqueOrThrow({ where: { id: op.id } })).active, "reactivada");

  // ── Informe del periodo y borrado de registros ──
  const rep = { module: "manufacturing", from: plus(-5), to: plus(0), notes: "Cierre" };
  await k.act(w, Rep.saveOpsReport, rep);
  const saved = await db.operationsReport.findFirst({ where: { module: "manufacturing" } });
  k.check("saveOpsReport", saved && Object.keys(saved.kpis as object).length > 0 && saved.notes === "Cierre", "informe con indicadores");
  await k.act(w, Rep.saveOpsReport, { ...rep, from: plus(0), to: plus(-5) }, { fails: /posterior/ });
  await k.act(w, Rep.saveOpsReport, { ...rep, module: "ventas" }, { fails: /Área inválida/ });
  await k.act("ventas", Rep.saveOpsReport, rep, { fails: /permiso/i });
  await k.act("ajeno", P.deleteTimeEntry, { id: e1.id }, { fails: /no encontrad/i });
  await k.act(w, P.deleteTimeEntry, { id: e1.id });
  await k.act(w, P.deleteTimeEntry, { id: e1.id }, { fails: /no encontrad/i });
  await k.act("ajeno", P.deleteRun, { id: run1.id, kind: "injection" }, { fails: /no encontrad/i });
  await k.act(w, P.deleteRun, { id: run1.id, kind: "injection" });
  await k.act(w, P.deleteRun, { id: run2.id, kind: "assembly" });
  k.check("deleteRun", !(await db.productionRun.count({ where: { id: run1.id } })) && !(await db.assemblyRun.count({ where: { id: run2.id } })) && !(await db.productionTimeEntry.count({ where: { id: e1.id } })), "registros borrados");
  await cuadre(k, "cuadre producción", [a.id, t.id, mp.id, fin.id, fl.id]);
}
