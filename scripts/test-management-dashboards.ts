import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hasPermission, isRestricted, membershipPermissions, type Restriction } from "@/lib/core/permissions";
import { applyTemplate, ensureBaseRoles } from "@/lib/templates/apply";
import { availableBoards, BOARDS, computeBoard, deltaText, makeRange, type BoardData, type Range } from "@/lib/analytics/boards";
import { budgetCompliance, cashFlow, inventoryTurnover } from "@/lib/analytics/management";
import { boardCacheKey } from "@/lib/analytics/cache";
import { visiblePendingApprovals } from "@/lib/analytics/approvals";
import { metricValues, startOfMonth } from "@/lib/analytics/metrics";
import { DETECTORS, DEFAULT_RADAR_SETTINGS } from "@/lib/radar/engine";
import { addDaysKey, todayKey } from "@/lib/apps/ops-shared";

/**
 * Tableros de gerencia: monedas con TRM, fechas de calendario, permisos por app, alcance de tickets, cartera por edades,
 * un solo valor de inventario, variación en puntos, definición de venta, chip de aprobaciones, flujo de caja,
 * presupuesto y rotación de inventario.
 */
const SLUG = "test-mgmt-dash";
const DAY = 86_400_000;
let count = 0;
const ok = (m: string) => { count++; console.log(`✔ ${m}`); };
const kpi = (d: BoardData | null, label: string) => {
  const k = d?.kpis.find((x) => x.label === label);
  assert.ok(k, `KPI «${label}» no está: ${d?.kpis.map((x) => x.label).join(", ")}`);
  return k;
};
const near = (a: number, b: number, m: string) => assert.ok(Math.abs(a - b) < 0.01, `${m}: ${a} ≠ ${b}`);

