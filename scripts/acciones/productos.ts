import { type Fields, type Kit, type Who, load, plus, png } from "./kit";
import { fromPacks, packOf, packText, toStockUnits } from "@/lib/apps/units";

/** Productos: ficha, variantes, combos, kits, familias, precios por paquete y por proveedor. */
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export const num = (v: unknown) => Number(v ?? 0);
export const r2 = (v: number) => Math.round(v * 100) / 100;
export const r3 = (v: number) => Math.round(v * 1000) / 1000;
export const prod = (k: Kit, id: string) => k.db.product.findUniqueOrThrow({ where: { id } });
export const at = async (k: Kit, productId: string, wh: { stockLocationId: string | null } = k.wh) => num((await k.db.stockQuant.findFirst({ where: { productId, locationId: wh.stockLocationId! } }))?.quantity);
export const idOf = (redirect: string | undefined) => (redirect ?? "").split("?")[0].split("/").pop() ?? "";

/** Existencias = kardex = suma de bodegas, lotes ≤ existencia y nada negativo. */
export async function cuadre(k: Kit, label: string, ids: string[]) {
  const locs = await k.db.location.findMany(), own = new Set(locs.filter((l) => ["INTERNAL", "TRANSIT"].includes(l.kind)).map((l) => l.id)), internal = new Set(locs.filter((l) => l.kind === "INTERNAL").map((l) => l.id));
  const [ps, quants, lots, moves] = await Promise.all([
    k.db.product.findMany({ where: { id: { in: ids } } }), k.db.stockQuant.findMany({ where: { productId: { in: ids } } }),
    k.db.lotQuant.findMany({ where: { productId: { in: ids } } }), k.db.stockMovement.findMany({ where: { productId: { in: ids } } }),
  ]);
  for (const p of ps) {
    const q = quants.filter((x) => x.productId === p.id && own.has(x.locationId));
    const total = r3(q.filter((x) => internal.has(x.locationId)).reduce((s, x) => s + num(x.quantity), 0));
    k.check(label, total === num(p.stock), `${p.name}: el total ${num(p.stock)} no es la suma de bodegas ${total}`);
    k.check(label, q.every((x) => num(x.quantity) >= 0), `${p.name}: existencia negativa`);
    for (const loc of own) {
      const mine = moves.filter((m) => m.productId === p.id);
      const net = r3(mine.reduce((s, m) => s + (m.toLocationId === loc ? num(m.quantity) : 0) - (m.fromLocationId === loc ? num(m.quantity) : 0), 0));
      const have = num(q.find((x) => x.locationId === loc)?.quantity);
      if (net || have) k.check(label, net === have, `${p.name}: kardex ${net} ≠ existencia ${have}`);
      const inLots = r3(lots.filter((x) => x.productId === p.id && x.locationId === loc).reduce((s, x) => s + num(x.quantity), 0));
      if (inLots) k.check(label, inLots <= have, `${p.name}: hay ${inLots} en lotes y ${have} en existencia`);
    }
  }
}

/** Lo que manda la ficha completa del producto (crear o editar). */
export const ficha = (f: Fields = {}): Fields => ({
  sku: "", barcode: "", name: "", category: "", unit: "UND", brand: "", manufacturerRef: "", salesDescription: "", internalNotes: "", weightKg: "", volumeL: "", lengthCm: "", widthCm: "", heightCm: "",
  unspscCode: "", incRate: "", invimaCode: "", purchaseUnit: "", purchaseFactor: "", contentQty: "", contentUnit: "", maxStock: "", leadTimeDays: "", minStock: "0", price: "0", cost: "0", vatChoice: "TAXED:19",
  kind: "GOODS", invoicePolicy: "ORDER", tracking: "none", defaultSupplierId: "", canBeSold: true, canBePurchased: true, requiresLotExpiryShown: "1", ...f,
});

