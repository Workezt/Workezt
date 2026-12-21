// El servidor de producción corre en UTC: la prueba también, para comprobar que todo se calcula en hora de Colombia
process.env.TZ = "UTC";
import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { coDay } from "@/lib/apps/sst/dates";
import {
  addPermit, cancelVisit, checkIn, decide, findForCheckIn, finish, letPass, markNoShow, nextAction, passed, receive, registerExit,
  revoke, saveSite, saveVisitor, scheduleVisit, scopeWhere, setVisitorStatus, statusOf, updateVisit, type VisitActor,
} from "@/lib/apps/visits/engine";

/**
 * Visitas y accesos: flujo completo (agenda → ingreso → aviso al anfitrión → atención → salida), denegar por defecto,
 * restricciones antes que permisos, la prioridad no concede acceso, visitas sin cita y permisos vigentes, aforo,
 * conciliación de equipos, alcance por departamento y sede, aislamiento entre empresas, idempotencia y concurrencia.
 */
const SLUGS = ["test-visits-a", "test-visits-b"];
const MAILS = ["master", "recep", "host", "otro", "jefe", "masterb"].map((n) => `${n}@test-visits.co`);

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const w = { where: { organizationId: { in: ids } } };
    await prisma.visit.deleteMany(w);
    await prisma.visitor.deleteMany(w);
    await prisma.visitSite.deleteMany(w);
    await prisma.notification.deleteMany(w);
    await prisma.auditLog.deleteMany(w);
    await prisma.domainEvent.deleteMany(w);
    await prisma.membership.deleteMany(w);
    await prisma.role.deleteMany(w);
    await prisma.orgUnit.deleteMany(w);
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: MAILS } } });
}

const today = coDay();
const hhmm = () => new Date(Date.now() + 5 * 60_000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "America/Bogota" });

