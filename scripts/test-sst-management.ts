// El servidor de producción corre en UTC: la prueba también, para comprobar que todo se calcula en hora de Colombia
process.env.TZ = "UTC";
import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { parseCo } from "@/lib/apps/sst/dates";
import { computeLegalAlerts, createRecord, setRecordStatus } from "@/lib/apps/sst/engine";
import {
  autoValues, budgetToDate, compositionIssues, efficacyOf, efficacyOk, getBudget, indicatorBoard, loadTemplate, managementAlerts,
  meetsGoal, monthStats, monthSummary, PROGRAM_KEY, quarterAnalysis, rangeStats, readProgram, removeBudgetItem, saveBudgetItem,
  setEfficacy, setExecution, updateIndicator, updateProgram, upTo, type ProgramData,
} from "@/lib/apps/sst/management";
import { INDICATOR_TEMPLATE, PLAN_TEMPLATE, PROGRAM_TEMPLATE, TRAINING_TEMPLATE } from "@/lib/apps/sst/template";

/**
 * Gestión del SG-SST (adaptada de la herramienta de Calidad · SST v4): plantilla base sin duplicados, programas con
 * cumplimiento solo sobre lo programado, cubrimiento, eficacia y análisis trimestral, presupuesto, indicadores
 * automáticos y manuales, composición de comités, alertas, acta precargada y aislamiento entre empresas.
 */
const SLUGS = ["test-sst-mgmt-a", "test-sst-mgmt-b"];
const YEAR = 2025; // año cerrado: todos los meses cuentan
const NOW = parseCo("2026-02-10")!;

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

