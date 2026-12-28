import type { AsyncLocalStorage } from "node:async_hooks";
import { saveHelpdeskSettings, saveTeam, updateTicket } from "@/lib/apps/helpdesk";
import { createQuote } from "@/lib/apps/sales";
import { shareQuote } from "@/lib/apps/sales-extras";
import { surveyResults, TEMPLATES } from "@/lib/apps/surveys";
import { FIRMA, idDe } from "./calidad";
import { type Fields, type Kit, load, plus, type Result, type Who } from "./kit";

type Q = { id: string; kind: string; options: unknown };
const respuestas = (qs: Q[], n = 4): Fields => Object.fromEntries(qs.map((q) => [`q_${q.id}`, q.kind === "scale" ? String(n) : q.kind === "single" ? (q.options as string[])[0] : q.kind === "multiple" ? (q.options as string[]).slice(0, 2) : `Texto ${n}`]));
/** Las páginas públicas devuelven el error en la dirección (?error=). */
const pub = (r: Result) => decodeURIComponent(r.redirect?.match(/[?&]error=([^&]*)/)?.[1] ?? "");

/** El mismo kit, pero cada empresa navega desde su propia dirección IP (hay un freno por IP en los formularios públicos). */
function conIp(k: Kit): Kit {
  const store = (globalThis as unknown as { __browser: AsyncLocalStorage<object> }).__browser;
  const n = Array.from(k.org.slug as string).reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 16_000_000, 7);
  const ip = `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
  const p = Object.create(k) as Kit;
  p.run = async <T>(who: Who, fn: () => Promise<T>) => {
    const after: Promise<unknown>[] = [];
    return store.run({ jar: k.jars.get(who)!, after, ip }, async () => { try { return await fn(); } finally { await Promise.allSettled(after); } }) as Promise<T>;
  };
  return p;
}

export async function run(kit: Kit) {
  const k = conIp(kit);
  const A = await load("app/(app)/surveys/actions.ts"), F = await load("app/f/public-actions.ts");
  const get = (id: string) => k.db.survey.findUniqueOrThrow({ where: { id }, include: { questions: { orderBy: { position: "asc" } } } });

  // ── Crear desde cada plantilla, tal como sale del formulario («Tipo» siempre viaja con su valor inicial) ──
  const made: Record<string, string> = {};
  for (const [key, t] of Object.entries(TEMPLATES)) {
    made[key] = idDe(await k.act("rrhh", A.newSurvey, { template: key, title: "", kind: "general" }));
    const s = await get(made[key]);
    k.check("newSurvey", s.questions.length === t.questions.length && s.title === t.title && s.status === "draft", `[${key}] trae las preguntas y el título de la plantilla`);
    k.check("newSurvey", s.kind === t.kind, `[${key}] al partir de la plantilla debe quedar de tipo «${t.kind}» y quedó «${s.kind}»`);
    if (key === "climate") k.check("newSurvey", s.anonymous, "la de clima laboral debe nacer anónima");
    if (key === "customer") k.check("newSurvey", s.publicLink, "la de clientes debe nacer con enlace público");
  }
  await k.act("ventas", A.newSurvey, { template: "", title: "X", kind: "general" }, { fails: /Permiso requerido/ });
  await k.act("rrhh", A.newSurvey, { template: "", title: "", kind: "general" }, { fails: /Escribe el título/ });

  for (let i = 0; i < 2; i++) await k.act("rrhh", A.newSurvey, { template: "", title: "Doble clic", kind: "general" });
  k.check("newSurvey", (await k.db.survey.count({ where: { title: "Doble clic" } })) === 1, "doble clic no debe crear dos encuestas");

  // ── En blanco: preguntas de todos los tipos ──
  const id = idDe(await k.act("rrhh", A.newSurvey, { template: "", title: "Pulso del mes", kind: "general" }));
  const save: Fields = { id, title: "Pulso del mes", description: "Cómo vamos", status: "open", anonymous: false, publicLink: true };
  await k.act("rrhh", A.saveSurvey, save, { fails: /al menos una pregunta/ });
  await k.act("rrhh", A.newQuestion, { surveyId: id, label: "", kind: "scale", required: true }, { fails: /Escribe la pregunta/ });
  await k.act("rrhh", A.newQuestion, { surveyId: id, label: "¿Color?", kind: "single", options: "Rojo", required: true }, { fails: /al menos dos opciones/ });
  await k.act("ajeno", A.newQuestion, { surveyId: id, label: "Intruso", kind: "text" }, { fails: /no encontrad/i });
  for (const [kind, label, options] of [["scale", "¿Cómo estás?", ""], ["single", "¿Turno?", "Día\nNoche\n\nDía"], ["multiple", "¿Qué usas?", "Bus\nCarro\nBici"], ["text", "¿Área?", ""], ["textarea", "¿Algo más?", ""], ["text", "Sobra", ""]]) {
    await k.act("rrhh", A.newQuestion, { surveyId: id, label, kind, options, required: kind !== "textarea" });
  }
  let s = await get(id);
  k.check("newQuestion", s.questions.map((q) => q.kind).join() === "scale,single,multiple,text,textarea,text" && (s.questions[1].options as string[]).join() === "Día,Noche" && !s.questions[4].required && s.questions[0].required, "seis preguntas en orden, sin opciones repetidas");
  await k.act("ajeno", A.removeQuestion, { id: s.questions[5].id }, { fails: /Pregunta no encontrada/ });
  await k.act("rrhh", A.removeQuestion, { id: s.questions[5].id });
  await k.act("rrhh", A.reorderQuestion, { id: s.questions[1].id, dir: "up" });
  await k.act("rrhh", A.reorderQuestion, { id: s.questions[1].id, dir: "up" });
  s = await get(id);
  k.check("reorderQuestion", s.questions.map((q) => q.label).join() === "¿Turno?,¿Cómo estás?,¿Qué usas?,¿Área?,¿Algo más?", "sube una posición y arriba del todo no se mueve");
  await k.act("rrhh", A.reorderQuestion, { id: s.questions[0].id, dir: "down" });
  s = await get(id);
  k.check("removeQuestion", s.questions.length === 5 && s.questions[0].label === "¿Cómo estás?", "queda en el orden inicial y sin la que sobraba");
  const qs = s.questions, ok = respuestas(qs);

  // ── Responder ──
  await k.act("raso", A.answer, { surveyId: id, ...ok }, { fails: /no está abierta/, open: true });
  await k.act("rrhh", A.saveSurvey, { ...save, title: "" }, { fails: /Escribe el título/ });
  await k.act("ajeno", A.saveSurvey, save, { fails: /no encontrad/i });
  await k.act("rrhh", A.saveSurvey, save);
  await k.act("rrhh", A.saveSurvey, save);
  s = await get(id);
  k.check("saveSurvey", s.status === "open" && s.publicLink && !s.anonymous && s.description === "Cómo vamos" && (await k.db.notification.count({ where: { userId: k.users.raso.id, link: `/surveys/${id}?tab=answer` } })) === 1, "abierta y avisada una sola vez");
  await k.act("raso", A.answer, { surveyId: id, ...ok, [`q_${qs[0].id}`]: null }, { fails: /Responde: ¿Cómo estás\?/, open: true });
  await k.act("raso", A.answer, { surveyId: id, ...ok, [`q_${qs[0].id}`]: "9" }, { fails: /Calificación inválida/, open: true });
  await k.act("raso", A.answer, { surveyId: id, ...ok, [`q_${qs[1].id}`]: "Tarde" }, { fails: /Opción inválida/, open: true });
  await k.act("raso", A.answer, { surveyId: id, ...ok }, { open: true });
  await k.act("raso", A.answer, { surveyId: id, ...ok }, { fails: /Ya respondiste/, open: true });
  await k.act("ajeno", A.answer, { surveyId: id, ...ok }, { fails: /no encontrad/i, open: true });
  await k.act("raso2", A.answer, { surveyId: id, ...respuestas(qs, 2) }, { open: true });
  // Una obligatoria respondida solo con espacios es una respuesta vacía
  await k.act("bodega", A.answer, { surveyId: id, ...ok, [`q_${qs[3].id}`]: "   " }, { fails: /Responde: ¿Área\?/, open: true });
  const rs = await k.db.surveyResponse.findMany({ where: { surveyId: id, respondentUserId: { in: [k.users.raso.id, k.users.raso2.id] } } });
  k.check("answer", rs.length === 2 && rs.some((r) => (r.answers as Record<string, unknown>)[qs[0].id] === 4 && ((r.answers as Record<string, string[]>)[qs[2].id]).join() === "Bus,Carro"), "dos respuestas completas con su autor");
  await k.act("rrhh", A.newQuestion, { surveyId: id, label: "Tarde", kind: "text" }, { fails: /Ya hay respuestas/ });
  await k.act("rrhh", A.removeQuestion, { id: qs[0].id }, { fails: /Ya hay respuestas/ });
  await k.act("rrhh", A.saveSurvey, { ...save, anonymous: true }, { fails: /no se puede cambiar si la encuesta es anónima/ });

  // ── Enlace público ──
  const send = (token: string, f: Fields) => k.act("anonimo", F.sendSurvey, f, { args: [token], plain: true, open: true });
  const before = await k.db.surveyResponse.count({ where: { surveyId: id } });
  let r = await send(s.publicToken, { ...ok, respondentName: "Cliente Uno", website: "" });
  k.check("sendSurvey", /done=1/.test(r.redirect ?? ""), `respuesta pública aceptada: ${pub(r)}`);
  r = await send(s.publicToken, { ...ok, website: "http://robot" });
  k.check("sendSurvey", /No se pudo enviar/.test(pub(r)), "el robot no pasa");
  r = await send(s.publicToken, { respondentName: "Vacía" });
  k.check("sendSurvey", /Responde:/.test(pub(r)), "vacía se rechaza");
  r = await send("token-inventado-000", ok);
  k.check("sendSurvey", /no disponible/.test(pub(r)), "enlace inventado se rechaza");
  k.check("sendSurvey", (await k.db.surveyResponse.count({ where: { surveyId: id } })) === before + 1 && !!(await k.db.surveyResponse.findFirst({ where: { surveyId: id, respondentName: "Cliente Uno" } })), "solo se guardó la válida");
  await k.act("rrhh", A.saveSurvey, { ...save, status: "closed" });
  r = await send(s.publicToken, ok);
  k.check("saveSurvey", /ya no recibe respuestas/.test(pub(r)), "cerrada no recibe más");
  const res = await surveyResults(k.sys, id);
  k.check("answer", res.total === before + 1 && res.questions[0].count === before + 1, "los resultados cuentan todas las respuestas");

  // ── Copia ──
  await k.act("ajeno", A.copySurvey, { id }, { fails: /no encontrad/i });
  const cp = await get(idDe(await k.act("rrhh", A.copySurvey, { id })));
  k.check("copySurvey", cp.title === "Pulso del mes (copia)" && cp.status === "draft" && cp.questions.length === 5 && cp.publicToken !== s.publicToken && !(await k.db.surveyResponse.count({ where: { surveyId: cp.id } })), "copia en borrador, con otro enlace y sin respuestas");

  // ── Clima anónima elegida a mano como «Clima laboral» ──
  const cid = idDe(await k.act("rrhh", A.newSurvey, { template: "climate", title: "Clima", kind: "climate" }));
  await k.act("rrhh", A.saveSurvey, { id: cid, title: "Clima", description: "", status: "open", anonymous: true, publicLink: true });
  const cs = await get(cid);
  k.check("saveSurvey", cs.anonymous && !cs.publicLink, "la interna no queda con enlace público");
  await k.act("raso", A.answer, { surveyId: cid, ...respuestas(cs.questions) }, { open: true });
  await k.act("raso", A.answer, { surveyId: cid, ...respuestas(cs.questions) }, { fails: /Ya respondiste/, open: true });
  const an = await k.db.surveyResponse.findMany({ where: { surveyId: cid } });
  k.check("answer", an.length === 1 && !an[0].respondentUserId && !an[0].respondentName && (await surveyResults(k.sys, cid)).hidden === true, "anónima de verdad: sin autor y sin resultados con pocas respuestas");
  r = await send(cs.publicToken, respuestas(cs.questions));
  k.check("sendSurvey", /no disponible/.test(pub(r)), "la interna no se responde por enlace");

  // ── Soporte público ──
  const owner = await k.ctx("dueno");
  await saveHelpdeskSettings(owner, { categories: [], askRating: true });
  const team = await saveTeam(owner, { name: "Soporte web", sla: { 0: 72, 1: 48, 2: 24, 3: 8 }, publicForm: true, memberIds: [k.users.ventas.id] });
  const mail = `ana@${k.org.slug}.cliente.local`;
  const tf: Fields = { t: String(Date.now() - 9000), website: "", teamId: team.id, name: "Ana Cliente", email: mail, phone: "300", subject: "No llega", description: "Mi pedido no llega" };
  const tick = (f: Fields) => k.act("anonimo", F.sendTicket, f, { args: [k.org.slug], plain: true, open: true });
  for (const [f, re] of [[{ name: "" }, /tu nombre/], [{ email: "nada" }, /correo válido/], [{ description: "" }, /qué pasó/], [{ teamId: "x" }, /tipo de solicitud/], [{ website: "robot" }, /No se pudo enviar/], [{ t: String(Date.now()) }, /demasiado rápido/]] as [Fields, RegExp][]) {
    const e = pub(await tick({ ...tf, ...f }));
    k.check("sendTicket", re.test(e), `esperaba ${re} y dijo «${e}»`);
  }
  r = await tick(tf);
  const token = r.redirect?.match(/\/f\/t\/([^?]+)/)?.[1] ?? "";
  const t = await k.db.helpdeskTicket.findFirst({ where: { accessToken: token || "-" } });
  k.check("sendTicket", t?.contactEmail === mail && t?.channel === "web" && t?.subject === "No llega" && t?.teamId === team.id && t?.organizationId === k.org.id, `solicitud creada con sus datos: ${pub(r)}`);
  if (t) {
    const reply = async (body: string) => pub(await k.act("anonimo", F.sendCustomerReply, { body }, { args: [token], plain: true, open: true }));
    const rate = async (rating: string) => pub(await k.act("anonimo", F.sendRating, { rating, comment: "Rápidos" }, { args: [token], plain: true, open: true }));
    k.check("sendCustomerReply", /Escribe tu mensaje/.test(await reply(" ")), "mensaje vacío se rechaza");
    k.check("sendCustomerReply", !(await reply("¿Hay novedades?")), "el cliente responde");
    k.check("sendRating", /cuando el ticket esté resuelto/.test(await rate("5")), "no califica antes de resolver");
    await updateTicket(owner, t.id, { stage: "solved" });
    k.check("sendRating", /1 a 5/.test(await rate("8")), "calificación fuera de rango se rechaza");
    k.check("sendRating", !(await rate("5")), "califica al resolver");
    k.check("sendRating", /Ya calificaste/.test(await rate("1")), "no califica dos veces");
    const rated = await k.db.helpdeskTicket.findUniqueOrThrow({ where: { id: t.id } });
    k.check("sendRating", rated.rating === 5 && rated.ratingComment === "Rápidos", "queda la primera calificación");
    k.check("sendCustomerReply", !(await reply("Sigue fallando")), "responder un resuelto");
    const re = await k.db.helpdeskTicket.findUniqueOrThrow({ where: { id: t.id }, include: { messages: true } });
    k.check("sendCustomerReply", re.stage === "in_progress" && re.rating === null && re.messages.filter((m) => m.fromCustomer).length === 2, "se reabre y puede volver a calificar");
    await updateTicket(owner, t.id, { stage: "cancelled" });
    k.check("sendCustomerReply", /fue cancelada/.test(await reply("Hola")), "cancelada no recibe mensajes");
  }

  // ── Cotización en línea ──
  const seller = await k.ctx("ventas");
  const quote = async () => {
    const q = await createQuote(seller, { customerId: k.customers[0].id, validUntil: plus(10), lines: [{ productId: k.goods[0].id, description: "Producto", quantity: 2, unitPrice: 10_000, taxRate: 0.19 }] });
    return { id: q.id, token: (await shareQuote(seller, q.id, "http://localhost", "link")).url.split("/").pop()! };
  };
  const [q1, q2] = [await quote(), await quote()];
  const acc: Fields = { name: "Ana Cliente", signature: FIRMA, accept: true };
  const pq = (fn: unknown, tk: string, f: Fields, fails?: RegExp) => k.act("anonimo", fn, f, { args: [tk], open: true, fails });
  await pq(F.acceptQuoteAction, q1.token, { ...acc, name: "" }, /nombre completo/);
  await pq(F.acceptQuoteAction, q1.token, { ...acc, accept: false }, /Debes aceptar/);
  await pq(F.acceptQuoteAction, q1.token, { ...acc, signature: "" }, /Dibuja tu firma/);
  await pq(F.acceptQuoteAction, "enlace-inventado-0000", acc, /no encontrada/);
  await pq(F.acceptQuoteAction, q1.token, acc);
  await pq(F.acceptQuoteAction, q1.token, acc, /ya fue aceptada/);
  await pq(F.declineQuoteAction, q1.token, { reason: "Cara" }, /ya fue aceptada/);
  await pq(F.declineQuoteAction, q2.token, { reason: "Muy cara" });
  await pq(F.declineQuoteAction, q2.token, { reason: "Muy cara" }, /fue rechazada/);
  const [d1, d2] = [await k.db.quote.findUniqueOrThrow({ where: { id: q1.id } }), await k.db.quote.findUniqueOrThrow({ where: { id: q2.id } })];
  k.check("acceptQuoteAction", d1.signedName === "Ana Cliente" && !!d1.signedAt && !d1.declinedAt && d1.status === "sent", "firmada; el vendedor la convierte después");
  k.check("declineQuoteAction", !!d2.declinedAt && d2.declineReason === "Muy cara" && !d2.signedAt, "rechazada con su motivo");
  k.check("acceptQuoteAction", (await k.db.notification.count({ where: { userId: k.users.ventas.id, link: `/sales/quotes/${q1.id}`, title: { contains: "aceptó" } } })) === 1, "un aviso al vendedor");
}
