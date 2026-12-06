import "dotenv/config";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { adjustStock, archiveWarehouse, cancelTransfer, cancelTransfersOf, checkAvailability, closeTransit, createTransfer, createWarehouse, defaultWarehouse, operationType, qtyAt, registerInOut, restoreWarehouse, reverseTransfer, setMainWarehouse, transferProducts, updateWarehouse, validateTransfer, virtualLocation } from "@/lib/apps/stock";
import { applyPhysicalCount } from "@/lib/apps/counts";
import { availabilityFor } from "@/lib/apps/availability";
import { createProduct } from "@/lib/apps/inventory";
import { forecastAt, runReplenishment } from "@/lib/apps/replenishment";

/** Escenarios de bodegas, traslados en camino, reservas, averías, conteos y reversiones. */
let pass = 0, fail = 0;
const ok = (c: boolean, m: string, extra: unknown = "") => { if (c) pass++; else fail++; console.log(c ? "✓" : "✗", m, c ? "" : extra); };
const throws = async (fn: () => Promise<unknown>, re: RegExp, m: string) => {
  try { await fn(); ok(false, m, "no lanzó error"); } catch (e) { const x = e as Error & { errors?: object }; const s = `${x.message} ${JSON.stringify(x.errors ?? {})}`; ok(re.test(s), m, s); }
};

