import type { FormDef } from "@/lib/forms/types";
import { stableJson } from "@/lib/forms/read";
import { FORMS as forms, PROCESS_KINDS, SUGGESTED_PROCESSES } from "@/lib/apps/quality/catalog";
import { INDICATORS } from "@/lib/apps/quality/indicators";
import { type Fields, type Kit, load, plus, type Result, type Who } from "./kit";


/** Firma dibujada (PNG) como la manda el recuadro de firma. */
export const FIRMA = `data:image/png;base64,${"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg".repeat(4)}==`;
/** Id del registro al que lleva el botón. */
export const idDe = (r: Result) => r.redirect?.split("?")[0].split("/").pop() ?? "";
export const firma = (role: string, name = "Persona Firmante"): Fields => ({ [`sig.${role}`]: FIRMA, [`sig.${role}.name`]: name });

/** Llena TODOS los campos de un formato con valores válidos y dice qué debe quedar guardado. */
export function llenar(def: Pick<FormDef, "fields">, k: Kit, refs: { process: string }, tag = "a") {
  const form: Fields = {}, data: Record<string, unknown> = {};
  for (const f of def.fields) {
    const n = `f.${f.key}`;
    switch (f.type) {
      case "number": form[n] = "3"; data[f.key] = 3; break;
      case "date": form[n] = data[f.key] = plus(0); break;
      case "datetime": form[n] = data[f.key] = `${plus(-1)}T10:30`; break;
      case "select": form[n] = data[f.key] = f.options[0].value; break;
      case "multi": form[n] = f.options.slice(0, 2).map((o) => o.value); data[f.key] = f.options.slice(0, 2).map((o) => o.value); break;
      case "employee": form[n] = data[f.key] = k.emp.raso.id; break;
      case "employees": form[n] = [k.emp.raso.id, k.emp.bodega.id]; data[f.key] = [k.emp.raso.id, k.emp.bodega.id]; break;
      case "lookup": form[n] = data[f.key] = f.source === "process" ? refs.process : f.source === "customer" ? k.customers[0].id : k.suppliers[0].id; break;
      case "checklist": {
        const v: Record<string, { a: string; obs?: string }> = {};
        f.items.forEach((_, i) => { const a = ["C", "NC", "NA"][i % 3]; form[`${n}.${i}`] = a; if (a === "NC") form[`${n}.${i}.obs`] = `Obs ${tag}`; v[i] = { a, ...(a === "NC" ? { obs: `Obs ${tag}` } : {}) }; });
        data[f.key] = v; break;
      }
      case "rows": data[f.key] = [0, 1].map((i) => Object.fromEntries(f.columns.map((c) => { const v = c.options?.[i % c.options.length] ?? (c.type === "number" ? "5" : c.type === "date" ? plus(1) : `${c.label} ${tag}${i}`); form[`${n}.${i}.${c.key}`] = v; return [c.key, v]; }))); break;
      default: form[n] = data[f.key] = `${f.label} ${tag}`;
    }
  }
  return { form, data };
}

