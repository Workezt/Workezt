import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import { hasPermission } from "@/lib/core/permissions";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { convertLead, formToken, publicForm, reopenLead, saveWebsiteConfig, submitLead, type SubmitMeta } from "@/lib/apps/website";
import { saveCrmConfig } from "@/lib/apps/crm-pipeline";
import { E } from "@/lib/apps/flipper/engine";
import { flipperPerms, loadFlipper, QUOTE_LIMITS, syncFlipper } from "@/lib/apps/flipper/server";

/**
 * Revisión de Sitio web y Flipper (complementa test-website y test-flipper):
 *  · Formulario público: app apagada, empresa suspendida, slug inexistente, sin CRM, aislamiento.
 *  · Al CRM sin duplicar: doble conversión simultánea, reabrir convertidas, reenvíos de la misma persona.
 *  · Responsable inactivo: avisos y oportunidad pasan a los propietarios.
 *  · Flipper: deny:costs oculta costos/rentabilidad aunque tenga "*", límites de cantidad, IVA y redondeos.
 * Usa empresas desechables (slug test-web-flip-*) que borra al final.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
const SLUGS = ["test-web-flip-a", "test-web-flip-b"];
const MAIL = "@test-web-flip.local";
let ok = 0;
const check = (name: string) => { ok++; console.log(`✓ ${name}`); };

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const w = { where: { organizationId: { in: ids } } };
    for (const m of ["webLead", "crmConfig", "activity", "notification", "opportunity", "contact", "customer", "domainEvent", "auditLog",
      "flipperSettings", "flipperInternal", "flipperClient", "flipperQuote", "flipperDraft", "membership", "organizationModule", "role"] as const) {
      await (prisma[m] as any).deleteMany(w);
    }
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: { endsWith: MAIL } } });
}

function orgCtx(orgId: string, userId: string, perms: string[]): OrgContext {
  return {
    orgId, db: tenantDb(orgId), actorId: userId,
    user: { id: userId, name: "Prueba", email: `p${MAIL}`, isPlatformAdmin: false },
    org: { id: orgId, name: "Empresa prueba", branding: {} },
    can: (p: string) => hasPermission(perms, p),
    restricted: (k: string) => perms.includes(k),
  } as unknown as OrgContext;
}

async function website(A: { id: string }, B: { id: string }, owner: { id: string }, seller: { id: string }) {
  const db = tenantDb(A.id), dbB = tenantDb(B.id);
  const ctx: ExecContext = { orgId: A.id, db, actorId: null };
  let t = 1_900_000_000_000;
  const meta = (o: Partial<SubmitMeta> = {}): SubmitMeta => ({ ip: `10.0.0.${Math.floor(t / 60_000) % 250}`, userAgent: "test", source: "https://cliente.co", utm: {}, token: formToken(A.id, t - 10_000), honeypot: "", now: t, ...o });
  const lead = (o: Record<string, unknown> = {}) => ({ name: "Ana Pérez", company: "Lácteos Sur", email: "ana@lacteos.co", interest: "Bolsas", message: "Hola", consent: true, ...o });

  // 1. Slug inexistente, app apagada (enabled=false) y empresa suspendida: no hay formulario
  assert.equal(await publicForm("no-existe-test-web-flip"), null);
  await db.organizationModule.create({ data: { organizationId: A.id, moduleKey: "website" } });
  // CRM sin prospectos: cada solicitud crea cliente + oportunidad (el modo con prospectos lo cubre test-commercial-crm)
  await saveCrmConfig(ctx, { useLeads: false });
  await saveWebsiteConfig(ctx, { enabled: true, autoConvert: true, privacyUrl: "https://empresa.co/datos", ownerId: seller.id, interests: ["Bolsas", "Maquinaria"] });
  assert.ok(await publicForm(SLUGS[0]));
  await db.organizationModule.updateMany({ where: { moduleKey: "website" }, data: { enabled: false } });
  assert.equal(await publicForm(SLUGS[0]), null, "app desactivada: el formulario no debe seguir público");
  await assert.rejects(() => submitLead(SLUGS[0], lead(), meta()), /no está disponible/);
  await db.organizationModule.updateMany({ where: { moduleKey: "website" }, data: { enabled: true } });
  await prisma.organization.update({ where: { id: A.id }, data: { status: "SUSPENDED" } });
  assert.equal(await publicForm(SLUGS[0]), null);
  await prisma.organization.update({ where: { id: A.id }, data: { status: "ACTIVE" } });
  check("Formulario público: slug inexistente, app apagada y empresa suspendida → no disponible");

  // 2. Sin la app CRM el modo automático no crea clientes: la solicitud queda en la bandeja
  t += 60_000;
  const r0 = await submitLead(SLUGS[0], lead(), meta());
  assert.equal((await db.webLead.findUniqueOrThrow({ where: { id: r0.leadId! } })).status, "NEW");
  assert.equal(await db.customer.count(), 0);
  await db.organizationModule.create({ data: { organizationId: A.id, moduleKey: "crm" } });
  check("Sin la app CRM: la solicitud queda nueva y no crea clientes");

  // 3. Doble clic en «Pasar al CRM»: una sola oportunidad
  const me = { ...ctx, actorId: owner.id };
  const res = await Promise.allSettled([convertLead(me, r0.leadId!), convertLead(me, r0.leadId!)]);
  assert.equal(res.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(await db.opportunity.count(), 1);
  const opp = await db.opportunity.findFirstOrThrow();
  assert.equal(opp.source, "Sitio web");
  check("Conversión simultánea: una sola oportunidad, con origen «Sitio web»");

  // 4. Una convertida no se reabre (permitiría pasarla dos veces al CRM)
  await assert.rejects(() => reopenLead(me, r0.leadId!), /descartada/);
  check("No se reabre una solicitud ya convertida");

  // 5. La misma persona pide lo mismo otra vez: se suma a la oportunidad abierta; otro interés abre otra
  t += 60_000;
  const r1 = await submitLead(SLUGS[0], lead({ email: "ANA@lacteos.co", message: "Reenvío" }), meta());
  const l1 = await db.webLead.findUniqueOrThrow({ where: { id: r1.leadId! } });
  assert.equal(l1.status, "CONVERTED");
  assert.equal(l1.opportunityId, opp.id);
  assert.equal(await db.opportunity.count(), 1);
  assert.equal(await db.customer.count(), 1);
  assert.equal(await db.contact.count(), 1);
  assert.ok(await db.activity.findFirst({ where: { entityType: "opportunity", entityId: opp.id, content: { contains: "Reenvío" } } }));
  t += 60_000;
  const r2 = await submitLead(SLUGS[0], lead({ interest: "Maquinaria" }), meta());
  assert.notEqual((await db.webLead.findUniqueOrThrow({ where: { id: r2.leadId! } })).opportunityId, opp.id);
  assert.equal(await db.opportunity.count(), 2);
  // Si la oportunidad ya se cerró, un nuevo envío abre otra
  await db.opportunity.update({ where: { id: opp.id }, data: { status: "lost" } });
  t += 60_000;
  await submitLead(SLUGS[0], lead(), meta());
  assert.equal(await db.opportunity.count(), 3);
  check("Reenvíos: mismo correo e interés se suman a la oportunidad abierta; otro interés o cerrada abren otra");

  // 6. Responsable desactivado: la oportunidad y el aviso pasan a los propietarios
  await db.membership.updateMany({ where: { userId: seller.id }, data: { status: "INACTIVE" } });
  t += 60_000;
  const r3 = await submitLead(SLUGS[0], lead({ email: "nuevo@otro.co", company: "Otro SAS" }), meta());
  const o3 = await db.opportunity.findUniqueOrThrow({ where: { id: (await db.webLead.findUniqueOrThrow({ where: { id: r3.leadId! } })).opportunityId! } });
  assert.notEqual(o3.ownerId, seller.id);
  assert.ok(await db.notification.findFirst({ where: { userId: owner.id, title: { contains: "Otro SAS" } } }));
  assert.equal(await db.notification.count({ where: { userId: seller.id, title: { contains: "Otro SAS" } } }), 0);
  check("Responsable inactivo: la oportunidad y el aviso van a los propietarios");

  // 7. Aislamiento: nada de esto llegó a la otra empresa
  assert.equal(await dbB.webLead.count(), 0);
  assert.equal(await dbB.customer.count(), 0);
  assert.equal(await dbB.opportunity.count(), 0);
  assert.equal(await dbB.notification.count(), 0);
  await assert.rejects(() => convertLead({ orgId: B.id, db: dbB, actorId: null }, r0.leadId!));
  await assert.rejects(() => reopenLead({ orgId: B.id, db: dbB, actorId: null }, r0.leadId!));
  check("Aislamiento: la otra empresa no recibe ni puede tocar solicitudes, clientes ni avisos");
}

async function flipper(A: { id: string }, B: { id: string }, owner: { id: string }) {
  const admin = orgCtx(A.id, owner.id, ["*"]);
  const noCosts = orgCtx(A.id, owner.id, ["*", "deny:costs"]);
  const other = orgCtx(B.id, owner.id, ["*"]);

  // Datos internos guardados por el administrador
  const st = E.defaultState();
  const c = E.demoClient();
  const q = E.newQuote(st, c);
  E.newLine(q, st.catalog[0], { mode: "shared", brandIds: c.brands.map((b: any) => b.id) });
  q.number = "ORK-2026-0001";
  await syncFlipper(admin, {
    settings: { settings: { ...st.settings, team: undefined, capProfiles: undefined, marginTargetPct: 55 }, catalog: st.catalog, counters: { quote: 1 } },
    internal: { team: E.defaultTeam(), capProfiles: E.defaultCapProfiles(), costs: { cap_tech: { ...E.emptyCost(), operating: 99_999 } }, notes: { [q.id]: "NOTA-INTERNA" } },
    clients: { upsert: [c], remove: [] },
    quotes: { upsert: [q], remove: [] },
  });

  // 1. deny:costs gana sobre "*": sin costos, equipo, márgenes ni notas, y no puede escribirlos
  assert.deepEqual(flipperPerms(noCosts), { write: true, internal: false, approve: true }); // flipper.approve llega por «*»
  const v = await loadFlipper(noCosts);
  const raw = JSON.stringify(v);
  assert.deepEqual(v.state.costs, {});
  assert.equal(v.state.settings.team, undefined);
  assert.equal(v.state.settings.marginTargetPct, undefined);
  assert.ok(!raw.includes("NOTA-INTERNA") && !raw.includes("99999") && !raw.includes("Desarrollador junior"));
  await assert.rejects(() => syncFlipper(noCosts, { internal: { team: [], capProfiles: {}, costs: {}, notes: {} } }), /interna/);
  const full = await loadFlipper(admin);
  assert.equal(full.state.settings.marginTargetPct, 55);
  assert.equal(full.state.quotes[0].privateNotes, "NOTA-INTERNA");
  check("deny:costs (aunque tenga «*»): no recibe costos, equipo, márgenes ni notas y no puede guardarlos");

  // 2. Cantidades absurdas se rechazan sin bloquear el servidor
  const huge = E.clone(q); huge.lines[0].qty = 1e9;
  const t0 = Date.now();
  await assert.rejects(() => syncFlipper(admin, { quotes: { upsert: [huge], remove: [] } }), /hasta 1000 unidades/);
  assert.ok(Date.now() - t0 < 2000);
  const many = E.clone(q); many.lines = Array.from({ length: QUOTE_LIMITS.lines + 1 }, () => E.clone(q.lines[0]));
  await assert.rejects(() => syncFlipper(admin, { quotes: { upsert: [many], remove: [] } }), /capacidades/);
  check("Cotizaciones con cantidades o líneas fuera de rango se rechazan");

  // 2b. Consecutivo repetido (dos personas guardando a la vez): el servidor le asigna el siguiente libre
  const dup = { ...E.clone(q), id: "q_dup_test" };
  const res = await syncFlipper(admin, { quotes: { upsert: [dup], remove: [] } });
  assert.match(res.numbers[dup.id], /^COT-\d{4}-0002$/);
  assert.equal(await prisma.flipperQuote.count({ where: { organizationId: A.id } }), 2);
  await syncFlipper(admin, { quotes: { upsert: [{ ...q, name: "Editada" }], remove: [dup.id] } }); // la misma cotización sí se vuelve a guardar
  check("Consecutivo de cotización único por empresa: si ya está en uso se asigna el siguiente");

  // 3. Cliente con el mismo id desde otra empresa: no sobrescribe
  await syncFlipper(other, { clients: { upsert: [{ ...c, name: "HACK" }], remove: [] } }).catch(() => undefined);
  const cl = await prisma.flipperClient.findUniqueOrThrow({ where: { id: c.id } });
  assert.equal(cl.organizationId, A.id); assert.notEqual(cl.name, "HACK");
  // La otra empresa queda con su propio cliente (id nuevo); nunca ve el de A
  const otherClients = (await loadFlipper(other)).state.clients;
  assert.ok(otherClients.every((x: any) => x.id !== c.id && x.name === "HACK"));
  check("Catálogo y clientes: otra empresa no lee ni sobrescribe");

  // 4. IVA y redondeos: enteros COP, mitad hacia arriba; capacidad no gravada sin IVA
  const st2 = E.defaultState();
  const cap = { ...E.clone(st2.catalog[0]), price: 1_234_567 };
  const q2 = E.newQuote(st2, null); q2.rules.volumeEnabled = false; q2.rules.comboEnabled = false;
  E.newLine(q2, cap, {});
  let t = E.computeTotals(q2);
  assert.equal(t.net, 1_234_567); assert.equal(t.iva, 234_568); assert.equal(t.totalServices, 1_469_135);
  q2.catalog[cap.id].taxable = false;
  t = E.computeTotals(q2);
  assert.equal(t.iva, 0);
  // Descuento global del 10% sobre gravado + no gravado: el IVA solo sobre la parte gravada
  const cap2 = { ...E.clone(st2.catalog[1]), price: 1_000_000 };
  E.newLine(q2, cap2, {});
  q2.discounts.push({ id: "d1", type: "pct", value: 10, reason: "Cliente nuevo", authorizedBy: "Gerencia", target: "all" });
  t = E.computeTotals(q2);
  assert.equal(t.discounts, 223_457); // 10 % de 2.234.567, redondeado al peso
  assert.equal(t.net, 2_011_110);
  assert.equal(t.taxableNet, 900_000);
  assert.equal(t.iva, 171_000);
  assert.equal(t.lines.reduce((a: number, l: any) => a + l.net, 0), t.net);
  check("IVA 19 % redondeado al peso, no gravados sin IVA y descuento global prorrateado");
}

async function main() {
  await cleanup();
  const A = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test Web Flip", status: "ACTIVE" } });
  const B = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra empresa", status: "ACTIVE" } });
  try {
    const role = await prisma.role.create({ data: { organizationId: A.id, key: "OWNER", name: "Propietario", permissions: ["*"] } });
    const seller = await prisma.user.create({ data: { email: `ventas${MAIL}`, name: "Vendedora", passwordHash: "x" } });
    const owner = await prisma.user.create({ data: { email: `duena${MAIL}`, name: "Dueña", passwordHash: "x" } });
    for (const u of [seller, owner]) await prisma.membership.create({ data: { organizationId: A.id, userId: u.id, roleId: role.id, status: "ACTIVE" } });
    await website(A, B, owner, seller);
    await flipper(A, B, owner);
    console.log(`\nSitio web + Flipper: ${ok} ✓`);
  } finally {
    await cleanup();
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
