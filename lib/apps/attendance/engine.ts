/**
 * Asistencia con base de datos: quién ve a quién (jefe → su equipo; Talento Humano → todos), marcas desde el kiosco
 * (cédula + PIN), el portal (con ubicación) o a mano (con motivo), justificación del jefe y decisión de Talento
 * Humano, cobertura de turnos, cierre de quincena, turnos por persona, importación de la plantilla y Excel de
 * novedades. Las reglas (estado del día, entrada/salida, candidatos, resumen) están en rules.ts.
 */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import { audit, notify, usersWithPermission } from "@/lib/core/notify";
import type { Prisma } from "@/lib/generated/prisma/client";
import { ValidationError } from "../crm";
import { normalizeDocument, requestTimeOff, type TimeOffInput } from "../hr";
import * as R from "./rules";
import { workbook } from "./xlsx";

const fail = (field: string, msg: string): never => { throw new ValidationError({ [field]: msg }); };
/** Jornada como fecha de calendario guardada (medianoche UTC, como el resto de Talento Humano). */
export const dk = (f: string) => new Date(`${f}T00:00:00.000Z`);
const keyOf = (d: Date) => d.toISOString().slice(0, 10);
const norm = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

// ───────────── Quién es quién ─────────────

export type AttActor = {
  userId: string | null; employeeId: string | null; name: string;
  /** Ve y justifica a su equipo */ read: boolean;
  /** Talento Humano: todo */ decide: boolean;
  /** Abre el kiosco */ kiosk: boolean;
};

export async function actorOf(ctx: OrgContext): Promise<AttActor> {
  const me = await ctx.db.employee.findFirst({ where: { userId: ctx.user.id }, select: { id: true } });
  return { userId: ctx.user.id, employeeId: me?.id ?? null, name: ctx.user.name, read: ctx.can("attendance.read"), decide: ctx.can("attendance.decide"), kiosk: ctx.can("attendance.kiosk") };
}

/** El jefe ve a las personas de las que es jefe en la ficha; Talento Humano ve a todos. */
export const inScope = (a: AttActor, e: { id?: string; managerId: string | null }) => a.decide || (!!a.employeeId && e.managerId === a.employeeId && e.id !== a.employeeId);

// ───────────── Configuración (Organization.settings.attendance) ─────────────

export type Settings = R.Config & { kioskExitPinHash: string | null; sites: R.Site[] };

export function settingsFrom(raw: unknown): Settings {
  const a = ((raw ?? {}) as { attendance?: Partial<Settings> }).attendance ?? {};
  const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : d);
  const tol = Math.max(0, num(a.toleranceMin, R.DEFAULT_CONFIG.toleranceMin));
  return {
    startDate: R.isKey(a.startDate) ? a.startDate : null,
    toleranceMin: tol,
    absentAfterMin: Math.max(tol + 1, num(a.absentAfterMin, R.DEFAULT_CONFIG.absentAfterMin)),
    holidaysOff: a.holidaysOff !== false,
    kioskExitPinHash: typeof a.kioskExitPinHash === "string" ? a.kioskExitPinHash : null,
    sites: Array.isArray(a.sites) ? a.sites.filter((s) => s && Number.isFinite(s.lat) && Number.isFinite(s.lng) && s.radiusM > 0) : [],
  };
}

export async function loadSettings(ctx: ExecContext) {
  const o = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { settings: true } });
  return settingsFrom(o.settings);
}

export type SettingsInput = { startDate: string; toleranceMin: string | number; absentAfterMin: string | number; holidaysOff: boolean; exitPin?: string; sitesText?: string };

/** "Planta | 6.2442 | -75.5812 | 150" por línea */
export function parseSites(text: string): R.Site[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l, i) => {
    const [name, lat, lng, radius] = l.split("|").map((x) => x.trim());
    const s = { name: name || `Sitio ${i + 1}`, lat: Number(String(lat).replace(",", ".")), lng: Number(String(lng).replace(",", ".")), radiusM: Number(radius || 150) };
    if (!(Math.abs(s.lat) <= 90 && Math.abs(s.lng) <= 180) || !lat || !lng) fail("sitesText", `Línea ${i + 1}: escribe nombre | latitud | longitud | radio en metros`);
    if (!(s.radiusM >= 20 && s.radiusM <= 5000)) fail("sitesText", `Línea ${i + 1}: el radio va de 20 a 5.000 metros`);
    return s;
  });
}

export async function saveSettings(ctx: ExecContext, actor: AttActor, d: SettingsInput, now = new Date()) {
  if (!actor.decide) fail("id", "Solo Talento Humano cambia la configuración de Asistencia");
  const tol = Number(d.toleranceMin), lim = Number(d.absentAfterMin);
  if (!Number.isInteger(tol) || tol < 0 || tol > 60) fail("toleranceMin", "La tolerancia va de 0 a 60 minutos");
  if (!Number.isInteger(lim) || lim < 5 || lim > 480) fail("absentAfterMin", "El tiempo para volverse falta va de 5 a 480 minutos");
  if (lim <= tol) fail("absentAfterMin", "El tiempo para volverse falta debe ser mayor que la tolerancia");
  const start = d.startDate.trim() || null;
  if (start && !R.isKey(start)) fail("startDate", "Elige una fecha válida");
  const before = await loadSettings(ctx);
  if (start && start !== before.startDate && start < R.coKey(now)) fail("startDate", "Elige hoy o una fecha futura: los días anteriores no tienen marcas");
  const pin = (d.exitPin ?? "").trim();
  if (pin && !/^\d{4,8}$/.test(pin)) fail("exitPin", "El código de salida del kiosco debe tener entre 4 y 8 números");
  const sites = d.sitesText !== undefined ? parseSites(d.sitesText) : before.sites;
  const next: Settings = { startDate: start, toleranceMin: tol, absentAfterMin: lim, holidaysOff: d.holidaysOff, kioskExitPinHash: pin ? hashPin(pin) : before.kioskExitPinHash, sites };
  await prisma.$transaction(async (tx) => {
    const o = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { settings: true } });
    await tx.organization.update({ where: { id: ctx.orgId }, data: { settings: { ...((o.settings ?? {}) as Record<string, unknown>), attendance: next } as Prisma.InputJsonValue } });
  });
  await audit(ctx, "AttendanceSettingsUpdated", "organization", ctx.orgId, { startDate: start, toleranceMin: tol, absentAfterMin: lim, holidaysOff: d.holidaysOff, exitPinChanged: !!pin, sites: sites.length });
  return next;
}

// ───────────── PIN (scrypt) ─────────────

