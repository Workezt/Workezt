// El servidor de producción corre en UTC: la prueba también, para comprobar que todo se calcula en hora de Colombia
process.env.TZ = "UTC";
import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { FORMS } from "@/lib/apps/sst/catalog";
import { coDate, coDay, coMonth, coYear, parseCo } from "@/lib/apps/sst/dates";
import { ITEMS_60, STANDARDS_21, STANDARDS_7, itemsFor, scoreEvaluation, suggestTier } from "@/lib/apps/sst/standards";
import {
  addBusinessDays, addSignatures, createRecord, EVAL_KEY, improvementPlan, indicators, computeLegalAlerts, readFields, riskOf,
  saveEvaluation, setRecordStatus, updateRecord, voidRecord, workersIn,
} from "@/lib/apps/sst/engine";
import { canSee, hiddenForms } from "@/app/(app)/sst/_ui/data";

/**
 * SG-SST a fondo: estándares de la Res. 0312 (7, 21 y 60, bandas), GTC 45 completa, indicadores del art. 30 que
 * cuadran con los registros, fechas en hora de Colombia con el servidor en UTC, doble clic sin duplicados,
 * consecutivos con guardados simultáneos, confidencialidad y aislamiento entre empresas.
 */
const SLUGS = ["test-sst-deep-a", "test-sst-deep-b"];
async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (!ids.length) return;
  const w = { where: { organizationId: { in: ids } } };
  await prisma.sstRecord.deleteMany(w);
  await prisma.employee.deleteMany(w);
  await prisma.domainEvent.deleteMany(w);
  await prisma.auditLog.deleteMany(w);
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
}
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const form = (k: string) => FORMS.find((f) => f.key === k)!;

