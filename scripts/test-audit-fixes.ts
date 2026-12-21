import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { creditNote, ensureAccountingDefaults, registerCustomerPayment } from "@/lib/apps/invoicing";
import { overdueDays } from "@/lib/apps/aging";
import { suggestedReplenishment } from "@/lib/apps/replenishment";
import { parseLotText } from "@/lib/apps/lots";
import { parseStatement } from "@/lib/apps/accounting";
import { resolutionAlerts } from "@/lib/apps/tax/einvoice";
import { applyTemplate } from "@/lib/templates/apply";
import { createProduct } from "@/lib/apps/inventory";
import { createDelivery, createSalesOrder } from "@/lib/apps/sales-orders";
import { adjustCard, redeemCard, saveProgram } from "@/lib/apps/loyalty";
import { SignJWT } from "jose";
import { authSecret, signSession, verifySession } from "@/lib/core/auth";
import { isPastDue, overdueWhere } from "@/lib/apps/aging";
import { addBusinessDays, indicators } from "@/lib/apps/sst/engine";
import { calcVacationBalance } from "@/lib/apps/hr";

/**
 * Correcciones de la revisión módulo por módulo (facturación e impuestos):
 *  - nota crédito: el IVA de cada línea es base × tarifa (lo que valida la DIAN) y el total es la suma de las líneas,
 *  - un cobro a varias facturas enviado dos veces no se aplica dos veces,
 *  - días de mora y vencimiento de resoluciones en calendario de Colombia.
 */
const SLUG = "test-audit-fixes";
const EMAIL = "admin@test-audit-fixes.local";
const n = (v: unknown) => Number(v ?? 0);
const lineTax = (s: number, rate: number) => Math.round(s * rate) / 100;

function pure() {
  // Mora: vence hoy a las 8 p. m. de Colombia y se mira mañana a las 10 a. m. → 1 día (no 0 por horas)
  assert.equal(overdueDays(new Date("2026-12-16T01:00:00Z"), new Date("2026-12-16T15:00:00Z")), 1);
  assert.equal(overdueDays(new Date("2026-12-15T15:00:00Z"), new Date("2026-12-15T23:00:00Z")), 0, "vence hoy: 0 días");
  // Fecha de calendario (medianoche UTC, p. ej. traída de Odoo) = ese día en Colombia
  assert.equal(overdueDays(new Date("2026-12-15T00:00:00Z"), new Date("2026-12-15T20:00:00Z")), 0);
  // Resolución: el último día aún vale
  const res = (validTo: string) => resolutionAlerts([{ docType: "INVOICE", prefix: "FE", number: "187", next: 1, rangeFrom: 1, rangeTo: 1000, validTo: new Date(validTo), active: true }], new Date("2026-12-31T15:00:00Z"));
  assert.ok(!res("2026-12-31T00:00:00Z").some((a) => a.includes("venció")), "vence hoy: todavía no ha vencido");
  assert.ok(res("2026-12-30T00:00:00Z").some((a) => a.includes("venció")));
  console.log("1. mora y vencimiento de resoluciones en días de Colombia: ok");
  // Reposición: sin pedir un múltiplo de más por redondeo (5 − 4,1 = 0,9 en múltiplos de 0,1)
  assert.equal(suggestedReplenishment(4.1, 5, 5, 0.1), 0.9);
  assert.equal(suggestedReplenishment(4.6, 5, 5, 0.2), 0.4);
  assert.equal(suggestedReplenishment(3, 5, 10, 6), 12);
  // Lotes: coma decimal en la cantidad y la "x" dentro del nombre
  assert.deepEqual(parseLotText("L1:1,5", "lot", 3), [{ name: "L1", qty: 1.5 }]);
  assert.deepEqual(parseLotText("Ax5", "serial", 1), [{ name: "Ax5", qty: 1 }]);
  assert.deepEqual(parseLotText("L001:5, L002:3", "lot", 8).map((l) => l.qty), [5, 3]);
  // Extracto bancario con débito y crédito: el débito es salida
  assert.equal(parseStatement("Fecha;Detalle;Débito;Crédito\n05/11/2026;Comisión;9.000;").rows[0].amount, -9000);
  console.log("2. reposición, lotes y extractos bancarios: ok");
}

