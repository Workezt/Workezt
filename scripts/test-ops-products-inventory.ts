import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { ensureBaseRoles, applyTemplate } from "@/lib/templates/apply";
import { adjustMany, adjustStock, createTransfer, createWarehouse, operationType, qtyAt, registerInOut, setMainWarehouse, validateTransfer } from "@/lib/apps/stock";
import { createProduct, setProductActive, updateProduct } from "@/lib/apps/inventory";
import { applyPhysicalCount } from "@/lib/apps/counts";
import { createPurchaseOrder, createReceipt } from "@/lib/apps/purchasing";
import { parseTemplate, saveFamily, specsFromForm, templateToText } from "@/lib/apps/families";
import { lotExpired } from "@/lib/apps/lots";
import { convertUnits, toStockUnits } from "@/lib/apps/units";

/**
 * Revisión de Productos e Inventario: creación todo-o-nada, existencia inicial sin almacén, lotes vencidos,
 * conteos y ajustes en una transacción (y concurrentes), recepción de compra atómica, series duplicadas,
 * reglas de la ficha (proveedor, familia, archivar) y los campos nuevos (UNSPSC, INC, INVIMA, lote obligatorio).
 */
let n = 0;
const ok = (m: string) => { n++; console.log(`✔ ${m}`); };
async function rejects(p: Promise<unknown>, re: RegExp, m: string) {
  await assert.rejects(p, (e: Error & { errors?: Record<string, string> }) => { const t = e.message + " " + Object.values(e.errors ?? {}).join(" "); if (!re.test(t)) console.error("   ↳ recibido:", t); return re.test(t); }, m);
  ok(m);
}
const num = (v: unknown) => Number(v ?? 0);
const day = (offset: number) => new Date(Date.now() + offset * 86400_000);

async function org(slug: string) {
  await prisma.organization.deleteMany({ where: { slug } });
  const o = await prisma.organization.create({ data: { slug, name: `Test ${slug}`, status: "ACTIVE" } });
  const u = await prisma.user.upsert({ where: { email: "test-f1@x.co" }, update: {}, create: { email: "test-f1@x.co", name: "Tester", passwordHash: "x" } });
  const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: u.id };
  await ensureBaseRoles(base);
  return { ...base, user: { ...u, isPlatformAdmin: false }, role: { id: "x", key: "OWNER", name: "x" }, can: () => true, restricted: () => false, hasModule: () => true, org: o } as unknown as OrgContext;
}

