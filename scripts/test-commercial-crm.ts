import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb, type TenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { createWorkflow } from "@/lib/templates/apply";
import { INDUSTRY_TEMPLATES } from "@/lib/templates/industries";
import { nitDv } from "@/lib/apps/tax/nit";
import { createTask, setTaskDone } from "@/lib/apps/tasks";
import { addDays, localKey } from "@/lib/apps/commercial-calendar";
import { canTouchRecord, createCustomer, customerTags, updateCustomer } from "@/lib/apps/crm";
import {
  convertLead, createLead, crmConfig, crmStats, findDuplicates, markLost, markWon, moveStage, nextAssignee, probabilityOf, saveCrmConfig, updateOpportunity,
} from "@/lib/apps/crm-pipeline";
import {
  checkFormToken, consentText, convertLead as convertWebLead, formToken, publicForm, RATE, saveWebsiteConfig, submitLead, websiteConfig, type SubmitMeta,
} from "@/lib/apps/website";
import { nextActivities, orgDay, pipelineTotals, pipelineWhere } from "../app/(app)/crm/_ui/data";

/**
 * Comercial · CRM y formulario web: búsqueda del pipeline, días de Bogotá, conversión real, probabilidad manual,
 * asignación en turno, alcance del vendedor, conversión web atómica, repetidos por NIT con bloqueo, tablero,
 * ganar/perder atómicos, totales sin tope, marca de tiempo firmada, ráfagas en espera y autorización de datos.
 */
const SLUGS = ["test-commercial-crm", "test-commercial-crm-b"];
const MAILS = ["jefe@test-commercial-crm.local", "v1@test-commercial-crm.local", "v2@test-commercial-crm.local", "v3@test-commercial-crm.local"];
let count = 0;
const ok = (m: string) => { count++; console.log(`✔ ${m}`); };
const fails = (p: Promise<unknown>, re: RegExp, why?: string) => assert.rejects(p, (e: Error) => { assert.match(e.message + JSON.stringify((e as { errors?: object }).errors ?? {}), re, why); return true; });

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const w = { where: { organizationId: { in: ids } } };
    await prisma.workflowTransition.deleteMany({ where: { workflow: { organizationId: { in: ids } } } });
    await prisma.workflowState.deleteMany({ where: { workflow: { organizationId: { in: ids } } } });
    for (const m of ["webLead", "task", "approval", "opportunity", "contact", "customer", "crmConfig", "workflow", "activity", "notification", "domainEvent", "auditLog", "customFieldDefinition", "membership", "organizationModule", "role"] as const) {
      await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany(w);
    }
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: MAILS } } });
}