/** Seguridad, cartera vencida, SST y vacaciones (revisión de CRM/seguridad y talento humano). */
async function pure2() {
  // La cookie "falta el código de dos pasos" no sirve como sesión
  const pending = await new SignJWT({ purpose: "2fa", next: "" }).setProtectedHeader({ alg: "HS256" }).setSubject("u1").setAudience("wz-2fa").setIssuedAt().setExpirationTime("300s").sign(authSecret());
  const legacy = await new SignJWT({ purpose: "2fa", next: "" }).setProtectedHeader({ alg: "HS256" }).setSubject("u1").setIssuedAt().setExpirationTime("300s").sign(authSecret());
  assert.equal(await verifySession(pending), null, "2FA pendiente no abre sesión");
  assert.equal(await verifySession(legacy), null, "2FA pendiente (formato anterior) no abre sesión");
  assert.equal((await verifySession(await signSession({ sub: "u1" })))?.sub, "u1", "la sesión normal sigue sirviendo");

  // Vencido en días de Colombia: lo que vence hoy aún no está vencido (con hora o como fecha civil de Odoo)
  const now = new Date("2026-12-15T20:00:00Z"); // 3 p. m. en Colombia
  assert.equal(isPastDue(new Date("2026-12-15T14:00:00Z"), now), false, "vence hoy a las 9 a. m.");
  assert.equal(isPastDue(new Date("2026-12-15T00:00:00Z"), now), false, "fecha civil de hoy");
  assert.equal(isPastDue(new Date("2026-12-14T00:00:00Z"), now), true, "fecha civil de ayer");
  assert.equal(isPastDue(new Date("2026-12-15T02:00:00Z"), now), true, "ayer 9 p. m. en Colombia");
  const w = overdueWhere(now);
  const inSql = (d: Date) => d < w.lt && d.getTime() !== w.not.getTime();
  for (const [iso, exp] of [["2026-12-15T14:00:00Z", false], ["2026-12-15T00:00:00Z", false], ["2026-12-14T00:00:00Z", true], ["2026-12-15T02:00:00Z", true]] as const) {
    assert.equal(inSql(new Date(iso)), exp, `filtro SQL igual al de la fila: ${iso}`);
  }

  // Plazos SST en días hábiles: sin festivos (8 y 25 de diciembre)
  assert.equal(addBusinessDays(new Date("2026-12-07T17:00:00Z"), 2).toISOString(), "2026-12-11T04:59:59.000Z", "7-dic + 2 hábiles = 10-dic (8 festivo)");
  assert.equal(addBusinessDays(new Date("2026-12-23T17:00:00Z"), 2).toISOString(), "2026-12-29T04:59:59.000Z", "23-dic + 2 hábiles = 28-dic");

  // Severidad: los días de incapacidad se reparten entre los meses que abarca
  const acc = { formKey: "accidente", status: "open", date: new Date("2026-01-28T17:00:00Z"), data: { kind: "Accidente de trabajo", disabilityDays: 20 } };
  const emp = { hireDate: new Date("2020-01-01T00:00:00Z"), terminationDate: null, status: "ACTIVE" };
  const ind = indicators([acc] as never, [emp] as never, 2026);
  assert.deepEqual([ind.months[0].daysLost, ind.months[1].daysLost], [4, 16], "28-ene con 20 días: 4 en enero y 16 en febrero");

  // Vacaciones: no se causan después del retiro ni durante licencia no remunerada
  const hire = new Date("2025-01-01T00:00:00Z"), asOf = new Date("2026-01-01T00:00:00Z");
  assert.equal(calcVacationBalance(hire, [], asOf).diasCausados, 15);
  assert.equal(calcVacationBalance(hire, [{ type: "UNPAID", status: "APPROVED", durationDays: 73 }], asOf).diasCausados, 12);
  assert.equal(calcVacationBalance(hire, [], asOf, new Date("2025-07-02T00:00:00Z")).diasCausados, 7.48, "182 días × 15 / 365");
}

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: EMAIL } });
}

