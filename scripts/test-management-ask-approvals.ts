import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hasPermission, isRestricted, membershipPermissions, type Restriction } from "@/lib/core/permissions";
import { creditToday, decideApproval, mustBeOther, redactMoney, requestApproval, retryApprovalFollowUps, visibleReason } from "@/lib/core/approvals";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { applyTemplate, ensureBaseRoles } from "@/lib/templates/apply";
import { createProduct } from "@/lib/apps/inventory";
import { createPurchaseOrder } from "@/lib/apps/purchasing";
import { buildTools, fit, MAX_MONTHS, MAX_RESULT_CHARS, monthRange } from "@/lib/intelligence/agent";
import { ASK_ACTION, ASK_PER_HOUR, reserveAiSlot } from "@/lib/intelligence/limits";

/**
 * Gerencia — Preguntar (Ask) y Aprobaciones: alcance del vendedor que no se puede saltar, datos personales
 * fuera de la IA, tope atómico de preguntas, cifras de ventas y producción, y aprobaciones que no se pierden.
 */
const SLUG = `test-mgmt-ask-appr-${Date.now().toString(36)}`;
const DAY = 86_400_000;
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => { assert.match(e.message, re); return true; });
let count = 0;
const ok = (m: string) => { count++; console.log(`${count}. ${m}: ok`); };

type Tools = ReturnType<typeof buildTools>["tools"];
async function run(tools: Tools, name: string, input: Record<string, unknown> = {}) {
  const t = tools.find((x) => x.name === name) as unknown as { run: (i: unknown) => Promise<string>; parse: (i: unknown) => unknown } | undefined;
  assert.ok(t, `falta la herramienta ${name}`);
  const raw = await t.run(t.parse(input));
  assert.ok(raw.length <= MAX_RESULT_CHARS, `${name}: resultado de ${raw.length} caracteres`);
  return JSON.parse(raw);
}