async function main() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Tableros de gerencia", status: "ACTIVE" } });
  const sys: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
  const db = sys.db;
  const emails: string[] = [];
  try {
    await ensureBaseRoles(sys);
    const join = async (key: string, name: string, perms?: string[], modules?: string[]): Promise<OrgContext> => {
      const role = perms ? await db.role.create({ data: { organizationId: o.id, key, name, permissions: perms } }) : await db.role.findFirstOrThrow({ where: { key } });
      const email = `${SLUG}-${name.toLowerCase()}@x.co`; emails.push(email);
      const user = await prisma.user.upsert({ where: { email }, update: {}, create: { email, name, passwordHash: "x" } });
      const m = await prisma.membership.create({ data: { organizationId: o.id, userId: user.id, roleId: role.id }, include: { role: true } });
      const permissions = membershipPermissions(m);
      const mods = new Set(modules ?? ["sales", "crm", "invoicing", "purchasing", "inventory", "products", "pos", "helpdesk", "finance", "accounting", "radar", "campaigns", "manufacturing", "quality"]);
      return { ...sys, actorId: user.id, user: { ...user, isPlatformAdmin: false }, org: { ...o, currency: "COP" }, role: { id: role.id, key, name: role.name }, permissions, modules: mods,
        can: (p: string) => hasPermission(permissions, p), restricted: (k: Restriction) => isRestricted(permissions, k), hasModule: (k: string) => k === "core" || mods.has(k) } as unknown as OrgContext;
    };
    const owner = await join("OWNER", "Duena");
    await applyTemplate(owner, "manufacturing");
    const wh = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });
    const internal = await db.location.findFirstOrThrow({ where: { id: wh.stockLocationId! } });
    const customerLoc = await db.location.create({ data: { organizationId: o.id, name: "Clientes (prueba)", kind: "CUSTOMER" } });
    const cust = await db.customer.create({ data: { organizationId: o.id, name: "Cliente Uno" } });
    const sup = await db.supplier.create({ data: { organizationId: o.id, name: "Proveedor Uno" } });
    const today = todayKey();
    const civil = (k: string) => new Date(`${k}T00:00:00.000Z`);
    let seq = 0;
    const invoice = (data: { total: number; balance?: number; dueDate: Date; issuedAt?: Date; type?: string; status?: string; customerId?: string }) =>
      db.invoice.create({ data: { organizationId: o.id, number: `F-${++seq}`, customerId: data.customerId ?? cust.id, total: data.total, balance: data.balance ?? data.total, dueDate: data.dueDate, issuedAt: data.issuedAt, type: data.type, status: data.status } });

    // ── Rotación del inventario (primero: inventario limpio) ──
    {
      const p = await db.product.create({ data: { organizationId: o.id, sku: "ROT", name: "Rota", kind: "GOODS", cost: 1000, price: 2000, stock: 100 } });
      await db.stockQuant.create({ data: { organizationId: o.id, productId: p.id, locationId: internal.id, quantity: 100 } });
      await db.stockMovement.create({ data: { organizationId: o.id, productId: p.id, type: "OUT", quantity: 50, unitCost: 1000, fromLocationId: internal.id, toLocationId: customerLoc.id, createdAt: new Date(Date.now() - 10 * DAY) } });
      const r = makeRange("30");
      const t = await inventoryTurnover(owner, r);
      near(t.cogs, 50_000, "costo de lo vendido");
      near(t.atEnd, 100_000, "inventario al final");
      near(t.atStart, 150_000, "inventario al inicio (hoy + lo que salió)");
      near(t.turnover, 0.4, "rotación");
      near(t.daysOfInventory!, 75, "días de inventario");
      ok("Rotación = costo de lo vendido (salidas × costo) ÷ inventario promedio; días de inventario = 75");
    }

    // ── Flujo de caja proyectado ──
    {
      const cash = await db.account.create({ data: { organizationId: o.id, code: "110505", name: "Caja general", type: "ASSET" } });
      const eq = await db.account.create({ data: { organizationId: o.id, code: "310505", name: "Capital", type: "EQUITY" } });
      await db.journalEntry.create({ data: { organizationId: o.id, number: "CF-1", date: civil(today), lines: { create: [{ accountId: cash.id, debit: 1_000_000, credit: 0 }, { accountId: eq.id, debit: 0, credit: 1_000_000 }] } } });
      await invoice({ total: 500_000, dueDate: civil(addDaysKey(today, 10)) });
      await db.bill.create({ data: { organizationId: o.id, number: "B-1", supplierId: sup.id, total: 2_000_000, balance: 2_000_000, dueDate: civil(addDaysKey(today, 3)) } });
      // Gasto fijo mensual que vence el último día de cada mes
      await db.finRecurringCost.create({ data: { organizationId: o.id, name: "Arriendo", category: "rent", amount: 100_000, frequency: "monthly", dueDay: 31, startOn: civil(`${today.slice(0, 7)}-01`) } });
      const end = addDaysKey(today, 84);
      const monthEnds: string[] = [];
      for (let k = today; k < end; k = addDaysKey(k, 1)) if (addDaysKey(k, 1).slice(8) === "01") monthEnds.push(k);
      const cf = await cashFlow(owner, today);
      assert.equal(cf.start, 1_000_000);
      assert.equal(cf.rows.length, 12);
      assert.equal(cf.rows[0].bills, 2_000_000, "la factura de proveedor vence en la semana 1");
      assert.equal(cf.rows[1].inflow, 500_000, "el cobro del día 10 cae en la semana 2");
      assert.equal(cf.rows.reduce((s, w) => s + w.fixed, 0), 100_000 * monthEnds.length, "un arriendo por cada fin de mes");
      assert.equal(cf.rows[11].balance, 1_000_000 + 500_000 - 2_000_000 - 100_000 * monthEnds.length);
      assert.equal(cf.firstNegative?.from, today, "queda en negativo desde la primera semana");
      const d = await computeBoard(owner, "management", makeRange("30"));
      assert.ok(d!.notes!.some((x) => x.tone === "bad" && /negativo/.test(x.text)), "aviso en rojo");
      assert.ok(d!.grids![0].rows.slice(1).some((x) => x.bad), "semanas en negativo marcadas en rojo");
      assert.equal(kpi(d, "Caja hoy").value, 1_000_000);
      ok("Flujo de caja: caja PUC 11 + cobros − pagos − gastos fijos por semana, saldo acumulado y aviso en rojo si queda negativo");
    }

    // ── Presupuesto ──
    {
      const ym = today.slice(0, 7);
      assert.equal(await budgetCompliance(owner, [ym]), null);
      const d0 = await computeBoard(owner, "management", makeRange("mtd"));
      assert.ok(d0!.notes!.some((x) => /Aún no tienes presupuesto/.test(x.text) && x.href === "/finance/budget"));
      await db.finBudget.create({ data: { organizationId: o.id, year: Number(ym.slice(0, 4)), month: Number(ym.slice(5)), category: "marketing", amount: 1_000_000 } });
      await db.finExpense.create({ data: { organizationId: o.id, spentOn: civil(today), category: "marketing", amount: 300_000 } });
      const b = (await budgetCompliance(owner, [ym]))!;
      assert.equal(b.perMonth.length, 1);
      near(b.perMonth[0].pct, 30, "% ejecutado del mes");
      assert.deepEqual(b.categories.map((c) => [c.id, c.budget, c.spent]), [["marketing", 1_000_000, 300_000]]);
      const d = await computeBoard(owner, "management", makeRange("mtd"));
      near(kpi(d, "Presupuesto ejecutado").value, 30, "KPI de presupuesto");
      ok("Presupuesto: sin presupuesto invita a crearlo; con presupuesto, % ejecutado por mes y categoría (30 %)");
    }

    // ── 1 y 9. Monedas y definición de venta ──
    {
      const prod = await db.product.create({ data: { organizationId: o.id, sku: "IMP", name: "Importado", kind: "GOODS", cost: 0, price: 0 } });
      const line = (q: number, price: number) => ({ productId: prod.id, description: "Importado", quantity: q, unitPrice: price, taxRate: 0, total: q * price });
      const po = (number: string, currency: string, exchangeRate: number | null, total: number, status = "purchase", lines = [line(1, total)]) =>
        db.purchaseOrder.create({ data: { organizationId: o.id, number, supplierId: sup.id, warehouseId: wh.id, status, currency, exchangeRate, total, subtotal: total, lines: { create: lines } } });
      await po("OC-USD", "USD", 4000, 100, "purchase", [line(2, 50)]);
      await po("OC-COP", "COP", null, 50_000);
      await po("OC-SIN", "USD", null, 10);
      const d = await computeBoard(owner, "purchasing", makeRange("30"));
      assert.equal(kpi(d, "Total comprado").value, 450_000, "100 USD × 4.000 + 50.000 COP; la orden sin TRM no se suma");
      assert.match(kpi(d, "Total comprado").hint ?? "", /1 orden en otra moneda sin TRM/);
      assert.equal(kpi(d, "Por recibir").value, 450_000);
      assert.equal(d!.chart!.series[0].values.reduce((a, b) => a + b, 0), 450_000, "el gráfico suma lo mismo");
      const m = (await metricValues(owner, ["purchases_pending"]))[0];
      assert.equal(m.value, 450_000);
      assert.match(m.hint ?? "", /1 orden en otra moneda sin TRM/);
      ok("Compras en USD se pasan a pesos con su TRM (tablero y «Compras por recibir»); sin TRM se excluyen y se avisa");

      const so = (number: string, status: string, currency: string, total: number, subtotal: number) =>
        db.salesOrder.create({ data: { organizationId: o.id, number, customerId: cust.id, warehouseId: wh.id, status, currency, total, subtotal } });
      await so("P-1", "confirmed", "COP", 119_000, 100_000);
      await so("P-2", "confirmed", "USD", 50, 50);
      await so("P-3", "to_approve", "COP", 1_000_000, 840_336);
      await so("P-4", "draft", "COP", 2_000_000, 1_680_672);
      await so("P-5", "canceled", "COP", 3_000_000, 2_521_008);
      const s = await computeBoard(owner, "sales", makeRange("30"));
      assert.equal(kpi(s, "Pedidos").value, 2, "solo confirmados (el de USD cuenta como pedido)");
      assert.equal(kpi(s, "Pedidos (con IVA)").value, 119_000);
      assert.equal(kpi(s, "Ventas sin IVA").value, 100_000);
      assert.match(kpi(s, "Pedidos (con IVA)").hint ?? "", /1 pedido en otra moneda/);
      const c = await computeBoard(owner, "channels", makeRange("30"));
      assert.equal(kpi(c, "Ventas sin IVA").value, 100_000);
      ok("Venta = pedido confirmado: por aprobar, borrador y cancelado no cuentan; «Pedidos (con IVA)» y «Ventas sin IVA» con nombre propio; USD sin TRM fuera");
    }

    // ── 2. Facturado del mes con fechas de calendario ──
    {
      const first = civil(`${today.slice(0, 7)}-01`);
      const lastPrev = new Date(first.getTime() - DAY);
      const before = (await metricValues(owner, ["sales_month"]))[0].value;
      await invoice({ total: 70_000, issuedAt: first, dueDate: first, status: "paid", balance: 0 });
      await invoice({ total: 5_000, issuedAt: lastPrev, dueDate: lastPrev, status: "paid", balance: 0 });
      const after = (await metricValues(owner, ["sales_month"]))[0].value;
      assert.equal(after - before, 70_000, "la factura del día 1 (medianoche UTC) es de este mes; la del último día del mes anterior no");
      assert.ok(startOfMonth() > first, "el mes empieza a las 05:00 UTC: sin el ajuste se habría perdido");
      const r = makeRange("mtd");
      const d = await computeBoard(owner, "invoicing", r);
      const chart = d!.chart!.series[0].values.reduce((a, b) => a + b, 0);
      assert.equal(kpi(d, "Facturado").value, chart, "el KPI y su gráfico cuadran");
      assert.equal(kpi(d, "Facturado").value, after);
      ok("«Facturado este mes» y el tablero de Facturación incluyen facturas del día 1 traídas de Odoo; KPI = gráfico");
    }

    // ── 5. Cartera por edades = «Cartera vencida» = Facturación = Radar ──
    {
      const yesterday = civil(addDaysKey(today, -1));
      const inv = await invoice({ total: 1_000, dueDate: yesterday });
      await invoice({ total: 9_000, balance: 0, dueDate: civil(addDaysKey(today, -40)) }); // saldada: no es cartera
      await invoice({ total: 2_000, dueDate: civil(today) }); // vence hoy: aún no está vencida
      await invoice({ total: 400, dueDate: civil(addDaysKey(today, -5)), type: "OUT_REFUND" }); // nota crédito: no es cartera
      const rec = await computeBoard(owner, "receivables", makeRange());
      const inv2 = await computeBoard(owner, "invoicing", makeRange());
      const metric = (await metricValues(owner, ["overdue_receivables"]))[0];
      assert.equal(kpi(rec, "Vencida").value, 1_000);
      assert.equal(kpi(inv2, "Cartera vencida").value, 1_000);
      assert.equal(metric.value, 1_000);
      assert.equal(rec!.chart!.series[0].values[1], 1_000, "cae en 1–30 días");
      assert.equal(kpi(rec, "Cartera total").value, 1_000 + 2_000 + 500_000);
      const found = await DETECTORS.find((x) => x.key === "invoicing.overdue")!.detect(owner, DEFAULT_RADAR_SETTINGS);
      const alert = found.find((x) => x.entityId === inv.id)!;
      assert.equal(alert.title, `Factura ${inv.number} vencida hace 1 día`);
      assert.ok(found.every((x) => !/hace 0 días/.test(x.title)));
      ok("Cartera por edades, Facturación, «Cartera vencida» y Radar usan los mismos días de Colombia y solo saldos > 0");
    }

    // ── 6. Un solo valor de inventario ──
    {
      const off = await db.product.create({ data: { organizationId: o.id, sku: "OFF", name: "Inactivo", kind: "GOODS", cost: 500, price: 1, stock: 10, active: false } });
      await db.stockQuant.create({ data: { organizationId: o.id, productId: off.id, locationId: internal.id, quantity: 10 } });
      const a = await computeBoard(owner, "inventory", makeRange());
      const b = await computeBoard(owner, "warehouse", makeRange());
      assert.equal(kpi(a, "Valor del inventario").value, 100_000 + 5_000);
      assert.equal(kpi(b, "Valor del inventario").value, kpi(a, "Valor del inventario").value);
      assert.equal(kpi(a, "Valor del inventario").hint, kpi(b, "Valor del inventario").hint);
      ok("Inventario y Almacén muestran el mismo «Valor del inventario» (ubicaciones internas × costo)");
    }

    // ── 3. Cada dato de otra app exige app + permiso ──
    {
      const reg = await db.posRegister.create({ data: { organizationId: o.id, name: "Caja 1", cashJournalId: (await db.journal.create({ data: { organizationId: o.id, code: "CJP", name: "Caja POS", type: "CASH" } })).id } });
      const ses = await db.posSession.create({ data: { organizationId: o.id, number: "S-1", registerId: reg.id } });
      await db.posOrder.create({ data: { organizationId: o.id, number: "POS-1", sessionId: ses.id, subtotal: 30_000, tax: 0, total: 30_000 } });
      const seller = await join("VEND3", "Vendedor3", ["dashboard.read", "sales.quotes.read"]);
      const cashier = await join("CAJA3", "Cajero3", ["dashboard.read", "sales.quotes.read", "pos.read"]);
      assert.equal(kpi(await computeBoard(seller, "channels", makeRange("30")), "Ventas sin IVA").value, 100_000, "sin pos.read no ve la caja");
      assert.equal(kpi(await computeBoard(cashier, "channels", makeRange("30")), "Ventas sin IVA").value, 130_000);
      assert.ok(!(await computeBoard(seller, "channels", makeRange("30")))!.kpis.some((k) => k.label === "Inversión en pauta"), "sin campañas no ve la pauta");
      const hidden = await join("SINCOSTO", "Sincosto", ["dashboard.read", "invoicing.read", "deny:costs"]);
      assert.ok(!availableBoards(hidden).some((b) => b.key === "management"), "Finanzas de gerencia no aparece con «Ocultar costos»");
      for (const b of BOARDS) assert.ok(b.module && b.permission, `${b.key} exige app y permiso`);
      ok("«Canales y pauta» muestra el punto de venta solo con pos.read; tableros con costos ocultos para deny:costs");
    }

    // ── 4. Soporte: «solo mis tickets» ──
    {
      const agent = await join("AGENTE", "Agente", ["dashboard.read", "helpdesk.read", "scope:own:helpdesk"]);
      const team = await db.helpdeskTeam.create({ data: { organizationId: o.id, name: "Soporte" } });
      await db.helpdeskTicket.create({ data: { organizationId: o.id, number: "T-1", teamId: team.id, subject: "Mío", assigneeId: agent.user.id } });
      await db.helpdeskTicket.create({ data: { organizationId: o.id, number: "T-2", teamId: team.id, subject: "De otro", assigneeId: owner.user.id } });
      const mine = await computeBoard(agent, "helpdesk", makeRange("30"));
      const all = await computeBoard(owner, "helpdesk", makeRange("30"));
      assert.equal(kpi(mine, "Tickets nuevos").value, 1);
      assert.equal(kpi(all, "Tickets nuevos").value, 2);
      assert.equal(mine!.tables[0].rows.reduce((s, r) => s + r.value, 0), 1, "la lista también");
      ok("Soporte respeta «solo tickets asignados o de mis equipos» en cifras y listas");
    }

    // ── 8. Variación de porcentajes en puntos ──
    {
      assert.equal(deltaText(60, 50, "percent"), "▲ 10 pts");
      assert.equal(deltaText(45, 50, "percent"), "▼ 5 pts");
      assert.equal(deltaText(110, 100, "money"), "▲ 10 %");
      const crm = await computeBoard(owner, "crm", makeRange());
      assert.equal(kpi(crm, "Tasa de cierre").format, "percent");
      ok("Tasas (cierre, entregas a tiempo, servicio) comparan en puntos: «▲ 10 pts»");
    }

    // ── 10. Chip de aprobaciones de Inicio = lista de «Mi día» ──
    {
      const seller = await join("VEND", "Vendedor", ["dashboard.read", "sales.quotes.read", "approvals.read", "approvals.write", "scope:own:sales"]);
      const other = await join("VEND2", "Vendedora", ["dashboard.read", "sales.quotes.read"]);
      const q1 = await db.quote.create({ data: { organizationId: o.id, number: "C-1", customerId: cust.id, ownerId: seller.user.id } });
      const q2 = await db.quote.create({ data: { organizationId: o.id, number: "C-2", customerId: cust.id, ownerId: other.user.id } });
      for (const q of [q1, q2]) await db.approval.create({ data: { organizationId: o.id, entityType: "quote", entityId: q.id, reason: `Aprobar ${q.number}`, requiredRoleKey: "VEND" } });
      await db.approval.create({ data: { organizationId: o.id, entityType: "purchase_order", entityId: "x", reason: "Compra", requiredRoleKey: "VEND" } });
      const visible = await visiblePendingApprovals(seller);
      assert.deepEqual(visible.map((a) => a.entityId), [q1.id], "solo la cotización suya; ni la de otra vendedora ni la compra que no puede abrir");
      // «Ocultar costos»: el motivo de una compra sale sin montos
      const buyer = await join("COMPRA", "Compradora", ["purchasing.read", "approvals.read", "deny:costs"]);
      await db.approval.create({ data: { organizationId: o.id, entityType: "purchase_order", entityId: "y", reason: "Orden por $ 5.000.000 supera el tope", requiredRoleKey: "COMPRA" } });
      const mine = await visiblePendingApprovals(buyer);
      assert.equal(mine.length, 1);
      assert.ok(!/5\.000\.000/.test(mine[0].reason), `sin montos: ${mine[0].reason}`);
      ok("El chip de Inicio cuenta solo las aprobaciones que la persona puede abrir (mismo filtro que «Mi día»)");
    }

    // ── 11. «Cartera vencida» lleva a Facturación si no hay tableros ──
    {
      const fact = await join("FACT", "Facturador", ["invoicing.read"]);
      const noDash = { ...fact, can: (p: string) => p !== "dashboard.read" && fact.can(p) } as OrgContext; // dashboard.read viene por defecto: se le quita
      assert.equal((await metricValues(noDash, ["overdue_receivables"]))[0].href, "/invoicing");
      assert.equal((await metricValues(owner, ["overdue_receivables"]))[0].href, "/dashboard?board=receivables");
      ok("«Cartera vencida» abre Facturación a quien no tiene tableros");
    }

    // ── Periodos por mes y llave de caché ──
    {
      const now = new Date("2026-12-21T15:00:00.000Z");
      const mtd = makeRange("mtd", 0, now), lm = makeRange("lm", 0, now), ly = makeRange("ly", 0, now);
      assert.equal(mtd.from.toISOString(), "2026-12-01T05:00:00.000Z");
      assert.equal(mtd.to.toISOString(), "2026-12-22T05:00:00.000Z");
      assert.equal(mtd.prevFrom.toISOString(), "2026-11-01T05:00:00.000Z");
      assert.equal(mtd.prevTo.toISOString(), "2026-11-22T05:00:00.000Z", "mismos 21 días del mes anterior");
      assert.equal(lm.from.toISOString(), "2026-11-01T05:00:00.000Z");
      assert.equal(lm.to.toISOString(), "2026-12-01T05:00:00.000Z");
      assert.equal(lm.prevFrom.toISOString(), "2026-10-01T05:00:00.000Z");
      assert.equal(ly.prevFrom.toISOString(), "2025-12-01T05:00:00.000Z");
      assert.equal(ly.prevTo.toISOString(), "2025-12-22T05:00:00.000Z");
      const mar = makeRange("mtd", 0, new Date("2027-03-31T15:00:00.000Z"));
      assert.equal(mar.prevTo.toISOString(), "2027-03-01T05:00:00.000Z", "febrero no se pasa de su último día");
      const r: Range = makeRange("30");
      const seller = await join("VEND4", "Vendedor4", ["dashboard.read", "sales.quotes.read", "scope:own:sales"]);
      const seller2 = await join("VEND4B", "Vendedor4b", ["dashboard.read", "sales.quotes.read", "scope:own:sales"]);
      const plain = await join("VEND5", "Vendedor5", ["dashboard.read", "sales.quotes.read"]);
      const plain2 = await join("VEND5B", "Vendedor5b", ["dashboard.read", "sales.quotes.read"]);
      assert.notDeepEqual(boardCacheKey(seller, "sales", r), boardCacheKey(seller2, "sales", r), "«solo lo suyo»: llave por persona");
      assert.deepEqual(boardCacheKey(plain, "sales", r), boardCacheKey(plain2, "sales", r), "mismos permisos sin alcance propio: misma llave");
      assert.notDeepEqual(boardCacheKey(plain, "sales", r), boardCacheKey(owner, "sales", r), "permisos distintos: llave distinta");
      assert.notDeepEqual(boardCacheKey(plain, "sales", r), boardCacheKey(plain, "sales", makeRange("90")), "periodo en la llave");
      ok("«Este mes», «Mes anterior» y «Mismo mes del año pasado» con meses de Bogotá; la caché nunca mezcla alcances");
    }

    console.log(`\n${count} pruebas de tableros de gerencia: ok`);
  } finally {
    await prisma.organization.deleteMany({ where: { slug: SLUG } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
