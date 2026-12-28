import { EXTRA_SIEMPRE_CUATRO, INTRA_SIEMPRE_CERO } from "@/lib/apps/sst/psychosocial/instruments";
import { campaignAggregate, individualResult, participantLink, suggestions } from "@/lib/apps/sst/psychosocial/campaign";
import { FIRMA, idDe } from "./calidad";
import { type Fields, type Kit, load, plus, type Who } from "./kit";

process.env.PSYCHOSOCIAL_KEY ??= "clave-inventada-solo-para-simulacion-0001";

/** Respuestas que dan el riesgo más alto posible en cada cuestionario (forma B). */
const q = (n: number, opt: (i: number) => number, skip: (i: number) => boolean = () => false): Fields =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => i + 1).filter((i) => !skip(i)).map((i) => [`q.${i}`, String(opt(i))]));
const intra: Fields = { ...q(97, (i) => (new Set<number>(INTRA_SIEMPRE_CERO.B).has(i) ? 4 : 0)), "f.servicio": "si", intent: "submit" };
const extra: Fields = { ...q(31, (i) => (new Set<number>(EXTRA_SIEMPRE_CUATRO).has(i) ? 0 : 4)), intent: "submit" };
const estres: Fields = { ...q(31, () => 0), intent: "submit" };
const ficha: Fields = { "x.nombre": "Persona de Prueba", "x.sexo": "Femenino", "x.nacimiento": "1990", "x.residencia.city": "Bogotá", "x.residencia.dept": "Cundinamarca", "x.estrato": "3", "x.antiguedadEmpresa.years": "4", "x.horas": "8", "x.inventado": "no debe quedar", intent: "submit" };
const consent = (name: string): Fields => ({ decision: "acepto", understood: "si", name, document: "10203040", signature: FIRMA });

