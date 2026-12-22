process.env.TZ = "UTC";
import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import { hasPermission } from "@/lib/core/permissions";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import {
  EXTRA_DIM_BAREMO, EXTRA_DIMS, EXTRA_ITEMS, EXTRA_SIEMPRE_CUATRO, EXTRA_TOTAL_BAREMO, GENERAL_TOTAL_BAREMO, GENERAL_TOTAL_FACTOR,
  INTRA_A_ITEMS, INTRA_B_ITEMS, INTRA_DIM_BAREMO, INTRA_DIM_FACTOR, INTRA_DIM_ITEMS, INTRA_DOMAIN_BAREMO, INTRA_DOMAIN_FACTOR, INTRA_DOMAINS,
  INTRA_SIEMPRE_CERO, INTRA_TOTAL_BAREMO, INTRA_TOTAL_FACTOR, STRESS_BAREMO, STRESS_ITEM_VALUES, STRESS_ITEMS, type Baremo, type Forma,
} from "@/lib/apps/sst/psychosocial/instruments";
import {
  companyIntraLevel, intraItemValue, reapplicationMonths, riskLevel, scoreEstres, scoreExtralaboral, scoreGeneral, scoreIntralaboral, transform, type Answers,
} from "@/lib/apps/sst/psychosocial/scoring";
import {
  addParticipants, aggregateResults, campaignAggregate, closeCampaign, createCampaign, createPlanActions, individualResult, participantLink,
  portalAccess, psychologistAccess, purgeIndividual, recordConsent, rotateLink, saveResponse, setCampaignStatus, setVirtual, suggestForma,
  tokenAccess, updateCampaign, type PersonResult,
} from "@/lib/apps/sst/psychosocial/campaign";
import { psychosocialAlerts } from "@/lib/apps/sst/psychosocial/alerts";
import { legalAlerts } from "@/lib/apps/sst/engine";

/**
 * Batería de riesgo psicosocial: tablas oficiales coherentes, ejemplos numéricos de los manuales, calificación completa
 * calculada a mano, consentimiento obligatorio, confidencialidad (solo la psicóloga designada ve lo individual; grupos
 * pequeños ocultos), cifrado en la base, enlace personal firmado, cierre con periodicidad y aislamiento entre empresas.
 */
const SLUGS = ["test-sst-psy-a", "test-sst-psy-b"];
const EMAILS = ["psy-psicologa@example.test", "psy-admin@example.test", "psy-sst@example.test", "psy-otra@example.test"];

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const w = { where: { organizationId: { in: ids } } };
    await prisma.psyResponse.deleteMany(w);
    await prisma.psyParticipant.deleteMany(w);
    await prisma.psyCampaign.deleteMany(w);
    await prisma.sstRecord.deleteMany(w);
    await prisma.employee.deleteMany(w);
    await prisma.orgUnit.deleteMany(w);
    await prisma.domainEvent.deleteMany(w);
    await prisma.notification.deleteMany(w);
    await prisma.auditLog.deleteMany(w);
    await prisma.membership.deleteMany(w);
    await prisma.role.deleteMany(w);
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

function orgCtx(orgId: string, userId: string, perms: string[]): OrgContext {
  return { orgId, db: tenantDb(orgId), actorId: userId, can: (p: string) => hasPermission(perms, p), user: { id: userId, name: "Prueba", email: "", isPlatformAdmin: false } } as unknown as OrgContext;
}
const all = (n: number, opt: number): Answers => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, opt]));
const rejects = async (p: Promise<unknown>, re: RegExp, msg: string) => {
  try { await p; } catch (e) { const err = e as Error & { errors?: Record<string, string> }; const text = [err.message, ...Object.values(err.errors ?? {})].join(" "); assert.match(text, re, msg); return; }
  assert.fail(`Debía fallar: ${msg}`);
};

