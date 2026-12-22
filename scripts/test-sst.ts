import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { FORMS } from "@/lib/apps/sst/catalog";
import { coDay } from "@/lib/apps/sst/dates";
import { ITEMS_60, STANDARDS_21, STANDARDS_7, scoreEvaluation, itemsFor } from "@/lib/apps/sst/standards";
import { addBusinessDays, createRecord, improvementPlan, indicators, computeLegalAlerts, readEvaluation, readFields, riskOf, saveEvaluation, setRecordStatus, updateRecord, voidRecord } from "@/lib/apps/sst/engine";

/** SG-SST: catálogo, tabla de la Res. 0312, GTC 45, formatos, indicadores, plan de mejoramiento y aislamiento entre empresas. */
const SLUGS = ["test-sst-a", "test-sst-b"];
async function cleanup() {
  const orgs = await prisma.organization.findMany({ where: { slug: { in: SLUGS } } });
  for (const { id } of orgs) for (const m of ["sstRecord", "employee", "domainEvent", "auditLog"] as const) await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({ where: { organizationId: id } });
  await prisma.organization.deleteMany({ where: { slug: { in: SLUGS } } });
}
const fd = (o: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) for (const x of [v].flat()) f.append(k, x);
  return f;
};

async function main() {
  await cleanup();
  // Catálogo y tabla de valores
  assert.equal(ITEMS_60.length, 60, "60 ítems en la tabla de valores");
  assert.equal(Math.round(ITEMS_60.reduce((a, i) => a + i.weight, 0) * 100) / 100, 100, "la tabla suma 100");
  assert.equal(STANDARDS_7.length, 7);
  assert.equal(STANDARDS_21.length, 21);
  const codes = new Set(ITEMS_60.map((i) => i.code));
  for (const s of [...STANDARDS_7, ...STANDARDS_21]) for (const c of s.covers) assert.ok(codes.has(c), `estándar ${s.code} cubre ítem existente ${c}`);
  assert.equal(new Set(FORMS.map((f) => f.key)).size, FORMS.length, "claves de formato únicas");
  assert.equal(new Set(FORMS.map((f) => f.prefix)).size, FORMS.length, "prefijos únicos");
  for (const f of FORMS) {
    assert.ok(f.fields.some((x) => x.key === f.titleField), `${f.key}: titleField existe`);
    if (f.dateField) assert.ok(f.fields.some((x) => x.key === f.dateField), `${f.key}: dateField existe`);
    if (f.dueField) assert.ok(f.fields.some((x) => x.key === f.dueField), `${f.key}: dueField existe`);
  }

  // Normas vigentes: Res. 1843/2025 prohíbe «no apto»; formatos de salud son confidenciales; soportes se conservan 20 años
  const allOptions = FORMS.flatMap((f) => f.fields.flatMap((x) => ("options" in x ? x.options.map((o) => o.label) : [])));
  assert.ok(!allOptions.some((l) => /no apto/i.test(l)), "ningún formato ofrece «no apto»");
  assert.ok(!FORMS.some((f) => /2346|652\/2012/.test(f.norm)), "no se citan normas derogadas");
  for (const k of ["examen", "ausentismo", "queja-ccl"]) assert.ok(FORMS.find((f) => f.key === k)?.sensitive, `${k} es confidencial`);
  for (const k of ["examen", "epp", "capacitacion", "accidente", "investigacion"]) assert.ok(FORMS.find((f) => f.key === k)?.retain20, `${k} se conserva 20 años`);
  assert.equal(ITEMS_60.find((i) => i.code === "4.1.3")?.weight, 3);

  // Puntaje
  const all = (a: "cumple" | "no_cumple") => Object.fromEntries(itemsFor("60").map((i) => [i.code, a]));
  assert.equal(scoreEvaluation("60", all("cumple")).score, 100);
  assert.equal(scoreEvaluation("60", all("no_cumple")).band, "critico");
  const s7 = scoreEvaluation("7", { "1": "cumple", "2": "cumple", "3": "cumple", "4": "cumple", "5": "cumple", "6": "no_cumple", "7": "cumple" });
  assert.equal(s7.score, 92, "7 estándares: solo resta el peso de los ítems que cubre el que no cumple (4.1.1 + 4.1.2 = 8)");
  assert.equal(s7.band, "aceptable");
  assert.equal(scoreEvaluation("60", { ...all("cumple"), "5.1.1": "no_cumple", "5.1.2": "no_cumple", "4.1.4": "no_cumple", "1.2.3": "no_cumple" }).score, 84, "84 % es moderadamente aceptable");
  assert.equal(scoreEvaluation("60", { ...all("cumple"), "5.1.1": "no_cumple", "5.1.2": "no_cumple", "4.1.4": "no_cumple", "1.2.3": "no_cumple" }).band, "moderado");

  // GTC 45
  assert.deepEqual(pick(riskOf({ nd: "6", ne: "3", nc: "25" })), { np: 18, nr: 450, level: "II" });
  assert.deepEqual(pick(riskOf({ nd: "10", ne: "4", nc: "100" })), { np: 40, nr: 4000, level: "I" });
  assert.deepEqual(pick(riskOf({ nd: "2", ne: "1", nc: "10" })), { np: 2, nr: 20, level: "IV" });
  assert.deepEqual(pick(riskOf({ nd: "0", ne: "2", nc: "60" })), { np: 0, nr: 0, level: "IV" });

  // Organizaciones
  const orgA = await prisma.organization.create({ data: { slug: SLUGS[0], name: "SST A", status: "ACTIVE" } });
  const orgB = await prisma.organization.create({ data: { slug: SLUGS[1], name: "SST B", status: "ACTIVE" } });
  const a: ExecContext = { orgId: orgA.id, db: tenantDb(orgA.id), actorId: null };
  const b: ExecContext = { orgId: orgB.id, db: tenantDb(orgB.id), actorId: null };
  const y = new Date().getFullYear() - 1;
  const emps = await Promise.all(["Ana", "Luis", "Marta", "Pedro"].map((name) => a.db.employee.create({ data: { organizationId: a.orgId, name, hireDate: new Date(y - 1, 0, 1) } })));
  const outsider = await b.db.employee.create({ data: { organizationId: b.orgId, name: "Ajeno" } });

  // Formulario: obligatorios, números, filas y lista de verificación
  const epp = FORMS.find((f) => f.key === "epp")!;
  assert.throws(() => readFields(epp, fd({ "f.date": `${y}-02-01` })), /Trabajador|Motivo/);
  const data = readFields(epp, fd({
    "f.employee": emps[0].id, "f.date": `${y}-02-01`, "f.reason": "Ingreso", "f.instructed": "Sí",
    "f.items.0.item": "Casco", "f.items.0.qty": "1", "f.items.1.item": "", "f.items.1.qty": "", "f.items.2.item": "Guantes",
  }));
  assert.deepEqual(data.items, [{ item: "Casco", qty: "1" }, { item: "Guantes" }], "filas vacías se descartan");
  const rec = await createRecord(a, "epp", { data });
  assert.equal(rec.code, "EPP-0001");
  assert.equal(rec.title, "Ana", "el título de un formato por trabajador es su nombre");
  assert.equal(rec.employeeId, emps[0].id);
  assert.equal((await createRecord(a, "epp", { data })).code, "EPP-0002", "consecutivo por formato");
  await assert.rejects(() => createRecord(a, "epp", { data: { ...data, employee: outsider.id } }), /no pertenecen/, "no acepta trabajadores de otra empresa");
  const ins = FORMS.find((f) => f.key === "inspeccion")!;
  const insData = readFields(ins, fd({ "f.kind": "Extintores", "f.area": "Bodega", "f.date": `${y}-03-01`, "f.inspector": "Ana", "f.checklist.3": "NC", "f.checklist.3.obs": "Vencido", "f.checklist.0": "C" }));
  assert.deepEqual(insData.checklist, { 0: { a: "C" }, 3: { a: "NC", obs: "Vencido" } });

  // Edición y cierre
  const act = await createRecord(a, "accion", { data: { kind: "Correctiva", origin: "Inspección", date: `${y}-03-02`, description: "Recargar extintor", action: "Recarga", owner: "Luis", dueDate: `${y}-03-15` } });
  assert.equal(act.dueDate?.getDate(), 15);
  await setRecordStatus(a, act.id, "closed");
  await assert.rejects(() => updateRecord(a, act.id, { data: act.data as Record<string, unknown> }), /cerrado/);
  await assert.rejects(() => b.db.sstRecord.findUniqueOrThrow({ where: { id: act.id } }), "otra empresa no ve el registro");

  // Indicadores: 2 AT en marzo (uno mortal), 1 EL nueva, 10 días de incapacidad que cruzan de mes
  await createRecord(a, "accidente", { data: { kind: "Accidente de trabajo", date: `${y}-03-10`, place: "Planta", description: "Golpe", severity: "Leve", disabilityDays: 4, chargedDays: 0 } });
  await createRecord(a, "accidente", { data: { kind: "Accidente de trabajo", date: `${y}-03-20`, place: "Planta", description: "Caída", severity: "Mortal", disabilityDays: 0, chargedDays: 6000 } });
  await createRecord(a, "accidente", { data: { kind: "Enfermedad laboral", date: `${y}-05-01`, place: "Oficina", description: "Túnel carpiano", severity: "Leve", newCase: "Sí" } });
  await createRecord(a, "ausentismo", { data: { employee: emps[1].id, origin: "Enfermedad general", from: `${y}-03-27`, days: 10 } });
  const recs = await a.db.sstRecord.findMany({ select: { formKey: true, date: true, data: true, status: true } });
  const ind = indicators(recs, await a.db.employee.findMany({ select: { hireDate: true, terminationDate: true, status: true } }), y);
  const mar = ind.months[2];
  assert.equal(mar.workers, 4);
  assert.equal(mar.frequency, 50, "2 AT / 4 trabajadores × 100");
  assert.equal(mar.severity, 150100, "(4 + 6000) / 4 × 100");
  assert.equal(mar.absenceDays, 5, "27 al 31 de marzo");
  assert.equal(ind.months[3].absenceDays, 5, "1 al 5 de abril");
  assert.equal(ind.mortality, 50);
  assert.equal(ind.incidence, 25000, "1 caso nuevo / 4 trabajadores × 100.000");

  // Anular: se conserva y deja de contar
  const extra = await createRecord(a, "accidente", { data: { kind: "Accidente de trabajo", date: `${y}-03-11`, place: "Planta", description: "Duplicado", severity: "Leve", disabilityDays: 2 } });
  await assert.rejects(() => voidRecord(a, extra.id, "x"), /motivo/);
  await voidRecord(a, extra.id, "Registro duplicado");
  assert.equal((await a.db.sstRecord.findUniqueOrThrow({ where: { id: extra.id } })).status, "void", "anulado, no eliminado");
  await assert.rejects(() => setRecordStatus(a, extra.id, "open"), /anulado/);
  const recs2 = await a.db.sstRecord.findMany({ select: { formKey: true, date: true, data: true, status: true } });
  assert.equal(indicators(recs2, await a.db.employee.findMany({ select: { hireDate: true, terminationDate: true, status: true } }), y).months[2].accidents, 2, "el anulado no cuenta");

  // Plazos legales
  assert.equal(coDay(addBusinessDays(new Date(2026, 11, 4), 2)), "2026-12-09", "viernes 4-dic + 2 días hábiles = miércoles 9 (el 8 es festivo)");
  const now = new Date(y, 3, 30);
  await a.db.employee.update({ where: { id: emps[3].id }, data: { terminationDate: new Date(y, 3, 10), status: "TERMINATED" } });
  const alertRecs = await a.db.sstRecord.findMany();
  const alertEmps = await a.db.employee.findMany({ select: { id: true, name: true, terminationDate: true } });
  let alerts = computeLegalAlerts(alertRecs, alertEmps, now);
  assert.equal(alerts.filter((x) => x.kind === "arl").length, 3, "2 AT + 1 EL sin reporte a la ARL (el anulado no)");
  assert.equal(alerts.filter((x) => x.kind === "investigation").length, 3, "eventos sin investigación");
  assert.ok(alerts.some((x) => x.kind === "egreso" && x.employeeId === emps[3].id), "falta el examen de egreso");
  const mortal = alertRecs.find((r) => (r.data as Record<string, string>).severity === "Mortal")!;
  const invM = await createRecord(a, "investigacion", { data: { event: mortal.code, date: `${y}-03-25`, facts: "Caída de altura" } });
  // Solo una investigación cerrada da el evento por investigado (revisión SG-SST, dic. 2026)
  await setRecordStatus(a, invM.id, "closed");
  await createRecord(a, "examen", { data: { employee: emps[3].id, kind: "Egreso", date: `${y}-04-12`, ips: "IPS", concept: "Sin recomendaciones ni restricciones" } });
  alerts = computeLegalAlerts(await a.db.sstRecord.findMany(), alertEmps, now);
  assert.ok(alerts.some((x) => x.kind === "arl-investigation"), "investigación de AT mortal debe remitirse a la ARL");
  assert.equal(alerts.filter((x) => x.kind === "investigation").length, 2);
  assert.ok(!alerts.some((x) => x.kind === "egreso"), "egreso cumplido");

  // Autoevaluación y plan de mejoramiento
  const ans: Record<string, string> = { tier: "21" };
  for (const s of STANDARDS_21) ans[`a.${s.code}`] = Number(s.code) <= 18 ? "cumple" : "no_cumple";
  ans["a.18"] = "no_aplica";
  assert.throws(() => readEvaluation(fd(ans)), /Justifica/, "no aplica exige justificación");
  ans["n.18"] = "Sin EPP requeridos";
  const { score, rec: ev } = await saveEvaluation(a, readEvaluation(fd(ans)), y);
  assert.equal(score.failing.length, 3);
  assert.equal(score.score, 100 - 5 - 5 - 1.25);
  assert.equal(await improvementPlan(a, ev.id, "Responsable SST", `${y}-12-31`), 3);
  assert.equal(await improvementPlan(a, ev.id, "Responsable SST", `${y}-12-31`), 0, "no duplica acciones");
  console.log("✓ SG-SST: catálogo, estándares, GTC 45, formatos, indicadores y plan de mejoramiento");
}
const pick = (r: ReturnType<typeof riskOf>) => r && { np: r.np, nr: r.nr, level: r.level };

main().then(cleanup).catch(async (e) => { console.error(e); await cleanup(); process.exit(1); }).finally(() => prisma.$disconnect());
