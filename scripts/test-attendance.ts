// El servidor de producción corre en UTC: la prueba también, para comprobar que todo se calcula en hora de Colombia
process.env.TZ = "UTC";
import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import * as R from "@/lib/apps/attendance/rules";
import {
  addPerson, assignCover, candidatesFor, closePeriod, decideCase, hashPin, importRoster, kioskIdentify, kioskPunch, loadWorld, manualPunch, payrollWorkbook, people,
  person, portalPunch, reopenPeriod, reportCase, requestLeave, saveProfile, setPin, statusOf, type AttActor,
} from "@/lib/apps/attendance/engine";
import { unpaidAbsenceDays } from "@/lib/apps/attendance/payroll";
import { runPayroll } from "@/lib/apps/payroll-run";

/**
 * Asistencia: estados del día (tarde, falta, turno de noche, festivo, no marca, permiso → programada), kiosco con
 * cédula + PIN (PIN errado, bloqueo, doble toque), marca del portal con ubicación, alcance del jefe (no ve ni
 * justifica a quien no es de su equipo), flujo motivo → decisión → días a descontar, cierre de quincena,
 * cobertura, permisos, importación, Excel, nómina (descuenta injustificadas sin contar doble) y aislamiento.
 */
const SLUGS = ["test-attendance-a", "test-attendance-b"];
const MAILS = ["th", "jefe", "jefe2", "kiosco", "ana", "thb"].map((n) => `${n}@test-attendance.co`);

async function cleanup() {
  const ids = (await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } })).map((o) => o.id);
  if (ids.length) {
    const w = { where: { organizationId: { in: ids } } };
    await prisma.attendanceCase.deleteMany(w);
    await prisma.shiftCoverage.deleteMany(w);
    await prisma.attendanceClose.deleteMany(w);
    await prisma.attendanceProfile.deleteMany(w);
    await prisma.attendanceRecord.deleteMany(w);
    await prisma.timeOffRequest.deleteMany(w);
    await prisma.payslip.deleteMany(w);
    await prisma.fileObject.deleteMany(w);
    await prisma.employee.updateMany({ ...w, data: { managerId: null } });
    await prisma.employee.deleteMany(w);
    await prisma.orgUnit.deleteMany(w);
    await prisma.notification.deleteMany(w);
    await prisma.auditLog.deleteMany(w);
    await prisma.domainEvent.deleteMany(w);
    await prisma.membership.deleteMany(w);
    await prisma.role.deleteMany(w);
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { email: { in: MAILS } } });
}

const at = (f: string, hhmm: string, plus = 0) => R.atClock(f, hhmm, plus);
const P = (o: Partial<R.Person>): R.Person => ({
  id: "x", name: "X", position: "Operario", area: "Producción", site: "", documentNumber: "1", managerId: null, managerName: "", userId: null,
  shiftStart: "06:00", shiftEnd: "14:00", workDays: [1, 2, 3, 4, 5, 6], exempt: false, active: true, hasPin: false, ...o,
});

