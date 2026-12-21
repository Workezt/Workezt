import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import { hasPermission } from "@/lib/core/permissions";
import type { OrgContext } from "@/lib/core/context";
import { E, P } from "@/lib/apps/flipper/engine";
import { loadFlipper, syncFlipper, FlipperConflictError } from "@/lib/apps/flipper/server";
import { campaignChecks } from "./test-commercial-campaigns.part";

/**
 * Comercial: Flipper (guardado en una transacción, consecutivo atómico, cambios simultáneos, precios y descuentos
 * con permiso, horas internas ocultas, nombre de la empresa, vencimiento en hora de Bogotá) y Campañas.
 */
const SLUGS = ["test-com-flip-a", "test-com-flip-b"];
const MAILS = ["admin@test-com-flip.local", "vende@test-com-flip.local", "aprueba@test-com-flip.local"];
let count = 0;
const ok = (m: string) => { count++; console.log(`✔ ${m}`); };

/* eslint-disable @typescript-eslint/no-explicit-any */
function ctxFor(org: { id: string; name: string }, user: { id: string; name: string }, perms: string[]): OrgContext {
  return {
    orgId: org.id, db: tenantDb(org.id), actorId: user.id,
    user: { id: user.id, name: user.name, email: "x@test-com-flip.local", isPlatformAdmin: false },
    org: { id: org.id, name: org.name, branding: {} },
    can: (p: string) => hasPermission(perms, p),
    restricted: (k: string) => perms.includes(k),
  } as unknown as OrgContext;
}

async function cleanup() {
  const orgs = await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } });
  for (const o of orgs) {
    for (const m of ["flipperSettings", "flipperInternal", "flipperClient", "flipperQuote", "flipperDraft"] as const) await (prisma[m] as any).deleteMany({ where: { organizationId: o.id } });
  }
  await prisma.organization.deleteMany({ where: { slug: { in: SLUGS } } });
  await prisma.user.deleteMany({ where: { email: { in: MAILS } } });
}

const hasHours = (v: unknown) => /"(hours|fixedHours)":/.test(JSON.stringify(v));