async function main() {
  await cleanup();
  const [A, B] = [await prisma.organization.create({ data: { slug: SLUGS[0], name: "SST Gestión A", status: "ACTIVE" } }), await prisma.organization.create({ data: { slug: SLUGS[1], name: "SST Gestión B", status: "ACTIVE" } })];
  const ctx: ExecContext = { orgId: A.id, db: tenantDb(A.id), actorId: null };
  const ctxB: ExecContext = { orgId: B.id, db: tenantDb(B.id), actorId: null };
  // 20 trabajadores todo el año
  await prisma.employee.createMany({ data: Array.from({ length: 20 }, (_, i) => ({ organizationId: A.id, name: `Trabajador ${i + 1}`, hireDate: new Date(Date.UTC(2020, 0, 1)), status: "ACTIVE" })) });

  // ── 1. Plantilla base: genérica, completa y sin duplicar ──
  const tplText = JSON.stringify([PLAN_TEMPLATE, INDICATOR_TEMPLATE, PROGRAM_TEMPLATE, TRAINING_TEMPLATE]);
  assert.ok(!/kliniu|britek|KL-SG/i.test(tplText), "la plantilla no lleva datos de un cliente");
  const r1 = await loadTemplate(ctx, YEAR);
  const planRows = PLAN_TEMPLATE.reduce((a, x) => a + x.months.length, 0) + TRAINING_TEMPLATE.length;
  assert.deepEqual(r1, { plan: planRows, indicators: 15, budget: 22, programs: 5 });
  assert.equal(await ctx.db.sstRecord.count({ where: { formKey: "plan" } }), planRows);
  const r2 = await loadTemplate(ctx, YEAR);
  assert.deepEqual(r2, { plan: "existing", indicators: "existing", budget: "existing", programs: "existing" }, "repetir no duplica");
  const codes = (await ctx.db.sstRecord.findMany({ where: { formKey: "plan" }, select: { code: true } })).map((c) => c.code);
  assert.equal(new Set(codes).size, codes.length, "consecutivos únicos");
  const dec = await ctx.db.sstRecord.findFirst({ where: { formKey: "plan", data: { path: ["scheduled"], equals: `${YEAR}-12-31` } } });
  assert.ok(dec, "las actividades vencen el último día de su mes");

  // ── 2. Programas: cumplimiento solo sobre lo programado ──
  const progRec = (await ctx.db.sstRecord.findMany({ where: { formKey: PROGRAM_KEY } })).find((r) => (r.data as unknown as ProgramData).order === 1)!;
  let p = progRec.data as unknown as ProgramData;
  assert.equal(p.efficacyType, "conteo", "hábitos saludables mide accidentes por hábitos (< 1)");
  const [a1, a2] = p.activities.filter((a) => a.months.includes(1));
  const notJan = p.activities.find((a) => !a.months.includes(1))!;
  await setExecution(ctx, progRec.id, a1.id, 1, { date: `${YEAR}-01-20`, participants: 15, population: 20 });
  await setExecution(ctx, progRec.id, notJan.id, 1, { date: `${YEAR}-01-21`, participants: 5, population: 20 });
  p = (await ctx.db.sstRecord.findUniqueOrThrow({ where: { id: progRec.id } })).data as unknown as ProgramData;
  const jan = monthStats(p, 1);
  assert.equal(jan.executed, 1);
  assert.equal(jan.extra, 1, "lo ejecutado sin programar se informa aparte");
  assert.equal(jan.compliance, 1 / jan.programmed, "y no sube el cumplimiento");
  assert.equal(jan.coverage, 20 / 40);
  assert.ok(a2, "enero tiene al menos dos actividades programadas");
  // Validaciones
  await assert.rejects(setExecution(ctx, progRec.id, a1.id, 2, { date: "2099-01-01" }), /futura/);
  await assert.rejects(setExecution(ctx, progRec.id, a1.id, 2, { date: `${YEAR}-02-02`, participants: 30, population: 20 }), /más que la población/);
  await assert.rejects(setExecution(ctx, progRec.id, "no-existe", 2, { date: `${YEAR}-02-02` }), /no existe/);
  await assert.rejects(setExecution(ctx, progRec.id, a1.id, 13, { date: `${YEAR}-02-02` }), /Mes inválido/);
  // Dos ejecuciones a la vez no se pisan
  await Promise.all([
    setExecution(ctx, progRec.id, a2.id, 1, { date: `${YEAR}-01-22` }),
    setExecution(ctx, progRec.id, a1.id, 4, { date: `${YEAR}-04-02` }),
  ]);
  p = (await ctx.db.sstRecord.findUniqueOrThrow({ where: { id: progRec.id } })).data as unknown as ProgramData;
  assert.ok(p.exec[a2.id]?.["1"] && p.exec[a1.id]?.["4"] && p.exec[a1.id]?.["1"], "guardados simultáneos conservan ambos cambios");
  // Desmarcar
  await setExecution(ctx, progRec.id, a1.id, 4, null);
  p = (await ctx.db.sstRecord.findUniqueOrThrow({ where: { id: progRec.id } })).data as unknown as ProgramData;
  assert.equal(p.exec[a1.id]["4"], undefined);
  // No se borra una actividad con ejecuciones
  const fd = new FormData();
  for (const [k, v] of Object.entries({ name: p.name, efficacyType: p.efficacyType })) fd.append(k, String(v));
  for (const a of p.activities.filter((x) => x.id !== a1.id)) { fd.append("act.id", a.id); fd.append("act.activity", a.activity); fd.append("act.owner", a.owner); for (const m of a.months) fd.append(`act.m.${a.id}`, String(m)); }
  await assert.rejects(updateProgram(ctx, progRec.id, fd), /tiene ejecuciones/);
  assert.throws(() => readProgram(new FormData()), /nombre del programa/);

  // Eficacia: conteo (accidentes por hábitos < 1) y razón
  await setEfficacy(ctx, progRec.id, { 1: { n: 0, d: null }, 2: { n: 1, d: null } });
  p = (await ctx.db.sstRecord.findUniqueOrThrow({ where: { id: progRec.id } })).data as unknown as ProgramData;
  assert.equal(efficacyOf(p, [1]), 0);
  assert.equal(efficacyOk(p, efficacyOf(p, [1])), true);
  assert.equal(efficacyOk(p, efficacyOf(p, [1, 2])), false, "un accidente por hábitos incumple < 1");
  const razonRec = (await ctx.db.sstRecord.findMany({ where: { formKey: PROGRAM_KEY } })).find((r) => (r.data as unknown as ProgramData).efficacyType === "razon")!;
  await assert.rejects(setEfficacy(ctx, razonRec.id, { 3: { n: 5, d: 4 } }), /no puede superar/);
  await setEfficacy(ctx, razonRec.id, { 3: { n: 9, d: 10 } });
  const pr = (await ctx.db.sstRecord.findUniqueOrThrow({ where: { id: razonRec.id } })).data as unknown as ProgramData;
  assert.equal(efficacyOk(pr, efficacyOf(pr, [3])), true, "9 de 10 cumple la meta de 90 %");

  // Análisis trimestral: tendencia frente al trimestre anterior con programación
  const qs: ProgramData = { ...p, goalCompliance: 95, exec: {}, analysis: {}, activities: [{ id: "x", activity: "X", owner: "", months: [1, 4] }, { id: "y", activity: "Y", owner: "", months: [1, 4] }] };
  qs.exec = { x: { 1: { date: "2025-01-01" }, 4: { date: "2025-04-01" } }, y: { 4: { date: "2025-04-01" } } };
  assert.equal(quarterAnalysis(qs, 0).result, 0.5);
  assert.equal(quarterAnalysis(qs, 1).trend, "Mejora");
  assert.equal(quarterAnalysis(qs, 1).meets, true);
  assert.equal(quarterAnalysis(qs, 2).result, null, "sin programación no hay resultado");
  assert.equal(rangeStats(qs, upTo(12)).compliance, 3 / 4);

  // ── 3. Presupuesto ──
  const budget = await getBudget(ctx.db, YEAR);
  assert.equal(budget!.data.items.length, 22);
  assert.ok(budget!.data.items.every((i) => i.planned.every((v) => v === 0)), "la plantilla no trae montos");
  const item = budget!.data.items[0];
  await saveBudgetItem(ctx, YEAR, { id: item.id, category: item.category, item: item.item, planned: [100, 100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], spent: [100, 50, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
  await assert.rejects(saveBudgetItem(ctx, YEAR, { category: "X", item: "Malo", planned: [-1], spent: [] }), /negativos/);
  await assert.rejects(removeBudgetItem(ctx, YEAR, item.id), /ejecución registrada/);
  const b = (await getBudget(ctx.db, YEAR))!.data;
  assert.deepEqual(budgetToDate(b, 2), { planned: 200, spent: 150, pct: 0.75 });

  // ── 4. Indicadores: automáticos y manuales ──
  // Estructura: enero tiene N actividades de estructura; cerramos una
  const estrJan = await ctx.db.sstRecord.findMany({ where: { formKey: "plan", data: { path: ["group"], equals: "Estructura" }, date: { gte: parseCo(`${YEAR}-01-01`)!, lt: parseCo(`${YEAR}-02-01`)! } } });
  await setRecordStatus(ctx, estrJan[0].id, "closed");
  // Un accidente en marzo
  await createRecord(ctx, "accidente", { data: { kind: "Accidente de trabajo", date: `${YEAR}-03-10`, place: "Bodega", description: "Caída", severity: "Leve", disabilityDays: "2" } });
  const board = await indicatorBoard(ctx, YEAR, NOW);
  assert.equal(board.length, 15);
  const byName = (n: string) => board.find((r) => r.data.name === n)!;
  const estr = byName("Estructura SG-SST");
  assert.equal(estr.values[0], Math.round((1 / estrJan.length) * 10000) / 100);
  assert.equal(estr.meets, false, "estructura bajo 100 % incumple");
  assert.equal(byName("Presupuesto").values[0], 100);
  assert.equal(byName("Presupuesto").values[1], 50);
  assert.equal(byName("Índice de frecuencia").values[2], 5, "1 accidente ÷ 20 trabajadores × 100");
  assert.equal(byName("Índice de frecuencia").values[3], 0);
  assert.equal(byName("Proporción de accidentes de trabajo mortales").values[11], 0);
  // Manual
  const manual = byName("Desempeño de personal");
  const f = new FormData();
  for (const [k, v] of Object.entries({ name: manual.data.name, goal: "80", op: ">=", unit: "pct", "v.12": "75" })) f.append(k, v);
  await updateIndicator(ctx, manual.id, f);
  const after = (await indicatorBoard(ctx, YEAR, NOW)).find((r) => r.id === manual.id)!;
  assert.deepEqual(after.last, { month: 12, value: 75 });
  assert.equal(after.meets, false);
  assert.equal(meetsGoal({ op: "<", goal: 3 }, 2.9), true);
  assert.equal(meetsGoal({ op: "<=", goal: 0 }, 0), true);
  // Un año futuro no tiene datos
  assert.ok(autoValues("presupuesto", 2099, { plan: [], budget: b, events: [], emps: [] }, NOW).every((v) => v == null));

  // ── 5. Comités: composición según trabajadores ──
  const m = (name: string, side: string, role: string, position = "") => ({ name, side, role, position });
  assert.match(compositionIssues("Vigía de SST", [], 25).join(" "), /corresponde un COPASST/);
  const ok20 = [m("A", "Empleador", "Principal", "Presidente"), m("B", "Empleador", "Suplente"), m("C", "Trabajadores", "Principal", "Secretario"), m("D", "Trabajadores", "Suplente")];
  assert.deepEqual(compositionIssues("COPASST", ok20, 20), []);
  assert.match(compositionIssues("COPASST", ok20, 60).join(" "), /principales del empleador: hay 1, se requieren 2/);
  assert.match(compositionIssues("COPASST", ok20.slice(1), 20).join(" "), /presidente/);
  assert.deepEqual(compositionIssues("Comité de Convivencia Laboral", ok20, 15), []);
  assert.match(compositionIssues("Comité de Convivencia Laboral", ok20, 25).join(" "), /se requieren 2/);

  // ── 6. Alertas de gestión ──
  const accDate = parseCo("2026-02-05")!;
  const alerts = managementAlerts({
    year: 2026, workers: 20,
    programs: [{ id: "p1", data: { ...qs, name: "Prog bajo", activities: [{ id: "x", activity: "X", owner: "", months: [1] }], exec: {} } }],
    budget: { year: 2026, goal: 90, items: [{ id: "i", category: "c", item: "i", planned: [100, 100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], spent: [10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }] },
    board: [], planCount: 10,
    actas: [],
    accidents: [{ id: "a", code: "ACC-0009", date: accDate, data: { kind: "Accidente de trabajo", severity: "Grave" } }],
    committees: [{ id: "c", date: parseCo("2025-06-01")!, data: { committee: "COPASST", members: ok20 } }],
  }, NOW);
  const titles = alerts.map((a) => a.title).join(" | ");
  assert.match(titles, /«Prog bajo» va bajo la meta/);
  assert.match(titles, /Presupuesto SST por debajo/);
  // La reunión extraordinaria del COPASST es un plazo legal: pasó de managementAlerts a legalAlerts (revisión dic. 2026)
  assert.doesNotMatch(titles, /extraordinaria/);
  const acc9 = { id: "a", code: "ACC-0009", formKey: "accidente", date: accDate, status: "open", data: { kind: "Accidente de trabajo", severity: "Grave", arlReported: "x", ministryReported: "x" }, employeeId: null, title: "x" };
  assert.match(computeLegalAlerts([acc9], [], NOW).map((a) => a.title).join(" | "), /ACC-0009: reunión extraordinaria/);
  const acta = { id: "b", code: "COP-0001", formKey: "acta-copasst", date: parseCo("2026-02-07")!, status: "open", data: { kind: "Extraordinaria" }, employeeId: null, title: "1" };
  assert.doesNotMatch(computeLegalAlerts([acc9, acta], [], NOW).map((a) => a.title).join(" | "), /extraordinaria/, "con el acta extraordinaria no hay alerta");
  assert.match(titles, /COPASST: meses sin acta/);
  assert.doesNotMatch(titles, /conformación no cumple/, "comité bien conformado");
  const held = managementAlerts({ year: 2026, workers: 20, programs: [], budget: null, board: [], planCount: 10, actas: [{ date: parseCo("2026-02-07")!, data: { kind: "Extraordinaria" } }, { date: parseCo("2026-01-15")!, data: { kind: "Ordinaria" } }], accidents: [{ id: "a", code: "ACC-0009", date: accDate, data: { kind: "Accidente de trabajo", severity: "Grave" } }], committees: [{ id: "c", date: parseCo("2025-06-01")!, data: { committee: "COPASST", members: ok20 } }] }, NOW);
  assert.doesNotMatch(held.map((a) => a.title).join(" "), /extraordinaria|meses sin acta/, "con las actas al día no hay alerta");

  // ── 7. Acta precargada ──
  const summary = await monthSummary(ctx, YEAR, 1, NOW);
  assert.match(summary, /Plan de trabajo: 1 de \d+ actividades programadas en enero ejecutadas/);
  assert.match(summary, /Presupuesto ejecutado: 100 %/);
  assert.match(summary, /Programas de gestión/);
  const march = await monthSummary(ctx, YEAR, 3, NOW);
  assert.match(march, /Accidentes de trabajo: 1\./);

  // ── 8. Aislamiento: otra empresa no toca ni ve lo de A ──
  await assert.rejects(setExecution(ctxB, progRec.id, a1.id, 5, { date: `${YEAR}-05-05` }), /No se encontró/);
  assert.equal(await getBudget(ctxB.db, YEAR), null);
  assert.equal((await indicatorBoard(ctxB, YEAR, NOW)).length, 0);
  await assert.rejects(removeBudgetItem(ctxB, YEAR, item.id), /No hay presupuesto/);

  await cleanup();
  console.log("✓ Gestión del SG-SST: plantilla, programas, presupuesto, indicadores, comités, alertas y actas");
}

main().catch(async (e) => { console.error(e); await cleanup().catch(() => {}); process.exit(1); }).finally(() => prisma.$disconnect());