async function main() {
  await cleanup();

  // ── 1. Estándares mínimos: tamaño, puntaje y bandas ──
  assert.equal(suggestTier(10, 3), "7");
  assert.equal(suggestTier(11, 1), "21");
  assert.equal(suggestTier(50, 3), "21");
  assert.equal(suggestTier(51, 1), "60");
  assert.equal(suggestTier(5, 4), "60", "riesgo IV o V siempre usa los 60 ítems");
  assert.deepEqual([itemsFor("7").length, itemsFor("21").length, itemsFor("60").length], [7, 21, 60]);
  const all60 = Object.fromEntries(ITEMS_60.map((i) => [i.code, "cumple" as const]));
  const without = (codes: string[], a: "no_cumple" | "no_aplica" = "no_cumple") => ({ ...all60, ...Object.fromEntries(codes.map((c) => [c, a])) });
  // 4.1.1 + 4.1.2 + 4.1.4 + 4.1.3 = 15 → 85 % (todavía moderado); 4.1.1 + 4.1.2 + 4.2.1 + 4.2.2 = 13 → 87 % aceptable
  assert.equal(scoreEvaluation("60", without(["4.1.1", "4.1.2", "4.1.4", "4.1.3"])).score, 85);
  assert.equal(scoreEvaluation("60", without(["4.1.1", "4.1.2", "4.1.4", "4.1.3"])).band, "moderado", "85 % es moderadamente aceptable");
  assert.equal(scoreEvaluation("60", without(["4.1.1", "4.1.2", "4.2.1", "4.2.2"])).band, "aceptable");
  // 40 puntos fuera → 60 % (moderado); 40,5 fuera → 59,5 % (crítico)
  const forty = ["5.1.1", "5.1.2", "4.1.1", "4.1.2", "4.1.4", "4.1.3", "4.2.1", "4.2.2", "4.2.3", "4.2.4", "1.2.1", "1.2.2", "2.1.1"];
  assert.equal(scoreEvaluation("60", without(forty)).score, 60);
  assert.equal(scoreEvaluation("60", without(forty)).band, "moderado");
  assert.equal(scoreEvaluation("60", without([...forty, "1.1.1"])).band, "critico");
  assert.equal(scoreEvaluation("60", without(forty, "no_aplica")).score, 100, "No aplica justificado suma el peso");
  // Sin responder no suma, pero tampoco es «No cumple»: queda sin evaluar y no genera acciones (revisión dic. 2026)
  assert.equal(scoreEvaluation("60", {}).failing.length, 0, "sin responder no es «No cumple»");
  assert.equal(scoreEvaluation("60", {}).unanswered.length, 60, "sin responder queda sin evaluar");
  const none7 = scoreEvaluation("7", {});
  assert.equal(none7.score, Math.round((100 - STANDARDS_7.flatMap((s) => s.covers).reduce((a, c) => a + ITEMS_60.find((i) => i.code === c)!.weight, 0)) * 100) / 100);
  assert.equal(scoreEvaluation("21", Object.fromEntries(STANDARDS_21.map((s) => [s.code, "cumple" as const]))).score, 100);
  console.log("1. estándares 7/21/60, puntaje y bandas: ok");

  // ── 2. GTC 45 ──
  const r = (nd: number, ne: number, nc: number) => riskOf({ nd: String(nd), ne: String(ne), nc: String(nc) })!;
  assert.deepEqual([r(6, 4, 25).np, r(6, 4, 25).npLabel, r(6, 4, 25).nr, r(6, 4, 25).level], [24, "Muy alto", 600, "I"]);
  assert.deepEqual([r(10, 2, 25).np, r(10, 2, 25).npLabel, r(10, 2, 25).nr, r(10, 2, 25).level], [20, "Alto", 500, "II"]);
  assert.deepEqual([r(10, 1, 10).npLabel, r(6, 1, 25).nr, r(6, 1, 25).level], ["Alto", 150, "II"]);
  assert.deepEqual([r(2, 4, 10).npLabel, r(6, 2, 10).nr, r(6, 2, 10).level], ["Medio", 120, "III"]);
  assert.deepEqual([r(2, 2, 10).npLabel, r(2, 2, 10).nr, r(2, 2, 10).level], ["Bajo", 40, "III"]);
  assert.deepEqual([r(2, 1, 10).nr, r(2, 1, 10).level, r(2, 1, 10).acceptability], [20, "IV", "Aceptable"]);
  assert.equal(r(10, 4, 100).acceptability, "No aceptable");
  assert.equal(r(6, 2, 10).acceptability, "Mejorable");
  assert.equal(riskOf({ nd: "6", ne: "", nc: "25" }), null, "sin exposición no se valora");
  console.log("2. GTC 45: NP, NR, niveles y aceptabilidad: ok");

  // ── 3. Fechas en hora de Colombia con el servidor en UTC ──
  assert.equal(parseCo("2026-03-31T21:00")!.toISOString(), "2026-04-01T02:00:00.000Z", "hora del formulario = hora de Colombia");
  assert.equal(coDay(parseCo("2026-03-31T21:00")!), "2026-03-31");
  assert.equal(coDay(parseCo("2026-03-31")!), "2026-03-31");
  assert.equal(coDay(new Date("2026-12-09T03:00:00Z")), "2026-12-08", "a las 10 p. m. en Colombia sigue siendo el mismo día");
  assert.equal(coYear(new Date("2027-01-01T03:00:00Z")), 2026, "31 de diciembre a las 10 p. m. aún es 2026");
  assert.equal(coMonth(new Date("2026-04-01T03:00:00Z")), 2);
  assert.match(coDate(new Date("2026-12-09T03:00:00Z")), /08/);
  // Viernes 4 de dic. a las 10 p. m. + 2 días hábiles → lunes 7 y (festivo el 8) miércoles 9, al terminar el día en Colombia
  assert.equal(addBusinessDays(new Date("2026-12-05T03:00:00Z"), 2).toISOString(), "2026-12-10T04:59:59.000Z");
  const evDate = readFields(form("accidente"), fd({ "f.kind": "Incidente", "f.date": "2026-03-31", "f.place": "P", "f.description": "x", "f.severity": "Leve" }));
  assert.equal(evDate.date, "2026-03-31");
  assert.throws(() => readFields(form("accidente"), fd({ "f.kind": "Incidente", "f.date": "31/03/2026", "f.place": "P", "f.description": "x", "f.severity": "Leve" })), /fecha válida/);
  console.log("3. fechas en hora de Colombia (servidor en UTC): ok");

  // ── Empresas ──
  const orgA = await prisma.organization.create({ data: { slug: SLUGS[0], name: "SST Deep A", status: "ACTIVE" } });
  const orgB = await prisma.organization.create({ data: { slug: SLUGS[1], name: "SST Deep B", status: "ACTIVE" } });
  const actor = "user-sst-deep";
  const a: ExecContext = { orgId: orgA.id, db: tenantDb(orgA.id), actorId: actor };
  const b: ExecContext = { orgId: orgB.id, db: tenantDb(orgB.id), actorId: actor };
  const Y = 2025;
  // Talento humano guarda ingreso y retiro como días a medianoche UTC
  const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
  const emps = await Promise.all([
    a.db.employee.create({ data: { organizationId: a.orgId, name: "Ana", hireDate: day(`${Y - 1}-01-01`) } }),
    a.db.employee.create({ data: { organizationId: a.orgId, name: "Luis", hireDate: day(`${Y - 1}-01-01`) } }),
    a.db.employee.create({ data: { organizationId: a.orgId, name: "Marta", hireDate: day(`${Y}-03-31`) } }), // entra el último día de marzo
    a.db.employee.create({ data: { organizationId: a.orgId, name: "Pedro", hireDate: day(`${Y - 1}-01-01`), terminationDate: day(`${Y}-03-01`), status: "TERMINATED" } }), // sale el 1 de marzo
  ]);
  const empRows = await a.db.employee.findMany({ select: { hireDate: true, terminationDate: true, status: true } });
  assert.equal(workersIn(empRows, new Date("2025-03-01T05:00:00Z"), new Date("2025-04-01T04:59:59Z")), 4, "marzo: cuenta a quien entra el 31 y a quien sale el 1");
  assert.equal(workersIn(empRows, new Date("2025-02-01T05:00:00Z"), new Date("2025-03-01T04:59:59Z")), 3);
  assert.equal(workersIn(empRows, new Date("2025-04-01T05:00:00Z"), new Date("2025-05-01T04:59:59Z")), 3);

  // ── 4. Indicadores (Res. 0312 art. 30) que cuadran con los registros ──
  const acc = (date: string, extra: Record<string, unknown>) => createRecord({ ...a, actorId: null }, "accidente", { data: { kind: "Accidente de trabajo", date, place: "Planta", description: `Evento ${date} ${JSON.stringify(extra)}`, severity: "Leve", ...extra } });
  await acc(`${Y}-03-31`, { disabilityDays: 3, chargedDays: 0 }); // último día de marzo
  await acc(`${Y}-04-01`, { disabilityDays: 2 });
  await acc(`${Y}-04-15`, { severity: "Mortal", chargedDays: 6000 });
  await acc(`${Y}-04-20`, { kind: "Incidente" });
  await acc(`${Y}-06-10`, { kind: "Enfermedad laboral", newCase: "Sí" });
  await acc(`${Y}-07-10`, { kind: "Enfermedad laboral", newCase: "No" });
  const oldOpen = await acc(`${Y - 1}-05-10`, { kind: "Enfermedad laboral", newCase: "Sí" }); // caso antiguo abierto
  // Caso antiguo con alta antes del año: no cuenta (cerrar el reporte ya no basta: cuenta la fecha de alta del caso)
  const oldClosed = await acc(`${Y - 1}-06-10`, { kind: "Enfermedad laboral", newCase: "Sí", caseEnd: `${Y - 1}-12-15` });
  await setRecordStatus(a, oldClosed.id, "closed");
  await createRecord({ ...a, actorId: null }, "ausentismo", { data: { employee: emps[0].id, origin: "Enfermedad general", from: `${Y}-03-30`, days: 4 } }); // 30-31 mar + 1-2 abr
  await createRecord({ ...a, actorId: null }, "ausentismo", { data: { employee: emps[1].id, origin: "Licencia de maternidad o paternidad", from: `${Y}-03-02`, days: 10 } }); // no cuenta
  assert.equal((await a.db.sstRecord.findFirstOrThrow({ where: { formKey: "accidente", title: { contains: `${Y}-03-31` } } })).date.toISOString(), `${Y}-03-31T17:00:00.000Z`, "el día se guarda a mediodía de Colombia");
  const recs = await a.db.sstRecord.findMany({ where: { date: { lt: new Date(`${Y + 1}-01-01T05:00:00Z`) } }, select: { formKey: true, date: true, data: true, status: true } });
  const ind = indicators(recs, empRows, Y);
  const [mar, apr] = [ind.months[2], ind.months[3]];
  assert.deepEqual([mar.workers, mar.accidents, mar.frequency, mar.daysLost, mar.severity], [4, 1, 25, 1, 25], "marzo: 1 AT / 4 trabajadores; de la incapacidad del 31 solo 1 día cae en marzo (Res. 0312 art. 30)");
  assert.deepEqual([apr.workers, apr.accidents, apr.frequency, apr.daysLost], [3, 2, 66.67, 6004], "abril: 2 AT / 3 trabajadores; 2 días del AT del 31 de marzo + 2 del 1 de abril + cargados 6000");
  assert.equal(mar.absenceDays, 2, "ausentismo 30 y 31 de marzo (la licencia no cuenta)");
  assert.equal(apr.absenceDays, 2, "ausentismo 1 y 2 de abril");
  assert.equal(mar.scheduled, 20 * 4, "marzo de 2025: 21 días de lunes a viernes menos el festivo del 24 (San José) × 4 trabajadores");
  assert.equal(mar.absenteeism, Math.round((2 / 80) * 100 * 100) / 100);
  assert.equal(ind.accidents, 3);
  assert.equal(ind.fatal, 1);
  assert.equal(ind.mortality, 33.33, "1 mortal de 3 AT");
  assert.equal(ind.incidents, 1);
  assert.equal(ind.elCases, 3, "prevalencia: 2 del año + 1 antiguo activo (el que tuvo alta antes del año no)");
  assert.equal(ind.elNew, 1, "incidencia: solo los casos nuevos del año");
  assert.equal(ind.prevalence, Math.round((3 / (37 / 12)) * 100000 * 100) / 100, "3 casos / promedio de 37 ÷ 12 trabajadores × 100.000");
  // Anular saca el registro de los indicadores
  await voidRecord(a, oldOpen.id, "Caso registrado por error");
  assert.equal(indicators(await a.db.sstRecord.findMany({ select: { formKey: true, date: true, data: true, status: true } }), empRows, Y).elCases, 2);
  console.log("4. indicadores: frecuencia, severidad, mortalidad, ausentismo, prevalencia e incidencia: ok");

  // ── 5. Doble clic y guardados simultáneos ──
  const pel = { process: "Bodega", activity: "Cargue", hazardClass: "Biomecánico", hazardDescription: "Cajas", nd: "6", ne: "3", nc: "25" };
  const [p1, p2] = await Promise.all([createRecord(a, "peligro", { data: pel }), createRecord(a, "peligro", { data: pel })]);
  assert.equal(p1.id, p2.id, "doble clic con los mismos datos: un solo registro");
  const again = await createRecord(a, "peligro", { data: { ...pel } });
  assert.equal(again.id, p1.id, "reenvío inmediato del mismo formulario no duplica");
  const many = await Promise.all([1, 2, 3, 4].map((n) => createRecord(a, "peligro", { data: { ...pel, hazardDescription: `Peligro ${n}` } })));
  const codes = (await a.db.sstRecord.findMany({ where: { formKey: "peligro" }, select: { code: true } })).map((x) => x.code);
  assert.equal(codes.length, 5);
  assert.equal(new Set(codes).size, 5, `consecutivos únicos con guardados simultáneos: ${codes.join(", ")}`);
  assert.ok(many.every((m) => m.id !== p1.id));
  // Otra persona con los mismos datos sí crea su registro
  const other = await createRecord({ ...a, actorId: "otra-persona" }, "peligro", { data: pel });
  assert.notEqual(other.id, p1.id);

  const ans = Object.fromEntries(STANDARDS_7.map((s) => [s.code, Number(s.code) <= 5 ? "cumple" as const : "no_cumple" as const]));
  const [e1, e2] = await Promise.all([saveEvaluation(a, { tier: "7", answers: ans, notes: {} }), saveEvaluation(a, { tier: "7", answers: ans, notes: {} })]);
  assert.equal(e1.rec.id, e2.rec.id, "autoevaluación con doble clic: una sola");
  assert.equal((e1.rec.data as { year: number }).year, coYear());
  assert.equal(e1.score.failing.length, 2);
  const [n1, n2] = await Promise.all([improvementPlan(a, e1.rec.id, "Responsable SST", `${Y + 1}-06-30`), improvementPlan(a, e1.rec.id, "Responsable SST", `${Y + 1}-06-30`)]);
  assert.equal(n1 + n2, 2, "plan de mejoramiento con doble clic: una acción por ítem");
  assert.equal(await a.db.sstRecord.count({ where: { formKey: "accion" } }), 2);
  const action = await a.db.sstRecord.findFirstOrThrow({ where: { formKey: "accion" } });
  assert.equal(coDay(action.dueDate!), `${Y + 1}-06-30`);
  assert.equal((action.data as Record<string, string>).date, coDay(), "la acción queda con la fecha de hoy en Colombia");
  await assert.rejects(() => improvementPlan(a, e1.rec.id, "X", "30/06/2026"), /fecha límite/);
  console.log("5. doble clic: registros, autoevaluación y plan de mejoramiento sin duplicados; consecutivos únicos: ok");

  // ── 6. Estados, firmas y anulación ──
  await assert.rejects(() => setRecordStatus(a, p1.id, "closed"), /no se cierra/, "la matriz de peligros no se cierra");
  await assert.rejects(() => setRecordStatus(a, e1.rec.id, "open"), /no se abre/);
  await voidRecord(a, other.id, "Duplicado de otra persona");
  const sig = fd({ "sig.reporter": "data:image/png;base64,AAAA", "sig.reporter.name": "Ana" });
  await assert.rejects(() => addSignatures(a, oldOpen.id, sig), /anulado/, "no se firma un registro anulado");
  const live = await a.db.sstRecord.findFirstOrThrow({ where: { formKey: "accidente", status: "open" } });
  await addSignatures(a, live.id, sig);
  await assert.rejects(() => updateRecord(a, oldOpen.id, { data: {} }), /anulado/);
  console.log("6. cierre solo de formatos cerrables, firmas y anulados: ok");

  // ── 7. Confidencialidad ──
  const exam = await createRecord(a, "examen", { data: { employee: emps[0].id, kind: "Periódica programada", date: `${Y}-05-01`, ips: "IPS", concept: "Con recomendaciones", restrictions: "Dato médico" } });
  const ev = await prisma.domainEvent.findFirstOrThrow({ where: { organizationId: a.orgId, entityId: exam.id } });
  assert.ok(!JSON.stringify(ev.payload).includes("Ana"), "el evento de un formato confidencial no lleva el nombre del trabajador");
  const evPel = await prisma.domainEvent.findFirstOrThrow({ where: { organizationId: a.orgId, entityId: p1.id } });
  assert.equal((evPel.payload as Record<string, string>).title, "Cajas");
  const reader = { can: (p: string) => p === "sst.read" } as unknown as OrgContext;
  const doctor = { can: (p: string) => ["sst.read", "sst.confidential"].includes(p) } as unknown as OrgContext;
  assert.equal(canSee(reader, "examen"), false);
  assert.equal(canSee(reader, "accidente"), true);
  assert.deepEqual(hiddenForms(reader).sort(), FORMS.filter((f) => f.sensitive).map((f) => f.key).sort());
  assert.equal(canSee(doctor, "ausentismo"), true);
  console.log("7. confidencialidad de exámenes, ausentismo y convivencia: ok");

  // ── 8. Aislamiento entre empresas ──
  await assert.rejects(() => updateRecord(b, live.id, { data: {} }));
  await assert.rejects(() => voidRecord(b, live.id, "Intento ajeno"));
  await assert.rejects(() => setRecordStatus(b, live.id, "closed"));
  await assert.rejects(() => addSignatures(b, live.id, sig));
  await assert.rejects(() => improvementPlan(b, e1.rec.id, "X", `${Y}-12-31`));
  await assert.rejects(() => createRecord(b, "examen", { data: { employee: emps[0].id, kind: "Egreso", date: `${Y}-05-01`, ips: "IPS", concept: "Sin recomendaciones ni restricciones" } }), /no pertenecen/);
  assert.equal(await b.db.sstRecord.count(), 0);
  const bp = await createRecord(b, "peligro", { data: pel });
  assert.equal(bp.code, "PEL-0001", "cada empresa lleva su propio consecutivo");
  assert.equal((await b.db.sstRecord.findMany({ where: { formKey: EVAL_KEY } })).length, 0);

  // ── 9. Plazos legales con fechas de Colombia ──
  const alerts = computeLegalAlerts(await a.db.sstRecord.findMany(), await a.db.employee.findMany({ select: { id: true, name: true, terminationDate: true } }), new Date(`${Y}-03-20T12:00:00Z`));
  const egreso = alerts.find((x) => x.kind === "egreso" && x.employeeId === emps[3].id)!;
  assert.match(egreso.detail, /1\/3\/2025/, "la fecha de retiro no se corre al día anterior");
  assert.equal(egreso.due.toISOString(), "2025-03-08T04:59:59.000Z", "retiro el sábado 1 de marzo + 5 días hábiles: vence el viernes 7 al terminar el día en Colombia");
  console.log("8-9. aislamiento entre empresas y plazos legales: ok");
  console.log("✓ SG-SST a fondo");
}

main().then(cleanup).catch(async (e) => { console.error(e); await cleanup(); process.exit(1); }).finally(() => prisma.$disconnect());
