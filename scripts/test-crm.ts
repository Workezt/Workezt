import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { applyStatus } from "@/lib/core/workflow";
import { createWorkflow } from "@/lib/templates/apply";
import { INDUSTRY_TEMPLATES } from "@/lib/templates/industries";
import { createQuote } from "@/lib/apps/sales";
import {
  convertLead, createLead, crmConfig, crmStats, findDuplicates, markLost, markWon, nextAssignee, probabilityOf, reopen, saveCrmConfig, updateOpportunity, weightedOf,
} from "@/lib/apps/crm-pipeline";

/** CRM: prospectos, conversión, duplicados, probabilidad, ganar/perder con motivo, asignación en turno, cotización → ganada, pronóstico y aislamiento. */
const SLUGS = ["test-crm-a", "test-crm-b"];
const EMAILS = ["v1@test-crm.co", "v2@test-crm.co"];
async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const w = { where: { organizationId: { in: ids } } };
    await prisma.quoteLine.deleteMany({ where: { quote: { organizationId: { in: ids } } } });
    await prisma.workflowTransition.deleteMany({ where: { workflow: { organizationId: { in: ids } } } });
    await prisma.workflowState.deleteMany({ where: { workflow: { organizationId: { in: ids } } } });
    for (const m of ["quote", "task", "opportunity", "contact", "customer", "crmConfig", "workflow", "activity", "notification", "domainEvent", "auditLog", "membership", "role", "sequence"] as const) {
      await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany(w);
    }
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test CRM", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra", status: "ACTIVE" } });
  const role = await prisma.role.create({ data: { organizationId: o.id, key: "ADMIN", name: "Admin", permissions: ["*"] } });
  const v1 = await prisma.user.create({ data: { email: EMAILS[0], name: "Vendedora Uno", passwordHash: "x" } });
  const v2 = await prisma.user.create({ data: { email: EMAILS[1], name: "Vendedor Dos", passwordHash: "x" } });
  for (const u of [v1, v2]) await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
  const ctx: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: v1.id };
  const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };
  const tpl = INDUSTRY_TEMPLATES[0];
  for (const key of ["opportunity", "quote"]) await createWorkflow(ctx, tpl.workflows.find((w) => w.entityType === key)!);
  await createWorkflow(ctxB, tpl.workflows.find((w) => w.entityType === "opportunity")!);

  // ── Configuración por defecto y validaciones ──
  const cfg0 = await crmConfig(ctx);
  assert.equal(cfg0.useLeads, true);
  assert.equal(cfg0.stageProbability.proposal, 50);
  await assert.rejects(() => saveCrmConfig(ctx, { stageProbability: { new: 120 } }), /0 a 100/);
  await assert.rejects(() => saveCrmConfig(ctx, { lostReasons: ["  "] }), /al menos un motivo/);
  console.log("1. configuración por defecto y validaciones: ok");

  // ── Prospecto y validaciones ──
  await assert.rejects(() => createLead(ctx, { title: "x" }), /título/);
  await assert.rejects(() => createLead(ctx, { title: "Sin datos" }), /al menos un nombre/);
  await assert.rejects(() => createLead(ctx, { title: "Correo malo", email: "nope" }), /Correo inválido/);
  const lead = await createLead(ctx, { title: "Tanques planta Cali", companyName: "Aguas del Valle", contactName: "Laura Ríos", email: "Laura@AguasValle.co", phone: "+57 310 555 1234", source: "Feria", amount: 12_000_000, tags: ["industrial", "Industrial"] });
  assert.equal(lead.kind, "LEAD");
  assert.equal(lead.email, "laura@aguasvalle.co", "correo normalizado");
  assert.deepEqual(lead.tags, ["industrial"], "etiquetas sin duplicar");
  assert.equal(lead.ownerId, v1.id, "sin asignación automática queda de quien lo crea");
  const dup = await findDuplicates(ctx, { phone: "3105551234" });
  assert.equal(dup.opportunities[0]?.id, lead.id, "detecta duplicado por teléfono");
  assert.equal((await findDuplicates(ctx, { email: "laura@aguasvalle.co", excludeId: lead.id })).opportunities.length, 0);
  assert.equal((await findDuplicates(ctxB, { email: "laura@aguasvalle.co" })).opportunities.length, 0, "duplicados solo dentro de la empresa");
  console.log("2. prospectos: validaciones, normalización, duplicados aislados: ok");

  // ── Convertir: crea cliente con contacto ──
  const lead2 = await createLead(ctx, { title: "Riego finca", contactName: "Pedro Gómez", phone: "3001112233" });
  const conv = await convertLead(ctx, lead.id, { createCustomer: true, expectedClose: new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10) });
  assert.equal(conv.kind, "OPPORTUNITY");
  const cust = await ctx.db.customer.findUniqueOrThrow({ where: { id: conv.customerId! }, include: { contacts: true } });
  assert.equal(cust.name, "Aguas del Valle");
  assert.equal(cust.contacts[0]?.name, "Laura Ríos", "el contacto queda en el cliente");
  await assert.rejects(() => convertLead(ctx, lead.id, {}), /Ya es una oportunidad/);
  const conv2 = await convertLead(ctx, lead2.id, { createCustomer: false });
  assert.equal(conv2.customerId, null, "se puede convertir sin cliente");
  console.log("3. conversión: cliente + contacto creados, doble conversión bloqueada: ok");

  // ── Edición con historial y probabilidad ──
  const users = new Map([[v1.id, v1.name], [v2.id, v2.name]]);
  await updateOpportunity(ctx, conv.id, { amount: 15_000_000, ownerId: v2.id, priority: 2 }, { users });
  const tracks = await ctx.db.activity.findMany({ where: { entityType: "opportunity", entityId: conv.id, type: "TRACKING" } });
  assert.ok(tracks.some((t) => t.content.startsWith("Valor: $12.000.000 → $15.000.000")), "historial del valor");
  assert.ok(tracks.some((t) => t.content === "Responsable: Vendedora Uno → Vendedor Dos"), "historial del responsable con nombres");
  const before = tracks.length;
  await updateOpportunity(ctx, conv.id, { amount: 15_000_000 });
  assert.equal(await ctx.db.activity.count({ where: { entityType: "opportunity", entityId: conv.id, type: "TRACKING" } }), before, "sin cambios no hay historial");
  await assert.rejects(() => updateOpportunity(ctx, conv.id, { probability: 140 }), /0 a 100/);
  await assert.rejects(() => updateOpportunity(ctx, conv.id, { contactId: "otro" }), /no es de este cliente/);
  const cfg = await crmConfig(ctx);
  let opp = await ctx.db.opportunity.findUniqueOrThrow({ where: { id: conv.id } });
  assert.equal(probabilityOf(opp, cfg), 10, "etapa Nuevo = 10 %");
  assert.equal(weightedOf(opp, cfg), 1_500_000);
  await applyStatus(ctx, "opportunity", conv.id, "proposal", "prueba");
  opp = await ctx.db.opportunity.findUniqueOrThrow({ where: { id: conv.id } });
  assert.equal(probabilityOf(opp, cfg), 50);
  await updateOpportunity(ctx, conv.id, { probability: 80 });
  opp = await ctx.db.opportunity.findUniqueOrThrow({ where: { id: conv.id } });
  assert.equal(weightedOf(opp, cfg), 12_000_000, "probabilidad propia manda sobre la de la etapa");
  console.log("4. edición con historial legible, probabilidad por etapa y propia: ok");

  // ── Perder con motivo, reactivar, ganar ──
  await assert.rejects(() => markLost(ctx, conv.id, " "), /motivo/);
  opp = await markLost(ctx, conv.id, "Precio muy alto", "Le compró a otro por 10 % menos");
  assert.equal(opp.status, "lost");
  assert.ok(opp.lostAt, "fecha de pérdida");
  assert.equal(opp.lostReason, "Precio muy alto");
  assert.equal(probabilityOf(opp, cfg), 0);
  await assert.rejects(() => markWon(ctx, conv.id), /reactívala/);
  opp = await reopen(ctx, conv.id);
  assert.equal(opp.status, "new");
  assert.equal(opp.lostAt, null, "al reactivar se limpia la pérdida");
  assert.equal(opp.lostReason, "");
  opp = await markWon(ctx, conv.id);
  assert.equal(opp.status, "won");
  assert.ok(opp.wonAt);
  // Ganar un prospecto lo pasa a oportunidad
  const lead3 = await createLead(ctx, { title: "Venta directa", companyName: "Rápidos SAS" });
  assert.equal((await markWon(ctx, lead3.id)).kind, "OPPORTUNITY");
  // Descartar un prospecto
  const junk = await createLead(ctx, { title: "Spam", email: "spam@x.co" });
  assert.equal((await markLost(ctx, junk.id, "Duplicado")).status, "lost");
  console.log("5. perder con motivo, reactivar limpia, ganar (también desde prospecto), descartar: ok");

  // ── Asignación automática en turno ──
  await assert.rejects(() => saveCrmConfig(ctx, { autoAssign: true, assignUserIds: ["nadie"] }), /Elige quién/);
  await saveCrmConfig(ctx, { autoAssign: true, assignUserIds: [v1.id, v2.id] });
  const web: ExecContext = { ...ctx, actorId: null };
  const a = await createLead(web, { title: "Web 1", email: "a@a.co" });
  const b = await createLead(web, { title: "Web 2", email: "b@b.co" });
  const c = await createLead(web, { title: "Web 3", email: "c@c.co" });
  assert.deepEqual([a.ownerId, b.ownerId, c.ownerId], [v1.id, v2.id, v1.id], "reparto en turno");
  assert.equal((await createLead(web, { title: "Web 4", email: "d@d.co", ownerId: v1.id })).ownerId, v1.id, "si viene con responsable no rota");
  assert.equal(await nextAssignee(ctxB), null, "otra empresa sin asignación");
  await saveCrmConfig(ctx, { useLeads: false, autoAssign: false });
  assert.equal((await createLead(ctx, { title: "Directo", email: "e@e.co" })).kind, "OPPORTUNITY", "sin prospectos entra directo al pipeline");
  await saveCrmConfig(ctx, { useLeads: true });
  console.log("6. asignación automática en turno y modo sin prospectos: ok");

  // ── Cotización convertida en pedido → oportunidad ganada ──
  const deal = await createLead(ctx, { title: "Proyecto riego", customerId: cust.id, amount: 5_000_000 }, { asOpportunity: true });
  const q = await createQuote(ctx, { customerId: cust.id, lines: [{ kind: "PRODUCT", description: "Servicio", quantity: 1, unitPrice: 5_000_000, discountPct: 0, taxRate: 19 }] });
  await ctx.db.quote.update({ where: { id: q.id }, data: { opportunityId: deal.id } });
  await applyStatus(ctx, "quote", q.id, "converted", "prueba");
  const dealAfter = await ctx.db.opportunity.findUniqueOrThrow({ where: { id: deal.id } });
  assert.equal(dealAfter.status, "won", "la cotización convertida gana la oportunidad");
  await saveCrmConfig(ctx, { winOnOrder: false });
  const deal2 = await createLead(ctx, { title: "Proyecto 2", customerId: cust.id }, { asOpportunity: true });
  const q2 = await createQuote(ctx, { customerId: cust.id, lines: [{ kind: "PRODUCT", description: "S", quantity: 1, unitPrice: 1000, discountPct: 0, taxRate: 19 }] });
  await ctx.db.quote.update({ where: { id: q2.id }, data: { opportunityId: deal2.id } });
  await applyStatus(ctx, "quote", q2.id, "converted", "prueba");
  assert.equal((await ctx.db.opportunity.findUniqueOrThrow({ where: { id: deal2.id } })).status, "new", "desactivado: no la gana");
  console.log("7. cotización → pedido gana la oportunidad (configurable): ok");

  // ── Estadísticas y pronóstico ──
  const all = await ctx.db.opportunity.findMany();
  const st = crmStats(all, await crmConfig(ctx));
  assert.equal(st.won, 3, "ganadas: Aguas del Valle, Rápidos, Proyecto riego");
  assert.equal(st.lost, 0, "un prospecto descartado no cuenta en la tasa de cierre");
  assert.equal(st.winRate, 100);
  assert.equal(st.lostReasons[0]?.reason, "Duplicado", "pero su motivo sí aparece en el análisis");
  assert.equal(st.wonAmount, 15_000_000 + 0 + 5_000_000);
  assert.ok(st.forecast.some((m) => m.key === "none"), "columna sin fecha");
  assert.ok(st.bySource.find((x) => x.source === "Feria")?.won === 1);
  const ownerRow = st.byOwner.find((r) => r.owner === v2.id);
  assert.equal(ownerRow?.won, 1);
  console.log("8. estadísticas: ganado, tasa, orígenes, por vendedor y pronóstico: ok");

  // ── Aislamiento ──
  assert.equal(await ctxB.db.opportunity.count(), 0);
  assert.equal(await ctxB.db.crmConfig.count(), 0);
  await assert.rejects(() => convertLead(ctxB, lead2.id, {}), /./);
  await assert.rejects(() => markWon(ctxB, deal2.id), /./);
  console.log("9. aislamiento entre empresas: ok");
}

main().then(() => cleanup()).then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await cleanup().catch(() => undefined); await prisma.$disconnect(); process.exit(1); });