function pure() {
  const cfg: R.Config = { startDate: "2026-11-03", toleranceMin: 10, absentAfterMin: 30, holidaysOff: true };
  const w = R.emptyWorld(cfg);
  const ana = P({ id: "ana", name: "Ana" });
  const f = "2026-11-04"; // miércoles
  assert.equal(R.dayStatus(w, ana, f, at(f, "05:00")).k, "noini");
  assert.equal(R.dayStatus(w, ana, f, at(f, "06:05")).k, "esperado");
  const late = R.dayStatus(w, ana, f, at(f, "06:20"));
  assert.equal(late.k, "retraso"); assert.equal(late.min, 20);
  assert.equal(R.dayStatus(w, ana, f, at(f, "06:45")).k, "falta");
  assert.equal(R.dayStatus(w, ana, "2026-11-02", at(f, "12:00")).k, "nodato", "antes de la fecha de inicio no hay control");
  assert.equal(R.dayStatus(w, ana, "2026-11-16", at("2026-11-16", "12:00")).k, "descanso", "16 de noviembre de 2026: festivo");
  assert.equal(R.dayStatus(w, ana, "2026-11-08", at("2026-11-08", "12:00")).k, "descanso", "domingo");
  assert.equal(R.dayStatus({ ...w, cfg: { ...cfg, holidaysOff: false } }, ana, "2026-11-16", at("2026-11-16", "12:00")).k, "falta", "festivo laborable si así se configura");
  assert.equal(R.dayStatus(w, P({ exempt: true }), f, at(f, "12:00")).k, "exento");
  assert.equal(R.dayStatus(w, P({ shiftStart: null, shiftEnd: null }), f, at(f, "12:00")).k, "sinturno");
  assert.equal(R.dayStatus(w, P({ from: "2026-11-05" }), f, at(f, "12:00")).k, "nodato", "antes de su ingreso");
  // Marcas: tarde, salida antes y salida sin marcar
  w.punches.set(R.k("ana", f), { in: at(f, "06:25"), out: null });
  const t = R.dayStatus(w, ana, f, at(f, "09:00"));
  assert.equal(t.k, "tarde"); assert.equal(t.lateMin, 25);
  assert.equal(R.dayStatus(w, ana, f, at(f, "18:30")).k, "sinsalida");
  w.punches.set(R.k("ana", f), { in: at(f, "06:05"), out: at(f, "13:30") });
  const out = R.dayStatus(w, ana, f, at(f, "18:30"));
  assert.equal(out.k, "salio"); assert.equal(out.lateMin, 0, "dentro de la tolerancia"); assert.equal(out.earlyMin, 30);
  w.punches.clear();
  // Permiso aprobado → ausencia programada (y no cuenta como falta)
  w.leaves.set("ana", [{ id: "l1", employeeId: "ana", type: "PERMIT", subType: "CITA_MEDICA", isPaid: true, start: f, end: f }]);
  assert.equal(R.dayStatus(w, ana, f, at(f, "12:00")).k, "prog");
  w.leaves.set("ana", [{ id: "l1", employeeId: "ana", type: "PERMIT", subType: "HORAS", isPaid: true, start: f, end: f }]);
  assert.equal(R.dayStatus(w, ana, f, at(f, "12:00")).k, "falta", "un permiso por horas no cubre el día");
  w.leaves.clear();
  // Motivo → en revisión; decisión → justificada / injustificada; devuelta → vuelve a falta
  const cs = (o: Partial<R.CaseInfo>): R.CaseInfo => ({ id: "c", motive: null, note: "", hasSupport: false, fileId: null, reportedAt: null, reportedById: null, decision: null, decisionNote: "", decidedAt: null, decidedById: null, ...o });
  w.cases.set(R.k("ana", f), cs({ motive: "Cita médica", reportedAt: at(f, "08:00") }));
  assert.equal(R.dayStatus(w, ana, f, at(f, "12:00")).k, "rev");
  w.cases.set(R.k("ana", f), cs({ motive: "Cita médica", reportedAt: at(f, "08:00"), decision: "RETURNED", decidedAt: at(f, "09:00") }));
  const ret = R.dayStatus(w, ana, f, at(f, "12:00"));
  assert.equal(ret.k, "falta"); assert.ok(R.returned(ret));
  w.cases.set(R.k("ana", f), cs({ decision: "UNJUSTIFIED", decidedAt: at(f, "09:00") }));
  assert.equal(R.dayStatus(w, ana, f, at(f, "12:00")).k, "injust");
  w.cases.clear();

  // Turno de noche (22:00 a 06:00): la entrada de las 22:05 y la salida de las 06:02 son de la misma jornada
  const noche = P({ id: "noche", name: "Nico", shiftStart: "22:00", shiftEnd: "06:00" });
  assert.equal(R.dayStatus(w, noche, f, at(f, "21:00")).k, "noini");
  assert.equal(R.dayStatus(w, noche, f, at(f, "02:00", 1)).k, "falta", "a las 2 a. m. sin marcar ya es falta de la jornada anterior");
  let n = R.nextPunch(w, noche, at(f, "22:05"));
  assert.deepEqual(n, { kind: "punch", f, q: "in" });
  w.punches.set(R.k("noche", f), { in: at(f, "22:05"), out: null });
  n = R.nextPunch(w, noche, at(f, "22:06"));
  assert.equal(n.kind, "already", "doble toque dentro de 2 minutos");
  n = R.nextPunch(w, noche, at(f, "06:02", 1));
  assert.deepEqual(n, { kind: "punch", f, q: "out" }, "la salida del día siguiente cierra el turno de anoche");
  // Llegó a las 23:00 al turno de las 22:00 (sin marca previa): la entrada es de la jornada anterior
  w.punches.clear();
  n = R.nextPunch(w, noche, at("2026-11-05", "00:30"));
  assert.deepEqual(n, { kind: "punch", f, q: "in" });
  assert.equal(R.punchDelta(cfg, noche, f, "in", at("2026-11-05", "00:30")), 150);

  // Cobertura: mismo cargo sin cruce primero; doblar turno se avisa
  const tarde = P({ id: "tarde", name: "Tato", shiftStart: "14:00", shiftEnd: "22:00" });
  const otro = P({ id: "otro", name: "Olga", position: "Bodeguero", area: "Bodega" });
  const mismo = P({ id: "mismo", name: "Mía", shiftStart: "06:00", shiftEnd: "14:00" });
  const cands = R.coverCandidates(w, [ana, tarde, otro, mismo, noche], ana, f, at(f, "07:00"));
  assert.deepEqual(cands.map((c) => c.p.id), ["noche", "tarde"], "Mía trabaja a la misma hora y Olga es de otra área y cargo");
  assert.equal(cands.find((c) => c.p.id === "tarde")!.gap, 0, "Tato doblaría turno");
  assert.equal(cands.find((c) => c.p.id === "noche")!.gap, 480, "Nico sale a las 6 y entraría a las 6: 8 h desde las 22 del día anterior");

  // Quincenas y textos
  assert.deepEqual(R.periodOf("2026-11-20"), { id: "2026-11-2", a: "2026-11-16", b: "2026-11-30" });
  assert.deepEqual(R.periodById("2026-02-2"), { id: "2026-02-2", a: "2026-02-16", b: "2026-02-28" });
  assert.equal(R.periodById("2026-13-1"), null);
  assert.deepEqual(R.parseShiftText("6:00 - 13:00"), ["06:00", "13:00"]);
  assert.equal(R.parseShiftText("mañana"), null);
  assert.ok(R.alertText("Jefe", [{ p: ana, f }]).includes("Ana (Operario"));
  assert.equal(R.locate([{ name: "Planta", lat: 6.2442, lng: -75.5812, radiusM: 150 }], { lat: 6.2443, lng: -75.5813, acc: 20 })!.out, false);
  assert.equal(R.locate([{ name: "Planta", lat: 6.2442, lng: -75.5812, radiusM: 150 }], { lat: 6.26, lng: -75.6, acc: 20 })!.out, true);
  console.log("1. reglas: estados, turno de noche, doble toque, cobertura, quincenas, ubicación: ok");
}