async function main() {
  pure();
  await pure2();
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Correcciones auditoría", status: "ACTIVE" } });
  try {
    const user = await prisma.user.create({ data: { email: EMAIL, name: "Admin", passwordHash: "x" } });
    const ctx: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: user.id };
    await applyTemplate({ ...ctx, actorId: null }, "manufacturing");
    await ensureAccountingDefaults(ctx);
    const cust = await ctx.db.customer.create({ data: { organizationId: o.id, name: "Cliente prueba" } });
    const inv = (number: string, subtotal: number, tax: number) => ctx.db.invoice.create({
      data: { organizationId: o.id, number, customerId: cust.id, subtotal, tax, total: subtotal + tax, balance: subtotal + tax, dueDate: new Date(), status: "issued",
        lines: { create: [{ description: "Servicio", quantity: 1, unitPrice: subtotal, taxRate: 19, subtotal }] } },
    });

    // Nota crédito por todo el saldo en valores que no cuadran exacto con el 19 %
    for (const total of [1025, 1_190_001, 77_777, 3]) {
      const sub = Math.round((total / 1.19) * 100) / 100;
      const i = await inv(`T-${total}`, sub, Math.round((total - sub) * 100) / 100);
      const nc = await creditNote(ctx, i.id);
      const lines = await ctx.db.invoiceLine.findMany({ where: { invoiceId: nc.id } });
      const lineTaxes = lines.reduce((s, l) => s + lineTax(n(l.subtotal), n(l.taxRate)), 0);
      assert.equal(Math.round(lineTaxes * 100), Math.round(n(nc.tax) * 100), `NC ${total}: IVA del encabezado = suma del IVA por línea`);
      assert.equal(Math.round((n(nc.subtotal) + n(nc.tax)) * 100), Math.round(n(nc.total) * 100), `NC ${total}: base + IVA = total`);
      assert.ok(Math.abs(n(nc.total) - total) < 0.05, `NC ${total}: acredita el saldo (${n(nc.total)})`);
      const after = await ctx.db.invoice.findUniqueOrThrow({ where: { id: i.id } });
      assert.equal(after.status, "paid", `NC ${total}: la factura queda saldada`);
    }
    console.log("3. notas crédito: IVA por línea = base × tarifa y base + IVA = total: ok");

    // Cobro a varias facturas enviado dos veces seguidas: el segundo se rechaza
    await inv("V-1", 100_000, 19_000);
    await inv("V-2", 100_000, 19_000);
    const first = await registerCustomerPayment(ctx, { customerId: cust.id, amount: 50_000, reference: "Consignación 123" });
    assert.equal(first.length, 1);
    await assert.rejects(() => registerCustomerPayment(ctx, { customerId: cust.id, amount: 50_000, reference: "Consignación 123" }), /ya quedó registrado/);
    // Otro valor sí pasa
    await registerCustomerPayment(ctx, { customerId: cust.id, amount: 10_000, reference: "Consignación 124" });
    console.log("4. cobro a varias facturas: el doble envío no se aplica dos veces: ok");

    // Ventas: un pedido cancelado no genera entrega
    const prod = await createProduct(ctx, { sku: "AF-1", name: "Producto auditoría", price: 10_000, cost: 5_000, stock: 20 });
    const so = await createSalesOrder(ctx, { customerId: cust.id, lines: [{ kind: "PRODUCT", productId: prod.id, description: prod.name, quantity: 2, unitPrice: 10_000, taxRate: 19, discountPct: 0 }] });
    const soId = so.id;
    await ctx.db.salesOrder.update({ where: { id: soId }, data: { status: "canceled" } });
    await assert.rejects(() => createDelivery(ctx, soId), /confirmados/);
    console.log("5. un pedido cancelado no genera entrega: ok");

    // Lealtad: los puntos de un cliente no se canjean en una venta sin cliente ni en la de otro
    const prog = await saveProgram(ctx, { name: "Puntos auditoría", type: "loyalty", active: true, pos: true, earnPoints: 1, earnPerAmount: 1_000, pointValue: 10, minRedeem: 0 });
    const card = await ctx.db.loyaltyCard.create({ data: { organizationId: o.id, programId: prog.id, customerId: cust.id, code: "AUD-PTS-1", points: 0 } });
    await adjustCard(ctx, card.id, 500, "Prueba");
    const other = await ctx.db.customer.create({ data: { organizationId: o.id, name: "Otro cliente" } });
    await assert.rejects(() => redeemCard(ctx, card.id, { customerId: null, total: 50_000, pos: true }), /elige primero al cliente/);
    await assert.rejects(() => redeemCard(ctx, card.id, { customerId: other.id, total: 50_000, pos: true }), /otro cliente/);
    assert.ok((await redeemCard(ctx, card.id, { customerId: cust.id, total: 50_000, pos: true })).unitPrice < 0);
    console.log("6. puntos de un cliente: solo los canjea ese cliente: ok");
    console.log("✓ Correcciones de la revisión (contabilidad, facturación, impuestos, ventas e inventario)");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
