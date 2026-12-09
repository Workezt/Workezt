import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { ensureBaseRoles, applyTemplate } from "@/lib/templates/apply";
import {
  adjustStock, archiveWarehouse, cancelTransfer, closeTransit, createTransfer, createWarehouse, defaultWarehouse, operationType, qtyAt,
  registerInOut, restoreWarehouse, reverseTransfer, setMainWarehouse, transferProducts, validateTransfer,
} from "@/lib/apps/stock";
import { applyPhysicalCount } from "@/lib/apps/counts";
import { createProduct, updateProduct } from "@/lib/apps/inventory";
import { lotStock } from "@/lib/apps/lots";
import { stockAt, totalOf } from "@/lib/apps/stock-at";
import { forecastAt, runReplenishment, suggestedReplenishment } from "@/lib/apps/replenishment";
import { addComboItem, assembleKits, comboDetail, disassembleKits, setComboMode } from "@/lib/apps/combos";
import { linkVariants, unlinkVariant, variantSummary } from "@/lib/apps/variants";
import { addPackPrice, bestPriceFor, packPrices, priceHistory } from "@/lib/apps/pricing";

/**
 * Revisión a fondo de Inventario y Productos: lotes/series (FEFO, series únicas, tránsito, conteo),
 * backorders y cancelaciones (reservas), reversas, almacenes, kits, variantes, precios por paquete,
 * existencias a una fecha y reabastecimiento. Al final cuadra todo: movimientos = existencias = lotes = caché.
 */
const SLUG = "test-inv-deep";
const EMAILS = ["admin@test-inv-deep.local", "otro@test-inv-deep.local"];
let n = 0;
const ok = (m: string) => { n++; console.log(`✔ ${m}`); };
const r3 = (v: number) => Math.round(v * 1000) / 1000;
async function rejects(p: Promise<unknown>, re: RegExp, m: string) { await assert.rejects(p, (e: Error) => re.test(e.message) || re.test(JSON.stringify((e as { errors?: unknown }).errors ?? "")), m); ok(m); }