async function main() {
  const slugs = ["test-opi", "test-opi-b", "test-opi-empty"];
  try {
    const ctx = await org(slugs[0]);
    const other = await org(slugs[1]);
    const empty = await org(slugs[2]);
    await applyTemplate(ctx, "manufacturing");
    const wh = await createWarehouse(ctx, { code: "PPAL", name: "Principal" });
    await setMainWarehouse(ctx, wh.id); // la existencia inicial entra a la principal
    const loc = wh.stockLocationId!;
    const receipt = async (productId: string, quantity: number, lots?: { name: string; qty: number; expiresAt?: Date | null }[]) => {
      const t = await createTransfer(ctx, { operationTypeId: (await operationType(ctx, wh.id, "RECEIPT")).id, lines: [{ productId, quantity }] });
      const line = await ctx.db.transferLine.findFirstOrThrow({ where: { transferId: t.id } });
      return { t, run: () => validateTransfer(ctx, t.id, undefined, lots ? { lots: { [line.id]: lots } } : {}) };
    };
    const delivery = async (productId: string, quantity: number, lots?: { name: string; qty: number }[]) => {
      const t = await createTransfer(ctx, { operationTypeId: (await operationType(ctx, wh.id, "DELIVERY")).id, lines: [{ productId, quantity }] });
      const line = await ctx.db.transferLine.findFirstOrThrow({ where: { transferId: t.id } });
      return { t, run: () => validateTransfer(ctx, t.id, undefined, lots ? { lots: { [line.id]: lots } } : {}) };
    };

    // ── 2 y 3: creación todo o nada, existencia inicial sin almacén ──
    await rejects(createProduct(empty, { sku: "X1", name: "Sin bodega", stock: 5 }), /No hay un almacén activo/, "Existencia inicial sin almacén: error claro en vez de omitirla");
    assert.equal(await empty.db.product.count(), 0, "no queda el producto creado a medias");
    ok("El producto no se crea si la existencia inicial no se puede registrar (reintento sin duplicados)");
    assert.ok(await createProduct(empty, { sku: "X1", name: "Sin bodega" }), "sin existencia inicial sí se crea");
    const fam = await saveFamily(ctx, { name: "Ropa", template: "Talla*: S, M, L\nColor" });
    const shirt = await createProduct(ctx, { sku: "CAM", name: "Camiseta", cost: 1000, stock: 7 }, { family: { familyId: fam.id, specs: { talla: "M" } } });
    assert.equal(num(shirt.stock), 7);
    assert.equal(shirt.familyId, fam.id);
    assert.deepEqual(shirt.specs, { talla: "M" });
    const initMove = await ctx.db.stockMovement.findFirstOrThrow({ where: { productId: shirt.id } });
    assert.equal(num(initMove.unitCost), 1000, "el movimiento guarda el costo del momento");
    ok("Producto, familia y existencia inicial quedan juntos; el Kardex guarda el costo unitario");
    await rejects(createProduct(ctx, { sku: "CAM", name: "Camiseta otra vez", stock: 3 }), /SKU ya existe/, "Un reintento no duplica el producto");
    await rejects(createProduct(ctx, { sku: "NEG", name: "Negativo", stock: -2 }), /no puede ser negativa/, "La existencia inicial no puede ser negativa");

    // ── 8: proveedor de la empresa, familia (lista y obligatoria) ──
    const supOther = await other.db.supplier.create({ data: { organizationId: other.orgId, name: "Proveedor ajeno" } });
    await rejects(createProduct(ctx, { sku: "SUPX", name: "Con proveedor ajeno", defaultSupplierId: supOther.id }), /proveedor de la lista/, "No se asigna un proveedor de otra empresa (crear)");
    await rejects(updateProduct(ctx, shirt.id, { sku: "CAM", name: "Camiseta", defaultSupplierId: supOther.id }), /proveedor de la lista/, "No se asigna un proveedor de otra empresa (editar)");
    const fields = parseTemplate("Talla*: S, M, L\nPeso (kg)#*\nColor");
    assert.equal(fields[0].required, true); assert.equal(fields[0].type, "select");
    assert.equal(fields[1].type, "number"); assert.equal(fields[1].required, true); assert.equal(fields[1].unit, "kg"); assert.equal(fields[1].label, "Peso");
    assert.equal(fields[2].required, undefined);
    assert.deepEqual(parseTemplate(templateToText(fields)), fields, "la plantilla ida y vuelta conserva lo obligatorio");
    ok("Plantilla de familia: «*» marca una característica obligatoria y se conserva al editar");
    const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
    await rejects(specsFromForm(ctx, fam.id, fd({ "spec:color": "Rojo" })), /Talla es obligatoria/, "Característica obligatoria vacía: no se guarda");
    await rejects(specsFromForm(ctx, fam.id, fd({ "spec:talla": "XXL" })), /elige una de las opciones/, "Valor de lista fuera de las opciones: no se guarda");
    assert.deepEqual(await specsFromForm(ctx, fam.id, fd({ "spec:talla": "m", "spec:color": "Rojo" })), { talla: "M", color: "Rojo" });
    ok("Valor de lista válido (sin importar mayúsculas) se guarda con la opción exacta");

    // ── Ficha nueva: UNSPSC, INC, INVIMA, empaque de compra, máximo y días de entrega ──
    await rejects(createProduct(ctx, { sku: "U1", name: "Mal UNSPSC", unspscCode: "1234" }), /UNSPSC tiene 8 dígitos/, "UNSPSC con menos de 8 dígitos: error");
    await rejects(createProduct(ctx, { sku: "U2", name: "Mal INC", incRate: 5 }), /0, 4, 8 o 16/, "INC solo 0, 4, 8 o 16 %");
    await rejects(createProduct(ctx, { sku: "U3", name: "Mal máximo", minStock: 10, maxStock: 5 }), /máximo no puede ser menor/, "Stock máximo menor que el mínimo: error");
    await rejects(createProduct(ctx, { sku: "U4", name: "Mal empaque", purchaseFactor: 0 }), /más de cero/, "Unidades por empaque deben ser más de cero");
    const milk = await createProduct(ctx, {
      sku: "LECHE", name: "Leche entera", unspscCode: "50131700", incRate: 8, invimaCode: "RSA-0001234-2024", requiresLotExpiry: true,
      purchaseUnit: "Caja", purchaseFactor: 12, minStock: 10, maxStock: 100, leadTimeDays: 3,
    });
    assert.equal(milk.unspscCode, "50131700"); assert.equal(num(milk.incRate), 8); assert.equal(milk.invimaCode, "RSA-0001234-2024");
    assert.equal(milk.purchaseUnit, "Caja"); assert.equal(num(milk.purchaseFactor), 12); assert.equal(num(milk.maxStock), 100); assert.equal(milk.leadTimeDays, 3);
    assert.equal(milk.tracking, "lot", "lote y vencimiento obligatorios ⇒ seguimiento por lotes");
    ok("Ficha con UNSPSC, INC 8 %, INVIMA, caja x 12, máximo y días de entrega; lote obligatorio activa el seguimiento por lotes");

    // ── Contenido y conversión de medidas: rollo de 100 m, frasco de 500 ml ──
    const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
    near(convertUnits(1, "M", "CM"), 100); near(convertUnits(2500, "ML", "L"), 2.5); near(convertUnits(1, "KG", "G"), 1000); near(convertUnits(1, "DOC", "UND"), 12);
    assert.equal(convertUnits(1, "M", "KG"), null); assert.equal(convertUnits(1, "ROLLO", "M"), null);
    const roll = await createProduct(ctx, { sku: "ROLLO", name: "Cable en rollo", unit: "ROLLO", price: 350_000, contentQty: 100, contentUnit: "metros" });
    assert.equal(roll.contentUnit, "M"); assert.equal(num(roll.contentQty), 100);
    const rollIn = { unit: roll.unit, contentQty: num(roll.contentQty), contentUnit: roll.contentUnit };
    near(350_000 * toStockUnits(rollIn, 1, "M")!, 3500); near(350_000 * toStockUnits(rollIn, 1, "CM")!, 35);
    assert.equal(toStockUnits(rollIn, 1, "KG"), null); assert.equal(toStockUnits({ unit: "ROLLO" }, 1, "M"), null);
    near(12_000 * toStockUnits({ unit: "BOT", contentQty: 500, contentUnit: "ML" }, 250, "ML")!, 6000);
    ok("Rollo de 100 m a $350.000: el metro vale $3.500 y el centímetro $35; 250 ml de un frasco de 500 valen la mitad");
    await rejects(createProduct(ctx, { sku: "C1", name: "Sin medida", unit: "ROLLO", contentQty: 100 }), /en qué medida/, "Contenido sin medida: error");
    await rejects(createProduct(ctx, { sku: "C2", name: "Sin cantidad", unit: "ROLLO", contentUnit: "M" }), /cuánto trae/, "Contenido sin cantidad: error");
    await rejects(createProduct(ctx, { sku: "C3", name: "En cero", unit: "ROLLO", contentQty: 0, contentUnit: "M" }), /más de cero/, "Contenido en cero: error");
    await rejects(createProduct(ctx, { sku: "C4", name: "Redundante", unit: "M", contentQty: 100, contentUnit: "CM" }), /se convierte solo/, "Contenido en la misma magnitud de la unidad: error");

    // Recepción de proveedor con lote y vencimiento obligatorios
    await rejects((await receipt(milk.id, 24)).run(), /exige lote y fecha de vencimiento/, "Recepción sin lote de un producto que lo exige: error");
    await rejects((await receipt(milk.id, 24, [{ name: "L-SIN", qty: 24 }])).run(), /exige fecha de vencimiento/, "Recepción con lote pero sin vencimiento: error");
    await (await receipt(milk.id, 24, [{ name: "L-OK", qty: 24, expiresAt: day(20) }])).run();
    assert.equal(await qtyAt(ctx, milk.id, loc), 24);
    ok("Con lote y vencimiento la recepción entra");

    // ── 8: lote existente sin vencimiento toma el que se escribe al recibir ──
    const resin = await createProduct(ctx, { sku: "RES", name: "Resina", tracking: "lot" });
    await (await receipt(resin.id, 5, [{ name: "R-1", qty: 5 }])).run();
    assert.equal((await ctx.db.stockLot.findFirstOrThrow({ where: { productId: resin.id, name: "R-1" } })).expiresAt, null);
    const exp = day(60);
    await (await receipt(resin.id, 5, [{ name: "R-1", qty: 5, expiresAt: exp }])).run();
    assert.equal((await ctx.db.stockLot.findFirstOrThrow({ where: { productId: resin.id, name: "R-1" } })).expiresAt?.getTime(), exp.getTime());
    ok("Recibir en un lote existente sin vencimiento le pone la fecha escrita");

    // ── 4: lotes vencidos no salen al cliente ni a producción ──
    const yog = await createProduct(ctx, { sku: "YOG", name: "Yogur", tracking: "lot" });
    await (await receipt(yog.id, 10, [{ name: "Y-OLD", qty: 6, expiresAt: day(-3) }, { name: "Y-NEW", qty: 4, expiresAt: day(30) }])).run();
    assert.equal(lotExpired(day(-3)), true); assert.equal(lotExpired(day(1)), false);
    await rejects((await delivery(yog.id, 2, [{ name: "Y-OLD", qty: 2 }])).run(), /Y-OLD de Yogur venció el/, "Un lote vencido elegido a mano no sale al cliente");
    await (await delivery(yog.id, 3)).run();
    const newLot = await ctx.db.stockLot.findFirstOrThrow({ where: { productId: yog.id, name: "Y-NEW" } });
    const oldLot = await ctx.db.stockLot.findFirstOrThrow({ where: { productId: yog.id, name: "Y-OLD" } });
    assert.equal(num((await ctx.db.lotQuant.findFirst({ where: { lotId: newLot.id, locationId: loc } }))?.quantity), 1);
    assert.equal(num((await ctx.db.lotQuant.findFirst({ where: { lotId: oldLot.id, locationId: loc } }))?.quantity), 6);
    ok("FEFO automático al cliente salta el lote vencido aunque venza primero");
    await rejects((await delivery(yog.id, 3)).run(), /solo queda existencia vencida: lote Y-OLD \(venció el/, "Solo queda vencido: mensaje con el lote y su fecha");
    const prodLoc = await ctx.db.location.findFirstOrThrow({ where: { kind: "PRODUCTION" } });
    const consume = await createTransfer(ctx, { operationTypeId: (await operationType(ctx, wh.id, "MANUFACTURING")).id, srcLocationId: loc, destLocationId: prodLoc.id, lines: [{ productId: yog.id, quantity: 2 }] });
    await rejects(validateTransfer(ctx, consume.id), /vencida/, "Tampoco va a producción");
    await registerInOut(ctx, { productId: yog.id, warehouseId: wh.id, direction: "out", quantity: 6, reason: "Vencido" });
    assert.equal(num((await ctx.db.lotQuant.findFirst({ where: { lotId: oldLot.id, locationId: loc } }))?.quantity), 0);
    ok("La baja por vencimiento sí saca el lote vencido");

    // ── 7: la misma serie recibida dos veces a la vez solo entra una ──
    const phone = await createProduct(ctx, { sku: "CEL", name: "Celular", tracking: "serial" });
    const [r1, r2] = [await receipt(phone.id, 1, [{ name: "SN-1", qty: 1 }]), await receipt(phone.id, 1, [{ name: "SN-1", qty: 1 }])];
    const race = await Promise.allSettled([r1.run(), r2.run()]);
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1, "solo una recepción de la serie");
    const lost = (race.find((r) => r.status === "rejected") as PromiseRejectedResult).reason;
    assert.match(String(lost?.errors?.lots ?? lost?.message ?? ""), /ya está en inventario|cambió mientras validabas/, String(lost?.message));
    assert.equal(await qtyAt(ctx, phone.id, loc), 1);
    ok("Dos recepciones simultáneas de la misma serie: entra una, la otra se detiene");

    // ── 5: ajustes y conteos en una transacción, con la existencia revisada adentro ──
    const bolt = await createProduct(ctx, { sku: "TOR", name: "Tornillo", stock: 5 });
    const nut = await createProduct(ctx, { sku: "TUE", name: "Tuerca", stock: 20 });
    const race2 = await Promise.allSettled([adjustStock(ctx, bolt.id, loc, 10, "Ajuste A"), adjustStock(ctx, bolt.id, loc, 8, "Ajuste B")]);
    const won = race2.filter((r) => r.status === "fulfilled");
    assert.equal(won.length, 1, "un ajuste gana, el otro se detiene");
    const final = await qtyAt(ctx, bolt.id, loc);
    assert.ok(final === 10 || final === 8, `la existencia queda en lo que dijo el ganador, no en la suma (${final})`);
    assert.match(String((race2.find((r) => r.status === "rejected") as PromiseRejectedResult).reason?.errors?.stale ?? ""), /cambió mientras ajustabas/);
    ok("Dos ajustes al mismo tiempo no se suman ni se pisan: el segundo avisa que la existencia cambió");
    await adjustStock(ctx, bolt.id, loc, 5);
    // Conteo con una cantidad vista que ya no es la real: nada se aplica (ni la línea que sí cuadraba)
    await rejects(adjustMany(ctx, loc, [{ productId: nut.id, newQty: 25, expected: 20 }, { productId: bolt.id, newQty: 1, expected: 4 }], "Conteo"), /cambió mientras ajustabas/, "Una existencia que cambió detiene todo el ajuste");
    assert.equal(await qtyAt(ctx, nut.id, loc), 20); assert.equal(await qtyAt(ctx, bolt.id, loc), 5);
    ok("Todo o nada: la línea que sí cuadraba tampoco se aplicó");
    await rejects(applyPhysicalCount(ctx, wh.id, [{ productId: nut.id, counted: 25, expected: 20 }, { productId: bolt.id, counted: 1, expected: 4 }]), /Hubo movimientos mientras contabas/, "Conteo con movimientos: no se aplica");
    const count = await applyPhysicalCount(ctx, wh.id, [{ productId: nut.id, counted: 25, expected: 20 }, { productId: bolt.id, counted: 1, expected: 5 }]);
    assert.deepEqual(count, { counted: 2, adjusted: 2, unitsDelta: 1 });
    assert.equal(await qtyAt(ctx, nut.id, loc), 25); assert.equal(await qtyAt(ctx, bolt.id, loc), 1);
    assert.equal(await ctx.db.transfer.count({ where: { origin: { startsWith: "Conteo físico" }, status: "done" } }), 2, "una entrada y una salida");
    assert.equal(await ctx.db.transfer.count({ where: { sourceType: "adjustment", status: { in: ["draft", "waiting", "ready"] } } }), 0, "no quedan ajustes abiertos de los intentos fallidos");
    ok("Conteo con subidas y bajadas se aplica junto (una entrada y una salida, sin documentos colgando)");

    // ── 6: recepción de compra atómica con costo promedio ──
    const sup = await ctx.db.supplier.create({ data: { organizationId: ctx.orgId, name: "Proveedor SAS" } });
    const oil = await createProduct(ctx, { sku: "ACE", name: "Aceite", cost: 100, stock: 10 });
    const po = await createPurchaseOrder(ctx, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: oil.id, description: "Aceite", quantity: 10, unitPrice: 250, discountPct: 20, taxRate: 19 }] }); // neto 200
    await ctx.db.purchaseOrder.update({ where: { id: po.id }, data: { status: "purchase" } });
    const rec = (await createReceipt(ctx, po.id))!;
    // Si la orden desaparece a mitad de camino, el gancho falla y la mercancía tampoco entra
    const ghost = await createTransfer(ctx, { operationTypeId: rec.operationTypeId, lines: [{ productId: oil.id, quantity: 4 }], sourceType: "purchase_order", sourceId: "no-existe" });
    await assert.rejects(validateTransfer(ctx, ghost.id));
    assert.equal(await qtyAt(ctx, oil.id, loc), 10, "no entró nada");
    assert.notEqual((await ctx.db.transfer.findUniqueOrThrow({ where: { id: ghost.id } })).status, "done", "la recepción sigue abierta");
    ok("Si la orden de compra no se puede actualizar, la recepción no entra (todo en una transacción)");
    await validateTransfer(ctx, rec.id);
    const poAfter = await ctx.db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id }, include: { lines: true } });
    assert.equal(num(poAfter.lines[0].receivedQty), 10);
    assert.equal(poAfter.receiptStatus, "full");
    assert.equal(num((await ctx.db.product.findUniqueOrThrow({ where: { id: oil.id } })).cost), 150, "(10×100 + 10×200) / 20");
    const recMove = await ctx.db.stockMovement.findFirstOrThrow({ where: { transferId: rec.id } });
    assert.equal(num(recMove.unitCost), 200, "en compras el Kardex guarda el precio neto de la orden (250 − 20 %)");
    assert.equal(await createReceipt(ctx, po.id), null, "«Generar recepción» ya no recibe lo mismo otra vez");
    ok("Recepción de compra: recibido, estado y costo promedio (150) quedan juntos; no se puede recibir dos veces");

    // ── 8: archivar con existencias, transferencias abiertas o reglas ──
    await rejects(setProductActive(ctx, nut.id, false), /ajusta la existencia a 0/, "No se archiva con existencias");
    await adjustStock(ctx, nut.id, loc, 0);
    const open = await receipt(nut.id, 2);
    await rejects(setProductActive(ctx, nut.id, false), /transferencia abierta/, "No se archiva con transferencias abiertas");
    await ctx.db.transfer.update({ where: { id: open.t.id }, data: { status: "canceled" } });
    const rule = await ctx.db.reorderRule.create({ data: { organizationId: ctx.orgId, productId: nut.id, locationId: loc, minQty: 1, maxQty: 5 } });
    await rejects(setProductActive(ctx, nut.id, false), /reabastecimiento/, "No se archiva con reglas de reabastecimiento");
    await ctx.db.reorderRule.delete({ where: { id: rule.id } });
    await setProductActive(ctx, nut.id, false);
    assert.equal((await ctx.db.product.findUniqueOrThrow({ where: { id: nut.id } })).active, false);
    ok("Sin existencias, documentos ni reglas sí se archiva");

    console.log(`\n✔ Productos e inventario: ${n} comprobaciones`);
  } finally {
    await prisma.organization.deleteMany({ where: { slug: { in: slugs } } });
  }
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
