import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { canSeeSession, closeSession, createOrder, isCashier, openSession, refundOrder, saveRegister, sessionSummary, visibleSessions } from "@/lib/apps/pos";
import { addCashMove, posReport, zReport } from "@/lib/apps/pos-extras";
import { createWarehouse, qtyAt } from "@/lib/apps/stock";
import { createProduct } from "@/lib/apps/inventory";
import { addComboItem } from "@/lib/apps/combos";
import { addMessage, createTicket, customerReply, helpdeskStats, rateTicket, saveTeam, submitPublicTicket, ticketByToken, updateTicket } from "@/lib/apps/helpdesk";
import { helpdeskReport } from "@/lib/apps/helpdesk-reports";

/**
 * Punto de venta y Soporte, revisión a fondo:
 *  POS: un turno por caja (aun en paralelo), cajero solo en su turno, pagos combinados y cambio, tope de descuento,
 *  IVA por tarifa, combos, cantidades enteras, cobro idempotente (doble clic / reintento), inventario una sola vez,
 *  devoluciones sin pasarse, arqueo con cierre en paralelo, reportes por cajero y aislamiento entre empresas.
 *  Soporte: asignación por equipo, SLA y vencidos, notas internas ocultas al cliente, límites del portal público,
 *  calificación una sola vez, cancelados sin respuesta, empresa suspendida y reportes.
 */