export async function run(k: Kit) {
  const A = await load("app/(app)/sst/psicosocial/actions.ts"), W = await load("app/(app)/empleado/psicosocial/actions.ts"), L = await load("app/f/psi/[token]/actions.ts");
  const camp = (id: string) => k.db.psyCampaign.findUniqueOrThrow({ where: { id } });

  // ── Aplicación ──
  const f: Fields = { id: "", name: "Batería anual", periodStart: plus(-2), periodEnd: plus(20), minGroupSize: "5", instruments: ["intralaboral", "extralaboral", "estres", "ficha"], psychologistUserId: k.users.rrhh.id, psychologistName: "Psicóloga de Prueba", psychologistDoc: "555", psychologistProfession: "Psicóloga", psychologistPostgrad: "Especialista SST", psychologistCard: "TP-1", psychologistLicense: "LIC-1", psychologistLicenseDate: plus(-400), consentText: "" };
  await k.act("raso", A.saveCampaignAction, f, { fails: /Permiso requerido/ });
  await k.act("calidad", A.saveCampaignAction, { ...f, name: "" }, { fails: /nombre de la aplicación/ });
  await k.act("calidad", A.saveCampaignAction, { ...f, instruments: ["estres"] }, { fails: /intralaboral es obligatorio/ });
  await k.act("calidad", A.saveCampaignAction, { ...f, minGroupSize: "2" }, { fails: /5 personas o más/ });
  await k.act("calidad", A.saveCampaignAction, { ...f, periodEnd: plus(-9) }, { fails: /anterior al inicio/ });
  await k.act("calidad", A.saveCampaignAction, { ...f, psychologistUserId: k.users.ventas.id }, { fails: /necesita el permiso/ });
  await k.act("calidad", A.saveCampaignAction, { ...f, psychologistUserId: k.users.ajeno.id }, { fails: /usuario activo de la empresa/ });
  const id = idDe(await k.act("calidad", A.saveCampaignAction, { ...f, psychologistCard: "" }));
  await k.act("calidad", A.saveCampaignAction, { ...f, psychologistCard: "" });
  k.check("saveCampaignAction", (await k.db.psyCampaign.count()) === 1, "doble clic no debe crear dos aplicaciones");
  let c = await camp(id);
  k.check("saveCampaignAction", c.code === "PSI-0001" && c.status === "draft" && c.instruments.length === 4 && c.consentText.length > 200, "aplicación en preparación con su carta de consentimiento");
  await k.act("ajeno", A.saveCampaignAction, { ...f, id }, { fails: /no encontrado/i });

  // ── Trabajadores ──
  const people: Who[] = ["raso", "raso2", "bodega", "ventas", "finanzas"], extras: Who[] = ["lector", "ventas2"];
  await k.act("calidad", A.campaignStatusAction, { id, to: "open" }, { fails: /tarjeta profesional/ });
  await k.act("calidad", A.saveCampaignAction, { ...f, id });
  c = await camp(id);
  k.check("saveCampaignAction", c.psychologistCard === "TP-1" && c.psychologistUserId === k.users.rrhh.id && c.code === "PSI-0001", "editar completa los datos de la psicóloga");
  await k.act("calidad", A.campaignStatusAction, { id, to: "open" }, { fails: /al menos un trabajador/ });
  await k.act("calidad", A.addParticipantsAction, { id, employeeIds: ["no-existe"] }, { fails: /no son de la empresa/ });
  const ids = [...people, ...extras].map((w) => k.emp[w].id as string);
  await k.act("calidad", A.addParticipantsAction, { id, employeeIds: ids });
  await k.act("calidad", A.addParticipantsAction, { id, employeeIds: ids });
  const ps = await k.db.psyParticipant.findMany({ where: { campaignId: id } });
  const P = (w: Who) => ps.find((p) => p.employeeId === k.emp[w].id)!;
  k.check("addParticipantsAction", ps.length === ids.length && ps.every((p) => p.forma === "B" && p.area === "Operaciones" && p.status === "pending"), "cada trabajador una sola vez, con su forma y área");
  await k.act("calidad", A.participantAction, { id, participantId: P("ventas2").id, op: "forma", forma: "C" }, { fails: /Forma inválida/ });
  await k.act("calidad", A.participantAction, { id, participantId: P("ventas2").id, op: "forma", forma: "A" });
  k.check("participantAction", (await k.db.psyParticipant.findUniqueOrThrow({ where: { id: P("ventas2").id } })).forma === "A", "cambia la forma");
  await k.act("ajeno", A.participantAction, { id, participantId: P("ventas2").id, op: "remove" }, { fails: /no encontrado/i });
  await k.act("calidad", A.participantAction, { id, participantId: P("ventas2").id, op: "remove" });
  k.check("participantAction", !(await k.db.psyParticipant.findUnique({ where: { id: P("ventas2").id } })), "se retira de la lista");
  await k.act("calidad", A.campaignStatusAction, { id, to: "open" });
  await k.act("calidad", A.campaignStatusAction, { id, to: "draft" });
  await k.act("rrhh", A.transcribeConsentAction, consent("Raso"), { args: [P("bodega").id], fails: /no está abierta/ });
  await k.act("calidad", A.campaignStatusAction, { id, to: "open" });
  k.check("campaignStatusAction", (await camp(id)).status === "open", "aplicación abierta");

  // ── En línea: portal y enlace personal ──
  const link = async (w: Who) => participantLink(await k.db.psyParticipant.findUniqueOrThrow({ where: { id: P(w).id } })).split("/").pop()!;
  await k.act("raso", W.myConsentAction, consent("Raso Prueba"), { args: [P("raso").id], fails: /no está abierta para responder en línea/ });
  await k.act("calidad", A.virtualAction, { id, enabled: "1" }, { fails: /leyó el aviso legal/ });
  await k.act("calidad", A.virtualAction, { id, enabled: "1", ack: true });
  c = await camp(id);
  k.check("virtualAction", c.virtualEnabled && (c.virtualAck as { userId?: string }).userId === k.users.calidad.id, "queda quién aceptó el aviso");
  await k.act("raso", W.mySaveAction, intra, { args: [P("raso").id, "intralaboral"], fails: /aceptar el consentimiento/ });
  await k.act("raso", W.myConsentAction, { ...consent(""), understood: null }, { args: [P("raso").id], fails: /nombre completo/ });
  await k.act("raso2", W.myConsentAction, consent("Otro"), { args: [P("raso").id], fails: /no es tuya/ });
  await k.act("raso", W.myConsentAction, consent("Raso Prueba"), { args: [P("raso").id] });
  await k.act("raso", W.myConsentAction, consent("Raso Prueba"), { args: [P("raso").id], fails: /ya quedó registrado/ });
  await k.act("raso", W.mySaveAction, { "q.1": "2", "q.2": "9", "f.servicio": "si" }, { args: [P("raso").id, "intralaboral"] });
  const dr = await k.db.psyResponse.findFirstOrThrow({ where: { participantId: P("raso").id } });
  k.check("mySaveAction", dr.status === "draft" && dr.answered === 1 && !dr.dataEnc.includes("servicio"), "avance guardado, cifrado y sin opciones inválidas");
  await k.act("raso", W.mySaveAction, { ...intra, "q.5": null }, { args: [P("raso").id, "intralaboral"], fails: /Faltan 1 preguntas/ });
  await k.act("raso", W.mySaveAction, { ...intra, "f.servicio": null }, { args: [P("raso").id, "intralaboral"], fails: /Responda Sí o No/ });
  const forms: [string, Fields][] = [["intralaboral", intra], ["extralaboral", extra], ["estres", estres], ["ficha", ficha]];
  for (const [i, d] of forms) await k.act("raso", W.mySaveAction, d, { args: [P("raso").id, i] });
  await k.act("raso", W.mySaveAction, estres, { args: [P("raso").id, "estres"], fails: /Ya completó/ });
  k.check("mySaveAction", (await k.db.psyParticipant.findUniqueOrThrow({ where: { id: P("raso").id } })).status === "completed", "al enviar los cuatro queda completada");

  const old = await link("raso2");
  await k.act("calidad", A.participantAction, { id, participantId: P("raso2").id, op: "link" });
  const tk = await link("raso2");
  await k.act("anonimo", L.linkConsentAction, consent("Raso Dos"), { args: [old], fails: /ya no es válido/, open: true });
  await k.act("anonimo", L.linkConsentAction, consent("Raso Dos"), { args: [tk], open: true });
  await k.act("anonimo", L.linkConsentAction, consent("Raso Dos"), { args: [tk], fails: /ya quedó registrado/, open: true });
  await k.act("anonimo", L.linkSaveAction, intra, { args: [`${tk}x`, "intralaboral"], fails: /ya no es válido/, open: true });
  for (const [i, d] of forms) await k.act("anonimo", L.linkSaveAction, d, { args: [tk, i], open: true });
  k.check("linkSaveAction", (await k.db.psyParticipant.findUniqueOrThrow({ where: { id: P("raso2").id } })).status === "completed", "por el enlace también queda completada");
  // Quien no acepta no responde
  const no = await link("lector");
  await k.act("anonimo", L.linkConsentAction, { ...consent("Lector"), decision: "no" }, { args: [no], open: true });
  await k.act("anonimo", L.linkSaveAction, intra, { args: [no, "intralaboral"], fails: /No aceptó participar/, open: true });
  await k.act("calidad", A.participantAction, { id, participantId: P("lector").id, op: "remove" }, { fails: /Ya firmó/ });
  await k.act("calidad", A.virtualAction, { id, enabled: "0" });
  await k.act("anonimo", L.linkSaveAction, intra, { args: [no, "intralaboral"], fails: /ya no es válido/, open: true });

  // ── En papel: transcribe solo la psicóloga ──
  await k.act("dueno", A.transcribeConsentAction, consent("Bodega"), { args: [P("bodega").id], fails: /Solo la psicóloga/ });
  await k.act("ajeno", A.transcribeConsentAction, consent("Bodega"), { args: [P("bodega").id], fails: /no encontrado/i });
  for (const w of people.slice(2)) {
    await k.act("rrhh", A.transcribeConsentAction, consent(k.users[w].name), { args: [P(w).id] });
    for (const [i, d] of forms) await k.act("rrhh", A.transcribeAction, i === "estres" && w === "finanzas" ? { ...d, "q.3": null, allowMissing: true } : d, { args: [P(w).id, i] });
  }
  await k.act("dueno", A.transcribeAction, intra, { args: [P("bodega").id, "intralaboral"], fails: /Solo la psicóloga/ });
  await k.act("calidad", A.participantAction, { id, participantId: P("bodega").id, op: "forma", forma: "A" }, { fails: /Ya empezó/ });
  const done = await k.db.psyParticipant.findMany({ where: { campaignId: id, status: "completed" } });
  k.check("transcribeAction", done.length === 5 && done.every((p) => p.resultEnc && !p.resultEnc.includes("intralaboral")), "cinco completadas con el resultado cifrado");
  const ind = await k.run("rrhh", async () => individualResult(await k.ctx("rrhh"), P("raso").id));
  k.check("transcribeAction", ind.result?.intralaboral?.total.level === "muy-alto" && ind.result?.extralaboral?.total.score === 100 && ind.result?.estres?.level === "muy-alto", `calificación del peor caso: ${ind.result?.intralaboral?.total.score}/${ind.result?.extralaboral?.total.score}/${ind.result?.estres?.score}`);
  k.check("transcribeAction", ind.ficha?.sexo === "Femenino" && ind.ficha?.["residencia.city"] === "Bogotá" && !("inventado" in (ind.ficha ?? {})), "ficha guardada, sin campos inventados");

  // ── Observaciones ──
  await k.act("dueno", A.notesAction, { participantId: P("raso").id, observations: "x" }, { fails: /Solo la psicóloga/ });
  await k.act("rrhh", A.notesAction, { participantId: P("raso").id, observations: "Carga alta", recommendations: "Seguimiento" });
  const nt = await k.run("rrhh", async () => individualResult(await k.ctx("rrhh"), P("raso").id));
  k.check("notesAction", nt.notes?.observations === "Carga alta" && nt.notes?.recommendations === "Seguimiento", "observaciones cifradas y legibles por la psicóloga");

  // ── Plan de acción, cierre e intervención ──
  const sug = suggestions(await campaignAggregate(k.sys, id, "forma"));
  k.check("planActionsAction", sug.length > 5, `hay sugerencias de riesgo alto: ${sug.length}`);
  const keys = sug.slice(0, 2).map((s) => `Forma ${s.forma} · ${s.group} · ${s.metricKey}`);
  const plan: Fields = { id, groupBy: "forma", keys, owner: "Líder SST", dueDate: plus(60) };
  await k.act("calidad", A.planActionsAction, { ...plan, owner: "" }, { fails: /responsable/ });
  await k.act("calidad", A.planActionsAction, { ...plan, dueDate: "" }, { fails: /fecha límite/ });
  await k.act("calidad", A.planActionsAction, plan);
  await k.act("calidad", A.planActionsAction, plan);
  k.check("planActionsAction", (await k.db.sstRecord.count({ where: { formKey: "accion", data: { path: ["reference"], string_starts_with: "PSI-0001" } } })) === 2, "dos acciones, sin repetir");
  await k.act("calidad", A.interventionAction, { id, date: plus(5) }, { fails: /Primero cierre/ });
  await k.act("rrhh", A.purgeAction, { id, confirm: "BORRAR" }, { fails: /Primero cierre/ });
  await k.act("calidad", A.campaignStatusAction, { id, to: "closed" });
  c = await camp(id);
  const months = (a: Date, b: Date) => (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
  k.check("campaignStatusAction", c.status === "closed" && !!c.closedAt && !!c.aggregate && months(c.closedAt!, c.nextDueDate!) === 12, "cerrada; con riesgo alto se repite en un año");
  await k.act("calidad", A.campaignStatusAction, { id, to: "closed" }, { fails: /Solo se cierra una aplicación abierta/ });
  await k.act("calidad", A.campaignStatusAction, { id, to: "open" }, { fails: /está cerrada/ });
  await k.act("calidad", A.saveCampaignAction, { ...f, id }, { fails: /está cerrada/ });
  await k.act("calidad", A.addParticipantsAction, { id, employeeIds: [k.emp.admin.id] }, { fails: /está cerrada/ });
  await k.act("calidad", A.virtualAction, { id, enabled: "1", ack: true }, { fails: /está cerrada/ });
  await k.act("calidad", A.interventionAction, { id, date: "" }, { fails: /Elige la fecha/ });
  await k.act("calidad", A.interventionAction, { id, date: plus(30) });
  c = await camp(id);
  k.check("interventionAction", !!c.interventionStart && months(c.interventionStart, c.nextDueDate!) === 12, "la próxima aplicación se recalcula desde la intervención");

  // ── Borrado de lo individual ──
  await k.act("dueno", A.purgeAction, { id, confirm: "BORRAR" }, { fails: /Solo la psicóloga/ });
  await k.act("rrhh", A.purgeAction, { id, confirm: "borrar" }, { fails: /Escriba BORRAR/ });
  await k.act("rrhh", A.purgeAction, { id, confirm: "BORRAR" });
  const agg = await campaignAggregate(k.sys, id, "forma");
  k.check("purgeAction", !(await k.db.psyResponse.count({ where: { campaignId: id } })) && !(await k.db.psyParticipant.count({ where: { campaignId: id, resultEnc: { not: null } } })) && agg.completed === 5 && !agg.rows[0].suppressed, "se borra lo individual y quedan los agregados");
  // Una aplicación cerrada ya no se toca
  await k.act("calidad", A.participantAction, { id, participantId: P("raso").id, op: "forma", forma: "A" }, { fails: /cerrada/ });
}