async function main() {
  await cleanup();
  try {
    const org = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Comercial de prueba", status: "ACTIVE", timezone: "America/Bogota" } });
    const orgB = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra empresa", status: "ACTIVE" } });
    const [boss, v1, v2, v3] = await Promise.all(MAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Jefe", "Vendedora Uno", "Vendedor Dos", "Vendedora Tres"][i], passwordHash: "x" } })));
    const role = await prisma.role.create({ data: { organizationId: org.id, key: "OWNER", name: "Propietario", permissions: ["*"] } });
    const sellerRole = await prisma.role.create({ data: { organizationId: org.id, key: "SELLER", name: "Vendedor", permissions: ["crm.*", "tasks.*", "scope:own:sales"] } });
    await prisma.membership.create({ data: { organizationId: org.id, userId: boss.id, roleId: role.id } });
    for (const u of [v1, v2, v3]) await prisma.membership.create({ data: { organizationId: org.id, userId: u.id, roleId: sellerRole.id } });
    const db = tenantDb(org.id);
    const base: ExecContext = { orgId: org.id, db, actorId: boss.id };
    const as = (id: string, restricted: boolean) => ({
      ...base, actorId: id, user: { id, name: "x", email: "x", isPlatformAdmin: false }, role: { id: "r", key: restricted ? "SELLER" : "OWNER", name: "r" },
      org: { id: org.id, slug: org.slug, name: org.name, currency: "COP", settings: {}, branding: {} },
      can: () => true, hasModule: () => true, restricted: (k: string) => restricted && k === "scope:own:sales",
    }) as unknown as OrgContext;
    const BOSS = as(boss.id, false), V1 = as(v1.id, true);
    const tpl = INDUSTRY_TEMPLATES[0];
    await createWorkflow(base, tpl.workflows.find((w) => w.entityType === "opportunity")!);

    // ── 1. Búsqueda del pipeline: el OR de la búsqueda y el de «cerradas recientes» ya no se pisan ──
    const tanques = await createLead(BOSS, { title: "200 tanques Cali", companyName: "Aguas SAS", amount: 1000 }, { asOpportunity: true });
    await createLead(BOSS, { title: "Bolsas para lácteos", companyName: "Lácteos SAS", amount: 500 }, { asOpportunity: true });
    const old = await createLead(BOSS, { title: "Tanques viejos", companyName: "Vieja SAS", amount: 300 }, { asOpportunity: true });
    await db.opportunity.update({ where: { id: old.id }, data: { status: "lost", lostAt: new Date(Date.now() - 90 * 86_400_000) } });
    const found = await db.opportunity.findMany({ where: pipelineWhere(BOSS, { q: "tanques", now: Date.now() }) });
    assert.deepEqual(found.map((o) => o.id), [tanques.id], "la búsqueda filtra y la cerrada antigua sigue oculta");
    assert.equal((await db.opportunity.findMany({ where: pipelineWhere(BOSS, { q: "tanques", closed: true, now: Date.now() }) })).length, 2);
    ok("Pipeline: la búsqueda filtra de verdad y se combina con el filtro de cerradas");

    // ── 2. «Hoy» por el calendario de Bogotá, no del servidor ──
    const at8pm = Date.parse("2026-12-21T01:00:00Z"); // 20:00 del 20 de diciembre en Bogotá
    assert.equal((await orgDay(base, at8pm)).key, "2026-12-20");
    assert.equal((await orgDay(base, at8pm)).start.toISOString(), "2026-12-20T00:00:00.000Z");
    const today = localKey(Date.now(), "America/Bogota");
    const tk = await createTask(BOSS, { title: "Llamar", dueDate: today });
    await db.task.update({ where: { id: tk.id }, data: { sourceType: "opportunity", sourceId: tanques.id } });
    const tk2 = await createTask(BOSS, { title: "Visitar", dueDate: addDays(today, 1) });
    await db.task.update({ where: { id: tk2.id }, data: { sourceType: "opportunity", sourceId: old.id } });
    const next = await nextActivities(BOSS, [tanques.id, old.id]);
    assert.equal(next.get(tanques.id)?.when, "Hoy");
    assert.equal(next.get(old.id)?.when, "Mañana");
    assert.equal(next.get(tanques.id)?.late, false);
    ok("Actividades: hoy/mañana/vencidas se cuentan por días de Bogotá (después de las 7 p. m. no se corre el día)");

    // ── 3. Tasa de conversión: solo cuenta lo que pasó por prospecto ──
    const lead = await createLead(BOSS, { title: "Prospecto que se convierte", contactName: "Laura" });
    await db.opportunity.update({ where: { id: lead.id }, data: { createdAt: new Date(Date.now() - 3 * 86_400_000) } });
    await convertLead(BOSS, lead.id, {});
    const st = crmStats(await db.opportunity.findMany(), await crmConfig(base));
    assert.equal(st.conversion, 100, "1 prospecto, 1 convertido; las 3 oportunidades directas no cuentan");
    ok("crmStats: las oportunidades directas no cuentan como prospectos convertidos");

    // ── 4. Probabilidad manual: vale para la etapa en la que se escribió ──
    await updateOpportunity(BOSS, tanques.id, { probability: 80 });
    const cfg = await crmConfig(base);
    assert.equal(probabilityOf((await db.opportunity.findUniqueOrThrow({ where: { id: tanques.id } })), cfg), 80);
    assert.deepEqual(await moveStage(BOSS, tanques.id, "qualified"), {});
    const moved = await db.opportunity.findUniqueOrThrow({ where: { id: tanques.id } });
    assert.equal(moved.probability, null);
    assert.equal(probabilityOf(moved, cfg), 25, "vuelve a la de la etapa Calificado");
    ok("Probabilidad manual: se borra al cambiar de etapa y vuelve a la de la etapa");

    // ── 9. Tablero: soltar una cerrada en una etapa a la que no llega da un error claro (y no la reactiva a medias) ──
    await markWon(BOSS, tanques.id);
    const bad = await moveStage(BOSS, tanques.id, "negotiation");
    assert.match(bad.error ?? "", /no se puede pasar directo a «Negociación»/);
    assert.equal((await db.opportunity.findUniqueOrThrow({ where: { id: tanques.id } })).status, "won", "sigue ganada");
    assert.deepEqual(await moveStage(BOSS, tanques.id, "qualified"), {});
    assert.equal((await db.opportunity.findUniqueOrThrow({ where: { id: tanques.id } })).status, "qualified");
    ok("Tablero: cerrada → etapa inalcanzable avisa sin moverla; a una alcanzable se reactiva y avanza");

    // ── 10. Ganar/perder: motivo y etapa en un solo paso; dos clics cruzados no dejan mezcla ──
    const race = await createLead(BOSS, { title: "Carrera", companyName: "C1" }, { asOpportunity: true });
    const r10 = await Promise.allSettled([markLost(BOSS, race.id, "Precio muy alto", "caro"), markWon(BOSS, race.id)]);
    assert.ok(r10.some((r) => r.status === "fulfilled"));
    const after = await db.opportunity.findUniqueOrThrow({ where: { id: race.id } });
    if (after.status === "won") assert.equal(after.lostReason, "", "ganada sin motivo de pérdida");
    else { assert.equal(after.status, "lost"); assert.equal(after.lostReason, "Precio muy alto"); assert.ok(after.lostAt); }
    const lost2 = await createLead(BOSS, { title: "Perdida", companyName: "P1" }, { asOpportunity: true });
    await markLost(BOSS, lost2.id, "Sin presupuesto");
    const l2 = await db.opportunity.findUniqueOrThrow({ where: { id: lost2.id } });
    assert.equal(l2.status, "lost"); assert.equal(l2.lostReason, "Sin presupuesto");
    assert.equal(await db.activity.count({ where: { entityId: lost2.id, content: { contains: "Perdida · Motivo: Sin presupuesto" } } }), 1);
    ok("Ganar/perder: el motivo y el cambio de etapa quedan juntos; en una carrera gana uno solo y coherente");

    // ── 11. Asignación en turno: atómica y saltando a quien ya no está activo ──
    await saveCrmConfig(base, { autoAssign: true, assignUserIds: [v1.id, v2.id, v3.id] });
    const picks = await Promise.all(Array.from({ length: 6 }, () => nextAssignee(base)));
    for (const u of [v1.id, v2.id, v3.id]) assert.equal(picks.filter((p) => p === u).length, 2, "reparto parejo aunque lleguen a la vez");
    await db.membership.updateMany({ where: { userId: v3.id }, data: { status: "INACTIVE" } });
    const picks2 = await Promise.all(Array.from({ length: 4 }, () => nextAssignee(base)));
    assert.ok(!picks2.includes(v3.id), "no le asigna a quien está inactivo");
    assert.equal(picks2.filter((p) => p === v1.id).length, 2);
    ok("Asignación en turno: reparto parejo con pedidos simultáneos y salta a los inactivos");

    // ── 12. Marcar hecha dos veces no vuelve a escribir en el historial ──
    assert.equal(await setTaskDone(BOSS, tk.id, true), true);
    assert.equal(await setTaskDone(BOSS, tk.id, true), false);
    ok("Actividad hecha: el segundo clic no cambia nada (no se registra dos veces)");

    // ── 6. Vendedor limitado: no escribe en lo de otro; etiquetas solo de sus clientes ──
    const c1 = await createCustomer(base, { name: "Cliente de Uno", ownerId: v1.id, tags: "Mayorista" });
    const c2 = await createCustomer(base, { name: "Cliente de Dos", ownerId: v2.id, tags: "Secreto" });
    const o2 = await createLead(BOSS, { title: "De Dos", companyName: "D2", ownerId: v2.id }, { asOpportunity: true });
    assert.equal(canTouchRecord(V1, "opportunity", { ownerId: o2.ownerId }), false);
    assert.equal(canTouchRecord(V1, "customer", { ownerId: c2.ownerId }), false);
    assert.equal(canTouchRecord(V1, "customer", { ownerId: c1.ownerId }), true);
    assert.equal(canTouchRecord(V1, "customer", { ownerId: null }), true, "sin responsable: lo puede tocar");
    assert.equal(canTouchRecord(BOSS, "opportunity", { ownerId: o2.ownerId }), true);
    assert.deepEqual((await customerTags(V1)).map((t) => t.tag), ["Mayorista"]);
    assert.deepEqual((await customerTags(BOSS)).map((t) => t.tag).sort(), ["Mayorista", "Secreto"]);
    ok("Vendedor limitado: notas, adjuntos y actividades solo en lo suyo; etiquetas solo de sus clientes");

    // ── 8. Repetidos al convertir: por NIT, sin revelar clientes ajenos, y sin duplicar con conversiones a la vez ──
    const nit = "800123456", dv = nitDv(nit);
    await updateCustomer(base, c2.id, { name: "Cliente de Dos", taxId: `${nit}-${dv}`, ownerId: v2.id });
    const dupLead = await createLead(V1, { title: "Mismo NIT", companyName: "Otro nombre SAS", taxId: nit, ownerId: v1.id });
    assert.equal((await findDuplicates(base, { taxId: `${nit}${dv}` })).customers.map((c) => c.id).join(), c2.id, "NIT con el DV pegado = mismo NIT");
    assert.equal((await findDuplicates(base, { taxId: nit, ownerId: v1.id })).customers.length, 0, "el vendedor limitado no ve el de otro");
    await fails(convertLead(V1, dupLead.id, { createCustomer: true }), /asignado a otro vendedor; pide a tu jefe/);
    await assert.rejects(convertLead(V1, dupLead.id, { createCustomer: true }), (e: Error) => !/Cliente de Dos/.test(e.message + JSON.stringify((e as { errors?: object }).errors)));
    await fails(convertLead(BOSS, dupLead.id, { createCustomer: true }), /Ya existe el cliente «Cliente de Dos»/);
    const nit2 = "811222333";
    const la = await createLead(BOSS, { title: "Gemelo A", companyName: "Gemelo Uno SAS", taxId: nit2 });
    const lb = await createLead(BOSS, { title: "Gemelo B", companyName: "Gemelo Dos SAS", taxId: `${nit2}-${nitDv(nit2)}` });
    const both = await Promise.allSettled([convertLead(BOSS, la.id, { createCustomer: true }), convertLead(BOSS, lb.id, { createCustomer: true })]);
    assert.equal(both.filter((r) => r.status === "fulfilled").length, 1, "una sola conversión crea el cliente");
    assert.equal((await db.customer.findMany({ where: { taxId: { startsWith: nit2 } } })).length, 1, "un solo cliente con ese NIT");
    const loser = both[0].status === "rejected" ? la : lb;
    assert.equal((await db.opportunity.findUniqueOrThrow({ where: { id: loser.id } })).kind, "LEAD", "la que perdió sigue como prospecto, sin cliente a medias");
    ok("Conversión: repetido por NIT (con o sin DV) detectado, ajeno sin revelar el nombre y bloqueo contra conversiones simultáneas");

    // ── Campos del prospecto y autorización de datos que pasan al cliente ──
    await fails(createLead(BOSS, { title: "NIT malo", contactName: "X", taxId: `${nit}-${(Number(dv) + 1) % 10}` }), /dígito de verificación/);
    await fails(createLead(BOSS, { title: "Calif mala", contactName: "X", qualification: "TEMPLADO" }), /Calificación inválida/);
    const rich = await createLead(BOSS, {
      title: "Prospecto completo", companyName: "Completa SAS", contactName: "Marta Ruiz", email: "marta@completa.co", phone: "3001112233", source: "Evento o feria",
      description: "Necesita 50 tanques", tags: ["Feria", "Tanques"], taxId: "900555444", city: "Medellín", campaign: "Expoempaque", productInterest: "Tanque 1000 L",
      qualification: "CALIENTE", dataConsent: true, dataConsentChannel: "ESCRITO",
    });
    assert.equal(rich.qualification, "CALIENTE"); assert.equal(rich.city, "Medellín"); assert.ok(rich.dataConsentAt);
    await convertLead(BOSS, rich.id, { createCustomer: true });
    const cust = await db.customer.findFirstOrThrow({ where: { name: "Completa SAS" }, include: { contacts: true } });
    assert.equal(cust.taxId, "900555444"); assert.equal(cust.city, "Medellín"); assert.equal(cust.source, "Evento o feria");
    assert.deepEqual(cust.tags, ["Feria", "Tanques"]); assert.equal(cust.notes, "Necesita 50 tanques");
    assert.equal(cust.dataConsent, true); assert.equal(cust.dataConsentChannel, "ESCRITO"); assert.equal(cust.dataConsentAt?.getTime(), rich.dataConsentAt?.getTime());
    assert.equal(cust.contacts[0]?.dataConsent, true, "el contacto también queda con la autorización");
    // En el formulario del cliente: marcarla guarda la fecha; quitarla la borra
    const plain = await createCustomer(base, { name: "Sin autorización" });
    assert.equal(plain.dataConsent, false);
    const marked = await updateCustomer(base, plain.id, { name: "Sin autorización", dataConsent: "on", dataConsentChannel: "VERBAL" });
    assert.equal(marked.dataConsent, true); assert.ok(marked.dataConsentAt);
    const unmarked = await updateCustomer(base, plain.id, { name: "Sin autorización", dataConsent: false });
    assert.equal(unmarked.dataConsentAt, null);
    ok("Prospecto: NIT, ciudad, campaña, producto, calificación y autorización; al convertir pasan al cliente y su contacto");

    // ── 13. Totales del pipeline sin el tope de 500 ──
    await db.opportunity.createMany({ data: Array.from({ length: 520 }, (_, i) => ({ organizationId: org.id, title: `Masiva ${i}`, amount: 100, status: "new", kind: "OPPORTUNITY", convertedAt: new Date() })) });
    const where = pipelineWhere(BOSS, { q: "Masiva", now: Date.now() });
    const totals = await pipelineTotals(base, where, cfg);
    assert.equal(totals.openCount, 520); assert.equal(totals.openAmount, 52_000); assert.equal(totals.openWeighted, 5_200);
    assert.equal(await db.opportunity.count({ where }), 520);
    ok("Pipeline: totales del encabezado con todas (520), no solo las 500 que se muestran");

    // ── Formulario web: política obligatoria, revisión manual por defecto ──
    await db.organizationModule.createMany({ data: [{ organizationId: org.id, moduleKey: "website" }, { organizationId: org.id, moduleKey: "crm" }] });
    assert.equal(websiteConfig({}).autoConvert, false, "formulario nuevo: revisión manual");
    assert.equal(websiteConfig({ website: { autoConvert: true } }).autoConvert, true, "uno existente conserva lo que tenía");
    await fails(saveWebsiteConfig(base, { enabled: true }), /política de tratamiento de datos/);
    await saveWebsiteConfig(base, { enabled: true, privacyUrl: "https://comercial.co/datos", privacyVersion: "v3" });
    assert.ok(await publicForm(SLUGS[0]));
    ok("Formulario web: no se activa sin política de datos; los nuevos quedan en revisión manual");

    // ── Marca de tiempo firmada: falsa, de otra empresa, instantánea o vencida ──
    let t = Date.now();
    const lead0 = (o: Record<string, unknown> = {}) => ({ name: "Pedro Gómez", company: "Pedro SAS", email: "pedro@sas.co", phone: "3009998877", city: "Bogotá", message: "Hola", consent: true, ...o });
    const meta = (o: Partial<SubmitMeta> = {}): SubmitMeta => ({ ip: "7.7.7.7", userAgent: "test", source: "https://x.co", utm: { utm_campaign: "navidad" }, token: formToken(org.id, t - 10_000), honeypot: "", now: t, ...o });
    const ts = String(t - 60_000);
    assert.deepEqual(await submitLead(SLUGS[0], lead0(), meta({ token: `${ts}.firmafalsa` })), { ok: true, leadId: null });
    assert.deepEqual(await submitLead(SLUGS[0], lead0(), meta({ token: formToken(orgB.id, t - 10_000) })), { ok: true, leadId: null }, "token de otra empresa");
    assert.deepEqual(await submitLead(SLUGS[0], lead0(), meta({ token: ts })), { ok: true, leadId: null }, "sin firma");
    assert.deepEqual(await submitLead(SLUGS[0], lead0(), meta({ token: formToken(org.id, t - 1000) })), { ok: true, leadId: null }, "llenado en 1 s");
    await fails(submitLead(SLUGS[0], lead0(), meta({ token: formToken(org.id, t - 25 * 3600_000) })), /mucho tiempo abierta/);
    assert.equal(checkFormToken(org.id, formToken(org.id, t - 10_000), t), "ok");
    assert.equal(await db.webLead.count(), 0);
    ok("Formulario web: marca de tiempo falsa, ajena o instantánea se ignora; una vencida pide recargar");

    // ── Ráfaga simultánea desde una IP: el límite se cuenta con bloqueo; lo que pasa queda en espera, no al CRM ──
    const burst = await Promise.all(Array.from({ length: RATE.holdPerIp10min + 5 }, (_, i) => submitLead(SLUGS[0], lead0({ email: `r${i}@rafaga.co` }), meta({ ip: "9.9.9.9" }))));
    assert.ok(burst.every((r) => r.ok), "el visitante nunca ve un error");
    const saved = await db.webLead.findMany({ where: { email: { endsWith: "@rafaga.co" } } });
    assert.equal(saved.length, RATE.holdPerIp10min, "más allá del tope de espera se descarta en silencio");
    assert.equal(saved.filter((l) => !l.held).length, RATE.perIp10min, "exactamente las permitidas pasan normal");
    assert.ok(saved.every((l) => l.status === "NEW"), "nada en espera pasa solo al CRM");
    assert.equal(await db.notification.count({ where: { title: "Solicitudes web en espera" } }), 1, "un solo aviso por la tanda");
    ok("Ráfaga: conteo e inserción atómicos; las de más quedan en espera sin inundar el CRM ni mostrar error");

    // ── 5 y Ley 1581: el envío sigue la configuración del CRM (prospecto + turno) y guarda la autorización ──
    t += 11 * 60_000;
    await saveWebsiteConfig(base, { autoConvert: true });
    await db.membership.updateMany({ where: { userId: v3.id }, data: { status: "ACTIVE" } });
    await saveCrmConfig(base, { useLeads: true, autoAssign: true, assignUserIds: [v2.id] });
    const sent = await submitLead(SLUGS[0], lead0(), meta({ ip: "5.5.5.5" }));
    const wl = await db.webLead.findUniqueOrThrow({ where: { id: sent.leadId! } });
    assert.equal(wl.consentText, consentText("Comercial de prueba"));
    assert.equal(wl.consentPolicyUrl, "https://comercial.co/datos"); assert.equal(wl.consentPolicyVersion, "v3"); assert.ok(wl.consentAt);
    assert.equal(wl.status, "CONVERTED"); assert.equal(wl.customerId, null, "con prospectos no se crea cliente todavía");
    const webOpp = await db.opportunity.findUniqueOrThrow({ where: { id: wl.opportunityId! } });
    assert.equal(webOpp.kind, "LEAD"); assert.equal(webOpp.ownerId, v2.id, "responsable por asignación en turno");
    assert.equal(webOpp.source, "Sitio web"); assert.equal(webOpp.city, "Bogotá"); assert.equal(webOpp.campaign, "navidad");
    assert.equal(webOpp.dataConsent, true); assert.equal(webOpp.dataConsentChannel, "WEB");
    await convertLead(BOSS, webOpp.id, { createCustomer: true });
    const webCust = await db.customer.findFirstOrThrow({ where: { name: "Pedro SAS" }, include: { contacts: true } });
    assert.equal(webCust.dataConsent, true); assert.equal(webCust.dataConsentChannel, "WEB"); assert.equal(webCust.dataConsentAt?.getTime(), wl.consentAt!.getTime());
    assert.equal(webCust.contacts[0]?.dataConsent, true);
    ok("Web → CRM: prospecto con turno y origen; la autorización (texto, política, versión y fecha) llega al cliente y su contacto");

    // ── 7. Conversión web en una sola transacción: si algo falla no queda nada a medias ──
    await saveWebsiteConfig(base, { autoConvert: false });
    await saveCrmConfig(base, { useLeads: false, autoAssign: false });
    t += 11 * 60_000;
    const pending = await submitLead(SLUGS[0], lead0({ email: "ana@nueva.co", company: "Nueva SAS", name: "Ana" }), meta({ ip: "6.6.6.6" }));
    const before = { customers: await db.customer.count(), contacts: await db.contact.count(), opps: await db.opportunity.count(), acts: await db.activity.count() };
    // Falla el último paso (marcar la solicitud con su oportunidad): todo lo anterior se deshace
    const broken = new Proxy(db, {
      get(target, prop, recv) {
        if (prop !== "$transaction") return Reflect.get(target, prop, recv);
        return (fn: (tx: unknown) => Promise<unknown>) => target.$transaction(async (tx) => fn(new Proxy(tx, {
          get(t2, p2, r2) { return p2 === "webLead" ? { ...(t2 as unknown as TenantDb).webLead, updateMany: (t2 as unknown as TenantDb).webLead.updateMany, update: async () => { throw new Error("falla simulada"); } } : Reflect.get(t2, p2, r2); },
        })));
      },
    }) as TenantDb;
    await fails(convertWebLead({ ...base, db: broken }, pending.leadId!), /falla simulada/);
    assert.deepEqual({ customers: await db.customer.count(), contacts: await db.contact.count(), opps: await db.opportunity.count(), acts: await db.activity.count() }, before, "nada a medias");
    assert.equal((await db.webLead.findUniqueOrThrow({ where: { id: pending.leadId! } })).status, "NEW", "la solicitud sigue nueva para reintentar");
    const twice = await Promise.allSettled([convertWebLead(BOSS, pending.leadId!), convertWebLead(BOSS, pending.leadId!)]);
    assert.equal(twice.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(await db.customer.count(), before.customers + 1);
    assert.equal(await db.opportunity.count(), before.opps + 1);
    const nc = await db.customer.findFirstOrThrow({ where: { name: "Nueva SAS" }, include: { contacts: true } });
    assert.equal(nc.dataConsent, true); assert.equal(nc.contacts[0]?.dataConsent, true);
    ok("Web → CRM: cliente, contacto, oportunidad y actividades en una transacción; el reintento no duplica");

    // ── Aislamiento ──
    assert.equal(await tenantDb(orgB.id).webLead.count(), 0);
    assert.equal(await tenantDb(orgB.id).customer.count(), 0);
    ok("Aislamiento: la otra empresa no recibe nada");

    console.log(`\nComercial · CRM y formulario web: ${count} ✓`);
  } finally {
    await cleanup();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