async function main() {
  await prisma.organization.deleteMany({ where: { slug: "test-inv-esc" } });
  const o = await prisma.organization.create({ data: { slug: "test-inv-esc", name: "Escenarios", status: "ACTIVE" } });
  const ctx: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
  const status = async (id: string) => (await ctx.db.transfer.findUniqueOrThrow({ where: { id } })).status;
  const stock = async (id: string) => Number((await ctx.db.product.findUniqueOrThrow({ where: { id } })).stock);

  // ── Bodegas
  await throws(() => createWarehouse(ctx, { name: "Averías", kind: "QUARANTINE" }), /única/, "La bodega de averías no puede ser la primera");
  const A = await createWarehouse(ctx, { name: "Bodega Barranquilla" });
  const B = await createWarehouse(ctx, { name: "Bodega Barranquilla", address: "Cra 1 # 2-3", contact: "Ana 300" });
  ok(A.code === "BARRAN" && B.code === "BARRA2", "Código automático a partir del nombre, sin repetirse", `${A.code} ${B.code}`);
  await throws(() => createWarehouse(ctx, { name: "X", code: "BARRAN" }), /Ya existe/, "No se repite el código");
  await throws(() => createWarehouse(ctx, { name: "X", kind: "NAVE" }), /inválido/, "Tipo desconocido rechazado");
  const Q = await createWarehouse(ctx, { name: "Averías", code: "AVE", kind: "QUARANTINE" });
  const V = await createWarehouse(ctx, { name: "Camión 1", kind: "VEHICLE" });
  await setMainWarehouse(ctx, B.id);
  ok((await defaultWarehouse(ctx)).id === B.id, "Se puede elegir la bodega principal");
  await throws(() => setMainWarehouse(ctx, Q.id), /averías/, "Averías no puede ser principal");
  await throws(() => updateWarehouse(ctx, B.id, { name: "B", kind: "QUARANTINE" }), /principal/, "La principal no se convierte en averías");
  await setMainWarehouse(ctx, A.id);
  const [a, b, q, v] = [A, B, Q, V].map((w) => w.stockLocationId);
  const transit = await virtualLocation(ctx, "TRANSIT");

  // ── Traslado en camino
  const p = await createProduct(ctx, { sku: "P", name: "Producto", stock: 100, minStock: 90 });
  const sent = await transferProducts(ctx, { fromWarehouseId: A.id, toWarehouseId: B.id, lines: [{ productId: p.id, quantity: 30 }], mode: "transit" }) as { id: string; arrivalId: string };
  ok(await qtyAt(ctx, p.id, a) === 70 && await qtyAt(ctx, p.id, b) === 0 && await qtyAt(ctx, p.id, transit.id) === 30, "Al despachar sale del origen y queda en camino, sin llegar aún");
  ok((await availabilityFor(ctx)).get(p.id)?.incoming === 30 && await stock(p.id) === 70, "Lo que va en camino aparece «por llegar»");
  ok((await ctx.db.domainEvent.count({ where: { type: "InventoryBelowMinimum" } })) === 0, "Un traslado en camino no dispara alerta de mínimo");
  await throws(() => cancelTransfer(ctx, sent.arrivalId), /ya salió/, "No se cancela lo que ya va en camino");
  await throws(() => archiveWarehouse(ctx, B.id), /abiertas/, "No se archiva el destino de un traslado en camino");
  const line = (await ctx.db.transferLine.findFirstOrThrow({ where: { transferId: sent.arrivalId } })).id;
  const r1 = await validateTransfer(ctx, sent.arrivalId, { [line]: 20 });
  ok(await qtyAt(ctx, p.id, b) === 20 && await qtyAt(ctx, p.id, transit.id) === 10, "Llegan 20 de 30: las 10 restantes siguen en camino");
  const l2 = (await ctx.db.transferLine.findFirstOrThrow({ where: { transferId: r1.backorderId! } })).id;
  const r2 = await validateTransfer(ctx, r1.backorderId!, { [l2]: 4 });
  await closeTransit(ctx, r2.backorderId!, "lost", "caja rota");
  ok(await qtyAt(ctx, p.id, transit.id) === 0 && await qtyAt(ctx, p.id, b) === 24 && await stock(p.id) === 94, "Faltante de 6 dado de baja: total 94 y nada en el limbo", await stock(p.id));
  const s2 = await transferProducts(ctx, { fromWarehouseId: A.id, toWarehouseId: V.id, lines: [{ productId: p.id, quantity: 5 }], mode: "transit" }) as { arrivalId: string };
  const twice = await Promise.allSettled([closeTransit(ctx, s2.arrivalId, "return"), closeTransit(ctx, s2.arrivalId, "return")]);
  ok(twice.filter((x) => x.status === "fulfilled").length === 1 && await qtyAt(ctx, p.id, a) === 70 && await qtyAt(ctx, p.id, transit.id) === 0, "Devolver al origen dos veces a la vez solo cuenta una");

  // Pendiente y luego despacho parcial
  const pend = await transferProducts(ctx, { fromWarehouseId: A.id, toWarehouseId: B.id, lines: [{ productId: p.id, quantity: 10 }], mode: "pending" });
  const pl = (await ctx.db.transferLine.findFirstOrThrow({ where: { transferId: pend.id } })).id;
  const d = await validateTransfer(ctx, pend.id, { [pl]: 6 }, { viaTransit: true });
  const bo = await ctx.db.transfer.findUniqueOrThrow({ where: { id: d.backorderId! } });
  ok(bo.srcLocationId === a && bo.destLocationId === b && await qtyAt(ctx, p.id, transit.id) === 6, "Despacho parcial: lo no enviado sigue pendiente hacia el mismo destino");
  ok((await forecastAt(ctx, p.id, b)).receiving === 10, "El destino cuenta lo que viene y lo pendiente (no se vuelve a pedir)");
  await validateTransfer(ctx, d.arrivalId!); await cancelTransfer(ctx, bo.id);

  // ── Lotes: dos despachos a la vez no se mezclan
  const L = await createProduct(ctx, { sku: "L", name: "Con lotes", tracking: "lot" });
  const rec = await operationType(ctx, A.id, "RECEIPT");
  for (const name of ["L1", "L2"]) {
    const t = await createTransfer(ctx, { operationTypeId: rec.id, lines: [{ productId: L.id, quantity: 5 }] });
    const id = (await ctx.db.transferLine.findFirstOrThrow({ where: { transferId: t.id } })).id;
    await validateTransfer(ctx, t.id, undefined, { lots: { [id]: [{ name, qty: 5 }] } });
  }
  const t1 = await transferProducts(ctx, { fromWarehouseId: A.id, toWarehouseId: B.id, lines: [{ productId: L.id, quantity: 5 }], mode: "transit" }) as { arrivalId: string };
  const t2 = await transferProducts(ctx, { fromWarehouseId: A.id, toWarehouseId: V.id, lines: [{ productId: L.id, quantity: 5 }], mode: "transit" }) as { arrivalId: string };
  const al = (await ctx.db.transferLine.findFirstOrThrow({ where: { transferId: t2.arrivalId } })).id;
  await throws(() => validateTransfer(ctx, t2.arrivalId, undefined, { lots: { [al]: [{ name: "L1", qty: 5 }] } }), /En este despacho/, "No se recibe un lote que viajaba en otro despacho");
  await validateTransfer(ctx, t2.arrivalId);
  await validateTransfer(ctx, t1.arrivalId);
  const lotAt = async (loc: string) => (await ctx.db.lotQuant.findMany({ where: { locationId: loc, quantity: { gt: 0 } }, include: { lot: true } })).map((x) => `${x.lot.name}:${x.quantity}`).join();
  ok(await lotAt(v) === "L2:5" && await lotAt(b) === "L1:5", "Cada destino recibe exactamente los lotes que le enviaron", `${await lotAt(v)} | ${await lotAt(b)}`);

  // ── Reservas
  const R = await createProduct(ctx, { sku: "R", name: "Reservado", stock: 10 });
  const del = await operationType(ctx, A.id, "DELIVERY");
  const o1 = await createTransfer(ctx, { operationTypeId: del.id, lines: [{ productId: R.id, quantity: 8 }], sourceType: "prueba", sourceId: "1" });
  const o2 = await createTransfer(ctx, { operationTypeId: del.id, lines: [{ productId: R.id, quantity: 8 }] });
  ok(await status(o1.id) === "ready" && await status(o2.id) === "waiting", "Dos pedidos de 8 con 10 en bodega: solo el primero queda «Listo»");
  await throws(() => transferProducts(ctx, { fromWarehouseId: A.id, toWarehouseId: B.id, lines: [{ productId: R.id, quantity: 5 }], mode: "now" }), /apartadas/, "Un traslado no se lleva lo apartado para un pedido");
  await transferProducts(ctx, { fromWarehouseId: A.id, toWarehouseId: B.id, lines: [{ productId: R.id, quantity: 2 }], mode: "now" });
  ok(await status(o1.id) === "ready", "Mover lo que está libre no afecta al pedido");
  await transferProducts(ctx, { fromWarehouseId: A.id, toWarehouseId: B.id, lines: [{ productId: R.id, quantity: 3 }], mode: "now", force: true });
  ok(await status(o1.id) === "waiting", "Si se fuerza, el pedido vuelve a «En espera»");
  await adjustStock(ctx, R.id, a, 10);
  ok(await status(o1.id) === "ready" && await status(o2.id) === "waiting", "Al reponer, se atiende primero el pedido más antiguo");
  await cancelTransfersOf(ctx, "prueba", "1");
  ok(await status(o1.id) === "canceled" && await status(o2.id) === "ready", "Al cancelar un pedido, lo apartado pasa al siguiente");
  const race = await Promise.allSettled([validateTransfer(ctx, o2.id), cancelTransfer(ctx, o2.id), checkAvailability(ctx, o2.id)]);
  const st = await status(o2.id), left = await qtyAt(ctx, R.id, a);
  ok((st === "done" && left === 2) || (st === "canceled" && left === 10), "Validar y cancelar a la vez: estado y existencias siempre coinciden", `${st} ${left} ${race.map((x) => x.status)}`);

  // ── Averías
  const X = await createProduct(ctx, { sku: "X", name: "Averiable", stock: 10 });
  await transferProducts(ctx, { fromWarehouseId: A.id, toWarehouseId: Q.id, lines: [{ productId: X.id, quantity: 3 }], mode: "now" });
  const ax = (await availabilityFor(ctx)).get(X.id)!;
  ok(ax.physical === 10 && ax.blocked === 3 && ax.available === 7, "Lo averiado existe pero no está disponible para vender", JSON.stringify(ax));
  const delQ = await operationType(ctx, Q.id, "DELIVERY");
  await throws(() => createTransfer(ctx, { operationTypeId: delQ.id, lines: [{ productId: X.id, quantity: 1 }] }), /averías/, "No se puede despachar a un cliente desde averías");
  await registerInOut(ctx, { productId: X.id, warehouseId: Q.id, direction: "out", quantity: 3, reason: "Avería" });
  ok(await qtyAt(ctx, X.id, q) === 0 && await stock(X.id) === 7, "La baja por avería descuenta y queda con motivo");
  await throws(() => registerInOut(ctx, { productId: X.id, warehouseId: A.id, direction: "out", quantity: 99, reason: "Pérdida" }), /insuficiente/, "No se da de baja más de lo que hay");
  await throws(() => registerInOut(ctx, { productId: X.id, warehouseId: A.id, direction: "in", quantity: NaN, reason: "x" }), /mayor que cero/, "Cantidad inválida rechazada");

  // ── Deshacer
  const mv = await transferProducts(ctx, { fromWarehouseId: A.id, toWarehouseId: B.id, lines: [{ productId: X.id, quantity: 4 }], mode: "now" });
  const un = await Promise.allSettled([reverseTransfer(ctx, mv.id), reverseTransfer(ctx, mv.id)]);
  ok(un.filter((x) => x.status === "fulfilled").length === 1 && await qtyAt(ctx, X.id, a) === 7 && await qtyAt(ctx, X.id, b) === 0, "Deshacer un traslado dos veces a la vez solo cuenta una");
  const lm = await transferProducts(ctx, { fromWarehouseId: V.id, toWarehouseId: A.id, lines: [{ productId: L.id, quantity: 2 }], mode: "now" });
  await reverseTransfer(ctx, lm.id);
  ok(await lotAt(v) === "L2:5", "Deshacer devuelve el mismo lote");
  const gone = await transferProducts(ctx, { fromWarehouseId: A.id, toWarehouseId: B.id, lines: [{ productId: X.id, quantity: 4 }], mode: "now" });
  await registerInOut(ctx, { productId: X.id, warehouseId: B.id, direction: "out", quantity: 4, reason: "Consumo interno" });
  await throws(() => reverseTransfer(ctx, gone.id), /insuficiente/, "No se deshace si la mercancía ya no está");
  await registerInOut(ctx, { productId: X.id, warehouseId: B.id, direction: "in", quantity: 4, reason: "Sobrante" });
  await reverseTransfer(ctx, gone.id);
  ok(await qtyAt(ctx, X.id, a) === 7, "Y se puede reintentar cuando vuelve a estar");

  // ── Conteo con movimientos en medio
  await registerInOut(ctx, { productId: X.id, warehouseId: A.id, direction: "out", quantity: 1, reason: "Venta" });
  const before = await qtyAt(ctx, R.id, a);
  await throws(() => applyPhysicalCount(ctx, A.id, [{ productId: R.id, counted: 50, expected: before }, { productId: X.id, counted: 7, expected: 7 }]), /mientras contabas/, "El conteo avisa si algo se movió mientras se contaba");
  ok(await qtyAt(ctx, R.id, a) === before, "Y no aplica nada a medias");
  ok((await applyPhysicalCount(ctx, A.id, [{ productId: X.id, counted: 5, expected: 6 }])).adjusted === 1, "Con los datos al día el conteo se aplica");

  // ── Archivar y reglas
  const E = await createWarehouse(ctx, { name: "Temporal", code: "TMP" });
  await ctx.db.reorderRule.create({ data: { organizationId: o.id, productId: X.id, locationId: b, minQty: 5, maxQty: 10, action: "TRANSFER", sourceLocationId: E.stockLocationId } });
  await archiveWarehouse(ctx, E.id);
  const rr = await runReplenishment(ctx);
  ok(rr.length === 1 && /archivada/.test(rr[0].skipped ?? ""), "Una regla con bodega archivada se omite con motivo", JSON.stringify(rr));
  await registerInOut(ctx, { productId: X.id, warehouseId: A.id, direction: "out", quantity: 1, reason: "Muestra" });
  ok(await qtyAt(ctx, X.id, a) === 4, "Y no bloquea los movimientos del producto");
  await throws(() => transferProducts(ctx, { fromWarehouseId: A.id, toWarehouseId: E.id, lines: [{ productId: X.id, quantity: 1 }], mode: "now" }), /activos/, "No se traslada a una bodega archivada");
  await restoreWarehouse(ctx, E.id);
  await throws(() => createTransfer(ctx, { operationTypeId: rec.id, srcLocationId: transit.id, lines: [{ productId: X.id, quantity: 1 }] }), /tránsito/, "Nadie puede sacar a mano mercancía en tránsito");

  // ── Cuadre final
  const [quants, moves, internal, prods, lq] = await Promise.all([ctx.db.stockQuant.findMany(), ctx.db.stockMovement.findMany(), ctx.db.location.findMany({ where: { kind: "INTERNAL" } }), ctx.db.product.findMany(), ctx.db.lotQuant.findMany()]);
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  ok(quants.every((x) => Number(x.quantity) >= 0) && lq.every((x) => Number(x.quantity) >= 0), "Ninguna existencia ni lote quedó negativo");
  ok(quants.every((x) => r3(moves.filter((m) => m.productId === x.productId).reduce((s, m) => s + (m.toLocationId === x.locationId ? Number(m.quantity) : 0) - (m.fromLocationId === x.locationId ? Number(m.quantity) : 0), 0)) === Number(x.quantity)), "Cada saldo = entradas − salidas del Kardex (incluido lo que va en camino)");
  ok(prods.every((x) => r3(quants.filter((y) => y.productId === x.id && internal.some((l) => l.id === y.locationId)).reduce((s, y) => s + Number(y.quantity), 0)) === Number(x.stock)), "El total de cada producto = suma de sus bodegas");
  await prisma.organization.delete({ where: { id: o.id } });
  console.log(`\nEscenarios de inventario: ${pass} ✓ · ${fail} ✗`);
  if (fail) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