export async function run(k: Kit) {
  const A = await load("app/(app)/products/actions.ts"), O = await load("app/(app)/ops-actions.ts");
  const w = "bodega" as const;
  const sku = async (s: string) => k.db.product.findFirstOrThrow({ where: { sku: s } });

  // ── Familias ──
  await k.act(w, A.loadSuggestedFamiliesAction);
  const nFam = await k.db.productFamily.count({ where: { active: true } });
  k.check("loadSuggestedFamiliesAction", nFam >= 28, `quedaron ${nFam} familias`);
  await k.act(w, A.loadSuggestedFamiliesAction);
  k.check("loadSuggestedFamiliesAction", (await k.db.productFamily.count({ where: { active: true } })) === nFam, "repetir no debe duplicar familias");
  await k.act(w, A.saveFamilyAction, { name: "Rollos y telas", parentId: "", template: "Material*: Algodón, Lino\nAncho (cm)#\nNorma" });
  const fam = await k.db.productFamily.findFirstOrThrow({ where: { name: "Rollos y telas" } });
  k.check("saveFamilyAction", (fam.fields as Any[]).length === 3 && (fam.fields as Any[])[0].required && (fam.fields as Any[])[1].unit === "cm", JSON.stringify(fam.fields));
  await k.act(w, A.saveFamilyAction, { name: "Telas planas", parentId: fam.id });
  const grp = await k.db.productFamily.findFirstOrThrow({ where: { name: "Telas planas" } });
  await k.act(w, A.saveFamilyAction, { id: fam.id, name: "Rollos y tejidos", parentId: "" });
  const fam2 = await k.db.productFamily.findUniqueOrThrow({ where: { id: fam.id } });
  k.check("saveFamilyAction", fam2.name === "Rollos y tejidos" && (fam2.fields as Any[]).length === 3, "renombrar no debe borrar las características");
  await k.act(w, A.saveFamilyAction, { name: "ROLLOS y  tejidos" }, { fails: /Ya existe/ });
  await k.act(w, A.saveFamilyAction, { name: "" }, { fails: /nombre/ });
  await k.act(w, A.saveFamilyAction, { id: fam.id, name: "Rollos y tejidos", parentId: grp.id }, { fails: /dentro de sí misma/ });
  await k.act("ajeno", A.saveFamilyAction, { id: fam.id, name: "Robada" }, { fails: /no encontrad/i });

  // ── Crear producto con todo: rollo de tela que se compra por rollo y se vende por metro ──
  const full = ficha({
    sku: "TEL-1", barcode: "ab770001", name: "Tela de algodón", category: "Telas", unit: "M", brand: "Fabrica", manufacturerRef: "R-9", salesDescription: "Tela para confección", internalNotes: "Pedir temprano", weightKg: "0.35", volumeL: "1.5",
    lengthCm: "100", widthCm: "150", heightCm: "1", unspscCode: "11162100", purchaseUnit: "Rollo", purchaseFactor: "100", minStock: "10", maxStock: "900", leadTimeDays: "8", price: "12000", cost: "5000", defaultSupplierId: k.suppliers[0].id,
    vatChoice: "TAXED:5", stock: "250.5", familyId: fam.id, newFamily: "", newGroup: "Telas gruesas", newSubgroup: "", "spec:material": "algodón", "spec:ancho": "150", "spec:norma": "ISO", image: png(),
  });
  const made = await k.act(w, A.saveProductForm, full);
  const tela = await sku("TEL-1"), g2 = await k.db.productFamily.findFirst({ where: { name: "Telas gruesas" } });
  k.check("saveProductForm", made.redirect === `/products/${tela.id}`, `debía abrir la ficha: ${made.redirect}`);
  k.check("saveProductForm", num(tela.stock) === 250.5 && (await at(k, tela.id)) === 250.5, "existencia inicial en la bodega principal");
  k.check("saveProductForm", tela.barcode === "AB770001" && num(tela.taxRate) === 5 && tela.imageFileId && num(tela.purchaseFactor) === 100 && tela.leadTimeDays === 8 && num(tela.maxStock) === 900, "campos guardados");
  k.check("saveProductForm", g2?.parentId === fam.id && tela.familyId === g2.id && (tela.specs as Any).material === "Algodón" && (tela.specs as Any).ancho === 150, `familia y características: ${JSON.stringify(tela.specs)}`);
  await k.act(w, A.saveProductForm, full, { fails: /SKU ya existe/ });
  await k.act(w, A.saveProductForm, { ...full, sku: "TEL-2", image: null, stock: "" }, { fails: /código de barras ya/ });
  await k.act(w, A.saveProductForm, ficha({ sku: "X1", name: "" }), { fails: /Nombre/ });
  await k.act(w, A.saveProductForm, ficha({ sku: "X1", name: "Caja", price: "-5" }), { fails: /mayor o igual|negativ|>=|0/ });
  await k.act(w, A.saveProductForm, ficha({ sku: "X1", name: "Caja", stock: "2.5" }), { fails: /enteras/ });
  await k.act(w, A.saveProductForm, ficha({ sku: "X1", name: "Caja", minStock: "10", maxStock: "5" }), { fails: /máximo no puede ser menor/ });
  await k.act(w, A.saveProductForm, ficha({ sku: "X1", name: "Caja", contentQty: "5" }), { fails: /qué medida/ });
  await k.act(w, A.saveProductForm, ficha({ sku: "X1", name: "Tela", unit: "M", contentQty: "100", contentUnit: "CM" }), { fails: /se convierte solo/ });
  await k.act(w, A.saveProductForm, ficha({ sku: "X1", name: "Caja", unspscCode: "123" }), { fails: /8 dígitos/ });
  await k.act(w, A.saveProductForm, ficha({ sku: "X1", name: "Caja", familyId: fam.id }), { fails: /obligatoria/ });
  await k.act(w, A.saveProductForm, ficha({ sku: "X1", name: "Caja", defaultSupplierId: "no-existe" }), { fails: /proveedor de la lista/ });
  await k.act("ventas", A.saveProductForm, ficha({ sku: "X1", name: "Caja" }), { fails: /permiso|Permiso/ });
  k.check("saveProductForm", !(await k.db.product.findFirst({ where: { sku: "X1" } })), "un rechazo no debe dejar el producto creado");
  // SKU automático y servicio
  await k.act(w, A.saveProductForm, ficha({ name: "Ñandú especial", back: "inventory" }));
  const auto = await k.db.product.findFirst({ where: { name: "Ñandú especial" } });
  k.check("saveProductForm", /^NAN-\d{3}$/.test(auto?.sku ?? ""), `SKU automático: ${auto?.sku}`);
  // Editar conserva lo demás
  const upd = await k.act(w, A.saveProductForm, { ...full, id: tela.id, stock: null, image: null, price: "13000", familyId: g2!.id, newGroup: "" });
  const t2 = await prod(k, tela.id);
  k.check("saveProductForm", upd.ok === "Producto guardado" && num(t2.price) === 13000 && num(t2.stock) === 250.5 && num(t2.cost) === 5000 && t2.imageFileId === tela.imageFileId && t2.familyId === g2!.id, "editar cambia el precio y conserva existencia, costo, imagen y familia");
  k.check("saveProductForm", (await k.db.productPriceChange.count({ where: { productId: tela.id } })) === 1, "el cambio de precio queda en el historial");
  await k.act(w, A.saveProductForm, { ...full, id: tela.id, stock: null, image: null, price: "13000", familyId: g2!.id, newGroup: "", removeImage: "1" });
  k.check("saveProductForm", !(await prod(k, tela.id)).imageFileId, "quitar imagen");
  await k.act(w, A.saveProductForm, { ...full, id: tela.id, stock: null, image: null, familyId: g2!.id, newGroup: "", unit: "UND" }, { fails: /fraccionadas/ });
  await k.act(w, A.saveProductForm, { ...full, id: tela.id, stock: null, image: null, familyId: g2!.id, newGroup: "", kind: "SERVICE" }, { fails: /Tiene existencias/ });
  await k.act("ajeno", A.saveProductForm, { ...ficha({ sku: "ROBO", name: "Robado" }), id: tela.id }, { fails: /no encontrad/i });

  // ── Conversión de medidas y empaque ──
  const pack = packOf(t2)!;
  k.check("empaque", JSON.stringify(fromPacks(pack, 2, 450_000)) === JSON.stringify({ quantity: 200, unitPrice: 4500 }) && !!packText(200, "M", pack), "2 rollos a 450.000 son 200 m a 4.500");
  await k.act(w, A.saveProductForm, ficha({ sku: "ROLLO", name: "Rollo de cinta", contentQty: "100", contentUnit: "M", stock: "4", price: "20000", cost: "10000" }));
  const rollo = await sku("ROLLO");
  k.check("medidas", num(rollo.contentQty) === 100 && toStockUnits({ unit: rollo.unit, contentQty: num(rollo.contentQty), contentUnit: rollo.contentUnit }, 250, "CM") === 0.025, "250 cm son 0,025 rollos de 100 m");

  // ── Producto rápido y movimiento simple (ops-actions) ──
  await k.act(w, O.saveProduct, { sku: "RAP", name: "Producto rápido", unit: "UND", price: "3000", cost: "1000", stock: "5", minStock: "1", kind: "GOODS", taxRate: "19" });
  const rap = await sku("RAP");
  k.check("saveProduct", num(rap.stock) === 5 && num(rap.price) === 3000, "producto rápido con existencia");
  await k.act(w, O.saveProduct, { sku: "RAP", name: "Producto rápido" }, { fails: /SKU ya existe/ });
  await k.act(w, O.stockMovement, { productId: rap.id, type: "IN", quantity: "7", reference: "Entrada" });
  await k.act(w, O.stockMovement, { productId: rap.id, type: "OUT", quantity: "2" });
  k.check("stockMovement", num((await prod(k, rap.id)).stock) === 10, "5 + 7 − 2 = 10");
  await k.act(w, O.stockMovement, { productId: rap.id, type: "ADJUST", quantity: "8" });
  k.check("stockMovement", num((await prod(k, rap.id)).stock) === 8, "ajuste deja 8");
  await k.act(w, O.stockMovement, { productId: rap.id, type: "OUT", quantity: "99" }, { fails: /insuficiente/ });
  await k.act(w, O.stockMovement, { productId: rap.id, type: "IN", quantity: "abc" }, { fails: /inválida/ });
  await k.act("ajeno", O.stockMovement, { productId: rap.id, type: "IN", quantity: "1" }, { fails: /no encontrad/i });

  // ── Archivar / restaurar ──
  await k.act(w, A.toggleArchive, { id: rap.id, active: "0" }, { fails: /en existencia/ });
  await k.act(w, O.stockMovement, { productId: rap.id, type: "OUT", quantity: "8" });
  await k.act(w, A.toggleArchive, { id: rap.id, active: "0" });
  k.check("toggleArchive", !(await prod(k, rap.id)).active, "archivado");
  await k.act(w, A.toggleArchive, { id: rap.id, active: "1" });
  k.check("toggleArchive", (await prod(k, rap.id)).active, "restaurado");
  await k.act("ajeno", A.toggleArchive, { id: rap.id, active: "0" }, { fails: /no encontrad/i });

  // ── Precio por paquete ──
  await k.act(w, A.addPackPriceAction, { productId: rollo.id, label: "Caja x12", qty: "12", totalPrice: "200000" });
  const pk = await k.db.productPackPrice.findFirstOrThrow({ where: { productId: rollo.id } });
  k.check("addPackPriceAction", pk.qty === 12 && num(pk.totalPrice) === 200_000, "paquete guardado");
  await k.act(w, A.addPackPriceAction, { productId: rollo.id, label: "Uno", qty: "1", totalPrice: "1" }, { fails: /2 unidades/ });
  await k.act("ajeno", A.addPackPriceAction, { productId: rollo.id, label: "Caja", qty: "2", totalPrice: "1" }, { fails: /no encontrad/i });
  await k.act("ajeno", A.removePackPriceAction, { id: pk.id }, { plain: true, open: true });
  k.check("removePackPriceAction", await k.db.productPackPrice.count({ where: { id: pk.id } }), "otra empresa no debe borrar el paquete");
  await k.act(w, A.removePackPriceAction, { id: pk.id }, { plain: true });
  k.check("removePackPriceAction", !(await k.db.productPackPrice.count({ where: { id: pk.id } })), "paquete borrado");
  await k.act(w, A.removePackPriceAction, { id: pk.id }, { plain: true, open: true }); // doble clic en «Quitar»: sin pantalla de error

  // ── Precio por proveedor ──
  const sp: Fields = { productId: rollo.id, supplierId: k.suppliers[0].id, price: "9500", minQty: "5", leadDays: "4", validUntil: plus(30) };
  await k.act(w, A.saveSupplierPriceAction, sp);
  await k.act(w, A.saveSupplierPriceAction, { ...sp, price: "9000" });
  const prices = await k.db.supplierPrice.findMany({ where: { productId: rollo.id } });
  k.check("saveSupplierPriceAction", prices.length === 1 && num(prices[0].price) === 9000 && num(prices[0].minQty) === 5, "el precio se actualiza sin duplicarse");
  await k.act(w, A.saveSupplierPriceAction, { ...sp, price: "" }, { fails: /precio/ });
  await k.act(w, A.saveSupplierPriceAction, { ...sp, validUntil: plus(-2) }, { fails: /pasada/ });
  await k.act("ajeno", A.saveSupplierPriceAction, sp, { fails: /no encontrad/i });
  await k.act("ajeno", A.deleteSupplierPriceAction, { id: prices[0].id }, { plain: true, open: true });
  k.check("deleteSupplierPriceAction", (await k.db.supplierPrice.count({ where: { id: prices[0].id } })) === 1, "otra empresa no borra el precio");
  await k.act(w, A.deleteSupplierPriceAction, { id: prices[0].id }, { plain: true });
  k.check("deleteSupplierPriceAction", !(await k.db.supplierPrice.count({ where: { productId: rollo.id } })), "precio borrado");
  await k.act(w, A.deleteSupplierPriceAction, { id: prices[0].id }, { plain: true, open: true }); // doble clic

  // ── Variantes ──
  await k.act(w, A.saveProductForm, ficha({ sku: "CAM", name: "Camiseta básica", price: "30000", cost: "12000", unspscCode: "53103000", brand: "Marca", weightKg: "0.2", familyId: fam.id, "spec:material": "Lino" }));
  const cam = await sku("CAM");
  await k.act(w, A.createVariantsAction, { productId: cam.id, newAttr: "Talla", newValues: "S, M" });
  const vs = await k.db.product.findMany({ where: { parentId: cam.id } });
  k.check("createVariantsAction", vs.length === 2 && vs.every((v) => num(v.price) === 30_000 && num(v.cost) === 12_000 && num(v.stock) === 0), "2 variantes con precio y costo del principal");
  k.check("createVariantsAction", vs.every((v) => v.unspscCode === "53103000" && v.familyId === fam.id && v.brand === "Marca"), `la variante debe heredar UNSPSC, familia y marca (tiene ${vs[0]?.unspscCode}, ${vs[0]?.familyId}, ${vs[0]?.brand})`);
  await k.act(w, A.createVariantsAction, { productId: cam.id, "attr:Talla": ["S", "M"] });
  k.check("createVariantsAction", (await k.db.product.count({ where: { parentId: cam.id } })) === 2, "repetir no duplica");
  await k.act(w, A.createVariantsAction, { productId: cam.id }, { fails: /Marca al menos/ });
  await k.act(w, A.createVariantsAction, { productId: cam.id, newValues: "L" }, { fails: /qué cambia/ });
  await k.act(w, A.createVariantsAction, { productId: vs[0].id, newAttr: "Color", newValues: "Rojo" }, { fails: /principal/ });
  await k.act("ajeno", A.createVariantsAction, { productId: cam.id, newAttr: "Talla", newValues: "S" }, { fails: /no encontrad/i });
  // Dos atributos: «Acabado» y «Talla»; repetir el mismo botón no debe crear otra vez las mismas combinaciones
  await k.act(w, A.saveProductForm, ficha({ sku: "PIN", name: "Pintura de prueba", price: "50000", cost: "20000" }));
  const pin = await sku("PIN");
  await k.act(w, A.createVariantsAction, { productId: pin.id, newAttr: "Acabado", newValues: "Mate" });
  await k.db.product.deleteMany({ where: { parentId: pin.id } });
  const two: Fields = { productId: pin.id, "attr:Acabado": ["Mate"], "attr:Talla": ["S", "M"] };
  await k.act(w, A.createVariantsAction, two);
  k.check("createVariantsAction", (await k.db.product.count({ where: { parentId: pin.id } })) === 2, "2 combinaciones");
  await k.act(w, A.createVariantsAction, two);
  const dup = await k.db.product.count({ where: { parentId: pin.id } });
  k.check("createVariantsAction", dup === 2, `repetir con dos atributos (Acabado, Talla) dejó ${dup} variantes en vez de 2: las duplicó`);
  // Vincular sueltos
  await k.act(w, A.saveProductForm, ficha({ sku: "CAM-L", name: "Camiseta básica L", price: "31000", stock: "3" }));
  const loose = await sku("CAM-L");
  await k.act(w, A.linkVariantsAction, { parentId: cam.id, attribute: "Talla", pick: [loose.id], [`value:${loose.id}`]: "S" }, { fails: /Ya hay una variante/ });
  await k.act(w, A.linkVariantsAction, { parentId: cam.id, attribute: "Talla", pick: [loose.id], [`value:${loose.id}`]: "" }, { fails: /necesita su valor/ });
  await k.act(w, A.linkVariantsAction, { parentId: cam.id, attribute: "Talla", pick: [loose.id], [`value:${loose.id}`]: "L" });
  const linked = await prod(k, loose.id);
  k.check("linkVariantsAction", linked.parentId === cam.id && num(linked.stock) === 3 && linked.sku === "CAM-L", "vinculado conserva SKU y existencia");
  await k.act("ajeno", A.linkVariantsAction, { parentId: cam.id, attribute: "Talla", pick: [rollo.id], [`value:${rollo.id}`]: "XX" }, { fails: /no encontrad/i });
  await k.act("ajeno", A.unlinkVariantAction, { id: loose.id }, { plain: true, open: true });
  k.check("unlinkVariantAction", (await prod(k, loose.id)).parentId === cam.id, "otra empresa no la desvincula");
  await k.act(w, A.unlinkVariantAction, { id: loose.id }, { plain: true });
  k.check("unlinkVariantAction", !(await prod(k, loose.id)).parentId, "vuelve a ser suelto");
  await k.act(w, A.unlinkVariantAction, { id: loose.id }, { plain: true, open: true }); // doble clic: no debe abrir la pantalla de error
  const sim = await k.call("ventas", A.similarProducts, ["Camiseta básica"]);
  k.check("similarProducts", (sim.value as Any[])?.some?.((x) => x.id === cam.id), "debe encontrar la camiseta");
  k.check("similarProducts", ((await k.call("ajeno", A.similarProducts, ["Camiseta básica"], { open: true })).value as Any[])?.length === 0, "otra empresa no ve estos productos");

  // ── Clasificar varios ──
  await k.act(w, A.assignFamilyAction, { pick: [rollo.id, rap.id], familyId: grp.id });
  k.check("assignFamilyAction", (await k.db.product.count({ where: { familyId: grp.id } })) === 2, "dos clasificados");
  await k.act(w, A.assignFamilyAction, { familyId: grp.id }, { fails: /Marca al menos/ });
  await k.act("ajeno", A.assignFamilyAction, { pick: [rollo.id], familyId: grp.id }, { fails: /no existe/ });
  await k.act(w, A.archiveFamilyAction, { id: grp.id }, { fails: /Tiene 2 producto/ });
  await k.act(w, A.assignFamilyAction, { pick: [rollo.id, rap.id], familyId: "" });
  await k.act("ajeno", A.archiveFamilyAction, { id: grp.id }, { fails: /No existe/ });
  await k.act(w, A.archiveFamilyAction, { id: grp.id });
  k.check("archiveFamilyAction", !(await k.db.productFamily.findUniqueOrThrow({ where: { id: grp.id } })).active, "archivada");
  await k.act(w, A.archiveFamilyAction, { id: grp.id }, { fails: /archivado/ });

  // ── Combo → kit preensamblado ──
  await k.act(w, A.saveProductForm, ficha({ sku: "COMBO1", name: "Combo costura", kind: "COMBO", price: "40000" }));
  const combo = await sku("COMBO1");
  await k.act(w, A.comboModeAction, { comboId: combo.id, mode: "assembled" }, { fails: /Primero agrega/ });
  await k.act(w, A.addComboItemAction, { comboId: combo.id, component: `[${rollo.sku}] ${rollo.name}`, quantity: "1" });
  await k.act(w, A.addComboItemAction, { comboId: combo.id, component: "TEL-1", quantity: "2.5" });
  await k.act(w, A.addComboItemAction, { comboId: combo.id, component: `[${rap.sku}] ${rap.name}`, quantity: "1" });
  const bom = async () => k.db.bom.findFirstOrThrow({ where: { productId: combo.id, active: true }, include: { lines: true } });
  k.check("addComboItemAction", (await bom()).lines.length === 3, "tres componentes");
  await k.act(w, A.addComboItemAction, { comboId: combo.id, component: "nada" }, { fails: /de la lista/ });
  await k.act(w, A.addComboItemAction, { comboId: combo.id, component: "COMBO1" }, { fails: /sí mismo/ });
  await k.act(w, A.addComboItemAction, { comboId: combo.id, component: "SV" }, { fails: /con inventario/ });
  await k.act("ajeno", A.addComboItemAction, { comboId: combo.id, component: "TEL-1", quantity: "1" }, { fails: /de la lista|no encontrad/i });
  const rapLine = (await bom()).lines.find((l) => l.componentId === rap.id)!;
  await k.act("ajeno", A.removeComboItemAction, { comboId: combo.id, lineId: rapLine.id }, { plain: true, open: true });
  k.check("removeComboItemAction", (await bom()).lines.some((l) => l.id === rapLine.id), "otra empresa no quita el producto del combo");
  await k.act(w, A.removeComboItemAction, { comboId: combo.id, lineId: rapLine.id }, { plain: true });
  k.check("removeComboItemAction", (await bom()).lines.length === 2, "queda sin el producto quitado");
  await k.act(w, A.removeComboItemAction, { comboId: combo.id, lineId: rapLine.id }, { plain: true, open: true }); // doble clic
  await k.act(w, A.assembleKitsAction, { op: "assemble", comboId: combo.id, quantity: "1", warehouseId: k.wh.id }, { fails: /se arma al vender/ });
  await k.act(w, A.comboModeAction, { comboId: combo.id, mode: "assembled" });
  await k.act(w, A.assembleKitsAction, { op: "assemble", comboId: combo.id, quantity: "3", warehouseId: k.wh.id });
  k.check("assembleKitsAction", (await at(k, combo.id)) === 3 && (await at(k, rollo.id)) === 1 && (await at(k, tela.id)) === 243, `3 kits: kit ${await at(k, combo.id)}, rollo ${await at(k, rollo.id)}, tela ${await at(k, tela.id)}`);
  k.check("assembleKitsAction", num((await prod(k, combo.id)).cost) === 22_500, `costo del kit 10.000 + 2,5 × 5.000 = 22.500 y quedó ${num((await prod(k, combo.id)).cost)}`);
  await k.act(w, A.assembleKitsAction, { op: "assemble", comboId: combo.id, quantity: "9", warehouseId: k.wh.id }, { fails: /insuficiente/ });
  k.check("assembleKitsAction", (await k.db.productionOrder.count({ where: { productId: combo.id, status: { in: ["draft", "confirmed", "in_progress"] } } })) === 0, "el armado fallido no deja órdenes abiertas");
  await k.act(w, A.assembleKitsAction, { op: "assemble", comboId: combo.id, quantity: "1.5", warehouseId: k.wh.id }, { fails: /entero/ });
  await k.act("ajeno", A.assembleKitsAction, { op: "assemble", comboId: combo.id, quantity: "1" }, { fails: /./ });
  await k.act(w, A.comboModeAction, { comboId: combo.id, mode: "virtual" }, { fails: /kits armados/ });
  await k.act(w, A.assembleKitsAction, { op: "disassemble", comboId: combo.id, quantity: "3", warehouseId: k.wh.id });
  k.check("assembleKitsAction", (await at(k, combo.id)) === 0 && (await at(k, rollo.id)) === 4 && (await at(k, tela.id)) === 250.5, "desarmar devuelve todo");
  await k.act(w, A.assembleKitsAction, { op: "disassemble", comboId: combo.id, quantity: "1", warehouseId: k.wh.id }, { fails: /insuficiente/ });
  await k.act(w, A.comboModeAction, { comboId: combo.id, mode: "virtual" });
  k.check("comboModeAction", (await prod(k, combo.id)).kind === "COMBO", "vuelve a combo");
  await k.act("ajeno", A.comboModeAction, { comboId: combo.id, mode: "assembled" }, { fails: /no encontrad/i });
  await cuadre(k, "cuadre productos", [tela.id, rollo.id, rap.id, combo.id, loose.id]);
}

/** Producto propio del escenario, creado con el botón real. */
export async function nuevo(k: Kit, sku: string, f: Fields = {}) {
  const A = await load("app/(app)/products/actions.ts");
  await k.act("bodega", A.saveProductForm, ficha({ sku, name: `Artículo ${sku}`, price: "20000", cost: "10000", ...f }));
  return k.db.product.findFirstOrThrow({ where: { sku } });
}
/** Botón de cambio de estado de un documento (por el estado de destino). */
export async function paso(k: Kit, who: Who, entityType: string, id: string, to: string, opts: { fails?: RegExp } = {}) {
  const E = await load("app/(app)/entity-actions.ts"), row = (await k.db[({ requisition: "requisition", purchase_order: "purchaseOrder", production: "productionOrder", sales_order: "salesOrder" } as const)[entityType as "requisition"]].findUnique({ where: { id } }))!;
  const all = await k.db.workflowTransition.findMany({ where: { toKey: to, workflow: { organizationId: k.org.id, entityType } } });
  const t = all.find((x) => x.fromKey === row.status) ?? all[0];
  return k.act(who, E.transitionAction, { entityType, entityId: id, transitionId: t?.id ?? "" }, opts);
}