const SLUGS = ["test-pos-help-a", "test-pos-help-b"];
const EMAILS = ["admin@tph.local", "caja1@tph.local", "caja2@tph.local", "agente1@tph.local", "agente2@tph.local"];
const HOUR = 3_600_000;

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const w = { where: { organizationId: { in: ids } } };
    const models = [
      "helpdeskMessage", "helpdeskTicket", "helpdeskTeam", "helpdeskCanned", "helpdeskSettings",
      "journalEntry", "account", "accountingConfig", "posCashMove", "posOrder", "posSession", "posRegister",
      "stockMovement", "stockQuant", "transfer", "operationType", "location", "warehouse", "bom", "product", "customer", "journal",
      "activity", "notification", "domainEvent", "auditLog", "organizationModule", "membership", "role", "sequence",
    ] as const;
    for (const m of models) await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany(w).catch(() => {});
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test POS y Soporte", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra empresa", status: "ACTIVE" } });
  try {
    const db = tenantDb(o.id);
    for (const moduleKey of ["pos", "helpdesk", "inventory"]) await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey, enabled: true } });
    await prisma.organizationModule.create({ data: { organizationId: ob.id, moduleKey: "helpdesk", enabled: true } });
    const role = await prisma.role.create({ data: { organizationId: o.id, key: "ADMIN", name: "Admin", permissions: ["*"] } });
    const [admin, caja1, caja2, ag1, ag2] = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Admin", "Caja Uno", "Caja Dos", "Agente Uno", "Agente Dos"][i], passwordHash: "x" } })));
    for (const u of [admin, caja1, caja2, ag1, ag2]) await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
    const as = (id: string): ExecContext => ({ orgId: o.id, db, actorId: id });
    const A = as(admin.id), C1 = as(caja1.id), C2 = as(caja2.id);
    const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };

    // ───────────── POS: configuración ─────────────
    const wh = await createWarehouse(A, { code: "PPAL", name: "Principal" });
    const cashJ = await db.journal.create({ data: { organizationId: o.id, code: "CAJ", name: "Caja", type: "CASH" } });
    const bankJ = await db.journal.create({ data: { organizationId: o.id, code: "BNK", name: "Banco", type: "BANK" } });
    await assert.rejects(saveRegister(A, { name: "Mala", cashJournalId: bankJ.id }), /tipo caja/);
    await assert.rejects(saveRegister(A, { name: "Mala", cashJournalId: cashJ.id, maxDiscountPct: 150 }), /0 a 100/);
    const reg = await saveRegister(A, { name: "Caja 1", cashJournalId: cashJ.id, cardJournalId: bankJ.id, transferJournalId: bankJ.id, warehouseId: wh.id, maxDiscountPct: 10 });
    const reg2 = await saveRegister(A, { name: "Caja 2", cashJournalId: cashJ.id, warehouseId: wh.id });
    console.log("1. cajas: diario de efectivo obligatorio y tope de descuento validado");

    const shirt = await createProduct(A, { sku: "CAM", name: "Camiseta", price: 10_000, taxRate: 19 });
    const book = await createProduct(A, { sku: "LIB", name: "Libro", price: 20_000, taxRate: 0, vatType: "EXEMPT" });
    const food = await createProduct(A, { sku: "ALI", name: "Alimento", price: 1_000, taxRate: 5 });
    const svc = await createProduct(A, { sku: "SRV", name: "Estampado", price: 5_000, taxRate: 19, kind: "SERVICE" });
    const combo = await db.product.create({ data: { organizationId: o.id, sku: "CMB", name: "Combo 2 camisetas", price: 18_000, taxRate: 19, kind: "COMBO" } });
    await addComboItem(A, combo.id, shirt.id, 2);
    await db.stockQuant.create({ data: { organizationId: o.id, productId: shirt.id, locationId: wh.stockLocationId!, quantity: 100 } }).catch(async () => {
      await db.stockQuant.updateMany({ where: { productId: shirt.id, locationId: wh.stockLocationId! }, data: { quantity: 100 } });
    });
    const stock = (pid: string) => qtyAt(A, pid, wh.stockLocationId!);

    // ───────────── Turnos ─────────────
    await assert.rejects(openSession(C1, reg.id, -1), /base/);
    const opened = await Promise.allSettled([openSession(C1, reg.id, 50_000), openSession(C2, reg.id, 0)]);
    assert.equal(opened.filter((r) => r.status === "fulfilled").length, 1, "solo un turno abierto por caja aunque se abra en paralelo");
    assert.equal(await db.posSession.count({ where: { registerId: reg.id, status: "open" } }), 1);
    let s1 = await db.posSession.findFirstOrThrow({ where: { registerId: reg.id, status: "open" } });
    if (s1.openedById !== caja1.id) { // nos aseguramos de que el turno de la caja 1 sea de Caja Uno
      await closeSession(A, s1.id, 0, "", { manager: true });
      s1 = await openSession(C1, reg.id, 50_000);
    } else assert.equal(Number(s1.openingCash), 50_000);
    const s2 = await openSession(C2, reg2.id, 0);
    console.log("2. un solo turno abierto por caja, aun con dos aperturas simultáneas");

    // ───────────── El cajero solo maneja su turno ─────────────
    const line = [{ productId: shirt.id, quantity: 1 }];
    await assert.rejects(createOrder(C2, s1.id, { lines: line, payments: [{ method: "cash", amount: 11_900 }] }), /lo abrió otra persona/);
    await assert.rejects(closeSession(C2, s1.id, 0), /lo abrió otra persona/);
    await assert.rejects(addCashMove(C2, s1.id, { kind: "IN", amount: 1000, reason: "Sencillo", counterJournalId: bankJ.id }), /otra persona/);
    const who = (id: string, perms: string[]) => ({ actorId: id, can: (p: string) => perms.includes(p) });
    const cashier = who(caja2.id, ["pos.read", "pos.write"]), manager = who(admin.id, ["pos.read", "pos.write", "pos.manage"]), viewer = who(ag1.id, ["pos.read"]);
    assert.equal(isCashier(cashier), true); assert.equal(isCashier(manager), false); assert.equal(isCashier(viewer), false);
    assert.equal(canSeeSession(cashier, s1), false); assert.equal(canSeeSession(cashier, s2), true); assert.equal(canSeeSession(manager, s1), true);
    assert.deepEqual((await db.posSession.findMany({ where: visibleSessions(cashier), select: { id: true } })).map((x) => x.id), [s2.id]);
    console.log("3. otro cajero no vende, no mueve efectivo ni cierra un turno ajeno; solo ve el suyo");

    // ───────────── Ventas ─────────────
    // Pago combinado: 1 camiseta (11.900) + 1 libro exento (20.000) + 3 alimentos al 5 % (3.150) + servicio (5.950) = 41.000
    const cart = [{ productId: shirt.id, quantity: 1 }, { productId: book.id, quantity: 1 }, { productId: food.id, quantity: 3 }, { productId: svc.id, quantity: 1 }];
    const sale = await createOrder(C1, s1.id, { lines: cart, payments: [{ method: "card", amount: 21_000 }, { method: "cash", amount: 50_000 }] });
    assert.equal(Number(sale.order.total), 41_000);
    assert.equal(Number(sale.order.tax), 1_900 + 150 + 950);
    assert.equal(sale.change, 30_000);
    const pays = await prisma.posPayment.findMany({ where: { orderId: sale.order.id } });
    assert.deepEqual(pays.map((p) => [p.method, Number(p.amount)]).sort(), [["card", 21_000], ["cash", 20_000]]);
    await assert.rejects(createOrder(C1, s1.id, { lines: line, payments: [{ method: "card", amount: 20_000 }] }), /cambio/);
    await assert.rejects(createOrder(C1, s1.id, { lines: line, payments: [{ method: "cash", amount: 11_000 }] }), /Falta por pagar/);
    await assert.rejects(createOrder(C1, s1.id, { lines: line, payments: [{ method: "bitcoin", amount: 11_900 }] }), /Medio de pago/);
    await assert.rejects(createOrder(C1, s1.id, { lines: [{ ...line[0], discountPct: 15 }], payments: [{ method: "cash", amount: 20_000 }] }), /máximo permitido/);
    await assert.rejects(createOrder(C1, s1.id, { lines: [{ productId: shirt.id, quantity: 1.5 }], payments: [{ method: "cash", amount: 20_000 }] }), /entera/);
    const disc = await createOrder(C1, s1.id, { lines: [{ ...line[0], discountPct: 15 }], payments: [{ method: "cash", amount: 10_115 }] }, { manager: true });
    assert.equal(Number(disc.order.total), 10_115);
    const z = await zReport(A, s1.id);
    assert.deepEqual(z.byTax.map((t) => t.rate), [0, 5, 19]);
    console.log("4. pago combinado con cambio solo en efectivo, IVA por tarifa (0/5/19), tope de descuento salvo supervisor, cantidades enteras");

    // ───────────── Combos ─────────────
    const before = await stock(shirt.id);
    await createOrder(C1, s1.id, { lines: [{ productId: combo.id, quantity: 1 }], payments: [{ method: "cash", amount: 21_420 }] });
    assert.equal(await stock(shirt.id), before - 2, "el combo descuenta sus componentes");
    console.log("5. combo: al venderlo salen sus componentes del inventario");

    // ───────────── Cobro idempotente ─────────────
    const key = randomUUID();
    const s0 = await stock(shirt.id);
    const first = await createOrder(C1, s1.id, { lines: line, payments: [{ method: "cash", amount: 20_000 }], clientKey: key });
    const retry = await createOrder(C1, s1.id, { lines: line, payments: [{ method: "cash", amount: 20_000 }], clientKey: key });
    assert.equal(retry.order.id, first.order.id); assert.equal(retry.replayed, true); assert.equal(retry.change, 8_100);
    const key2 = randomUUID();
    const both = await Promise.allSettled([1, 2].map(() => createOrder(C1, s1.id, { lines: line, payments: [{ method: "cash", amount: 11_900 }], clientKey: key2 })));
    assert.ok(both.every((r) => r.status === "fulfilled"), "el doble clic no debe mostrar error");
    assert.equal(await db.posOrder.count({ where: { id: { in: [key, key2] } } }), 2);
    assert.equal(await stock(shirt.id), s0 - 2, "inventario descontado una sola vez por cobro");
    assert.equal(await db.transfer.count({ where: { sourceType: "pos_order", sourceId: { in: [key, key2] } } }), 2);
    await assert.rejects(createOrder(C1, s1.id, { lines: line, payments: [{ method: "cash", amount: 20_000 }], clientKey: "x" }), /inválida/);
    await assert.rejects(createOrder(C2, s2.id, { lines: line, payments: [{ method: "cash", amount: 20_000 }], clientKey: key }), /repetida/);
    console.log("6. doble clic y reintento con la misma clave: una sola venta y un solo descuento de inventario");

    // ───────────── Devoluciones ─────────────
    const big = await createOrder(C1, s1.id, { lines: [{ productId: shirt.id, quantity: 3 }], payments: [{ method: "card", amount: 35_700 }] });
    const bl = (await prisma.posOrderLine.findMany({ where: { orderId: big.order.id } }))[0];
    await assert.rejects(refundOrder(A, big.order.id, "card", [{ lineId: bl.id, quantity: 4 }]), /solo quedan 3/);
    await assert.rejects(refundOrder(A, big.order.id, "card", [{ lineId: bl.id, quantity: 0.5 }]), /entera/);
    const sBefore = await stock(shirt.id);
    await refundOrder(A, big.order.id, "card", [{ lineId: bl.id, quantity: 2 }]);
    await assert.rejects(refundOrder(A, big.order.id, "card", [{ lineId: bl.id, quantity: 2 }]), /solo quedan 1/);
    const rest = await refundOrder(A, big.order.id, "card");
    assert.equal(Number(rest.total), -11_900);
    await assert.rejects(refundOrder(A, big.order.id), /ya fue devuelta/);
    assert.equal(await stock(shirt.id), sBefore + 3);
    // Devolución en efectivo mayor a lo que hay en la caja 2 (vacía)
    const c2sale = await createOrder(C2, s2.id, { lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "card", amount: 11_900 }] });
    await assert.rejects(refundOrder(A, c2sale.order.id, "cash"), /solo debería haber/);
    console.log("7. devoluciones: nunca más de lo vendido, enteras, reingresan inventario y no sacan efectivo que no hay");

    // ───────────── Arqueo y cierre ─────────────
    const sum = await sessionSummary(A, s1.id);
    const closes = await Promise.allSettled([closeSession(C1, s1.id, sum.expectedCash - 1000), closeSession(C1, s1.id, sum.expectedCash)]);
    assert.equal(closes.filter((r) => r.status === "fulfilled").length, 1, "el turno se cierra una sola vez");
    const closed = (closes.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof closeSession>>>).value;
    const after = await db.posSession.findUniqueOrThrow({ where: { id: s1.id } });
    assert.equal(Number(after.expectedCash), sum.expectedCash);
    assert.equal(closed.difference, Number(after.closingCash) - sum.expectedCash);
    await assert.rejects(createOrder(C1, s1.id, { lines: line, payments: [{ method: "cash", amount: 20_000 }] }), /cerrado/);
    await assert.rejects(addCashMove(C1, s1.id, { kind: "IN", amount: 1000, reason: "Tarde", counterJournalId: bankJ.id }), /cerrado/);
    await assert.rejects(closeSession(C1, s1.id, 0), /ya está cerrado/);
    console.log("8. arqueo: esperado y diferencia, cierre único aun en paralelo, sin ventas ni movimientos después");

    // ───────────── Reportes y aislamiento ─────────────
    const range = { from: new Date(Date.now() - HOUR), to: new Date(Date.now() + HOUR) };
    const mine = await posReport(A, { ...range, openedById: caja2.id });
    assert.equal(mine.tickets, 1);
    const all = await posReport(A, range);
    assert.ok(all.tickets > mine.tickets);
    assert.equal(await ctxB.db.posOrder.findUnique({ where: { id: sale.order.id } }), null);
    assert.equal(await ctxB.db.posSession.findUnique({ where: { id: s2.id } }), null);
    await assert.rejects(createOrder(ctxB, s2.id, { lines: line, payments: [{ method: "cash", amount: 20_000 }] }));
    await assert.rejects(refundOrder(ctxB, c2sale.order.id));
    console.log("9. reporte por cajero; otra empresa no ve ni opera ventas, turnos ni devoluciones ajenas");

    // ───────────── Soporte: equipos, asignación y SLA ─────────────
    const team = await saveTeam(A, { name: "Garantías", sla: { 0: 72, 1: 48, 2: 24, 3: 8 }, firstResponse: { 0: 24, 1: 8, 2: 4, 3: 1 }, publicForm: true, assignMode: "round_robin", memberIds: [ag1.id, ag2.id] });
    const hidden = await saveTeam(A, { name: "Interno", sla: { 0: 72, 1: 48, 2: 24, 3: 8 }, publicForm: false });
    const t1 = await createTicket(A, { teamId: team.id, subject: "No enciende", priority: 3, contactEmail: "cli@x.co", contactName: "Cliente" });
    const t2 = await createTicket(A, { teamId: team.id, subject: "Ruido", priority: 1 });
    assert.deepEqual([t1.assigneeId, t2.assigneeId].sort(), [ag1.id, ag2.id].sort(), "en turno: uno a cada agente");
    assert.equal(t1.slaDeadline!.getTime() - t1.createdAt.getTime(), 8 * HOUR);
    assert.equal(t1.firstResponseDeadline!.getTime() - t1.createdAt.getTime(), 1 * HOUR);
    await db.helpdeskTicket.update({ where: { id: t2.id }, data: { slaDeadline: new Date(Date.now() - HOUR) } });
    assert.equal((await helpdeskStats(A)).overdue, 1);
    console.log("10. asignación en turno por equipo, SLA y primera respuesta por prioridad, vencidos");

    // ───────────── Respuestas públicas e internas ─────────────
    await addMessage(as(ag1.id), t1.id, "NOTA-INTERNA-SECRETA", true, "Agente Uno");
    let t = await db.helpdeskTicket.findUniqueOrThrow({ where: { id: t1.id } });
    assert.equal(t.firstResponseAt, null); assert.equal(t.stage, "new");
    await addMessage(as(ag1.id), t1.id, "Hola, ya lo revisamos", false, "Agente Uno");
    t = await db.helpdeskTicket.findUniqueOrThrow({ where: { id: t1.id } });
    assert.ok(t.firstResponseAt); assert.equal(t.stage, "in_progress");
    await updateTicket(A, t1.id, { stage: "waiting" });
    const portal = await ticketByToken(t1.accessToken);
    assert.ok(portal);
    assert.ok(!portal.ticket.messages.some((m) => m.internal || m.body.includes("NOTA-INTERNA")), "el cliente no ve notas internas ni cambios de etapa");
    assert.ok(portal.ticket.messages.some((m) => m.body === "Hola, ya lo revisamos"));
    assert.equal(await ticketByToken("x"), null);
    assert.equal(await ticketByToken("a".repeat(500)), null);
    console.log("11. notas internas ocultas en el enlace del cliente; la respuesta pública marca la primera respuesta");

    // ───────────── Cliente: responder, calificar una vez ─────────────
    await customerReply(t1.accessToken, "Sigue igual");
    assert.equal((await db.helpdeskTicket.findUniqueOrThrow({ where: { id: t1.id } })).stage, "in_progress");
    await assert.rejects(rateTicket(t1.accessToken, 5, ""), /resuelto/);
    await updateTicket(A, t1.id, { stage: "solved" });
    await assert.rejects(rateTicket(t1.accessToken, 6, ""), /1 a 5/);
    const rates = await Promise.allSettled([rateTicket(t1.accessToken, 5, "Excelente"), rateTicket(t1.accessToken, 1, "Otra vez")]);
    assert.equal(rates.filter((r) => r.status === "fulfilled").length, 1, "una sola calificación aunque lleguen dos a la vez");
    await assert.rejects(rateTicket(t1.accessToken, 2, ""), /Ya calificaste/);
    for (let i = 0; i < 9; i++) await customerReply(t1.accessToken, `Mensaje ${i}`);
    await assert.rejects(customerReply(t1.accessToken, "Uno más"), /muchos mensajes/);
    await assert.rejects(customerReply(t1.accessToken, "x".repeat(10_001)), /muy largo/);
    await updateTicket(A, t2.id, { stage: "cancelled" });
    await assert.rejects(customerReply(t2.accessToken, "Hola"), /cancelada/);
    console.log("12. el cliente responde (reabre), califica una sola vez, con límite de mensajes; cancelados no reciben respuestas");

    // ───────────── Formulario público ─────────────
    const form = (email: string, extra: Partial<Parameters<typeof submitPublicTicket>[1]> = {}) =>
      submitPublicTicket(SLUGS[0], { teamId: team.id, name: "Ana", email, subject: "Ayuda", description: "No funciona", ...extra });
    await assert.rejects(form("bot@x.co", { honeypot: "spam" }), /No se pudo enviar/);
    await assert.rejects(form("bot@x.co", { startedAt: Date.now() }), /demasiado rápido/);
    await assert.rejects(form("ana@x.co", { teamId: hidden.id }), /tipo de solicitud/);
    const teamB = await saveTeam(ctxB, { name: "Ajeno", sla: { 0: 72, 1: 48, 2: 24, 3: 8 }, publicForm: true });
    await assert.rejects(form("ana@x.co", { teamId: teamB.id }), /tipo de solicitud/);
    await assert.rejects(form("ana@x.co", { description: "x".repeat(10_001) }), /muy larga/);
    const pub = await form("ana@x.co");
    const created = await db.helpdeskTicket.findFirstOrThrow({ where: { number: pub.number } });
    assert.equal(created.channel, "web"); assert.equal(created.organizationId, o.id); assert.ok(created.assigneeId);
    await form("ana@x.co"); await form("ana@x.co");
    await assert.rejects(form("ana@x.co"), /última hora/);
    const ip = `10.0.0.${Math.floor(Math.random() * 200)}`;
    for (let i = 0; i < 5; i++) await form(`ip${i}@x.co`, { ip });
    await assert.rejects(form("ip9@x.co", { ip }), /muchas solicitudes/);
    console.log("13. formulario público: antirrobots, solo equipos públicos de la empresa, límites por correo e IP");

    // ───────────── Empresa suspendida y reportes ─────────────
    await prisma.organization.update({ where: { id: o.id }, data: { status: "SUSPENDED" } });
    assert.equal(await ticketByToken(t1.accessToken), null);
    await assert.rejects(customerReply(t1.accessToken, "Hola"), /no encontrado/);
    await prisma.organization.update({ where: { id: o.id }, data: { status: "ACTIVE" } });
    await updateTicket(A, t1.id, { stage: "solved" }); // las respuestas del cliente lo habían reabierto
    // Al reabrirse se limpió la calificación anterior: puede calificar de nuevo
    assert.equal((await A.db.helpdeskTicket.findUniqueOrThrow({ where: { id: t1.id } })).rating, null);
    await rateTicket(t1.accessToken, 4, "Ya quedó");
    const rep = await helpdeskReport(A, { from: new Date(Date.now() - 24 * HOUR), to: new Date(Date.now() + HOUR) });
    assert.equal(rep.ratings, 1); assert.equal(rep.solved, 1); assert.ok(rep.created >= 9);
    assert.equal(await ctxB.db.helpdeskTicket.findUnique({ where: { id: t1.id } }), null);
    console.log("14. empresa suspendida: el enlace deja de funcionar; reportes y aislamiento ok");

    console.log("\nOK: punto de venta y soporte");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
