import { FIRMA, idDe } from "./calidad";
import { type Fields, type Kit, load, pdf, plus, png } from "./kit";

type Ap = Record<string, { s: string; r?: string }>;
type Eq = { id: string; desc: string; qty: number; out: number | null };

export async function run(k: Kit) {
  const A = await load("app/(app)/visits/actions.ts");
  const get = (id: string) => k.db.visit.findUniqueOrThrow({ where: { id } });
  const visitor = (doc: string) => k.db.visitor.findFirstOrThrow({ where: { docNumber: doc } });

  // ── Sedes ──
  const sf: Fields = { name: "Sede principal", address: "Calle 1", points: "Portería\nRecepción", capacity: "", operatorIds: [k.users.recepcion.id], active: "1" };
  await k.act("recepcion", A.saveSiteAction, sf, { fails: /Solo la administración/ });
  await k.act("admin", A.saveSiteAction, { ...sf, name: "" }, { fails: /nombre de la sede/ });
  await k.act("admin", A.saveSiteAction, { ...sf, points: "" }, { fails: /punto de control/ });
  await k.act("admin", A.saveSiteAction, sf);
  await k.act("admin", A.saveSiteAction, { ...sf, name: "Sede cerrada", active: "0" });
  const site = await k.db.visitSite.findFirstOrThrow({ where: { name: "Sede principal" } }), off = await k.db.visitSite.findFirstOrThrow({ where: { name: "Sede cerrada" } });
  await k.act("admin", A.saveSiteAction, { ...sf, id: site.id, capacity: "50" });
  const s2 = await k.db.visitSite.findUniqueOrThrow({ where: { id: site.id } });
  k.check("saveSiteAction", s2.capacity === 50 && s2.points.join() === "Portería,Recepción" && s2.operatorIds.join() === k.users.recepcion.id && s2.address === "Calle 1" && !off.active, "sede editada con aforo; la otra inactiva");
  await k.act("ajeno", A.saveSiteAction, { ...sf, id: site.id }, { fails: /no encontrad/i });

  // ── Agendar ──
  const v: Fields = { id: "", firstName: "Luisa", lastName: "Mora", docType: "CC", docNumber: "1.020.300", company: "ACME", plate: "abc-123", date: plus(0), time: "23:30", durationMin: "45", siteId: site.id, departmentId: k.area.id, priority: "ALTA", hostId: k.users.ventas.id, substituteId: k.users.ventas2.id, reason: "Reunión", entryPolicy: "IMMEDIATE", hostPolicy: "WAIT", escort: true, requireEpsArl: true, expectedEquipment: "Portátil", recommendation: "Casco" };
  const plan = async (who: Parameters<Kit["act"]>[0], f: Fields = {}) => idDe(await k.act(who, A.saveVisit, { ...v, ...f }));
  await k.act("ventas", A.saveVisit, { ...v, firstName: "" }, { fails: /nombres del visitante/ });
  await k.act("ventas", A.saveVisit, { ...v, date: plus(-3) }, { fails: /ya pasó/ });
  await k.act("ventas", A.saveVisit, { ...v, siteId: off.id }, { fails: /sede activa/ });
  await k.act("ventas", A.saveVisit, { ...v, substituteId: v.hostId }, { fails: /otra persona/ });
  await k.act("ventas", A.saveVisit, { ...v, hostId: k.users.ajeno.id }, { fails: /quién atiende/ });
  await k.act("lector", A.saveVisit, v, { fails: /visitas que tú atiendes/ });
  const id = await plan("ventas");
  let x = await get(id);
  k.check("saveVisit", x.code === "VIS-0001" && x.docNumber === "1020300" && x.plate === "ABC123" && x.status === "SCHEDULED" && x.priority === "ALTA" && x.escort && x.requireEpsArl && x.hostPolicy === "WAIT" && x.durationMin === 45 && x.scheduledAt.toISOString() === `${plus(1)}T04:30:00.000Z`, "visita agendada con todos sus datos y la hora de Colombia");
  await k.act("ventas", A.saveVisit, { ...v, id, reason: "Reunión comercial" });
  x = await get(id);
  k.check("saveVisit", x.reason === "Reunión comercial" && x.company === "ACME" && x.code === "VIS-0001" && x.recommendation === "Casco", "editar conserva lo demás");
  await k.act("ajeno", A.saveVisit, { ...v, id }, { fails: /sede activa|No se encontró/ });
  const rec = await plan("recepcion", { firstName: "Agendada", docNumber: "555111" });
  k.check("saveVisit", (await get(rec)).entryPolicy === "WAIT", "lo que agenda recepción espera la confirmación del anfitrión");
  await k.act("recepcion", A.cancelVisitAction, { id: rec, reason: "Se equivocó de día" });
  k.check("cancelVisitAction", (await get(rec)).status === "CANCELLED" && (await get(rec)).cancelReason === "Se equivocó de día", "cancelada con motivo");
  await k.act("recepcion", A.saveVisit, { ...v, id: rec }, { fails: /ya no se puede editar/ });

  await plan("ventas", { firstName: "Doble", docNumber: "909090" });
  await plan("ventas", { firstName: "Doble", docNumber: "909090" });
  k.check("saveVisit", (await k.db.visit.count({ where: { docNumber: "909090" } })) === 1, "doble clic no debe agendar dos veces la misma visita");

  // ── Notas ──
  await k.act("ventas", A.addVisitNote, { id, note: "" }, { fails: /Escribe la recomendación/ });
  await k.act("ventas", A.addVisitNote, { id, note: "Viene con chofer" });
  await k.act("bodega", A.addVisitNote, { id, note: "No la veo" }, { fails: /No se encontró/ });
  k.check("addVisitNote", ((await get(id)).notes as unknown[]).length === 1, "una nota");

  // ── Ingreso ──
  const ci: Fields = { visitId: id, point: "Portería", docType: "CC", docNumber: "1020300", firstName: "Luisa", lastName: "Mora", company: "ACME", phone: "300", eps: "", arl: "", plate: "ABC123", relation: "Proveedor", "eq.desc.0": "Portátil", "eq.serial.0": "SN1", "eq.qty.0": "2", photo: png(), docPhoto: png("doc.png"), signature: FIRMA, consent: true };
  await k.act("ventas", A.checkInVisit, ci, { fails: /permiso de recepción/ });
  await k.act("recepcion", A.checkInVisit, { ...ci, consent: false }, { fails: /aviso de privacidad/ });
  await k.act("recepcion", A.checkInVisit, { ...ci, docNumber: "999" }, { fails: /no coincide/ });
  await k.act("recepcion", A.checkInVisit, { ...ci, photo: pdf() }, { fails: /deben ser imágenes/ });
  await k.act("recepcion", A.passVisit, { id }, { fails: /Primero registra la llegada/ });
  await k.act("recepcion", A.checkInVisit, ci);
  x = await get(id);
  const ev = x.evidence as { photoId?: string; docPhotoId?: string; signature?: string };
  k.check("checkInVisit", !!x.arrivedAt && x.arrivalPoint === "Portería" && (x.equipment as Eq[])[0]?.qty === 2 && !!ev.photoId && !!ev.docPhotoId && !!ev.signature && x.status === "ARRIVED", `llegada con equipos y evidencia; falta EPS y ARL (${x.status})`);
  k.check("checkInVisit", (await k.db.fileObject.count({ where: { entityType: "visit_evidence" } })) === 2, `los intentos fallidos no dejan fotos guardadas (hay ${await k.db.fileObject.count({ where: { entityType: "visit_evidence" } })})`);
  await k.act("recepcion", A.checkInVisit, { ...ci, photo: null, docPhoto: null });
  k.check("checkInVisit", ((await get(id)).equipment as Eq[]).length === 1, "doble clic no registra otra llegada");

  // ── Perfil: completar EPS y ARL ──
  const per = await visitor("1020300");
  const pf: Fields = { id: per.id, docType: "CC", docNumber: "1020300", relation: "Proveedor", firstName: "Luisa", lastName: "Mora", company: "ACME", phone: "300", email: "luisa@ejemplo.local", plate: "ABC123", eps: "EPS Uno", arl: "ARL Uno" };
  await k.act("ventas", A.saveVisitorAction, pf, { fails: /No administras/ });
  await k.act("recepcion", A.saveVisitorAction, { ...pf, docNumber: "" }, { fails: /número de documento/ });
  await k.act("recepcion", A.saveVisitorAction, { ...pf, id: "" }, { fails: /Ya existe un perfil/ });
  await k.act("ajeno", A.saveVisitorAction, pf, { fails: /no encontrad/i });
  await k.act("recepcion", A.saveVisitorAction, pf);
  await k.act("recepcion", A.saveVisitorAction, { ...pf, id: "", docNumber: "777888", firstName: "Nuevo", email: "" });
  k.check("saveVisitorAction", (await visitor("1020300")).eps === "EPS Uno" && (await visitor("777888")).firstName === "Nuevo", "perfil editado y otro creado");

  // ── Avance, autorización, atención y salida ──
  await k.act("recepcion", A.passVisit, { id });
  x = await get(id);
  k.check("passVisit", x.status === "WAITING_INSIDE" && (x.approvals as Ap).host?.s === "PENDING", `entra y espera al anfitrión (${x.status})`);
  await k.act("recepcion", A.decideVisit, { id, point: "host", approve: "1" }, { fails: /No puedes autorizar/ });
  await k.act("ventas", A.decideVisit, { id, point: "host", approve: "0", reason: "" }, { fails: /motivo del rechazo/ });
  await k.act("ventas", A.receiveVisit, { id }, { fails: /todavía no va/ });
  await k.act("ventas", A.decideVisit, { id, point: "host", approve: "1" });
  await k.act("ventas", A.decideVisit, { id, point: "host", approve: "0", reason: "Cambié de idea" }, { fails: /No hay una solicitud pendiente/ });
  await k.act("ventas", A.revokeVisit, { id, point: "host", reason: "" }, { fails: /Escribe el motivo/ });
  await k.act("recepcion", A.passVisit, { id });
  x = await get(id);
  k.check("decideVisit", x.status === "ON_THE_WAY" && (await k.db.notification.count({ where: { userId: k.users.ventas.id, link: `/visits/${id}`, title: { contains: "se dirige" } } })) === 1, "autorizada, va en camino y se avisa al anfitrión");
  await k.act("recepcion", A.addVisitEquipment, { id, desc: "", serial: "", qty: "1" }, { fails: /Describe el equipo/ });
  await k.act("recepcion", A.addVisitEquipment, { id, desc: "Taladro", serial: "T1", qty: "1" });
  await k.act("ventas", A.finishVisit, { id }, { fails: /Primero confirma/ });
  await k.act("bodega", A.receiveVisit, { id }, { fails: /No se encontró/ });
  await k.act("ventas", A.receiveVisit, { id });
  await k.act("ventas2", A.finishVisit, { id });
  k.check("finishVisit", (await get(id)).status === "FINISHED", "el suplente termina la atención");
  const eq = (await get(id)).equipment as Eq[];
  k.check("addVisitEquipment", eq.length === 2, "equipo agregado");
  await k.act("ventas", A.exitVisit, { id }, { fails: /No registras salidas/ });
  await k.act("recepcion", A.exitVisit, { id, [`out.${eq[0].id}`]: "1", [`out.${eq[1].id}`]: "1", note: "" }, { fails: /escribe qué pasó/ });
  await k.act("recepcion", A.exitVisit, { id, [`out.${eq[0].id}`]: "1", [`out.${eq[1].id}`]: "1", note: "Dejó uno en soporte" });
  await k.act("recepcion", A.exitVisit, { id });
  x = await get(id);
  k.check("exitVisit", x.status === "LEFT" && (x.equipment as Eq[])[0].out === 1 && x.exitNote === "Dejó uno en soporte" && (await k.db.notification.count({ where: { userId: k.users.admin.id, link: `/visits/${id}`, title: { startsWith: "Diferencia de equipos" } } })) === 1, "salió con la diferencia explicada y avisada una vez");

  // ── Rechazo y revocación ──
  const w = await plan("ventas", { firstName: "Pedro", docNumber: "2020", entryPolicy: "WAIT", hostPolicy: "IMMEDIATE", requireEpsArl: false });
  await k.act("ventas", A.decideVisit, { id: w, point: "entry", approve: "1" });
  await k.act("ventas", A.revokeVisit, { id: w, point: "entry", reason: "Llegó otra persona" });
  k.check("revokeVisit", ((await get(w)).approvals as Ap).entry.s === "REVOKED", "autorización revocada");
  const cw: Fields = { ...ci, visitId: w, docNumber: "2020", firstName: "Pedro", photo: null, docPhoto: null, "eq.desc.0": "" };
  const r = await k.act("recepcion", A.checkInVisit, cw);
  k.check("checkInVisit", /o=bad/.test(r.redirect ?? "") && (await get(w)).status === "REJECTED", "con la autorización revocada no entra");
  const ns = await plan("ventas", { firstName: "Nadia", docNumber: "3030" });
  await k.act("bodega", A.noShowVisit, { id: ns }, { fails: /No se encontró/ });
  await k.act("recepcion", A.noShowVisit, { id: ns });
  k.check("noShowVisit", (await get(ns)).status === "NO_SHOW", "no se presentó");
  await k.act("recepcion", A.noShowVisit, { id: w }, { fails: /ya llegó/ });

  // ── Estado de seguridad y permisos ──
  const ped = await visitor("2020");
  await k.act("recepcion", A.setVisitorStatusAction, { id: ped.id, status: "BLOCKED", reason: "Robo" }, { fails: /Solo la administración/ });
  await k.act("admin", A.setVisitorStatusAction, { id: ped.id, status: "BLOCKED", reason: "" }, { fails: /Escribe el motivo/ });
  await k.act("admin", A.setVisitorStatusAction, { id: ped.id, status: "BLOCKED", reason: "Incidente" });
  const warn = await k.act("ventas", A.saveVisit, { ...v, firstName: "Pedro", docNumber: "2020", date: plus(2) });
  k.check("setVisitorStatusAction", /warn=/.test(warn.redirect ?? "") && (await visitor("2020")).status === "BLOCKED", "bloqueado: al agendarlo se avisa");
  const pm: Fields = { id: per.id, siteId: site.id, departmentId: "", validTo: plus(30), reason: "Contratista fija" };
  await k.act("recepcion", A.addPermitAction, pm, { fails: /Solo la administración/ });
  await k.act("admin", A.addPermitAction, { ...pm, validTo: plus(-1) }, { fails: /hasta cuándo/ });
  await k.act("ajeno", A.addPermitAction, pm, { fails: /sede|no encontrad/i });
  await k.act("admin", A.addPermitAction, pm);

  // ── Sin cita ──
  const walk: Fields = { visitId: "", siteId: site.id, departmentId: k.area.id, hostId: k.users.ventas.id, reason: "Entrega", point: "Recepción", docType: "CC", docNumber: "1020300", firstName: "", lastName: "", consent: true, photo: png() };
  const r1 = await k.act("recepcion", A.checkInVisit, walk);
  const wid = idDe(r1);
  k.check("checkInVisit", /o=ok/.test(r1.redirect ?? "") && (await get(wid)).origin === "WALK_IN" && (await get(wid)).firstName === "Luisa", "sin cita con permiso vigente pasa");
  k.check("checkInVisit", (await k.db.fileObject.count({ where: { entityId: wid } })) === 1, "la foto queda enlazada a la visita");
  await k.act("recepcion", A.exitVisit, { id: wid });
  const perm = ((await visitor("1020300")).permits as { id: string; revokedAt?: string }[])[0];
  await k.act("admin", A.revokePermitAction, { id: per.id, permitId: perm.id });
  k.check("revokePermitAction", !!((await visitor("1020300")).permits as { revokedAt?: string }[])[0].revokedAt, "permiso revocado");
  const w2 = idDe(await k.act("recepcion", A.checkInVisit, { ...walk, photo: null }));
  k.check("revokePermitAction", (await get(w2)).status === "WAITING", "sin permiso, sin cita espera autorización");
  // Doble clic en «Registrar ingreso» sin cita: la persona ya está en recepción
  await k.act("recepcion", A.checkInVisit, { ...walk, photo: null });
  k.check("checkInVisit", (await k.db.visit.count({ where: { origin: "WALK_IN", docNumber: "1020300", exitAt: null } })) === 1, "doble envío sin cita no debe dejar dos visitas abiertas de la misma persona");
  await k.act("ventas", A.decideVisit, { id: w2, point: "entry", approve: "1" });
  await k.act("recepcion", A.passVisit, { id: w2 });
  k.check("decideVisit", (await get(w2)).status === "ON_THE_WAY", "autorizar la sin cita cubre los dos puntos");
  await k.act("ventas", A.receiveVisit, { id: w2 });
  await k.act("recepcion", A.exitVisit, { id: w2 });
  const n0 = await k.db.notification.count({ where: { link: `/visits/${w2}`, title: { contains: "va hacia la salida" } } });
  await k.act("ventas", A.finishVisit, { id: w2 }, { fails: /salida/ });
  k.check("finishVisit", (await k.db.notification.count({ where: { link: `/visits/${w2}`, title: { contains: "va hacia la salida" } } })) === n0, "quien ya salió no «va hacia la salida»");
  await k.act("ventas", A.revokeVisit, { id: rec, point: "entry", reason: "Está cancelada" }, { fails: /cancelada|No puedes|No se encontró/ });
}
