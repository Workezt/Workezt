import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { adjustStock, closeTransit, createTransfer, createWarehouse, operationType, qtyAt, registerInOut, reverseTransfer, transferProducts, updateWarehouse, validateTransfer, virtualLocation } from "@/lib/apps/stock";
import { applyPhysicalCount } from "@/lib/apps/counts";
import { createProduct } from "@/lib/apps/inventory";
import { ensureBaseRoles } from "@/lib/templates/apply";

/** Bodegas con responsable: Juan envía, solo María recibe en su bodega. */
async function main() {
  const SLUG = "test-receivers", EMAILS = ["juan@test-receivers.local", "maria@test-receivers.local", "admin@test-receivers.local"];
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Test responsables", status: "ACTIVE" } });
  const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
  try {
    await ensureBaseRoles(base);
    const role = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const [juan, maria, admin] = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Juan", "María", "Admin"][i], passwordHash: "x" } })));
    for (const u of [juan, maria, admin]) await base.db.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
    // Juan y María sin permiso de administrar usuarios; el admin sí
    const as = (id: string, admin = false) => ({ ...base, actorId: id, can: (p: string) => admin || p !== "org.users.manage" }) as ExecContext;
    const J = as(juan.id), M = as(maria.id), A = as(admin.id, true);

    const wh = await createWarehouse(A, { code: "WH", name: "Principal" });
    const bis = await createWarehouse(A, { code: "BIS", name: "Bodega de biscocho", receiverIds: [maria.id] });
    const p = await createProduct(A, { sku: "A-1", name: "Plato", stock: 10 });
    const at = (w: { stockLocationId: string | null }) => qtyAt(base, p.id, w.stockLocationId!);
    const line = [{ productId: p.id, quantity: 4 }];

    // 1. «Mover ahora» de Juan a la bodega de María sale en camino: no entra sin que ella confirme
    const r = await transferProducts(J, { fromWarehouseId: wh.id, toWarehouseId: bis.id, lines: line, mode: "now" });
    assert.ok(r.arrivalId, "debe quedar en camino");
    assert.equal(await at(wh), 6); assert.equal(await at(bis), 0);
    console.log("1. Mover ahora de Juan → en camino, BIS sigue en 0");

    // 2. María recibe la notificación
    assert.equal(await base.db.notification.count({ where: { userId: maria.id, link: `/inventory/transfers/${r.arrivalId}` } }), 1);
    console.log("2. María recibió la notificación");

    // 3. Juan no puede confirmar la llegada ni cerrarla
    await assert.rejects(validateTransfer(J, r.arrivalId!), /Solo María puede recibir/);
    await assert.rejects(closeTransit(J, r.arrivalId!, "lost", "x"), /Solo María puede cerrar/);
    console.log("3. Juan no puede confirmar ni dar por perdido");

    // 4. María sí
    await validateTransfer(M, r.arrivalId!);
    assert.equal(await at(bis), 4);
    console.log("4. María confirma: BIS = 4");

    // 5. Un pendiente que valida Juan también sale en camino
    const pend = await transferProducts(J, { fromWarehouseId: wh.id, toWarehouseId: bis.id, lines: [{ productId: p.id, quantity: 1 }], mode: "pending" });
    const v = await validateTransfer(J, pend.id);
    assert.ok(v.arrivalId); assert.equal(await at(bis), 4);
    await closeTransit(M, v.arrivalId!, "return");
    assert.equal(await at(wh), 6);
    console.log("5. Pendiente validado por Juan → en camino; María lo devuelve al origen");

    // 6. María sí puede mover directo a su propia bodega y desde ella
    await transferProducts(M, { fromWarehouseId: wh.id, toWarehouseId: bis.id, lines: [{ productId: p.id, quantity: 1 }], mode: "now" });
    await transferProducts(M, { fromWarehouseId: bis.id, toWarehouseId: wh.id, lines: [{ productId: p.id, quantity: 1 }], mode: "now" });
    assert.equal(await at(bis), 4);
    console.log("6. María mueve directo hacia y desde BIS");

    // 6b. Juan no saca de la bodega de María: su «Mover ahora» queda pendiente, María recibe el aviso y despacha
    const ask = await transferProducts(J, { fromWarehouseId: bis.id, toWarehouseId: wh.id, lines: [{ productId: p.id, quantity: 1 }], mode: "now" });
    assert.equal(ask.dispatcher, "María"); assert.equal(ask.status === "done", false);
    assert.equal(await at(bis), 4);
    assert.equal(await base.db.notification.count({ where: { userId: maria.id, link: `/inventory/transfers/${ask.id}` } }), 1);
    await assert.rejects(validateTransfer(J, ask.id), /Solo María puede despachar/);
    await validateTransfer(M, ask.id);
    assert.equal(await at(bis), 3);
    await transferProducts(M, { fromWarehouseId: wh.id, toWarehouseId: bis.id, lines: [{ productId: p.id, quantity: 1 }], mode: "now" });
    // Un despacho a cliente desde BIS tampoco lo confirma Juan
    const dop = await operationType(base, bis.id, "DELIVERY");
    const dl = await createTransfer(J, { operationTypeId: dop.id, lines: [{ productId: p.id, quantity: 1 }] });
    await assert.rejects(validateTransfer(J, dl.id), /Solo María puede despachar/);
    await base.db.transfer.update({ where: { id: dl.id }, data: { status: "canceled" } });
    console.log("6b. Juan pide desde BIS: queda pendiente, María avisada y solo ella despacha");

    // 7. Juan no puede ponerse de responsable; el admin y María sí cambian quién recibe
    await assert.rejects(updateWarehouse(J, bis.id, { name: bis.name, receiverIds: [juan.id] }), /Solo un administrador/);
    await assert.rejects(updateWarehouse(J, wh.id, { name: wh.name, receiverIds: [juan.id] }), /Solo un administrador/);
    await updateWarehouse(J, bis.id, { name: "Biscocho" }); // editar otros datos sin tocar quién recibe
    await updateWarehouse(M, bis.id, { name: "Biscocho", receiverIds: [maria.id, juan.id] });
    await updateWarehouse(A, bis.id, { name: "Biscocho", receiverIds: [maria.id] });
    assert.deepEqual((await base.db.warehouse.findUniqueOrThrow({ where: { id: bis.id } })).receiverIds, [maria.id]);
    console.log("7. Juan no se asigna; María y el admin cambian responsables");

    // 9. Entradas, salidas y conteos en la bodega de María: solo ella (los procesos automáticos sí)
    await assert.rejects(registerInOut(J, { productId: p.id, warehouseId: bis.id, direction: "in", quantity: 1, reason: "Sobrante" }), /Solo María puede ajustar/);
    await assert.rejects(registerInOut(J, { productId: p.id, warehouseId: bis.id, direction: "out", quantity: 1, reason: "Avería" }), /Solo María puede ajustar/);
    await assert.rejects(adjustStock(J, p.id, bis.stockLocationId!, 0), /Solo María puede ajustar/);
    await registerInOut(M, { productId: p.id, warehouseId: bis.id, direction: "in", quantity: 1, reason: "Sobrante" });
    await adjustStock(M, p.id, bis.stockLocationId!, 4);
    await adjustStock(base, p.id, bis.stockLocationId!, 4); // sin persona (proceso automático)
    await registerInOut(J, { productId: p.id, warehouseId: wh.id, direction: "in", quantity: 1, reason: "Sobrante" }); // WH no tiene responsables
    assert.equal(await at(bis), 4);
    console.log("9. Solo María ajusta BIS; Juan ajusta WH");

    // 10. Lo que llega del proveedor a la bodega de María también lo confirma ella
    const rop = await operationType(base, bis.id, "RECEIPT");
    const rc = await createTransfer(J, { operationTypeId: rop.id, lines: [{ productId: p.id, quantity: 2 }] });
    await assert.rejects(validateTransfer(J, rc.id), /Solo María puede recibir/);
    await validateTransfer(M, rc.id);
    assert.equal(await at(bis), 6);
    console.log("10. Recepción de proveedor en BIS: Juan no, María sí");

    // 11. Deshacer un ajuste de BIS es otro ajuste: solo María
    const sal = await registerInOut(M, { productId: p.id, warehouseId: bis.id, direction: "out", quantity: 2, reason: "Avería" });
    await assert.rejects(reverseTransfer(J, sal.id), /Solo María puede ajustar/);
    await reverseTransfer(M, sal.id);
    assert.equal(await at(bis), 6);
    console.log("11. Deshacer la salida de BIS: Juan no, María sí");

    // 12. Crear un producto con existencia inicial en un almacén principal ajeno no deja el producto a medias
    await updateWarehouse(A, wh.id, { name: wh.name, receiverIds: [maria.id] });
    await assert.rejects(createProduct(J, { sku: "A-9", name: "Taza", stock: 3 }), /Solo María puede ajustar/);
    assert.equal(await base.db.product.count({ where: { sku: "A-9" } }), 0);
    await updateWarehouse(A, wh.id, { name: wh.name, receiverIds: [] });
    console.log("12. Producto con existencia inicial: se rechaza antes de crearlo");

    // 13. Conteo físico: se revisa todo antes de ajustar (permiso y unidades enteras)
    const p2 = await createProduct(A, { sku: "A-2", name: "Pocillo", stock: 0 });
    await assert.rejects(applyPhysicalCount(J, bis.id, [{ productId: p.id, counted: 7 }]), /Solo María puede ajustar/);
    await assert.rejects(applyPhysicalCount(M, bis.id, [{ productId: p.id, counted: 7 }, { productId: p2.id, counted: 2.5 }]), /cantidad debe ser entera/);
    assert.equal(await at(bis), 6, "el conteo no se aplica a medias");
    console.log("13. Conteo: Juan no puede y un 2,5 en unidades no deja nada a medias");

    // 14. Validar todo lo pendiente aunque tenga decimales (p. ej. lo que dejó una receta); escribir 1,5 a mano no
    const adj = await virtualLocation(base, "ADJUSTMENT");
    const iop = await operationType(base, wh.id, "INTERNAL");
    const frac = await createTransfer(J, { operationTypeId: iop.id, srcLocationId: wh.stockLocationId!, destLocationId: adj.id, lines: [{ productId: p.id, quantity: 2.5 }] });
    const fl = (await base.db.transferLine.findFirstOrThrow({ where: { transferId: frac.id } })).id;
    await assert.rejects(validateTransfer(J, frac.id, { [fl]: 1.5 }), /cantidad debe ser entera/);
    await validateTransfer(J, frac.id, { [fl]: 2.5 });
    console.log("14. Pendiente con decimales se valida completo; una cantidad parcial con decimales no");

    // 8. Solo personas activas de la empresa
    await assert.rejects(updateWarehouse(A, bis.id, { name: "Biscocho", receiverIds: ["no-existe"] }), /personas activas/);
    console.log("8. No acepta personas ajenas");
    console.log("✔ Responsables de bodega OK");
  } finally {
    await prisma.organization.delete({ where: { id: o.id } });
    await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
