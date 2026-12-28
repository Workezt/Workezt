import { stableJson } from "@/lib/forms/read";
import { confidentialKeys, FORMS } from "@/lib/apps/sst/catalog";
import { coDay, coMonth, coYear } from "@/lib/apps/sst/dates";
import { BUDGET_TEMPLATE, INDICATOR_TEMPLATE, PROGRAM_TEMPLATE } from "@/lib/apps/sst/template";
import { itemsFor } from "@/lib/apps/sst/standards";
import { legalAlerts } from "@/lib/apps/sst/engine";
import { indicatorBoard, type BudgetData, type IndicatorData, type ProgramData } from "@/lib/apps/sst/management";
import { firma, idDe, llenar } from "./calidad";
import { type Fields, type Kit, load, plus, type Who } from "./kit";

type Data = Record<string, unknown>;

export async function run(k: Kit) {
  const A = await load("app/(app)/sst/actions.ts");
  const get = (id: string) => k.db.sstRecord.findUniqueOrThrow({ where: { id } });
  const year = coYear(), month = coMonth() + 1, today = coDay();

  // ── Todos los formatos ──
  for (const def of FORMS) {
    const who: Who = def.sensitive ? "rrhh" : "calidad", tag = `[${def.key}]`, conf = confidentialKeys(def);
    const { form, data } = llenar(def, k, { process: "" });
    // Los formatos con datos de salud los llena Talento Humano (ve lo confidencial)
    const by: Who = conf.length ? "rrhh" : who;
    if (def.sensitive) await k.act("calidad", A.saveRecord, { formKey: def.key, ...form }, { fails: /confidencial/ });
    const req = def.fields.find((f) => "required" in f && f.required);
    if (req) await k.act(by, A.saveRecord, { formKey: def.key, ...Object.fromEntries(Object.entries(form).filter(([x]) => x !== `f.${req.key}` && !x.startsWith(`f.${req.key}.`))) }, { fails: /Completa|Elige|Agrega|Califica/ });
    const roles = def.signatures ?? [];
    const prev = await k.db.sstRecord.count({ where: { formKey: def.key } }); // Psicosocial también crea acciones
    const id = idDe(await k.act(by, A.saveRecord, { formKey: def.key, ...form, ...(roles[0] ? firma(roles[0].role) : {}) }));
    const rec = await k.db.sstRecord.findUnique({ where: { id } });
    if (!rec) { k.check("saveRecord", false, `${tag} no se creó`); continue; }
    k.check("saveRecord", stableJson(rec.data) === stableJson(data) && rec.code === `${def.prefix}-${String(prev + 1).padStart(4, "0")}` && rec.status === "open" && (rec.signatures as unknown[]).length === (roles[0] ? 1 : 0), `${tag} guarda todo lo escrito`);
    k.check("saveRecord", (!def.dueField || rec.dueDate) && (!data.employee || rec.employeeId === data.employee), `${tag} guarda vencimiento y trabajador`);
    k.check("saveRecord", idDe(await k.act(by, A.saveRecord, { formKey: def.key, ...form })) === id, `${tag} doble envío abre el mismo registro`);
    if (roles.length > 1) {
      await k.act(by, A.signRecord, { id, ...Object.assign({}, ...roles.slice(1).map((r) => firma(r.role))) });
      k.check("signRecord", ((await get(id)).signatures as unknown[]).length === roles.length, `${tag} quedan todas las firmas`);
    }
    if (roles[0]) await k.act(by, A.signRecord, { id, ...firma(roles[0].role) }, { fails: /ya firmó/ });
    if (def.closable) {
      await k.act(by, A.toggleRecord, { id, status: "closed" });
      const c = await get(id);
      k.check("toggleRecord", c.status === "closed" && !!(c.data as Data)._closedAt, `${tag} cerrado con su fecha`);
      await k.act(by, A.saveRecord, { id, ...form }, { fails: /cerrado/ });
      if (def.key !== "plan") await k.act(by, A.toggleRecord, { id, status: "open" }, { fails: /motivo para reabrir/ });
      await k.act(by, A.toggleRecord, { id, status: "open", reason: "Falta un dato" });
      const o = await get(id);
      k.check("toggleRecord", o.status === "open" && stableJson(o.data) === stableJson(data), `${tag} reabrir no cambia los datos`);
    } else await k.act(by, A.toggleRecord, { id, status: "closed" }, { fails: /no se cierra/ });
    await k.act(by, A.saveRecord, { id, ...form });
    k.check("saveRecord", ((await get(id)).signatures as unknown[]).length === roles.length, `${tag} guardar sin cambios conserva las firmas`);
    const alt = llenar(def, k, { process: "" }, "b");
    if (stableJson(alt.data) === stableJson(data)) continue;
    if (conf.length) {
      // Quien no ve lo confidencial no recibe esos campos: editar no los puede borrar
      const part = Object.fromEntries(Object.entries(alt.form).filter(([x]) => !conf.some((c) => x === `f.${c}` || x.startsWith(`f.${c}.`))));
      await k.act("calidad", A.saveRecord, { id, ...part });
      const e = (await get(id)).data as Data;
      k.check("saveRecord", conf.every((c) => stableJson(e[c]) === stableJson(data[c])), `${tag} editar sin permiso confidencial conserva los datos de salud`);
    } else {
      await k.act(by, A.saveRecord, { id, ...alt.form });
      const e = await get(id);
      k.check("saveRecord", stableJson(e.data) === stableJson(alt.data) && !(e.signatures as unknown[]).length && e.code === rec.code, `${tag} editado; las firmas viejas se retiran`);
    }
  }
  const acc = await k.db.sstRecord.findFirstOrThrow({ where: { formKey: "accion" } });
  const af = llenar(FORMS.find((f) => f.key === "accion")!, k, { process: "" }, "c").form;
  await k.act("ventas", A.saveRecord, { formKey: "accion", ...af }, { fails: /Permiso requerido/ });
  await k.act("ajeno", A.saveRecord, { id: acc.id, ...af }, { fails: /no encontrado/i });
  await k.act("ajeno", A.signRecord, { id: acc.id }, { fails: /no encontrado/i });
  await k.act("ajeno", A.toggleRecord, { id: acc.id, status: "closed" }, { fails: /no encontrado/i });
  await k.act("ajeno", A.cancelRecord, { id: acc.id, reason: "borrar lo ajeno" }, { fails: /no encontrado/i });
  await k.act("ajeno", A.saveRecord, { formKey: "epp", ...llenar(FORMS.find((f) => f.key === "epp")!, k, { process: "" }).form }, { fails: /no pertenecen/ });
  await k.act("calidad", A.cancelRecord, { id: acc.id, reason: "" }, { fails: /motivo/ });
  await k.act("calidad", A.cancelRecord, { id: acc.id, reason: "Se registró por error" });
  const av = await get(acc.id);
  k.check("cancelRecord", av.status === "void" && (av.data as Data).action, "anulado conserva los datos");
  await k.act("calidad", A.cancelRecord, { id: acc.id, reason: "Se registró por error" }, { fails: /ya está anulado/ });
  await k.act("calidad", A.saveRecord, { id: acc.id, ...af }, { fails: /anulado/ });
  k.check("saveRecord", (await legalAlerts(await k.ctx("rrhh"))).every((a) => a.title && !/undefined|null/.test(`${a.title} ${a.detail}`)), "las alertas legales se calculan bien");

  // ── Autoevaluación de estándares ──
  const items = itemsFor("7"), ev: Fields = { tier: "7", year: String(year) };
  items.forEach((i, n) => { ev[`a.${i.code}`] = n < 2 ? "no_cumple" : "cumple"; });
  await k.act("calidad", A.submitEvaluation, { ...ev, tier: "" }, { fails: /tamaño de la empresa/ });
  await k.act("calidad", A.submitEvaluation, { ...ev, year: String(year + 1) }, { fails: /no ha empezado/ });
  await k.act("calidad", A.submitEvaluation, { ...ev, [`a.${items[3].code}`]: "no_aplica" }, { fails: /Justifica/ });
  await k.act("lector", A.submitEvaluation, ev, { fails: /Permiso requerido/ });
  await k.act("calidad", A.submitEvaluation, ev);
  await k.act("calidad", A.submitEvaluation, ev);
  const evs = await k.db.sstRecord.findMany({ where: { formKey: "autoevaluacion" } });
  k.check("submitEvaluation", evs.length === 1 && evs[0].status === "closed" && (evs[0].data as { score: number }).score < 100, "una autoevaluación completa (el doble clic no repite)");
  const full = Object.fromEntries(items.map((i) => [`a.${i.code}`, "cumple"]));
  await k.act("calidad", A.submitEvaluation, { ...ev, ...full });
  k.check("submitEvaluation", (await k.db.sstRecord.findMany({ where: { formKey: "autoevaluacion" } })).some((e) => (e.data as { score: number }).score === 100), "todo cumple = 100 %");
  await k.act("calidad", A.createImprovementPlan, { id: evs[0].id, owner: "", dueDate: plus(30) }, { fails: /responsable/ });
  await k.act("calidad", A.createImprovementPlan, { id: evs[0].id, owner: "Líder SST", dueDate: "" }, { fails: /fecha límite/ });
  await k.act("ajeno", A.createImprovementPlan, { id: evs[0].id, owner: "X", dueDate: plus(30) }, { fails: /no encontrado/i });
  await k.act("calidad", A.createImprovementPlan, { id: evs[0].id, owner: "Líder SST", dueDate: plus(30) });
  const plan = () => k.db.sstRecord.count({ where: { formKey: "accion", data: { path: ["owner"], equals: "Líder SST" } } });
  const np = await plan();
  await k.act("calidad", A.createImprovementPlan, { id: evs[0].id, owner: "Líder SST", dueDate: plus(30) });
  k.check("createImprovementPlan", np >= 2 && (await plan()) === np, `una acción por ítem sin cumplir (${np}), sin repetir`);

  // ── Jornada ──
  const org = async () => (await k.db.organization.findUniqueOrThrow({ where: { id: k.org.id } })).settings as Data;
  const so = await org();
  await k.act("calidad", A.saveWorkWeek, { days: "6" });
  const s6 = await org();
  k.check("saveWorkWeek", (s6.sst as Data).sixDays === true && Object.keys(so).every((x) => x === "sst" || stableJson(so[x]) === stableJson(s6[x])), "lunes a sábado, sin tocar otros ajustes");
  await k.act("calidad", A.saveWorkWeek, { days: "5" });
  k.check("saveWorkWeek", ((await org()).sst as Data).sixDays === false, "vuelve a lunes a viernes");

  // ── Plantilla del año siguiente (el actual ya tiene plan) ──
  const ty = String(year + 1);
  await k.act("calidad", A.loadSstTemplate, { year: "1" }, { fails: /Año inválido/ });
  await k.act("calidad", A.loadSstTemplate, { year: ty });
  const cnt = async () => [await k.db.sstRecord.count({ where: { formKey: "plan" } }), await k.db.sstRecord.count({ where: { formKey: "indicador" } }), await k.db.sstRecord.count({ where: { formKey: "programa" } }), await k.db.sstRecord.count({ where: { formKey: "presupuesto" } })];
  const c1 = await cnt();
  await k.act("calidad", A.loadSstTemplate, { year: ty });
  k.check("loadSstTemplate", stableJson(await cnt()) === stableJson(c1) && c1[1] === INDICATOR_TEMPLATE.length && c1[2] === PROGRAM_TEMPLATE.length && c1[3] === 1 && c1[0] > 1, `plantilla completa y sin duplicar: ${c1}`);
  const act1 = await k.db.sstRecord.findFirstOrThrow({ where: { formKey: "plan", code: { not: "PLA-0001" } } });
  await k.act("calidad", A.toggleRecord, { id: act1.id, status: "closed" });
  await k.act("calidad", A.toggleRecord, { id: act1.id, status: "open" });
  k.check("toggleRecord", (await get(act1.id)).status === "open", "la actividad del plan se marca y desmarca sin motivo");

  // ── Programas ──
  const pf: Fields = { id: "", year: String(year), name: "Programa de orden y aseo", code: "PG-1", version: "1", objective: "Ordenar", scope: "Planta", owner: "Líder SST", follow: "Gerencia", goalCompliance: "90", goalCoverage: "80", goalEfficacy: "85", coverageNum: "Asistentes", coverageDen: "Total", efficacyType: "razon", efficacyNum: "Cerradas", efficacyDen: "Identificadas", "act.id": ["new1", "new2", "new3"], "act.activity": ["Jornada de aseo", "Inspección", ""], "act.owner": ["Bodega", "SST", ""], "act.m.new1": [String(month)], "act.m.new2": [String(month), "3"] };
  await k.act("calidad", A.saveProgram, { ...pf, name: "" }, { fails: /nombre del programa/ });
  await k.act("calidad", A.saveProgram, { ...pf, goalCompliance: "140" }, { fails: /0 a 100/ });
  const pid = idDe(await k.act("calidad", A.saveProgram, pf));
  await k.act("calidad", A.saveProgram, pf);
  k.check("saveProgram", (await k.db.sstRecord.count({ where: { formKey: "programa", title: String(pf.name) } })) === 1, "doble clic en «Guardar» no debe crear el programa dos veces");
  const prog = async () => (await get(pid)).data as unknown as ProgramData;
  const p0 = await prog();
  k.check("saveProgram", p0.activities.length === 2 && p0.goalCompliance === 90 && p0.owner === "Líder SST" && p0.year === year && p0.activities[0].months[0] === month, "programa con sus dos actividades (la fila vacía no cuenta)");
  const [a1, a2] = p0.activities;
  const ex = { id: pid, activity: a1.id, month: String(month), date: today, participants: "8", population: "10", link: "https://ejemplo.local/foto", evidence: "Fotos" };
  await k.act("calidad", A.saveExecution, { ...ex, date: plus(9) }, { fails: /futura/ });
  await k.act("calidad", A.saveExecution, { ...ex, participants: "20" }, { fails: /más que la población/ });
  await k.act("calidad", A.saveExecution, { ...ex, activity: "nada" }, { fails: /no existe/ });
  await k.act("ajeno", A.saveExecution, ex, { fails: /No se encontró/ });
  await k.act("calidad", A.saveExecution, ex);
  await k.act("calidad", A.saveExecution, { ...ex, activity: a2.id });
  await k.act("calidad", A.saveExecution, { id: pid, activity: a2.id, month: String(month), mode: "remove" });
  const p1 = await prog();
  k.check("saveExecution", p1.exec[a1.id][String(month)].participants === 8 && p1.exec[a1.id][String(month)].evidence === "Fotos" && !Object.keys(p1.exec[a2.id]).length, "ejecución marcada, y la otra desmarcada");
  const { "act.m.new1": _1, "act.m.new2": _2, ...rest } = pf; void _1; void _2;
  await k.act("calidad", A.saveProgram, { ...rest, id: pid, "act.id": [a2.id], "act.activity": ["Inspección"], "act.owner": ["SST"], [`act.m.${a2.id}`]: ["3"] }, { fails: /ejecuciones registradas/ });
  await k.act("calidad", A.saveProgram, { ...rest, id: pid, name: "Orden y aseo 2", "act.id": [a1.id, a2.id], "act.activity": ["Jornada de aseo", "Inspección"], "act.owner": ["Bodega", "SST"], [`act.m.${a1.id}`]: [String(month)], [`act.m.${a2.id}`]: ["3"] });
  const p2 = await prog();
  k.check("saveProgram", p2.name === "Orden y aseo 2" && p2.exec[a1.id][String(month)].participants === 8 && p2.activities[1].months.join() === "3" && (await get(pid)).title === "Orden y aseo 2", "editar conserva las ejecuciones");
  await k.act("calidad", A.saveEfficacy, { id: pid, "n.1": "5", "d.1": "3" }, { fails: /no puede superar/ });
  await k.act("calidad", A.saveEfficacy, { id: pid, "n.1": "3", "d.1": "5", "n.2": "4", "d.2": "4" });
  await k.act("calidad", A.saveEfficacy, { id: pid, "n.1": "3", "d.1": "5", "n.2": "", "d.2": "" });
  k.check("saveEfficacy", stableJson((await prog()).efficacy) === stableJson({ 1: { n: 3, d: 5 } }), "eficacia por mes, y lo que se borra se quita");
  await k.act("calidad", A.saveAnalysis, { id: pid, q: "7", cause: "x", action: "y" }, { fails: /Trimestre/ });
  await k.act("calidad", A.saveAnalysis, { id: pid, q: "0", cause: "Faltó gente", action: "Reprogramar" });
  await k.act("calidad", A.saveAnalysis, { id: pid, q: "1", cause: "Lluvia", action: "Mover fecha" });
  k.check("saveAnalysis", (await prog()).analysis["0"].cause === "Faltó gente" && (await prog()).analysis["1"].action === "Mover fecha", "análisis por trimestre");
  await k.act("calidad", A.cancelRecord, { id: pid, reason: "Se unió con otro programa" });
  await k.act("calidad", A.saveAnalysis, { id: pid, q: "0", cause: "x", action: "y" }, { fails: /anulado/ });

  // ── Presupuesto ──
  const months = (p: string, v: string[]) => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${p}.${i + 1}`, v[i] ?? ""]));
  const bf = { year: String(year), itemId: "", category: "Dotación", item: "Guantes", ...months("p", ["1.500.000", "1.500,50", "1500.5", "$ 200"]), ...months("e", ["500.000"]) };
  const bud = async (y = year) => (await k.db.sstRecord.findFirstOrThrow({ where: { formKey: "presupuesto", title: { contains: String(y) } } })).data as unknown as BudgetData;
  await k.act("calidad", A.saveBudget, { ...bf, item: "" }, { fails: /ítem del presupuesto/ });
  await k.act("calidad", A.saveBudget, { ...bf, "p.1": "-5" }, { fails: /negativos/ });
  await k.act("calidad", A.saveBudget, bf);
  let b = await bud();
  k.check("saveBudget", b.items.length === 1 && b.items[0].planned.slice(0, 5).join() === "1500000,1500.5,1500.5,200,0" && b.items[0].spent[0] === 500000, `montos en formato colombiano: ${b.items[0]?.planned.slice(0, 5)}`);
  // El campo es de texto libre: un monto mal escrito no puede quedar en cero sin avisar
  for (const mal of ["abc", "12x"]) await k.act("calidad", A.saveBudget, { ...bf, item: `Monto ${mal}`, "p.1": mal }, { fails: /número|válid/i });
  await k.act("calidad", A.saveBudget, bf);
  k.check("saveBudget", (await bud()).items.filter((i) => i.item === "Guantes").length === 1, "doble clic no debe repetir el ítem del presupuesto");
  await k.act("calidad", A.saveBudget, { ...bf, itemId: b.items[0].id, item: "Guantes de nitrilo" });
  b = await bud();
  k.check("saveBudget", b.items.find((i) => i.item === "Guantes de nitrilo")?.planned[0] === 1500000 && b.items.filter((i) => i.id === b.items[0].id).length === 1, "editar no agrega otro ítem");
  await k.act("calidad", A.deleteBudgetItem, { year: String(year), itemId: b.items[0].id }, { fails: /ejecución registrada/ });
  await k.act("calidad", A.saveBudget, { ...bf, itemId: b.items[0].id, ...months("e", []) });
  await k.act("ajeno", A.deleteBudgetItem, { year: String(year), itemId: b.items[0].id }, { fails: /No hay presupuesto|no existe/ });
  await k.act("calidad", A.deleteBudgetItem, { year: String(year), itemId: b.items[0].id });
  k.check("deleteBudgetItem", !(await bud()).items.some((i) => i.id === b.items[0].id) && (await bud(year + 1)).items.length === BUDGET_TEMPLATE.length, "se quita solo ese ítem de ese año");
  await k.act("calidad", A.saveBudgetGoal, { year: String(year), goal: "0" }, { fails: /1 a 100/ });
  await k.act("calidad", A.saveBudgetGoal, { year: String(year), goal: "85" });
  k.check("saveBudgetGoal", (await bud()).goal === 85, "meta guardada");

  // ── Indicadores ──
  const inf: Fields = { id: "", year: String(year), name: "Reportes atendidos", process: "SST", objective: "Atender", formula: "A/B", frequency: "Mensual", op: ">=", goal: "90", unit: "pct", source: "App", who: "SST", norm: "0312", description: "d", reading: "r", limit: "80" };
  await k.act("calidad", A.saveIndicator, { ...inf, name: "" }, { fails: /nombre del indicador/ });
  await k.act("calidad", A.saveIndicator, { ...inf, goal: "" }, { fails: /Escribe la meta/ });
  await k.act("calidad", A.saveIndicator, { ...inf, op: "=" }, { fails: /compara/ });
  await k.act("calidad", A.saveIndicator, inf);
  await k.act("calidad", A.saveIndicator, inf);
  k.check("saveIndicator", (await k.db.sstRecord.count({ where: { formKey: "indicador", title: String(inf.name) } })) === 1, "doble clic no debe crear el indicador dos veces");
  const ind = await k.db.sstRecord.findFirstOrThrow({ where: { formKey: "indicador", title: "Reportes atendidos" } });
  await k.act("calidad", A.saveIndicator, { ...inf, id: ind.id, name: "Reportes cerrados", "v.1": "95", "v.2": "70" });
  const id2 = (await get(ind.id)).data as unknown as IndicatorData;
  k.check("saveIndicator", id2.name === "Reportes cerrados" && id2.values["1"] === 95 && id2.values["2"] === 70 && id2.goal === 90 && id2.year === year, "indicador editado con sus valores");
  await k.act("calidad", A.saveIndicator, { ...inf, id: ind.id, "v.1": "-3" }, { fails: /negativos/ });
  await k.act("ajeno", A.saveIndicator, { ...inf, id: ind.id }, { fails: /No se encontró/ });
  const board = await indicatorBoard(k.sys, year);
  k.check("saveIndicator", board.find((r) => r.id === ind.id)?.last?.value === 70 && board.find((r) => r.id === ind.id)?.meets === false, "el tablero lee el último valor y lo compara con la meta");
}