async function main() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Test inventario a fondo", status: "ACTIVE" } });
  const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
  try {
    await ensureBaseRoles(base);
    const role = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const [admin, otro] = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Admin", "Otro"][i], passwordHash: "x" } })));
    for (const u of [admin, otro]) await base.db.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
    const A = { ...base, actorId: admin.id, can: () => true } as ExecContext;
    const O = { ...base, actorId: otro.id, can: (p: string) => p !== "org.users.manage" } as ExecContext;
    await applyTemplate(A as never, "manufacturing").catch(() => {});

    const wh = await createWarehouse(A, { code: "PRI", name: "Principal" });
    const b2 = await createWarehouse(A, { code: "B2", name: "Bodega dos" });
    await setMainWarehouse(A, wh.id); // la plantilla de manufactura pudo crear otra
    const L = wh.stockLocationId!, L2 = b2.stockLocationId!;
    const op = async (w: { id: string }, k: string) => (await operationType(A, w.id, k)).id;
    const receive = async (productId: string, quantity: number, lots?: { name: string; qty: number; expiresAt?: Date }[], w = wh) => {
      const t = await createTransfer(A, { operationTypeId: await op(w, "RECEIPT"), lines: [{ productId, quantity }] });
      const line = await A.db.transferLine.findFirstOrThrow({ where: { transferId: t.id } });
      await validateTransfer(A, t.id, undefined, lots ? { lots: { [line.id]: lots } } : {});
      return t;
    };
    const deliver = async (productId: string, quantity: number, lots?: { name: string; qty: number }[]) => {
      const t = await createTransfer(A, { operationTypeId: await op(wh, "DELIVERY"), lines: [{ productId, quantity }] });
      const line = await A.db.transferLine.findFirstOrThrow({ where: { transferId: t.id } });
      await validateTransfer(A, t.id, undefined, lots ? { lots: { [line.id]: lots } } : {});
      return A.db.transferLine.findFirstOrThrow({ where: { transferId: t.id } });
    };
    const lotAt = async (productId: string, name: string, loc = L) => {
      const lot = await A.db.stockLot.findFirst({ where: { productId, name } });
      return lot ? Number((await A.db.lotQuant.findFirst({ where: { lotId: lot.id, locationId: loc } }))?.quantity ?? 0) : 0;
    };

    // ── 1. Lotes: FEFO no despacha vencidos al cliente si hay lotes vigentes ──
    const leche = await createProduct(A, { sku: "LCH", name: "Leche en polvo", tracking: "lot", unit: "UND", cost: 1000, price: 2000 });
    await receive(leche.id, 30, [
      { name: "VENCIDO", qty: 5, expiresAt: new Date("2020-01-31") },
      { name: "PRONTO", qty: 10, expiresAt: new Date("2099-01-31") },
      { name: "LEJOS", qty: 15, expiresAt: new Date("2099-12-31") },
    ]);
    let line = await deliver(leche.id, 8);
    assert.deepEqual((line.lots as { name: string; qty: number }[]).map((x) => [x.name, x.qty]), [["PRONTO", 8]]);
    assert.equal(await lotAt(leche.id, "VENCIDO"), 5);
    ok("FEFO al cliente: salen primero los lotes vigentes que vencen antes; el vencido no se despacha");
    // Una baja por vencimiento (salida a ajustes) sí toma primero el vencido
    await registerInOut(A, { productId: leche.id, warehouseId: wh.id, direction: "out", quantity: 5, reason: "Vencido" });
    assert.equal(await lotAt(leche.id, "VENCIDO"), 0);
    ok("Baja por vencimiento: toma primero el lote vencido");
    // Si solo quedan vencidos, al cliente salen (el inventario no queda descuadrado)
    line = await deliver(leche.id, 17);
    assert.equal(await qtyAt(A, leche.id, L), 0);
    assert.equal((await lotStock(A, leche.id)).untracked, 0);
    ok("Lotes: despachar todo deja lotes y existencia en cero, sin parte «sin lote» negativa");

    // ── 2. Series únicas ──
    const tel = await createProduct(A, { sku: "TEL", name: "Teléfono", tracking: "serial" });
    await receive(tel.id, 2, [{ name: "SN1", qty: 1 }, { name: "SN2", qty: 1 }]);
    await rejects(receive(tel.id, 1, [{ name: "sn1", qty: 1 }]), /ya está en inventario/, "Serie repetida (sin importar mayúsculas) no vuelve a entrar");
    await rejects(receive(tel.id, 2, [{ name: "SN9", qty: 1 }, { name: "SN9", qty: 1 }]), /repetid/, "Serie repetida en la misma entrada se rechaza");
    await rejects(deliver(tel.id, 1.5), /entera/, "Serie: cantidad fraccionada se rechaza");
    await deliver(tel.id, 1, [{ name: "SN1", qty: 1 }]);
    await receive(tel.id, 1, [{ name: "SN1", qty: 1 }]);
    assert.equal(await lotAt(tel.id, "SN1"), 1);
    ok("Serie vendida puede volver a entrar (devolución del cliente)");

    // ── 3. Lotes en tránsito con llegada parcial y devolución al origen ──
    await receive(leche.id, 10, [{ name: "T1", qty: 6, expiresAt: new Date("2099-05-01") }, { name: "T2", qty: 4, expiresAt: new Date("2099-06-01") }]);
    const tr = await transferProducts(A, { fromWarehouseId: wh.id, toWarehouseId: b2.id, lines: [{ productId: leche.id, quantity: 8 }], mode: "transit" });
    assert.ok(tr.arrivalId);
    const arrLine = await A.db.transferLine.findFirstOrThrow({ where: { transferId: tr.arrivalId! } });
    await rejects(validateTransfer(A, tr.arrivalId!, { [arrLine.id]: 3 }, { lots: { [arrLine.id]: [{ name: "T2", qty: 3 }] } }), /vienen 2 del lote T2/, "Llegada: no se reciben más unidades de un lote que las despachadas");
    const v = await validateTransfer(A, tr.arrivalId!, { [arrLine.id]: 5 });
    assert.ok(v.backorderId);
    assert.equal(await lotAt(leche.id, "T1", L2), 5);
    await closeTransit(A, v.backorderId!, "return");
    assert.equal(await lotAt(leche.id, "T1", L) + await lotAt(leche.id, "T2", L), 5);
    assert.equal(await qtyAt(A, leche.id, L), 5);
    ok("Tránsito con lotes: llega parcial (FEFO de lo despachado) y lo que falta vuelve al origen con sus lotes");

    // ── 4. Conteo físico de un producto con lotes ──
    await applyPhysicalCount(A, wh.id, [{ productId: leche.id, counted: 3, expected: 5 }]);
    assert.equal(await qtyAt(A, leche.id, L), 3);
    let ls = await lotStock(A, leche.id, L);
    assert.equal(ls.untracked, 0);
    await applyPhysicalCount(A, wh.id, [{ productId: leche.id, counted: 7 }]);
    ls = await lotStock(A, leche.id, L);
    assert.equal(ls.total, 7); assert.equal(ls.untracked, 0);
    ok("Conteo con lotes: faltante sale de los lotes (FEFO) y sobrante entra como lote nuevo; lotes = existencia");

    // ── 5. Backorder parcial y cancelación: las reservas se liberan ──
    const caja = await createProduct(A, { sku: "CJA", name: "Caja", stock: 10, cost: 500 });
    const d1 = await createTransfer(A, { operationTypeId: await op(wh, "DELIVERY"), lines: [{ productId: caja.id, quantity: 8 }] });
    const d2 = await createTransfer(A, { operationTypeId: await op(wh, "DELIVERY"), lines: [{ productId: caja.id, quantity: 5 }] });
    const st = async (id: string) => (await A.db.transfer.findUniqueOrThrow({ where: { id } })).status;
    assert.equal(await st(d1.id), "ready"); assert.equal(await st(d2.id), "waiting");
    const d1l = await A.db.transferLine.findFirstOrThrow({ where: { transferId: d1.id } });
    const vd = await validateTransfer(A, d1.id, { [d1l.id]: 3 });
    assert.ok(vd.backorderId);
    assert.equal(Number((await A.db.transferLine.findFirstOrThrow({ where: { transferId: vd.backorderId! } })).quantity), 5);
    assert.equal(await qtyAt(A, caja.id, L), 7);
    await cancelTransfer(A, vd.backorderId!);
    assert.equal(await st(d2.id), "ready");
    ok("Backorder: entrega parcial deja lo pendiente; al cancelarlo, la reserva pasa a la siguiente salida");
    await rejects(cancelTransfer(A, d1.id), /validada/, "No se cancela una transferencia validada");
    await cancelTransfer(A, d2.id);

    // ── 6. Reversa de un ajuste con lotes ──
    const adj = await adjustStock(A, leche.id, L, 4, "Merma");
    assert.ok(adj);
    const before = await lotStock(A, leche.id, L);
    await reverseTransfer(A, adj!.id);
    const after = await lotStock(A, leche.id, L);
    assert.equal(after.total, 7); assert.equal(after.untracked, 0);
    assert.equal(before.total, 4);
    await rejects(reverseTransfer(A, adj!.id), /ya se deshizo|Solo se deshacen/, "Una reversa solo se hace una vez");
    ok("Reversa de ajuste con lotes: vuelven los mismos lotes");

    // ── 7. Almacenes: archivar con existencias, principal ──
    await rejects(archiveWarehouse(A, wh.id), /existencias/, "No se archiva un almacén con existencias");
    const b3 = await createWarehouse(A, { code: "B3", name: "Bodega tres" });
    await setMainWarehouse(A, b3.id);
    assert.equal((await defaultWarehouse(A)).id, b3.id);
    await archiveWarehouse(A, b3.id);
    assert.equal((await defaultWarehouse(A)).id, wh.id);
    await rejects(setMainWarehouse(A, b3.id), /Restaura/, "Un almacén archivado no puede ser principal");
    ok("Archivar la bodega principal vacía: la siguiente activa pasa a ser la principal");
    await restoreWarehouse(A, b3.id);
    assert.equal((await defaultWarehouse(A)).id, wh.id);
    await archiveWarehouse(A, b3.id);
    ok("Restaurar una bodega no le quita el puesto de principal a la actual");

    // ── 8. Cambiar el tipo o la trazabilidad de un producto con existencias ──
    const tornillo = await createProduct(A, { sku: "TOR", name: "Tornillo", stock: 4 });
    const baseFields = { sku: "TOR", name: "Tornillo", unit: "UND" };
    await rejects(updateProduct(A, tornillo.id, { ...baseFields, kind: "SERVICE" }), /existencias/, "Un producto con existencias no pasa a servicio (quedarían inmovilizadas)");
    await rejects(updateProduct(A, leche.id, { sku: "LCH", name: "Leche en polvo", kind: "GOODS", tracking: "none" }), /lotes/, "No se quita el seguimiento por lotes mientras haya existencias en lotes");

    // ── 9. Kits preensamblados: desarmar no pierde componentes ──
    const tapa = await createProduct(A, { sku: "TAP", name: "Tapa", stock: 10 });
    const frasco = await createProduct(A, { sku: "FRA", name: "Frasco", stock: 10 });
    const kit = await createProduct(A, { sku: "KIT", name: "Kit frasco", kind: "COMBO", price: 5000 });
    await addComboItem(A, kit.id, tapa.id, 1);
    await addComboItem(A, kit.id, frasco.id, 2);
    assert.equal((await comboDetail(A, kit.id)).buildable, 5);
    await setComboMode(A, kit.id, "assembled");
    await assembleKits(A, kit.id, 3, wh.id);
    assert.equal(await qtyAt(A, kit.id, L), 3); assert.equal(await qtyAt(A, frasco.id, L), 4);
    await A.db.product.update({ where: { id: tapa.id }, data: { kind: "SERVICE" } });
    await rejects(disassembleKits(A, kit.id, 1, wh.id), /servicio|inventario/, "Desarmar con un componente que ya no lleva inventario se rechaza");
    assert.equal(await qtyAt(A, kit.id, L), 3);
    ok("…y los kits armados siguen intactos (no se pierden componentes)");
    await A.db.product.update({ where: { id: tapa.id }, data: { kind: "GOODS" } });
    await disassembleKits(A, kit.id, 1, wh.id);
    assert.equal(await qtyAt(A, kit.id, L), 2); assert.equal(await qtyAt(A, frasco.id, L), 6); assert.equal(await qtyAt(A, tapa.id, L), 8);
    ok("Desarmar: sale el kit y vuelven sus componentes");

    // ── 9b. Kit virtual vendido: al despachar salen sus componentes; entrega parcial cuenta por el más atrasado ──
    const kv = await createProduct(A, { sku: "KV", name: "Kit virtual", kind: "COMBO", price: 9000 });
    await addComboItem(A, kv.id, tapa.id, 1);
    await addComboItem(A, kv.id, frasco.id, 2);
    const cust = await A.db.customer.create({ data: { organizationId: o.id, name: "Cliente kit" } });
    const { createSalesOrder } = await import("@/lib/apps/sales-orders");
    const so = await createSalesOrder(A, { customerId: cust.id, warehouseId: wh.id, lines: [{ productId: kv.id, description: "Kit virtual", quantity: 3, unitPrice: 9000 }] });
    const del = await A.db.transfer.findFirstOrThrow({ where: { sourceType: "sales_order", sourceId: so.id }, include: { lines: true } });
    const byProd = new Map(del.lines.map((l) => [l.productId, l]));
    assert.equal(Number(byProd.get(tapa.id)?.quantity), 3); assert.equal(Number(byProd.get(frasco.id)?.quantity), 6); assert.equal(byProd.has(kv.id), false);
    await validateTransfer(A, del.id, { [byProd.get(tapa.id)!.id]: 3, [byProd.get(frasco.id)!.id]: 2 });
    const sol = await A.db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: so.id } });
    assert.equal(Number(sol.deliveredQty), 1);
    assert.equal((await A.db.salesOrder.findUniqueOrThrow({ where: { id: so.id } })).deliveryStatus, "partial");
    ok("Kit virtual vendido: se despachan sus componentes y lo entregado cuenta por el componente más atrasado");

    // ── 10. Variantes ──
    const camisa = await createProduct(A, { sku: "CAM", name: "Camisa", price: 50000 });
    const camS = await createProduct(A, { sku: "CAM-S", name: "Camisa S", price: 50000, stock: 2 });
    const camM = await createProduct(A, { sku: "CAM-M", name: "Camisa M", price: 55000, stock: 3 });
    await rejects(linkVariants(A, camisa.id, "Talla", [{ id: camS.id, value: "S" }, { id: camM.id, value: "s" }]), /repetidos/, "Variantes con valores repetidos se rechazan");
    await linkVariants(A, camisa.id, "Talla", [{ id: camS.id, value: "S" }, { id: camM.id, value: "M" }]);
    const vs = await variantSummary(A, camisa.id);
    assert.equal(vs.totalStock, 5); assert.equal(vs.minPrice, 50000); assert.equal(vs.maxPrice, 55000);
    await rejects(linkVariants(A, camS.id, "Color", [{ id: tapa.id, value: "Azul" }]), /ya es una variante/, "Una variante no agrupa otras");
    await unlinkVariant(A, camM.id);
    assert.equal((await variantSummary(A, camisa.id)).variants.length, 1);
    ok("Variantes: se vinculan conservando existencias, suman y se desvinculan sin borrar nada");

    // ── 11. Precios por paquete e historial ──
    await rejects(addPackPrice(A, caja.id, { label: "Unidad", qty: 1, totalPrice: 100 }), /2 unidades/, "Un paquete necesita 2 o más unidades");
    await addPackPrice(A, caja.id, { label: "Caja x12", qty: 12, totalPrice: 10000 });
    const packs = await packPrices(A, caja.id);
    assert.equal(packs.length, 1);
    assert.equal(bestPriceFor(13, 1000, [{ qty: 12, totalPrice: 10000 }]), 11000);
    assert.equal(bestPriceFor(13, 800, [{ qty: 12, totalPrice: 10000 }]), 10400); // el paquete no conviene: todo a precio unitario
    await updateProduct(A, caja.id, { sku: "CJA", name: "Caja", price: 1200 });
    assert.equal((await priceHistory(A, caja.id)).length >= 1, true);
    ok("Precios por paquete y el historial registra el cambio de precio");

    // ── 12. Reabastecimiento mín/máx ──
    assert.equal(suggestedReplenishment(2, 5, 20, 6), 18);
    assert.equal(suggestedReplenishment(5, 5, 20, 6), 0);
    const clavo = await createProduct(A, { sku: "CLV", name: "Clavo", stock: 0 });
    await receive(clavo.id, 30, undefined, b2);
    await A.db.reorderRule.create({ data: { organizationId: o.id, productId: clavo.id, locationId: L, minQty: 5, maxQty: 20, multiple: 6, trigger: "MANUAL", action: "TRANSFER", sourceLocationId: L2 } });
    const res = await runReplenishment(A, { manual: true });
    assert.equal(res.length, 1); assert.equal(res[0].qty, 24); assert.ok(res[0].document);
    assert.equal((await forecastAt(A, clavo.id, L)).forecast, 24);
    assert.equal((await runReplenishment(A, { manual: true })).length, 0);
    ok("Reabastecimiento: repone hasta el máximo en múltiplos y no duplica lo que ya viene en camino");

    // ── 13. Existencias a una fecha ──
    const t0 = new Date();
    await new Promise((r) => setTimeout(r, 20));
    await registerInOut(A, { productId: caja.id, warehouseId: wh.id, direction: "in", quantity: 6, reason: "Sobrante" });
    await transferProducts(A, { fromWarehouseId: wh.id, toWarehouseId: b2.id, lines: [{ productId: caja.id, quantity: 4 }], mode: "transit" });
    const then = await stockAt(A, t0);
    assert.equal(totalOf(then.stock.get(caja.id)), 7);
    assert.equal(then.stock.get(caja.id)?.get(wh.id), 7);
    ok("Existencias a una fecha: deshace entradas y traslados en camino posteriores");

    // ── 14. Permisos: otra persona en bodega con responsable no ajusta ──
    const b4 = await createWarehouse(A, { code: "B4", name: "Bodega cuatro", receiverIds: [admin.id] });
    await rejects(registerInOut(O, { productId: caja.id, warehouseId: b4.id, direction: "in", quantity: 1, reason: "x" }), /Solo Admin/, "Bodega con responsable: otra persona no registra entradas");
    await setComboMode(A, kit.id, "assembled");
    await assembleKits(A, kit.id, 1, wh.id);
    await transferProducts(A, { fromWarehouseId: wh.id, toWarehouseId: b4.id, lines: [{ productId: kit.id, quantity: 1 }], mode: "now" });
    await rejects(disassembleKits(O, kit.id, 1, b4.id), /Solo Admin/, "Bodega con responsable: otra persona no desarma kits allí");

    // ── 15. Cuadre final: movimientos = existencias = lotes = caché, sin negativos ni reservas colgadas ──
    const locs = await A.db.location.findMany({ select: { id: true, kind: true } });
    const holds = new Set(locs.filter((l) => l.kind === "INTERNAL" || l.kind === "TRANSIT").map((l) => l.id));
    const moves = await A.db.stockMovement.findMany();
    const bal = new Map<string, number>();
    const add = (k: string, q: number) => bal.set(k, r3((bal.get(k) ?? 0) + q));
    for (const m of moves) {
      if (m.toLocationId && holds.has(m.toLocationId)) add(`${m.productId}|${m.toLocationId}`, Number(m.quantity));
      if (m.fromLocationId && holds.has(m.fromLocationId)) add(`${m.productId}|${m.fromLocationId}`, -Number(m.quantity));
    }
    const quants = await A.db.stockQuant.findMany();
    for (const q of quants) {
      assert.equal(r3(Number(q.quantity)), bal.get(`${q.productId}|${q.locationId}`) ?? 0, `Kardex ≠ existencia en ${q.productId}`);
      assert.ok(Number(q.quantity) >= 0, "Sin existencias negativas");
    }
    for (const [k, v] of bal) if (v !== 0) assert.ok(quants.some((q) => `${q.productId}|${q.locationId}` === k), `Movimientos sin existencia: ${k}`);
    const lotQ = await A.db.lotQuant.findMany();
    for (const q of quants) {
      const inLots = r3(lotQ.filter((x) => x.productId === q.productId && x.locationId === q.locationId).reduce((s, x) => s + Number(x.quantity), 0));
      assert.ok(inLots <= r3(Number(q.quantity)), "Los lotes no suman más que la existencia");
      assert.ok(lotQ.filter((x) => x.productId === q.productId && x.locationId === q.locationId).every((x) => Number(x.quantity) >= 0), "Sin lotes negativos");
    }
    const internal = new Set(locs.filter((l) => l.kind === "INTERNAL").map((l) => l.id));
    for (const p of await A.db.product.findMany({ where: { kind: "GOODS" } })) {
      const sum = r3(quants.filter((q) => q.productId === p.id && internal.has(q.locationId)).reduce((s, q) => s + Number(q.quantity), 0));
      assert.equal(r3(Number(p.stock)), sum, `Caché de ${p.name}`);
    }
    for (const t of await A.db.transfer.findMany({ where: { status: "ready", srcLocationId: { in: [...internal] } }, include: { lines: true } })) {
      for (const l of t.lines) assert.ok(await qtyAt(A, l.productId, t.srcLocationId) >= Number(l.quantity) - Number(l.doneQty), `Reserva sin existencia en ${t.number}`);
    }
    ok("Cuadre: Kardex = existencias, lotes ≤ existencias, caché = suma, sin negativos ni reservas sin respaldo");
    console.log(`\n${n} comprobaciones OK`);
  } finally {
    await prisma.organization.deleteMany({ where: { slug: SLUG } });
    await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
  }
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