async function flipper() {
  const A = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Agencia Andina", status: "ACTIVE" } });
  const B = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra Agencia", status: "ACTIVE" } });
  const [uAdmin, uSeller, uApprover] = await Promise.all(MAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Ana Admin", "Victor Vende", "Paula Aprueba"][i], passwordHash: "x" } })));
  const admin = ctxFor(A, uAdmin, ["flipper.*"]);
  const seller = ctxFor(A, uSeller, ["flipper.read", "flipper.write"]);
  const approver = ctxFor(A, uApprover, ["flipper.read", "flipper.write", "flipper.approve"]);
  const other = ctxFor(B, uAdmin, ["flipper.*"]);

  // ── 5. Nombre de la empresa y prefijo neutro ──
  const fresh = await loadFlipper(admin);
  assert.equal(fresh.state.settings.companyName, "Agencia Andina");
  const st = E.normalizeState(fresh.state);
  assert.equal(st.settings.quotePrefix, "COT");
  const c = E.demoClient(); st.clients.push(c);
  const brands = c.brands.map((b: any) => b.id);
  const q = E.newQuote(st, c);
  E.newLine(q, st.catalog[0], { mode: "shared", brandIds: brands });
  E.newLine(q, st.catalog[1], { mode: "shared", brandIds: brands });
  assert.ok(!q.name.includes("OR-K") && !q.conditions.join(" ").includes("OR-K"));
  const html: string = P.standalone(q, st.settings);
  assert.ok(html.includes("Honorarios Agencia Andina antes de IVA") && html.includes("Agencia Andina</title>"));
  assert.ok(!html.includes("OR-K"), "la propuesta no menciona OR-K");
  q.number = E.nextQuoteNumber(st);
  assert.match(q.number, /^COT-\d{4}-0001$/);
  ok("Propuesta con el nombre de la empresa, sin OR-K, y consecutivo COT por defecto");

  // Configuración inicial del administrador
  const r0 = await syncFlipper(admin, {
    settings: { settings: { ...st.settings, team: undefined, capProfiles: undefined }, catalog: st.catalog, counters: st.counters },
    internal: { team: E.defaultTeam(), capProfiles: E.defaultCapProfiles(), costs: {}, notes: { [q.id]: "nota interna" } },
    clients: { upsert: [c], remove: [] },
    quotes: { upsert: [q], remove: [] },
    versions: fresh.versions,
  });
  assert.equal(r0.versions.settings, 1); assert.equal(r0.versions.internal, 1); assert.equal(r0.versions.quotes[q.id], 1);

  // ── 1. Transacción: un bloque rechazado no deja nada guardado; un id de otra empresa recibe uno nuevo ──
  const bQuote = { ...E.clone(q), number: "COT-2026-0900" };
  await syncFlipper(other, { quotes: { upsert: [bQuote], remove: [] } });
  const foreignRow = await prisma.flipperQuote.findFirstOrThrow({ where: { organizationId: B.id } });
  assert.notEqual(foreignRow.id, q.id, "la otra empresa recibe un id nuevo");
  const aStill = await prisma.flipperQuote.findUniqueOrThrow({ where: { id: q.id } });
  assert.equal(aStill.organizationId, A.id); assert.equal(aStill.version, 1);
  const c2 = E.newClient({ name: "Cliente Dos", brands: ["Marca X"] });
  const collide = { ...E.clone(q), id: foreignRow.id, number: null, name: "Con id ajeno" };
  const cheap = E.clone(q); cheap.id = E.uid("q"); cheap.number = null; cheap.catalog[cheap.lines[0].capId].price = 1;
  await assert.rejects(() => syncFlipper(seller, { clients: { upsert: [c2], remove: [] }, quotes: { upsert: [collide, cheap], remove: [] }, draft: { marker: "x" } }), /acceso interno/);
  assert.equal(await prisma.flipperClient.count({ where: { id: c2.id } }), 0);
  assert.equal(await prisma.flipperDraft.count({ where: { organizationId: A.id } }), 0);
  assert.equal(await prisma.flipperQuote.count({ where: { organizationId: A.id } }), 1);
  const r1 = await syncFlipper(seller, { clients: { upsert: [c2], remove: [] }, quotes: { upsert: [collide], remove: [] } });
  const newId = r1.quoteIds[foreignRow.id];
  assert.ok(newId && newId !== foreignRow.id);
  assert.equal((await prisma.flipperQuote.findUniqueOrThrow({ where: { id: newId } })).organizationId, A.id);
  assert.equal((await prisma.flipperQuote.findUniqueOrThrow({ where: { id: foreignRow.id } })).organizationId, B.id);
  ok("Guardado en una sola transacción; un id que ya existe en otra empresa recibe uno nuevo sin tocar el ajeno");

  // ── 2. Consecutivo atómico: dos personas proponen el mismo número a la vez ──
  const q1 = E.clone(q); q1.id = E.uid("q"); q1.number = "COT-2026-0002";
  const q2 = E.clone(q); q2.id = E.uid("q"); q2.number = "COT-2026-0002";
  const [ra, rb] = await Promise.all([syncFlipper(seller, { quotes: { upsert: [q1], remove: [] } }), syncFlipper(admin, { quotes: { upsert: [q2], remove: [] } })]);
  const nums = (await prisma.flipperQuote.findMany({ where: { id: { in: [q1.id, q2.id] } }, select: { number: true } })).map((x) => x.number);
  assert.equal(new Set(nums).size, 2, "cada una queda con su propio consecutivo");
  assert.equal(Object.keys(ra.numbers).length + Object.keys(rb.numbers).length, 1, "a una de las dos se le asignó el siguiente");
  const counter = ((await prisma.flipperSettings.findFirstOrThrow({ where: { organizationId: A.id } })).data as any).counters.quote;
  assert.ok(counter >= 3);
  await assert.rejects(() => prisma.flipperQuote.create({ data: { id: E.uid("q"), organizationId: A.id, number: nums[0], data: {} } }), /Unique|P2002/);
  ok("Consecutivo atómico: si ya está en uso se asigna el siguiente y la base no admite repetidos");

  // ── 3. Cambios simultáneos: la versión vieja no sobrescribe ──
  const v = (await loadFlipper(admin)).versions;
  await syncFlipper(admin, { internal: { team: E.defaultTeam(), capProfiles: {}, costs: { cap_tech: { ...E.emptyCost(), operating: 1 } }, notes: {} }, versions: v });
  await assert.rejects(
    () => syncFlipper(admin, { internal: { team: [], capProfiles: {}, costs: {}, notes: {} }, versions: v }),
    (e: Error) => e instanceof FlipperConflictError && /Otra persona cambió/.test(e.message),
  );
  assert.equal(((await prisma.flipperInternal.findFirstOrThrow({ where: { organizationId: A.id } })).data as any).costs.cap_tech.operating, 1);
  const vq = (await loadFlipper(seller)).versions;
  const sq = (await loadFlipper(seller)).state.quotes.find((x: any) => x.id === q.id);
  await syncFlipper(seller, { quotes: { upsert: [{ ...E.clone(sq), clientNotes: "primera" }], remove: [] }, versions: vq });
  await assert.rejects(() => syncFlipper(approver, { quotes: { upsert: [{ ...E.clone(sq), clientNotes: "segunda" }], remove: [] }, versions: vq }), /Otra persona cambió la cotización/);
  assert.equal(((await prisma.flipperQuote.findUniqueOrThrow({ where: { id: q.id } })).data as any).clientNotes, "primera");
  await assert.rejects(() => syncFlipper(admin, { settings: { settings: st.settings, catalog: st.catalog, counters: {} }, versions: { settings: 0 } }), /Otra persona cambió la configuración/);
  ok("Cambios simultáneos: equipo y costos, cotizaciones y configuración piden recargar en vez de borrar lo del otro");

  // ── 4. Precios, reglas, descuentos y aprobación según permisos ──
  const base = async () => { const l = await loadFlipper(seller); return { doc: E.clone(l.state.quotes.find((x: any) => x.id === q.id)), versions: l.versions }; };
  let b = await base();
  b.doc.rules.volumeTiers = [0, 50, 50, 50];
  await assert.rejects(() => syncFlipper(seller, { quotes: { upsert: [b.doc], remove: [] }, versions: b.versions }), /reglas de precio/);
  b = await base(); b.doc.maxDiscountPct = 90;
  await assert.rejects(() => syncFlipper(seller, { quotes: { upsert: [b.doc], remove: [] }, versions: b.versions }), /descuento máximo/);
  b = await base(); b.doc.discounts = [{ id: "dc_big", type: "pct", value: 30, target: "all", reason: "Cierre", authorizedBy: "Gerente inventado" }];
  await assert.rejects(() => syncFlipper(seller, { quotes: { upsert: [b.doc], remove: [] }, versions: b.versions }), /máximo permitido de 15%/);
  b.doc.discounts = [{ id: "dc_ok", type: "pct", value: 10, target: "all", reason: "Cliente nuevo", authorizedBy: "Gerente inventado" }];
  const rs = await syncFlipper(seller, { quotes: { upsert: [b.doc], remove: [] }, versions: b.versions });
  assert.equal(rs.authorizedBy[q.id].dc_ok.name, "Victor Vende");
  let saved = (await prisma.flipperQuote.findUniqueOrThrow({ where: { id: q.id } })).data as any;
  assert.equal(saved.discounts[0].authorizedBy, "Victor Vende"); assert.equal(saved.discounts[0].authorizedById, uSeller.id);
  b = await base(); b.doc.discounts[0].reason = "Cliente nuevo (ajustado)"; b.doc.discounts[0].authorizedBy = "Otro nombre";
  await syncFlipper(approver, { quotes: { upsert: [b.doc], remove: [] }, versions: b.versions });
  saved = (await prisma.flipperQuote.findUniqueOrThrow({ where: { id: q.id } })).data as any;
  assert.equal(saved.discounts[0].authorizedBy, "Victor Vende", "cambiar solo el motivo no cambia el responsable");
  b = await base(); b.doc.discounts.push({ id: "dc_big", type: "pct", value: 30, target: "all", reason: "Cierre", authorizedBy: "" });
  await syncFlipper(approver, { quotes: { upsert: [b.doc], remove: [] }, versions: b.versions });
  saved = (await prisma.flipperQuote.findUniqueOrThrow({ where: { id: q.id } })).data as any;
  assert.equal(saved.discounts.find((d: any) => d.id === "dc_big").authorizedBy, "Paula Aprueba");
  b = await base(); b.doc.status = "Aprobada";
  await assert.rejects(() => syncFlipper(seller, { quotes: { upsert: [b.doc], remove: [] }, versions: b.versions }), /Aprobada/);
  await syncFlipper(approver, { quotes: { upsert: [b.doc], remove: [] }, versions: b.versions });
  assert.equal((await prisma.flipperQuote.findUniqueOrThrow({ where: { id: q.id } })).status, "Aprobada");
  const la = await loadFlipper(admin);
  const adminDoc = la.state.quotes.find((x: any) => x.id === q.id);
  adminDoc.catalog[adminDoc.lines[0].capId].price = 4_000_000;
  await syncFlipper(admin, { quotes: { upsert: [adminDoc], remove: [] }, versions: la.versions });
  b = await base(); b.doc.clientNotes = "seguimiento";
  await syncFlipper(seller, { quotes: { upsert: [b.doc], remove: [] }, versions: b.versions });
  assert.equal(((await prisma.flipperQuote.findUniqueOrThrow({ where: { id: q.id } })).data as any).catalog[q.lines[0].capId].price, 4_000_000);
  ok("Precios y reglas solo con acceso interno; descuentos sobre el máximo y estado Aprobada solo con permiso de aprobar; responsable real");

  // ── 6. Horas internas ──
  const sv = await loadFlipper(seller);
  assert.ok(!hasHours(sv.state.catalog) && !hasHours(sv.state.quotes), "sin horas internas para el comercial");
  const deny = await loadFlipper(ctxFor(A, uAdmin, ["*", "deny:costs"]));
  assert.ok(!hasHours(deny.state), "deny:costs tampoco recibe horas");
  assert.ok(hasHours((await loadFlipper(admin)).state.catalog));
  const stored = (await prisma.flipperQuote.findUniqueOrThrow({ where: { id: q.id } })).data as any;
  assert.ok(hasHours(stored.catalog), "lo que guardó el comercial conserva las horas en la base");
  const sNew = E.normalizeState(sv.state); const nq = E.newQuote(sNew, sNew.clients[0]);
  E.newLine(nq, sNew.catalog[2], { mode: "shared", brandIds: [sNew.clients[0].brands[0].id] });
  await syncFlipper(seller, { quotes: { upsert: [nq], remove: [] }, versions: sv.versions });
  assert.ok(hasHours(((await prisma.flipperQuote.findUniqueOrThrow({ where: { id: nq.id } })).data as any).catalog), "cotización nueva: horas tomadas del catálogo");
  ok("Horas internas ocultas para quien no ve costos y conservadas al guardar");

  // ── 7. Vencimiento por día de Bogotá ──
  const vq7 = { status: "Presentada", date: "2026-12-11", validityDays: 10 };
  assert.equal(E.expiryDate(vq7), "2026-12-21");
  assert.equal(E.effectiveStatus(vq7, new Date("2026-12-22T01:30:00Z")), "Presentada", "8:30 p. m. en Bogotá del último día: aún vigente");
  assert.equal(E.effectiveStatus(vq7, new Date("2026-12-22T05:30:00Z")), "Vencida");
  assert.equal(E.todayKey(new Date("2026-12-22T03:00:00Z")), "2026-12-21");
  ok("Las cotizaciones vencen al terminar el día en Bogotá, no a las 7 p. m.");
}

async function main() {
  await cleanup();
  try {
    await flipper();
    await campaignChecks(ok);
    console.log(`\nComercial (Flipper y Campañas): ${count} comprobaciones OK`);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