async function main() {
  pure();
  await cleanup();
  const A = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Asistencia A", status: "ACTIVE" } });
  const B = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Asistencia B", status: "ACTIVE" } });
  const user = async (email: string, org: string, permissions: string[]) => {
    const u = await prisma.user.create({ data: { email, name: email.split("@")[0], passwordHash: "x" } });
    const role = await prisma.role.create({ data: { organizationId: org, key: `R-${email}`, name: email, permissions } });
    await prisma.membership.create({ data: { organizationId: org, userId: u.id, roleId: role.id } });
    return u;
  };
  const uTh = await user(MAILS[0], A.id, ["attendance.*", "hr.*"]);
  const uJefe = await user(MAILS[1], A.id, ["attendance.read", "hr.portal"]);
  const uJefe2 = await user(MAILS[2], A.id, ["attendance.read", "hr.portal"]);
  const uKiosk = await user(MAILS[3], A.id, ["attendance.kiosk"]);
  const uAna = await user(MAILS[4], A.id, ["hr.portal"]);
  const uThB = await user(MAILS[5], B.id, ["attendance.*"]);
  const ctx = (u: { id: string }, org = A.id): ExecContext => ({ orgId: org, db: tenantDb(org), actorId: u.id });
  const cTh = ctx(uTh), cJefe = ctx(uJefe), cKiosk = ctx(uKiosk), db = cTh.db;

  // Configuración: empieza el 3 de noviembre de 2026, código de salida, sitio para el celular
  const settings = { attendance: { startDate: "2026-11-03", toleranceMin: 10, absentAfterMin: 30, holidaysOff: true, kioskExitPinHash: hashPin("2468"), sites: [{ name: "Planta", lat: 6.2442, lng: -75.5812, radiusM: 150 }] } };
  await prisma.organization.update({ where: { id: A.id }, data: { settings } });
  const prod = await db.orgUnit.create({ data: { organizationId: A.id, kind: "DEPARTMENT", name: "Producción" } });
  const emp = (name: string, o: Record<string, unknown> = {}) => db.employee.create({ data: { organizationId: A.id, name, position: "Operario", departmentId: prod.id, ...o } });
  const eJefe = await emp("Julio Jefe", { userId: uJefe.id, position: "Supervisor", documentNumber: "900" });
  const eJefe2 = await emp("Juana Jefa", { userId: uJefe2.id, position: "Supervisora", documentNumber: "901" });
  const ana = await emp("Ana Operaria", { userId: uAna.id, documentNumber: "1.023.456", managerId: eJefe.id, hireDate: new Date("2026-01-01T00:00:00Z"), salaryAmount: 2_000_000, salaryPeriod: "MONTHLY", paymentFrequency: "MONTHLY" });
  const beto = await emp("Beto Bodega", { documentNumber: "2002", managerId: eJefe2.id, position: "Bodeguero" });
  const tato = await emp("Tato Tarde", { documentNumber: "3003", managerId: eJefe.id });
  const actor = (u: { id: string }, e: { id: string } | null, o: Partial<AttActor>): AttActor => ({ userId: u.id, employeeId: e?.id ?? null, name: "x", read: false, decide: false, kiosk: false, ...o });
  const th = actor(uTh, null, { read: true, decide: true, kiosk: true });
  const jefe = actor(uJefe, eJefe, { read: true });
  const kiosk = actor(uKiosk, null, { kiosk: true });
  const thB = actor(uThB, null, { read: true, decide: true, kiosk: true });

  // ── Turnos ──
  await assert.rejects(saveProfile(cJefe, jefe, ana.id, { shiftStart: "06:00", shiftEnd: "14:00", workDays: [1, 2, 3, 4, 5, 6], exempt: false }), /Talento Humano/);
  await assert.rejects(saveProfile(cTh, th, ana.id, { shiftStart: "06:00", shiftEnd: "", workDays: [1], exempt: false }), /entrada y la salida/);
  await assert.rejects(saveProfile(cTh, th, ana.id, { shiftStart: "06:00", shiftEnd: "14:00", workDays: [], exempt: false }), /al menos un día/);
  await assert.rejects(saveProfile(cTh, th, eJefe.id, { shiftStart: "06:00", shiftEnd: "14:00", workDays: [1], exempt: false, managerId: ana.id }), /ciclo/);
  for (const e of [ana, beto]) await saveProfile(cTh, th, e.id, { shiftStart: "06:00", shiftEnd: "14:00", workDays: [1, 2, 3, 4, 5, 6], exempt: false });
  await saveProfile(cTh, th, tato.id, { shiftStart: "14:00", shiftEnd: "22:00", workDays: [1, 2, 3, 4, 5, 6], exempt: false });
  for (const e of [eJefe, eJefe2]) await saveProfile(cTh, th, e.id, { shiftStart: "", shiftEnd: "", workDays: [1, 2, 3, 4, 5], exempt: true });

  // ── Alcance del jefe ──
  const mine = await people(cJefe, jefe);
  assert.deepEqual(mine.map((p) => p.name).sort(), ["Ana Operaria", "Tato Tarde"], "el jefe ve solo a su equipo (no a sí mismo ni a Beto)");
  assert.equal((await people(cTh, th)).length, 5, "Talento Humano ve a todos");
  assert.equal((await people(ctx(uThB, B.id), thB)).length, 0, "otra empresa no ve a nadie");

  // ── Kiosco: PIN ──
  await assert.rejects(setPin(cTh, ana.id, "1234", { actor: th }), /fácil/);
  await assert.rejects(setPin(cTh, ana.id, "12a4", { actor: th }), /4 números/);
  await assert.rejects(setPin(cJefe, ana.id, "4821", { actor: jefe }), /Talento Humano/);
  await setPin(cTh, ana.id, "4821", { actor: th });
  await assert.rejects(setPin(ctx(uAna), ana.id, "5937", { current: "0000" }), /actual no coincide/);
  await setPin(ctx(uAna), ana.id, "5937", { current: "4821" });
  const d1 = "2026-11-03"; // martes
  await assert.rejects(kioskIdentify(ctx(uJefe), jefe, "1023456", "5937", at(d1, "06:00")), /no puede abrir el kiosco/);
  await assert.rejects(kioskIdentify(cKiosk, kiosk, "999999", "5937", at(d1, "06:00")), /No encontramos/);
  await assert.rejects(kioskIdentify(cKiosk, kiosk, "2002", "1111", at(d1, "06:00")), /Aún no tienes PIN/);
  await assert.rejects(kioskIdentify(cKiosk, kiosk, "1023456", "1111", at(d1, "06:00")), /Te quedan 4 intentos/);
  for (let i = 0; i < 3; i++) await assert.rejects(kioskIdentify(cKiosk, kiosk, "1023456", "1111", at(d1, "06:00")), /PIN incorrecto/);
  await assert.rejects(kioskIdentify(cKiosk, kiosk, "1023456", "1111", at(d1, "06:00")), /se bloqueó por 15 minutos/);
  await assert.rejects(kioskIdentify(cKiosk, kiosk, "1023456", "5937", at(d1, "06:05")), /Demasiados intentos/, "bloqueado aunque ahora el PIN sea correcto");
  // 15 minutos después ya puede (y la cédula con puntos también vale)
  const v = await kioskIdentify(cKiosk, kiosk, "1.023.456", "5937", at(d1, "06:22"));
  assert.equal(v.name, "Ana Operaria"); assert.deepEqual(v.next, { kind: "punch", f: d1, q: "in" });
  // Antes de la fecha de inicio no se marca
  await assert.rejects(kioskPunch(cKiosk, kiosk, "1023456", "5937", at("2026-11-02", "06:00")), /empieza/);
  const p1 = await kioskPunch(cKiosk, kiosk, "1023456", "5937", at(d1, "06:25"));
  assert.equal(p1.result.kind, "punch");
  assert.equal((p1.result as { lateMin: number }).lateMin, 25, "llegó 25 minutos tarde");
  const rec = await db.attendanceRecord.findFirstOrThrow({ where: { employeeId: ana.id, date: new Date(`${d1}T00:00:00Z`) } });
  assert.equal(rec.status, "LATE"); assert.equal(rec.checkIn, "06:25"); assert.equal(rec.source, "KIOSK"); assert.equal(rec.shiftStart, "06:00");
  assert.equal((await kioskPunch(cKiosk, kiosk, "1023456", "5937", at(d1, "06:26"))).result.kind, "already", "doble toque");
  const p2 = await kioskPunch(cKiosk, kiosk, "1023456", "5937", at(d1, "14:05"));
  assert.equal(p2.result.kind, "punch"); assert.equal((p2.result as { q: string }).q, "out");
  assert.equal((await kioskPunch(cKiosk, kiosk, "1023456", "5937", at(d1, "16:00"))).result.kind, "done");
  // Otra empresa no encuentra la cédula
  await assert.rejects(kioskIdentify(ctx(uThB, B.id), thB, "1023456", "5937", at(d1, "16:00")), /No encontramos/);
  console.log("2. kiosco: PIN (fácil, errado, bloqueo), cédula con puntos, tarde, doble toque, salida y fin: ok");

  // ── Portal con ubicación ──
  const far = await portalPunch(ctx(uAna), tato.id, { lat: 6.30, lng: -75.60, acc: 15 }, at(d1, "14:02"));
  assert.equal(far.result.kind, "punch"); assert.equal(far.geo!.out, true); assert.equal(far.geo!.site, "Planta");
  const near = await portalPunch(ctx(uAna), tato.id, { lat: 6.2443, lng: -75.5811, acc: 10 }, at(d1, "21:58"));
  assert.equal((near.result as { q: string }).q, "out"); assert.equal(near.geo!.out, false);
  const tr = await db.attendanceRecord.findFirstOrThrow({ where: { employeeId: tato.id, date: new Date(`${d1}T00:00:00Z`) } });
  assert.equal(tr.source, "PORTAL"); assert.equal((tr.checkInGeo as { out: boolean }).out, true); assert.equal(tr.earlyMin, 0);
  const tatoP = (await person(cTh, tato.id))!;
  assert.equal((await statusOf(cTh, tatoP, d1, at(d1, "23:00"))).s.k, "salio");
  console.log("3. portal: ubicación dentro y fuera del sitio: ok");

  // ── Corrección manual (Talento Humano, con razón) ──
  await assert.rejects(manualPunch(cJefe, jefe, { employeeId: beto.id, date: d1, checkIn: "06:00", checkOut: "14:00", reason: "x" }, at("2026-11-04", "08:00")), /Talento Humano/);
  await assert.rejects(manualPunch(cTh, th, { employeeId: beto.id, date: d1, checkIn: "06:00", checkOut: "14:00", reason: " " }, at("2026-11-04", "08:00")), /razón/);
  await assert.rejects(manualPunch(cTh, th, { employeeId: beto.id, date: "2026-11-04", checkIn: "06:00", checkOut: "14:00", reason: "x" }, at("2026-11-04", "08:00")), /todavía no ha llegado/);
  await manualPunch(cTh, th, { employeeId: beto.id, date: d1, checkIn: "06:00", checkOut: "14:00", reason: "Olvidó marcar" }, at("2026-11-04", "08:00"));
  const br = await db.attendanceRecord.findFirstOrThrow({ where: { employeeId: beto.id, date: new Date(`${d1}T00:00:00Z`) } });
  assert.equal(br.source, "MANUAL"); assert.equal(br.editReason, "Olvidó marcar"); assert.equal(br.status, "PRESENT"); assert.equal(br.editedById, uTh.id);

  // ── Faltas: el jefe justifica a su equipo y Talento Humano decide ──
  const d2 = "2026-11-04";
  await assert.rejects(reportCase(cJefe, jefe, { employeeId: beto.id, date: d2, motive: "Cita médica", note: "", hasSupport: false }, at(d2, "10:00")), /no es de tu equipo/);
  await assert.rejects(reportCase(cJefe, jefe, { employeeId: ana.id, date: d2, motive: "Otro", note: "", hasSupport: false }, at(d2, "10:00")), /Explica/);
  await assert.rejects(reportCase(cJefe, jefe, { employeeId: ana.id, date: d1, motive: "Cita médica", note: "", hasSupport: false }, at(d2, "10:00")), /no tiene una falta/, "ese día sí marcó");
  await reportCase(cJefe, jefe, { employeeId: ana.id, date: d2, motive: "Cita médica", note: "Avisó por WhatsApp", hasSupport: true }, at(d2, "10:00"));
  const anaP = (await person(cTh, ana.id))!;
  assert.equal((await statusOf(cTh, anaP, d2, at(d2, "11:00"))).s.k, "rev");
  assert.ok(await db.notification.count({ where: { userId: uTh.id } }) >= 1, "Talento Humano recibe el aviso");
  await assert.rejects(decideCase(cJefe, jefe, { employeeId: ana.id, date: d2, decision: "JUST_PAID", note: "" }, at(d2, "11:00")), /Solo Talento Humano/);
  await assert.rejects(decideCase(cTh, th, { employeeId: ana.id, date: d2, decision: "RETURNED", note: "" }, at(d2, "11:00")), /qué debe corregir/);
  await decideCase(cTh, th, { employeeId: ana.id, date: d2, decision: "RETURNED", note: "Falta el soporte" }, at(d2, "11:00"));
  assert.ok(R.returned((await statusOf(cTh, anaP, d2, at(d2, "11:30"))).s), "devuelta al jefe");
  assert.equal(await db.notification.count({ where: { userId: uJefe.id } }), 1, "el jefe recibe la devolución");
  await reportCase(cJefe, jefe, { employeeId: ana.id, date: d2, motive: "Cita médica", note: "Ya trajo el soporte", hasSupport: true }, at(d2, "12:00"));
  assert.equal((await statusOf(cTh, anaP, d2, at(d2, "12:30"))).s.k, "rev");
  await decideCase(cTh, th, { employeeId: ana.id, date: d2, decision: "UNJUSTIFIED", note: "" }, at(d2, "13:00"));
  assert.equal((await statusOf(cTh, anaP, d2, at(d2, "13:30"))).s.k, "injust");
  assert.equal((await db.attendanceRecord.findFirstOrThrow({ where: { employeeId: ana.id, date: new Date(`${d2}T00:00:00Z`) } })).status, "ABSENT", "el informe de Talento Humano la cuenta como ausencia");
  await assert.rejects(reportCase(cJefe, jefe, { employeeId: ana.id, date: d2, motive: "Cita médica", note: "", hasSupport: false }, at(d2, "14:00")), /ya decidió/);
  // Más faltas de Ana: 5 justificada sin pago, 6 justificada con pago, 7 injustificada
  await decideCase(cTh, th, { employeeId: ana.id, date: "2026-11-05", decision: "JUST_UNPAID", note: "" }, at("2026-11-09", "10:00"));
  await decideCase(cTh, th, { employeeId: ana.id, date: "2026-11-06", decision: "JUST_PAID", note: "Calamidad" }, at("2026-11-09", "10:00"));
  await decideCase(cTh, th, { employeeId: ana.id, date: "2026-11-07", decision: "UNJUSTIFIED", note: "" }, at("2026-11-09", "10:00"));
  await assert.rejects(decideCase(cTh, th, { employeeId: ana.id, date: "2026-11-08", decision: "UNJUSTIFIED", note: "" }, at("2026-11-09", "10:00")), /no tiene una falta/, "domingo de descanso");
  console.log("4. alcance del jefe, motivo → devolución → decisión, corrección manual: ok");

  // ── Cobertura ──
  const d3 = "2026-11-10";
  const cand = await candidatesFor(cJefe, jefe, ana.id, d3, at(d3, "08:00"));
  assert.ok(cand.list.some((c) => c.p.id === tato.id && c.gap === 0), "Tato (14 a 22) doblaría turno");
  await assert.rejects(assignCover(cJefe, jefe, { absentId: ana.id, date: d3, replacementId: eJefe2.id }, at(d3, "08:00")), /no está disponible/);
  await assert.rejects(assignCover(cJefe, jefe, { absentId: beto.id, date: d3, replacementId: tato.id }, at(d3, "08:00")), /no es de tu equipo/);
  await assignCover(cJefe, jefe, { absentId: ana.id, date: d3, replacementId: tato.id }, at(d3, "08:00"));
  assert.equal((await db.shiftCoverage.findFirstOrThrow({ where: { absentEmployeeId: ana.id } })).replacementId, tato.id);

  // ── Permisos (sobre las ausencias de Talento Humano) ──
  await assert.rejects(requestLeave(cJefe, jefe, beto.id, { type: "PERMIT", subType: "PERSONAL", startDate: new Date("2026-11-20T00:00:00Z"), endDate: new Date("2026-11-20T00:00:00Z") }, at(d3, "08:00")), /no es de tu equipo/);
  const lv = await requestLeave(cJefe, jefe, tato.id, { type: "PERMIT", subType: "PERSONAL", startDate: new Date("2026-11-19T00:00:00Z"), endDate: new Date("2026-11-20T00:00:00Z") }, at(d3, "08:00"));
  assert.equal(lv.request.status, "PENDING");
  await assert.rejects(requestLeave(cJefe, jefe, tato.id, { type: "PERMIT", subType: "PERSONAL", startDate: new Date("2026-11-20T00:00:00Z"), endDate: new Date("2026-11-20T00:00:00Z") }, at(d3, "08:00")), /Ya hay una ausencia/);
  const lv2 = await requestLeave(cJefe, jefe, ana.id, { type: "PERMIT", subType: "PERSONAL", startDate: new Date("2026-11-20T00:00:00Z"), endDate: new Date("2026-11-21T00:00:00Z") }, at(d3, "08:00"));
  assert.deepEqual(lv2.overlaps, ["Tato Tarde"], "aviso: coincide con otra ausencia del área");

  // ── Cierre de quincena ──
  await assert.rejects(closePeriod(cJefe, jefe, "2026-11-1", at("2026-11-20", "08:00")), /Solo Talento Humano/);
  await assert.rejects(closePeriod(cTh, th, "2026-11-1", at("2026-11-10", "08:00")), /todavía no termina/);
  await assert.rejects(closePeriod(cTh, th, "2026-11-1", at("2026-11-20", "08:00")), /casos sin decidir/);
  // Se deciden todas las faltas que quedan (Ana 9–14, Beto 4–14, Tato 4–14)
  for (const e of [ana, beto, tato]) for (let f = "2026-11-04"; f <= "2026-11-15"; f = R.addDays(f, 1)) {
    const { s } = await statusOf(cTh, (await person(cTh, e.id))!, f, at("2026-11-20", "08:00"));
    if (s.k === "falta" || s.k === "rev") await decideCase(cTh, th, { employeeId: e.id, date: f, decision: e.id === ana.id ? "UNJUSTIFIED" : "JUST_PAID", note: "" }, at("2026-11-20", "08:00"));
  }
  await closePeriod(cTh, th, "2026-11-1", at("2026-11-20", "08:00"));
  await assert.rejects(reportCase(cJefe, jefe, { employeeId: ana.id, date: "2026-11-12", motive: "Otro", note: "x", hasSupport: false }, at("2026-11-20", "08:00")), /cerrada/);
  await assert.rejects(manualPunch(cTh, th, { employeeId: ana.id, date: "2026-11-12", checkIn: "06:00", checkOut: "", reason: "x" }, at("2026-11-20", "08:00")), /cerrada/);
  await assert.rejects(requestLeave(cTh, th, beto.id, { type: "INCAPACITY", startDate: new Date("2026-11-12T00:00:00Z"), endDate: new Date("2026-11-12T00:00:00Z") }, at("2026-11-20", "08:00")), /cerrada/);
  await assert.rejects(reopenPeriod(cTh, th, "2026-11-1", " "), /por qué/);
  await reopenPeriod(cTh, th, "2026-11-1", "Corregir una falta");
  await closePeriod(cTh, th, "2026-11-1", at("2026-11-20", "08:00"));
  console.log("5. cobertura, permisos (cruce y aviso del área) y cierre de quincena: ok");

  // ── Nómina: injustificadas y justificadas sin pago descuentan el día; una licencia aprobada el mismo día no cuenta doble ──
  // Ana: injustificadas 4, 7, 9, 10, 11, 12, 13, 14 · sin pago 5 · con pago 6 (no descuenta)
  await db.timeOffRequest.create({ data: { organizationId: A.id, employeeId: ana.id, type: "UNPAID", startDate: new Date("2026-11-12T00:00:00Z"), endDate: new Date("2026-11-12T00:00:00Z"), durationDays: 1, status: "APPROVED" } });
  const days = await unpaidAbsenceDays(cTh, [ana.id, beto.id], "2026-11-01", "2026-11-30");
  assert.deepEqual(days.get(ana.id), ["2026-11-04", "2026-11-05", "2026-11-07", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-13", "2026-11-14"], "el 12 ya lo descuenta la licencia; el 6 se paga");
  assert.equal(days.get(beto.id), undefined, "justificadas con pago no se descuentan");
  const run = await runPayroll(cTh, "2026-11", settings);
  const slip = await db.payslip.findFirstOrThrow({ where: { employeeId: ana.id, period: "2026-11" } });
  const salary = (slip.lines as { label: string; amount: number; qty?: string }[]).find((l) => l.label === "Salario")!;
  assert.equal(salary.amount, Math.round((2_000_000 * (30 - 9)) / 30), "8 faltas + 1 día de licencia no remunerada = 9 días sin pago");
  assert.equal(salary.qty, "21 días");
  assert.ok(run.warnings.some((x) => x.includes("16 al 30 de noviembre")), "avisa la quincena sin cerrar");
  assert.equal(run.warnings.some((x) => x.includes("1 al 15")), false, "la primera quincena está cerrada");
  console.log("6. nómina: días a descontar sin contar doble y aviso de quincena abierta: ok");

  // ── Excel de novedades ──
  const xl = await payrollWorkbook(cTh, th, "2026-11-1", at("2026-11-20", "08:00"));
  const { readSheet } = await import("read-excel-file/node");
  const rows = (await readSheet(xl.data)) as unknown[][];
  const anaRow = rows.find((r) => r[1] === "Ana Operaria")!;
  assert.ok(anaRow, "Ana aparece en el resumen");
  assert.equal(anaRow[0], "1.023.456");
  assert.equal(anaRow[5], 7, "injustificadas en la quincena (el 12 es licencia)");
  assert.equal(anaRow[6], 1, "justificadas sin pago");
  assert.equal(anaRow[7], 1, "justificadas con pago");
  assert.equal(anaRow[12], 1, "una llegada tarde");
  await assert.rejects(payrollWorkbook(cJefe, jefe, "2026-11-1"), /Solo Talento Humano/);

  // ── Importar la plantilla ──
  const table = [
    ["Reporte de personal"],
    ["Número de Documento", "Primer Apellido", "Segundo Apellido", "Nombre", "Especialidad", "Área", "Contrato", "Turno", "Supervisor", "Lugares de trabajo", "Código"],
    ["2002", "Bodega", "", "Beto", "Bodeguero", "Bodega", "Indefinido", "07:00 - 15:00", "Julio Jefe", "Planta Norte", "B1"],
    ["5005", "Nuevo", "Pérez", "Nina", "Operaria", "Producción", "Obra o labor", "22:00 - 06:00", "Nina Nuevo Pérez", "", ""],
    ["6006", "Sin", "Turno", "Saúl", "Operario", "Empaque", "", "", "Jefe Inexistente", "", ""],
    ["", "Sin", "Doc", "Pepe", "", "", "", "06:00 - 14:00", "", "", ""],
    ["2002", "Repetido", "", "Beto", "", "", "", "", "", "", ""],
  ];
  await assert.rejects(importRoster(cJefe, jefe, table, { dryRun: true, createMissing: true }), /Solo Talento Humano/);
  const dry = await importRoster(cTh, th, table, { dryRun: true, createMissing: true });
  assert.deepEqual([dry.created, dry.updated, dry.skipped], [2, 1, 2]);
  assert.equal(await db.employee.count(), 5, "la revisión no guarda nada");
  const issue = (doc: string) => dry.lines.find((l) => l.doc === doc)!.issues;
  assert.deepEqual(issue("2002"), []);
  assert.deepEqual(issue("5005"), ["es su propio supervisor"]);
  assert.ok(issue("6006").includes("sin turno") && issue("6006").some((x) => x.includes("no encontrado")));
  assert.ok(dry.lines.some((l) => l.issues.includes("sin número de documento")) && dry.lines.some((l) => l.issues.includes("documento repetido en el archivo")));
  assert.deepEqual(dry.areasCreated.sort(), ["Bodega", "Empaque"]);
  const real = await importRoster(cTh, th, table, { dryRun: false, createMissing: true });
  assert.deepEqual([real.created, real.updated], [2, 1]);
  const betoP = (await person(cTh, beto.id))!;
  assert.equal(betoP.shiftStart, "07:00"); assert.equal(betoP.managerId, eJefe.id); assert.equal(betoP.site, "Planta Norte"); assert.equal(betoP.area, "Bodega");
  const nina = await db.employee.findFirstOrThrow({ where: { documentNumber: "5005" } });
  assert.equal(nina.name, "Nina Nuevo Pérez"); assert.equal(nina.contractType, "WORK_OR_LABOR"); assert.equal(nina.managerId, null);
  assert.equal((await person(cTh, nina.id))!.shiftEnd, "06:00");
  const onlyUpdate = await importRoster(cTh, th, [table[1], ["7007", "X", "", "Y", "", "", "", "06:00 - 14:00", "", "", ""]], { dryRun: false, createMissing: false });
  assert.ok(onlyUpdate.lines[0].issues.includes("no existe en Talento Humano"));
  // Agregar a mano
  await assert.rejects(addPerson(cTh, th, { name: "Otra", documentNumber: "50.05", position: "x", area: "", site: "", managerId: null, shiftStart: "", shiftEnd: "", workDays: [1], exempt: false }), /ya es de Nina/);
  const added = await addPerson(cTh, th, { name: "Rosa Ruiz", documentNumber: "8008", position: "Operaria", area: "Producción", site: "", managerId: eJefe.id, shiftStart: "06:00", shiftEnd: "14:00", workDays: [1, 2, 3, 4, 5], exempt: false });
  assert.equal(added.departmentId, prod.id, "el área existente se reutiliza");
  console.log("7. Excel de novedades, importación (revisión, fichas nuevas, supervisor por nombre) y alta manual: ok");

  // ── El mundo cargado por el jefe no incluye a otros ──
  const wj = await loadWorld(cJefe, mine.map((p) => p.id), "2026-11-03", "2026-11-03");
  assert.equal(wj.punches.has(R.k(beto.id, "2026-11-03")), false);
  console.log("8. aislamiento: ok");
}

main()
  .then(async () => { await cleanup(); console.log("\nAsistencia: todo ok"); })
  .catch(async (e) => { console.error(e); await cleanup().catch(() => undefined); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
