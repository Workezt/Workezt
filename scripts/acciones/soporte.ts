import { type Kit, load } from "./kit";
import { persona } from "./caja";
import { placeOrder } from "@/lib/apps/sales-orders";

const H = 36e5;

export async function run(k: Kit) {
  const A = await load("app/(app)/helpdesk/actions.ts"), db = k.db;
  const ag = await persona(k, "agente", ["helpdesk.read", "helpdesk.write", "crm.customers.read"]), jefe = await persona(k, "jefesoporte", ["helpdesk.*"]);
  const lim = await persona(k, "agentelim", ["helpdesk.read", "helpdesk.write", "scope:own:helpdesk"]);

  // ───────── Equipo, respuestas y ajustes
  const team = { name: "Garantías", description: "Postventa", fr0: 8, fr1: 4, fr2: 2, fr3: 1, sla0: 72, sla1: 48, sla2: 24, sla3: 8, assignMode: "round_robin", memberIds: [k.users[ag].id, k.users[jefe].id], publicForm: true };
  await k.act(jefe, A.upsertTeam, team);
  const t = await db.helpdeskTeam.findFirstOrThrow({ where: { name: "Garantías" } });
  await k.act(jefe, A.upsertTeam, { ...team, id: t.id, description: "Postventa y repuestos" });
  k.check("upsertTeam", (await db.helpdeskTeam.count({ where: { name: "Garantías" } })) === 1 && t.memberIds.length === 2 && t.publicForm, "equipo");
  await k.act(jefe, A.upsertTeam, { ...team, name: "" }, { fails: /nombre del equipo/ });
  await k.act(jefe, A.upsertTeam, { ...team, name: "X", sla1: 0 }, { fails: /Horas inválidas/ });
  await k.act(jefe, A.upsertTeam, { ...team, name: "X", fr1: 99 }, { fails: /primera respuesta/ });
  await k.act(jefe, A.upsertTeam, { ...team, name: "X", memberIds: [] }, { fails: /agentes/ });
  await k.act(ag, A.upsertTeam, team, { fails: /[Pp]ermiso/ });
  await k.act(jefe, A.upsertCanned, { name: "Saludo", body: "Hola {cliente}", teamId: t.id });
  const cn = await db.helpdeskCanned.findFirstOrThrow({ where: { name: "Saludo" } });
  await k.act(jefe, A.upsertCanned, { id: cn.id, name: "Saludo", body: "Hola {cliente}, gracias", teamId: "" });
  k.check("upsertCanned", (await db.helpdeskCanned.findUniqueOrThrow({ where: { id: cn.id } })).body.endsWith("gracias") && (await db.helpdeskCanned.count({ where: { name: "Saludo" } })) === 1, "respuesta");
  await k.act(jefe, A.upsertCanned, { name: "Vacía", body: "" }, { fails: /texto/ });
  await k.act(jefe, A.saveSupportSettings, { categories: "Falla\nGarantía\n\nFalla", askRating: true });
  const st = await db.helpdeskSettings.findFirstOrThrow({});
  k.check("saveSupportSettings", st.categories.join() === "Falla,Garantía" && st.askRating, st.categories.join());
  await k.act(ag, A.saveSupportSettings, { categories: "X" }, { fails: /[Pp]ermiso/ });

  // ───────── Tickets
  const tk = { subject: "No enciende", description: "Llegó dañado", customerId: k.customers[0].id, contactName: "", contactEmail: "", contactPhone: "", channel: "phone", teamId: t.id, priority: 2, category: "Falla", tags: "Urgente, urgente, Taladro", assigneeId: "" };
  const mk = async (x: object = {}) => ((await k.act(ag, A.newTicket, { ...tk, ...x })).redirect ?? "").split("/").pop()!;
  const get = (id: string) => db.helpdeskTicket.findUniqueOrThrow({ where: { id } });
  const id = await mk(), id2 = await mk({ subject: "Otro caso" });
  const a = await get(id), b = await get(id2);
  k.check("newTicket", a.contactEmail === "cliente0@ejemplo.local" && a.tags.join() === "urgente,taladro" && a.stage === "new" && a.slaDeadline!.getTime() - a.createdAt.getTime() === 24 * H && a.firstResponseDeadline!.getTime() - a.createdAt.getTime() === 2 * H, "ticket o plazos");
  k.check("newTicket", !!a.assigneeId && !!b.assigneeId && a.assigneeId !== b.assigneeId, "la asignación en turno no alternó");
  await k.act(ag, A.newTicket, { ...tk, subject: "" }, { fails: /asunto/ });
  await k.act(ag, A.newTicket, { ...tk, contactEmail: "malo" }, { fails: /Correo/ });
  await k.act(ag, A.newTicket, { ...tk, assigneeId: k.users.ajeno.id }, { fails: /no pertenece/ });
  await k.act("ajeno", A.newTicket, { ...tk, teamId: "", assigneeId: "" }, { fails: /Cliente no encontrado|equipo/ });

  await k.act(ag, A.reply, { id, kind: "internal", cannedId: "", body: "Revisar bodega", then: "" });
  k.check("reply", (await get(id)).stage === "new" && !(await get(id)).firstResponseAt, "la nota interna contó como respuesta");
  await k.act(ag, A.reply, { id, kind: "public", cannedId: cn.id, body: "Hola, lo revisamos", then: "waiting" });
  const r1 = await get(id);
  k.check("reply", r1.stage === "waiting" && !!r1.firstResponseAt && (await db.helpdeskCanned.findUniqueOrThrow({ where: { id: cn.id } })).uses === 1, `etapa ${r1.stage}`);
  await k.act(ag, A.reply, { id, kind: "public", body: "" }, { fails: /mensaje/ });
  await k.act("ajeno", A.reply, { id, kind: "public", body: "Hola" }, { fails: /no encontrado/ });
  await k.act(lim, A.reply, { id, kind: "public", body: "Hola" }, { fails: /no encontrado/ });

  await k.act(ag, A.changeTicket, { id, priority: 3, assigneeId: k.users[lim].id, category: "Garantía", tags: "a" });
  const c1 = await get(id);
  k.check("changeTicket", c1.priority === 3 && c1.stage === "waiting" && c1.assigneeId === k.users[lim].id && c1.category === "Garantía" && c1.slaDeadline!.getTime() - c1.createdAt.getTime() === 8 * H, "cambio de prioridad o plazo");
  await k.act(ag, A.changeTicket, { id, stage: "inventada" }, { fails: /Etapa/ });
  await k.act(ag, A.changeTicket, { id, priority: 9 }, { fails: /Prioridad/ });
  await k.act("ajeno", A.changeTicket, { id, priority: 1 }, { fails: /no encontrado/ });
  await k.act(lim, A.moveTicketAction, { id, to: "solved" });
  const s1 = await get(id);
  k.check("moveTicketAction", s1.stage === "solved" && !!s1.closedAt, s1.stage);
  await k.act(ag, A.moveTicketAction, { id, to: "in_progress" });
  const s2 = await get(id);
  k.check("moveTicketAction", !s2.closedAt && !!s2.reopenedAt && s2.slaDeadline!.getTime() - s2.reopenedAt!.getTime() === 8 * H, "reabrir reinicia el plazo");
  await k.act(lim, A.moveTicketAction, { id: id2, to: "solved" }, { fails: /no encontrado/ });

  // Cliente sugerido y documentos
  const id3 = await mk({ customerId: "", contactName: "Ana", contactEmail: "cliente1@ejemplo.local" });
  await k.act(ag, A.confirmCustomerAction, { id: id3, accept: "1" }, { fails: /sugerido/ });
  await db.helpdeskTicket.update({ where: { id: id3 }, data: { suggestedCustomerId: k.customers[1].id } });
  await k.act(ag, A.confirmCustomerAction, { id: id3, accept: "1" });
  k.check("confirmCustomerAction", (await get(id3)).customerId === k.customers[1].id && !(await get(id3)).suggestedCustomerId, "vincular");
  const { so } = await placeOrder(k.sys, { customerId: k.customers[0].id, lines: [{ kind: "PRODUCT", productId: k.goods[0].id, description: "P0", quantity: 1 }], ownerId: k.users.ventas.id });
  await k.act(ag, A.linkDocsAction, { id, salesOrder: so.number.toLowerCase(), invoice: "" });
  k.check("linkDocsAction", (await get(id)).salesOrderId === so.id, "pedido relacionado");
  await k.act(ag, A.linkDocsAction, { id, salesOrder: "PV-NO", invoice: "" }, { fails: /No encontramos el pedido/ });
  await k.act(ag, A.linkDocsAction, { id, salesOrder: "", invoice: "" });
  k.check("linkDocsAction", !(await get(id)).salesOrderId, "quitar el vínculo");
  await k.act("ajeno", A.deleteCanned, { id: cn.id });
  k.check("deleteCanned", !!(await db.helpdeskCanned.findUnique({ where: { id: cn.id } })), "otra empresa la borró");
  await k.act(jefe, A.deleteCanned, { id: cn.id });
  k.check("deleteCanned", !(await db.helpdeskCanned.findUnique({ where: { id: cn.id } })), "sigue");
}