async function main() {
  await cleanup();
  const A = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Visitas A", status: "ACTIVE" } });
  const B = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Visitas B", status: "ACTIVE" } });
  const [compras, produccion] = [
    await prisma.orgUnit.create({ data: { organizationId: A.id, kind: "DEPARTMENT", name: "Compras" } }),
    await prisma.orgUnit.create({ data: { organizationId: A.id, kind: "DEPARTMENT", name: "Producción" } }),
  ];
  const role = (org: string, key: string, permissions: string[]) => prisma.role.create({ data: { organizationId: org, key, name: key, permissions } });
  const [rMaster, rRecep, rDept, rMasterB] = [
    await role(A.id, "MASTER", ["visits.*"]), await role(A.id, "RECEP", ["visits.read", "visits.reception"]),
    await role(A.id, "DEPT", ["visits.read", "visits.schedule"]), await role(B.id, "MASTER", ["visits.*"]),
  ];
  const user = async (email: string, org: string, roleId: string, departmentId: string | null = null) => {
    const u = await prisma.user.create({ data: { email, name: email.split("@")[0], passwordHash: "x" } });
    await prisma.membership.create({ data: { organizationId: org, userId: u.id, roleId, departmentId } });
    return u;
  };
  const [uMaster, uRecep, uHost, uOtro, uJefe, uMasterB] = [
    await user(MAILS[0], A.id, rMaster.id), await user(MAILS[1], A.id, rRecep.id), await user(MAILS[2], A.id, rDept.id, compras.id),
    await user(MAILS[3], A.id, rDept.id, produccion.id), await user(MAILS[4], A.id, rDept.id, compras.id), await user(MAILS[5], B.id, rMasterB.id),
  ];
  const ctx = (actor: { id: string }, org = A.id): ExecContext => ({ orgId: org, db: tenantDb(org), actorId: actor.id });
  const act = (u: { id: string }, o: Partial<VisitActor>, departmentId: string | null = null): VisitActor => ({ userId: u.id, departmentId, read: false, schedule: false, reception: false, manage: false, ...o });
  const master = act(uMaster, { read: true, schedule: true, reception: true, manage: true });
  const recep = act(uRecep, { read: true, reception: true });
  const host = act(uHost, { read: true, schedule: true }, compras.id);
  const otro = act(uOtro, { read: true, schedule: true }, produccion.id);
  const jefe = act(uJefe, { read: true, schedule: true }, compras.id);
  const masterB = act(uMasterB, { read: true, schedule: true, reception: true, manage: true });

  // ── Sede ──
  await assert.rejects(saveSite(ctx(uRecep), recep, { name: "X", points: ["P"], operatorIds: [] }), /administración/);
  await assert.rejects(saveSite(ctx(uMaster), master, { name: "Planta", points: [], operatorIds: [] }), /punto de control/);
  const site = await saveSite(ctx(uMaster), master, { name: "Planta Norte", points: ["Portería", "Recepción"], operatorIds: [], capacity: 10 });
  // El operador de otra empresa no se cuela en la lista
  const site2 = await saveSite(ctx(uMaster), master, { name: "Oficina", points: ["Recepción"], operatorIds: [uMaster.id, uMasterB.id] });
  assert.deepEqual(site2.operatorIds, [uMaster.id], "solo se asignan operadores de la empresa");

  const base = { siteId: site.id, departmentId: compras.id, hostId: uHost.id, date: today, time: hhmm(), reason: "Reunión de compras" };

  // ── 1. Flujo completo ──
  const { visit: v1 } = await scheduleVisit(ctx(uHost), host, { ...base, firstName: "Juan", lastName: "Pérez", docType: "CC", docNumber: "1.020.304.050", company: "Proveedor SAS" });
  assert.equal(v1.code, "VIS-0001");
  assert.equal(v1.docNumber, "1020304050", "documento normalizado");
  assert.equal(statusOf(v1), "SCHEDULED");
  assert.deepEqual(await findForCheckIn(ctx(uRecep), recep, "1020304050").then((r) => r.map((x) => x.id)), [v1.id], "recepción la encuentra por documento");
  await assert.rejects(checkIn(ctx(uRecep), recep, { visitId: v1.id, docType: "CC", docNumber: "1020304050", firstName: "Juan", lastName: "Pérez", consent: false }), /aviso de privacidad/);
  await assert.rejects(checkIn(ctx(uRecep), recep, { visitId: v1.id, docType: "CC", docNumber: "999999", firstName: "Juan", lastName: "Pérez", consent: true }), /no coincide/, "nadie entra con la cita de otro");
  const r1 = await checkIn(ctx(uRecep), recep, { visitId: v1.id, docType: "CC", docNumber: "1020304050", firstName: "Juan", lastName: "Pérez", eps: "Sura", consent: true, equipment: [{ desc: "Portátil", serial: "ABC", qty: 1 }, { desc: "Muestras", qty: 3 }], signature: "data:image/png;base64,iVBORw0KGgo=" });
  assert.equal(r1.level, "ok");
  assert.equal(r1.title, "Puede pasar");
  let v = await prisma.visit.findUniqueOrThrow({ where: { id: v1.id } });
  assert.equal(v.status, "ON_THE_WAY");
  assert.ok(passed(v, "entry") && passed(v, "host"));
  const notif = await prisma.notification.findFirst({ where: { organizationId: A.id, userId: uHost.id, title: { contains: "ingresó" } } });
  assert.ok(notif, "se avisa al anfitrión");
  assert.ok(!`${notif!.title} ${notif!.body}`.includes("1020304050"), "el aviso no lleva el documento");
  // Doble envío: no duplica
  const again = await checkIn(ctx(uRecep), recep, { visitId: v1.id, docType: "CC", docNumber: "1020304050", firstName: "Juan", lastName: "Pérez", consent: true });
  assert.equal(again.title, "La llegada ya estaba registrada");
  v = await prisma.visit.findUniqueOrThrow({ where: { id: v1.id } });
  assert.equal((v.passes as unknown[]).length, 2);
  assert.equal(await prisma.visitor.count({ where: { organizationId: A.id } }), 1, "un perfil por documento");
  // Atención y salida
  await assert.rejects(finish(ctx(uHost), host, v1.id), /Primero confirma/);
  await assert.rejects(receive(ctx(uOtro), otro, v1.id), /No se encontró/, "otro departamento no ve la visita");
  assert.equal(await receive(ctx(uHost), host, v1.id), "Llegada al anfitrión confirmada.");
  assert.equal(await receive(ctx(uHost), host, v1.id), "Ya estaba recibida.");
  await finish(ctx(uHost), host, v1.id);
  v = await prisma.visit.findUniqueOrThrow({ where: { id: v1.id } });
  assert.equal(v.status, "FINISHED", "terminar no es salir: sigue dentro");
  const eq = v.equipment as { id: string; desc: string }[];
  const muestras = eq.find((e) => e.desc === "Muestras")!;
  await assert.rejects(registerExit(ctx(uRecep), recep, v1.id, { [muestras.id]: 2 }, ""), /diferencias/);
  await registerExit(ctx(uRecep), recep, v1.id, { [muestras.id]: 2 }, "Dejó una muestra para el laboratorio");
  assert.equal(await registerExit(ctx(uRecep), recep, v1.id, {}, ""), "La salida ya estaba registrada.");
  v = await prisma.visit.findUniqueOrThrow({ where: { id: v1.id } });
  assert.equal(v.status, "LEFT");
  assert.ok(await prisma.notification.findFirst({ where: { organizationId: A.id, userId: uMaster.id, title: { contains: "Diferencia de equipos" } } }), "la diferencia avisa a la administración");
  assert.ok((v.evidence as { signature?: string }).signature, "la firma queda en la evidencia");

  // ── 2. Restricciones antes que permisos; la prioridad no concede acceso ──
  const visitor = await prisma.visitor.findFirstOrThrow({ where: { organizationId: A.id } });
  await assert.rejects(setVisitorStatus(ctx(uRecep), recep, visitor.id, "BLOCKED", "x"), /administración/);
  await assert.rejects(setVisitorStatus(ctx(uMaster), master, visitor.id, "BLOCKED", ""), /motivo/);
  await setVisitorStatus(ctx(uMaster), master, visitor.id, "RESTRICTED", "Incidente en visita anterior");
  await addPermit(ctx(uMaster), master, visitor.id, { siteId: site.id, validTo: today, reason: "Proveedor frecuente" });
  const sch2 = await scheduleVisit(ctx(uHost), host, { ...base, firstName: "Juan", lastName: "Pérez", docNumber: "1020304050", priority: "ALTA" });
  assert.match(sch2.warning ?? "", /restringido/);
  const r2 = await checkIn(ctx(uRecep), recep, { visitId: sch2.visit.id, docType: "CC", docNumber: "1020304050", firstName: "Juan", lastName: "Pérez", consent: true });
  assert.equal(r2.level, "bad");
  assert.match(r2.detail, /restringido: Incidente.*La prioridad alta no anula/);
  v = await prisma.visit.findUniqueOrThrow({ where: { id: sch2.visit.id } });
  assert.equal(passed(v, "entry"), null, "ni el permiso ni la prioridad abren la puerta");
  await registerExit(ctx(uRecep), recep, v.id, {}, "");
  await setVisitorStatus(ctx(uMaster), master, visitor.id, "ACTIVE", "Revisado con el área");

  // ── 3. Política «esperar confirmación» y decisiones ──
  const { visit: v3 } = await scheduleVisit(ctx(uHost), host, { ...base, firstName: "Ana", lastName: "Gómez", hostPolicy: "WAIT" });
  const r3 = await checkIn(ctx(uRecep), recep, { visitId: v3.id, docType: "CC", docNumber: "52000111", firstName: "Ana", lastName: "Gómez", consent: true });
  assert.equal(r3.level, "warn");
  v = await prisma.visit.findUniqueOrThrow({ where: { id: v3.id } });
  assert.equal(v.status, "WAITING_INSIDE", "está dentro, esperando para pasar al área");
  assert.ok(passed(v, "entry") && !passed(v, "host"), "ingresa, pero espera para pasar al área");
  assert.equal(nextAction(host, v, site)?.key, "decide");
  await assert.rejects(decide(ctx(uOtro), otro, v3.id, "host", true), /No se encontró/);
  await assert.rejects(decide(ctx(uRecep), recep, v3.id, "host", true), /No puedes autorizar/, "recepción no autoriza por el anfitrión");
  await assert.rejects(decide(ctx(uJefe), jefe, v3.id, "host", false), /motivo/);
  assert.match(await decide(ctx(uJefe), jefe, v3.id, "host", true), /Autorización registrada/, "el mismo departamento puede autorizar");
  assert.equal(await decide(ctx(uHost), host, v3.id, "host", true), "Ya estaba autorizada.");
  const p3 = await letPass(ctx(uRecep), recep, v3.id);
  assert.equal(p3.title, "Puede pasar");

  // Rechazo
  const { visit: v4 } = await scheduleVisit(ctx(uHost), host, { ...base, firstName: "Luis", lastName: "Mora", entryPolicy: "WAIT" });
  await checkIn(ctx(uRecep), recep, { visitId: v4.id, docType: "CC", docNumber: "80111222", firstName: "Luis", lastName: "Mora", consent: true });
  await decide(ctx(uHost), host, v4.id, "entry", false, "No tenemos reunión");
  v = await prisma.visit.findUniqueOrThrow({ where: { id: v4.id } });
  assert.equal(v.status, "REJECTED");
  assert.equal((await letPass(ctx(uRecep), recep, v4.id)).level, "bad");

  // ── 4. Visita sin cita: pide autorización; aprobarla cubre los dos puntos ──
  await assert.rejects(checkIn(ctx(uOtro), otro, { walkIn: { siteId: site.id, departmentId: compras.id, hostId: uHost.id, reason: "Entrega" }, docType: "CC", docNumber: "123", firstName: "A", lastName: "B", consent: true }), /No registras ingresos/);
  const w = await checkIn(ctx(uRecep), recep, { walkIn: { siteId: site.id, departmentId: compras.id, hostId: uHost.id, reason: "Entrega de documentos" }, docType: "CC", docNumber: "70333444", firstName: "Carlos", lastName: "Ruiz", consent: true });
  assert.equal(w.level, "warn");
  await decide(ctx(uHost), host, w.visitId, "entry", true);
  assert.equal((await letPass(ctx(uRecep), recep, w.visitId)).title, "Puede pasar");
  // Con permiso de ingreso sin cita vigente pasa de una vez
  const carlos = await prisma.visitor.findFirstOrThrow({ where: { organizationId: A.id, docNumber: "70333444" } });
  await assert.rejects(addPermit(ctx(uMaster), master, carlos.id, { siteId: site.id, validTo: "2020-01-01", reason: "x" }), /hoy o después/);
  await addPermit(ctx(uMaster), master, carlos.id, { siteId: site.id, departmentId: compras.id, validTo: today, reason: "Mensajero" });
  await registerExit(ctx(uRecep), recep, w.visitId, {}, "");
  const w2 = await checkIn(ctx(uRecep), recep, { walkIn: { siteId: site.id, departmentId: compras.id, hostId: uHost.id, reason: "Entrega" }, docType: "CC", docNumber: "70333444", firstName: "", lastName: "", consent: true });
  v = await prisma.visit.findUniqueOrThrow({ where: { id: w2.visitId } });
  assert.ok(passed(v, "entry"), "el permiso vigente evita la espera en el ingreso");

  // ── 5. EPS y ARL exigidas ──
  const { visit: v5 } = await scheduleVisit(ctx(uHost), host, { ...base, firstName: "Pedro", lastName: "Díaz", requireEpsArl: true });
  const r5 = await checkIn(ctx(uRecep), recep, { visitId: v5.id, docType: "CC", docNumber: "90555666", firstName: "Pedro", lastName: "Díaz", eps: "Nueva EPS", consent: true });
  assert.match(r5.detail, /EPS y ARL/);

  // ── 6. Aforo ──
  const small = await saveSite(ctx(uMaster), master, { name: "Bodega", points: ["Portería"], operatorIds: [uRecep.id], capacity: 1 });
  const s1 = await scheduleVisit(ctx(uHost), host, { ...base, siteId: small.id, firstName: "Uno", lastName: "Uno" });
  const s2 = await scheduleVisit(ctx(uHost), host, { ...base, siteId: small.id, firstName: "Dos", lastName: "Dos" });
  assert.equal((await checkIn(ctx(uRecep), recep, { visitId: s1.visit.id, docType: "CC", docNumber: "111", firstName: "Uno", lastName: "Uno", consent: true })).level, "ok");
  const full = await checkIn(ctx(uRecep), recep, { visitId: s2.visit.id, docType: "CC", docNumber: "222", firstName: "Dos", lastName: "Dos", consent: true });
  assert.match(full.detail, /Aforo completo/);
  await registerExit(ctx(uRecep), recep, s1.visit.id, {}, "");
  assert.equal((await letPass(ctx(uRecep), recep, s2.visit.id)).level, "ok", "al salir uno, el siguiente entra");

  // ── 7. Revocar ──
  const { visit: v7 } = await scheduleVisit(ctx(uHost), host, { ...base, firstName: "Rita", lastName: "Paz", hostPolicy: "WAIT" });
  await checkIn(ctx(uRecep), recep, { visitId: v7.id, docType: "CC", docNumber: "333", firstName: "Rita", lastName: "Paz", consent: true });
  await assert.rejects(revoke(ctx(uHost), host, v7.id, "entry", "x"), /ya ocurrió/);
  await revoke(ctx(uHost), host, v7.id, "host", "Se canceló la reunión");
  assert.equal((await letPass(ctx(uRecep), recep, v7.id)).level, "bad");

  // ── 8. Editar, cancelar, no presentada ──
  const { visit: v8 } = await scheduleVisit(ctx(uHost), host, { ...base, firstName: "Eva", lastName: "Luna" });
  await updateVisit(ctx(uHost), host, v8.id, { ...base, firstName: "Eva María", lastName: "Luna", time: "15:30" });
  assert.equal((await prisma.visit.findUniqueOrThrow({ where: { id: v8.id } })).firstName, "Eva María");
  await markNoShow(ctx(uRecep), recep, v8.id);
  await assert.rejects(updateVisit(ctx(uHost), host, v8.id, { ...base, firstName: "X", lastName: "Y" }), /ya no se puede editar/);
  const { visit: v9 } = await scheduleVisit(ctx(uHost), host, { ...base, firstName: "Sol", lastName: "Sol" });
  await cancelVisit(ctx(uHost), host, v9.id, "Reprogramada");
  assert.equal(await cancelVisit(ctx(uHost), host, v9.id, ""), "La visita ya estaba cancelada.");
  await assert.rejects(checkIn(ctx(uRecep), recep, { visitId: v9.id, docType: "CC", docNumber: "444", firstName: "Sol", lastName: "Sol", consent: true }), /cancelada/);

  // ── 9. Quién agenda qué ──
  await assert.rejects(scheduleVisit(ctx(uHost), host, { ...base, departmentId: produccion.id, firstName: "X", lastName: "Y" }), /tu departamento/);
  await assert.rejects(scheduleVisit(ctx(uHost), host, { ...base, date: "2020-01-01", firstName: "X", lastName: "Y" }), /ya pasó/);
  await assert.rejects(scheduleVisit(ctx(uHost), host, { ...base, firstName: "", lastName: "Y" }), /nombres/);
  const reader = act(uOtro, { read: true }, produccion.id);
  await assert.rejects(scheduleVisit(ctx(uOtro), reader, { ...base, departmentId: produccion.id, firstName: "X", lastName: "Y" }), /que tú atiendes/);

  // ── 10. Alcance: cada quien ve lo suyo ──
  const seen = async (a: VisitActor, u: { id: string }) => prisma.visit.count({ where: { organizationId: A.id, ...(await scopeWhere(ctx(u), a)) } });
  const all = await prisma.visit.count({ where: { organizationId: A.id } });
  assert.equal(await seen(master, uMaster), all);
  assert.equal(await seen(otro, uOtro), 0, "Producción no ve las visitas de Compras");
  assert.equal(await seen(jefe, uJefe), all - 0, "el departamento ve sus visitas");
  const onlySmall = act(uRecep, { read: true, reception: true });
  await prisma.visitSite.update({ where: { id: site.id }, data: { operatorIds: [uMaster.id] } });
  // Sus sedes, más las visitas sin cita que ella misma registró
  const smallCount = await prisma.visit.count({ where: { organizationId: A.id, OR: [{ siteId: small.id }, { createdById: uRecep.id }] } });
  assert.equal(await seen(onlySmall, uRecep), smallCount, "recepción solo ve las sedes que opera");
  await prisma.visitSite.update({ where: { id: site.id }, data: { operatorIds: [] } });

  // ── 11. Aislamiento entre empresas ──
  await assert.rejects(letPass(ctx(uMasterB, B.id), masterB, v3.id), /No se encontró/);
  await assert.rejects(setVisitorStatus(ctx(uMasterB, B.id), masterB, visitor.id, "BLOCKED", "x"), /No|not found|Record/i);
  assert.equal(await prisma.visit.count({ where: { organizationId: B.id, ...(await scopeWhere(ctx(uMasterB, B.id), masterB)) } }), 0);
  await assert.rejects(saveVisitor(ctx(uRecep), recep, { docType: "CC", docNumber: "52000111", firstName: "Otra", lastName: "Persona" }), /Ya existe un perfil/);

  // ── 12b. Correcciones de la revisión independiente ──
  // Recepción agenda para otro anfitrión: no puede autorizar por él, el ingreso queda en «esperar confirmación»
  const { visit: rv } = await scheduleVisit(ctx(uRecep), recep, { ...base, firstName: "Agenda", lastName: "Recepción", entryPolicy: "IMMEDIATE" });
  assert.equal(rv.entryPolicy, "WAIT", "recepción no convierte un sin cita en agendado que pasa solo");
  assert.equal((await checkIn(ctx(uRecep), recep, { visitId: rv.id, docType: "CC", docNumber: "666", firstName: "Agenda", lastName: "Recepción", consent: true })).level, "warn");
  // Recepción no edita una visita que agendó el anfitrión (documento, políticas…)
  const { visit: hv } = await scheduleVisit(ctx(uHost), host, { ...base, firstName: "Doc", lastName: "Fijo", docNumber: "777", entryPolicy: "WAIT" });
  await assert.rejects(updateVisit(ctx(uRecep), recep, hv.id, { ...base, firstName: "Doc", lastName: "Fijo", docNumber: "888", entryPolicy: "IMMEDIATE" }), /ya no se puede editar/);
  // Quien está dentro esperando autorización cuenta para el aforo
  const cap = await saveSite(ctx(uMaster), master, { name: "Sala", points: ["Recepción"], operatorIds: [], capacity: 1 });
  const c1 = await scheduleVisit(ctx(uHost), host, { ...base, siteId: cap.id, firstName: "Cap", lastName: "Uno", hostPolicy: "WAIT" });
  const c2 = await scheduleVisit(ctx(uHost), host, { ...base, siteId: cap.id, firstName: "Cap", lastName: "Dos" });
  await checkIn(ctx(uRecep), recep, { visitId: c1.visit.id, docType: "CC", docNumber: "901", firstName: "Cap", lastName: "Uno", consent: true });
  assert.equal((await prisma.visit.findUniqueOrThrow({ where: { id: c1.visit.id } })).status, "WAITING_INSIDE");
  assert.match((await checkIn(ctx(uRecep), recep, { visitId: c2.visit.id, docType: "CC", docNumber: "902", firstName: "Cap", lastName: "Dos", consent: true })).detail, /Aforo completo/);
  // Sin cita con documento inválido: no deja una visita huérfana
  const before = await prisma.visit.count({ where: { organizationId: A.id } });
  await assert.rejects(checkIn(ctx(uRecep), recep, { walkIn: { siteId: site.id, departmentId: compras.id, hostId: uHost.id, reason: "x" }, docType: "CC", docNumber: "1", firstName: "A", lastName: "B", consent: true }), /documento/);
  assert.equal(await prisma.visit.count({ where: { organizationId: A.id } }), before);

  // ── 12. Dos operadores a la vez: cada paso una sola vez ──
  const { visit: vc } = await scheduleVisit(ctx(uHost), host, { ...base, firstName: "Doble", lastName: "Clic", hostPolicy: "WAIT" });
  await checkIn(ctx(uRecep), recep, { visitId: vc.id, docType: "CC", docNumber: "555", firstName: "Doble", lastName: "Clic", consent: true });
  await decide(ctx(uHost), host, vc.id, "host", true);
  await Promise.all([letPass(ctx(uRecep), recep, vc.id), letPass(ctx(uMaster), master, vc.id), letPass(ctx(uRecep), recep, vc.id)]);
  v = await prisma.visit.findUniqueOrThrow({ where: { id: vc.id } });
  assert.deepEqual((v.passes as { k: string }[]).map((p) => p.k).sort(), ["entry", "host"]);
  const codes = (await prisma.visit.findMany({ where: { organizationId: A.id }, select: { code: true } })).map((c) => c.code);
  assert.equal(new Set(codes).size, codes.length, "consecutivos únicos");

  await cleanup();
  console.log("✓ Visitas y accesos: flujo, reglas, autorizaciones, aforo, equipos, alcance y aislamiento");
}

main().catch(async (e) => { console.error(e); await cleanup().catch(() => {}); process.exit(1); }).finally(() => prisma.$disconnect());
