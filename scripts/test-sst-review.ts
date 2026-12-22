// El servidor de producción corre en UTC: la prueba también, para comprobar que todo se calcula en hora de Colombia
process.env.TZ = "UTC";
import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { canTouchRecord } from "@/lib/apps/crm";
import { getEntity } from "@/lib/core/entities";
import { confidentialKeys, formOf, mergeHidden, visibleData, visibleDef } from "@/lib/apps/sst/catalog";
import { parseCo } from "@/lib/apps/sst/dates";
import {
  absenceDaySet, checkEvalYear, computeLegalAlerts, createRecord, defaultEvalYear, EVAL_KEY, improvementPlan, indicators,
  investigationState, legalAlerts, readFields, saveEvaluation, scheduledDays, setRecordStatus, updateRecord,
} from "@/lib/apps/sst/engine";
import { indicatorBoard, loadTemplate } from "@/lib/apps/sst/management";
import { indicatorInputs, setSstSetting, sstSettings } from "@/lib/apps/sst/settings";
import { sstReminders } from "@/lib/apps/sst/reminders";
import { scoreEvaluation, STANDARDS_7, suggestTier, tierReason } from "@/lib/apps/sst/standards";

/**
 * Revisión del SG-SST (dic. 2026): tamaño sugerido por riesgo ARL, campos de salud del reporte de accidente,
 * investigación cerrada a tiempo o fuera de plazo, prevalencia con fecha de alta, plan de mejoramiento solo con
 * «No cumple», festivos y jornada guardada en el ausentismo, año de la autoevaluación, incapacidades de Talento
 * humano sin doble conteo, reporte al Ministerio del Trabajo, historial de cambios y avisos diarios.
 */
const SLUGS = ["test-sst-review-a", "test-sst-review-b"];
const EMAIL = "test-sst-review@example.test";

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const w = { where: { organizationId: { in: ids } } };
    await prisma.notification.deleteMany(w);
    await prisma.timeOffRequest.deleteMany(w);
    await prisma.sstRecord.deleteMany(w);
    await prisma.employee.deleteMany(w);
    await prisma.domainEvent.deleteMany(w);
    await prisma.auditLog.deleteMany(w);
    await prisma.membership.deleteMany(w);
    await prisma.role.deleteMany(w);
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: EMAIL } });
}

const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const day = (s: string) => new Date(`${s}T00:00:00Z`);

