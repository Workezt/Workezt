import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { adjustStock, createTransfer, createWarehouse, operationType } from "@/lib/apps/stock";
import { availabilityFor } from "@/lib/apps/availability";
import { commonPrefix, linkVariants, unlinkVariant, variantCandidates, variantSummary, variantValueFromName } from "@/lib/apps/variants";
import { catalogHealth, categoryIssue, familyKey } from "@/lib/apps/catalog-health";
import { addComboItem, assembleKits, comboDetail, disassembleKits, listCombos, setComboMode } from "@/lib/apps/combos";
import { archiveFamily, assignFamily, listFamilies, loadSuggestedFamilies, parseTemplate, resolveClassification, saveFamily, specsFromForm, SUGGESTED, withDescendants } from "@/lib/apps/families";
import { applyPhysicalCount } from "@/lib/apps/counts";
import { ValidationError } from "@/lib/apps/crm";
import { deleteSupplierPrice, learnSupplierPrices, listSupplierPrices, saveSupplierPrice, supplierPriceBook } from "@/lib/apps/supplier-prices";

/**
 * Productos e Inventario: agrupar variantes (vincular sin recrear), salud del catálogo,
 * disponibilidad (físico / comprometido / por llegar) y combos con componentes repetidos.
 */
const SLUG = "test-prodinv";

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: SLUG }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  for (const m of ["supplierPrice", "purchaseOrder", "supplier", "stockMovement", "stockQuant", "transfer", "productionOrder", "operationType", "location", "warehouse", "bom", "productAttribute", "product", "productFamily", "activity", "domainEvent", "notification", "auditLog", "sequence"] as const) {
    await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany(w).catch(() => {});
  }
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
}