export async function run(k: Kit) {
  const A = await load("app/(app)/quality/actions.ts");

  // ── Mapa de procesos ──
  await k.act("ventas", A.loadSuggestedMap, {}, { fails: /Permiso requerido/ });
  await k.act("calidad", A.loadSuggestedMap);
  const n0 = await k.db.qualityProcess.count();
  k.check("loadSuggestedMap", n0 === SUGGESTED_PROCESSES.length, `procesos sugeridos: ${n0} de ${SUGGESTED_PROCESSES.length}`);
  await k.act("calidad", A.loadSuggestedMap);
  k.check("loadSuggestedMap", (await k.db.qualityProcess.count()) === n0, "repetir no debe duplicar procesos");
  const base = { name: "Proceso especial", kind: "operativo", owner: "Líder de prueba", objective: "Hacer bien", scope: "Todo", position: "99" };
  const kind = PROCESS_KINDS[0].key; base.kind = kind;
  await k.act("calidad", A.saveQualityProcess, { id: "", code: "zz1", ...base });
  const p = await k.db.qualityProcess.findFirstOrThrow({ where: { code: "ZZ1" } });
  k.check("saveQualityProcess", p.position === 99 && p.owner === "Líder de prueba" && p.kind === kind, "proceso guardado completo y con sigla en mayúscula");
  await k.act("calidad", A.saveQualityProcess, { id: p.id, code: "ZZ1", ...base, name: "Proceso editado" });
  const p2 = await k.db.qualityProcess.findUniqueOrThrow({ where: { id: p.id } });
  k.check("saveQualityProcess", p2.name === "Proceso editado" && p2.objective === "Hacer bien" && p2.active, "editar conserva lo demás");
  await k.act("calidad", A.saveQualityProcess, { code: "ZZ1", ...base }, { fails: /Ya existe un proceso/ });
  await k.act("calidad", A.saveQualityProcess, { code: "ZZ2", ...base, name: "" }, { fails: /nombre del proceso/ });
  await k.act("calidad", A.saveQualityProcess, { code: "con espacio", ...base }, { fails: /sigla/ });
  await k.act("calidad", A.saveQualityProcess, { code: "ZZ3", ...base, kind: "inventado" }, { fails: /tipo de proceso/ });
  await k.act("ajeno", A.saveQualityProcess, { id: p.id, code: "ZZ9", ...base }, { fails: /no encontrado/i });
  await k.act("ajeno", A.toggleQualityProcess, { id: p.id, active: "0" }, { fails: /no encontrado/i });
  await k.act("calidad", A.toggleQualityProcess, { id: p.id, active: "0" });
  k.check("toggleQualityProcess", !(await k.db.qualityProcess.findUniqueOrThrow({ where: { id: p.id } })).active, "el proceso queda retirado");
  await k.act("calidad", A.toggleQualityProcess, { id: p.id, active: "1" });
  k.check("toggleQualityProcess", (await k.db.qualityProcess.findUniqueOrThrow({ where: { id: p.id } })).active, "el proceso vuelve a estar activo");

  // ── Normas y metas (configuración compartida de la empresa) ──
  const settings = async () => (await k.db.organization.findUniqueOrThrow({ where: { id: k.org.id } })).settings as Record<string, unknown>;
  const s0 = await settings();
  await k.act("calidad", A.saveQualityStandards, { standard: ["iso9001", "iso14001", "iso45001", "iso27001", "antisoborno", "inventada"] });
  const s1 = await settings();
  k.check("saveQualityStandards", stableJson(s1.qualityStandards) === stableJson(["iso14001", "iso45001", "iso27001", "antisoborno"]), `normas: ${JSON.stringify(s1.qualityStandards)}`);
  k.check("saveQualityStandards", Object.keys(s0).every((x) => x === "qualityStandards" || stableJson(s0[x]) === stableJson(s1[x])), "no debe tocar otros ajustes de la empresa");
  await k.act("ventas", A.saveQualityStandards, { standard: ["iso14001"] }, { fails: /Permiso requerido/ });
  await k.act("calidad", A.saveQualityGoals, Object.fromEntries(INDICATORS.map((i) => [`goal.${i.key}`, i.unit === "%" ? "87,5" : "4"])));
  const g1 = (await settings()).qualityGoals as Record<string, number>;
  k.check("saveQualityGoals", INDICATORS.every((i) => g1[i.key] === (i.unit === "%" ? 87.5 : 4)), "todas las metas guardadas (con coma decimal)");
  await k.act("calidad", A.saveQualityGoals, { "goal.satisfaction": "95" });
  const g2 = (await settings()).qualityGoals as Record<string, number>;
  k.check("saveQualityGoals", g2.satisfaction === 95 && g2.waste_recovered === 87.5, "las metas que no vienen en el formulario se conservan");
  await k.act("calidad", A.saveQualityGoals, { "goal.satisfaction": "150" }, { fails: /Meta no válida/ });
  await k.act("calidad", A.saveQualityGoals, { "goal.satisfaction": "abc" }, { fails: /Meta no válida/ });

  // ── Problemas (no conformidades) ──
  const nc = { sourceRef: "", kind: "CORRECTIVE", origin: "Lo vio el mismo equipo", processId: p.id, detectedAt: plus(-1), title: "Etiqueta mal impresa", description: "Lote con etiqueta corrida", correction: "Se separó el lote", supplierId: k.suppliers[0].id, productId: k.goods[0].id, severity: "MEDIUM" };
  await k.act("produccion", A.createNc, { ...nc, title: "" }, { fails: /Título obligatorio/ });
  await k.act("produccion", A.createNc, { ...nc, detectedAt: plus(5) }, { fails: /no puede ser futura/ });
  await k.act("produccion", A.createNc, { ...nc, severity: "X" }, { fails: /Severidad/ });
  await k.act("ventas", A.createNc, nc, { fails: /Permiso requerido/ });
  await k.act("ajeno", A.createNc, nc, { fails: /tu empresa/ });
  const nid = idDe(await k.act("produccion", A.createNc, nc));
  const row = await k.db.nonconformity.findUniqueOrThrow({ where: { id: nid } });
  k.check("createNc", row.status === "open" && row.severity === "MEDIUM" && row.supplierId === k.suppliers[0].id && row.productId === k.goods[0].id && row.processId === p.id && row.correction === nc.correction && !!row.detectedAt && /^NC-\d{4}$/.test(row.code), "el problema queda con todos sus datos");
  await k.act("produccion", A.createNc, nc, { fails: /ya quedó registrada/ });
  k.check("createNc", (await k.db.nonconformity.count({ where: { title: nc.title } })) === 1, "doble clic no duplica el problema");

  const an = { ncId: nid, correction: "Se separó y reetiquetó", why: ["Rodillo gastado", "Sin mantenimiento", "", "", ""], rootCause: "No hay plan de cambio de rodillos", "cause.machines": "Rodillo", "cause.method": "Sin rutina", similar: "Línea 2", sgcChanges: "Ajustar el procedimiento" };
  await k.act("calidad", A.closeNc, { ncId: nid, verification: "Se revisaron 3 lotes sin fallas" }, { fails: /al menos una acción/ });
  await k.act("calidad", A.addNcAction, { ncId: nid, title: "", assigneeId: k.users.produccion.id, dueDate: plus(5) }, { fails: /Describe la acción/ });
  await k.act("calidad", A.addNcAction, { ncId: nid, title: "Cambiar rodillo", assigneeId: k.users.produccion.id, dueDate: "" }, { fails: /fecha límite/ });
  await k.act("ajeno", A.addNcAction, { ncId: nid, title: "Intruso", dueDate: plus(5) }, { fails: /no encontrada/ });
  await k.act("calidad", A.addNcAction, { ncId: nid, title: "Cambiar rodillo", assigneeId: k.users.produccion.id, dueDate: plus(5) });
  await k.act("calidad", A.addNcAction, { ncId: nid, title: "Cambiar rodillo", assigneeId: k.users.produccion.id, dueDate: plus(5) }, { fails: /ya quedó registrada/ });
  await k.act("calidad", A.addNcAction, { ncId: nid, title: "Tarea que sobra", assigneeId: "", dueDate: plus(6) });
  const tasks = await k.db.task.findMany({ where: { sourceType: "nonconformity", sourceId: nid }, orderBy: { createdAt: "asc" } });
  k.check("addNcAction", tasks.length === 2 && tasks[0].assigneeId === k.users.produccion.id && tasks[0].dueDate?.toISOString().slice(0, 10) === plus(5), "dos tareas con su responsable y fecha");
  k.check("addNcAction", await k.db.notification.count({ where: { userId: k.users.produccion.id, title: "Te asignaron una tarea", body: { contains: "Cambiar rodillo" } } }) === 1, "un solo aviso al responsable");
  await k.act("calidad", A.closeNc, { ncId: nid, verification: "Se revisaron 3 lotes sin fallas" }, { fails: /pendientes/ });
  await k.act("calidad", A.cancelNcAction, { ncId: nid, taskId: tasks[1].id, reason: "no" }, { fails: /por qué se cancela/ });
  await k.act("ajeno", A.cancelNcAction, { ncId: nid, taskId: tasks[1].id, reason: "por molestar" }, { fails: /no encontrada/ });
  await k.act("calidad", A.cancelNcAction, { ncId: nid, taskId: tasks[1].id, reason: "Ya estaba cubierta por la otra" });
  k.check("cancelNcAction", (await k.db.task.findUniqueOrThrow({ where: { id: tasks[1].id } })).status === "CANCELED", "la tarea queda cancelada");
  await k.act("ventas", A.toggleNcAction, { ncId: nid, taskId: tasks[0].id, done: "1" }, { fails: /Permiso requerido/ });
  await k.act("produccion", A.toggleNcAction, { ncId: nid, taskId: tasks[0].id, done: "1" });
  await k.act("produccion", A.toggleNcAction, { ncId: nid, taskId: tasks[0].id, done: "1" });
  const td = await k.db.task.findUniqueOrThrow({ where: { id: tasks[0].id } });
  k.check("toggleNcAction", td.status === "DONE" && !!td.completedAt, "hecha una vez, y el doble clic no la deshace");
  await k.act("calidad", A.closeNc, { ncId: nid, verification: "Se revisaron 3 lotes sin fallas" }, { fails: /causa raíz/ });
  await k.act("ajeno", A.saveNcAnalysisAction, an, { fails: /no encontrada/ });
  await k.act("calidad", A.saveNcAnalysisAction, an);
  const na = await k.db.nonconformity.findUniqueOrThrow({ where: { id: nid } });
  k.check("saveNcAnalysisAction", stableJson(na.analysis) === stableJson({ whys: ["Rodillo gastado", "Sin mantenimiento"], causes: { machines: "Rodillo", method: "Sin rutina" } }) && na.rootCause === an.rootCause && na.similar === "Línea 2" && na.sgcChanges === an.sgcChanges && na.title === nc.title, "análisis completo guardado");
  await k.act("calidad", A.closeNc, { ncId: nid, verification: "ok" }, { fails: /cómo verificaste/ });
  await k.act("calidad", A.closeNc, { ncId: nid, verification: "Se revisaron 3 lotes sin fallas" });
  const nz = await k.db.nonconformity.findUniqueOrThrow({ where: { id: nid } });
  k.check("closeNc", nz.status === "closed" && !!nz.closedAt && nz.effectiveness === "Se revisaron 3 lotes sin fallas", "cerrado con su verificación");
  await k.act("calidad", A.addNcAction, { ncId: nid, title: "Tarde", dueDate: plus(5) }, { fails: /cerrada/ });
  await k.act("calidad", A.saveNcAnalysisAction, an, { fails: /cerrada/ });
  await k.act("calidad", A.toggleNcAction, { ncId: nid, taskId: tasks[0].id, done: "0" }, { fails: /cerrada/ });
  await k.act("calidad", A.reopenNc, { ncId: nid, reason: "" }, { fails: /por qué se reabre/ });
  await k.act("ajeno", A.reopenNc, { ncId: nid, reason: "quiero verla" }, { fails: /no encontrada/ });
  await k.act("calidad", A.reopenNc, { ncId: nid, reason: "Volvió a pasar en el lote 9" });
  const nr = await k.db.nonconformity.findUniqueOrThrow({ where: { id: nid } });
  k.check("reopenNc", nr.status === "open" && !nr.closedAt && !nr.effectiveness && nr.rootCause === an.rootCause, "reabierto sin perder el análisis");
  await k.act("produccion", A.toggleNcAction, { ncId: nid, taskId: tasks[0].id, done: "0" });
  k.check("toggleNcAction", (await k.db.task.findUniqueOrThrow({ where: { id: tasks[0].id } })).status === "OPEN", "se puede volver a pendiente");
  // Una mejora se cierra sin causa raíz
  const mid = idDe(await k.act("calidad", A.createNc, { kind: "IMPROVEMENT", title: "Mejorar empaque", severity: "LOW" }));
  await k.act("calidad", A.addNcAction, { ncId: mid, title: "Probar caja nueva", dueDate: plus(0) });
  await k.act("calidad", A.toggleNcAction, { ncId: mid, taskId: (await k.db.task.findFirstOrThrow({ where: { sourceId: mid, sourceType: "nonconformity" } })).id, done: "1" });
  await k.act("calidad", A.closeNc, { ncId: mid, verification: "La caja nueva funcionó" });
  k.check("closeNc", (await k.db.nonconformity.findUniqueOrThrow({ where: { id: mid } })).status === "closed", "la mejora se cierra sin causa raíz");

  // ── Todos los formatos del SGC ──
  for (const def of forms) {
    const who: Who = def.sensitive ? "dueno" : "calidad", tag = `[${def.key}]`;
    const { form, data } = llenar(def, k, { process: p.id });
    const req = def.fields.find((f) => "required" in f && f.required);
    if (def.sensitive) await k.act("calidad", A.saveQualityRecord, { formKey: def.key, ...form }, { fails: /reservado/ });
    if (req) await k.act(who, A.saveQualityRecord, { formKey: def.key, ...Object.fromEntries(Object.entries(form).filter(([x]) => x !== `f.${req.key}` && !x.startsWith(`f.${req.key}.`))) }, { fails: /Completa|Elige|Agrega|Califica/ });
    const roles = def.signatures ?? [];
    const prev = await k.db.qualityRecord.count({ where: { formKey: def.key } }); // Auditorías también crea acciones
    const id = idDe(await k.act(who, A.saveQualityRecord, { formKey: def.key, ...form, ...(roles[0] ? firma(roles[0].role) : {}) }));
    const rec = await k.db.qualityRecord.findUnique({ where: { id } });
    if (!rec) { k.check("saveQualityRecord", false, `${tag} no se creó`); continue; }
    k.check("saveQualityRecord", stableJson(rec.data) === stableJson(data) && rec.code === `${def.prefix}-${String(prev + 1).padStart(4, "0")}` && rec.status === "open" && (rec.signatures as unknown[]).length === (roles[0] ? 1 : 0), `${tag} guarda todo lo escrito`);
    k.check("saveQualityRecord", !def.dueField || rec.dueDate, `${tag} guarda su fecha límite`);
    // Firmar lo que falta
    if (roles.length > 1) {
      await k.act(who, A.signQuality, { id, [`sig.${roles[1].role}.name`]: "Sin dibujo" }, { fails: /Dibuja la firma/ });
      if (def.closable) await k.act(who, A.toggleQualityRecord, { id, status: "closed" }, { fails: /Faltan firmas/ });
      await k.act(who, A.signQuality, { id, ...Object.assign({}, ...roles.slice(1).map((r) => firma(r.role))) });
      k.check("signQuality", ((await k.db.qualityRecord.findUniqueOrThrow({ where: { id } })).signatures as unknown[]).length === roles.length, `${tag} quedan todas las firmas`);
      await k.act(who, A.signQuality, { id, ...firma(roles[0].role) }, { fails: /ya firmó/ });
    }
    const before = await k.db.qualityRecord.findUniqueOrThrow({ where: { id } });
    if (def.closable) {
      await k.act(who, A.toggleQualityRecord, { id, status: "closed" });
      k.check("toggleQualityRecord", (await k.db.qualityRecord.findUniqueOrThrow({ where: { id } })).status === "closed", `${tag} cerrado`);
      await k.act(who, A.saveQualityRecord, { id, loadedAt: new Date().toISOString(), ...form }, { fails: /cerrado/ });
      await k.act(who, A.toggleQualityRecord, { id, status: "open", reason: "" }, { fails: /por qué se reabre/ });
      await k.act(who, A.toggleQualityRecord, { id, status: "open", reason: "Falta un dato" });
    } else await k.act(who, A.toggleQualityRecord, { id, status: "closed" }, { fails: /no se cierra/ });
    // Editar: guardar igual conserva firmas; cambiar algo las retira
    const cur = await k.db.qualityRecord.findUniqueOrThrow({ where: { id } });
    await k.act(who, A.saveQualityRecord, { id, loadedAt: cur.updatedAt.toISOString(), ...form });
    const same = await k.db.qualityRecord.findUniqueOrThrow({ where: { id } });
    k.check("saveQualityRecord", stableJson(same.data) === stableJson(before.data) && (same.signatures as unknown[]).length === (before.signatures as unknown[]).length && same.title === rec.title, `${tag} guardar sin cambios conserva datos y firmas`);
    const alt = llenar(def, k, { process: p.id }, "b");
    if (stableJson(alt.data) !== stableJson(data)) {
      await k.act(who, A.saveQualityRecord, { id, loadedAt: same.updatedAt.toISOString(), ...alt.form });
      const ed = await k.db.qualityRecord.findUniqueOrThrow({ where: { id } });
      k.check("saveQualityRecord", stableJson(ed.data) === stableJson(alt.data) && (ed.signatures as unknown[]).length === 0 && ed.code === rec.code, `${tag} editado; las firmas viejas se retiran`);
      await k.act(who, A.saveQualityRecord, { id, loadedAt: same.updatedAt.toISOString(), ...form }, { fails: /Alguien cambió/ });
    }
  }
  // Riesgo: reevaluar deja el anterior reemplazado
  const rdef = forms.find((f) => f.reevaluable)!, old = await k.db.qualityRecord.findFirstOrThrow({ where: { formKey: rdef.key } });
  const rf = llenar(rdef, k, { process: p.id }, "c");
  await k.act("calidad", A.saveQualityRecord, { formKey: "acta", supersedes: old.id, ...llenar(forms.find((f) => f.key === "acta")!, k, { process: p.id }, "z").form }, { fails: /mismo formato/ });
  const nid2 = idDe(await k.act("calidad", A.saveQualityRecord, { formKey: rdef.key, supersedes: old.id, ...rf.form }));
  const o2 = await k.db.qualityRecord.findUniqueOrThrow({ where: { id: old.id } });
  k.check("saveQualityRecord", o2.status === "superseded" && o2.supersededById === nid2 && (await k.db.qualityRecord.findUniqueOrThrow({ where: { id: nid2 } })).supersedesId === old.id, "la reevaluación reemplaza a la anterior");
  await k.act("calidad", A.saveQualityRecord, { formKey: rdef.key, supersedes: old.id, ...rf.form }, { fails: /reemplazado|ya se reevaluó/ });
  await k.act("calidad", A.saveQualityRecord, { id: old.id, ...rf.form }, { fails: /reemplazado/ });
  // Doble envío del mismo formato
  const q = llenar(rdef, k, { process: p.id }, "doble").form;
  const [d1, d2] = [idDe(await k.act("calidad", A.saveQualityRecord, { formKey: rdef.key, ...q })), idDe(await k.act("calidad", A.saveQualityRecord, { formKey: rdef.key, ...q }))];
  k.check("saveQualityRecord", !!d1 && d1 === d2, "el doble envío abre el mismo registro");
  await k.act("calidad", A.saveQualityRecord, { formKey: rdef.key, ...q, "f.probability": "77" }, { fails: /opción no válida/ });
  await k.act("ajeno", A.saveQualityRecord, { formKey: rdef.key, ...q }, { fails: /tu empresa/ });
  await k.act("ajeno", A.saveQualityRecord, { id: d1, ...q }, { fails: /no encontrado/i });
  await k.act("ajeno", A.signQuality, { id: d1, ...firma("elabora") }, { fails: /no encontrado/i });
  await k.act("ajeno", A.toggleQualityRecord, { id: d1, status: "closed" }, { fails: /no encontrado/i });
  await k.act("ajeno", A.voidQuality, { id: d1, reason: "borrar lo ajeno" }, { fails: /no encontrado/i });
  await k.act("bodega", A.voidQuality, { id: d1, reason: "no me gusta" }, { fails: /Permiso requerido/ });
  await k.act("calidad", A.voidQuality, { id: d1, reason: "x" }, { fails: /motivo/ });
  await k.act("calidad", A.voidQuality, { id: d1, reason: "Se registró por error" });
  const v = await k.db.qualityRecord.findUniqueOrThrow({ where: { id: d1 } });
  k.check("voidQuality", v.status === "void" && (v.data as { _void?: { reason: string } })._void?.reason === "Se registró por error" && (v.data as { risk?: string }).risk, "anulado con motivo y sin perder los datos");
  await k.act("calidad", A.voidQuality, { id: d1, reason: "Se registró por error" }, { fails: /ya está anulado/ });
  await k.act("calidad", A.saveQualityRecord, { id: d1, ...q }, { fails: /anulado/ });
}
