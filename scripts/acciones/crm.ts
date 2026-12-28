import { type Kit, load, plus } from "./kit";
import { eq, persona } from "./caja";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const idOf = (redirect?: string) => (redirect ?? "").split("/").pop()!.split("?")[0];

export async function run(k: Kit) {
  const A = await load("app/(app)/crm/actions.ts"), P = await load("app/(app)/crm/pipeline-actions.ts");
  const L = await load("app/(app)/lookup-actions.ts"), H = await load("app/(app)/chatter-actions.ts"), E = await load("app/(app)/calendario/actions.ts");
  const db = k.db, v = k.users.ventas.id;
  const lim = await persona(k, "limitadocrm", ["crm.customers.read", "crm.customers.write", "crm.opportunities.read", "crm.opportunities.write", "scope:own:sales", "tasks.read", "tasks.write"]);

  // ───────── Clientes
  const cli = { personType: "JURIDICA", idType: "31", idNumber: "901888001", dv: "", legalName: "Ferretería Uno SAS", tradeName: "Ferretería Uno", vatRegime: "RESPONSABLE_IVA", responsibilities: ["O-13", "O-15"], address: "Cl 1 # 2-3", cityName: "Bogotá, D.C.", department: "Bogotá", cityCode: "11001", phone: "6011234567", mobile: "3001112233", email: "uno@ejemplo.local", einvoiceEmail: "fe@ejemplo.local", website: "https://uno.co", legalRepName: "Ana", legalRepId: "123", ownerId: v, industry: "Construcción", source: "Referido", tags: "vip, norte", notes: "Paga puntual", dataConsentField: "1", dataConsent: true, dataConsentChannel: "FORMULARIO", creditLimit: "1500000.5", pricelistId: "", paymentTermId: "" };
  const r = await k.act("ventas", A.saveCustomer, { ...cli, contactName: "Luis", contactPosition: "Compras", contactEmail: "luis@ejemplo.local", contactPhone: "3005556677" });
  const cid = idOf(r.redirect), get = () => db.customer.findUniqueOrThrow({ where: { id: cid }, include: { contacts: true } });
  let c = await get();
  const fp = () => db.fiscalProfile.findFirst({ where: { partnerType: "customer", partnerId: cid } });
  k.check("saveCustomer", c.name === "Ferretería Uno" && c.taxId?.startsWith("901888001") && eq(c.creditLimit, 1_500_000.5) && c.tags.join() === "vip,norte" && c.dataConsent && c.contacts.length === 1 && c.ownerId === v, JSON.stringify([c.name, c.taxId, c.creditLimit, c.tags]));
  k.check("saveCustomer", (await fp())?.legalName === "Ferretería Uno SAS" && (await fp())?.cityCode === "11001", "perfil del RUT");
  await k.act("ventas", A.saveCustomer, { ...cli, id: cid, phone: "6019999999", creditLimit: String(c.creditLimit) });
  c = await get();
  k.check("saveCustomer", c.phone === "6019999999" && eq(c.creditLimit, 1_500_000.5) && c.contacts.length === 1 && c.notes === "Paga puntual" && c.address === "Cl 1 # 2-3" && c.dataConsent, "editar cambió otros datos");
  await k.act("ventas", A.saveCustomer, { ...cli, id: cid, creditLimit: "", notes: "", tags: "", dataConsent: false });
  c = await get();
  k.check("saveCustomer", c.creditLimit === null && !c.notes && !c.tags.length && !c.dataConsent, `vaciar campos: ${c.creditLimit} «${c.notes}» ${c.tags} ${c.dataConsent}`);
  await k.act("ventas", A.saveCustomer, { ...cli }, { fails: /Ya existe un cliente/ });
  await k.act("ventas", A.saveCustomer, { ...cli, idNumber: "901888002", legalName: "" }, { fails: /razón social/ });
  await k.act("ventas", A.saveCustomer, { ...cli, idNumber: "901888002", email: "malo" }, { fails: /correo/i });
  await k.act("ventas", A.saveCustomer, { ...cli, idNumber: "901888002", creditLimit: "-1" }, { fails: /[Cc]upo/ });
  await k.act("ventas", A.saveCustomer, { ...cli, idNumber: "901888002", cityCode: "11" }, { fails: /5 dígitos/ });
  await k.act("ajeno", A.saveCustomer, { ...cli, id: cid }, { fails: /no encontrado/ });
  await k.act("lector", A.saveCustomer, cli, { fails: /[Pp]ermiso/ });
  await k.act(lim, A.saveCustomer, { ...cli, id: cid, ownerId: "" }, { fails: /no encontrado/ });

  // Contactos
  await k.act("ventas", A.saveCustomerContact, { customerId: cid, contactId: "", contactName: "Marta", contactPosition: "Gerente", contactEmail: "marta@ejemplo.local", contactPhone: "301" });
  const m = await db.contact.findFirstOrThrow({ where: { customerId: cid, name: "Marta" } });
  await k.act("ventas", A.saveCustomerContact, { customerId: cid, contactId: m.id, contactName: "Marta R", contactPosition: "", contactEmail: "", contactPhone: "" });
  const m2 = await db.contact.findUniqueOrThrow({ where: { id: m.id } });
  k.check("saveCustomerContact", m2.name === "Marta R" && !m2.email && !m2.position && (await db.contact.count({ where: { customerId: cid } })) === 2, "contacto");
  await k.act("ventas", A.saveCustomerContact, { customerId: cid, contactName: "" }, { fails: /nombre/i });
  await k.act("ventas", A.saveCustomerContact, { customerId: k.customers[0].id, contactId: m.id, contactName: "X Y" }, { fails: /no está disponible/ });
  await k.act("ajeno", A.saveCustomerContact, { customerId: cid, contactName: "Intruso" }, { fails: /no está disponible/ });

  // ───────── Oportunidades y prospectos
  await k.act("ventas", A.saveOpportunity, { title: "Venta rápida", customerId: cid, amount: "2500000", ownerId: "" });
  const o1 = await db.opportunity.findFirstOrThrow({ where: { title: "Venta rápida" } });
  k.check("saveOpportunity", eq(o1.amount, 2_500_000) && o1.kind === "OPPORTUNITY" && o1.status === "new" && o1.customerId === cid, `${o1.kind} ${o1.amount}`);
  await k.act("ventas", A.saveOpportunity, { title: "", customerId: cid, amount: "", ownerId: "" }, { fails: /título|[Oo]bligatorio|[Ee]scribe/ });
  await k.act("ajeno", A.saveOpportunity, { title: "X ajena", customerId: cid, amount: "", ownerId: "" }, { fails: /no encontrado/ });
  // Archivar con documentos abiertos no se puede
  await k.act("ventas", A.archiveCustomerAction, { id: cid, archive: "1" }, { fails: /No se puede archivar/ });

  const lead = { kind: "LEAD", title: "Quiere bodega", customerId: "", companyName: "Acme Nueva", contactName: "Pedro", email: "pedro@acme.local", phone: "3004445566", taxId: "901888777", city: "Cali", campaign: "Feria", productInterest: "Estantería", qualification: "CALIENTE", amount: "4000000", source: "Referido", ownerId: v, priority: "2", tags: "feria, sur", dataConsent: true, dataConsentChannel: "VERBAL", description: "Llamó" };
  const mkLead = async (x: Any = {}) => idOf((await k.act("ventas", P.createLeadAction, { ...lead, ...x })).redirect);
  const op = (id: string) => db.opportunity.findUniqueOrThrow({ where: { id } });
  const l1 = await mkLead(), l = await op(l1);
  k.check("createLeadAction", l.kind === "LEAD" && eq(l.amount, 4_000_000) && l.priority === 2 && l.tags.join() === "feria,sur" && l.qualification === "CALIENTE" && l.dataConsent && l.companyName === "Acme Nueva", JSON.stringify([l.kind, l.amount, l.tags]));
  await k.act("ventas", P.createLeadAction, { ...lead, title: "", companyName: "", contactName: "" }, { fails: /título|nombre|[Ee]scribe/ });
  await k.act("ventas", P.createLeadAction, { ...lead, email: "malo" }, { fails: /[Cc]orreo/ });
  await k.act("ventas", P.createLeadAction, { ...lead, ownerId: k.users.ajeno.id }, { fails: /persona activa|responsable/i });
  await k.act("lector", P.createLeadAction, lead, { fails: /[Pp]ermiso/ });
  await k.act(lim, P.createLeadAction, { ...lead, ownerId: v }, { fails: /a tu nombre/ });
  // Convertir creando cliente; dos veces no
  await k.act("ventas", P.convertLeadAction, { id: l1, customerMode: "existing", customerId: "" }, { fails: /Elige el cliente/ });
  await k.act("ajeno", P.convertLeadAction, { id: l1, customerMode: "keep" }, { fails: /no encontrada/ });
  const conv = { id: l1, customerMode: "create", customerId: "", amount: "5000000", expectedClose: plus(30), ownerId: v };
  await k.act("ventas", P.convertLeadAction, conv);
  const lc = await op(l1), nc = await db.customer.findFirst({ where: { id: lc.customerId ?? "" }, include: { contacts: true } });
  k.check("convertLeadAction", lc.kind === "OPPORTUNITY" && eq(lc.amount, 5_000_000) && nc?.name === "Acme Nueva" && nc.taxId?.startsWith("901888777") && !!lc.convertedAt && nc.contacts.length === 1, `${lc.kind} ${nc?.name}`);
  await k.act("ventas", P.convertLeadAction, conv, { fails: /Ya es una oportunidad/ });
  k.check("convertLeadAction", (await db.customer.count({ where: { name: "Acme Nueva" } })) === 1, "cliente duplicado");
  const l2 = await mkLead({ title: "Otro" });
  await k.act("ventas", P.convertLeadAction, { ...conv, id: l2 }, { fails: /Ya existe el cliente/ });
  await k.act("ventas", P.convertLeadAction, { ...conv, id: l2, customerMode: "existing", customerId: cid });
  k.check("convertLeadAction", (await op(l2)).customerId === cid, "cliente existente");

  // Editar todo, y que lo no enviado no cambie
  await k.act("ventas", P.updateOpportunityAction, { id: l1, title: "Bodega grande", amount: "6000000", probability: "40", expectedClose: plus(45), ownerId: v, customerId: lc.customerId, contactId: "", source: "Llamada entrante", tags: "a,b", description: "Nueva" });
  let u = await op(l1);
  k.check("updateOpportunityAction", eq(u.amount, 6_000_000) && u.probability === 40 && u.email === "pedro@acme.local" && u.city === "Cali" && u.qualification === "CALIENTE" && u.dataConsent && u.tags.join() === "a,b", "editar borró datos no enviados");
  await k.act("ventas", P.updateOpportunityAction, { id: l1, probability: "140" }, { fails: /0 a 100|[Pp]robabilidad/ });
  await k.act("ventas", P.updateOpportunityAction, { id: l1, title: "" }, { fails: /título|[Ee]scribe/ });
  await k.act("ajeno", P.updateOpportunityAction, { id: l1, title: "Robada" }, { fails: /no encontrada/ });
  await k.act(lim, P.updateOpportunityAction, { id: l1, title: "Ajena" }, { fails: /no encontrada/ });
  await k.act("ventas", P.setPriorityAction, { id: l1, priority: "3" });
  k.check("setPriorityAction", (await op(l1)).priority === 3, "prioridad");
  await k.act("ventas", P.setPriorityAction, { id: l1, priority: "9" }, { fails: /[Pp]rioridad/ });

  // Etapas
  await k.act("ventas", P.moveStageAction, { id: l1, to: "negotiation" }, { fails: /no está permitido/ });
  for (const to of ["qualified", "proposal", "negotiation"]) await k.act("ventas", P.moveStageAction, { id: l1, to });
  u = await op(l1);
  k.check("moveStageAction", u.status === "negotiation" && u.probability === null, `${u.status} ${u.probability}`);
  await k.act("ajeno", P.moveStageAction, { id: l1, to: "won" }, { fails: /no encontrada/ });
  await k.act("ventas", P.markLostAction, { id: l1, reason: "" }, { fails: /motivo/ });
  await k.act("ventas", P.markLostAction, { id: l1, reason: "Sin presupuesto", note: "Volver en marzo" });
  u = await op(l1);
  k.check("markLostAction", u.status === "lost" && u.lostReason === "Sin presupuesto" && !!u.lostAt, u.status);
  await k.act("ventas", P.markWonAction, { id: l1 }, { fails: /reactívala/ });
  await k.act("ventas", P.reopenAction, { id: l1 });
  u = await op(l1);
  k.check("reopenAction", u.status === "new" && !u.lostAt && !u.lostReason, `${u.status} ${u.lostReason}`);
  await k.act("ventas", P.markWonAction, { id: l1 });
  u = await op(l1);
  k.check("markWonAction", u.status === "won" && !!u.wonAt, u.status);
  await k.act("ventas", P.markLostAction, { id: l1, reason: "Otro" }, { fails: /ganada/ });
  await k.act("ventas", P.moveStageAction, { id: l2, to: "lost", reason: "No respondió", note: "" });
  k.check("moveStageAction", (await op(l2)).lostReason === "No respondió", "motivo de pérdida en el tablero");

  // Configuración y asignación en turno
  const cfg = { p_new: 5, p_qualified: 30, p_proposal: 55, p_negotiation: 80, lostReasons: "Precio\nPlazo", sources: "Web\nFeria", useLeads: true, autoAssign: true, assignUserIds: [v, k.users.ventas2.id], staleDays: 7, winOnOrder: true };
  await k.act("gerente", P.saveCrmSettingsAction, cfg);
  const cc = await db.crmConfig.findFirstOrThrow({});
  k.check("saveCrmSettingsAction", (cc.stageProbability as Any).proposal === 55 && cc.lostReasons.length === 2 && cc.staleDays === 7 && cc.assignUserIds.length === 2, "configuración");
  await k.act("gerente", P.saveCrmSettingsAction, { ...cfg, p_new: 101 }, { fails: /0 a 100/ });
  await k.act("gerente", P.saveCrmSettingsAction, { ...cfg, lostReasons: "" }, { fails: /al menos un motivo/ });
  await k.act("gerente", P.saveCrmSettingsAction, { ...cfg, staleDays: 0 }, { fails: /Días/ });
  await k.act(lim, P.saveCrmSettingsAction, cfg, { fails: /equipo comercial/ });
  const t1 = await op(await mkLead({ title: "Turno 1", ownerId: "", taxId: "", email: "", companyName: "T1" })), t2 = await op(await mkLead({ title: "Turno 2", ownerId: "", taxId: "", email: "", companyName: "T2" }));
  k.check("createLeadAction", !!t1.ownerId && !!t2.ownerId && t1.ownerId !== t2.ownerId, `el turno no alternó: ${t1.ownerId} / ${t2.ownerId}`);

  // ───────── Actividades
  const act = (x: object = {}) => ({ entityType: "opportunity", entityId: o1.id, title: "Llamar", kind: "Llamada", assigneeId: v, dueDate: plus(2), ...x });
  await k.act("ventas", H.scheduleActivity, act());
  await k.act("ventas", H.scheduleActivity, act({ title: "Visitar", kind: "Visita" }));
  await k.act("ventas", H.scheduleActivity, act({ title: "" }), { fails: /resumen/ });
  await k.act("ajeno", H.scheduleActivity, act(), { fails: /no encontrado/ });
  const task = (title: string) => db.task.findFirstOrThrow({ where: { sourceId: o1.id, title } });
  k.check("scheduleActivity", (await task("Llamar")).assigneeId === v && (await task("Llamar")).dueDate?.toISOString().slice(0, 10) === plus(2), "tarea ligada");
  const a1 = await task("Llamar"), a2 = await task("Visitar");
  await k.act("ventas", P.activityDoneAction, { taskId: a1.id, done: "1" });
  await k.act("ventas", P.activityDoneAction, { taskId: a1.id, done: "1" });
  const logs = (t: string) => db.activity.count({ where: { entityId: o1.id, content: `Actividad completada: ${t}` } });
  k.check("activityDoneAction", (await task("Llamar")).status === "DONE" && (await logs("Llamar")) === 1, `historial ${await logs("Llamar")}`);
  await k.act("ventas", P.activityDoneAction, { taskId: a1.id, done: "0" });
  k.check("activityDoneAction", (await task("Llamar")).status !== "DONE" && !(await task("Llamar")).completedAt, "reabrir");
  await k.act("ajeno", P.activityDoneAction, { taskId: a1.id, done: "1" }, { fails: /encontr/i });
  const done = { entityType: "opportunity", entityId: o1.id, taskId: a2.id };
  await k.act("ventas", H.completeActivity, done, { plain: true });
  const at = (await task("Visitar")).completedAt?.getTime();
  await new Promise((res) => setTimeout(res, 5));
  await k.act("ventas", H.completeActivity, done, { plain: true });
  k.check("completeActivity", (await task("Visitar")).status === "DONE" && (await logs("Visitar")) === 1 && (await task("Visitar")).completedAt?.getTime() === at, `doble clic: el historial dice «Actividad completada» ${await logs("Visitar")} veces`);

  // ───────── Buscador de clientes
  const lk = await k.call("ventas", L.lookupCustomers, ["ferretería"]);
  k.check("lookupCustomers", lk.value?.length === 1 && lk.value[0].id === cid && /NIT 901888001/.test(lk.value[0].hint ?? ""), JSON.stringify(lk.value));
  k.check("lookupCustomers", ((await k.call("ajeno", L.lookupCustomers, ["ferretería"])).value ?? []).length === 0, "otra empresa ve al cliente");
  k.check("lookupCustomers", ((await k.call(lim, L.lookupCustomers, ["ferretería"])).value ?? []).length === 0, "el vendedor limitado ve un cliente ajeno");
  const qc = await k.call("ventas", L.quickCreateCustomer, ["Cliente al vuelo"]);
  k.check("quickCreateCustomer", (await db.customer.count({ where: { id: qc.value?.id, name: "Cliente al vuelo" } })) === 1, "no creó");
  await k.call("ventas", L.quickCreateCustomer, [""], { fails: /nombre/i });
  await k.act("ventas", A.archiveCustomerAction, { id: qc.value?.id, archive: "1" });
  k.check("archiveCustomerAction", (await db.customer.findUniqueOrThrow({ where: { id: qc.value?.id } })).status === "ARCHIVED" && ((await k.call("ventas", L.lookupCustomers, ["al vuelo"])).value ?? []).length === 0, "archivado sigue en el buscador");
  await k.act("ventas", A.archiveCustomerAction, { id: qc.value?.id, archive: "0" });
  k.check("archiveCustomerAction", (await db.customer.findUniqueOrThrow({ where: { id: qc.value?.id } })).status !== "ARCHIVED", "restaurar");
  await k.act("ajeno", A.archiveCustomerAction, { id: cid, archive: "1" }, { fails: /no encontrado/ });

  // ───────── Calendario (cualquier persona de la empresa)
  const ev = { title: "Comité", day: plus(3), start: "09:00", end: "10:30", location: "Sala 1", description: "Agenda", attendeeIds: [k.users.raso2.id, v], vista: "semana", q: "" };
  const er = await k.act("raso", E.saveCalendarEvent, ev, { open: true });
  const e0 = await db.calendarEvent.findFirstOrThrow({ where: { organizerId: k.users.raso.id } });
  const evt = () => db.calendarEvent.findUniqueOrThrow({ where: { id: e0.id } });
  const notes = (uid: string, t: RegExp) => db.notification.findMany({ where: { userId: uid } }).then((x) => x.filter((y) => t.test(y.title)).length);
  k.check("saveCalendarEvent", e0.startMinute === 540 && e0.endMinute === 630 && e0.attendeeIds.length === 2 && /fecha=/.test(er.redirect ?? "") && (await notes(v, /te invitó: Comité/)) === 1, "reunión");
  await k.act("raso", E.saveCalendarEvent, { ...ev, end: "08:00" }, { fails: /fin posterior/ });
  await k.act("raso", E.saveCalendarEvent, { ...ev, day: "2026-02-30" }, { fails: /fecha válida/ });
  await k.act("raso", E.saveCalendarEvent, { ...ev, title: "" }, { fails: /título/ });
  await k.act("raso", E.saveCalendarEvent, { ...ev, attendeeIds: [k.users.ajeno.id] }, { fails: /asistentes activos/ });
  await k.act("raso2", E.saveCalendarEvent, { ...ev, id: e0.id, title: "Tomada" }, { fails: /ya no se puede editar/ });
  await k.act("ajeno", E.saveCalendarEvent, { ...ev, id: e0.id, attendeeIds: [] }, { fails: /ya no se puede editar/ });
  await k.act("raso", E.saveCalendarEvent, { ...ev, id: e0.id, start: "11:00", end: "12:00" }, { open: true });
  k.check("saveCalendarEvent", (await evt()).startMinute === 660 && (await notes(v, /Cambió la reunión/)) === 1 && (await notes(v, /te invitó/)) === 1, "mover la hora y avisar");
  await k.act("raso2", E.leaveCalendarEvent, { id: e0.id, fecha: ev.day, vista: "semana", q: "" }, { plain: true, open: true });
  k.check("leaveCalendarEvent", (await evt()).attendeeIds.join() === v && (await notes(k.users.raso.id, /salió de la reunión/)) === 1, "salir");
  for (const who of ["raso2", "ajeno"] as const) await k.act(who, E.cancelCalendarEvent, { id: e0.id, fecha: ev.day }, { plain: true, open: true });
  k.check("cancelCalendarEvent", !(await evt()).canceledAt, "la canceló quien no la organiza");
  await k.act("raso", E.cancelCalendarEvent, { id: e0.id, fecha: ev.day, vista: "mes", q: "" }, { plain: true, open: true });
  k.check("cancelCalendarEvent", !!(await evt()).canceledAt && (await notes(v, /Se canceló/)) === 1, "cancelar y avisar");
  await k.act("raso", E.saveCalendarEvent, { ...ev, id: e0.id }, { fails: /ya no se puede editar/ });
}