async function main() {
  await cleanup();
  const [A, B] = [
    await prisma.organization.create({ data: { slug: SLUGS[0], name: "SST Revisión A", status: "ACTIVE" } }),
    await prisma.organization.create({ data: { slug: SLUGS[1], name: "SST Revisión B", status: "ACTIVE" } }),
  ];
  const a: ExecContext = { orgId: A.id, db: tenantDb(A.id), actorId: null };
  const b: ExecContext = { orgId: B.id, db: tenantDb(B.id), actorId: null };

  // ── 1. Tamaño sugerido con la clase de riesgo ARL ──
  assert.equal(suggestTier(8, 1), "7");
  assert.equal(suggestTier(8, 4), "60", "≤ 10 trabajadores con riesgo IV: 60 estándares (art. 16)");
  assert.equal(suggestTier(30, 5), "60");
  assert.equal(suggestTier(30, 3), "21");
  assert.match(tierReason(8, 4), /riesgo ARL IV.*60 estándares/);
  assert.match(tierReason(8, 2), /7 estándares/);
  assert.match(tierReason(30, 3), /21 estándares/);
  console.log("1. tamaño sugerido por trabajadores y riesgo ARL: ok");

  // ── 3. Campos de salud del reporte de accidente ──
  const acc = formOf("accidente")!;
  assert.deepEqual(confidentialKeys(acc).sort(), ["bodyPart", "caseEnd", "chargedDays", "diagnosis", "disabilityDays", "injury"]);
  assert.ok(!acc.sensitive, "el accidente no es confidencial en su conjunto: sst.read ve el evento");
  const emp = await a.db.employee.create({ data: { organizationId: A.id, name: "Ana Pérez", hireDate: day("2024-01-01"), arlRiskLevel: 4 } });
  const full = { kind: "Accidente de trabajo", employee: emp.id, date: "2026-12-14", place: "Bodega", description: "Se cortó la mano con un bisturí", severity: "Grave", injury: "Herida", bodyPart: "Mano derecha", diagnosis: "S61.4", disabilityDays: 5 };
  const r1 = await createRecord(a, "accidente", { data: full });
  const ev = await prisma.domainEvent.findFirstOrThrow({ where: { organizationId: A.id, entityId: r1.id } });
  assert.deepEqual(Object.keys(ev.payload as object).filter((k) => !k.startsWith("_")).sort(), ["code", "form"], "el evento solo lleva código y formato: ni descripción ni datos de salud");
  assert.doesNotMatch(JSON.stringify(ev.payload), /bisturí|Herida|Mano|S61/);
  // Vista sin sst.confidential: sin campos de salud
  const view = visibleDef(acc, false);
  assert.ok(!view.fields.some((f) => ["injury", "bodyPart", "diagnosis", "disabilityDays", "chargedDays", "caseEnd"].includes(f.key)));
  assert.ok(view.fields.some((f) => f.key === "description"), "lo que pasó sí se ve");
  const shown = visibleData(acc, r1.data as Record<string, unknown>, false);
  assert.equal(shown.injury, undefined);
  assert.equal(shown.place, "Bodega");
  assert.equal(visibleData(acc, r1.data as Record<string, unknown>, true).injury, "Herida");
  // Edición sin sst.confidential: el formulario no trae los campos de salud y se conservan, nunca se borran
  const posted = fd({ "f.kind": "Accidente de trabajo", "f.employee": emp.id, "f.date": "2026-12-14", "f.place": "Bodega 2", "f.description": "Se cortó la mano con un bisturí", "f.severity": "Grave" });
  const merged = mergeHidden(acc, r1.data as Record<string, unknown>, readFields(view, posted), false);
  await updateRecord(a, r1.id, { data: merged });
  const r1b = await a.db.sstRecord.findUniqueOrThrow({ where: { id: r1.id } });
  const d1 = r1b.data as Record<string, unknown>;
  assert.equal(d1.place, "Bodega 2");
  assert.equal(d1.injury, "Herida", "la lesión se conserva");
  assert.equal(d1.diagnosis, "S61.4");
  assert.equal(Number(d1.disabilityDays), 5);
  // Un campo de salud que no existía no aparece por la edición parcial
  assert.ok(!("caseEnd" in mergeHidden(acc, {}, { caseEnd: "2026-01-01" }, false)));
  // Adjuntos: entidad sst_record; los formatos confidenciales piden sst.confidential
  const ent = getEntity("sst_record");
  const loaded = await ent.load(a.db, r1.id);
  assert.equal(loaded?.code, r1.code);
  assert.equal(loaded?.data, undefined, "load no devuelve las respuestas del formato");
  assert.equal(await ent.load(b.db, r1.id), null, "otra empresa no lo encuentra");
  const exam = await createRecord(a, "examen", { data: { employee: emp.id, kind: "Periódica programada", date: "2026-11-01", ips: "IPS", concept: "Con recomendaciones" } });
  const examRow = (await ent.load(a.db, exam.id))!;
  const who = (perms: string[]) => ({ user: { id: "u", name: "u", email: "u", isPlatformAdmin: false }, restricted: () => false, can: (p: string) => perms.includes(p) }) as unknown as Parameters<typeof canTouchRecord>[0];
  assert.equal(canTouchRecord(who(["sst.read"]), "sst_record", examRow), false, "adjuntos de un examen: piden sst.confidential");
  assert.equal(canTouchRecord(who(["sst.read", "sst.confidential"]), "sst_record", examRow), true);
  assert.equal(canTouchRecord(who(["sst.read"]), "sst_record", loaded!), true, "adjuntos del accidente: con sst.read");
  console.log("3. accidente: datos de salud ocultos, edición parcial, evento sin texto libre y adjuntos: ok");

  // ── 13. Historial de cambios y reapertura con motivo ──
  const ours = ["update", "close", "reopen"];
  const logs = await prisma.auditLog.findMany({ where: { organizationId: A.id, entityType: "sst_record", entityId: r1.id, action: { in: ours } } });
  assert.equal(logs.length, 1);
  assert.deepEqual((logs[0].changes as { fields: string[] }).fields, ["place"], "solo la clave del campo que cambió");
  assert.doesNotMatch(JSON.stringify(logs[0].changes), /Bodega|Herida/, "sin valores");
  await setRecordStatus(a, r1.id, "closed");
  await assert.rejects(() => setRecordStatus(a, r1.id, "open"), /motivo/, "reabrir exige el motivo");
  await setRecordStatus(a, r1.id, "open", "Llegó el radicado de la ARL");
  const actions = (await prisma.auditLog.findMany({ where: { organizationId: A.id, entityId: r1.id, action: { in: ours } }, orderBy: { createdAt: "asc" } })).map((l) => [l.action, (l.changes as { reason?: string }).reason ?? null]);
  assert.deepEqual(actions, [["update", null], ["close", null], ["reopen", "Llegó el radicado de la ARL"]]);
  assert.equal(((await a.db.sstRecord.findUniqueOrThrow({ where: { id: r1.id } })).data as Record<string, unknown>)._closedAt, undefined, "al reabrir se borra la fecha de cierre");
  console.log("13. historial de cambios (claves, sin valores) y reapertura con motivo: ok");

  // ── 4 y 10. Investigación cerrada, Ministerio del Trabajo ──
  const now = parseCo("2026-12-22")!;
  const alertsOf = async () => computeLegalAlerts(await a.db.sstRecord.findMany(), [], now);
  let al = await alertsOf();
  const kinds = (id: string) => al.filter((x) => x.recordId === id).map((x) => x.kind).sort();
  assert.deepEqual(kinds(r1.id), ["arl", "copasst", "investigation", "mintrabajo"], "grave: ARL, Ministerio, investigación y COPASST extraordinario");
  const mt = al.find((x) => x.kind === "mintrabajo")!;
  assert.equal(mt.due.toISOString(), "2026-12-17T04:59:59.000Z", "lunes 14 + 2 días hábiles: miércoles 16 al terminar el día en Colombia");
  assert.equal(mt.severity, "HIGH", "ya venció");
  assert.equal(mt.key, `sst.mintrabajo:${r1.id}`);
  assert.equal(mt.dueDate.getTime(), mt.due.getTime());
  await updateRecord(a, r1.id, { data: { ...(r1b.data as object), arlReported: "2026-12-15", arlNumber: "ARL-123", ministryReported: "2026-12-16", ministryNumber: "MT-9" } });
  const inv = await createRecord(a, "investigacion", { data: { event: r1.code, date: "2026-12-18", facts: "Corte" } });
  al = await alertsOf();
  assert.deepEqual(kinds(r1.id), ["copasst", "investigation"], "con ARL y Ministerio reportados solo quedan la investigación y el COPASST");
  assert.match(al.find((x) => x.kind === "investigation")!.title, /sigue abierta/, "una investigación abierta no quita la alerta");
  assert.equal(investigationState(r1, await a.db.sstRecord.findMany({ where: { formKey: "investigacion" } })).state, "abierta");
  await setRecordStatus(a, inv.id, "closed");
  al = await alertsOf();
  assert.ok(!al.some((x) => x.kind === "investigation" && x.recordId === r1.id), "investigación cerrada: sin alerta");
  assert.ok(al.some((x) => x.kind === "arl-investigation" && x.recordId === inv.id), "grave: remitir el informe a la ARL");
  // Cerrada después de los 15 días: «investigada fuera de plazo»
  const old = await createRecord(a, "accidente", { data: { kind: "Incidente", date: "2026-10-01", place: "Patio", description: "Casi cae", severity: "Leve" } });
  const lateInv = await createRecord(a, "investigacion", { data: { event: `Evento ${old.code}`, date: "2026-10-30", facts: "Piso mojado" } });
  await setRecordStatus(a, lateInv.id, "closed");
  const invs = await a.db.sstRecord.findMany({ where: { formKey: "investigacion" } });
  const st = investigationState(old, invs);
  assert.equal(st.state, "fuera-de-plazo");
  assert.equal(st.label, "Investigada fuera de plazo");
  await a.db.sstRecord.update({ where: { id: lateInv.id }, data: { data: { ...(lateInv.data as object), _closedAt: "2026-10-10T15:00:00.000Z" } } });
  assert.equal(investigationState(old, await a.db.sstRecord.findMany({ where: { formKey: "investigacion" } })).state, "a-tiempo");
  assert.equal(investigationState({ code: "ACC-0099", date: now }, invs).state, "pendiente");
  assert.equal(investigationState({ code: old.code.replace(/\d$/, ""), date: now }, invs).state, "pendiente", "ACC-000 no se confunde con ACC-0002");
  // Enfermedad laboral: también al Ministerio; accidente leve no
  const el = await createRecord(a, "accidente", { data: { kind: "Enfermedad laboral", date: "2026-12-21", place: "Planta", description: "Túnel carpiano", severity: "Leve", arlReported: "2026-12-21" } });
  const leve = await createRecord(a, "accidente", { data: { kind: "Accidente de trabajo", date: "2026-12-21", place: "Planta", description: "Golpe leve", severity: "Leve", arlReported: "2026-12-21" } });
  al = await alertsOf();
  assert.ok(al.some((x) => x.kind === "mintrabajo" && x.recordId === el.id));
  assert.ok(!al.some((x) => x.kind === "mintrabajo" && x.recordId === leve.id), "accidente leve: no va al Ministerio");
  // Sin sst.confidential: el egreso no enlaza al formato de exámenes
  const gone = await a.db.employee.create({ data: { organizationId: A.id, name: "Luis Retirado", hireDate: day("2024-01-01"), terminationDate: day("2026-12-18"), status: "TERMINATED" } });
  const pub = await legalAlerts(a, { now });
  assert.equal(pub.find((x) => x.kind === "egreso" && x.employeeId === gone.id)?.href, "/sst", "sin permiso confidencial: enlace al inicio del SG-SST");
  const priv = await legalAlerts(a, { now, confidential: true });
  assert.match(priv.find((x) => x.kind === "egreso")!.href, /^\/sst\/forms\/examen\/new\?f\.employee=/);
  assert.ok(pub.every((x) => ["HIGH", "MEDIUM", "LOW"].includes(x.severity) && x.key && x.href));
  console.log("4 y 10. investigación cerrada (a tiempo o fuera de plazo), reporte al Ministerio del Trabajo y enlaces: ok");

  // ── 11. Avisos diarios a los responsables (una vez por día) ──
  const user = await prisma.user.create({ data: { email: EMAIL, name: "Responsable SST", passwordHash: "x" } });
  const role = await prisma.role.create({ data: { organizationId: A.id, key: "sst", name: "SST", permissions: ["sst.read", "sst.write"] } });
  await prisma.membership.create({ data: { organizationId: A.id, userId: user.id, roleId: role.id, status: "ACTIVE" } });
  const sent1 = await sstReminders(a, now);
  assert.ok(sent1 > 0, "se avisan los plazos");
  assert.equal(await sstReminders(a, now), 0, "el mismo día no se repite");
  const notes = await a.db.notification.findMany({ where: { userId: user.id } });
  assert.ok(notes.some((n) => /Ministerio del Trabajo/.test(n.title)));
  assert.ok(!notes.some((n) => /post-incapacidad/.test(n.title)), "sin sst.confidential no llegan avisos de ausentismo");
  console.log("11. avisos diarios sin repetir: ok");

  // ── 5. Prevalencia: los casos antiguos cuentan mientras sigan activos ──
  const elOf = (date: string, extra: Record<string, unknown> = {}) => createRecord(b, "accidente", { data: { kind: "Enfermedad laboral", date, place: "P", description: `EL ${date}`, severity: "Leve", newCase: "Sí", ...extra } });
  const e1 = await elOf("2024-05-10"); // sin alta: activo
  await setRecordStatus(b, e1.id, "closed"); // cerrar el reporte no termina la enfermedad
  await elOf("2024-06-10", { caseEnd: "2024-12-20" }); // alta antes de 2025: no cuenta
  await elOf("2024-07-10", { caseEnd: "2025-03-01" }); // alta durante 2025: cuenta
  await elOf("2025-04-10");
  await b.db.employee.create({ data: { organizationId: B.id, name: "X", hireDate: day("2020-01-01") } });
  const rb = await b.db.sstRecord.findMany({ select: { formKey: true, date: true, data: true, status: true } });
  const yb = indicators(rb, await b.db.employee.findMany({ select: { hireDate: true, terminationDate: true, status: true } }), 2025);
  assert.equal(yb.elCases, 3, "2025: el nuevo + el antiguo sin alta (aunque el reporte esté cerrado) + el que tuvo alta en el año");
  assert.equal(yb.elNew, 1);
  console.log("5. prevalencia con fecha de alta del caso: ok");

  // ── 6 y 8. Autoevaluación: sin evaluar ≠ no cumple; incompleta; año ──
  const answers = Object.fromEntries(STANDARDS_7.map((s, i) => [s.code, i === 0 ? "no_cumple" : i === 1 ? undefined : "cumple"]).filter(([, v]) => v)) as Record<string, "cumple" | "no_cumple">;
  const sc = scoreEvaluation("7", answers);
  assert.deepEqual(sc.failing, [STANDARDS_7[0].code]);
  assert.deepEqual(sc.unanswered, [STANDARDS_7[1].code]);
  assert.equal(sc.complete, false);
  await assert.rejects(() => saveEvaluation(b, { tier: "7", answers, notes: {} }, 2099), /no ha empezado/, "no se autoevalúa un año futuro");
  assert.throws(() => checkEvalYear(2018), /2019/);
  assert.throws(() => checkEvalYear(2027, now), /no ha empezado/);
  assert.equal(checkEvalYear(2026, now), 2026);
  assert.equal(defaultEvalYear(parseCo("2027-01-15")!), 2026, "en enero se propone el año anterior");
  assert.equal(defaultEvalYear(now), 2026);
  const { rec: evRec } = await saveEvaluation(b, { tier: "7", answers, notes: {} }, 2025);
  assert.equal(evRec.status, "open", "incompleta: queda abierta (no es el resultado oficial)");
  assert.equal((evRec.data as { year: number }).year, 2025);
  assert.equal(await improvementPlan(b, evRec.id, "Jefe SST", "2026-03-31"), 1, "solo el ítem «No cumple» crea acción");
  const actionsB = await b.db.sstRecord.findMany({ where: { formKey: "accion" } });
  assert.equal(actionsB.length, 1);
  assert.match(String((actionsB[0].data as Record<string, unknown>).reference), new RegExp(STANDARDS_7[0].code.replace(".", "\\.")));
  const complete = await saveEvaluation(b, { tier: "7", answers: Object.fromEntries(STANDARDS_7.map((s) => [s.code, "cumple" as const])), notes: {} }, 2025);
  assert.equal(complete.rec.status, "closed");
  assert.equal((await b.db.sstRecord.findFirst({ where: { formKey: EVAL_KEY, status: "closed" }, orderBy: { createdAt: "desc" } }))?.id, complete.rec.id, "el resultado oficial es la última completa");
  console.log("6 y 8. plan solo con «No cumple», sin evaluar, incompleta y año evaluado: ok");

  // ── 7. Ausentismo: festivos y jornada guardada ──
  assert.equal(scheduledDays(2026, 0), 20, "enero de 2026: 22 días de lunes a viernes menos el 1 (Año Nuevo) y el 12 (Reyes)");
  assert.equal(scheduledDays(2026, 0, true), 25, "lunes a sábado: 27 menos los 2 festivos");
  assert.equal(scheduledDays(2025, 2), 20, "marzo de 2025: 21 menos el 24 (San José)");
  assert.deepEqual(await sstSettings(b), { sixDays: false });
  await setSstSetting(b, "sixDays", true);
  assert.deepEqual(await sstSettings(b), { sixDays: true });
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: B.id } });
  await prisma.organization.update({ where: { id: B.id }, data: { settings: { ...(org.settings as object), other: 1 } } });
  await setSstSetting(b, "sixDays", true);
  assert.equal(((await prisma.organization.findUniqueOrThrow({ where: { id: B.id } })).settings as Record<string, unknown>).other, 1, "no pisa otros ajustes");

  // ── 9. Incapacidades de Talento humano sin doble conteo ──
  const w = (await b.db.employee.findFirstOrThrow()).id;
  await createRecord(b, "ausentismo", { data: { employee: w, origin: "Enfermedad general", from: "2025-03-03", days: 3 } }); // 3, 4 y 5 de marzo
  const hr = [
    { employeeId: w, startDate: day("2025-03-04"), endDate: day("2025-03-07"), incapacityType: "ENFERMEDAD_GENERAL" }, // 4 y 5 ya están: suma 6 y 7
    { employeeId: w, startDate: day("2025-03-10"), endDate: day("2025-03-12"), incapacityType: "MATERNIDAD" }, // licencia: no cuenta
  ];
  for (const h of hr) await prisma.timeOffRequest.create({ data: { organizationId: B.id, type: "INCAPACITY", status: "APPROVED", durationDays: 3, ...h } });
  await prisma.timeOffRequest.create({ data: { organizationId: B.id, employeeId: w, type: "INCAPACITY", status: "PENDING", durationDays: 2, startDate: day("2025-03-20"), endDate: day("2025-03-21") } }); // sin aprobar: no cuenta
  assert.equal(absenceDaySet([], hr).size, 4, "solo la incapacidad general (4 días)");
  const inp = await indicatorInputs(b, 2025);
  assert.equal(inp.hrIncapacities.length, 2, "solo las aprobadas");
  assert.equal(inp.sixDays, true);
  const mar = indicators(inp.records, inp.emps, 2025, { sixDays: inp.sixDays, hrIncapacities: inp.hrIncapacities }).months[2];
  assert.equal(mar.absenceDays, 5, "3 del SG-SST + 6 y 7 de marzo de Talento humano");
  assert.equal(mar.scheduled, 25, "marzo de 2025 de lunes a sábado: 26 menos el festivo, 1 trabajador");
  // Indicador automático de ausentismo: usa la jornada guardada y las incapacidades de Talento humano
  await loadTemplate(b, 2025, ["indicators"]);
  const row = (await indicatorBoard(b, 2025, now)).find((r) => r.data.auto === "ausentismo")!;
  assert.equal(row.values[2], Math.round((5 / 25) * 100 * 100) / 100);
  await setSstSetting(b, "sixDays", false);
  const row5 = (await indicatorBoard(b, 2025, now)).find((r) => r.data.auto === "ausentismo")!;
  assert.equal(row5.values[2], Math.round((5 / 20) * 100 * 100) / 100, "lunes a viernes: 20 días programados");
  console.log("7 y 9. ausentismo con festivos, jornada guardada e incapacidades de Talento humano sin doble conteo: ok");

  // Aislamiento: la otra empresa no ve nada de esto
  assert.equal((await legalAlerts(b, { now })).filter((x) => x.recordId === r1.id).length, 0);
  console.log("✓ Revisión del SG-SST");
}

main().then(cleanup).catch(async (e) => { console.error(e); await cleanup().catch(() => {}); process.exit(1); }).finally(() => prisma.$disconnect());