async function main() {
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Gerencia Ask", status: "ACTIVE" } });
  const sys: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
  const db = sys.db;
  const emails: string[] = [];
  try {
    await ensureBaseRoles(sys);
    const join = async (key: string, name: string, perms?: string[]): Promise<OrgContext> => {
      const role = perms ? await db.role.create({ data: { organizationId: o.id, key, name, permissions: perms } }) : await db.role.findFirstOrThrow({ where: { key } });
      const email = `${SLUG}-${name.toLowerCase()}@x.co`; emails.push(email);
      const user = await prisma.user.create({ data: { email, name, passwordHash: "x" } });
      const m = await prisma.membership.create({ data: { organizationId: o.id, userId: user.id, roleId: role.id }, include: { role: true } });
      const permissions = membershipPermissions(m);
      return { ...sys, actorId: user.id, user: { ...user, isPlatformAdmin: false }, org: o, role: { id: role.id, key, name: role.name }, permissions,
        flags: new Set(["intelligence.ask"]), can: (p: string) => hasPermission(permissions, p), restricted: (k: Restriction) => isRestricted(permissions, k), hasModule: () => true } as unknown as OrgContext;
    };
    const owner = await join("OWNER", "Duena");
    await applyTemplate(owner, "manufacturing");
    const boss = await join("MANAGEMENT", "Gerente"), buyer = await join("INVENTORY", "Comprador");
    const SELLER = ["intelligence.ask", "sales.quotes.read", "crm.*", "invoicing.read", "approvals.read", "scope:own:sales"];
    const ana = await join("VENDE_ANA", "Ana", SELLER), beto = await join("VENDE_BETO", "Beto", SELLER);
    const wh = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });

    // ── Datos de ventas ──
    const cust = await db.customer.create({ data: { organizationId: o.id, name: "Ferretería Central", taxId: "900123456", phone: "3001234567", email: "compras@central.co", ownerId: null } });
    const year = Number(new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" }).slice(0, 4));
    const sept = new Date(`${year}-09-15T15:00:00-05:00`), septLastYear = new Date(`${year - 1}-09-15T15:00:00-05:00`);
    const mk = (number: string, total: number, extra: Record<string, unknown> = {}) => db.salesOrder.create({ data: { organizationId: o.id, number, customerId: cust.id, warehouseId: wh.id, subtotal: total, total, ...extra } });
    await mk("PV-ANA-1", 1_500_000, { ownerId: ana.user.id, invoiceStatus: "to_invoice", createdAt: sept, customFields: { guia: "G-1", nota_privada: "x".repeat(5000) } });
    await mk("PV-ANA-2", 400_000, { ownerId: ana.user.id, invoiceStatus: "to_invoice", createdAt: sept });
    await mk("PV-BETO-1", 300_000, { ownerId: beto.user.id, invoiceStatus: "to_invoice", createdAt: sept });
    await mk("PV-SIN-1", 9_000_000, { ownerId: null, createdAt: sept });
    await mk("PV-OLD", 777_000, { ownerId: ana.user.id, createdAt: septLastYear });
    // No son ventas: por aprobar, borrador y cancelado
    await mk("PV-APR", 5_000_000, { ownerId: ana.user.id, status: "to_approve", invoiceStatus: "to_invoice", createdAt: sept });
    await mk("PV-BOR", 6_000_000, { ownerId: ana.user.id, status: "draft", createdAt: sept });
    await mk("PV-CAN", 7_000_000, { ownerId: ana.user.id, status: "canceled", createdAt: sept });
    await mk("PV-VIEJO", 123_000, { ownerId: ana.user.id, createdAt: new Date(Date.now() - 30 * 31 * DAY) });

    const tOwner = buildTools(owner).tools, tBeto = buildTools(beto).tools;

    // 1. Fix 1: «solo sus ventas» no se salta filtrando por otro vendedor
    {
      const asOwner = await run(tOwner, "buscar_pedidos", { vendedor: "Ana" });
      assert.ok(asOwner.coincidencias >= 2 && asOwner.pedidos.every((p: { vendedor: string }) => p.vendedor === "Ana"));
      const asBeto = await run(tBeto, "buscar_pedidos", { vendedor: "Ana" });
      assert.equal(asBeto.coincidencias, 0); assert.equal(asBeto.pedidos.length, 0);
      assert.deepEqual((await run(tBeto, "buscar_pedidos", {})).pedidos.map((p: { numero: string }) => p.numero), ["PV-BETO-1"]);
      assert.match((await run(tBeto, "ver_pedido", { numero: "PV-ANA-1" })).error, /No existe/);
      assert.equal((await run(tBeto, "ventas_resumen", { agrupar_por: "ninguno" })).total.total, 300_000);
      const bySeller = await run(tBeto, "ventas_resumen", { agrupar_por: "vendedor" });
      assert.deepEqual(bySeller.grupos.map((g: { grupo: string }) => g.grupo), ["Beto"]);
      assert.equal((await run(tBeto, "cliente_resumen", { texto: "Ferretería" })).total_comprado, 300_000);
      ok("un vendedor con «solo sus ventas» no ve pedidos de Ana aunque filtre por ella");
    }

    // 2. Fix 2: datos personales y campos libres fuera de la IA; resultados con tope
    {
      const c = await run(tOwner, "cliente_resumen", { texto: "Ferretería Central" });
      const s = JSON.stringify(c);
      for (const v of ["900123456", "3001234567", "compras@central.co"]) assert.ok(!s.includes(v), `no debe ir ${v}`);
      const withContact = await run(tOwner, "cliente_resumen", { texto: "Ferretería Central", incluir_contacto: true });
      assert.equal(withContact.cliente.nit, "900123456"); assert.equal(withContact.cliente.correo, "compras@central.co");
      // Buscar por NIT sigue funcionando, sin devolverlo
      assert.equal((await run(tOwner, "cliente_resumen", { texto: "900123" })).cliente.nit, undefined);
      const orders = await run(tOwner, "buscar_pedidos", { numero: "PV-ANA-1" });
      assert.ok(!("despacho" in orders.pedidos[0]));
      const disp = await run(tOwner, "buscar_pedidos", { numero: "PV-ANA-1", incluir_despacho: true });
      assert.equal(disp.pedidos[0].despacho.guia, "G-1"); assert.ok(disp.pedidos[0].despacho.nota_privada.length <= 120);
      assert.ok(!("despacho" in (await run(tOwner, "ver_pedido", { numero: "PV-ANA-1" }))));
      const big = fit({ filas: Array.from({ length: 2000 }, (_, i) => ({ i, nombre: `Producto ${i} con nombre largo` })) });
      assert.ok(big.length <= MAX_RESULT_CHARS); assert.match(big, /y \d+ más/);
      ok("sin NIT, teléfono ni correo salvo que se pidan; despacho solo si se pide; resultados de máximo 12.000 caracteres");
    }

    // 3. Fix 3: el tope se reserva de forma atómica (preguntas en paralelo)
    {
      const org = await Promise.all(Array.from({ length: 8 }, () => reserveAiSlot(owner, "ask", { question: "x" }, { orgPerDay: 3 })));
      assert.equal(org.filter((r) => r.ok).length, 3, "tope por empresa");
      assert.match((org.find((r) => !r.ok) as { message: string }).message, /límite de 3 preguntas/);
      await db.auditLog.deleteMany({ where: { action: ASK_ACTION } });
      await db.auditLog.createMany({ data: Array.from({ length: ASK_PER_HOUR - 2 }, () => ({ organizationId: o.id, actorId: boss.user.id, action: ASK_ACTION, entityType: "intelligence" })) });
      const mine = await Promise.all(Array.from({ length: 6 }, () => reserveAiSlot(boss, "ask", { question: "x" })));
      assert.equal(mine.filter((r) => r.ok).length, 2, "tope por persona");
      const guide = await Promise.all(Array.from({ length: 35 }, () => reserveAiSlot(ana, "guide", { path: "/" })));
      assert.equal(guide.filter((r) => r.ok).length, 30, "guía: 30 cada 10 minutos, en la base de datos");
      ok("tope de preguntas atómico por persona y por empresa (Ask y guía), con preguntas en paralelo");
    }

    // 4. Fix 4: ventas sin por aprobar, borrador ni cancelados
    {
      const all = await run(tOwner, "ventas_resumen", { agrupar_por: "ninguno" });
      assert.equal(all.total.total, 1_500_000 + 400_000 + 300_000 + 9_000_000 + 777_000 + 123_000);
      const list = await run(tOwner, "buscar_pedidos", { limite: 25 });
      assert.ok(!list.pedidos.some((p: { numero: string }) => ["PV-APR", "PV-BOR", "PV-CAN"].includes(p.numero)));
      assert.equal((await run(tOwner, "buscar_pedidos", { estado: "to_approve" })).coincidencias, 1, "se pueden pedir a propósito");
      ok("las ventas excluyen pedidos por aprobar, en borrador y cancelados");
    }

    // 5. Fix 5: producción terminada por fecha de terminación; lo abierto aparte
    {
      const prod = await createProduct(owner, { sku: "MESA", name: "Mesa", cost: 100, price: 300, stock: 0 });
      const loc = (await db.location.findFirstOrThrow({ where: { warehouseId: wh.id } })).id;
      const po = (number: string, d: Record<string, unknown>) => db.productionOrder.create({ data: { organizationId: o.id, number, productId: prod.id, warehouseId: wh.id, srcLocationId: loc, destLocationId: loc, quantity: 10, ...d } });
      const dec = new Date(`${year}-12-10T12:00:00-05:00`), oct = new Date(`${year}-10-10T12:00:00-05:00`);
      await po("MO-1", { status: "done", producedQty: 10, scheduledAt: oct, doneAt: dec });   // programada antes, terminada en el periodo
      await po("MO-2", { status: "done", producedQty: 7, scheduledAt: dec, doneAt: oct });    // programada en el periodo, terminada antes
      await po("MO-3", { status: "in_progress", producedQty: 4, scheduledAt: dec });
      await po("MO-4", { status: "confirmed", producedQty: 0, scheduledAt: dec });
      const r = await run(tOwner, "produccion_resumen", { desde: `${year}-12-01`, hasta: `${year}-12-31` });
      assert.deepEqual(r.terminado.map((x: { producido: number; ordenes: number }) => [x.ordenes, x.producido]), [[1, 10]]);
      assert.deepEqual(r.en_proceso.map((x: { producido: number; planeado: number; ordenes: number }) => [x.ordenes, x.planeado, x.producido]), [[2, 20, 4]]);
      ok("producción del periodo por fecha de terminación; las órdenes abiertas van aparte");
    }

    // 6. Fix 6: pedidos por facturar de más de $1.000.000; vendedor de septiembre sin año = este año
    {
      const r = await run(tOwner, "buscar_pedidos", { facturacion: "to_invoice", total_min: 1_000_000 });
      assert.equal(r.coincidencias, 1); assert.deepEqual(r.pedidos.map((p: { numero: string }) => p.numero), ["PV-ANA-1"]);
      assert.equal((await run(tOwner, "buscar_pedidos", { facturacion: "to_invoice", total_max: 400_000 })).coincidencias, 2);
      assert.deepEqual(monthRange(9), { desde: `${year}-09-01`, hasta: `${year}-09-30` });
      assert.deepEqual(monthRange(2, 2028), { desde: "2028-02-01", hasta: "2028-02-29" });
      const s = await run(tOwner, "ventas_resumen", { agrupar_por: "vendedor", mes: 9 });
      assert.deepEqual(s.grupos.map((g: { grupo: string; total: number }) => [g.grupo, g.total]), [["Ana", 1_900_000], ["Beto", 300_000]], "sin el pedido del año pasado y sin «(sin asignar)» en el ranking");
      assert.equal(s.sin_asignar.total, 9_000_000);
      ok("total_min/total_max con el mismo filtro en el conteo; mes sin año = año en curso; «sin asignar» aparte");
    }

    // 7. Fix 7: agrupado por mes con máximo 24 meses
    {
      const m = await run(tOwner, "ventas_resumen", { agrupar_por: "mes" });
      assert.ok(m.grupos.length <= MAX_MONTHS);
      assert.ok(!m.grupos.some((g: { total: number }) => g.total === 123_000), "el pedido de hace 30 meses no entra");
      assert.deepEqual(m.grupos.find((g: { mes: string }) => g.mes === `${year}-09`), { mes: `${year}-09`, pedidos: 4, total: 11_200_000 });
      assert.ok(m.nota_meses);
      ok("agrupado por mes en la base de datos y con máximo 24 meses");
    }

    // ── Aprobaciones ──
    const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Proveedor" } });
    const item = await createProduct(owner, { sku: "EQ", name: "Equipo", cost: 600, price: 1000, stock: 0 });
    const go = async (ctx: OrgContext, type: string, id: string, from: string, to: string) => executeTransition(ctx, type, id, (await getWorkflow(db, type))!.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id);
    const bigPo = async (ctx: OrgContext) => {
      const po = await createPurchaseOrder(ctx, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: item.id, description: "Equipo", quantity: 10000, unitPrice: 600, taxRate: 0 }] });
      await go(ctx, "purchase_order", po.id, "draft", "purchase");
      return { id: po.id, approval: await db.approval.findFirstOrThrow({ where: { entityId: po.id, status: "PENDING" } }) };
    };

    // 8. Fix 9: una acción posterior que falla no deja la aprobación «aprobada sin nada»
    {
      const wf = (await getWorkflow(db, "purchase_order"))!;
      const confirm = wf.transitions.find((t) => t.fromKey === "draft" && t.toKey === "purchase")!;
      const original = confirm.actions;
      // Después de aprobar: generar la recepción (fallará: el almacén no tiene tipo de operación de recepción) y una nota (funciona)
      await db.workflowTransition.update({ where: { id: confirm.id }, data: { actions: [{ type: "CREATE_RECEIPT" }, { type: "ADD_ACTIVITY", content: "Nota de prueba" }] } });
      const receipt = await db.operationType.findFirstOrThrow({ where: { warehouseId: wh.id, kind: "RECEIPT" } });
      await db.operationType.update({ where: { id: receipt.id }, data: { kind: "RECEIPT_OFF" } });
      const a = await bigPo(buyer);
      const r = await decideApproval(boss, a.approval.id, true);
      assert.match(r.followUpError ?? "", /Generar recepción.*RECEIPT/);
      const saved = await db.approval.findUniqueOrThrow({ where: { id: a.approval.id } });
      assert.equal(saved.status, "APPROVED"); assert.match(saved.followUpError!, /RECEIPT/); assert.ok(saved.followUpAt);
      assert.equal((await db.purchaseOrder.findUniqueOrThrow({ where: { id: a.id } })).status, "purchase", "el cambio de estado sí se hizo");
      const notes = () => db.activity.count({ where: { entityType: "purchase_order", entityId: a.id, content: "Nota de prueba" } });
      assert.equal(await notes(), 1, "la acción que sí funcionaba se ejecutó");
      assert.equal(await db.transfer.count({ where: { sourceType: "purchase_order", sourceId: a.id } }), 0);
      assert.equal(await db.notification.count({ where: { userId: buyer.user.id, title: "Solicitud aprobada, con acciones pendientes" } }), 1);
      assert.equal(await db.domainEvent.count({ where: { type: "ApprovalDecided", entityId: a.approval.id } }), 1);
      assert.ok(await db.activity.findFirst({ where: { entityType: "purchase_order", entityId: a.id, content: { startsWith: "Aprobado, pero falló:" } } }));
      // Reintentar: sin permiso no; sigue fallando mientras no se corrija; luego corre solo lo que faltaba, una vez
      await fails(retryApprovalFollowUps(buyer, a.approval.id), /Solo quien puede decidir/);
      assert.equal((await retryApprovalFollowUps(boss, a.approval.id)).ok, false);
      await db.operationType.update({ where: { id: receipt.id }, data: { kind: "RECEIPT" } });
      const twice = await Promise.allSettled([retryApprovalFollowUps(boss, a.approval.id), retryApprovalFollowUps(owner, a.approval.id)]);
      assert.equal(twice.filter((x) => x.status === "fulfilled" && x.value.ok).length, 1, "un solo reintento a la vez");
      const done = await db.approval.findUniqueOrThrow({ where: { id: a.approval.id } });
      assert.equal(done.followUpError, null); assert.equal(done.followUpFailed, null);
      assert.equal(await db.transfer.count({ where: { sourceType: "purchase_order", sourceId: a.id } }), 1, "la recepción quedó creada");
      assert.equal(await notes(), 1, "no repite lo que ya había funcionado");
      await fails(retryApprovalFollowUps(boss, a.approval.id), /no tiene acciones pendientes/);
      await db.workflowTransition.update({ where: { id: confirm.id }, data: { actions: original as object[] } });
      ok("si falla una acción posterior: queda registrada, se avisa, sale el evento, nota en el documento y «Reintentar» corre solo lo que falló");
    }

    // 9. Fix 10: montos de compra ocultos para quien no ve costos
    {
      const blindBoss = await join("GERENTE_SIN_COSTOS", "Ciega", ["approvals.read", "approvals.write", "approvals.override", "purchasing.read", "deny:costs"]);
      const po = await createPurchaseOrder(buyer, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: item.id, description: "Equipo", quantity: 1, unitPrice: 600, taxRate: 0 }] });
      const reason = "OC por $ 6.000.000 (total 6000000) al proveedor";
      const ap = await requestApproval(buyer, { entityType: "purchase_order", entityId: po.id, requiredRoleKey: "GERENTE_SIN_COSTOS", reason });
      const note = await db.notification.findFirstOrThrow({ where: { userId: blindBoss.user.id, title: "Aprobación requerida" } });
      assert.ok(!/6\.000\.000|6000000/.test(note.body ?? ""), note.body ?? "");
      assert.equal(visibleReason(blindBoss, ap, ap.reason), "OC por $ ••• (total $ •••) al proveedor");
      assert.equal(visibleReason(owner, ap, ap.reason), reason, "quien ve costos ve el monto");
      assert.equal(visibleReason(blindBoss, { entityType: "sales_order" }, "Pedido por $ 5.000"), "Pedido por $ 5.000", "ventas no es costo");
      const act = await db.activity.findFirstOrThrow({ where: { entityType: "purchase_order", entityId: po.id, content: { startsWith: "Aprobación solicitada" } } });
      assert.ok(!act.content.includes("6.000.000"));
      assert.equal(redactMoney("OC-00012 del 2026-12-21: 10 unidades"), "OC-00012 del 2026-12-21: 10 unidades");
      await decideApproval(blindBoss, ap.id, false, "No hay presupuesto para $ 6.000.000");
      const back = await db.notification.findFirstOrThrow({ where: { userId: buyer.user.id, title: "Solicitud rechazada" }, orderBy: { createdAt: "desc" } });
      assert.match(back.body ?? "", /6\.000\.000/, "el comprador sí ve costos");
      ok("motivos de compra sin montos para quien tiene «Ocultar costos» (pantalla, avisos e historial del documento)");
    }

    // 10. Fix 11: «debe aprobarla otra persona» solo si esa persona puede abrir el documento
    {
      const blindApprover = await join("REVISOR", "Revisor", ["approvals.read", "approvals.write", "approvals.override"]);
      const po = await createPurchaseOrder(boss, { supplierId: sup.id, warehouseId: wh.id, lines: [{ productId: item.id, description: "Equipo", quantity: 1, unitPrice: 600, taxRate: 0 }] });
      const ap = await requestApproval(boss, { entityType: "purchase_order", entityId: po.id, requiredRoleKey: "MANAGEMENT", reason: "Revisión" });
      // Hay otros que pueden decidir todas: la dueña (puede abrir) → sí debe ser otra persona
      assert.equal(await mustBeOther(boss, ap), true);
      // Sin nadie más con acceso de verdad, quien pidió no queda bloqueado
      const others = await db.membership.findMany({ where: { userId: { not: boss.user.id } }, select: { id: true, roleId: true } });
      await db.membership.updateMany({ where: { userId: { notIn: [boss.user.id, blindApprover.user.id] } }, data: { status: "DISABLED" } });
      assert.equal(await mustBeOther(boss, ap), false, "el revisor no puede abrir compras: no cuenta");
      await db.membership.updateMany({ where: { id: { in: others.map((m) => m.id) } }, data: { status: "ACTIVE" } });
      await decideApproval(owner, ap.id, false, "No");
      ok("solo cuentan como «otra persona» los aprobadores que pueden abrir el documento");
    }

    // 11. Fix 12: pedido por cupo: cómo está el cliente hoy
    {
      const c = await db.customer.create({ data: { organizationId: o.id, name: "Cliente cupo", creditLimit: 100_000 } });
      const so = await db.salesOrder.create({ data: { organizationId: o.id, number: "PV-CUPO", customerId: c.id, warehouseId: wh.id, status: "to_approve", subtotal: 500_000, total: 500_000, lines: { create: [{ description: "x", quantity: 1, unitPrice: 500_000, total: 500_000 }] } }, include: { lines: true, customer: true } });
      const doc = JSON.parse(JSON.stringify(so, (_k, v) => (v && typeof v === "object" && "toNumber" in v ? v.toNumber() : v)));
      const a = { entityType: "sales_order", reason: "Supera el cupo en $ 400.000 (cupo $ 100.000, usado $ 0, este pedido $ 500.000)" };
      assert.match((await creditToday(owner, a, doc))!.text, /^Hoy: supera el cupo en \$\s?400\.000/);
      await db.customer.update({ where: { id: c.id }, data: { creditLimit: 1_000_000 } });
      assert.equal((await creditToday(owner, a, doc))!.text, "Hoy ya está dentro del cupo");
      assert.equal(await creditToday(owner, { entityType: "sales_order", reason: "Descuento alto" }, doc), null);
      ok("aprobación de pedido por cupo: muestra la situación de hoy sin bloquear");
    }

    console.log(`\nOK: test-management-ask-approvals (${count} escenarios)`);
  } finally {
    await prisma.organization.deleteMany({ where: { slug: SLUG } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
