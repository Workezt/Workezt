import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { createQuote } from "@/lib/apps/sales";
import { salesOrderFromQuote, createSalesOrder } from "@/lib/apps/sales-orders";
import { invoiceFromSalesOrder } from "@/lib/apps/invoicing";
import { createWarehouse } from "@/lib/apps/stock";
import { adjustCard, generateCards, importCards, redeemCard, resolveCode, saveProgram } from "@/lib/apps/loyalty";
import { acceptQuote, declineQuote, generateVariants, portalData, quoteByToken, salesAnalysis, saveAttribute, saveTeam, shareQuote, teamFor, teamProgress, templateFromQuote, waNumber } from "@/lib/apps/sales-extras";
import { closeSession, createOrder, ensurePos, openSession, refundOrder } from "@/lib/apps/pos";

/** Ventas 2: lealtad, cupones, códigos, tarjetas regalo, cotización en línea con firma, portal, equipos, análisis y variantes. */
const SIG = "data:image/png;base64," + "iVBORw0KGgo".repeat(40);

async function cleanup(slugs: string[]) {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: slugs } }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  for (const m of ["loyaltyMove", "loyaltyCard", "loyaltyProgram", "salesTeam", "quoteTemplate", "deliveryMethod", "productAttribute", "posOrder", "posSession", "posRegister",
    "payment", "invoice", "stockMovement", "stockQuant", "transfer", "salesOrder", "quote", "operationType", "location", "warehouse", "product", "customer",
    "journal", "activity", "notification", "domainEvent", "membership", "role", "sequence"] as const) {
    await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany(w);
  }
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { email: { in: ["v1@test-s2.co", "v2@test-s2.co"] } } });
}

