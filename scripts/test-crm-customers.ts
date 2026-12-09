import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { createWorkflow } from "@/lib/templates/apply";
import { INDUSTRY_TEMPLATES } from "@/lib/templates/industries";
import { nitDv } from "@/lib/apps/tax/nit";
import { createTask, setTaskDone } from "@/lib/apps/tasks";
import { customerStats } from "@/lib/apps/partners";
import { creditStatus } from "@/lib/apps/credit";
import {
  canSeeCustomer, checkCustomerTaxId, checkOwnAssignment, contactInput, createCustomer, createOpportunity, customerOpenDocs, customerScope,
  opportunityScope, setCustomerArchived, updateCustomer, visibleCustomer, visibleOpportunity,
} from "@/lib/apps/crm";
import { convertLead, createLead, findDuplicates, markLost, markWon, reopen, updateOpportunity } from "@/lib/apps/crm-pipeline";

/**
 * CRM y Clientes a fondo: NIT con DV y duplicados, referencias de otra empresa, contactos, cupo y cartera,
 * archivar con documentos abiertos, duplicados de prospectos (correo, teléfono con formato, contactos),
 * conversión sin duplicar (también con doble clic), ganar/perder, actividades con aviso,
 * vendedor limitado a lo suyo y aislamiento entre empresas.
 */
const SLUGS = ["test-crm-deep-a", "test-crm-deep-b"];
const EMAILS = ["admin@test-crm-deep.local", "v1@test-crm-deep.local", "v2@test-crm-deep.local", "otro@test-crm-deep.local"];

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const w = { where: { organizationId: { in: ids } } };
    await prisma.workflowTransition.deleteMany({ where: { workflow: { organizationId: { in: ids } } } });
    await prisma.workflowState.deleteMany({ where: { workflow: { organizationId: { in: ids } } } });
    for (const m of ["invoice", "task", "opportunity", "contact", "paymentTerm", "pricelist", "customer", "crmConfig", "workflow", "activity", "notification", "domainEvent", "auditLog", "membership", "role", "sequence"] as const) {
      await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany(w);
    }
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