async function main() {
  // ── Reglas puras ──
  assert.equal(familyKey("Abrazadera con cremallera 10-04"), "abrazadera con cremallera");
  assert.equal(familyKey("Abrazadera industrial T 500"), "abrazadera industrial t");
  assert.equal(familyKey("Autoclave de presión 300 L"), "autoclave de presion");
  assert.equal(familyKey("Camiseta polo XL"), "camiseta polo");
  assert.equal(familyKey("Filtro"), "");
  assert.equal(categoryIssue("Materia prima"), "Es un rol operativo, no una categoría");
  assert.equal(categoryIssue("Energy"), "Está en inglés; el resto del catálogo en español");
  assert.equal(categoryIssue("Abrazaderas"), null);
  const common = commonPrefix(["Abrazadera con cremallera 10-04", "Abrazadera con cremallera 10-06", "Abrazadera con cremallera 30-08"]);
  assert.deepEqual(common, ["Abrazadera", "con", "cremallera"]);
  assert.equal(variantValueFromName("Abrazadera con cremallera 10-06", common), "10-06");
  console.log("1. reglas: raíz de nombre, categorías mal usadas y valor de variante sugerido: ok");

  await cleanup();
  const org = await prisma.organization.create({ data: { slug: SLUG, name: "Test Productos Inventario", status: "ACTIVE" } });
  const ctx: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: null };
  const wh = await createWarehouse(ctx, { code: "PRI", name: "Principal" });
  const mk = (sku: string, name: string, extra: object = {}) => ctx.db.product.create({ data: { organizationId: org.id, sku, name, unit: "UND", price: 1000, cost: 600, ...extra } });

  // ── Variantes: vincular productos sueltos ──
  const a = await mk("ABC-0001", "Abrazadera con cremallera 10-04");
  const b = await mk("ABC-0002", "Abrazadera con cremallera 10-06", { price: 1200 });
  const c = await mk("ABC-0003", "Abrazadera con cremallera 30-08", { price: 1500 });
  const kg = await mk("ABC-0004", "Abrazadera con cremallera 40-10", { unit: "KG" });
  await adjustStock(ctx, b.id, wh.stockLocationId!, 7);
  await adjustStock(ctx, c.id, wh.stockLocationId!, 3);

  const health0 = await catalogHealth(ctx, SLUG);
  assert.equal(health0.variantGroups.length, 1, "detecta el grupo de abrazaderas (misma unidad)");
  assert.equal(health0.variantGroups[0].items.length, 3);

  const cands = await variantCandidates(ctx, a, SLUG);
  assert.deepEqual(cands.map((x) => x.sku).sort(), ["ABC-0002", "ABC-0003"], "no sugiere el de otra unidad");
  assert.equal(cands.find((x) => x.id === b.id)?.suggested, "10-06");

  await assert.rejects(linkVariants(ctx, a.id, "Medida", [{ id: kg.id, value: "40-10" }]), /otra unidad/);
  await assert.rejects(linkVariants(ctx, a.id, "Medida", [{ id: b.id, value: "X" }, { id: c.id, value: "x" }]), /repetidos/);
  await assert.rejects(linkVariants(ctx, a.id, "", [{ id: b.id, value: "10-06" }]), /diferencia/);
  assert.equal(await linkVariants(ctx, a.id, "Medida", [{ id: b.id, value: "10-06" }, { id: c.id, value: "30-08" }]), 2);

  const bAfter = await ctx.db.product.findUniqueOrThrow({ where: { id: b.id } });
  assert.equal(bAfter.sku, "ABC-0002", "conserva el SKU");
  assert.equal(Number(bAfter.stock), 7, "conserva las existencias");
  assert.equal(await ctx.db.stockMovement.count({ where: { productId: b.id } }), 1, "conserva sus movimientos");
  const sum = await variantSummary(ctx, a.id);
  assert.equal(sum.variants.length, 2);
  assert.equal(sum.totalStock, 10);
  assert.equal(sum.minPrice, 1200);
  assert.equal(sum.maxPrice, 1500);
  const attr = await ctx.db.productAttribute.findFirstOrThrow({ where: { name: "Medida" } });
  assert.deepEqual([...attr.values].sort(), ["10-06", "30-08"]);
  await assert.rejects(linkVariants(ctx, b.id, "Medida", [{ id: kg.id, value: "z" }]), /ya es una variante/);
  assert.equal((await catalogHealth(ctx, SLUG)).variantGroups.length, 0, "ya agrupados, no se vuelven a sugerir");

  await unlinkVariant(ctx, c.id);
  assert.equal((await ctx.db.product.findUniqueOrThrow({ where: { id: c.id } })).parentId, null);
  assert.equal(Number((await ctx.db.product.findUniqueOrThrow({ where: { id: c.id } })).stock), 3, "desvincular no toca existencias");
  console.log("2. variantes: vincula sin recrear (SKU, existencias e historial intactos), valida unidad y valores, desvincula: ok");

  // ── Disponibilidad ──
  const delivery = await operationType(ctx, wh.id, "DELIVERY");
  const receipt = await operationType(ctx, wh.id, "RECEIPT");
  await createTransfer(ctx, { operationTypeId: delivery.id, lines: [{ productId: b.id, quantity: 5 }], origin: "PV-1" });
  await createTransfer(ctx, { operationTypeId: delivery.id, lines: [{ productId: b.id, quantity: 4 }], origin: "PV-2" });
  const arrival = new Date(Date.now() + 3 * 86400000);
  await createTransfer(ctx, { operationTypeId: receipt.id, lines: [{ productId: b.id, quantity: 20 }], origin: "OC-1", scheduledAt: arrival });
  const av = (await availabilityFor(ctx)).get(b.id)!;
  assert.equal(av.physical, 7);
  assert.equal(av.committed, 9);
  assert.equal(av.available, -2, "prometido de más: el disponible queda negativo y se alerta");
  assert.equal(av.incoming, 20);
  assert.equal(av.projected, 18);
  assert.equal(av.nextArrival?.getTime(), arrival.getTime());
  const other = await createWarehouse(ctx, { code: "SEC", name: "Secundario" });
  const onlyOther = (await availabilityFor(ctx, { warehouseId: other.id })).get(b.id);
  assert.ok(!onlyOther || (onlyOther.physical === 0 && onlyOther.committed === 0), "un almacén solo ve lo suyo");
  console.log("3. disponibilidad: físico, comprometido, disponible, por llegar, proyectado y fecha de llegada: ok");

  // ── Combo con un componente repetido en dos líneas (se suma antes de dividir) ──
  const combo = await mk("KIT-1", "Kit abrazaderas", { kind: "COMBO" });
  await addComboItem(ctx, combo.id, c.id, 1);
  const bom = await ctx.db.bom.findFirstOrThrow({ where: { productId: combo.id } });
  await ctx.db.bomLine.create({ data: { bomId: bom.id, componentId: c.id, quantity: 1 } }); // segunda línea del mismo componente
  const detail = await comboDetail(ctx, combo.id);
  assert.equal(detail.items.length, 2);
  assert.equal(detail.buildable, 1, "3 en existencia ÷ 2 requeridos = 1 combo (no 3)");
  console.log("4. combos: componentes repetidos se suman antes de calcular cuántos se pueden armar: ok");

  // ── Kit preensamblado: armar, desarmar y no volver a virtual con kits guardados ──
  await adjustStock(ctx, c.id, wh.stockLocationId!, 10);
  await assert.rejects(assembleKits(ctx, combo.id, 1), /se arma al vender/);
  await setComboMode(ctx, combo.id, "assembled");
  assert.equal((await ctx.db.product.findUniqueOrThrow({ where: { id: combo.id } })).kind, "GOODS", "el kit armado lleva existencias");
  assert.ok((await listCombos(ctx)).some((x) => x.combo.id === combo.id), "sigue apareciendo en Combos");
  await assert.rejects(assembleKits(ctx, combo.id, 6), /insuficiente/i, "no arma más de lo que alcanzan los componentes");
  assert.equal(Number((await ctx.db.product.findUniqueOrThrow({ where: { id: c.id } })).stock), 10, "si falla, no descuenta nada");
  await assembleKits(ctx, combo.id, 3);
  const kitAfter = await comboDetail(ctx, combo.id);
  assert.equal(kitAfter.mode, "assembled");
  assert.equal(kitAfter.kitStock, 3, "3 kits armados en inventario");
  assert.equal(Number((await ctx.db.product.findUniqueOrThrow({ where: { id: c.id } })).stock), 4, "10 − 3 kits × 2 componentes");
  await assert.rejects(setComboMode(ctx, combo.id, "virtual"), /kits armados/);
  await disassembleKits(ctx, combo.id, 1);
  assert.equal(Number((await ctx.db.product.findUniqueOrThrow({ where: { id: c.id } })).stock), 6, "desarmar devuelve 2 componentes");
  assert.equal((await comboDetail(ctx, combo.id)).kitStock, 2);
  await assert.rejects(disassembleKits(ctx, combo.id, 5), /insuficiente/i);
  await disassembleKits(ctx, combo.id, 2);
  await setComboMode(ctx, combo.id, "virtual");
  assert.equal((await ctx.db.product.findUniqueOrThrow({ where: { id: combo.id } })).kind, "COMBO");
  console.log("5. kits preensamblados: armar descuenta componentes, valida faltantes, desarmar devuelve, cambio de modo protegido: ok");

  // ── Familias y plantillas ──
  const tpl = parseTemplate("Material: Acero, Aluminio, Acero\nDiámetro (mm)#\nNorma\n\nNorma\nColor:");
  assert.deepEqual(tpl.map((f) => [f.key, f.type, f.unit ?? null]), [["material", "select", null], ["diametro", "number", "mm"], ["norma", "text", null], ["color", "text", null]]);
  assert.deepEqual(tpl[0].options, ["Acero", "Aluminio"], "sin opciones repetidas");
  const created = await loadSuggestedFamilies(ctx);
  assert.equal(created, SUGGESTED.length + SUGGESTED.reduce((n, x) => n + x.subs.length, 0));
  assert.equal(await loadSuggestedFamilies(ctx), 0, "cargar dos veces no duplica");
  const { options } = await listFamilies(ctx);
  const ind = options.find((o) => o.label === "Industriales y técnicos")!;
  const abr = options.find((o) => o.label === "Industriales y técnicos › Abrazaderas")!;
  assert.ok(abr.fields.some((f) => f.key === "material"), "el grupo hereda las características");
  await assert.rejects(saveFamily(ctx, { name: "abrazaderas", parentId: ind.id }), /Ya existe/);
  await assert.rejects(saveFamily(ctx, { name: "  ÁBRAZADERAS ", parentId: ind.id }), /Ya existe/, "tildes, mayúsculas y espacios no engañan");
  // Tercer nivel: subgrupo, con la ruta completa y las características heredadas; nunca un cuarto
  const sub = await saveFamily(ctx, { name: "Cremallera", parentId: abr.id, template: "Ancho de banda (mm)#" });
  const opts = (await listFamilies(ctx)).options, subOpt = opts.find((o) => o.id === sub.id)!;
  assert.deepEqual(subOpt.names, ["Industriales y técnicos", "Abrazaderas", "Cremallera"]);
  assert.ok(["material", "ancho_de_banda"].every((k) => subOpt.fields.some((f) => f.key === k)), "el subgrupo hereda y suma");
  await assert.rejects(saveFamily(ctx, { name: "Nivel 4", parentId: sub.id }), /tres niveles/);
  await assert.rejects(saveFamily(ctx, { id: ind.id, name: "Industriales y técnicos", parentId: sub.id }), /dentro de sí misma/);
  const textil = opts.find((o) => o.label === "Textiles, moda y accesorios")!;
  await assert.rejects(saveFamily(ctx, { id: ind.id, name: "Industriales y técnicos", parentId: textil.id }), /tres niveles/, "al mover, lo de adentro también debe caber");
  assert.ok(withDescendants(opts, [ind.id]).includes(sub.id) && !withDescendants(opts, [textil.id]).includes(sub.id), "filtrar por familia incluye sus subgrupos");
  // Desde la ficha: elegir, crear lo que falta y reutilizar lo que ya existe
  assert.equal(await resolveClassification(ctx, null, []), null);
  assert.equal(await resolveClassification(ctx, abr.id, ["", "", ""]), abr.id);
  assert.equal(await resolveClassification(ctx, abr.id, ["", "", " cremallera "]), sub.id, "no duplica un subgrupo existente");
  const fresh = await resolveClassification(ctx, null, ["Cauchos", "Empaques", "O-ring"]);
  assert.deepEqual((await listFamilies(ctx)).options.find((o) => o.id === fresh)?.names, ["Cauchos", "Empaques", "O-ring"]);
  await assert.rejects(resolveClassification(ctx, null, ["", "Suelto"]), /elige primero la familia/);
  await assert.rejects(resolveClassification(ctx, null, ["Huérfana", "", "X"]), /elige primero el grupo/);
  assert.equal(await ctx.db.productFamily.count({ where: { name: "Huérfana" } }), 0, "si algo falla no crea nada");
  await assert.rejects(resolveClassification(ctx, abr.id, ["Otra"]), /no ambos/);
  // Archivar un subgrupo y volver a usar su nombre
  await archiveFamily(ctx, fresh!);
  assert.notEqual(await resolveClassification(ctx, null, ["Cauchos", "Empaques", "O-ring"]), fresh);
  const fd = new FormData(); fd.set("spec:material", "Acero inoxidable"); fd.set("spec:presion_maxima", "150"); fd.set("spec:inventado", "x");
  assert.deepEqual(await specsFromForm(ctx, abr.id, fd), { material: "Acero inoxidable", presion_maxima: 150 }, "solo guarda lo de la plantilla");
  fd.set("spec:presion_maxima", "mucha");
  await assert.rejects(specsFromForm(ctx, abr.id, fd), /número/);
  assert.equal(await assignFamily(ctx, [a.id, c.id], sub.id), 2);
  await assert.rejects(archiveFamily(ctx, ind.id), /Tiene 2 producto/);
  await assignFamily(ctx, [a.id, c.id], null);
  await archiveFamily(ctx, ind.id);
  assert.equal((await ctx.db.productFamily.findUniqueOrThrow({ where: { id: sub.id } })).active, false, "y también sus subgrupos");
  assert.ok(!(await listFamilies(ctx)).options.some((o) => o.id === abr.id), "archivar la familia archiva sus grupos");
  console.log("6. familias: plantilla en texto, sugeridas sin duplicar, herencia, tres niveles, crear desde la ficha, características validadas, clasificar y archivar: ok");

  // ── Conteo físico ──
  const before = Number((await ctx.db.product.findUniqueOrThrow({ where: { id: c.id } })).stock); // 10
  const r = await applyPhysicalCount(ctx, wh.id, [{ productId: c.id, counted: 8 }, { productId: b.id, counted: 7 }], "Estante A");
  assert.deepEqual(r, { counted: 2, adjusted: 1, unitsDelta: -2 }, "solo ajusta lo que difiere");
  assert.equal(Number((await ctx.db.product.findUniqueOrThrow({ where: { id: c.id } })).stock), before - 2);
  const mv = await ctx.db.stockMovement.findFirstOrThrow({ where: { productId: c.id }, orderBy: { createdAt: "desc" } });
  assert.match(mv.reference ?? "", /Conteo físico .* · Estante A/, "queda en el Kardex con su nota");
  await assert.rejects(applyPhysicalCount(ctx, wh.id, [{ productId: c.id, counted: -1 }]), /negativas/);
  await assert.rejects(applyPhysicalCount(ctx, wh.id, [{ productId: c.id, counted: 1 }, { productId: c.id, counted: 2 }]), /dos veces/);
  await assert.rejects(applyPhysicalCount(ctx, wh.id, []), /al menos una/);
  await assert.rejects(applyPhysicalCount(ctx, wh.id, [{ productId: c.id, counted: Number("abc") }]), /no es un número/, "texto no se ignora en silencio");
  console.log("7. conteo físico: ajusta solo diferencias, deja rastro con nota y valida negativos y duplicados: ok");

  // ── Precios por proveedor: lista guardada + respaldo con la última compra confirmada (12 meses) ──
  const sp = await mk("SUP-0001", "Tornillo hexagonal 1/4");
  const [alfa, beta, gamma] = await Promise.all(["Alfa", "Beta", "Gamma"].map((name) => ctx.db.supplier.create({ data: { organizationId: org.id, name } })));
  const oc = (number: string, supplierId: string, unitPrice: number, status: string, daysAgo: number) => {
    const at = new Date(Date.now() - daysAgo * 864e5);
    return ctx.db.purchaseOrder.create({ data: { organizationId: org.id, number, supplierId, warehouseId: wh.id, status, createdAt: at, confirmedAt: status === "draft" ? null : at,
      lines: { create: [{ productId: sp.id, description: sp.name, quantity: 1, unitPrice, total: unitPrice }] } } });
  };
  await oc("OC-T1", alfa.id, 500, "purchase", 30);
  await oc("OC-T2", alfa.id, 450, "received", 5);
  await oc("OC-T3", beta.id, 300, "draft", 2);
  await oc("OC-T4", beta.id, 200, "purchase", 400);
  await oc("OC-T5", gamma.id, 700, "purchase", 10);
  await saveSupplierPrice(ctx, { productId: sp.id, supplierId: gamma.id, price: "650", leadDays: "3" });
  const prices = await listSupplierPrices(ctx, sp.id);
  assert.deepEqual(prices.map((r) => [r.supplier, r.price, r.fromHistory]), [["Alfa", 450, true], ["Gamma", 650, false]], "último precio confirmado; guardado gana; sin borradores ni compras de más de 12 meses");
  const book = await supplierPriceBook(ctx);
  assert.equal(book[alfa.id][sp.id].price, 450);
  assert.deepEqual(book[gamma.id][sp.id], { price: 650, minQty: 0, leadDays: 3 });
  assert.equal(book[beta.id], undefined, "borrador y compra vieja no dan precio");
  await assert.rejects(saveSupplierPrice(ctx, { productId: sp.id, supplierId: alfa.id, price: "-1" }), ValidationError);
  await assert.rejects(saveSupplierPrice(ctx, { productId: sp.id, supplierId: alfa.id, price: "10", leadDays: "400" }), ValidationError);
  const learned = await oc("OC-T6", alfa.id, 480, "purchase", 0);
  await learnSupplierPrices(ctx.db, learned.id);
  const alfaRow = (await listSupplierPrices(ctx, sp.id)).find((r) => r.supplierId === alfa.id)!;
  assert.deepEqual([alfaRow.price, alfaRow.fromHistory], [480, false], "al confirmar la OC el precio queda guardado");
  await deleteSupplierPrice(ctx, alfaRow.id);
  assert.equal((await listSupplierPrices(ctx, sp.id)).find((r) => r.supplierId === alfa.id)?.fromHistory, true, "al quitarlo vuelve a mostrarse el de la última compra");
  console.log("8. precios por proveedor: lista guardada, respaldo con última compra confirmada, aprendizaje al confirmar y validaciones: ok");

  await cleanup();
  console.log("✔ Productos e Inventario: todo ok");
}

main().catch(async (e) => { console.error(e); await cleanup().catch(() => {}); process.exit(1); }).finally(() => prisma.$disconnect());
