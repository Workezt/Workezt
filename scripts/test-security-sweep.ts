import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import type { ApiContext } from "@/lib/core/api-auth";
import { RESOURCES, shape } from "@/lib/core/api-v1";
import { canLookupCustomers } from "@/lib/core/scope";
import { csvSafe } from "@/lib/ui/csv";
import { exoCsv } from "@/lib/apps/tax/reports";
import { E, P } from "@/lib/apps/flipper/engine";
import { createTicket, saveTeam } from "@/lib/apps/helpdesk";
import { createSurvey, duplicateSurvey, publicSurveyThrottled, submitPublicSurvey, addQuestion } from "@/lib/apps/surveys";
import { createPurchaseOrder, onReceiptDone } from "@/lib/apps/purchasing";
import { createWarehouse } from "@/lib/apps/stock";
import { createProduct } from "@/lib/apps/inventory";
import { ensureBaseRoles } from "@/lib/templates/apply";

/**
 * Barrido de seguridad transversal: cada bloque prueba una corrección.
 *   npx tsx scripts/test-security-sweep.ts
 */
const ok = (m: string) => console.log(`✓ ${m}`);
const CUID = /^c[a-z0-9]{24}$/;

async function main() {
  const stamp = Date.now().toString(36);
  const SA = `test-sec-sweep-a-${stamp}`, SB = `test-sec-sweep-b-${stamp}`;
  const A = await prisma.organization.create({ data: { slug: SA, name: "Sweep A", status: "ACTIVE" } });
  const B = await prisma.organization.create({ data: { slug: SB, name: "Sweep B", status: "ACTIVE" } });
  const user = await prisma.user.create({ data: { email: `${SA}@test.local`, name: "Sweep", passwordHash: "x" } });
  const ca: ExecContext = { orgId: A.id, db: tenantDb(A.id), actorId: user.id };
  const cb: ExecContext = { orgId: B.id, db: tenantDb(B.id), actorId: user.id };
  try {
    await ensureBaseRoles(ca);
    await ensureBaseRoles(cb);
    const owner = await ca.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    await ca.db.membership.create({ data: { organizationId: A.id, userId: user.id, roleId: owner.id } });
    await prisma.organizationModule.createMany({ data: ["helpdesk", "surveys"].map((moduleKey) => ({ organizationId: A.id, moduleKey, enabled: true })) });

    // 1. Enlaces públicos no predecibles (ticket de soporte y encuesta)
    const team = await saveTeam(ca, { name: "Soporte", sla: { 0: 72, 1: 48, 2: 24, 3: 8 }, publicForm: true });
    const t = await createTicket(ca, { teamId: team.id, subject: "Ayuda", contactName: "Cliente", contactEmail: "cliente@test.local" });
    assert.ok(!CUID.test(t.accessToken) && /^[A-Za-z0-9_-]{24}$/.test(t.accessToken), `token de ticket aleatorio: ${t.accessToken}`);
    const s = await createSurvey(ca, { title: "Satisfacción", kind: "customer", publicLink: true });
    assert.ok(s.publicToken && !CUID.test(s.publicToken) && /^[A-Za-z0-9_-]{24}$/.test(s.publicToken), `token de encuesta aleatorio: ${s.publicToken}`);
    const copy = await duplicateSurvey(ca, s.id);
    assert.ok(copy.publicToken && copy.publicToken !== s.publicToken && /^[A-Za-z0-9_-]{24}$/.test(copy.publicToken));
    ok("Ticket y encuestas (también la copia) nacen con enlace aleatorio de 144 bits, no cuid");

    // 2. Freno por IP en respuestas públicas de encuesta
    const key = `sweep:${stamp}`;
    for (let i = 0; i < 20; i++) assert.equal(publicSurveyThrottled(key), false);
    assert.equal(publicSurveyThrottled(key), true, "la respuesta 21 en 10 min se frena");
    assert.equal(publicSurveyThrottled(`${key}:otra`), false, "otra IP no se ve afectada");
    assert.equal(publicSurveyThrottled(undefined), false, "sin IP no se frena");
    await addQuestion(ca, s.id, { kind: "text", label: "¿Algo más?", required: false });
    await ca.db.survey.update({ where: { id: s.id }, data: { status: "open" } });
    const ip = `10.0.0.${stamp.length}`;
    for (let i = 0; i < 20; i++) await submitPublicSurvey(s.publicToken!, { name: "", answers: {}, ip });
    await assert.rejects(submitPublicSurvey(s.publicToken!, { name: "", answers: {}, ip }), /varias respuestas seguidas/);
    assert.equal(await ca.db.surveyResponse.count({ where: { surveyId: s.id } }), 20);
    ok("Encuesta pública: 20 respuestas por IP cada 10 minutos, la 21 se rechaza");

    // 3. El selector de clientes exige alguna app y permiso que lo use
    const fake = (mods: string[], perms: string[]) => ({ hasModule: (m: string) => mods.includes(m), can: (p: string) => perms.includes(p) });
    assert.equal(canLookupCustomers(fake(["hr", "employee_portal"], ["hr.portal"])), false, "colaborador del portal no busca clientes");
    assert.equal(canLookupCustomers(fake([], ["pos.read"])), false, "sin la app activa no basta el permiso");
    assert.equal(canLookupCustomers(fake(["pos"], ["pos.read"])), true);
    assert.equal(canLookupCustomers(fake(["crm"], ["crm.customers.read"])), true);
    ok("lookupCustomers ya no responde a cualquier miembro (solo CRM, ventas, POS o soporte)");

    // 4. API v1: sin salarios sin permiso de nómina, sin datos privados y sin enlaces secretos
    const api = (permissions: string[]): ApiContext => ({ ...ca, permissions, modules: new Set(["hr", "crm", "sales"]), via: "api_key" });
    const emp = { id: "e1", organizationId: A.id, name: "Ana", salaryAmount: 3_000_000, salaryPeriod: "MONTHLY", privateAddress: "Calle 1", birthDate: "1990-01-01", emergencyPhone: "300" };
    const noPay = shape(api(["hr.employees.read"]), RESOURCES.employees, emp);
    assert.ok(!("salaryAmount" in noPay) && !("salaryPeriod" in noPay) && !("privateAddress" in noPay) && !("birthDate" in noPay) && !("organizationId" in noPay));
    const pay = shape(api(["hr.employees.read", "hr.payroll.read"]), RESOURCES.employees, emp);
    assert.equal(pay.salaryAmount, 3_000_000); assert.ok(!("privateAddress" in pay));
    const payNoCost = shape(api(["hr.employees.read", "hr.payroll.read", "deny:costs"]), RESOURCES.employees, emp);
    assert.ok(!("salaryAmount" in payNoCost));
    const quote = shape(api(["sales.quotes.read"]), RESOURCES.quotes, { id: "q1", publicToken: "SECRETO", customer: { name: "X", portalToken: "SECRETO2" }, lines: [{ id: "l1" }] });
    assert.ok(!JSON.stringify(quote).includes("SECRETO"));
    ok("API v1: salario solo con hr.payroll.read (y sin «Ocultar costos»), datos privados y tokens de portal nunca salen");

    // 5. CSV: sin fórmulas al abrir en Excel, los números siguen siendo números
    assert.equal(csvSafe("=HYPERLINK(\"http://x\")"), "'=HYPERLINK(\"http://x\")");
    assert.equal(csvSafe("+57 300"), "'+57 300");
    assert.equal(csvSafe("@SUM(A1)"), "'@SUM(A1)");
    assert.equal(csvSafe(" =1+1"), "' =1+1");
    assert.equal(csvSafe("-2+3"), "'-2+3");
    assert.equal(csvSafe("-1.500,25"), "-1.500,25");
    assert.equal(csvSafe(-500), "-500");
    assert.equal(csvSafe("Cliente normal"), "Cliente normal");
    const exo = exoCsv("1001", [{ concept: "5002", idType: "31", id: "900", dv: "1", name: "=cmd|' /C calc'!A0", address: "", department: "", city: "", country: "169", values: {} }]);
    assert.ok(exo.includes("'=cmd") && !/;=cmd/.test(exo));
    ok("Exportaciones CSV (tablas, finanzas, campañas, análisis de ventas, exógena) neutralizan fórmulas");

    // 6. Propuesta de Flipper: el logo y los números de la cotización van escapados
    const st = E.defaultState(); const c = E.demoClient(); st.clients.push(c);
    const q = E.newQuote(st, c);
    E.newLine(q, st.catalog.find((x: { id: string }) => x.id === "cap_tech"), { mode: "shared", brandIds: c.brands.map((b: { id: string }) => b.id) });
    q.validityDays = "<img src=x onerror=alert(1)>";
    q.lines[0].qty = "<script>alert(2)</script>";
    const html: string = P.render(q, { ...st.settings, logo: "x\" onerror=\"alert(3)" });
    assert.ok(!html.includes("<img src=x onerror") && !html.includes("<script>alert(2)") && !html.includes("\" onerror=\"alert(3)"));
    ok("Flipper: logo, vigencia y cantidades no pueden inyectar HTML en la propuesta");

    // 7. Recepción de compra: una línea de otra empresa no se toca aunque llegue su id
    const whA = await createWarehouse(ca, { code: "A1", name: "Bodega A" });
    const whB = await createWarehouse(cb, { code: "B1", name: "Bodega B" });
    const supA = await ca.db.supplier.create({ data: { organizationId: A.id, name: "Prov A" } });
    const supB = await cb.db.supplier.create({ data: { organizationId: B.id, name: "Prov B" } });
    const pA = await createProduct(ca, { sku: "PA", name: "Prod A", cost: 10 });
    const pB = await createProduct(cb, { sku: "PB", name: "Prod B", cost: 10 });
    const poA = await createPurchaseOrder(ca, { supplierId: supA.id, warehouseId: whA.id, lines: [{ productId: pA.id, description: "A", quantity: 5, unitPrice: 10 }] });
    const poB = await createPurchaseOrder(cb, { supplierId: supB.id, warehouseId: whB.id, lines: [{ productId: pB.id, description: "B", quantity: 5, unitPrice: 10 }] });
    const lineB = await prisma.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: poB.id } });
    const lineA = await prisma.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: poA.id } });
    await onReceiptDone(ca, poA.id, [{ sourceLineId: lineB.id, qty: 3 }]);
    assert.equal(Number((await prisma.purchaseOrderLine.findUniqueOrThrow({ where: { id: lineB.id } })).receivedQty), 0, "la línea de B no cambia");
    await onReceiptDone(ca, poA.id, [{ sourceLineId: lineA.id, qty: 2 }]);
    assert.equal(Number((await prisma.purchaseOrderLine.findUniqueOrThrow({ where: { id: lineA.id } })).receivedQty), 2, "la línea propia sí se actualiza");
    ok("onReceiptDone solo actualiza líneas de la orden propia");
  } finally {
    await prisma.organization.deleteMany({ where: { id: { in: [A.id, B.id] } } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  }
  console.log("\nBarrido de seguridad: todo OK");
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