async function main() {
  await cleanup();
  try {
    const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test CRM a fondo", status: "ACTIVE" } });
    const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra empresa", status: "ACTIVE" } });
    const role = await prisma.role.create({ data: { organizationId: o.id, key: "ADMIN", name: "Admin", permissions: ["*"] } });
    const roleB = await prisma.role.create({ data: { organizationId: ob.id, key: "ADMIN", name: "Admin", permissions: ["*"] } });
    const [admin, v1, v2, otro] = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Admin", "Vendedora Uno", "Vendedor Dos", "De otra empresa"][i], passwordHash: "x" } })));
    for (const u of [admin, v1, v2]) await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
    await prisma.membership.create({ data: { organizationId: ob.id, userId: otro.id, roleId: roleB.id } });
    const ctx: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: admin.id };
    const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: otro.id };
    const tpl = INDUSTRY_TEMPLATES[0];
    for (const key of ["opportunity", "quote"]) await createWorkflow(ctx, tpl.workflows.find((w) => w.entityType === key)!);
    await createWorkflow(ctxB, tpl.workflows.find((w) => w.entityType === "opportunity")!);

    // ── 1. NIT con dígito de verificación y duplicados ──
    const nit = "900123456", dv = nitDv(nit), bad = String((Number(dv) + 1) % 10);
    await assert.rejects(createCustomer(ctx, { name: "Mal DV", taxId: `${nit}-${bad}` }), new RegExp(`dígito de verificación de ese NIT es ${dv}`));
    await assert.rejects(createCustomer(ctx, { name: "Raro", taxId: "90@12" }), /NIT o documento/);
    const acme = await createCustomer(ctx, { name: "Acme SAS", taxId: `900.123.456-${dv}`, email: "compras@acme.co", phone: "300 123 4567", city: "Cali" }, contactInput({ name: "Laura Gómez", position: "Compras", email: "laura@acme.co", phone: "310 555 0101" }));
    assert.equal(acme.taxId, `${nit}-${dv}`, "el NIT se guarda sin puntos");
    await assert.rejects(createCustomer(ctx, { name: "Acme repetido", taxId: nit }), /Ya existe un cliente con ese NIT: Acme SAS/);
    await assert.rejects(createCustomer(ctx, { name: "Acme pegado", taxId: `${nit}${dv}` }), /Ya existe un cliente con ese NIT/);
    // La otra empresa puede tener un cliente con el mismo NIT
    await createCustomer(ctxB, { name: "Acme en B", taxId: `${nit}-${dv}` });
    // Editar sin cambiar el NIT no lo vuelve a revisar; cambiarlo a uno repetido sí
    const beta = await createCustomer(ctx, { name: "Beta Ltda", taxId: "800200300" });
    await updateCustomer(ctx, acme.id, { name: "Acme S.A.S.", taxId: `${nit}-${dv}`, email: "compras@acme.co", phone: "300 123 4567", city: "Cali" });
    await assert.rejects(updateCustomer(ctx, beta.id, { name: "Beta Ltda", taxId: `${nit}-${dv}` }), /Ya existe un cliente con ese NIT/);
    assert.equal(await checkCustomerTaxId(ctx, "", beta.id), null);
    console.log("1. NIT: DV validado, puntos limpiados, duplicado (con y sin DV) bloqueado, aislado por empresa: ok");

    // ── 2. Referencias de otra empresa y contactos ──
    const plB = await prisma.pricelist.create({ data: { organizationId: ob.id, name: "Lista B" } });
    await assert.rejects(createCustomer(ctx, { name: "Con lista ajena", pricelistId: plB.id }), /Lista de precios no encontrada/);
    await assert.rejects(createCustomer(ctx, { name: "Con responsable ajeno", ownerId: otro.id }), /persona activa de tu empresa/);
    const termBeta = await prisma.paymentTerm.create({ data: { organizationId: o.id, name: "Plazo solo Beta", customerId: beta.id } });
    await assert.rejects(updateCustomer(ctx, acme.id, { name: "Acme S.A.S.", paymentTermId: termBeta.id }), /Plazo de pago no encontrado/);
    await updateCustomer(ctx, beta.id, { name: "Beta Ltda", taxId: "800200300", paymentTermId: termBeta.id });
    await assert.rejects(createOpportunity(ctx, { title: "Opp con cliente ajeno", customerId: (await ctxB.db.customer.findFirstOrThrow()).id }), /Cliente no encontrado/);
    await assert.rejects(updateCustomer(ctxB, acme.id, { name: "Robo" }), /Cliente no encontrado/);
    const contacts = await ctx.db.contact.findMany({ where: { customerId: acme.id } });
    assert.equal(contacts.length, 1); assert.equal(contacts[0].organizationId, o.id);
    assert.throws(() => contactInput({ name: "X", position: "", phone: "", email: "" }), /nombre del contacto/);
    console.log("2. Lista de precios, responsable y plazo de otra empresa/cliente rechazados; contacto creado en la empresa: ok");

    // ── 3. Cupo de crédito y cartera ──
    await assert.rejects(updateCustomer(ctx, acme.id, { name: "Acme S.A.S.", creditLimit: "-5" }), /cupo de crédito no es válido/);
    await updateCustomer(ctx, acme.id, { name: "Acme S.A.S.", taxId: `${nit}-${dv}`, email: "compras@acme.co", phone: "300 123 4567", city: "Cali", creditLimit: "1000000" });
    const day = 864e5;
    const inv1 = await ctx.db.invoice.create({ data: { organizationId: o.id, number: "FV-1", customerId: acme.id, total: 400000, balance: 400000, dueDate: new Date(Date.now() - 10 * day) } });
    await ctx.db.invoice.create({ data: { organizationId: o.id, number: "FV-2", customerId: acme.id, total: 100000, balance: 100000, dueDate: new Date(Date.now() + 10 * day) } });
    await ctx.db.invoice.create({ data: { organizationId: o.id, number: "NC-1", customerId: acme.id, type: "OUT_REFUND", total: 50000, balance: 0, dueDate: new Date(), status: "paid" } });
    const stats = (await customerStats(ctx, [acme.id], { invoicing: true })).get(acme.id)!;
    assert.equal(stats.receivable, 500000); assert.equal(stats.overdue, 400000);
    const orgCtx = { ...ctx, hasModule: () => true } as unknown as OrgContext;
    const credit = await creditStatus(orgCtx, acme.id, { adding: 600000 });
    assert.equal(credit.limit, 1000000); assert.equal(credit.free, 500000); assert.equal(credit.exceeds, true); assert.equal(credit.inArrears, true);
    // La otra empresa no ve la cartera de este cliente
    assert.equal((await customerStats(ctxB, [acme.id], { invoicing: true })).size, 0);
    console.log("3. Cupo inválido rechazado; cartera 500.000 (400.000 vencido), nota crédito no suma, cupo libre 500.000 y aviso de exceso: ok");

    // ── 4. Prospectos y duplicados por correo, teléfono con formato, contacto y empresa ──
    const lead = await createLead(ctx, { title: "Tanques para Gamma", companyName: "Gamma Industrial", contactName: "Pedro Ruiz", email: "Pedro@Gamma.co", phone: "+57 311-222-3344", ownerId: v1.id, source: "Referido" });
    assert.equal(lead.kind, "LEAD"); assert.equal(lead.email, "pedro@gamma.co");
    await assert.rejects(createLead(ctx, { title: "x", contactName: "Ana" }), /título/);
    await assert.rejects(createLead(ctx, { title: "Sin datos" }), /al menos un nombre/);
    await assert.rejects(createLead(ctx, { title: "Responsable ajeno", contactName: "Ana", ownerId: otro.id }), /persona activa/);
    const byPhone = await findDuplicates(ctx, { phone: "(300) 1234567" });
    assert.deepEqual(byPhone.customers.map((c) => c.name), ["Acme S.A.S."], "teléfono del cliente escrito con espacios");
    const byContact = await findDuplicates(ctx, { email: "LAURA@acme.co" });
    assert.deepEqual(byContact.customers.map((c) => c.id), [acme.id], "correo de un contacto del cliente");
    const byContactPhone = await findDuplicates(ctx, { phone: "3105550101" });
    assert.deepEqual(byContactPhone.customers.map((c) => c.id), [acme.id], "teléfono de un contacto");
    const byLeadPhone = await findDuplicates(ctx, { phone: "311 222 3344" });
    assert.deepEqual(byLeadPhone.opportunities.map((x) => x.id), [lead.id]);
    assert.equal((await findDuplicates(ctx, { email: "pedro@gamma.co", ownerId: v2.id })).opportunities.length, 0, "el vendedor limitado no ve los de otro");
    assert.equal((await findDuplicates(ctxB, { email: "laura@acme.co", phone: "3001234567" })).customers.length, 0, "aislado por empresa");
    console.log("4. Prospectos validados; duplicados por teléfono con formato, contactos, correo; filtrados por vendedor y empresa: ok");

    // ── 5. Convertir sin duplicar ──
    const lead2 = await createLead(ctx, { title: "Renovación Acme", companyName: "acme s.a.s.", contactName: "Laura", email: "otra@acme.co", ownerId: v1.id });
    await assert.rejects(convertLead(ctx, lead2.id, { createCustomer: true }), /Ya existe el cliente «Acme S.A.S.»/);
    await convertLead(ctx, lead2.id, { customerId: acme.id, amount: 2000000 });
    assert.equal((await ctx.db.opportunity.findUniqueOrThrow({ where: { id: lead2.id } })).customerId, acme.id);
    await assert.rejects(convertLead(ctxB, lead.id, { createCustomer: true }), /No (Opportunity )?.*found|not found|No se encontr/i);
    // Doble clic: dos conversiones a la vez crean un solo cliente
    const results = await Promise.allSettled([convertLead(ctx, lead.id, { createCustomer: true, amount: 5000000 }), convertLead(ctx, lead.id, { createCustomer: true, amount: 5000000 })]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "solo una conversión gana");
    assert.equal(await ctx.db.customer.count({ where: { name: "Gamma Industrial" } }), 1, "un solo cliente creado");
    const gamma = await ctx.db.customer.findFirstOrThrow({ where: { name: "Gamma Industrial" }, include: { contacts: true } });
    assert.equal(gamma.ownerId, v1.id); assert.equal(gamma.contacts.length, 1); assert.equal(gamma.contacts[0].name, "Pedro Ruiz");
    const conv = await ctx.db.opportunity.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(conv.kind, "OPPORTUNITY"); assert.equal(conv.customerId, gamma.id); assert.equal(Number(conv.amount), 5000000);
    await assert.rejects(convertLead(ctx, lead.id, { createCustomer: true }), /Ya es una oportunidad/);
    console.log("5. Conversión: bloquea cliente repetido, enlaza existente, doble clic crea un solo cliente con su contacto: ok");

    // ── 6. Oportunidades: valor, probabilidad, responsable, perder con motivo, ganar ──
    await assert.rejects(updateOpportunity(ctx, lead.id, { ownerId: otro.id }), /persona activa/);
    await assert.rejects(updateOpportunity(ctx, lead.id, { probability: 140 }), /0 a 100/);
    await updateOpportunity(ctx, lead.id, { probability: 60, ownerId: v2.id });
    await assert.rejects(markLost(ctx, lead.id, "  "), /motivo/);
    await markLost(ctx, lead.id, "Precio muy alto", "Compró a la competencia");
    await assert.rejects(markWon(ctx, lead.id), /reactívala/);
    await reopen(ctx, lead.id);
    const reopened = await ctx.db.opportunity.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(reopened.lostReason, ""); assert.equal(reopened.status, "new");
    await markWon(ctx, lead.id);
    assert.equal((await ctx.db.opportunity.findUniqueOrThrow({ where: { id: lead.id } })).status, "won");
    console.log("6. Responsable ajeno y probabilidad inválida rechazados; perder pide motivo; reactivar limpia; ganar: ok");

    // ── 7. Actividades: asignar a otra persona la avisa; completar ──
    const t = await createTask({ ...ctx, actorId: v1.id }, { title: "Llamar a Laura", description: "Llamada", assigneeId: v2.id, dueDate: "2020-01-01", sourceType: "opportunity", sourceId: lead2.id });
    assert.equal(await ctx.db.notification.count({ where: { userId: v2.id, link: `/tasks?tarea=${t.id}` } }), 1, "aviso a quien recibe la actividad");
    await assert.rejects(createTask(ctx, { title: "A otra empresa", assigneeId: otro.id, sourceType: "opportunity", sourceId: lead2.id }), /responsable activo/);
    const v2Ctx = { ...ctx, actorId: v2.id, user: { id: v2.id }, role: { key: "SALES" }, can: () => false } as unknown as OrgContext;
    assert.equal(await ctx.db.task.count({ where: { sourceType: "opportunity", status: "OPEN", dueDate: { lt: new Date() } } }), 1, "vencida");
    await setTaskDone(v2Ctx, t.id, true);
    assert.equal((await ctx.db.task.findUniqueOrThrow({ where: { id: t.id } })).status, "DONE");
    console.log("7. Actividad asignada a otra persona con aviso, vencida, responsable ajeno rechazado y completada: ok");

    // ── 8. Archivar con documentos abiertos ──
    assert.deepEqual(await customerOpenDocs(ctx, acme.id), { quotes: 0, orders: 0, invoices: 2, opportunities: 1 });
    await assert.rejects(setCustomerArchived(ctx, acme.id, true), /No se puede archivar: tiene 2 facturas por cobrar, 1 oportunidad abierta/);
    await ctx.db.invoice.updateMany({ where: { customerId: acme.id, type: "OUT_INVOICE" }, data: { balance: 0, status: "paid" } });
    void inv1;
    await markLost(ctx, lead2.id, "No era el momento");
    const arch = await setCustomerArchived(ctx, acme.id, true);
    assert.equal(arch.status, "ARCHIVED");
    await assert.rejects(setCustomerArchived(ctxB, acme.id, true), /Cliente no encontrado/);
    assert.equal((await setCustomerArchived(ctx, acme.id, false)).status, "ACTIVE");
    console.log("8. Archivar bloqueado con facturas y oportunidades abiertas; archiva al cerrarlas y se restaura: ok");

    // ── 9. Vendedor limitado a lo suyo (scope:own:sales) ──
    const scoped = (u: { id: string }) => ({ ...ctx, actorId: u.id, user: { id: u.id }, restricted: (k: string) => k === "scope:own:sales" }) as unknown as OrgContext;
    const S1 = scoped(v1), S2 = scoped(v2);
    const free = { ...ctx, user: { id: admin.id }, restricted: () => false } as unknown as OrgContext;
    const ownOpp = await createLead(ctx, { title: "De la vendedora uno", contactName: "Ana", ownerId: v1.id });
    await assert.rejects(visibleOpportunity(S2, ownOpp.id), /no encontrada/);
    assert.equal((await visibleOpportunity(S1, ownOpp.id)).id, ownOpp.id);
    assert.equal((await visibleOpportunity(free, ownOpp.id)).id, ownOpp.id);
    assert.deepEqual(opportunityScope(S1), { ownerId: v1.id }); assert.deepEqual(opportunityScope(free), {});
    // Clientes: los suyos y los sin responsable
    await assert.rejects(visibleCustomer(S2, gamma.id), /no encontrado/);
    assert.equal((await visibleCustomer(S1, gamma.id)).id, gamma.id);
    assert.equal((await visibleCustomer(S2, beta.id)).id, beta.id, "sin responsable: visible");
    assert.equal(canSeeCustomer(S2, { ownerId: v1.id }), false);
    const seen = await ctx.db.customer.findMany({ where: customerScope(S2), select: { id: true } });
    assert.ok(!seen.some((c) => c.id === gamma.id) && seen.some((c) => c.id === beta.id));
    const seenOpps = await ctx.db.opportunity.findMany({ where: opportunityScope(S2), select: { ownerId: true } });
    assert.ok(seenOpps.length > 0 && seenOpps.every((x) => x.ownerId === v2.id));
    assert.throws(() => checkOwnAssignment(S1, v2.id), /a tu nombre/);
    assert.doesNotThrow(() => checkOwnAssignment(S1, v1.id));
    assert.doesNotThrow(() => checkOwnAssignment(S1, null, true));
    assert.throws(() => checkOwnAssignment(S1, null), /a tu nombre/);
    assert.doesNotThrow(() => checkOwnAssignment(free, v2.id));
    console.log("9. Vendedor limitado: solo sus oportunidades, sus clientes y los sin responsable; no reasigna a otros: ok");

    console.log("✔ CRM y Clientes a fondo OK");
  } finally {
    await cleanup();
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
