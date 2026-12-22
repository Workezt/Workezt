import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { applyTemplate } from "@/lib/templates/apply";
import { applyStatus } from "@/lib/core/workflow";
import { createReceipt } from "@/lib/apps/purchasing";
import { validateTransfer } from "@/lib/apps/stock";
import { legalPayroll } from "@/lib/apps/payroll";
import {
  cancelDelivery, countGarment, createDotacionPurchase, decide, deliver, dotacionWarehouse, exchangeSize, importWorkbook, loadBoard, openNextPeriod,
  pickPeriod, purchaseText, readWorkbook, saveKit, setPeriodClosed, setupDotacion, dotacionPurchases,
} from "@/lib/apps/dotacion/engine";
import { buildXlsx } from "@/lib/apps/dotacion/xlsx";
import { balance, entitlement, excelDate, key, parseWorkbook, receives, splitArea, threeMonthsFrom } from "@/lib/apps/dotacion/rules";

/**
 * Dotación: derecho (ley, nuevo, voluntaria, dato), kit y necesidad de compra, orden de compra real enlazada y su
 * recepción en la bodega de Dotación, entrega con salida de inventario y elemento en la ficha, anulación (vuelve a
 * bodega), cambio de talla, conteo, cierre y nuevo periodo con el mismo kit, e importación de un Excel generado.
 * Ejecutar: npx tsx --env-file=.env scripts/test-dotacion.ts
 */
const SLUG = "test-dotacion";
const EMAIL = "admin@test-dotacion.local";
const n = (v: unknown) => Number(v ?? 0);
let count = 0;
const ok = (m: string) => { count++; console.log(`✔ ${m}`); };
async function rejects(p: Promise<unknown>, re: RegExp, m: string) {
  await assert.rejects(p, (e: Error) => { const msg = e.message + JSON.stringify((e as { errors?: object }).errors ?? {}); if (!re.test(msg)) console.error(`   got: ${msg}`); return re.test(msg); }, m);
  ok(m);
}
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

async function cleanup() {
  const orgs = await prisma.organization.findMany({ where: { slug: SLUG }, select: { id: true } });
  const w = { where: { organizationId: { in: orgs.map((o) => o.id) } } };
  if (orgs.length) {
    await prisma.dotacionDeliveryLine.deleteMany(w); await prisma.dotacionDelivery.deleteMany(w); await prisma.dotacionPurchase.deleteMany(w);
    await prisma.dotacionPeriodDecision.deleteMany(w); await prisma.dotacionPeriod.deleteMany(w); await prisma.employeeKitItem.deleteMany(w); await prisma.dotacionItem.deleteMany(w);
  }
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: EMAIL } });
}

