import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import {
  addMessage, autoAssignee, createTicket, customerReply, fillCanned, firstResponseFailed, helpdeskSettings, rateTicket, saveCanned, saveHelpdeskSettings,
  saveTeam, slaFailed, submitPublicTicket, updateTicket,
} from "@/lib/apps/helpdesk";
import { helpdeskReport } from "@/lib/apps/helpdesk-reports";

/** Soporte: tiempos de primera respuesta y resolución, asignación automática, categorías, etiquetas, respuestas rápidas, portal, calificación, reportes y aislamiento. */
const SLUGS = ["test-help-a", "test-help-b"];
const EMAILS = ["a1@test-help.co", "a2@test-help.co", "a3@test-help.co"];
const HOUR = 3_600_000;

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const w = { where: { organizationId: { in: ids } } };
    for (const m of ["helpdeskMessage", "helpdeskTicket", "helpdeskTeam", "helpdeskCanned", "helpdeskSettings", "customer", "activity", "notification", "domainEvent", "auditLog", "organizationModule", "membership", "role", "sequence"] as const) {
      await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany(w);
    }
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test Soporte", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra", status: "ACTIVE" } });
  await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: "helpdesk", enabled: true } });
  const role = await prisma.role.create({ data: { organizationId: o.id, key: "ADMIN", name: "Admin", permissions: ["*"] } });
  const [a1, a2, a3] = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: `Agente ${i + 1}`, passwordHash: "x" } })));
  for (const u of [a1, a2, a3]) await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: role.id } });
  const ctx: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: a1.id };
  const ctxB: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };

  // ── Equipo: validaciones de tiempos y asignación ──
  const base = { name: "Garantías", sla: { 0: 72, 1: 48, 2: 24, 3: 8 }, publicForm: true };
  await assert.rejects(() => saveTeam(ctx, { ...base, firstResponse: { 0: 24, 1: 8, 2: 4, 3: 10 } }), /no superar el tiempo de resolución/);
  await assert.rejects(() => saveTeam(ctx, { ...base, assignMode: "round_robin", memberIds: [] }), /agentes/);
  const team = await saveTeam(ctx, { ...base, firstResponse: { 0: 24, 1: 8, 2: 2, 3: 1 }, assignMode: "round_robin", memberIds: [a2.id, a3.id, "no-existe"] });
  assert.deepEqual(team.memberIds, [a2.id, a3.id], "solo agentes activos");
  console.log("1. equipo y validaciones: ok");

  // ── Asignación en turno y fechas límite ──
  const t1 = await createTicket(ctx, { teamId: team.id, subject: "Equipo no enciende", priority: 2, contactEmail: "Cliente@Uno.co", contactPhone: "3105551234", category: "Garantía", tags: ["Falla", "falla", " urgente "] });
  const t2 = await createTicket(ctx, { teamId: team.id, subject: "Ruido extraño", priority: 1 });
  const t3 = await createTicket(ctx, { teamId: team.id, subject: "Manual", priority: 0 });
  assert.deepEqual([t1.assigneeId, t2.assigneeId, t3.assigneeId], [a2.id, a3.id, a2.id], "reparto en turno");
  assert.equal(t1.firstResponseDeadline!.getTime() - t1.createdAt.getTime(), 2 * HOUR, "primera respuesta alta = 2 h");
  assert.equal(t1.slaDeadline!.getTime() - t1.createdAt.getTime(), 24 * HOUR);
  assert.deepEqual(t1.tags, ["falla", "urgente"], "etiquetas normalizadas");
  assert.equal(t1.category, "Garantía");
  const manual = await createTicket(ctx, { teamId: team.id, subject: "Asignado a mano", assigneeId: a1.id });
  assert.equal(manual.assigneeId, a1.id, "el responsable elegido manda sobre la asignación automática");
  console.log("2. asignación en turno, fechas límite, etiquetas: ok");

  // ── Asignación balanceada ──
  await saveTeam(ctx, { ...base, id: team.id, firstResponse: { 0: 24, 1: 8, 2: 2, 3: 1 }, assignMode: "balanced", memberIds: [a2.id, a3.id] });
  const fresh = await ctx.db.helpdeskTeam.findUniqueOrThrow({ where: { id: team.id } });
  assert.equal(await autoAssignee(ctx, fresh), a3.id, "a3 tiene 1 abierto, a2 tiene 2");
  await updateTicket(ctx, t1.id, { stage: "solved" });
  await updateTicket(ctx, t3.id, { stage: "cancelled" });
  assert.equal(await autoAssignee(ctx, fresh), a2.id, "a2 queda con 0 abiertos");
  await updateTicket(ctx, t1.id, { stage: "in_progress" });
  console.log("3. asignación balanceada por carga: ok");

  // ── Primera respuesta: vencida y cumplida ──
  await ctx.db.helpdeskTicket.update({ where: { id: t2.id }, data: { createdAt: new Date(Date.now() - 10 * HOUR), firstResponseDeadline: new Date(Date.now() - 2 * HOUR) } });
  let tk = await ctx.db.helpdeskTicket.findUniqueOrThrow({ where: { id: t2.id } });
  assert.equal(firstResponseFailed(tk), true, "sin responder y vencido");
  await addMessage(ctx, t2.id, "Nota para el equipo", true, "Agente 1");
  tk = await ctx.db.helpdeskTicket.findUniqueOrThrow({ where: { id: t2.id } });
  assert.equal(tk.firstResponseAt, null, "una nota interna no cuenta como respuesta");
  await addMessage(ctx, t2.id, "Hola, ya lo revisamos", false, "Agente 1");
  tk = await ctx.db.helpdeskTicket.findUniqueOrThrow({ where: { id: t2.id } });
  assert.ok(tk.firstResponseAt);
  assert.equal(tk.stage, "in_progress");
  assert.equal(firstResponseFailed(tk), true, "respondida tarde sigue contando como incumplida");
  await addMessage(ctx, t1.id, "Respuesta rápida", false, "Agente 1");
  assert.equal(firstResponseFailed(await ctx.db.helpdeskTicket.findUniqueOrThrow({ where: { id: t1.id } })), false);
  // Cambiar prioridad recalcula ambas fechas
  await updateTicket(ctx, t1.id, { priority: 3, category: "Reclamo", tags: ["vip"] });
  tk = await ctx.db.helpdeskTicket.findUniqueOrThrow({ where: { id: t1.id } });
  assert.equal(tk.firstResponseDeadline!.getTime() - tk.createdAt.getTime(), 1 * HOUR);
  // t1 se reabrió en el paso 3: el SLA se cuenta desde la reapertura
  assert.ok(tk.reopenedAt);
  assert.equal(tk.slaDeadline!.getTime() - tk.reopenedAt!.getTime(), 8 * HOUR);
  assert.equal(tk.category, "Reclamo");
  assert.deepEqual(tk.tags, ["vip"]);
  assert.equal(slaFailed(tk), false);
  console.log("4. primera respuesta (notas no cuentan, tarde = incumplida), recálculo por prioridad: ok");

  // ── Respuestas rápidas y configuración ──
  await assert.rejects(() => saveCanned(ctx, { name: "", body: "x" }), /nombre/);
  const c = await saveCanned(ctx, { name: "Pedir fotos", body: "Hola {cliente}, sobre {ticket} ({asunto}) envíanos fotos. {agente} · {enlace} {otra}" });
  assert.equal(fillCanned(c.body, { cliente: "Ana", ticket: "TK-1", asunto: "Falla", agente: "Luis", enlace: "https://x/t" }), "Hola Ana, sobre TK-1 (Falla) envíanos fotos. Luis · https://x/t {otra}");
  assert.equal((await helpdeskSettings(ctx)).askRating, true, "por defecto pide calificación");
  await saveHelpdeskSettings(ctx, { categories: ["Garantía", " Garantía", "", "Instalación"], askRating: false });
  assert.deepEqual((await helpdeskSettings(ctx)).categories, ["Garantía", "Instalación"]);
  console.log("5. respuestas rápidas con variables y configuración: ok");

  // ── Portal: ticket web con asignación, calificación según configuración ──
  await ctx.db.customer.create({ data: { organizationId: o.id, name: "Cliente Web", email: "web@cliente.co" } });
  const pub = await submitPublicTicket(SLUGS[0], { teamId: team.id, name: "Cliente Web", email: "WEB@cliente.co", subject: "Consulta", description: "Necesito ayuda" });
  const web = await prisma.helpdeskTicket.findUniqueOrThrow({ where: { accessToken: pub.token } });
  // El correo del formulario no está verificado: queda como sugerencia, no se vincula solo
  assert.equal(web.customerId, null, "no se enlaza solo por correo");
  assert.ok(web.suggestedCustomerId, "queda el cliente sugerido para confirmar");
  assert.ok(web.assigneeId && [a2.id, a3.id].includes(web.assigneeId), "el ticket web también se asigna solo");
  assert.ok(web.firstResponseDeadline);
  await customerReply(pub.token, "¿Alguna novedad?");
  await updateTicket(ctx, web.id, { stage: "solved" });
  await assert.rejects(() => rateTicket(pub.token, 5, "Bien"), /no está habilitada/);
  await saveHelpdeskSettings(ctx, { categories: ["Garantía"], askRating: true });
  await rateTicket(pub.token, 4, "Bien");
  console.log("6. portal: cliente sugerido, asignación, calificación según configuración: ok");

  // ── Reportes ──
  const r = await helpdeskReport(ctx, { from: new Date(Date.now() - 2 * 24 * HOUR), to: new Date(Date.now() + HOUR) });
  assert.equal(r.created, 5);
  assert.equal(r.solved, 1);
  assert.equal(r.rating, 4);
  assert.equal(r.unanswered, 3, "t3, manual y web sin respuesta de agente");
  assert.ok(r.byCategory.some((x) => x.label === "Reclamo"));
  assert.ok(r.byAgent.length >= 2);
  assert.equal(r.aging.reduce((s, a) => s + a.value, 0), r.open);
  const rTeam = await helpdeskReport(ctx, { from: new Date(Date.now() - 2 * 24 * HOUR), to: new Date(Date.now() + HOUR), teamId: "otro" });
  assert.equal(rTeam.created, 0, "filtro por equipo");
  console.log("7. reportes: ok");

  // ── Aislamiento ──
  assert.equal(await ctxB.db.helpdeskTicket.count(), 0);
  assert.equal(await ctxB.db.helpdeskCanned.count(), 0);
  await assert.rejects(() => updateTicket(ctxB, t1.id, { stage: "solved" }));
  console.log("8. aislamiento entre empresas: ok");

  await cleanup();
  await prisma.$disconnect();
  console.log("\nSoporte: todas las pruebas pasaron ✔");
}

main().catch(async (e) => { console.error(e); await cleanup().catch(() => {}); await prisma.$disconnect(); process.exit(1); });