export function hashPin(pin: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64")}$${scryptSync(pin, salt, 32).toString("base64")}`;
}
export function checkPin(pin: string, stored: string | null | undefined) {
  const [alg, salt, hash] = String(stored ?? "").split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64"), got = scryptSync(pin, Buffer.from(salt, "base64"), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}
const trivialPin = (p: string) => /^(\d)\1{3}$/.test(p) || "0123456789".includes(p) || "9876543210".includes(p);
export const MAX_PIN_FAILS = 5;
export const LOCK_MIN = 15;

/** Crea o cambia el PIN del kiosco. La persona debe dar su PIN actual; Talento Humano puede asignarlo sin él. */
export async function setPin(ctx: ExecContext, employeeId: string, pin: string, by: { actor?: AttActor; current?: string }) {
  if (by.actor && !by.actor.decide) fail("pin", "Solo Talento Humano asigna PIN a otras personas");
  if (!/^\d{4}$/.test(pin)) fail("pin", "El PIN debe tener 4 números");
  if (trivialPin(pin)) fail("pin", "Ese PIN es muy fácil de adivinar (1234, 0000…). Elige otro.");
  const prof = await ctx.db.attendanceProfile.findFirst({ where: { employeeId } });
  if (!by.actor && prof?.kioskPinHash && !checkPin(by.current ?? "", prof.kioskPinHash)) fail("current", "Tu PIN actual no coincide");
  const data = { kioskPinHash: hashPin(pin), kioskPinSetAt: new Date(), kioskFails: 0, kioskLockedUntil: null };
  await ctx.db.attendanceProfile.upsert({ where: { organizationId_employeeId: { organizationId: ctx.orgId, employeeId } }, create: { organizationId: ctx.orgId, employeeId, ...data }, update: data });
  await audit(ctx, by.actor ? "AttendancePinAssigned" : "AttendancePinChanged", "employee", employeeId, {});
}
export async function clearPin(ctx: ExecContext, actor: AttActor, employeeId: string) {
  if (!actor.decide) fail("pin", "Solo Talento Humano borra el PIN de otra persona");
  await ctx.db.attendanceProfile.updateMany({ where: { employeeId }, data: { kioskPinHash: null, kioskPinSetAt: null, kioskFails: 0, kioskLockedUntil: null } });
  await audit(ctx, "AttendancePinCleared", "employee", employeeId, {});
}

// ───────────── Personas y datos del periodo ─────────────

const EMP = {
  id: true, name: true, position: true, documentNumber: true, managerId: true, userId: true, site: true, status: true, hireDate: true, terminationDate: true,
  department: { select: { name: true } }, manager: { select: { name: true } },
} as const;
type EmpRow = Prisma.EmployeeGetPayload<{ select: typeof EMP }>;
type ProfRow = { employeeId: string; shiftStart: string | null; shiftEnd: string | null; workDays: number[]; exempt: boolean; kioskPinHash: string | null };

export function toPerson(e: EmpRow, p?: ProfRow | null): R.Person {
  return {
    id: e.id, name: e.name, position: e.position ?? "", area: e.department?.name ?? "", site: e.site ?? "", documentNumber: e.documentNumber,
    managerId: e.managerId, managerName: e.manager?.name ?? "", userId: e.userId,
    shiftStart: p?.shiftStart ?? null, shiftEnd: p?.shiftEnd ?? null, workDays: p?.workDays ?? [1, 2, 3, 4, 5, 6], exempt: p?.exempt ?? false,
    active: e.status !== "TERMINATED", hasPin: !!p?.kioskPinHash,
    from: e.hireDate ? keyOf(e.hireDate) : null, until: e.status === "TERMINATED" && e.terminationDate ? keyOf(e.terminationDate) : null,
  };
}

/**
 * Personas que ve el actor. `all`: todas (para buscar reemplazos). `since`: incluye a quien se retiró desde esa
 * jornada (para resúmenes de periodos pasados). `inactive`: también las retiradas.
 */
export async function people(ctx: ExecContext, actor: AttActor, opts: { all?: boolean; since?: string; inactive?: boolean } = {}): Promise<R.Person[]> {
  const where: Prisma.EmployeeWhereInput = {
    ...(opts.inactive ? {} : opts.since ? { OR: [{ status: { not: "TERMINATED" } }, { terminationDate: { gte: dk(opts.since) } }] } : { status: { not: "TERMINATED" } }),
    ...(actor.decide || opts.all ? {} : { managerId: actor.employeeId ?? "__sin_ficha__", id: { not: actor.employeeId ?? "" } }),
  };
  const rows = await ctx.db.employee.findMany({ where, select: EMP, orderBy: { name: "asc" } });
  const profs = await ctx.db.attendanceProfile.findMany({ where: { employeeId: { in: rows.map((r) => r.id) } } });
  const by = new Map(profs.map((p) => [p.employeeId, p]));
  return rows.map((e) => toPerson(e, by.get(e.id)));
}

export async function person(ctx: ExecContext, employeeId: string) {
  const e = await ctx.db.employee.findFirst({ where: { id: employeeId }, select: EMP });
  if (!e) return null;
  return toPerson(e, await ctx.db.attendanceProfile.findFirst({ where: { employeeId } }));
}

/** La persona, si el actor puede verla. */
async function scoped(ctx: ExecContext, actor: AttActor, employeeId: string) {
  const p = await person(ctx, employeeId);
  if (!p || !inScope(actor, { id: p.id, managerId: p.managerId })) fail("employeeId", "Esta persona no es de tu equipo: solo su jefe o Talento Humano pueden gestionarla");
  return p!;
}

type RecordRow = { employeeId: string; date: Date; status: string; checkIn: string | null; checkOut: string | null; checkInAt: Date | null; checkOutAt: Date | null; source: string; checkInGeo: unknown; checkOutGeo: unknown; editReason: string | null };
/** Las marcas viejas (solo "HH:MM") también cuentan. */
export function punchOf(r: RecordRow): R.Punch {
  const f = keyOf(r.date);
  const legacyIn = r.status !== "ABSENT" && r.checkIn && R.HHMM.test(r.checkIn) ? R.atClock(f, r.checkIn) : null;
  const inAt = r.checkInAt ?? legacyIn;
  const outAt = r.checkOutAt ?? (inAt && r.checkOut && R.HHMM.test(r.checkOut) ? R.atClock(f, r.checkOut, r.checkIn && r.checkOut <= r.checkIn ? 1 : 0) : null);
  return { in: inAt, out: outAt, source: r.source, inGeo: (r.checkInGeo ?? null) as R.Geo, outGeo: (r.checkOutGeo ?? null) as R.Geo, editReason: r.editReason };
}

/** Marcas, justificaciones, ausencias aprobadas y reemplazos de [a-1, b+1] (para turnos de noche y cobertura). */
export async function loadWorld(ctx: ExecContext, ids: string[], a: string, b: string, cfg?: R.Config): Promise<R.World> {
  const from = dk(R.addDays(a, -1)), to = dk(R.addDays(b, 1));
  const [settings, recs, cases, leaves, covers] = await Promise.all([
    cfg ? Promise.resolve(cfg) : loadSettings(ctx),
    ctx.db.attendanceRecord.findMany({ where: { employeeId: { in: ids }, date: { gte: from, lte: to } } }),
    ctx.db.attendanceCase.findMany({ where: { employeeId: { in: ids }, date: { gte: from, lte: to } } }),
    ctx.db.timeOffRequest.findMany({ where: { employeeId: { in: ids }, status: "APPROVED", startDate: { lte: to }, endDate: { gte: from } }, select: { id: true, employeeId: true, type: true, subType: true, isPaid: true, startDate: true, endDate: true } }),
    ctx.db.shiftCoverage.findMany({ where: { date: { gte: from, lte: to } } }),
  ]);
  const w = R.emptyWorld({ startDate: settings.startDate, toleranceMin: settings.toleranceMin, absentAfterMin: settings.absentAfterMin, holidaysOff: settings.holidaysOff });
  for (const r of recs) w.punches.set(R.k(r.employeeId, keyOf(r.date)), punchOf(r));
  for (const c of cases) w.cases.set(R.k(c.employeeId, keyOf(c.date)), c);
  for (const l of leaves) {
    const list = w.leaves.get(l.employeeId) ?? [];
    list.push({ id: l.id, employeeId: l.employeeId, type: l.type, subType: l.subType, isPaid: l.isPaid, start: keyOf(l.startDate), end: keyOf(l.endDate) });
    w.leaves.set(l.employeeId, list);
  }
  for (const c of covers) w.covers.set(R.k(c.absentEmployeeId, keyOf(c.date)), { replacementId: c.replacementId, assignedById: c.assignedById });
  return w;
}

export async function statusOf(ctx: ExecContext, p: R.Person, f: string, now: Date | number = Date.now()) {
  const w = await loadWorld(ctx, [p.id], f, f);
  return { w, s: R.dayStatus(w, p, f, now) };
}

// ───────────── Cierre por quincena ─────────────

export async function closeRow(ctx: ExecContext, periodId: string) {
  return ctx.db.attendanceClose.findFirst({ where: { period: periodId } });
}
export async function assertOpen(ctx: ExecContext, f: string) {
  const p = R.periodOf(f);
  if ((await closeRow(ctx, p.id))?.closed) fail("date", `La quincena del ${R.periodLabel(p)} está cerrada. Reábrela en Nómina para hacer cambios.`);
}

export async function closePeriod(ctx: ExecContext, actor: AttActor, periodId: string, now = new Date()) {
  if (!actor.decide) fail("period", "Solo Talento Humano cierra la quincena");
  const p = R.periodById(periodId) ?? fail("period", "Quincena inválida");
  if (p.b >= R.coKey(now)) fail("period", "La quincena todavía no termina");
  const all = await people(ctx, actor, { since: p.a });
  const w = await loadWorld(ctx, all.map((x) => x.id), p.a, p.b);
  const pending = R.summarize(w, all, p.a, p.b, now).reduce((n, r) => n + r.pending, 0);
  if (pending) fail("period", `Hay ${pending} ${pending === 1 ? "caso sin decidir" : "casos sin decidir"}. Resuélvelos en Justificar antes de cerrar para que nómina reciba la información completa.`);
  const data = { closed: true, closedById: actor.userId, closedAt: now };
  await ctx.db.attendanceClose.upsert({ where: { organizationId_period: { organizationId: ctx.orgId, period: p.id } }, create: { organizationId: ctx.orgId, period: p.id, ...data }, update: data });
  await audit(ctx, "AttendancePeriodClosed", "attendance_period", p.id, { period: p.id });
}

export async function reopenPeriod(ctx: ExecContext, actor: AttActor, periodId: string, reason: string) {
  if (!actor.decide) fail("period", "Solo Talento Humano reabre la quincena");
  if (!reason.trim()) fail("reason", "Escribe por qué se reabre la quincena");
  const r = await ctx.db.attendanceClose.updateMany({ where: { period: periodId, closed: true }, data: { closed: false, reopenedById: actor.userId, reopenedAt: new Date(), reopenReason: reason.trim() } });
  if (!r.count) fail("period", "Esa quincena no está cerrada");
  await audit(ctx, "AttendancePeriodReopened", "attendance_period", periodId, { reason: reason.trim() });
}

// ───────────── Marcas ─────────────

export type PunchResult =
  | { kind: "already"; at: Date }
  | { kind: "done"; at: Date }
  | { kind: "punch"; f: string; q: "in" | "out"; at: Date; lateMin: number; earlyMin: number };

function liveOrFail(cfg: R.Config, now: Date) {
  if (!cfg.startDate) fail("date", "La marcación todavía no tiene fecha de inicio. Talento Humano la elige en Asistencia → Configuración.");
  if (cfg.startDate! > R.coKey(now)) fail("date", `La marcación empieza el ${R.longDay(cfg.startDate!).toLowerCase()}.`);
}

/** Registra la entrada o la salida que toque ahora. Un doble toque (menos de 2 minutos) no marca dos veces. */
export async function recordPunch(ctx: ExecContext, p: R.Person, now: Date, source: "KIOSK" | "PORTAL", geo: R.Geo = null): Promise<PunchResult> {
  const hoy = R.coKey(now);
  const w = await loadWorld(ctx, [p.id], R.addDays(hoy, -1), hoy);
  liveOrFail(w.cfg, now);
  const n = R.nextPunch(w, p, now);
  if (n.kind !== "punch") return n;
  const date = dk(n.f), hh = R.coClock(now);
  const geoData = geo ? (geo as Prisma.InputJsonValue) : undefined;
  if (n.q === "in") {
    const late = R.punchDelta(w.cfg, p, n.f, "in", now);
    const data = { checkInAt: now, checkIn: hh, checkOut: null, checkOutAt: null, status: late ? "LATE" : "PRESENT", source, checkInGeo: geoData, shiftStart: p.shiftStart, shiftEnd: p.shiftEnd, lateMin: late };
    // Una fila sin entrada (falta ya decidida) se completa; dos toques simultáneos: el segundo no crea otra
    const upd = await ctx.db.attendanceRecord.updateMany({ where: { employeeId: p.id, date, checkInAt: null, OR: [{ checkIn: null }, { status: "ABSENT" }] }, data });
    if (!upd.count) {
      try { await ctx.db.attendanceRecord.create({ data: { organizationId: ctx.orgId, employeeId: p.id, date, ...data } }); }
      catch (e) { if ((e as { code?: string }).code === "P2002") return { kind: "already", at: now }; throw e; }
    }
    return { kind: "punch", f: n.f, q: "in", at: now, lateMin: late, earlyMin: 0 };
  }
  const early = R.punchDelta(w.cfg, p, n.f, "out", now);
  const upd = await ctx.db.attendanceRecord.updateMany({ where: { employeeId: p.id, date, checkOutAt: null }, data: { checkOutAt: now, checkOut: hh, earlyMin: early, checkOutGeo: geoData } });
  if (!upd.count) return { kind: "already", at: now };
  return { kind: "punch", f: n.f, q: "out", at: now, lateMin: 0, earlyMin: early };
}

/** Busca a la persona por su documento entre las activas. */
async function byDocument(ctx: ExecContext, doc: string) {
  const d = normalizeDocument(doc);
  if (d.length < 3) return null;
  const rows = await ctx.db.employee.findMany({ where: { status: { not: "TERMINATED" }, documentNumber: { not: null } }, select: { id: true, documentNumber: true } });
  const hit = rows.filter((r) => normalizeDocument(r.documentNumber) === d);
  return hit.length === 1 ? hit[0].id : null;
}

export type KioskView = { employeeId: string; name: string; position: string; shift: string; next: R.Next };

/** Kiosco: identifica con cédula y PIN (con bloqueo tras varios intentos) y dice qué marcaría. */
export async function kioskIdentify(ctx: ExecContext, actor: AttActor, doc: string, pin: string, now = new Date()): Promise<KioskView> {
  if (!actor.kiosk && !actor.decide) fail("kiosk", "Este usuario no puede abrir el kiosco de marcación");
  const id = await byDocument(ctx, doc);
  if (!id) fail("doc", "No encontramos ese número. Revísalo; si está bien, avisa a Talento Humano.");
  const prof = await ctx.db.attendanceProfile.findFirst({ where: { employeeId: id! } });
  if (!prof?.kioskPinHash) fail("pin", "Aún no tienes PIN. Créalo en el portal (Mi asistencia) o pídelo a Talento Humano.");
  if (prof!.kioskLockedUntil && prof!.kioskLockedUntil > now) {
    fail("pin", `Demasiados intentos con PIN equivocado. Intenta de nuevo en ${Math.ceil((+prof!.kioskLockedUntil - +now) / 60_000)} min o pide ayuda a Talento Humano.`);
  }
  if (!checkPin(pin, prof!.kioskPinHash)) {
    const r = await ctx.db.attendanceProfile.update({ where: { id: prof!.id }, data: { kioskFails: { increment: 1 } } });
    if (r.kioskFails >= MAX_PIN_FAILS) {
      await ctx.db.attendanceProfile.update({ where: { id: prof!.id }, data: { kioskFails: 0, kioskLockedUntil: new Date(+now + LOCK_MIN * 60_000) } });
      await audit(ctx, "AttendancePinLocked", "employee", id!, {});
      fail("pin", `PIN equivocado ${MAX_PIN_FAILS} veces: se bloqueó por ${LOCK_MIN} minutos.`);
    }
    fail("pin", `PIN incorrecto. Te quedan ${MAX_PIN_FAILS - r.kioskFails} ${MAX_PIN_FAILS - r.kioskFails === 1 ? "intento" : "intentos"}.`);
  }
  if (prof!.kioskFails || prof!.kioskLockedUntil) await ctx.db.attendanceProfile.update({ where: { id: prof!.id }, data: { kioskFails: 0, kioskLockedUntil: null } });
  const p = (await person(ctx, id!))!;
  const w = await loadWorld(ctx, [p.id], R.addDays(R.coKey(now), -1), R.coKey(now));
  liveOrFail(w.cfg, now);
  return { employeeId: p.id, name: p.name, position: p.position, shift: R.shiftText(p.shiftStart, p.shiftEnd), next: R.nextPunch(w, p, now) };
}

export async function kioskPunch(ctx: ExecContext, actor: AttActor, doc: string, pin: string, now = new Date()) {
  const v = await kioskIdentify(ctx, actor, doc, pin, now);
  const p = (await person(ctx, v.employeeId))!;
  return { view: v, result: await recordPunch(ctx, p, now, "KIOSK") };
}

/** Portal: la persona marca desde su celular; si hay sitios configurados se revisa la distancia. */
export async function portalPunch(ctx: ExecContext, employeeId: string, g: { lat: number; lng: number; acc?: number | null } | null, now = new Date()) {
  const p = await person(ctx, employeeId);
  if (!p || !p.active) fail("employee", "Tu ficha de colaborador no está activa");
  const settings = await loadSettings(ctx);
  const valid = g && Number.isFinite(g.lat) && Number.isFinite(g.lng) && Math.abs(g.lat) <= 90 && Math.abs(g.lng) <= 180;
  const geo = valid ? R.locate(settings.sites, { lat: g!.lat, lng: g!.lng, acc: g!.acc && g!.acc > 0 ? Math.round(g!.acc) : null }) : null;
  return { result: await recordPunch(ctx, p!, now, "PORTAL", geo), geo };
}

/** Talento Humano registra o corrige la marcación de un día (motivo obligatorio). Sin horas, la borra. */
export async function manualPunch(ctx: ExecContext, actor: AttActor, d: { employeeId: string; date: string; checkIn: string; checkOut: string; reason: string }, now = new Date()) {
  if (!actor.decide) fail("id", "Solo Talento Humano corrige marcaciones");
  if (!R.isKey(d.date)) fail("date", "Fecha inválida");
  if (!d.reason.trim()) fail("reason", "Escribe la razón del cambio");
  const p = await scoped(ctx, actor, d.employeeId);
  await assertOpen(ctx, d.date);
  if (d.checkIn && !R.HHMM.test(d.checkIn)) fail("checkIn", "Hora de entrada inválida");
  if (d.checkOut && !R.HHMM.test(d.checkOut)) fail("checkOut", "Hora de salida inválida");
  if (d.checkOut && !d.checkIn) fail("checkIn", "Escribe también la entrada");
  const date = dk(d.date);
  if (!d.checkIn) {
    await ctx.db.attendanceRecord.deleteMany({ where: { employeeId: p.id, date } });
  } else {
    const i = R.atClock(d.date, d.checkIn), o = d.checkOut ? R.atClock(d.date, d.checkOut, d.checkOut <= d.checkIn ? 1 : 0) : null;
    if (i > now || (o && o > now)) fail("checkIn", "Esa hora todavía no ha llegado");
    const settings = await loadSettings(ctx);
    const late = R.punchDelta(settings, p, d.date, "in", i), early = o ? R.punchDelta(settings, p, d.date, "out", o) : 0;
    const data = {
      checkInAt: i, checkOutAt: o, checkIn: d.checkIn, checkOut: d.checkOut || null, status: late ? "LATE" : "PRESENT", source: "MANUAL",
      shiftStart: p.shiftStart, shiftEnd: p.shiftEnd, lateMin: late, earlyMin: early, editReason: d.reason.trim(), editedById: actor.userId,
    };
    await ctx.db.attendanceRecord.upsert({ where: { employeeId_date: { employeeId: p.id, date } }, create: { organizationId: ctx.orgId, employeeId: p.id, date, ...data }, update: data });
  }
  await audit(ctx, "AttendancePunchEdited", "employee", p.id, { date: d.date, checkIn: d.checkIn || null, checkOut: d.checkOut || null, reason: d.reason.trim() });
}

// ───────────── Justificación y decisión ─────────────

export async function reportCase(ctx: ExecContext, actor: AttActor, d: { employeeId: string; date: string; motive: string; note: string; hasSupport: boolean; fileId?: string | null }, now = new Date()) {
  if (!actor.read && !actor.decide) fail("id", "No tienes acceso a Asistencia");
  if (!R.isKey(d.date)) fail("date", "Fecha inválida");
  const p = await scoped(ctx, actor, d.employeeId);
  await assertOpen(ctx, d.date);
  const { s } = await statusOf(ctx, p, d.date, now);
  if (s.k === "just" || s.k === "injust") fail("date", "Talento Humano ya decidió este caso");
  if (!["falta", "rev", "retraso"].includes(s.k)) fail("date", "Este día no tiene una falta por justificar");
  if (!R.MOTIVES.includes(d.motive)) fail("motive", "Elige el motivo");
  if (d.motive === "Otro" && !d.note.trim()) fail("note", "Explica el motivo en la observación");
  const data = { motive: d.motive, note: d.note.trim().slice(0, 1000), hasSupport: d.hasSupport || !!d.fileId, ...(d.fileId ? { fileId: d.fileId } : {}), reportedById: actor.userId, reportedAt: now, kind: s.k === "retraso" ? "RETRASO" : "FALTA" };
  const c = await ctx.db.attendanceCase.upsert({ where: { organizationId_employeeId_date: { organizationId: ctx.orgId, employeeId: p.id, date: dk(d.date) } }, create: { organizationId: ctx.orgId, employeeId: p.id, date: dk(d.date), ...data }, update: data });
  if (d.fileId) await ctx.db.fileObject.updateMany({ where: { id: d.fileId }, data: { entityType: "hr_attendance", entityId: c.id } });
  const hr = (await usersWithPermission(ctx, "attendance.decide")).filter((u) => u !== actor.userId);
  await notify(ctx, hr, { title: `Falta por decidir: ${p.name}`, body: `${R.longDay(d.date)} · ${d.motive}`, link: `/asistencia/justificar?tab=decidir&p=${p.id}&pd=${d.date}` });
  await audit(ctx, "AttendanceCaseReported", "employee", p.id, { date: d.date, motive: d.motive });
  return c;
}

export async function decideCase(ctx: ExecContext, actor: AttActor, d: { employeeId: string; date: string; decision: string; note: string }, now = new Date()) {
  if (!actor.decide) fail("decision", "Solo Talento Humano decide las faltas");
  if (!R.isKey(d.date)) fail("date", "Fecha inválida");
  if (!R.DECISIONS[d.decision]) fail("decision", "Elige una decisión");
  const p = await scoped(ctx, actor, d.employeeId);
  await assertOpen(ctx, d.date);
  const { s } = await statusOf(ctx, p, d.date, now);
  if (!["falta", "rev", "just", "injust"].includes(s.k)) fail("date", "Este día no tiene una falta para decidir");
  if (d.decision === "RETURNED" && !s.case?.motive) fail("decision", "Solo se devuelve un caso que ya tiene motivo del jefe");
  if (d.decision === "RETURNED" && !d.note.trim()) fail("note", "Escribe qué debe corregir el jefe");
  // Nadie decide su propia falta mientras haya otra persona de Talento Humano
  if (p.userId && p.userId === actor.userId && (await usersWithPermission(ctx, "attendance.decide")).some((u) => u !== actor.userId)) fail("decision", "No puedes decidir tu propia falta: debe hacerlo otra persona de Talento Humano");
  const data = { decision: d.decision, decisionNote: d.note.trim().slice(0, 1000), decidedById: actor.userId, decidedAt: now };
  await ctx.db.attendanceCase.upsert({ where: { organizationId_employeeId_date: { organizationId: ctx.orgId, employeeId: p.id, date: dk(d.date) } }, create: { organizationId: ctx.orgId, employeeId: p.id, date: dk(d.date), ...data }, update: data });
  // El informe de Talento Humano cuenta la falta como ausencia
  if (d.decision !== "RETURNED") {
    await ctx.db.attendanceRecord.createMany({ data: [{ organizationId: ctx.orgId, employeeId: p.id, date: dk(d.date), status: "ABSENT", source: "MANUAL", note: R.DECISIONS[d.decision] }], skipDuplicates: true });
  } else if (s.case?.reportedById && s.case.reportedById !== actor.userId) {
    await notify(ctx, [s.case.reportedById], { title: `Talento Humano devolvió la falta de ${p.name}`, body: d.note.trim(), link: `/asistencia/justificar?p=${p.id}&pd=${d.date}` });
  }
  await audit(ctx, "AttendanceCaseDecided", "employee", p.id, { date: d.date, decision: d.decision, note: d.note.trim() });
}

// ───────────── Cobertura ─────────────

export async function candidatesFor(ctx: ExecContext, actor: AttActor, absentId: string, f: string, now: Date | number = Date.now()) {
  const e = await scoped(ctx, actor, absentId);
  const all = await people(ctx, actor, { all: true });
  const w = await loadWorld(ctx, all.map((x) => x.id), f, f);
  return { e, w, s: R.dayStatus(w, e, f, now), list: R.coverCandidates(w, all, e, f, now), all };
}

export async function assignCover(ctx: ExecContext, actor: AttActor, d: { absentId: string; date: string; replacementId: string }, now = new Date()) {
  if (!R.isKey(d.date)) fail("date", "Fecha inválida");
  await assertOpen(ctx, d.date);
  const { e, s, list } = await candidatesFor(ctx, actor, d.absentId, d.date, now);
  if (![...R.ABSENT, "prog", "retraso"].includes(s.k)) fail("date", "Esta persona no tiene una ausencia que cubrir ese día");
  const c = list.find((x) => x.p.id === d.replacementId);
  if (!c) fail("replacementId", "Esa persona no está disponible para cubrir este turno");
  const data = { replacementId: d.replacementId, assignedById: actor.userId };
  await ctx.db.shiftCoverage.upsert({ where: { organizationId_absentEmployeeId_date: { organizationId: ctx.orgId, absentEmployeeId: e.id, date: dk(d.date) } }, create: { organizationId: ctx.orgId, absentEmployeeId: e.id, date: dk(d.date), ...data }, update: data });
  await audit(ctx, "AttendanceCoverAssigned", "employee", e.id, { date: d.date, replacement: c!.p.name, restMin: c!.gap });
  return c!;
}

export async function removeCover(ctx: ExecContext, actor: AttActor, d: { absentId: string; date: string }) {
  await scoped(ctx, actor, d.absentId);
  await assertOpen(ctx, d.date);
  await ctx.db.shiftCoverage.deleteMany({ where: { absentEmployeeId: d.absentId, date: dk(d.date) } });
  await audit(ctx, "AttendanceCoverRemoved", "employee", d.absentId, { date: d.date });
}

// ───────────── Permisos (sobre las ausencias de Talento Humano) ─────────────

/** El jefe o Talento Humano registran una ausencia de alguien de su equipo; se aprueba como cualquier otra. */
export async function requestLeave(ctx: ExecContext, actor: AttActor, employeeId: string, d: TimeOffInput, now = new Date()) {
  const p = await scoped(ctx, actor, employeeId);
  const today = R.coKey(now), checked = new Set<string>();
  // Días ya pasados de una quincena cerrada no se tocan
  for (let f = keyOf(d.startDate); f <= keyOf(d.endDate) && f <= today; f = R.addDays(f, 1)) {
    const id = R.periodOf(f).id;
    if (!checked.has(id)) { checked.add(id); await assertOpen(ctx, f); }
  }
  const t = await requestTimeOff(ctx, p.id, d, { byHr: true });
  return { request: t, overlaps: await areaOverlaps(ctx, t.id) };
}

/** Otras ausencias aprobadas o pendientes de la misma área en las mismas fechas (aviso, no bloquea). */
export async function areaOverlaps(ctx: ExecContext, timeOffId: string) {
  const t = await ctx.db.timeOffRequest.findFirst({ where: { id: timeOffId }, select: { employeeId: true, startDate: true, endDate: true, employee: { select: { departmentId: true } } } });
  if (!t?.employee.departmentId) return [];
  const rows = await ctx.db.timeOffRequest.findMany({
    where: { id: { not: timeOffId }, employeeId: { not: t.employeeId }, status: { in: ["APPROVED", "PENDING"] }, startDate: { lte: t.endDate }, endDate: { gte: t.startDate }, employee: { departmentId: t.employee.departmentId }, OR: [{ subType: null }, { subType: { not: "HORAS" } }] },
    select: { employee: { select: { name: true } }, status: true },
  });
  return [...new Set(rows.map((r) => r.employee.name))];
}

// ───────────── Turnos y personas ─────────────

export type ProfileInput = { shiftStart: string; shiftEnd: string; workDays: number[]; exempt: boolean; managerId?: string | null };

async function checkManager(ctx: ExecContext, employeeId: string | null, managerId: string) {
  if (managerId === employeeId) fail("managerId", "Una persona no puede ser su propio jefe");
  const m = await ctx.db.employee.findFirst({ where: { id: managerId }, select: { managerId: true } });
  if (!m) fail("managerId", "Jefe no encontrado");
  let cur = m!.managerId;
  for (let i = 0; cur && i < 50; i++) {
    if (cur === employeeId) fail("managerId", "Ese jefe depende de esta persona (ciclo en el organigrama)");
    cur = (await ctx.db.employee.findFirst({ where: { id: cur }, select: { managerId: true } }))?.managerId ?? null;
  }
}

function checkShift(d: { shiftStart: string; shiftEnd: string; workDays: number[] }) {
  if (!!d.shiftStart !== !!d.shiftEnd) fail("shiftEnd", "Completa la entrada y la salida del turno");
  if (d.shiftStart && (!R.HHMM.test(d.shiftStart) || !R.HHMM.test(d.shiftEnd))) fail("shiftStart", "Hora de turno inválida");
  if (d.shiftStart && d.shiftStart === d.shiftEnd) fail("shiftEnd", "La salida no puede ser igual a la entrada");
  const T = R.shiftOf(d.shiftStart, d.shiftEnd);
  if (T && T[1] - T[0] > 16 * 60) fail("shiftEnd", "Un turno no puede pasar de 16 horas");
  const days = [...new Set(d.workDays)].filter((x) => Number.isInteger(x) && x >= 0 && x <= 6).sort();
  if (!days.length) fail("workDays", "Elige al menos un día de trabajo");
  return days;
}

export async function saveProfile(ctx: ExecContext, actor: AttActor, employeeId: string, d: ProfileInput) {
  if (!actor.decide) fail("id", "Solo Talento Humano cambia turnos");
  const e = await ctx.db.employee.findFirst({ where: { id: employeeId }, select: { id: true, managerId: true } });
  if (!e) fail("employeeId", "Persona no encontrada");
  const workDays = checkShift(d);
  if (d.managerId) await checkManager(ctx, employeeId, d.managerId);
  const data = { shiftStart: d.shiftStart || null, shiftEnd: d.shiftEnd || null, workDays, exempt: d.exempt };
  await ctx.db.attendanceProfile.upsert({ where: { organizationId_employeeId: { organizationId: ctx.orgId, employeeId } }, create: { organizationId: ctx.orgId, employeeId, ...data }, update: data });
  if (d.managerId !== undefined && d.managerId !== e!.managerId) await ctx.db.employee.update({ where: { id: employeeId }, data: { managerId: d.managerId || null } });
  await audit(ctx, "AttendanceProfileSaved", "employee", employeeId, { ...data, managerId: d.managerId });
}

async function departmentId(ctx: ExecContext, name: string, create: boolean, created: Set<string>) {
  const n = name.trim();
  if (!n) return null;
  const all = await ctx.db.orgUnit.findMany({ where: { kind: "DEPARTMENT" }, select: { id: true, name: true } });
  const hit = all.find((u) => norm(u.name) === norm(n));
  if (hit) return hit.id;
  if (!create) { created.add(n); return null; }
  created.add(n);
  return (await ctx.db.orgUnit.create({ data: { organizationId: ctx.orgId, kind: "DEPARTMENT", name: n } })).id;
}

export type PersonInput = { name: string; documentNumber: string; position: string; area: string; site: string; managerId: string | null } & ProfileInput;

/** Ficha básica (nombre, documento, cargo, área y turno). Lo demás (ingreso, salario…) se completa en Talento Humano. */
export async function addPerson(ctx: ExecContext, actor: AttActor, d: PersonInput) {
  if (!actor.decide) fail("id", "Solo Talento Humano agrega personas");
  const name = d.name.replace(/\s+/g, " ").trim(), doc = normalizeDocument(d.documentNumber);
  if (!name) fail("name", "Escribe el nombre completo");
  if (doc.length < 3) fail("documentNumber", "Escribe el número de documento");
  if (!d.position.trim()) fail("position", "Escribe el cargo");
  const workDays = checkShift(d);
  const dup = (await ctx.db.employee.findMany({ where: { documentNumber: { not: null } }, select: { name: true, documentNumber: true } })).find((x) => normalizeDocument(x.documentNumber) === doc);
  if (dup) fail("documentNumber", `Ese documento ya es de ${dup.name}`);
  if (d.managerId) await checkManager(ctx, null, d.managerId);
  const e = await ctx.db.employee.create({ data: { organizationId: ctx.orgId, name, documentNumber: doc, position: d.position.trim(), departmentId: await departmentId(ctx, d.area, true, new Set()), site: d.site.trim() || null, managerId: d.managerId || null } });
  await ctx.db.attendanceProfile.create({ data: { organizationId: ctx.orgId, employeeId: e.id, shiftStart: d.shiftStart || null, shiftEnd: d.shiftEnd || null, workDays, exempt: d.exempt } });
  await audit(ctx, "EmployeeCreated", "employee", e.id, { name, from: "attendance" });
  return e;
}

// ───────────── Importar la plantilla de personal ─────────────

export type ImportLine = { row: number; doc: string; name: string; action: "crear" | "actualizar" | "omitir"; issues: string[] };
export type ImportReport = { created: number; updated: number; skipped: number; lines: ImportLine[]; areasCreated: string[]; dryRun: boolean };

const CONTRACT: [RegExp, string][] = [[/obra|labor/, "WORK_OR_LABOR"], [/aprendiz/, "APPRENTICESHIP"], [/indefinid/, "INDEFINITE"], [/fijo/, "FIXED_TERM"], [/temporal/, "TEMPORARY"], [/prestacion|civil|contratista/, "CIVIL"]];

/**
 * Importa personas y turnos desde el Excel del personal (títulos: Número de Documento, Primer Apellido, Segundo
 * Apellido, Nombre, Especialidad/Cargo, Área, Contrato, Turno "06:00 - 13:00", Supervisor, Lugares de trabajo,
 * Código). Quien ya existe se actualiza por su documento; el supervisor se busca por nombre entre las fichas.
 * `dryRun`: solo revisa y devuelve el informe.
 */
export async function importRoster(ctx: ExecContext, actor: AttActor, table: string[][], opts: { dryRun: boolean; createMissing: boolean }): Promise<ImportReport> {
  if (!actor.decide) fail("file", "Solo Talento Humano importa la plantilla");
  const h = table.findIndex((r) => r.some((c) => /documento|cedula/.test(norm(c))) && r.some((c) => /^nombre/.test(norm(c))));
  if (h < 0) fail("file", 'No encontré los títulos "Número de Documento" y "Nombre" en el archivo');
  const H = table[h].map(norm), c = (x: RegExp) => H.findIndex((y) => x.test(y));
  const C = { doc: c(/documento|cedula/), a1: c(/primer apellido/), a2: c(/segundo apellido/), n: c(/^nombre/), pos: c(/especialidad|cargo/), area: c(/^area/), contract: c(/contrato/), shift: c(/turno/), boss: c(/supervisor|jefe/), site: c(/lugar|empresa|sede/), code: c(/codigo/) };
  const v = (r: string[], key: keyof typeof C) => (C[key] < 0 ? "" : String(r[C[key]] ?? "").trim());
  const emps = await ctx.db.employee.findMany({ select: { id: true, name: true, documentNumber: true, customFields: true, status: true } });
  const byDoc = new Map(emps.filter((e) => e.documentNumber).map((e) => [normalizeDocument(e.documentNumber), e]));
  const rep: ImportReport = { created: 0, updated: 0, skipped: 0, lines: [], areasCreated: [], dryRun: opts.dryRun };
  const areas = new Set<string>();
  const seen = new Set<string>();
  const pending: { line: ImportLine; id: string | null; boss: string }[] = [];
  for (const [i, r] of table.slice(h + 1).entries()) {
    if (!r.some((x) => String(x ?? "").trim())) continue;
    const doc = normalizeDocument(v(r, "doc"));
    const name = [v(r, "n"), v(r, "a1"), v(r, "a2")].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    const line: ImportLine = { row: h + i + 2, doc, name, action: "omitir", issues: [] };
    rep.lines.push(line);
    if (doc.length < 3 || !name) { line.issues.push(doc.length < 3 ? "sin número de documento" : "sin nombre"); rep.skipped++; continue; }
    if (seen.has(doc)) { line.issues.push("documento repetido en el archivo"); rep.skipped++; continue; }
    seen.add(doc);
    const shiftRaw = v(r, "shift"), shift = R.parseShiftText(shiftRaw);
    if (!shiftRaw) line.issues.push("sin turno");
    else if (!shift) line.issues.push(`turno "${shiftRaw}" con formato inválido (usa 06:00 - 13:00)`);
    const found = byDoc.get(doc);
    if (!found && !opts.createMissing) { line.issues.push("no existe en Talento Humano"); rep.skipped++; continue; }
    line.action = found ? "actualizar" : "crear";
    if (found) rep.updated++; else rep.created++;
    let id = found?.id ?? null;
    if (!opts.dryRun) {
      const dept = v(r, "area") ? await departmentId(ctx, v(r, "area"), true, areas) : undefined;
      const code = v(r, "code");
      const common = {
        ...(v(r, "pos") ? { position: v(r, "pos") } : {}), ...(dept !== undefined ? { departmentId: dept } : {}), ...(v(r, "site") ? { site: v(r, "site") } : {}),
      };
      if (found) {
        await ctx.db.employee.update({ where: { id: found.id }, data: { ...common, ...(code ? { customFields: { ...((found.customFields ?? {}) as object), codigo: code } } : {}) } });
      } else {
        const contract = CONTRACT.find(([re]) => re.test(norm(v(r, "contract"))))?.[1];
        const e = await ctx.db.employee.create({ data: { organizationId: ctx.orgId, name, documentNumber: doc, ...common, ...(contract ? { contractType: contract } : {}), ...(code ? { customFields: { codigo: code } } : {}) } });
        id = e.id;
        await audit(ctx, "EmployeeCreated", "employee", e.id, { name, from: "attendance_import" });
      }
      if (shift) {
        const data = { shiftStart: shift[0], shiftEnd: shift[1] };
        await ctx.db.attendanceProfile.upsert({ where: { organizationId_employeeId: { organizationId: ctx.orgId, employeeId: id! } }, create: { organizationId: ctx.orgId, employeeId: id!, ...data }, update: data });
      }
    } else if (v(r, "area")) await departmentId(ctx, v(r, "area"), false, areas);
    pending.push({ line, id, boss: v(r, "boss") });
  }
  // Supervisor por nombre: se asigna solo si el nombre corresponde a una única ficha
  const names = opts.dryRun
    ? [...emps.map((e) => ({ id: e.id, name: e.name })), ...pending.filter((x) => !x.id).map((x) => ({ id: `nuevo:${x.line.doc}`, name: x.line.name }))]
    : (await ctx.db.employee.findMany({ where: { status: { not: "TERMINATED" } }, select: { id: true, name: true } }));
  for (const x of pending) {
    if (!x.boss) { x.line.issues.push("sin supervisor"); continue; }
    if (norm(x.boss) === norm(x.line.name)) { x.line.issues.push("es su propio supervisor"); continue; }
    const hits = names.filter((n) => norm(n.name) === norm(x.boss));
    if (hits.length === 0) { x.line.issues.push(`supervisor "${x.boss}" no encontrado`); continue; }
    if (hits.length > 1) { x.line.issues.push(`hay ${hits.length} personas llamadas "${x.boss}": elige el jefe en la ficha`); continue; }
    if (hits[0].id === x.id) { x.line.issues.push("es su propio supervisor"); continue; }
    if (!opts.dryRun && x.id) {
      try { await checkManager(ctx, x.id, hits[0].id); await ctx.db.employee.update({ where: { id: x.id }, data: { managerId: hits[0].id } }); }
      catch (e) { x.line.issues.push(e instanceof ValidationError ? Object.values(e.errors)[0] : "no se pudo asignar el supervisor"); }
    }
  }
  rep.areasCreated = [...areas];
  if (!opts.dryRun) await audit(ctx, "AttendanceRosterImported", "organization", ctx.orgId, { created: rep.created, updated: rep.updated, skipped: rep.skipped });
  return rep;
}

// ───────────── Alertas para jefes ─────────────

/** Quién no ha marcado (falta o retraso) hoy y, en turnos de noche, ayer; agrupado por jefe. */
export function alertsOf(w: R.World, list: R.Person[], now: Date | number) {
  const hoy = R.coKey(now), out = new Map<string, { p: R.Person; f: string; s: R.DayStatus }[]>();
  if (!R.liveOn(w.cfg, hoy)) return out;
  for (const f of [R.addDays(hoy, -1), hoy]) for (const p of list) {
    const s = R.dayStatus(w, p, f, now);
    if (f !== hoy && !(s.shift && s.shift[1] > 1440)) continue;
    if ((s.k === "falta" && !s.case?.motive) || s.k === "retraso") {
      const boss = p.managerName || "Sin jefe asignado";
      out.set(boss, [...(out.get(boss) ?? []), { p, f, s }]);
    }
  }
  return out;
}

// ───────────── Excel de novedades de la quincena ─────────────

export async function payrollWorkbook(ctx: ExecContext, actor: AttActor, periodId: string, now = new Date()) {
  if (!actor.decide) fail("period", "Solo Talento Humano descarga las novedades de nómina");
  const p = R.periodById(periodId) ?? fail("period", "Quincena inválida");
  const list = await people(ctx, actor, { since: p.a });
  const w = await loadWorld(ctx, list.map((x) => x.id), p.a, p.b);
  const rows = R.summarize(w, list, p.a, p.b, now).filter(R.hasNews);
  const resumen = [
    ["Documento", "Nombre", "Empresa o sede", "Área", "Cargo", "Faltas injustificadas (días, se descuentan)", "Justificadas no remuneradas (días, se descuentan)", "Justificadas remuneradas (días)",
      "Vacaciones (días)", "Incapacidad (días)", "Permisos y licencias remunerados (días)", "Permisos y licencias no remunerados (días)", "Llegadas tarde", "Minutos tarde", "Salidas antes", "Minutos antes", "Salidas sin marcar", "Casos sin decidir"],
    ...rows.map((r) => [r.p.documentNumber ?? "", r.p.name, r.p.site, r.p.area, r.p.position, r.unjustified, r.justUnpaid, r.justPaid, r.vacation, r.incapacity, r.paidLeave, r.unpaidLeave, r.lateCount, r.lateMin, r.earlyCount, r.earlyMin, r.noExit, r.pending]),
  ];
  const detalle: (string | number)[][] = [["Fecha", "Documento", "Nombre", "Turno", "Estado", "Se paga", "Motivo", "Observación", "Entrada", "Salida", "Minutos tarde", "Minutos antes", "Decisión"]];
  const today = R.coKey(now);
  for (const r of rows) for (let f = p.a; f <= p.b && f <= today; f = R.addDays(f, 1)) {
    const s = R.dayStatus(w, r.p, f, now);
    if (![...R.ABSENT, "prog", "sinsalida"].includes(s.k) && !s.lateMin && !s.earlyMin) continue;
    detalle.push([f, r.p.documentNumber ?? "", r.p.name, r.p.shiftStart ? `${r.p.shiftStart} - ${r.p.shiftEnd}` : "", R.statusLabel(s),
      s.k === "just" ? (s.case?.decision === "JUST_PAID" ? "Sí" : "No") : s.k === "injust" ? "No" : "",
      s.case?.motive ?? "", s.case?.note ?? "", s.punch?.in ? R.coClock(s.punch.in) : "", s.punch?.out ? R.coClock(s.punch.out) : "", s.lateMin || "", s.earlyMin || "",
      s.case?.decision ? `${R.DECISIONS[s.case.decision]}${s.case.decisionNote ? `: ${s.case.decisionNote}` : ""}` : ""]);
  }
  return {
    name: `Novedades de nomina ${p.a} a ${p.b}.xlsx`,
    data: workbook([
      { name: "Resumen", rows: resumen, widths: [14, 34, 18, 18, 22, ...Array(13).fill(16)] },
      { name: "Detalle", rows: detalle, widths: [12, 14, 34, 14, 22, 9, 22, 30, 9, 9, 12, 12, 30] },
    ]),
  };
}
