import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { adjustStock, createWarehouse, registerInOut, transferProducts } from "@/lib/apps/stock";
import { createProduct, updateProduct } from "@/lib/apps/inventory";
import { dianUnitCode, findUnit, unitAllowsDecimals } from "@/lib/apps/units";

/** Ficha ampliada del producto: unidades con código DIAN, tipo de IVA, datos físicos y descripciones. */
async function main() {
  // Catálogo de unidades
  assert.equal(findUnit("und")?.code, "UND"); assert.equal(findUnit("Kilos")?.code, "KG"); assert.equal(findUnit("gal.")?.code, "GAL");
  assert.equal(dianUnitCode("UND"), "94"); assert.equal(dianUnitCode("KG"), "KGM"); assert.equal(dianUnitCode("SERV"), "E48"); assert.equal(dianUnitCode("rarito"), "94");
  assert.equal(unitAllowsDecimals("KG"), true); assert.equal(unitAllowsDecimals("CAJA"), false); assert.equal(unitAllowsDecimals("rarito"), true);
  console.log("1. Catálogo: alias, códigos DIAN y decimales");

  await prisma.organization.deleteMany({ where: { slug: "test-product-details" } });
  const o = await prisma.organization.create({ data: { slug: "test-product-details", name: "Test ficha", status: "ACTIVE" } });
  const ctx: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
  try {
    await createWarehouse(ctx, { code: "PRI", name: "Principal" });
    const p = await createProduct(ctx, {
      sku: "CAF-1", name: "Café molido", unit: "KG", price: 30000, cost: 18000, stock: 2.5, vatType: "EXCLUDED", taxRate: 19,
      brand: "Sierra", manufacturerRef: "SN-500", salesDescription: "Tostión media, bolsa de 500 g", internalNotes: "Pedir los lunes",
      weightKg: "0.5", volumeL: "", lengthCm: 20, widthCm: 10, heightCm: 5,
    });
    assert.equal(Number(p.taxRate), 0, "excluido no cobra IVA aunque llegue 19");
    assert.equal(p.vatType, "EXCLUDED"); assert.equal(p.brand, "Sierra"); assert.equal(Number(p.weightKg), 0.5); assert.equal(p.volumeL, null); assert.equal(Number(p.stock), 2.5);
    console.log("2. Excluido fuerza IVA 0; marca, medidas y 2,5 kg iniciales");

    await assert.rejects(createProduct(ctx, { sku: "CJ-1", name: "Caja de tornillos", unit: "CAJA", stock: 1.5 }), /cantidades enteras/);
    console.log("3. En cajas no acepta existencia con decimales");

    // Editar sin los campos nuevos (API, importación) no los borra
    const u = await updateProduct(ctx, p.id, { sku: "CAF-1", name: "Café molido premium", unit: "KG", price: 32000 });
    assert.equal(u.brand, "Sierra"); assert.equal(u.vatType, "EXCLUDED"); assert.equal(Number(u.taxRate), 0, "sigue sin IVA"); assert.equal(Number(u.weightKg), 0.5);
    console.log("4. Editar sin los campos nuevos los conserva");

    // Vaciar un campo lo borra; volver a gravado respeta la tarifa
    const v = await updateProduct(ctx, p.id, { sku: "CAF-1", name: "Café molido premium", unit: "KG", price: 32000, brand: "", weightKg: "", vatType: "TAXED", taxRate: 5 });
    assert.equal(v.brand, null); assert.equal(v.weightKg, null); assert.equal(Number(v.taxRate), 5);
    await assert.rejects(updateProduct(ctx, p.id, { sku: "CAF-1", name: "Café", lengthCm: -1 }), /negativo/);
    console.log("5. Vaciar borra; gravado al 5 %; medidas negativas rechazadas");
    // 6. Cantidades que escribe una persona: enteras en unidades que no se fraccionan
    const wh2 = await createWarehouse(ctx, { code: "SEG", name: "Segunda" });
    const caja = await createProduct(ctx, { sku: "CJ-2", name: "Caja de tornillos", unit: "CAJA", stock: 10 });
    const wh1 = await ctx.db.warehouse.findFirstOrThrow({ where: { code: "PRI" } });
    await assert.rejects(transferProducts(ctx, { fromWarehouseId: wh1.id, toWarehouseId: wh2.id, lines: [{ productId: caja.id, quantity: 1.5 }], mode: "now" }), /caja: la cantidad debe ser entera/);
    await assert.rejects(registerInOut(ctx, { productId: caja.id, warehouseId: wh1.id, direction: "out", quantity: 0.5, reason: "Avería" }), /entera/);
    await assert.rejects(adjustStock(ctx, caja.id, wh1.stockLocationId!, 9.5), /entera/);
    await transferProducts(ctx, { fromWarehouseId: wh1.id, toWarehouseId: wh2.id, lines: [{ productId: caja.id, quantity: 2 }, { productId: p.id, quantity: 0.75 }], mode: "now" });
    console.log("6. Cajas solo enteras; kilos con decimales");
    console.log("✔ Ficha de producto OK");
  } finally {
    await prisma.organization.delete({ where: { id: o.id } });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