function checkBaremo(name: string, bm: Baremo) {
  assert.equal(bm.length, 5, name);
  assert.equal(bm[0][0], 0, `${name} empieza en 0`);
  assert.equal(bm[4][1], 100, `${name} termina en 100`);
  for (let i = 0; i < 5; i++) {
    assert.ok(bm[i][0] <= bm[i][1], `${name}: rango ${i} invertido`);
    if (i) assert.equal(Math.round((bm[i][0] - bm[i - 1][1]) * 10), 1, `${name}: rangos ${i - 1}→${i} no contiguos (${bm[i - 1][1]} → ${bm[i][0]})`);
  }
}

async function main() {
  // ── 1. Tablas oficiales coherentes ──
  assert.equal(INTRA_A_ITEMS.length, 123); assert.equal(INTRA_B_ITEMS.length, 97); assert.equal(EXTRA_ITEMS.length, 31); assert.equal(STRESS_ITEMS.length, 31);
  for (const f of ["A", "B"] as Forma[]) {
    const n = f === "A" ? 123 : 97;
    const seen = Object.values(INTRA_DIM_ITEMS[f]).flatMap((x) => x ?? []);
    assert.equal(seen.length, n, `forma ${f}: cada ítem en una sola dimensión`);
    assert.equal(new Set(seen).size, n);
    for (const [k, items] of Object.entries(INTRA_DIM_ITEMS[f])) {
      if (!items) continue;
      assert.equal(INTRA_DIM_FACTOR[f][k as keyof typeof INTRA_DIM_FACTOR["A"]], items.length * 4, `factor ${f}.${k} = 4 × ítems`);
      checkBaremo(`dim ${f}.${k}`, INTRA_DIM_BAREMO[f][k as keyof typeof INTRA_DIM_BAREMO["A"]]!);
    }
    let total = 0;
    for (const d of INTRA_DOMAINS) {
      const sum = d.dims.reduce((s, k) => s + (INTRA_DIM_FACTOR[f][k] ?? 0), 0);
      assert.equal(INTRA_DOMAIN_FACTOR[f][d.key], sum, `dominio ${f}.${d.key}`);
      checkBaremo(`dominio ${f}.${d.key}`, INTRA_DOMAIN_BAREMO[f][d.key]);
      total += sum;
    }
    assert.equal(INTRA_TOTAL_FACTOR[f], total);
    assert.equal(GENERAL_TOTAL_FACTOR[f], total + 124);
    checkBaremo(`total ${f}`, INTRA_TOTAL_BAREMO[f]); checkBaremo(`general ${f}`, GENERAL_TOTAL_BAREMO[f]); checkBaremo(`extra total ${f}`, EXTRA_TOTAL_BAREMO[f]); checkBaremo(`estrés ${f}`, STRESS_BAREMO[f]);
    for (const d of EXTRA_DIMS) checkBaremo(`extra ${f}.${d.key}`, EXTRA_DIM_BAREMO[f][d.key]);
  }
  // Complemento de las tablas 21 y 22 tal como las trae el manual (ítems Siempre = 4)
  const r = (a: number, z: number) => Array.from({ length: z - a + 1 }, (_, i) => a + i);
  const invA = [1, 2, 3, 7, 8, 10, 11, 13, ...r(15, 31), 33, ...r(35, 38), 52, 80, ...r(106, 123)];
  const invB = [1, 2, 3, 7, 8, 10, 11, 13, ...r(15, 21), 23, 25, 26, 27, 28, 66, ...r(89, 96)];
  assert.deepEqual(r(1, 123).filter((n) => !INTRA_SIEMPRE_CERO.A.has(n)), invA, "tabla 21");
  assert.deepEqual(r(1, 97).filter((n) => !INTRA_SIEMPRE_CERO.B.has(n)), invB, "tabla 22");
  assert.equal(EXTRA_DIMS.reduce((s, d) => s + d.items.length, 0), 31);
  assert.equal(EXTRA_DIMS.reduce((s, d) => s + d.factor, 0), 124);
  assert.equal(STRESS_ITEM_VALUES.reduce((s, g) => s + g.items.length, 0), 31);
  // Máximo del cuestionario de estrés = 61,16 (factor del manual)
  const max = scoreEstres("A", all(31, 0));
  assert.equal(Math.floor(max.raw! * 100) / 100, 61.16, "puntaje bruto máximo del estrés = 61,16");
  assert.equal(max.score, 100);
  console.log("1. tablas, factores y baremos coherentes: ok");

  // ── 2. Ejemplos numéricos de los manuales ──
  assert.equal(transform(34, 56), 60.7); assert.equal(transform(7, 24), 29.2); assert.equal(transform(81, 200), 40.5);
  assert.equal(transform(17, 72), 23.6); assert.equal(transform(278, 492), 56.5); assert.equal(transform(306, 616), 49.7);
  assert.equal(transform(4, 12), 33.3); assert.equal(transform(6, 36), 16.7); assert.equal(transform(28, 124), 22.6);
  assert.equal(riskLevel(60.7, INTRA_DIM_BAREMO.A.relaciones!), "muy-alto", "ejemplo 6 intralaboral");
  assert.equal(riskLevel(23.6, INTRA_DOMAIN_BAREMO.B.control), "bajo", "ejemplo 7 intralaboral");
  assert.equal(riskLevel(49.7, GENERAL_TOTAL_BAREMO.A), "muy-alto", "ejemplo 8 intralaboral");
  assert.equal(riskLevel(33.3, EXTRA_DIM_BAREMO.A.economica), "medio", "ejemplo 5 extralaboral");
  assert.equal(riskLevel(16.7, EXTRA_DIM_BAREMO.B.vivienda), "medio", "ejemplo 6 extralaboral");
  console.log("2. ejemplos 1–8 del manual intralaboral y 1–7 del extralaboral: ok");

  // ── 3. Calificación completa calculada a mano ──
  // Todas «Algunas veces» → cada ítem vale 2 en cualquier sentido → todas las dimensiones 50,0
  const mid = scoreIntralaboral("A", all(123, 2), { servicio: true, jefe: true });
  assert.equal(mid.total.raw, 246); assert.equal(mid.total.score, 50); assert.equal(mid.total.level, "muy-alto");
  assert.equal(mid.dims.liderazgo!.level, "muy-alto"); assert.equal(mid.dims.cargaMental!.level, "sin-riesgo", "50 ≤ 60,0");
  assert.equal(mid.dims.responsabilidad!.level, "bajo", "37,6–54,2"); assert.equal(mid.dims.jornada!.level, "alto", "33,4–50,0");
  assert.equal(mid.domains.demandas.score, 50); assert.equal(mid.domains.demandas.level, "muy-alto");
  // Sentido de los ítems: el 4 se califica Siempre = 0; el 1, Siempre = 4
  assert.equal(intraItemValue("A", 4, 0), 0); assert.equal(intraItemValue("A", 1, 0), 4); assert.equal(intraItemValue("B", 66, 0), 4); assert.equal(intraItemValue("B", 97, 0), 0);
  // Mejor caso posible (riesgo 0): Siempre en los ítems «Siempre = 0», Nunca en los demás
  const best: Answers = Object.fromEntries(r(1, 97).map((n) => [n, INTRA_SIEMPRE_CERO.B.has(n) ? 0 : 4]));
  const b0 = scoreIntralaboral("B", best, { servicio: true });
  assert.equal(b0.total.raw, 0); assert.equal(b0.total.level, "sin-riesgo");
  assert.equal(b0.dims.colaboradores, undefined, "la forma B no evalúa relación con colaboradores");
  // Filtros: «No» atiende clientes → demandas emocionales = 0; «No» es jefe → colaboradores = 0
  const noFilters = scoreIntralaboral("A", Object.fromEntries(r(1, 105).map((n) => [n, 2])), { servicio: false, jefe: false });
  assert.equal(noFilters.dims.emocionales!.raw, 0); assert.equal(noFilters.dims.colaboradores!.raw, 0);
  assert.equal(noFilters.total.raw, 246 - 18 - 18, "sin los 18 ítems filtrados (9 + 9 a 2 puntos)");
  // Ítems sin respuesta: uno en liderazgo se admite; uno en claridad invalida el dominio de control y el total
  const miss1 = all(123, 2); delete miss1[63];
  const m1 = scoreIntralaboral("A", miss1, { servicio: true, jefe: true });
  assert.equal(m1.dims.liderazgo!.raw, 24); assert.notEqual(m1.total.raw, null);
  delete miss1[53];
  const m2 = scoreIntralaboral("A", miss1, { servicio: true, jefe: true });
  assert.equal(m2.dims.claridad!.raw, null); assert.equal(m2.domains.control.raw, null); assert.equal(m2.total.raw, null); assert.deepEqual(m2.incomplete, ["claridad"]);
  // Extralaboral: todas «Algunas veces» → 62/124 = 50,0
  const ex = scoreExtralaboral("A", all(31, 2));
  assert.equal(ex.total.raw, 62); assert.equal(ex.total.score, 50); assert.equal(ex.total.level, "muy-alto");
  assert.ok(EXTRA_SIEMPRE_CUATRO.has(2));
  const exV = all(31, 2); delete exV[5];
  assert.notEqual(scoreExtralaboral("B", exV).dims.vivienda.raw, null, "vivienda admite un ítem sin respuesta");
  // Estrés: todas «A veces» → (17/8)×4 + (8/4)×3 + (20/10)×2 + 17/9 = 20,389 → 33,3
  const st = scoreEstres("A", all(31, 2));
  assert.equal(Math.round(st.raw! * 1000) / 1000, 20.389); assert.equal(st.score, 33.3); assert.equal(st.level, "muy-alto");
  const one = scoreEstres("B", Object.fromEntries(r(1, 31).map((n) => [n, n === 1 ? 0 : 3])));
  assert.equal(one.score, 7.4, "solo el ítem 1 en Siempre: 9/8×4 = 4,5 → 7,4"); assert.equal(one.level, "bajo", "auxiliares: 6,6–11,8");
  const partial = all(31, 3); delete partial[31];
  assert.equal(scoreEstres("A", partial).raw, null, "estrés: todos los ítems obligatorios");
  // Total general y nivel de la empresa (promedio del bruto total, Res. 2764 art. 3)
  assert.equal(scoreGeneral("A", mid, ex).score, transform(246 + 62, 616));
  assert.deepEqual(companyIntraLevel("A", [100, 150]), { n: 2, raw: 125, score: 25.4, level: "bajo" });
  assert.equal(reapplicationMonths(["medio", "bajo"]), 24); assert.equal(reapplicationMonths(["medio", "muy-alto"]), 12);
  console.log("3. calificación intra (A y B), filtros, ítems faltantes, extra, estrés, total general y nivel de empresa: ok");

  // ── 4. Forma sugerida por el cargo ──
  assert.deepEqual(suggestForma("Jefe de planta"), { forma: "A", sure: true });
  assert.deepEqual(suggestForma("Analista contable"), { forma: "A", sure: true });
  assert.deepEqual(suggestForma("Operario de máquina"), { forma: "B", sure: true });
  assert.deepEqual(suggestForma("Auxiliar administrativo"), { forma: "B", sure: true });
  assert.equal(suggestForma("Gestor comercial").sure, false);
  console.log("4. forma sugerida por el cargo: ok");

  // ── 5. Campaña con datos reales en la base ──
  await cleanup();
  const [A, B] = [
    await prisma.organization.create({ data: { slug: SLUGS[0], name: "Psicosocial A", status: "ACTIVE" } }),
    await prisma.organization.create({ data: { slug: SLUGS[1], name: "Psicosocial B", status: "ACTIVE" } }),
  ];
  const users = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Psicóloga", "Admin", "Líder SST", "Otra"][i], passwordHash: "x" } })));
  const [uPsy, uAdmin, uSst, uOther] = users;
  const rPsy = await prisma.role.create({ data: { organizationId: A.id, key: "PSY", name: "Psicóloga", permissions: ["sst.read", "sst.psychosocial"] } });
  const rAdmin = await prisma.role.create({ data: { organizationId: A.id, key: "OWNER", name: "Propietario", permissions: ["*"] } });
  const rSst = await prisma.role.create({ data: { organizationId: A.id, key: "SST", name: "SST", permissions: ["sst.read", "sst.write"] } });
  for (const [u, role] of [[uPsy, rPsy], [uAdmin, rAdmin], [uSst, rSst]] as const) await prisma.membership.create({ data: { organizationId: A.id, userId: u.id, roleId: role.id } });
  const psy = orgCtx(A.id, uPsy.id, ["sst.read", "sst.psychosocial"]);
  const admin = orgCtx(A.id, uAdmin.id, ["*"]);
  const sst = orgCtx(A.id, uSst.id, ["sst.read", "sst.write"]);
  const sys: ExecContext = { orgId: A.id, db: tenantDb(A.id), actorId: uSst.id };
  const other = orgCtx(B.id, uOther.id, ["*"]);

  const planta = await prisma.orgUnit.create({ data: { organizationId: A.id, kind: "DEPARTMENT", name: "Planta" } });
  const oficina = await prisma.orgUnit.create({ data: { organizationId: A.id, kind: "DEPARTMENT", name: "Oficina" } });
  const emps = [];
  for (let i = 0; i < 6; i++) emps.push(await prisma.employee.create({ data: { organizationId: A.id, name: `Operario ${i + 1}`, position: "Operario de producción", departmentId: planta.id } }));
  for (let i = 0; i < 2; i++) emps.push(await prisma.employee.create({ data: { organizationId: A.id, name: `Auxiliar ${i + 1}`, position: "Auxiliar de bodega", departmentId: oficina.id } }));
  emps.push(await prisma.employee.create({ data: { organizationId: A.id, name: "Analista 1", position: "Analista de calidad", departmentId: oficina.id } }));
  const empB = await prisma.employee.create({ data: { organizationId: B.id, name: "Ajeno", position: "Operario" } });

  const input = {
    name: "Evaluación 2026", periodStart: "2026-11-01", periodEnd: "2026-12-15", instruments: ["intralaboral", "extralaboral", "estres", "ficha"],
    psychologistUserId: uSst.id, psychologistName: "Ana Psicóloga", psychologistDoc: "123", psychologistPostgrad: "Esp. SST", psychologistCard: "TP-1", psychologistLicense: "LIC-9", minGroupSize: 5,
  };
  await rejects(createCampaign(sst, input), /permiso/, "la psicóloga debe tener sst.psychosocial");
  await rejects(createCampaign(sst, { ...input, psychologistUserId: uPsy.id, minGroupSize: 3 }), /5 personas o más/, "grupo mínimo ≥ 5");
  const c = await createCampaign(sst, { ...input, psychologistUserId: uPsy.id });
  assert.match(c.code, /^PSI-0001$/); assert.match(c.consentText, /voluntaria|aceptar o no participar/);
  await rejects(setCampaignStatus(sst, c.id, "open"), /al menos un trabajador/, "abrir sin trabajadores");
  await rejects(addParticipants(sst, c.id, [empB.id]), /no son de la empresa/, "trabajador de otra empresa");
  assert.equal(await addParticipants(sst, c.id, emps.map((e) => e.id)), 9);
  assert.equal(await addParticipants(sst, c.id, [emps[0].id]), 0, "no duplica");
  const parts = await sys.db.psyParticipant.findMany({ where: { campaignId: c.id }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(parts.map((p) => p.forma), ["B", "B", "B", "B", "B", "B", "B", "B", "A"]);
  assert.equal(parts[0].area, "Planta");
  await setCampaignStatus(sst, c.id, "open");
  console.log("5. campaña, psicóloga con permiso, participantes y forma sugerida: ok");

  // ── 6. Consentimiento obligatorio y respuestas ──
  const a0 = await psychologistAccess(psy, parts[0].id);
  await rejects(saveResponse(a0, "intralaboral", { answers: all(97, 2) }, { submit: false }), /consentimiento/, "sin consentimiento no se responde");
  await rejects(recordConsent(a0, { accepted: true, understood: false, name: "Operario 1", document: "1" }), /comprensible/, "debe declarar que entendió");
  await recordConsent(a0, { accepted: true, understood: true, name: "Operario 1", document: "1" });
  await rejects(recordConsent(await psychologistAccess(psy, parts[0].id), { accepted: true, understood: true, name: "x", document: "1" }), /ya quedó registrado/, "un solo consentimiento");
  // Rehúsa: queda declinado y no puede responder
  const declined = await psychologistAccess(psy, parts[7].id);
  await recordConsent(declined, { accepted: false, understood: true, name: "Auxiliar 2", document: "8" });
  await rejects(saveResponse(await psychologistAccess(psy, parts[7].id), "estres", { answers: all(31, 0) }, { submit: true }), /No aceptó/, "quien rehúsa no responde");

  const answerAll = async (pid: string, opt: number, filters = { servicio: false, jefe: false }) => {
    let a = await psychologistAccess(psy, pid);
    if (a.participant.status === "pending") { await recordConsent(a, { accepted: true, understood: true, name: "X", document: "1" }); a = await psychologistAccess(psy, pid); }
    const n = a.participant.forma === "A" ? 123 : 97;
    await saveResponse(a, "intralaboral", { answers: all(n, opt), filters }, { submit: true });
    await saveResponse(a, "extralaboral", { answers: all(31, opt) }, { submit: true });
    await saveResponse(a, "estres", { answers: all(31, Math.min(opt, 3)) }, { submit: true });
    await saveResponse(a, "ficha", { fields: { sexo: "Femenino", estrato: "3", nombre: "X", inventado: "no" } }, { submit: true });
  };
  // Guardar avance, filtro obligatorio para enviar y faltantes
  const aDraft = await psychologistAccess(psy, parts[0].id);
  await saveResponse(aDraft, "intralaboral", { answers: { 1: 2, 2: 2 } }, { submit: false });
  await rejects(saveResponse(aDraft, "intralaboral", { answers: all(97, 2) }, { submit: true }), /clientes o usuarios/, "filtro obligatorio");
  await rejects(saveResponse(aDraft, "intralaboral", { answers: { 1: 2 }, filters: { servicio: true } }, { submit: true }), /Faltan 96 preguntas/, "faltantes");
  await rejects(saveResponse(aDraft, "extralaboral", { answers: all(31, 9) }, { submit: true }), /Faltan 31/, "opciones fuera de la escala se descartan");
  for (let i = 0; i < 6; i++) await answerAll(parts[i].id, 2);
  await answerAll(parts[6].id, 0);
  await rejects(saveResponse(await psychologistAccess(psy, parts[0].id), "estres", { answers: all(31, 0) }, { submit: true }), /Ya completó|ya fue enviado/, "no se reenvía");
  const done = await sys.db.psyParticipant.findUniqueOrThrow({ where: { id: parts[0].id } });
  assert.equal(done.status, "completed"); assert.ok(done.resultEnc);
  // Lo guardado está cifrado: ni las respuestas ni los puntajes se leen en la base
  const raw = await prisma.psyResponse.findFirstOrThrow({ where: { participantId: parts[0].id, instrument: "ficha" } });
  assert.ok(!raw.dataEnc.includes("Femenino") && !raw.dataEnc.includes("answers") && raw.dataEnc.startsWith("v1."));
  assert.ok(!done.resultEnc!.includes("muy-alto") && !done.resultEnc!.includes("score"));
  // El cifrado va atado al registro: copiarlo a otro participante no se descifra
  await prisma.psyParticipant.update({ where: { id: parts[8].id }, data: { resultEnc: done.resultEnc } });
  await rejects(individualResult(psy, parts[8].id), /auth|decrypt|Unsupported state/i, "texto cifrado de otro registro");
  await prisma.psyParticipant.update({ where: { id: parts[8].id }, data: { resultEnc: null } });
  console.log("6. consentimiento obligatorio, rehúso, avance, filtros, faltantes, envío único y cifrado: ok");

  // ── 7. Confidencialidad de los resultados individuales ──
  const ind = await individualResult(psy, parts[0].id);
  const res = ind.result as PersonResult;
  assert.equal(res.forma, "B"); assert.equal(res.intralaboral!.dims.emocionales!.raw, 0, "no atiende clientes");
  assert.equal(res.intralaboral!.total.raw, 194 - 18); assert.equal(res.estres!.score, 33.3);
  assert.deepEqual(ind.ficha, { sexo: "Femenino", estrato: "3", nombre: "X" }, "la ficha solo guarda campos conocidos");
  assert.equal(await prisma.auditLog.count({ where: { organizationId: A.id, action: "psychosocial.individual.view", entityId: parts[0].id, actorId: uPsy.id } }), 1, "acceso auditado");
  await rejects(individualResult(sst, parts[0].id), /Solo la psicóloga/, "el líder SST no ve lo individual");
  await rejects(individualResult(admin, parts[0].id), /Solo la psicóloga/, "un administrador con * tampoco si no es la designada");
  await rejects(psychologistAccess(admin, parts[0].id), /Solo la psicóloga/, "ni transcribe");
  // La psicóloga no se cambia con respuestas guardadas, salvo que la entregue ella misma
  await rejects(updateCampaign(admin, c.id, { ...input, psychologistUserId: uAdmin.id }), /solo la psicóloga responsable actual/, "nadie se asigna los resultados");
  console.log("7. solo la psicóloga designada ve resultados individuales, con auditoría: ok");

  // ── 8. Agregados con grupo mínimo y supresión complementaria ──
  const zero = scoreIntralaboral("B", all(97, 0), { servicio: false }).total;
  const byForma = await campaignAggregate(sst, c.id, "forma");
  const rowB = byForma.rows.find((x) => x.forma === "B")!;
  assert.equal(rowB.n, 7); assert.equal(rowB.suppressed, false);
  assert.equal(rowB.cells.total.mean, Math.round(((6 * transform(176, 388) + zero.score!) / 7) * 10) / 10);
  assert.ok(rowB.cells.total.high >= 6);
  assert.equal(byForma.rows.some((x) => x.forma === "A"), false, "la analista no ha respondido");
  const byArea = await campaignAggregate(sst, c.id, "area");
  assert.deepEqual(byArea.rows.map((x) => [x.group, x.n, x.suppressed]), [["Oficina", 1, true], ["Planta", 6, true]], "Oficina (1) se oculta y Planta también, si no se deduce restando de la forma");
  assert.ok(byArea.rows.every((x) => Object.keys(x.cells).length === 0), "los grupos ocultos no llevan datos");
  const fake = (forma: Forma, area: string) => ({ forma, area, position: null, result: ind.result as PersonResult });
  const agg3 = aggregateResults([...Array(5).fill(0).map(() => fake("B", "X")), ...Array(6).fill(0).map(() => fake("B", "Y")), fake("B", "Z")], "area", 5, c.instruments);
  assert.deepEqual(agg3.rows.map((x) => [x.group, x.suppressed]), [["X", true], ["Y", false], ["Z", true]], "Z oculto → se oculta también el siguiente más pequeño");
  console.log("8. agregados por forma y área, grupos pequeños ocultos y supresión complementaria: ok");

  // ── 9. Enlace personal y portal ──
  const p8 = await sys.db.psyParticipant.findUniqueOrThrow({ where: { id: parts[8].id } });
  const token = participantLink(p8).split("/").pop()!;
  assert.equal(await tokenAccess(token), null, "sin aplicación en línea el enlace no funciona");
  await rejects(setVirtual(sst, c.id, true, false), /aviso legal/, "activar exige aceptar el aviso");
  await setVirtual(sst, c.id, true, true);
  const viaLink = await tokenAccess(token);
  assert.ok(viaLink && viaLink.participant.id === p8.id && viaLink.ctx.actorId === null);
  assert.equal(await tokenAccess(token.slice(0, -1) + (token.endsWith("A") ? "B" : "A")), null, "firma alterada");
  await recordConsent(viaLink!, { accepted: true, understood: true, name: "Analista 1", document: "9" });
  await saveResponse((await tokenAccess(token))!, "intralaboral", { answers: { 1: 1 } }, { submit: false });
  await rotateLink(sst, p8.id);
  assert.equal(await tokenAccess(token), null, "el enlace anterior queda revocado");
  await rejects(portalAccess(sst, emps[0].id, p8.id), /no es tuya/, "en el portal cada quien solo abre la suya");
  assert.ok(await portalAccess(sst, emps[8].id, p8.id));
  console.log("9. enlace firmado (aviso legal, alteración, revocación) y portal propio: ok");

  // ── 10. Aislamiento entre empresas ──
  assert.equal(await other.db.psyCampaign.findUnique({ where: { id: c.id } }), null);
  assert.equal(await other.db.psyParticipant.count(), 0);
  await rejects(psychologistAccess(other, parts[0].id), /No PsyParticipant found|not found|No record/i, "otra empresa no abre participantes ajenos");
  await rejects(addParticipants(other, c.id, [empB.id]), /No PsyCampaign found|not found|No record/i, "ni agrega a campañas ajenas");
  console.log("10. aislamiento entre empresas: ok");

  // ── 11. Cierre, periodicidad, alertas e intervención ──
  const closed = await closeCampaign(sst, c.id, "2026-12-20");
  assert.equal(closed.companyRisk.B.level, riskLevel(transform((6 * 176 + zero.raw!) / 7, 388), INTRA_TOTAL_BAREMO.B));
  assert.equal(closed.months, 12, "forma B en riesgo alto o muy alto → anual");
  assert.equal(closed.nextDueDate.toISOString().slice(0, 10), "2027-12-20");
  const cc = await sys.db.psyCampaign.findUniqueOrThrow({ where: { id: c.id } });
  assert.ok(cc.aggregate && (cc.aggregate as Record<string, unknown>).area, "agregados guardados al cerrar");
  assert.equal(psychosocialAlerts([cc], new Date("2027-06-01")).length, 0, "lejos del vencimiento no avisa");
  const alertsSoon = await legalAlerts(sys, { now: new Date("2027-12-01") });
  const al = alertsSoon.find((x) => x.kind === "psicosocial");
  assert.ok(al && al.recordId === c.id && al.severity === "LOW" && /anual/.test(al.detail));
  assert.equal((await legalAlerts(sys, { now: new Date("2028-01-05") })).find((x) => x.kind === "psicosocial")?.severity, "HIGH", "vencida");
  assert.equal(psychosocialAlerts([cc, { ...cc, id: "nueva", status: "draft", nextDueDate: null, closedAt: null }], new Date("2027-12-01")).length, 0, "con otra aplicación en curso no avisa");
  assert.equal((await legalAlerts({ orgId: B.id, db: tenantDb(B.id), actorId: null }, { now: new Date("2027-12-01") })).filter((x) => x.kind === "psicosocial").length, 0, "otra empresa no ve la alerta");
  const created = await createPlanActions(sst, c.id, "Ana Psicóloga", "2027-03-31");
  assert.ok(created > 0);
  assert.equal(await createPlanActions(sst, c.id, "Ana Psicóloga", "2027-03-31"), 0, "no repite acciones");
  const acc = await sys.db.sstRecord.findFirstOrThrow({ where: { formKey: "accion" } });
  assert.match(String((acc.data as Record<string, string>).reference), /^PSI-0001 · Forma B/);
  assert.ok(!JSON.stringify(acc.data).includes("Operario 1"), "la acción no lleva nombres");
  console.log("11. cierre con nivel por forma, próxima aplicación anual, alertas y acciones en el plan: ok");

  // ── 12. Borrado de lo individual (custodia) ──
  await rejects(purgeIndividual(sst, c.id), /Solo la psicóloga/, "solo la psicóloga borra");
  const purged = await purgeIndividual(psy, c.id);
  assert.ok(purged > 0);
  assert.equal(await sys.db.psyResponse.count({ where: { campaignId: c.id } }), 0);
  assert.equal(await sys.db.psyParticipant.count({ where: { campaignId: c.id, resultEnc: { not: null } } }), 0);
  assert.equal((await campaignAggregate(sst, c.id, "forma")).rows.find((x) => x.forma === "B")!.n, 7, "los agregados se conservan");
  console.log("12. borrado de respuestas individuales conservando agregados: ok");

  await cleanup();
  console.log("\nBatería de riesgo psicosocial: todo ok");
}

main().catch(async (e) => { console.error(e); await cleanup().catch(() => {}); process.exit(1); }).finally(() => prisma.$disconnect());
