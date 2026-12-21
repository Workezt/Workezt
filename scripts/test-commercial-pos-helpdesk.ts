import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import {
  approveSessionDifference, closeSession, CONSUMIDOR_FINAL, createOrder, denominationTotal, ensurePos, methodCounts, openSession, refundOrder,
  retryPosStock, saveRegister, sessionSummary, setRegisterActive,
} from "@/lib/apps/pos";
import { addCashMove } from "@/lib/apps/pos-extras";
import { createWarehouse } from "@/lib/apps/stock";
import { dayDate, loadSetup, pendingPostings, syncPostings, trialBalance } from "@/lib/apps/accounting";
import {
  autoAssignee, canSeeTicket, confirmSuggestedCustomer, createTicket, customerReply, linkTicketDocs, rateTicket, saveTeam, slaOf, submitPublicTicket,
  ticketScope, updateTicket,
} from "@/lib/apps/helpdesk";

/**
 * Punto de venta y soporte (revisión comercial): faltantes y sobrantes a contabilidad, inventario y puntos en la
 * misma transacción (con pendiente y reintento), retiros y devoluciones en efectivo con bloqueo, cajas inactivas,
 * medios de pago, arqueo por medio, tolerancia con aprobación, consumidor final; reapertura de tickets, cliente
 * sugerido (no vinculado por correo), reparto en turno atómico, alcance «solo mis tickets» y documentos relacionados.
 */
const SLUG = "test-com-pos-hd";
const MAILS = ["jefe@test-com-pos-hd.local", "cajero@test-com-pos-hd.local", "ag1@test-com-pos-hd.local", "ag2@test-com-pos-hd.local", "ag3@test-com-pos-hd.local"];
const HOUR = 3_600_000;
let count = 0;
const ok = (m: string) => { count++; console.log(`✔ ${m}`); };
const fails = (p: Promise<unknown>, re: RegExp, why?: string) => assert.rejects(p, (e: Error) => { assert.match(e.message + JSON.stringify((e as { errors?: object }).errors ?? {}), re, why); return true; });
const n = (v: unknown) => Number(v ?? 0);

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: SLUG }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const w = { where: { organizationId: { in: ids } } };
    await prisma.journalEntry.deleteMany(w);
    await prisma.account.deleteMany(w);
    await prisma.accountingConfig.deleteMany(w);
    await prisma.posCashMove.deleteMany(w);
    await prisma.posOrder.deleteMany(w);
    await prisma.posSession.deleteMany(w);
    await prisma.posRegister.deleteMany(w);
    await prisma.loyaltyMove.deleteMany(w);
    await prisma.loyaltyCard.deleteMany(w);
    await prisma.loyaltyProgram.deleteMany(w);
    await prisma.stockMovement.deleteMany(w);
    await prisma.stockQuant.deleteMany(w);
    await prisma.transfer.deleteMany(w);
    await prisma.operationType.deleteMany(w);
    await prisma.location.deleteMany(w);
    await prisma.warehouse.deleteMany(w);
    await prisma.helpdeskMessage.deleteMany(w);
    await prisma.helpdeskTicket.deleteMany(w);
    await prisma.helpdeskTeam.deleteMany(w);
    await prisma.helpdeskSettings.deleteMany(w);
    await prisma.invoice.deleteMany(w);
    await prisma.product.deleteMany(w);
    await prisma.activity.deleteMany(w);
    await prisma.notification.deleteMany(w);
    await prisma.customer.deleteMany(w);
    await prisma.journal.deleteMany(w);
    await prisma.sequence.deleteMany(w);
    await prisma.domainEvent.deleteMany(w);
    await prisma.organizationModule.deleteMany(w);
    await prisma.membership.deleteMany(w);
    await prisma.role.deleteMany(w);
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: MAILS } } });
}