async function main() {
  assert.equal(waNumber("300 123 4567"), "573001234567");
  assert.equal(waNumber("+57 300-123-4567"), "573001234567");
  await cleanup(["test-s2", "test-s2-b"]);
  const o = await prisma.organization.create({ data: { slug: "test-s2", name: "Test Ventas", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: "test-s2-b", name: "Otra", status: "ACTIVE" } });
  await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: "sales", enabled: true } }); // enlaces públicos exigen Ventas activa
  const role = await prisma.role.create({ data: { organizationId: o.id, key: "ADMIN", name: "Admin", permissions: ["*"] } });
  const v1 = await prisma.user.create({ data: { email: "v1@test-s2.co", name: "Vendedor Uno", passwordHash: "x" } });
  const v2 = await prisma.user.create({ data: { email: "v2@test-s2.co", name: "Vendedor Dos", passwordHash: "x" } });
  for (const u of [v1, v2]) await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
  const db = tenantDb(o.id);
  const ctx: ExecContext = { orgId: o.id, db, actorId: v1.id };
  const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };
  await createWarehouse(ctx, { code: "PPAL", name: "Principal" });
  const prod = await db.product.create({ data: { organizationId: o.id, sku: "SET", name: "Set Kliniu", price: 100_000, cost: 60_000, taxRate: 19, kind: "SERVICE", category: "Kits" } });
  const cust = await db.customer.create({ data: { organizationId: o.id, name: "Erika Amaya", taxId: "900123", email: "erika@x.co", phone: "3142964048", city: "Bucaramanga" } });

  // ── Equipos ──
  const team = await saveTeam(ctx, { name: "Kliniu Colombia", leaderId: v1.id, memberIds: [v2.id], monthlyTarget: 1_000_000 });
  assert.equal(await teamFor(ctx, v2.id), team.id);
  await assert.rejects(() => saveTeam(ctx, { name: "X", memberIds: ["nadie"], monthlyTarget: 0 }), /no pertenecen/);
  console.log("1. equipos: líder y miembros, vendedor → equipo, miembros ajenos rechazados: ok");

  // ── Programas ──
  const pts = await saveProgram(ctx, { name: "Puntos K", type: "loyalty", active: true, pos: true, earnPoints: 1, earnPerAmount: 1000, pointValue: 10, minRedeem: 100 });
  const promo = await saveProgram(ctx, { name: "Bienvenida", type: "promo_code", active: true, pos: true, discountPct: 10, code: "bienvenido10", minAmount: 50_000 });
  assert.equal(promo.code, "BIENVENIDO10");
  await assert.rejects(() => saveProgram(ctx, { name: "Dup", type: "promo_code", active: true, pos: true, discountPct: 5, code: "BIENVENIDO10" }), /ya existe/);
  await assert.rejects(() => saveProgram(ctx, { name: "Sin", type: "coupons", active: true, pos: true }), /descuento/);
  const cpn = await saveProgram(ctx, { name: "Cupón 20k", type: "coupons", active: true, pos: true, discountFixed: 20_000 });
  const gift = await saveProgram(ctx, { name: "Tarjeta regalo", type: "gift_card", active: true, pos: true });
  const [coupon] = await generateCards(ctx, cpn.id, 1);
  const [gc] = await generateCards(ctx, gift.id, 1, { amount: 30_000 });
  const doc = { customerId: cust.id, subtotal: 200_000, total: 238_000, taxRate: 19 };
  const lp = await resolveCode(ctx, "bienvenido10", doc);
  assert.equal(lp.unitPrice, -20_000);
  await assert.rejects(() => resolveCode(ctx, "BIENVENIDO10", { ...doc, subtotal: 10_000 }), /aplica desde/);
  await assert.rejects(() => resolveCode(ctx, "NOEXISTE", doc), /no existe/);
  const lg = await resolveCode(ctx, gc, doc);
  assert.deepEqual([lg.unitPrice, lg.taxRate, lg.rewardPoints], [-30_000, 0, 30_000]);
  console.log("2. programas: código promocional (único, compra mínima), cupón fijo, tarjeta regalo con saldo: ok");

  // ── Cotización con secciones, notas, cupón y tarjeta regalo → pedido ──
  const lc = await resolveCode(ctx, coupon, doc);
  const q = await createQuote(ctx, {
    customerId: cust.id, paymentMethod: "Contra entrega", lines: [
      { kind: "SECTION", description: "Kit principal" },
      { kind: "PRODUCT", productId: prod.id, description: prod.name, quantity: 2, unitPrice: 100_000, taxRate: 19 },
      { kind: "NOTE", description: "CONTRA ENTREGA · ENTREGA 2 A 3 DÍAS" },
      { ...lc, productId: null }, { ...lg, productId: null },
    ],
  });
  assert.equal(q.teamId, team.id); // equipo del vendedor
  // subtotal 200.000 − 20.000 (cupón) − 30.000 (regalo) = 150.000 · IVA 19 % de 180.000 = 34.200
  assert.deepEqual([Number(q.subtotal), Number(q.tax), Number(q.total)], [150_000, 34_200, 184_200]);
  await assert.rejects(() => createQuote(ctx, { customerId: cust.id, lines: [{ kind: "PRODUCT", productId: prod.id, description: "x", quantity: 1, unitPrice: 10 }, { kind: "DISCOUNT", description: "Malo", unitPrice: 50 }] }), /negativo/);
  await assert.rejects(() => createQuote(ctx, { customerId: cust.id, lines: [{ kind: "PRODUCT", productId: prod.id, description: "x", quantity: 1, unitPrice: 10 }, { kind: "DISCOUNT", description: "Grande", unitPrice: -100 }] }), /superar/);

  // Compartir y firmar en línea
  const sh = await shareQuote(ctx, q.id, "https://app.test", "whatsapp");
  assert.ok(sh.wa.startsWith("https://wa.me/573142964048?text="));
  assert.equal((await db.quote.findUniqueOrThrow({ where: { id: q.id } })).status, "sent");
  const tok = sh.url.split("/f/q/")[1];
  assert.ok(await quoteByToken(tok));
  assert.equal(await quoteByToken("x".repeat(24)), null);
  await assert.rejects(() => acceptQuote(tok, { name: "Erika", signature: "nope", accept: true }), /firma/);
  await assert.rejects(() => acceptQuote(tok, { name: "Erika Amaya", signature: SIG, accept: false }), /aceptar/);
  await acceptQuote(tok, { name: "Erika Amaya", signature: SIG, accept: true });
  await assert.rejects(() => acceptQuote(tok, { name: "Erika Amaya", signature: SIG, accept: true }), /ya fue aceptada/);
  await assert.rejects(() => declineQuote(tok, "caro"), /ya fue aceptada/);
  assert.ok(await db.notification.count({ where: { userId: v1.id } }) >= 1);
  console.log("3. cotización: secciones, notas, cupón y regalo con IVA correcto, equipo automático, WhatsApp, firma en línea única: ok");

  await db.quote.update({ where: { id: q.id }, data: { status: "approved" } });
  const so = await salesOrderFromQuote(ctx, q.id);
  const soLines = await db.salesOrderLine.findMany({ where: { salesOrderId: so.id }, orderBy: { position: "asc" } });
  assert.deepEqual(soLines.map((l) => l.kind), ["SECTION", "PRODUCT", "NOTE", "DISCOUNT", "DISCOUNT"]);
  assert.deepEqual([so.paymentMethod, so.teamId, Number(so.total)], ["Contra entrega", team.id, 184_200]);
  assert.equal(Number((await db.loyaltyCard.findFirstOrThrow({ where: { code: coupon } })).points), 0); // cupón usado
  assert.equal(Number((await db.loyaltyCard.findFirstOrThrow({ where: { code: gc } })).points), 0); // saldo consumido
  const card = await db.loyaltyCard.findFirstOrThrow({ where: { programId: pts.id, customerId: cust.id } });
  assert.equal(Number(card.points), 184); // 1 punto por cada $1.000 del total
  await assert.rejects(() => resolveCode(ctx, coupon, doc), /ya fue usado/);
  const inv = await invoiceFromSalesOrder(ctx, so.id);
  assert.equal(Number(inv.total), 184_200);
  console.log("4. pedido: conserva secciones/notas/descuentos, consume cupón y regalo, suma puntos; factura con descuentos: ok");

  // Canje de puntos: no alcanza → el pedido no se crea (transacción)
  await adjustCard(ctx, card.id, -134, "Prueba");
  await assert.rejects(() => redeemCard(ctx, card.id, { customerId: cust.id, total: 100_000 }), /al menos 100/);
  await assert.rejects(() => adjustCard(ctx, card.id, -51, "x"), /negativo/);
  await adjustCard(ctx, card.id, 950, "Bono bienvenida");
  const rp = await redeemCard(ctx, card.id, { customerId: cust.id, total: 5_000 });
  assert.deepEqual([rp.unitPrice, rp.rewardPoints], [-5_000, 500]); // 500 puntos × $10
  const before = await db.salesOrder.count();
  await db.loyaltyCard.update({ where: { id: card.id }, data: { points: 100 } }); // alguien gastó los puntos
  await assert.rejects(() => createSalesOrder(ctx, { customerId: cust.id, lines: [{ productId: prod.id, description: "x", quantity: 1, unitPrice: 100_000 }, { ...rp }] }), /suficientes/);
  assert.equal(await db.salesOrder.count(), before);
  console.log("5. canje de puntos: mínimo, valor del punto, sin saldo suficiente no se crea el pedido: ok");

  // Importar tarjetas (Odoo)
  const im = await importCards(ctx, pts.id, "codigo;cliente;puntos\nK-001;900123;1.250\nK-002;nadie@x.co;30\nK-001;erika@x.co;1300");
  assert.equal(im.created, 2);
  assert.equal(im.updated, 1);
  assert.equal(Number((await db.loyaltyCard.findFirstOrThrow({ where: { code: "K-001" } })).points), 1300);
  assert.ok(im.errors.some((e) => /no encontrado/.test(e)));
  console.log("6. importar tarjetas: crea, actualiza saldo, relaciona clientes por NIT o correo: ok");

  // ── Portal, plantillas ──
  const { ensurePortalToken } = await import("@/lib/apps/sales-extras");
  const portal = await portalData(await ensurePortalToken(ctx, cust.id));
  assert.equal(portal!.quotes.length, 1);
  assert.equal(portal!.orders.length, 1);
  assert.ok(portal!.cards.some((c) => c.code === "K-001"));
  const tpl = await templateFromQuote(ctx, q.id, "Kit estándar");
  assert.equal((tpl.lines as unknown[]).length, 3); // sin descuentos
  console.log("7. portal del cliente (cotizaciones, pedidos, puntos) y plantilla desde cotización: ok");

  // ── Análisis y metas ──
  const ym = new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" }).slice(0, 7);
  const prog = await teamProgress(ctx, ym);
  assert.equal(prog[0].sales, 150_000);
  const an = await salesAnalysis(ctx, { from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000), dim: "product", dim2: "team" });
  assert.equal(an.totals.amount, 150_000);
  assert.equal(an.totals.margin, 150_000 - 120_000);
  assert.equal(an.rows.find((r) => r.key.includes("Set Kliniu"))!.qty, 2);
  assert.ok(an.rows.some((r) => r.key === "Descuentos y recompensas" && r.amount === -50_000));
  assert.deepEqual(an.columns, ["Kliniu Colombia"]);
  console.log("8. análisis por producto y equipo (margen, descuentos) y avance de metas: ok");

  // ── Variantes ──
  await saveAttribute(ctx, { name: "Color", values: ["Rojo", "Azul", "Rojo"] });
  await saveAttribute(ctx, { name: "Talla", values: ["S", "M"] });
  await assert.rejects(() => saveAttribute(ctx, { name: "color", values: ["x"] }), /Ya existe/);
  const shirt = await db.product.create({ data: { organizationId: o.id, sku: "CAM", name: "Camiseta", price: 30_000 } });
  await ctx.db.product.update({ where: { id: shirt.id }, data: { contentQty: 100, contentUnit: "M", purchaseUnit: "Caja", purchaseFactor: 12 } });
  assert.deepEqual(await generateVariants(ctx, shirt.id, { Color: ["Rojo", "Azul"], Talla: ["S", "M"] }), { created: 4, skipped: 0 });
  // Las variantes conservan cuánto trae cada unidad y el empaque de compra
  for (const v of await ctx.db.product.findMany({ where: { parentId: shirt.id } })) assert.deepEqual([Number(v.contentQty), v.contentUnit, v.purchaseUnit, Number(v.purchaseFactor)], [100, "M", "Caja", 12]);
  assert.deepEqual(await generateVariants(ctx, shirt.id, { Color: ["Rojo", "Verde"], Talla: ["S"] }), { created: 0, skipped: 1 }); // Verde no existe; Rojo-S ya existe
  const vs = await db.product.findMany({ where: { parentId: shirt.id }, orderBy: { sku: "asc" } });
  assert.ok(vs.some((v) => v.sku === "CAM-AZUL-M" && v.name === "Camiseta (Azul, M)" && Number(v.price) === 30_000));
  await assert.rejects(() => generateVariants(ctx, vs[0].id, { Color: ["Rojo"] }), /principal/);
  console.log("9. variantes: atributos sin duplicados, combinaciones, SKU, sin repetir, no sobre variantes: ok");

  // ── Punto de venta con recompensas ──
  await ensurePos(ctx);
  const reg = await db.posRegister.findFirstOrThrow();
  const s = await openSession(ctx, reg.id, 0);
  const goods = await db.product.create({ data: { organizationId: o.id, sku: "JAB", name: "Jabón", price: 10_000, taxRate: 19 } });
  await assert.rejects(() => createOrder(ctx, s.id, { customerId: cust.id, lines: [{ productId: goods.id, quantity: 1 }], payments: [{ method: "cash", amount: 50_000 }], rewardCodes: ["BIENVENIDO10"] }), /aplica desde/);
  const ptsBefore = Number((await db.loyaltyCard.findFirstOrThrow({ where: { id: card.id } })).points);
  const sale = await createOrder(ctx, s.id, { customerId: cust.id, lines: [{ productId: goods.id, quantity: 10 }], payments: [{ method: "cash", amount: 200_000 }], rewardCodes: ["bienvenido10"], redeemCardId: card.id });
  // 100.000 − 10 % = 90.000 + IVA 17.100 = 107.100 − 1.000 (100 pts × $10) = 106.100
  assert.equal(Number(sale.order.total), 106_100);
  assert.equal(sale.points, 106);
  assert.equal(Number((await db.loyaltyCard.findFirstOrThrow({ where: { id: card.id } })).points), ptsBefore - 100 + 106);
  await refundOrder(ctx, sale.order.id);
  assert.equal(Number((await db.loyaltyCard.findFirstOrThrow({ where: { id: card.id } })).points), ptsBefore); // devolución reversa canje y puntos
  await closeSession(ctx, s.id, 0);
  console.log("10. punto de venta: código promocional, canje de puntos, puntos ganados y reversión en devolución: ok");

  // ── Aislamiento ──
  await assert.rejects(() => resolveCode(ctxB, "BIENVENIDO10", doc), /no existe/);
  await assert.rejects(() => redeemCard(ctxB, card.id, doc));
  await assert.rejects(() => createQuote(ctxB, { customerId: cust.id, lines: [{ kind: "PRODUCT", description: "x", quantity: 1, unitPrice: 1 }] }), /no encontrado/);
  await assert.rejects(() => generateVariants(ctxB, shirt.id, { Color: ["Rojo"] }));
  assert.equal((await salesAnalysis(ctxB, { from: new Date(0), to: new Date(Date.now() + 86_400_000), dim: "month" })).rows.length, 0);
  console.log("11. aislamiento: otra empresa no usa códigos, tarjetas, clientes, productos ni ve ventas ajenas: ok");
  await cleanup(["test-s2", "test-s2-b"]);
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