async function main() {
  // ───────── Reglas puras ─────────
  const smmlv = legalPayroll(2026).minimumWage;
  assert.equal(threeMonthsFrom("2026-11-30"), "2027-02-28");
  assert.equal(entitlement({ salary: 2 * smmlv, hireDate: "2026-01-10" }, "2026-12-20", smmlv), "ley");
  assert.equal(entitlement({ salary: smmlv, hireDate: "2026-09-20" }, "2026-12-20", smmlv), "ley", "el día exacto de los tres meses cuenta");
  assert.equal(entitlement({ salary: smmlv, hireDate: "2026-09-21" }, "2026-12-20", smmlv), "nuevo");
  assert.equal(entitlement({ salary: 2 * smmlv + 1, hireDate: "2020-01-01" }, "2026-12-20", smmlv), "voluntaria");
  assert.equal(entitlement({ salary: null, hireDate: "2020-01-01" }, "2026-12-20", smmlv), "dato");
  assert.equal(entitlement({ salary: smmlv, hireDate: null }, "2026-12-20", smmlv), "dato");
  assert.equal(receives("voluntaria", null, 2), false);
  assert.equal(receives("voluntaria", true, 2), true);
  assert.equal(receives("ley", false, 2), false);
  assert.equal(receives("ley", null, 0), false, "sin prendas no recibe");
  ok("Derecho: hasta 2 SMMLV y 3 meses → ley; menos de 3 meses → nuevo; más de 2 SMMLV → voluntaria; sin salario o ingreso → dato");
  const b0 = balance(new Map([[key("a", "", "M"), 5], [key("a", "", "L"), 2]]), 3, new Map([[key("a", "", "M"), 2], [key("a", "", "L"), -4]]), new Map([[key("a", "", "M"), 1]]));
  assert.deepEqual([b0.pending, b0.inStock, b0.ordered, b0.buy, b0.toBuy.get(key("a", "", "M")), b0.toBuy.get(key("a", "", "L"))], [10, 2, 1, 7, 2, 2]);
  ok("Balance: lo pendiente se cubre con bodega (sin contar negativos), luego en camino, y el resto se compra (más lo que no tiene talla)");
  assert.deepEqual(splitArea("1020 - PLANTA NORTE - PRODUCCION", ["Planta norte"]), { area: "Produccion", code: "1020", site: "Planta norte" });
  assert.equal(excelDate(45658), "2025-01-01");
  assert.equal(excelDate("15/03/2024"), "2024-03-15");
  ok("Excel: el área pierde el código y la sede conocida; fechas como número de serie o texto");

  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Confecciones Prueba", legalName: "Confecciones Prueba SAS", status: "ACTIVE" } });
  try {
    const admin = await prisma.user.create({ data: { email: EMAIL, name: "Admin Dotación", passwordHash: "x" } });
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
    await applyTemplate(base, "manufacturing");
    const owner = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    await base.db.membership.create({ data: { organizationId: o.id, userId: admin.id, roleId: owner.id } });
    const ctx: ExecContext = { ...base, actorId: admin.id };
    const db = ctx.db;

    // ───────── Preparación ─────────
    await setupDotacion(ctx);
    await setupDotacion(ctx);
    const items = await db.dotacionItem.findMany();
    assert.ok(items.length >= 8);
    assert.equal(new Set(items.map((i) => i.name)).size, items.length);
    const wh = (await dotacionWarehouse(ctx))!;
    assert.equal(wh.name, "Dotación");
    const { period: p1 } = await pickPeriod(ctx);
    assert.ok(p1);
    ok(`Primera vez: catálogo de ${items.length} prendas, bodega Dotación y ${`periodo ${p1!.n} de ${p1!.year}`} (repetirlo no duplica)`);
    const deadline = p1!.deadline.toISOString().slice(0, 10);
    const minus = (days: number) => new Date(Date.parse(`${deadline}T00:00:00Z`) - days * 86_400_000);

    const shirt = items.find((i) => i.name === "Camisa de cuello")!, boots = items.find((i) => i.name === "Botas de seguridad")!, jean = items.find((i) => i.name === "Jean")!;
    assert.ok(shirt.hasCut && !boots.hasCut);
    const emp = (name: string, d: object) => db.employee.create({ data: { organizationId: o.id, name, ...d } });
    const ana = await emp("Ana Ruiz", { sex: "F", salaryAmount: 1_500_000, hireDate: minus(400), documentNumber: "1010", position: "Operaria" });
    const beto = await emp("Beto Paz", { sex: "M", salaryAmount: 1_500_000, hireDate: minus(30), documentNumber: "2020" });
    const caro = await emp("Caro Gil", { sex: "F", salaryAmount: 9_000_000, hireDate: minus(900), documentNumber: "3030" });
    const dani = await emp("Dani Sol", { hireDate: minus(900), documentNumber: "4040" });
    await saveKit(ctx, ana.id, [{ itemId: shirt.id, size: "M", qty: 2 }, { itemId: boots.id, size: "38", qty: 1 }]);
    await saveKit(ctx, beto.id, [{ itemId: boots.id, size: "42", qty: 1 }]);
    await saveKit(ctx, caro.id, [{ itemId: boots.id, size: "37", qty: 1 }]);
    await saveKit(ctx, dani.id, [{ itemId: shirt.id, size: "L", qty: 1 }, { itemId: jean.id, size: "", qty: 1 }]);
    await rejects(saveKit(ctx, ana.id, [{ itemId: shirt.id, size: "99", qty: 1 }]), /no tiene la talla 99/, "El kit no acepta una talla que la prenda no tiene");

    let b = await loadBoard(ctx, p1!.id);
    const P = (id: string) => b.people.find((x) => x.id === id)!;
    assert.deepEqual([P(ana.id).right, P(beto.id).right, P(caro.id).right, P(dani.id).right], ["ley", "nuevo", "voluntaria", "dato"]);
    assert.deepEqual([P(ana.id).receives, P(beto.id).receives, P(caro.id).receives, P(dani.id).receives], [true, true, false, true]);
    ok("Tablero: Ana por ley, Beto nuevo (recibe hasta que TH decida), Caro voluntaria (no recibe salvo que la incluyan), Dani sin salario");
    assert.equal(b.need.byKey.get(key(shirt.id, "DAMA", "M")), 2);
    assert.equal(b.need.byKey.get(key(boots.id, "", "38")), 1);
    assert.equal(b.need.byKey.get(key(boots.id, "", "42")), 1);
    assert.equal(b.need.byKey.get(key(shirt.id, "?", "L")), 1, "Dani no tiene sexo: la camisa queda con corte por definir");
    assert.equal(b.need.noSize, 1, "el jean de Dani no tiene talla");
    assert.ok(P(dani.id).checks.has("ficha") && P(dani.id).checks.has("talla") && P(dani.id).checks.has("salario"));
    assert.ok(P(beto.id).checks.has("ficha"), "a Beto le falta el cargo");
    ok("Necesidad por prenda × corte × talla; sin talla aparte; datos por completar (sexo, talla, salario, cargo)");

    await decide(ctx, p1!.id, beto.id, false, "Ingresó hace un mes");
    await decide(ctx, p1!.id, caro.id, true);
    await rejects(decide(ctx, p1!.id, dani.id, false, ""), /por qué/, "Excluir pide el motivo");
    b = await loadBoard(ctx, p1!.id);
    assert.deepEqual([P(beto.id).receives, P(caro.id).receives], [false, true]);
    ok("Decisión de Talento Humano por periodo: excluye a Beto con motivo e incluye a Caro (voluntaria)");

    // ───────── Compra ─────────
    await rejects(createDotacionPurchase(ctx, p1!.id, { supplier: "Uniformes Andes", groups: [`${shirt.id}~DAMA`, `${shirt.id}~?`] }), /sin sexo definido/, "No se compra una prenda con corte si hay personas sin sexo");
    const po = await createDotacionPurchase(ctx, p1!.id, { supplier: "Uniformes Andes", groups: [`${shirt.id}~DAMA`, `${boots.id}~`], prices: { [`${shirt.id}~DAMA`]: 40_000 } });
    const poLines = await db.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
    assert.equal(poLines.length, 3, "camisa dama M, botas 38 y botas 37 (Caro)");
    assert.equal(poLines.reduce((s, l) => s + n(l.quantity), 0), 4);
    assert.equal(n(poLines.find((l) => l.description.startsWith("Camisa"))!.unitPrice), 40_000);
    assert.equal((await db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).warehouseId, wh.id);
    assert.equal(await db.dotacionPurchase.count({ where: { purchaseOrderId: po.id, periodId: p1!.id } }), 1);
    assert.ok(await db.supplier.findFirst({ where: { name: "Uniformes Andes" } }), "el proveedor nuevo se crea");
    const shirtM = await db.product.findFirstOrThrow({ where: { id: poLines.find((l) => l.description.startsWith("Camisa"))!.productId! } });
    assert.deepEqual(shirtM.variantValues, { Corte: "Dama", Talla: "M" });
    assert.equal(shirtM.parentId, (await db.dotacionItem.findUniqueOrThrow({ where: { id: shirt.id } })).productId);
    b = await loadBoard(ctx, p1!.id);
    assert.equal(b.transit.get(key(shirt.id, "DAMA", "M")), 2);
    assert.equal(b.bal.toBuy.get(key(shirt.id, "DAMA", "M")), undefined, "lo pedido ya no se vuelve a comprar");
    assert.equal(b.bal.ordered, 4);
    const list = await dotacionPurchases(ctx, p1!.id);
    assert.match(purchaseText("Confecciones", list[0]), /Camisa de cuello · Dama \(2\)\nTalla M: 2/);
    ok("Orden de compra real en Compras: variantes corte × talla, precio, proveedor nuevo, enlazada al periodo; queda «en camino» y el texto para WhatsApp");

    await applyStatus(ctx, "purchase_order", po.id, "purchase", "Confirmada");
    if (!(await db.transfer.count({ where: { sourceType: "purchase_order", sourceId: po.id } }))) await createReceipt(ctx, po.id);
    const rec = await db.transfer.findFirstOrThrow({ where: { sourceType: "purchase_order", sourceId: po.id, status: { not: "done" } } });
    await validateTransfer(ctx, rec.id);
    b = await loadBoard(ctx, p1!.id);
    assert.equal(b.stock.get(key(shirt.id, "DAMA", "M")), 2);
    assert.equal(b.transit.get(key(shirt.id, "DAMA", "M")) ?? 0, 0);
    assert.equal(b.bal.inStock, 4);
    ok("Recepción normal de Compras: entra a la bodega de Dotación y deja de estar en camino");

    // ───────── Entrega ─────────
    await rejects(deliver(ctx, { periodId: p1!.id, employeeId: ana.id, lines: [{ itemId: shirt.id, size: "M", qty: 2 }] }), /Falta la firma/, "Entregar pide firma o acta en papel");
    await rejects(deliver(ctx, { periodId: p1!.id, employeeId: ana.id, lines: [{ itemId: shirt.id, size: "M", qty: 3 }], signedOnPaper: true }), /quedan 2/, "No se entrega más de lo pendiente");
    await rejects(deliver(ctx, { periodId: p1!.id, employeeId: beto.id, lines: [{ itemId: boots.id, size: "42", qty: 1 }], signedOnPaper: true }), /no recibe/, "A quien no recibe en el periodo no se le entrega");
    const d1 = await deliver(ctx, { periodId: p1!.id, employeeId: ana.id, lines: [{ itemId: shirt.id, size: "M", qty: 2 }], signedOnPaper: true, note: "Primera" });
    assert.match(d1.number, /^DOT-\d{5}$/);
    b = await loadBoard(ctx, p1!.id);
    assert.equal(b.stock.get(key(shirt.id, "DAMA", "M")) ?? 0, 0);
    assert.deepEqual(P(ana.id).progress, { status: "par", total: 3, done: 2 });
    const assets = await db.employeeAsset.findMany({ where: { employeeId: ana.id } });
    assert.equal(assets.length, 1);
    assert.equal(assets[0].type, "UNIFORME");
    assert.equal(assets[0].serial, d1.number);
    const out = await db.transfer.findFirstOrThrow({ where: { sourceType: "dotacion", sourceId: d1.id } });
    assert.equal(out.status, "done");
    assert.equal((await db.location.findUniqueOrThrow({ where: { id: out.destLocationId } })).kind, "PRODUCTION");
    ok("Entrega: sale de la bodega hacia consumo (Kardex), avance parcial y elemento Uniforme en la ficha del colaborador");

    await cancelDelivery(ctx, d1.id, "Se registró por error");
    b = await loadBoard(ctx, p1!.id);
    assert.equal(b.stock.get(key(shirt.id, "DAMA", "M")), 2);
    assert.equal(P(ana.id).progress.done, 0);
    assert.equal(await db.employeeAsset.count({ where: { employeeId: ana.id } }), 0);
    await rejects(cancelDelivery(ctx, d1.id, "otra vez"), /ya estaba anulada/, "Una entrega se anula una sola vez");
    ok("Anular la entrega: las prendas vuelven a la bodega y salen de la ficha");

    const d2 = await deliver(ctx, { periodId: p1!.id, employeeId: ana.id, lines: [{ itemId: shirt.id, size: "M", qty: 2 }, { itemId: boots.id, size: "39", qty: 1 }], signature: PNG });
    assert.ok(d2.signatureFileId);
    assert.equal((await db.fileObject.findUniqueOrThrow({ where: { id: d2.signatureFileId! } })).mimeType, "image/png");
    b = await loadBoard(ctx, p1!.id);
    assert.equal(b.stock.get(key(boots.id, "", "39")), -1, "sin existencia la entrega deja la talla en negativo (se corrige con un conteo)");
    assert.equal(b.stock.get(key(boots.id, "", "38")), 1);
    assert.equal((await db.employeeKitItem.findFirstOrThrow({ where: { employeeId: ana.id, itemId: boots.id } })).size, "39", "la talla entregada actualiza el kit");
    assert.equal(P(ana.id).progress.status, "ok");
    ok("Entrega con firma en pantalla (PNG), otra talla de la del kit: el kit se actualiza; sin existencia queda en negativo");

    const x = await exchangeSize(ctx, { periodId: p1!.id, employeeId: ana.id, itemId: shirt.id, size: "L" });
    b = await loadBoard(ctx, p1!.id);
    assert.equal(b.stock.get(key(shirt.id, "DAMA", "M")), 2, "la talla M vuelve a la bodega");
    assert.equal(b.stock.get(key(shirt.id, "DAMA", "L")), -2);
    assert.equal((await db.employeeKitItem.findFirstOrThrow({ where: { employeeId: ana.id, itemId: shirt.id } })).size, "L");
    assert.equal(P(ana.id).progress.done, 3, "un cambio no cuenta como prenda nueva entregada");
    assert.equal(await db.employeeAsset.count({ where: { employeeId: ana.id, status: "DEVUELTO" } }), 1);
    await rejects(exchangeSize(ctx, { periodId: p1!.id, employeeId: ana.id, itemId: shirt.id, size: "L" }), /misma talla/, "El cambio pide una talla distinta");
    await rejects(cancelDelivery(ctx, d2.id, "error"), /cambio de talla/, "No se anula la entrega antes que su cambio de talla");
    await cancelDelivery(ctx, x.id, "Le quedó bien la M");
    b = await loadBoard(ctx, p1!.id);
    assert.equal(b.stock.get(key(shirt.id, "DAMA", "M")) ?? 0, 0);
    assert.equal(b.stock.get(key(shirt.id, "DAMA", "L")) ?? 0, 0);
    assert.equal((await db.employeeKitItem.findFirstOrThrow({ where: { employeeId: ana.id, itemId: shirt.id } })).size, "M");
    const x2 = await exchangeSize(ctx, { periodId: p1!.id, employeeId: ana.id, itemId: shirt.id, size: "L" });
    assert.ok(x2.id);
    ok("Cambio de talla: vuelve la anterior y sale la nueva; anular el cambio lo deshace todo");

    // ───────── Conteo ─────────
    b = await loadBoard(ctx, p1!.id);
    await countGarment(ctx, shirt.id, "DAMA", { L: 3, M: 2 }, { L: b.stock.get(key(shirt.id, "DAMA", "L")) ?? 0, M: b.stock.get(key(shirt.id, "DAMA", "M")) ?? 0 }, "Bodega");
    b = await loadBoard(ctx, p1!.id);
    assert.equal(b.stock.get(key(shirt.id, "DAMA", "L")), 3);
    assert.ok(await db.stockMovement.findFirst({ where: { type: "ADJUST", reference: { contains: "Conteo físico" } } }), "el conteo queda como ajuste en el Kardex");
    await rejects(countGarment(ctx, shirt.id, "DAMA", { L: 3 }, { L: 3 }), /No cambiaste/, "Un conteo sin cambios no hace nada");
    await rejects(countGarment(ctx, shirt.id, "DAMA", { L: 9 }, { L: 1 }), /cambió|movimientos/, "Si la existencia cambió mientras contabas, no se aplica");
    ok("Conteo físico por prenda y talla con el ajuste auditado de Inventario");

    // ───────── Cierre y siguiente periodo ─────────
    await setPeriodClosed(ctx, p1!.id, true);
    await rejects(deliver(ctx, { periodId: p1!.id, employeeId: dani.id, lines: [{ itemId: jean.id, size: "32", qty: 1 }], signedOnPaper: true }), /cerrado/, "Un periodo cerrado no admite entregas");
    await setPeriodClosed(ctx, p1!.id, false);
    const p2 = await openNextPeriod(ctx);
    assert.equal(p2.n === 1 ? p2.year === p1!.year + 1 : p2.year === p1!.year && p2.n === p1!.n + 1, true);
    assert.equal((await pickPeriod(ctx)).period!.id, p2.id, "el nuevo periodo queda como actual");
    b = await loadBoard(ctx, p2.id);
    assert.deepEqual(P(ana.id).progress, { status: "pen", total: 3, done: 0 });
    assert.equal(P(ana.id).kit.find((k) => k.itemId === shirt.id)!.size, "L", "el kit pasa al siguiente periodo con las tallas actualizadas");
    assert.equal(P(beto.id).receives, true, "la exclusión era solo del periodo anterior");
    ok("Cerrar y reabrir; abrir el siguiente periodo reutiliza el kit de cada persona");

    // ───────── Importación ─────────
    const file = buildXlsx([
      { name: "Base", rows: [
        ["Base de dotación"], [],
        ["Empresa", "Nombres", "Cédula", "Fecha de ingreso", "Área", "Cargo", "Sexo", "Salario", "Sede", "Camisa cuello", "Botas", "Gorra", "Más de 3 meses"],
        ["Confecciones Prueba SAS", "ANA RUIZ", "1010", "2024-01-15", "1020 - PRODUCCION", "OPERARIA", "F", 1500000, "Planta norte", "S", "40", "U", "SI"],
        ["Confecciones Prueba SAS", "elena mora", "5050", "15/02/2025", "Calidad", "Analista", "F", 1400000, "Planta norte", "ZZ", "37", "U", ""],
        ["Otra Empresa SAS", "Pedro Otro", "6060", "2024-01-01", "", "", "M", 1, "", "M", "40", "", ""],
        ["Confecciones Prueba SAS", "Elena Mora", "5050", "2025-02-15", "", "", "F", 1, "", "M", "", "", ""],
      ] },
      { name: "Notas", rows: [["Sin datos"]] },
    ]);
    const sheets = await readWorkbook(Buffer.from(file));
    assert.equal(sheets.length, 2);
    const parsed = parseWorkbook(sheets);
    assert.equal(parsed.people.length, 3);
    assert.deepEqual(parsed.duplicates, ["Elena Mora"]);
    assert.deepEqual(parsed.skippedSheets, ["Notas"]);
    assert.deepEqual(parsed.garmentHeaders, ["Camisa cuello", "Botas", "Gorra"]);
    assert.equal(parsed.people[0].area, "Produccion");
    assert.equal(parsed.people[1].hireDate, "2025-02-15");
    ok("Lectura del Excel generado: fila de títulos con Nombres y Fecha de ingreso, una columna por prenda, repetidas y hojas sin títulos");

    const dry = await importWorkbook(ctx, sheets, { createPeople: true, createItems: true, dryRun: true });
    assert.deepEqual([dry.created, dry.updated, dry.otherCompany], [1, 1, 1]);
    assert.deepEqual(dry.newItems, ["Gorra"]);
    assert.ok(dry.invalidSizes.some((s) => /ZZ/.test(s)));
    assert.equal(await db.employee.count({ where: { name: "Elena Mora" } }), 0, "la revisión no guarda nada");
    assert.equal(await db.dotacionItem.count({ where: { name: "Gorra" } }), 0);
    const real = await importWorkbook(ctx, sheets, { createPeople: true, createItems: true, dryRun: false });
    assert.deepEqual([real.created, real.updated, real.kits], [1, 1, 2]);
    const gorra = await db.dotacionItem.findFirstOrThrow({ where: { name: "Gorra" } });
    const elena = await db.employee.findFirstOrThrow({ where: { name: "Elena Mora" } });
    assert.equal(elena.documentNumber, "5050");
    assert.equal(elena.hireDate!.toISOString().slice(0, 10), "2025-02-15");
    const ek = await db.employeeKitItem.findMany({ where: { employeeId: elena.id } });
    assert.equal(ek.find((k) => k.itemId === shirt.id)!.size, "", "talla inválida queda por confirmar");
    assert.equal(ek.find((k) => k.itemId === shirt.id)!.cut, "DAMA");
    assert.equal(ek.find((k) => k.itemId === boots.id)!.size, "37");
    assert.ok(ek.some((k) => k.itemId === gorra.id));
    const anaNow = await db.employee.findUniqueOrThrow({ where: { id: ana.id } });
    assert.equal(anaNow.position, "Operaria", "lo que ya tenía la ficha no se reemplaza");
    assert.equal(anaNow.site, "Planta norte", "lo vacío se completa");
    assert.equal((await db.employeeKitItem.findFirstOrThrow({ where: { employeeId: ana.id, itemId: shirt.id } })).size, "S");
    assert.equal((await db.employeeKitItem.findFirstOrThrow({ where: { employeeId: ana.id, itemId: shirt.id } })).qty, 2, "se conserva la cantidad del kit");
    assert.equal(await db.employee.count({ where: { name: "Pedro Otro" } }), 0, "las filas de otra empresa no entran");
    ok("Importación: cruza por cédula, crea a quien falta, prenda nueva al catálogo, tallas inválidas reportadas, solo completa datos vacíos");

    console.log(`\n${count} comprobaciones de Dotación OK`);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch(async (e) => { console.error(e); await cleanup().catch(() => {}); process.exit(1); });