async function main() {
  await cleanup();
  try {
    const org = await prisma.organization.create({ data: { slug: SLUG, name: "Comercial de prueba", status: "ACTIVE" } });
    await prisma.organizationModule.create({ data: { organizationId: org.id, moduleKey: "helpdesk", enabled: true } });
    const [boss, cashier, ag1, ag2, ag3] = await Promise.all(MAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Jefe", "Cajera", "Agente 1", "Agente 2", "Agente 3"][i], passwordHash: "x" } })));
    const admin = await prisma.role.create({ data: { organizationId: org.id, key: "ADMIN", name: "Admin", permissions: ["*"] } });
    const agentRole = await prisma.role.create({ data: { organizationId: org.id, key: "AGENT", name: "Agente", permissions: ["helpdesk.read", "helpdesk.write", "scope:own:helpdesk"] } });
    await prisma.membership.create({ data: { organizationId: org.id, userId: boss.id, roleId: admin.id } });
    await prisma.membership.create({ data: { organizationId: org.id, userId: cashier.id, roleId: admin.id } });
    for (const u of [ag1, ag2]) await prisma.membership.create({ data: { organizationId: org.id, userId: u.id, roleId: agentRole.id } });
    // ag3 queda inactivo: no debe recibir tickets en turno
    await prisma.membership.create({ data: { organizationId: org.id, userId: ag3.id, roleId: agentRole.id, status: "SUSPENDED" } });
    const db = tenantDb(org.id);
    const M: ExecContext = { orgId: org.id, db, actorId: boss.id };
    const C: ExecContext = { orgId: org.id, db, actorId: cashier.id };
    const wh = await createWarehouse(M, { code: "PPAL", name: "Principal" });
    const shirt = await db.product.create({ data: { organizationId: org.id, sku: "CAM", name: "Camiseta", price: 10_000, taxRate: 0 } });
    await ensurePos(M);
    const reg = await db.posRegister.findFirstOrThrow();

    // ───────────── Cajas inactivas (bug 4) ─────────────
    let s = await openSession(C, reg.id, 100_000);
    await fails(setRegisterActive(M, reg.id, false), /turno .* abierto/);
    await db.posRegister.update({ where: { id: reg.id }, data: { active: false } }); // dato viejo: caja inactiva con turno abierto
    await fails(createOrder(C, s.id, { lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "cash", amount: 10_000 }] }), /desactivada/);
    await db.posRegister.update({ where: { id: reg.id }, data: { active: true } });
    ok("No se desactiva una caja con turno abierto y una caja inactiva no vende");

    // ───────────── Inventario y puntos en la transacción (bug 2) ─────────────
    const program = await db.loyaltyProgram.create({ data: { organizationId: org.id, name: "Puntos", type: "loyalty", earnPoints: 1, earnPerAmount: 1000, pos: true } });
    const client = await db.customer.create({ data: { organizationId: org.id, name: "Ana Cliente", email: "ana@cliente.co", taxId: "52123456" } });
    const sale = await createOrder(C, s.id, { customerId: client.id, lines: [{ productId: shirt.id, quantity: 2 }], payments: [{ method: "cash", amount: 20_000 }] });
    assert.equal(sale.stockWarning, null);
    assert.equal(sale.points, 20);
    const moved = await db.transfer.findFirstOrThrow({ where: { sourceType: "pos_order", sourceId: sale.order.id } });
    assert.equal(moved.status, "done");
    assert.equal(n((await db.product.findUniqueOrThrow({ where: { id: shirt.id } })).stock), -2);
    assert.equal(n((await db.loyaltyCard.findFirstOrThrow({ where: { programId: program.id, customerId: client.id } })).points), 20);
    assert.equal(sale.order.customerDoc, "52123456");
    ok("La venta descuenta inventario (permite negativos) y suma puntos en la misma transacción");

    // Inventario que falla: la venta queda, el inventario pendiente y se reintenta
    await db.location.update({ where: { id: wh.stockLocationId! }, data: { active: false } });
    const pend = await createOrder(C, s.id, { lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "cash", amount: 10_000 }] });
    assert.ok(pend.stockWarning, "avisa que el inventario quedó pendiente");
    let po = await db.posOrder.findUniqueOrThrow({ where: { id: pend.order.id } });
    assert.equal(po.stockPending, true);
    assert.equal(await db.transfer.count({ where: { sourceType: "pos_order", sourceId: po.id } }), 0, "el movimiento a medias se deshizo");
    await fails(retryPosStock(M, po.id), /No se pudo mover/);
    await db.location.update({ where: { id: wh.stockLocationId! }, data: { active: true } });
    await retryPosStock(M, po.id);
    await retryPosStock(M, po.id); // idempotente
    po = await db.posOrder.findUniqueOrThrow({ where: { id: po.id } });
    assert.equal(po.stockPending, false);
    assert.equal(await db.transfer.count({ where: { sourceType: "pos_order", sourceId: po.id, status: "done" } }), 1);
    assert.equal(n((await db.product.findUniqueOrThrow({ where: { id: shirt.id } })).stock), -3);
    ok("Si el inventario falla la venta queda, el inventario queda pendiente y el reintento lo mueve una sola vez");

    // Devolución: reingreso y reversión de puntos en la transacción
    const ref = await refundOrder(M, sale.order.id, "cash");
    assert.equal(await db.transfer.count({ where: { sourceType: "pos_order", sourceId: ref.id, status: "done" } }), 1);
    assert.equal(n((await db.product.findUniqueOrThrow({ where: { id: shirt.id } })).stock), -1);
    assert.equal(n((await db.loyaltyCard.findFirstOrThrow({ where: { programId: program.id, customerId: client.id } })).points), 0);
    ok("La devolución reingresa inventario y quita los puntos en la misma transacción");

    // ───────────── Retiros y devoluciones con el turno bloqueado (bug 3) ─────────────
    // Efectivo esperado: 100.000 base + 20.000 + 10.000 − 20.000 devolución = 110.000
    assert.equal((await sessionSummary(M, s.id)).expectedCash, 110_000);
    const tries = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => addCashMove(C, s.id, { kind: "OUT", amount: 30_000, reason: `Consignación ${i}` })));
    const won = tries.filter((t) => t.status === "fulfilled").length;
    assert.equal(won, 3, "solo caben 3 retiros de 30.000 en 110.000");
    for (const t of tries) if (t.status === "rejected") assert.match(JSON.stringify((t.reason as { errors?: object }).errors), /solo debería haber/);
    assert.equal((await sessionSummary(M, s.id)).expectedCash, 20_000);
    // Dos devoluciones en efectivo a la vez que no caben juntas
    const c1 = await createOrder(C, s.id, { lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "card", amount: 10_000 }] });
    const c2 = await createOrder(C, s.id, { lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "card", amount: 10_000 }] });
    const c3 = await createOrder(C, s.id, { lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "card", amount: 10_000 }] });
    const rf = await Promise.allSettled([c1, c2, c3].map((c) => refundOrder(M, c.order.id, "cash")));
    assert.equal(rf.filter((r) => r.status === "fulfilled").length, 2, "solo caben 2 devoluciones de 10.000 en 20.000");
    assert.equal((await sessionSummary(M, s.id)).expectedCash, 0);
    ok("Retiros y devoluciones en efectivo simultáneos nunca sacan más de lo que hay (revisión dentro del bloqueo)");

    // ───────────── Medios de pago, comprador y gastos con soporte ─────────────
    const mix = await createOrder(C, s.id, {
      lines: [{ productId: shirt.id, quantity: 4 }],
      payments: [{ method: "nequi", amount: 10_000, reference: "NQ-1" }, { method: "daviplata", amount: 10_000 }, { method: "card", amount: 10_000, cardType: "credit", reference: "123456" }, { method: "cash", amount: 15_000 }],
    });
    const mixed = await db.posOrder.findUniqueOrThrow({ where: { id: mix.order.id }, include: { payments: true } });
    assert.deepEqual(mixed.payments.map((p) => p.method).sort(), ["card", "cash", "daviplata", "nequi"]);
    const card = mixed.payments.find((p) => p.method === "card")!;
    assert.deepEqual([card.cardType, card.reference], ["credit", "123456"]);
    assert.equal(mix.change, 5_000);
    assert.deepEqual([mixed.customerName, mixed.customerDocType, mixed.customerDoc], [CONSUMIDOR_FINAL.name, "CC", "222222222222"]);
    await fails(createOrder(C, s.id, { lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "card", amount: 10_000, cardType: "amex" }] }), /Tipo de tarjeta/);
    const id = await createOrder(C, s.id, { buyer: { docType: "NIT", doc: "900.123.456-7", name: "Tienda SAS", email: "compras@tienda.co" }, lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "transfer", amount: 10_000 }] });
    assert.deepEqual([id.order.customerName, id.order.customerDocType, id.order.customerDoc, id.order.customerEmail, id.order.customerId], ["Tienda SAS", "NIT", "900123456-7", "compras@tienda.co", null]);
    await fails(createOrder(C, s.id, { buyer: { doc: "123" }, lines: [{ productId: shirt.id, quantity: 1 }], payments: [{ method: "cash", amount: 10_000 }] }), /nombre del comprador/);
    const exp = await addCashMove(C, s.id, { kind: "EXPENSE", amount: 2_000, reason: "Bolsas", accountCode: "5195", reference: "FV-778" });
    assert.equal(exp.reference, "FV-778");
    const sum = await sessionSummary(M, s.id);
    assert.deepEqual([sum.byMethod.nequi, sum.byMethod.daviplata], [10_000, 10_000]);
    ok("Nequi, Daviplata, tarjeta débito/crédito con aprobación, consumidor final, comprador identificado y gasto con soporte");

    // ───────────── Arqueo: tolerancia, aprobación, conteo por medio y billetes ─────────────
    assert.equal(denominationTotal({ "50000": 1, "200": 3 }), 50_600);
    assert.throws(() => denominationTotal({ "30000": 1 }), /Denominación inválida/);
    // Esperado: 0 + 10.000 (efectivo neto de la venta mixta) − 2.000 gasto = 8.000; contamos 1.000 (faltante 7.000 > 5.000)
    assert.equal(sum.expectedCash, 8_000);
    await fails(closeSession(C, s.id, 1_000, ""), /supera la tolerancia/);
    await fails(closeSession(C, s.id, 1_000, "Faltó plata", { denominations: { "2000": 1 } }), /conteo de billetes/);
    const closed = await closeSession(C, s.id, 1_000, "Faltó plata en el cambio", { denominations: { "1000": 1 }, counted: { card: 30_000, nequi: 10_000 } });
    assert.equal(closed.difference, -7_000);
    assert.deepEqual([closed.needsApproval, closed.approved], [true, false]);
    let ses = await db.posSession.findUniqueOrThrow({ where: { id: s.id } });
    assert.equal(ses.approvedAt, null);
    const counts = methodCounts(ses, sum.byMethod);
    assert.deepEqual(counts.find((c) => c.method === "card"), { method: "card", label: "Tarjeta", expected: 40_000, counted: 30_000, difference: -10_000 });
    assert.equal(counts.find((c) => c.method === "cash")!.difference, -7_000);
    await approveSessionDifference(M, s.id, "Revisado con la cajera");
    await fails(approveSessionDifference(M, s.id, "Otra vez"), /ya fue aprobada/);
    ses = await db.posSession.findUniqueOrThrow({ where: { id: s.id } });
    assert.equal(ses.approvedById, boss.id);
    ok("Arqueo: diferencia sobre la tolerancia exige explicación y aprobación; conteo por medio de pago y de billetes");

    // ───────────── Faltantes y sobrantes a contabilidad (bug 1) ─────────────
    const r1 = await syncPostings(M);
    assert.deepEqual(r1.errors, []);
    const diffEntry = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "pos_cash_diff", sourceId: s.id }, include: { lines: { include: { account: true } } } });
    assert.equal(n(diffEntry.total), 7_000);
    assert.equal(n(diffEntry.lines.find((l) => l.account.code === "5195")!.debit), 7_000);
    // Sobrante en otro turno, cerrado por el supervisor (aprobado al cerrar)
    await saveRegister(M, { ...reg, cardJournalId: reg.cardJournalId ?? undefined, transferJournalId: reg.transferJournalId ?? undefined, warehouseId: reg.warehouseId ?? undefined, cashTolerance: 1_000 });
    s = await openSession(M, reg.id, 50_000);
    const over = await closeSession(M, s.id, 53_000, "Sobró sencillo", { manager: true });
    assert.deepEqual([over.difference, over.needsApproval, over.approved], [3_000, true, true]);
    const r2 = await syncPostings(M);
    assert.deepEqual(r2.errors, []);
    const surplus = await db.journalEntry.findFirstOrThrow({ where: { sourceType: "pos_cash_diff", sourceId: s.id }, include: { lines: { include: { account: true } } } });
    assert.equal(n(surplus.lines.find((l) => l.account.code === "4295")!.credit), 3_000);
    await syncPostings(M);
    assert.equal(await db.journalEntry.count({ where: { sourceType: "pos_cash_diff" } }), 2, "un asiento por turno, sin duplicar");
    assert.equal(await pendingPostings(M), 0);
    // Turno sin diferencia: no genera asiento
    s = await openSession(M, reg.id, 10_000);
    await closeSession(M, s.id, 10_000, "", { manager: true });
    await syncPostings(M);
    assert.equal(await db.journalEntry.count({ where: { sourceType: "pos_cash_diff" } }), 2);
    const tb = await trialBalance(M, dayDate("2000-01-01"), dayDate("2100-01-01"));
    assert.equal(tb.totals.debit, tb.totals.credit);
    const setup = await loadSetup(M);
    assert.ok(setup.roles.cash.id);
    ok("Faltante (5195) y sobrante (4295) del arqueo se contabilizan una sola vez por turno; sin diferencia no hay asiento");

    // ───────────── Soporte ─────────────
    const team = await saveTeam(M, { name: "Soporte", sla: { 0: 72, 1: 48, 2: 24, 3: 8 }, publicForm: true, assignMode: "round_robin", memberIds: [ag1.id, ag2.id] });
    // ag3 está en la lista del equipo pero inactivo (se agrega a mano: saveTeam ya lo filtra)
    await db.helpdeskTeam.update({ where: { id: team.id }, data: { memberIds: [ag1.id, ag3.id, ag2.id] } });
    const fresh = await db.helpdeskTeam.findUniqueOrThrow({ where: { id: team.id } });
    const picks = await Promise.all(Array.from({ length: 6 }, () => autoAssignee(M, fresh)));
    assert.equal(picks.filter((p) => p === ag1.id).length, 3);
    assert.equal(picks.filter((p) => p === ag2.id).length, 3);
    assert.ok(!picks.includes(ag3.id));
    ok("Reparto en turno atómico: tickets simultáneos se reparten parejo y nunca al agente inactivo");

    // Cliente sugerido (bug 6)
    await db.helpdeskTeam.update({ where: { id: team.id }, data: { assignMode: "none" } });
    const pub = await submitPublicTicket(SLUG, { teamId: team.id, name: "Alguien", email: "ANA@cliente.co", subject: "Ayuda", description: "No funciona" });
    let tk = await db.helpdeskTicket.findUniqueOrThrow({ where: { accessToken: pub.token } });
    assert.deepEqual([tk.customerId, tk.suggestedCustomerId], [null, client.id]);
    assert.equal(await db.activity.count({ where: { entityType: "customer", entityId: client.id } }), 0, "sin actividad en el cliente hasta confirmar");
    await confirmSuggestedCustomer(M, tk.id, true);
    tk = await db.helpdeskTicket.findUniqueOrThrow({ where: { id: tk.id } });
    assert.deepEqual([tk.customerId, tk.suggestedCustomerId], [client.id, null]);
    assert.equal(await db.activity.count({ where: { entityType: "customer", entityId: client.id } }), 1);
    await fails(confirmSuggestedCustomer(M, tk.id, true), /no tiene un cliente sugerido/);
    const pub2 = await submitPublicTicket(SLUG, { teamId: team.id, name: "Otra", email: "ana@cliente.co", subject: "Otra", description: "Otra cosa" });
    const tk2 = await db.helpdeskTicket.findUniqueOrThrow({ where: { accessToken: pub2.token } });
    await confirmSuggestedCustomer(M, tk2.id, false);
    assert.deepEqual(Object.values(await db.helpdeskTicket.findUniqueOrThrow({ where: { id: tk2.id }, select: { customerId: true, suggestedCustomerId: true } })), [null, null]);
    ok("Ticket web: el correo coincidente queda como sugerencia; se vincula (con actividad) solo al confirmar");

    // Reapertura (bug 5)
    await updateTicket(M, tk.id, { stage: "solved" });
    await rateTicket(pub.token, 2, "Lento");
    await db.helpdeskTicket.update({ where: { id: tk.id }, data: { slaDeadline: new Date(Date.now() - HOUR) } });
    const before = Date.now();
    await customerReply(pub.token, "Volvió a fallar");
    tk = await db.helpdeskTicket.findUniqueOrThrow({ where: { id: tk.id } });
    assert.equal(tk.stage, "in_progress");
    assert.deepEqual([tk.rating, tk.ratedAt, tk.closedAt], [null, null, null]);
    assert.ok(tk.reopenedAt && tk.reopenedAt.getTime() >= before - 1000);
    const expectedSla = tk.reopenedAt!.getTime() + slaOf(team, tk.priority) * HOUR;
    assert.equal(tk.slaDeadline!.getTime(), expectedSla, "el SLA corre desde la reapertura");
    await fails(rateTicket(pub.token, 5, ""), /resuelto/);
    await updateTicket(M, tk.id, { stage: "solved" });
    await rateTicket(pub.token, 5, "Ahora sí");
    tk = await db.helpdeskTicket.findUniqueOrThrow({ where: { id: tk.id } });
    assert.equal(tk.rating, 5);
    assert.ok(tk.ratedAt);
    ok("El cliente reabre un ticket resuelto: SLA desde la reapertura y puede calificar de nuevo");

    // Alcance «solo mis tickets»
    const team2 = await saveTeam(M, { name: "Garantías", sla: { 0: 72, 1: 48, 2: 24, 3: 8 }, publicForm: false, memberIds: [ag2.id] });
    const mine = await createTicket(M, { teamId: team2.id, subject: "Asignado a 1", assigneeId: ag1.id });
    const teamOnly = await createTicket(M, { teamId: team2.id, subject: "Del equipo de 2" });
    const as = (u: { id: string; name: string }, restricted: boolean) => ({ ...M, actorId: u.id, user: { id: u.id, name: u.name, email: "", isPlatformAdmin: false }, restricted: (k: string) => restricted && k === "scope:own:helpdesk", can: () => true, hasModule: () => true }) as unknown as OrgContext;
    const A1 = as(ag1, true), A2 = as(ag2, true), BOSS = as(boss, false);
    const seen = async (c: OrgContext) => (await db.helpdeskTicket.findMany({ where: { AND: [ticketScope(c)], teamId: team2.id }, select: { id: true } })).map((x) => x.id).sort();
    assert.deepEqual(await seen(A1), [mine.id]);
    assert.deepEqual(await seen(A2), [mine.id, teamOnly.id].sort());
    assert.equal((await seen(BOSS)).length, 2);
    assert.equal(await canSeeTicket(A1, teamOnly.id), false);
    assert.equal(await canSeeTicket(A2, teamOnly.id), true);
    ok("Alcance «solo mis tickets»: asignados o de mis equipos; sin la restricción se ve todo");

    // Pedido o factura relacionados
    const inv = await db.invoice.create({ data: { organizationId: org.id, number: "FV-TEST-1", customerId: client.id, total: 10_000, balance: 10_000, dueDate: new Date(), status: "issued" } });
    await linkTicketDocs(M, mine.id, { invoice: "fv-test-1" });
    assert.equal((await db.helpdeskTicket.findUniqueOrThrow({ where: { id: mine.id } })).invoiceId, inv.id);
    await fails(linkTicketDocs(M, mine.id, { salesOrder: "SO-NO-EXISTE" }), /No encontramos el pedido/);
    await linkTicketDocs(M, mine.id, { invoice: "" });
    assert.equal((await db.helpdeskTicket.findUniqueOrThrow({ where: { id: mine.id } })).invoiceId, null);
    ok("Ticket enlazado a una factura por número; se puede quitar");

    console.log(`\nOK: ${count} pruebas de punto de venta y soporte`);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
