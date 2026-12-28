import { availableTransitions, blockedTransitions, executeTransition, getWorkflow } from "@/lib/core/workflow";
import { getEntity } from "@/lib/core/entities";
import { METRICS } from "@/lib/analytics/metrics";
import { type Fields, type Kit, load } from "./kit";
import { niega } from "./plataforma";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function run(k: Kit) {
  const B = await load("app/(app)/studio/actions.ts"), X = await load("app/(app)/x/actions.ts");
  const key = "visita_tecnica", ent = `x:${key}`, obj = () => k.db.customEntity.findFirstOrThrow({ where: { key } });

  // ═══ Objeto propio ═══
  const of: Fields = { key: "", label: "Visita técnica", labelPlural: "Visitas técnicas", icon: "truck", prefix: "VIS", hasLines: true, states: "Programada, En sitio, Cerrada" };
  await k.act("admin", X.saveCustomEntity, { ...of, prefix: "FV" }, { fails: /prefijo FV ya se usa/ });
  await k.act("admin", X.saveCustomEntity, { ...of, labelPlural: "" }, { fails: /plural/ });
  await k.act("ventas", X.saveCustomEntity, of, { fails: /Permiso requerido/ });
  const made = await k.act("admin", X.saveCustomEntity, of);
  const wf0 = await getWorkflow(k.db, ent);
  k.check("saveCustomEntity", made.redirect === `/studio/fields?entity=${encodeURIComponent(ent)}` && (await obj()).prefix === "VIS" && (await obj()).hasLines && wf0?.states.map((s) => s.label).join() === "Programada,En sitio,Cerrada,Cancelado" && wf0.transitions.length === 4, `objeto y su flujo: ${wf0?.states.map((s) => s.label)} / ${wf0?.transitions.length}`);
  await k.act("admin", X.saveCustomEntity, { ...of, prefix: "" }, { fails: /Ya existe un objeto/ });

  // ═══ Campos: un campo de cada tipo ═══
  const add = (label: string, type: string, extra: Fields = {}, o = {}, entityType = ent) => k.act("admin", B.saveField, { entityType, label, type, ...extra }, o);
  await add("Título", "text", { required: true, maxLength: "20", helpText: "Corto" });
  await add("Detalle", "textarea"); await add("Horas", "number", { min: "1", max: "24" }); await add("Valor", "currency"); await add("Fecha", "date"); await add("Llegada", "datetime"); await add("Garantía", "boolean");
  await add("Zona comercial", "select", { options: "Norte\nSur\nce: Centro" }); await add("Servicios", "multiselect", { options: "Aseo\nPintura" });
  await add("Encargado", "user"); await add("Cliente", "relation", { relationTarget: "customer" }); await add("Correo", "email"); await add("Teléfono", "phone"); await add("Enlace", "url");
  await add("Placa", "text", { pattern: "^[A-Z]{3}\\d{3}$", patternMessage: "La placa es AAA123" });
  await add("Producto", "relation", { relationTarget: "product", required: true }, {}, `${ent}:line`); await add("Cantidad", "number", {}, {}, `${ent}:line`);
  await add("Color preferido", "text", {}, {}, "customer");
  const defs = () => k.db.customFieldDefinition.findMany({ where: { entityType: ent }, orderBy: { position: "asc" } });
  const def = async (x: string, entityType = ent) => k.db.customFieldDefinition.findFirstOrThrow({ where: { entityType, key: x } });
  k.check("saveField", (await defs()).map((d) => d.key).join() === "titulo,detalle,horas,valor,fecha,llegada,garantia,zona_comercial,servicios,encargado,cliente,correo,telefono,enlace,placa", `claves y orden: ${(await defs()).map((d) => d.key)}`);
  k.check("saveField", ((await def("zona_comercial")).options as Any[]).map((x) => `${x.value}:${x.label}`).join() === "norte:Norte,sur:Sur,ce:Centro", "opciones de la lista");
  await add("Título", "text", {}, { fails: /Ya existe el campo/ }); await add("", "text", {}, { fails: /nombre del campo/ }); await add("Otra", "lista", {}, { fails: /Tipo inválido/ });
  await add("Lista vacía", "select", { options: " \n " }, { fails: /al menos una opción/ }); await add("Patrón", "text", { pattern: "[" }, { fails: /Expresión regular/ });
  await add("Rara", "relation", { relationTarget: "factura" }, { fails: /con qué se relaciona/ }); await add("X", "text", {}, { fails: /Entidad no personalizable/ }, "x:no_existe");
  await k.act("ajeno", B.saveField, { entityType: ent, label: "Intruso", type: "text" }, { fails: /Entidad no personalizable/ });
  await k.act("ventas", B.saveField, { entityType: ent, label: "Intruso", type: "text" }, { fails: /Permiso requerido/ });

  const zona = await def("zona_comercial");
  await k.act("admin", B.editField, { id: zona.id, label: "Zona", options: "Sur\nNorte\nOriente", helpText: "Dónde queda", position: "1" });
  const z = await def("zona_comercial");
  k.check("editField", z.label === "Zona" && z.type === "select" && z.position === 0 && (z.options as Any[]).map((x) => x.value).join() === "sur,norte,oriente", "debía cambiar nombre y opciones conservando sus valores");
  await k.act("admin", B.editField, { id: z.id, label: "" }, { fails: /nombre del campo/ });
  await k.act("admin", B.editField, { id: z.id, label: "Zona", options: "" }, { fails: /al menos una opción/ });
  await k.act("ajeno", B.editField, { id: z.id, label: "Hackeado" }, { fails: /no encontrad/i });
  await k.act("admin", B.editField, { id: z.id, label: "Zona", options: "ce: Centro\nSur\nNorte", position: "8" });

  // ═══ Registros ═══
  const val: Fields = {
    entityKey: key, cf_titulo: "Revisión", cf_detalle: "Todo\nbien", cf_horas: "2,5", cf_valor: "$ 1.234.567,89", cf_fecha: "15/03/2026", cf_llegada: "2026-03-15T08:30", cf_garantia: true, cf_zona_comercial: "ce", cf_servicios: ["aseo", "pintura"],
    cf_encargado: k.users.bodega.id, cf_cliente: k.customers[0].id, cf_correo: "Ana@Ejemplo.local", cf_telefono: "300 123 4567", cf_enlace: "https://ejemplo.local", cf_placa: "ABC123", lines: JSON.stringify([{ producto: k.goods[0].id, cantidad: "3" }, { producto: k.goods[1].id, cantidad: "1.000" }]),
  };
  const recs = () => k.db.customRecord.findMany({ where: { entityKey: key }, include: { lines: { orderBy: { position: "asc" } } }, orderBy: { createdAt: "asc" } });
  for (const [f, v, re] of [["cf_titulo", "", /Título es obligatorio/], ["cf_titulo", "x".repeat(21), /máximo 20/], ["cf_horas", "30", /≤ 24/], ["cf_horas", "dos", /numérico/], ["cf_fecha", "31/02/2026", /fecha válida/], ["cf_zona_comercial", "marte", /opción válida/], ["cf_correo", "x", /email válido/], ["cf_telefono", "x", /teléfono válido/], ["cf_enlace", "x", /URL válida/], ["cf_placa", "abc", /AAA123/]] as [string, string, RegExp][]) await k.act("gerente", X.saveRecord, { ...val, [f]: v }, { fails: re });
  const theirs = await k.other.db.customer.create({ data: { organizationId: k.other.org.id, name: "Cliente ajeno" } });
  await k.act("gerente", X.saveRecord, { ...val, cf_cliente: theirs.id }, { fails: /no existe/ });
  await k.act("gerente", X.saveRecord, { ...val, cf_encargado: k.users.ajeno.id }, { fails: /no existe/ });
  await k.act("gerente", X.saveRecord, { ...val, lines: JSON.stringify([{ cantidad: "3" }]) }, { fails: /Producto es obligatorio/ });
  await k.act("gerente", X.saveRecord, { ...val, lines: "{" }, { fails: /No se pudieron leer las líneas/ });
  await k.act("ventas", X.saveRecord, val, { fails: /Permiso requerido/ });
  await k.act("ajeno", X.saveRecord, val, { fails: /Objeto no encontrado/ });
  k.check("saveRecord", (await recs()).length === 0, "los intentos con error no debían dejar registros");
  const cr = await k.act("gerente", X.saveRecord, val);
  let [r] = await recs(); let d = r.data as Any;
  k.check("saveRecord", cr.redirect === `/x/${key}/${r.id}` && /^VIS/.test(r.number) && r.status === "draft" && r.ownerId === k.users.gerente.id && r.lines.length === 2, `registro: ${r.number} ${r.status}`);
  k.check("saveRecord", d.horas === 2.5 && d.valor === 1234567.89 && d.fecha === "2026-03-15" && String(d.llegada).startsWith("2026-03-15T08:30") && d.garantia === true && d.zona_comercial === "ce" && d.servicios.join() === "aseo,pintura" && d.correo === "ana@ejemplo.local" && d.cliente === k.customers[0].id, `valores: ${JSON.stringify(d)}`);
  k.check("saveRecord", (r.lines[1].data as Any).cantidad === 1000, `«1.000» en una línea: ${JSON.stringify(r.lines[1].data)}`);

  // Campo desactivado: no aparece, pero su dato se conserva al editar
  await k.act("admin", B.toggleField, { id: (await def("detalle")).id }, { plain: true });
  k.check("toggleField", !(await def("detalle")).active, "debía desactivarse");
  const e2 = { ...val, id: r.id, cf_titulo: "Editada", cf_garantia: false, cf_detalle: undefined, lines: JSON.stringify([{ producto: k.goods[2].id, cantidad: "7" }]) };
  await k.act("gerente", X.saveRecord, e2);
  [r] = await recs(); d = r.data as Any;
  k.check("saveRecord", (await recs()).length === 1 && d.titulo === "Editada" && d.garantia === false && d.detalle === "Todo\nbien" && r.lines.length === 1 && (r.lines[0].data as Any).cantidad === 7, `editado: ${JSON.stringify(d)}`);
  await k.act("admin", B.toggleField, { id: (await def("detalle")).id }, { plain: true });
  const det = await def("detalle"), active = det.active;
  await k.run("ajeno", () => B.toggleField(fdOf({ id: det.id })));
  k.check("toggleField", active && (await def("detalle")).active, "debía reactivarse, y otra empresa no debía poder tocarlo");
  await k.act("ajeno", X.saveRecord, { ...val, id: r.id }, { fails: /no encontrad/i });

  await k.act("admin", X.editCustomEntity, { id: (await obj()).id, label: "Visita", labelPlural: "Visitas", icon: "calendar", titleField: "titulo", active: true });
  k.check("editCustomEntity", (await obj()).label === "Visita" && (await obj()).titleField === "titulo" && (await obj()).hasLines, "debía cambiar nombre y título sin perder las líneas");
  await k.act("admin", X.editCustomEntity, { id: (await obj()).id, label: "Visita", labelPlural: "Visitas", titleField: "inventado", active: true }, { fails: /no existe/ });
  await k.act("ajeno", X.editCustomEntity, { id: (await obj()).id, label: "Y", labelPlural: "Y" }, { fails: /no encontrad/i });

  // ═══ Flujo ═══
  const wf = (await getWorkflow(k.db, ent))!, W = { workflowId: wf.id }, flow = async () => (await getWorkflow(k.db, ent))!;
  await k.act("admin", B.addState, { ...W, label: "En revisión", color: "amber" });
  await k.act("admin", B.addState, { ...W, label: "En Revisión" }, { fails: /Ya existe ese estado/ });
  await k.act("admin", B.addState, { ...W, label: "" }, { fails: /nombre del estado/ });
  await k.act("ajeno", B.addState, { ...W, label: "Intruso" }, { fails: /no encontrad/i });
  const st = (await flow()).states.find((s) => s.key === "en_revision")!;
  k.check("addState", st?.color === "amber" && !st.isFinal && (await flow()).states.length === 5, "debía agregarse al final");
  await k.act("admin", B.renameState, { ...W, stateId: st.id, label: "Por revisar", color: "blue" });
  await k.act("admin", B.renameState, { ...W, stateId: st.id, label: "" }, { fails: /nombre del estado/ });
  await k.act("ajeno", B.renameState, { ...W, stateId: st.id, label: "Intruso" }, { fails: /no encontrad/i });
  k.check("renameState", (await flow()).states.find((s) => s.id === st.id)?.label === "Por revisar" && (await flow()).states.find((s) => s.id === st.id)?.key === "en_revision", "debía cambiar el nombre y no la clave");
  const tf: Fields = { ...W, label: "Enviar a revisar", fromKey: "draft", toKey: "en_revision", permission: `custom.${key}.write`, guardField: "customFields.garantia", guardOp: "is_true", guardValue: "", approvalOp: "gt", approvalRole: "MANAGEMENT", pendingState: "draft" };
  await k.act("admin", B.addTransition, tf);
  await k.act("admin", B.addTransition, { ...tf, label: "" }, { fails: /Nombre de la acción/ });
  await k.act("admin", B.addTransition, { ...tf, toKey: "draft" }, { fails: /distintos/ });
  await k.act("admin", B.addTransition, { ...tf, toKey: "marte" }, { fails: /estados que existan/ });
  await k.act("admin", B.addTransition, { ...tf, permission: "org.users.manage" }, { fails: /quién puede hacerlo/ });
  await k.act("admin", B.addTransition, { ...tf, approvalField: "customFields.valor", approvalValue: "5", approvalRole: "NADIE" }, { fails: /quién aprueba/ });
  await k.act("ajeno", B.addTransition, tf, { fails: /no encontrad/i });
  // La pantalla permite elegir la condición y dejar el valor vacío: el paso queda bloqueado para siempre sin avisar
  await k.act("admin", B.addTransition, { ...tf, label: "Con valor vacío", guardField: "number", guardOp: "eq", guardValue: "" }, { fails: /valor/ });
  await k.act("admin", B.addTransition, { ...W, label: "Cerrar con visto bueno", fromKey: "en_revision", toKey: "s2", permission: `custom.${key}.write`, guardOp: "eq", approvalField: "customFields.valor", approvalOp: "gt", approvalValue: "1000000", approvalRole: "MANAGEMENT", pendingState: "s1" });
  const step = async (label: string) => { const t = (await flow()).transitions.find((x) => x.label === label)!; const ctx = await k.ctx("gerente"); return k.run("gerente", () => executeTransition(ctx, ent, r.id, t.id)); };
  const load1 = () => getEntity(ent).load(k.db, r.id) as Promise<Any>, ctx = await k.ctx("gerente");
  k.check("addTransition", !(await availableTransitions(ctx, ent, await load1())).transitions.some((t) => t.label === "Enviar a revisar") && (await blockedTransitions(ctx, await flow(), ent, await load1())).some((t) => t.missing.includes("Garantía")), "sin garantía el paso no debía estar disponible y debía decir qué falta");
  await k.act("gerente", X.saveRecord, { ...val, id: r.id });
  await step("Enviar a revisar");
  k.check("addTransition", (await recs())[0].status === "en_revision", "con garantía debía avanzar");
  const pend = await step("Cerrar con visto bueno");
  k.check("addTransition", pend.pendingApproval && (await recs())[0].status === "s1" && (await k.db.approval.count({ where: { entityId: r.id, status: "PENDING", requiredRoleKey: "MANAGEMENT" } })) === 1, "sobre un millón debía pedir aprobación");
  await k.db.approval.deleteMany({ where: { entityId: r.id } });
  await k.db.customRecord.update({ where: { id: r.id }, data: { status: "s2" } });
  await k.act("gerente", X.saveRecord, { ...val, id: r.id }, { fails: /cerrado/ });
  const gone = (await flow()).transitions.find((t) => t.label === "Enviar a revisar")!;
  await k.run("ajeno", () => B.deleteTransition(fdOf({ ...W, transitionId: gone.id })));
  k.check("deleteTransition", (await flow()).transitions.some((t) => t.id === gone.id), "otra empresa no debía borrar pasos");
  const nt = (await flow()).transitions.length;
  await k.act("admin", B.deleteTransition, { ...W, transitionId: gone.id }, { plain: true });
  k.check("deleteTransition", (await flow()).transitions.length === nt - 1 && !(await flow()).transitions.some((t) => t.id === gone.id), "debía borrar solo ese paso");

  // ═══ Reglas y automatizaciones ═══
  const actions = [
    { type: "NOTIFY", to: { role: "QUALITY" }, title: "Visita {{number}}", body: "Nueva" }, { type: "CREATE_TASK", title: "Preparar {{number}}", assignTo: "owner", dueInDays: 2 }, { type: "ADD_ACTIVITY", content: "Automática {{number}}" },
    { type: "SET_FIELD", field: "titulo", value: "Por regla" }, { type: "CREATE_INSIGHT", severity: "HIGH", title: "Ojo {{number}}", recommendedAction: "Llamar" }, { type: "SET_STATUS", status: "s1" }, { type: "CREATE_APPROVAL", role: "MANAGEMENT", reason: "Revisar {{number}}", onApproveState: "", onRejectState: "" },
  ];
  const cond = { all: [{ field: "entityKey", op: "eq", value: key }, { field: "customFields.valor", op: "gt", value: "2000000" }] };
  const af: Fields = { name: "Visitas grandes", description: "Prueba", kind: "RULE", trigger: "CustomRecordCreated", conditions: JSON.stringify(cond), actions: JSON.stringify(actions) };
  for (const [patch, re] of [
    [{ name: "" }, /Nombre obligatorio/], [{ trigger: "Nada" }, /Evento inválido/], [{ actions: "[]" }, /al menos una acción/], [{ actions: "{" }, /Definición inválida/], [{ conditions: JSON.stringify({ all: [{ field: "number", op: "eq", value: "" }] }) }, /valor de cada condición/],
    [{ conditions: JSON.stringify({ all: [{ field: "x", op: "gt", value: "1.000.000" }] }) }, /no es un número/], [{ actions: JSON.stringify([{ type: "NOTIFY", to: { role: "QUALITY" }, title: "" }]) }, /escribe el título/], [{ actions: JSON.stringify([{ type: "SET_STATUS", status: "" }]) }, /elige un estado/],
    [{ actions: JSON.stringify([{ type: "SET_FIELD", field: "nada", value: "1" }]) }, /no existe/], [{ actions: JSON.stringify([{ type: "CREATE_INVOICE" }]) }, /no aplica/], [{ actions: JSON.stringify([{ type: "CREATE_APPROVAL", role: "", reason: "x" }]) }, /rol que aprueba/], [{ actions: JSON.stringify([{ type: "NOTIFY", to: { user: k.users.ajeno.id }, title: "x" }]) }, /no está en la empresa/],
  ] as [Fields, RegExp][]) await k.act("admin", B.saveAutomation, { ...af, ...patch }, { fails: re });
  await k.act("ventas", B.saveAutomation, af, { fails: /Permiso requerido/ });
  await k.act("admin", B.saveAutomation, af);
  const auto = () => k.db.automation.findFirst({ where: { name: { startsWith: "Visitas grandes" } } });
  let a = (await auto())!;
  k.check("saveAutomation", a?.enabled && a.kind === "RULE" && (a.actions as Any[]).length === 7, "debía quedar encendida con sus acciones");
  const make = async (valor: string) => { await k.act("gerente", X.saveRecord, { ...val, cf_valor: valor }); const l = await recs(); return l[l.length - 1]; };
  const small = await make("1.500.000"), big = await make("2.500.000");
  const made2 = async (id: string, number: string) => [await k.db.task.count({ where: { sourceId: id, title: `Preparar ${number}`, assigneeId: k.users.gerente.id } }), await k.db.notification.count({ where: { title: `Visita ${number}`, userId: k.users.calidad.id } }), await k.db.activity.count({ where: { entityId: id, content: `Automática ${number}` } }), await k.db.insight.count({ where: { entityId: id, title: `Ojo ${number}` } }), await k.db.approval.count({ where: { entityId: id, reason: `Revisar ${number}` } })].join();
  const runs = async () => (await k.db.automationRun.findMany({ where: { automationId: a.id } })).map((x) => JSON.stringify(x)).join(" ").slice(0, 400);
  k.check("saveAutomation", (await made2(small.id, small.number)) === "0,0,0,0,0", "bajo el valor no debía correr");
  k.check("saveAutomation", (await made2(big.id, big.number)) === "1,1,1,1,1" && (big.data as Any).titulo === "Por regla" && big.status === "s1", `la regla debía correr completa: ${await made2(big.id, big.number)} ${(big.data as Any).titulo} ${big.status} ${await runs()}`);
  await k.act("admin", B.saveAutomation, { ...af, id: a.id, name: "Visitas grandes 2", kind: "AUTOMATION" });
  a = (await auto())!;
  k.check("saveAutomation", a.name === "Visitas grandes 2" && (await k.db.automation.count({ where: { name: { startsWith: "Visitas grandes" } } })) === 1, "editar no debía duplicarla");
  await k.act("ajeno", B.saveAutomation, { ...af, id: a.id, trigger: "CustomerCreated", conditions: "", actions: JSON.stringify([{ type: "NOTIFY", to: "owner", title: "x" }]) }, { fails: /no encontrad/i });
  await k.act("admin", B.toggleAutomation, { id: a.id, enabled: "0" }, { plain: true });
  await k.act("admin", B.toggleAutomation, { id: a.id, enabled: "0" }, { plain: true });
  k.check("toggleAutomation", !(await auto())!.enabled && (await k.db.auditLog.count({ where: { entityId: a.id, action: "AutomationDisabled" } })) === 1, "doble clic debía apagarla una sola vez");
  const off = await make("3.000.000");
  k.check("toggleAutomation", (await made2(off.id, off.number)) === "0,0,0,0,0", "apagada no debía correr");
  await k.run("ajeno", () => B.toggleAutomation(fdOf({ id: a.id, enabled: "1" })));
  k.check("toggleAutomation", !(await auto())!.enabled, "otra empresa no debía encenderla");
  await k.act("admin", B.toggleAutomation, { id: a.id, enabled: "1" }, { plain: true });
  k.check("toggleAutomation", (await auto())!.enabled, "debía encenderse");
  await k.act("ajeno", B.deleteAutomation, { id: a.id }, { fails: /no encontrad/i });
  await k.act("admin", B.deleteAutomation, { id: a.id });
  k.check("deleteAutomation", !(await auto()), "debía borrarse");
  await k.act("admin", B.deleteAutomation, { id: a.id }, { fails: /no encontrad/i });

  // ═══ Tablero y plantillas de documento ═══
  const dash = () => k.db.dashboard.findFirstOrThrow({ where: { isDefault: true } }), old = (await dash()).widgets;
  const widget = [{ type: "kpi", metric: METRICS[0].key, title: METRICS[0].label }, { type: "kpi", metric: "inventada", title: "No" }, { type: "tasks", title: "Mis tareas" }].map((w) => JSON.stringify(w));
  await k.act("admin", B.saveDashboard, { widget });
  k.check("saveDashboard", ((await dash()).widgets as Any[]).map((w) => w.metric ?? w.type).join() === `${METRICS[0].key},tasks`, `tablero: ${JSON.stringify((await dash()).widgets)}`);
  await k.act("admin", B.saveDashboard, {});
  k.check("saveDashboard", ((await dash()).widgets as Any[]).length === 0 && (await k.db.dashboard.count({ where: { isDefault: true } })) === 1, "sin nada marcado debía quedar vacío, no duplicado");
  await k.act("ventas", B.saveDashboard, { widget }, { fails: /Permiso requerido/ });
  await k.db.dashboard.update({ where: { id: (await dash()).id }, data: { widgets: old as Any } });
  const tpl: Fields = { name: "Carta de prueba", entityType: "quote", body: "Hola {{customer.name}}" }, tq = () => k.db.documentTemplate.findMany({ where: { name: { startsWith: "Carta de prueba" } } });
  await k.act("admin", B.saveDocTemplate, tpl);
  await k.act("admin", B.saveDocTemplate, { ...tpl, id: (await tq())[0].id, body: "Buenas {{number}}" });
  k.check("saveDocTemplate", (await tq()).length === 1 && (await tq())[0].body === "Buenas {{number}}", "editar no debía duplicar");
  await k.act("admin", B.saveDocTemplate, { ...tpl, name: "" }, { fails: /obligatorios/ });
  await k.act("ajeno", B.saveDocTemplate, { ...tpl, id: (await tq())[0].id }, { fails: /no encontrad/i });
  await k.db.documentTemplate.deleteMany({ where: { id: (await tq())[0].id } });

  // Un campo llamado «Status» no debe confundirse con el estado del registro (los pasos del flujo desaparecerían)
  await k.act("admin", X.saveCustomEntity, { key: "", label: "Equipo prestado", labelPlural: "Equipos prestados", prefix: "", states: "" });
  await add("Status", "text", {}, {}, "x:equipo_prestado");
  await k.act("gerente", X.saveRecord, { entityKey: "equipo_prestado", cf_status: "Bueno", lines: "[]" });
  const loan = await k.db.customRecord.findFirstOrThrow({ where: { entityKey: "equipo_prestado" } });
  const steps = await availableTransitions(await k.ctx("gerente"), "x:equipo_prestado", (await getEntity("x:equipo_prestado").load(k.db, loan.id))!);
  k.check("saveField", loan.status === "draft" && steps.transitions.length === 2, `un campo llamado «Status» deja el registro sin pasos: ${steps.transitions.length} de 2`);

  // Doble clic en «Agregar paso»: no deben quedar dos botones iguales
  const w2 = (await getWorkflow(k.db, "x:equipo_prestado"))!, dup: Fields = { workflowId: w2.id, label: "Repetido", fromKey: w2.states[0].key, toKey: w2.states[1].key, permission: "custom.equipo_prestado.write", guardOp: "eq", approvalOp: "gt" };
  await k.act("admin", B.addTransition, dup); await k.run("admin", () => B.addTransition(undefined, fdOf(dup as Record<string, string>)));
  k.check("addTransition", (await getWorkflow(k.db, "x:equipo_prestado"))!.transitions.filter((t) => t.label === "Repetido").length === 1, "doble clic en «Agregar paso» deja dos botones iguales");

  // El objeto apagado no recibe registros
  await k.act("admin", X.editCustomEntity, { id: (await obj()).id, label: "Visita", labelPlural: "Visitas", icon: "calendar", titleField: "titulo", active: false });
  await k.act("gerente", X.saveRecord, val, { fails: /Objeto no encontrado/ });
  await k.act("admin", X.editCustomEntity, { id: (await obj()).id, label: "Visita", labelPlural: "Visitas", icon: "calendar", titleField: "titulo", active: true });
}
const fdOf = (o: Record<string, string>) => { const f = new FormData(); for (const [a, b] of Object.entries(o)) f.append(a, b); return f; };
