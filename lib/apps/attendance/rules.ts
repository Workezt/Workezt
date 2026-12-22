/**
 * Asistencia: reglas puras (sin base de datos). Estado de cada persona en cada jornada, qué debe marcar ahora
 * (entrada o salida, también en turnos que pasan la medianoche), candidatos para cubrir un turno, resumen de la
 * quincena para nómina e indicadores. Las jornadas son fechas "YYYY-MM-DD" en hora de Colombia (UTC-5, sin
 * horario de verano) y los minutos se cuentan desde las 00:00 de la jornada.
 */
import { colombianHolidays } from "@/lib/core/workdays";

// ───────────── Fechas y horas en Colombia ─────────────

const MIN = 60_000;
const DAY = 86_400_000;
export const pad = (n: number) => String(n).padStart(2, "0");
/** 00:00 de la jornada en Colombia, como instante. */
export const dayStart = (f: string) => new Date(`${f}T05:00:00.000Z`);
/** Minutos transcurridos desde las 00:00 de la jornada `f` (negativo antes de empezar). */
export const minOf = (f: string, t: Date | number) => Math.floor((+t - +dayStart(f)) / MIN);
/** Jornada (día en Colombia) de un instante. */
export const coKey = (t: Date | number = Date.now()) => new Date(+t - 5 * 3600_000).toISOString().slice(0, 10);
export const addDays = (f: string, n: number) => new Date(Date.parse(`${f}T12:00:00.000Z`) + n * DAY).toISOString().slice(0, 10);
/** 0 = domingo … 6 = sábado */
export const weekday = (f: string) => new Date(`${f}T12:00:00.000Z`).getUTCDay();
/** Hora de reloj "HH:MM" en Colombia. */
export const coClock = (t: Date | number) => new Date(+t - 5 * 3600_000).toISOString().slice(11, 16);
/** Instante de la hora "HH:MM" de la jornada `f` (más `plusDays` días). */
export const atClock = (f: string, hhmm: string, plusDays = 0) => {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(+dayStart(f) + plusDays * DAY + (h * 60 + m) * MIN);
};
export const isHoliday = (f: string) => colombianHolidays(Number(f.slice(0, 4))).has(f);
export const isKey = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Turno en minutos [inicio, fin]; si la salida es igual o anterior a la entrada, pasa la medianoche. */
export function shiftOf(start: string | null | undefined, end: string | null | undefined): [number, number] | null {
  if (!start || !end || !HHMM.test(start) || !HHMM.test(end)) return null;
  const a = Number(start.slice(0, 2)) * 60 + Number(start.slice(3));
  let b = Number(end.slice(0, 2)) * 60 + Number(end.slice(3));
  if (b <= a) b += 1440;
  return [a, b];
}
/** "06:00 - 13:00" o "6:00-13:00" → ["06:00", "13:00"] */
export function parseShiftText(t: unknown): [string, string] | null {
  const m = /^(\d{1,2}):(\d\d)\s*[-–a]\s*(\d{1,2}):(\d\d)$/.exec(String(t ?? "").trim());
  if (!m) return null;
  const s = `${pad(+m[1])}:${m[2]}`, e = `${pad(+m[3])}:${m[4]}`;
  return HHMM.test(s) && HHMM.test(e) && s !== e ? [s, e] : null;
}

/** 7:00 a. m. */
export const h12 = (mins: number) => {
  const h = Math.floor(mins / 60) % 24, m = ((mins % 60) + 60) % 60;
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? "a. m." : "p. m."}`;
};
export const clock12 = (t: Date | number) => { const c = coClock(t); return h12(Number(c.slice(0, 2)) * 60 + Number(c.slice(3))); };
export const shiftText = (start: string | null | undefined, end: string | null | undefined) => {
  const T = shiftOf(start, end);
  return T ? `${h12(T[0]).replace(":00", "")} – ${h12(T[1]).replace(":00", "")}` : "Sin turno";
};
export const duration = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`);
export const DAY_LETTERS = ["D", "L", "M", "X", "J", "V", "S"];
export const DAY_NAMES = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
export const longDay = (f: string) => {
  const s = new Date(`${f}T12:00:00.000Z`).toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  return s.charAt(0).toUpperCase() + s.slice(1);
};
export const shortDay = (f: string) => new Date(`${f}T12:00:00.000Z`).toLocaleDateString("es-CO", { day: "numeric", month: "short", timeZone: "UTC" }).replace(".", "");

// ───────────── Quincenas ─────────────

export type Period = { id: string; a: string; b: string };
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** Quincena de una jornada: "2026-12-1" = del 1 al 15, "2026-12-2" = del 16 al fin de mes. */
export function periodOf(f: string): Period {
  const ym = f.slice(0, 7), d = Number(f.slice(8));
  const [y, m] = ym.split("-").map(Number);
  return d < 16 ? { id: `${ym}-1`, a: `${ym}-01`, b: `${ym}-15` } : { id: `${ym}-2`, a: `${ym}-16`, b: `${ym}-${pad(lastDay(y, m))}` };
}
export function periodById(id: string): Period | null {
  const m = /^(\d{4})-(\d{2})-([12])$/.exec(id);
  if (!m || +m[2] < 1 || +m[2] > 12) return null;
  return periodOf(`${m[1]}-${m[2]}-${m[3] === "1" ? "01" : "16"}`);
}
export const shiftPeriod = (p: Period, n: number) => periodOf(n > 0 ? addDays(p.b, 1) : addDays(p.a, -1));
export const periodLabel = (p: Period) => {
  const month = new Date(`${p.a}T12:00:00.000Z`).toLocaleDateString("es-CO", { month: "long", year: "numeric", timeZone: "UTC" });
  return `${p.id.endsWith("-1") ? "1 al 15" : `16 al ${Number(p.b.slice(8))}`} de ${month}`;
};

// ───────────── Datos con los que se calcula ─────────────

export type Config = {
  /** Desde este día se evalúa en vivo (antes no hay control de asistencia) */
  startDate: string | null;
  /** Minutos de gracia después de la hora de entrada */
  toleranceMin: number;
  /** Desde estos minutos sin marcar, es falta (antes es retraso) */
  absentAfterMin: number;
  /** Los festivos de Colombia son descanso */
  holidaysOff: boolean;
};
export const DEFAULT_CONFIG: Config = { startDate: null, toleranceMin: 10, absentAfterMin: 30, holidaysOff: true };

export type Person = {
  id: string; name: string; position: string; area: string; site: string; documentNumber: string | null;
  managerId: string | null; managerName: string; userId: string | null;
  shiftStart: string | null; shiftEnd: string | null; workDays: number[]; exempt: boolean; active: boolean; hasPin: boolean;
  /** Ingreso y retiro ("YYYY-MM-DD"): fuera de ese rango no hay control */
  from?: string | null; until?: string | null;
};
export type Geo = { lat: number; lng: number; acc?: number | null; site?: string | null; dist?: number | null; out?: boolean } | null;
export type Punch = { in: Date | null; out: Date | null; source?: string; inGeo?: Geo; outGeo?: Geo; editReason?: string | null };
export type CaseInfo = {
  id: string; motive: string | null; note: string; hasSupport: boolean; fileId: string | null; reportedAt: Date | null; reportedById: string | null;
  decision: string | null; decisionNote: string; decidedAt: Date | null; decidedById: string | null;
};
/** Ausencia aprobada (vacaciones, permisos, licencias, incapacidad) */
export type Leave = { id: string; employeeId: string; type: string; subType: string | null; isPaid: boolean | null; start: string; end: string };
export type Cover = { replacementId: string; assignedById: string | null };

export type World = {
  cfg: Config;
  punches: Map<string, Punch>;
  cases: Map<string, CaseInfo>;
  leaves: Map<string, Leave[]>;
  covers: Map<string, Cover>;
};
export const k = (employeeId: string, f: string) => `${employeeId}|${f}`;
export const emptyWorld = (cfg: Config = DEFAULT_CONFIG): World => ({ cfg, punches: new Map(), cases: new Map(), leaves: new Map(), covers: new Map() });

// ───────────── Estado de una persona en una jornada ─────────────

export type StatusKey =
  | "falta" | "retraso" | "esperado" | "noini" | "rev" | "just" | "injust" | "prog"
  | "atiempo" | "tarde" | "salio" | "sinsalida" | "descanso" | "exento" | "sinturno" | "nodato";

/** Etiqueta, color y grupo de cada estado (los grupos son los cuadros del tablero). */
export const STATUS: Record<StatusKey, { label: string; tone: string; group: Group }> = {
  falta: { label: "Por justificar", tone: "rose", group: "falta" },
  injust: { label: "Injustificada", tone: "rose", group: "falta" },
  retraso: { label: "Retraso, sin marcar", tone: "amber", group: "retraso" },
  esperado: { label: "Por llegar", tone: "slate", group: "noini" },
  noini: { label: "Turno no iniciado", tone: "slate", group: "noini" },
  rev: { label: "En revisión", tone: "violet", group: "rev" },
  just: { label: "Justificada", tone: "emerald", group: "rev" },
  prog: { label: "Ausencia programada", tone: "blue", group: "prog" },
  atiempo: { label: "A tiempo", tone: "emerald", group: "pres" },
  tarde: { label: "Llegó tarde", tone: "amber", group: "pres" },
  salio: { label: "Turno terminado", tone: "emerald", group: "pres" },
  sinsalida: { label: "Sin marcar salida", tone: "amber", group: "pres" },
  descanso: { label: "Descansa", tone: "slate", group: "otro" },
  exento: { label: "No marca", tone: "slate", group: "otro" },
  sinturno: { label: "Sin turno asignado", tone: "amber", group: "otro" },
  nodato: { label: "Sin control", tone: "slate", group: "otro" },
};
export type Group = "falta" | "retraso" | "noini" | "pres" | "rev" | "prog" | "otro";
export const GROUPS: { key: Group; label: string; color: string }[] = [
  { key: "falta", label: "Faltas", color: "bg-rose-600" },
  { key: "retraso", label: "Retrasos sin marcar", color: "bg-amber-500" },
  { key: "noini", label: "Por llegar", color: "bg-slate-400" },
  { key: "pres", label: "Marcaron", color: "bg-emerald-600" },
  { key: "rev", label: "Con justificación", color: "bg-violet-500" },
  { key: "prog", label: "Vacaciones y permisos", color: "bg-blue-500" },
];
/** Ausencias que pasan por justificación */
export const ABSENT: StatusKey[] = ["falta", "rev", "just", "injust"];
/** Motivos que registra el jefe */
export const MOTIVES = ["Incapacidad", "Cita médica", "Calamidad doméstica", "Permiso personal", "Problema de transporte", "Cambio de turno", "Olvidó marcar", "No avisó", "Otro"];
export const DECISIONS: Record<string, string> = {
  JUST_PAID: "Justificada, se paga", JUST_UNPAID: "Justificada, no se paga", UNJUSTIFIED: "Injustificada", RETURNED: "Devuelta al jefe",
};
export const LEAVE_LABEL: Record<string, string> = { VACATION: "Vacaciones", PERMIT: "Permiso", LEAVE: "Licencia", INCAPACITY: "Incapacidad", UNPAID: "Licencia no remunerada" };

export type DayStatus = {
  k: StatusKey; shift: [number, number] | null; punch: Punch | null; case: CaseInfo | null; leave: Leave | null;
  /** Minutos tarde al llegar / minutos antes al salir (por encima de la tolerancia) */
  lateMin: number; earlyMin: number;
  /** Minutos desde la hora de entrada (retraso / falta sin marcar) */
  min?: number;
};

export const liveOn = (cfg: Config, f: string) => !!cfg.startDate && f >= cfg.startDate;
export const leaveOn = (w: World, employeeId: string, f: string) => (w.leaves.get(employeeId) ?? []).find((l) => l.subType !== "HORAS" && l.start <= f && l.end >= f) ?? null;
const worksOn = (w: World, p: Person, f: string) => p.workDays.includes(weekday(f)) && !(w.cfg.holidaysOff && isHoliday(f));

/** Estado de la persona `p` en la jornada `f` a la hora `now`. */
export function dayStatus(w: World, p: Person, f: string, now: Date | number): DayStatus {
  const c = w.cfg, punch = w.punches.get(k(p.id, f)) ?? null, cs = w.cases.get(k(p.id, f)) ?? null, T = shiftOf(p.shiftStart, p.shiftEnd);
  const r: DayStatus = { k: "nodato", shift: T, punch, case: cs, leave: null, lateMin: 0, earlyMin: 0 };
  const set = (key: StatusKey, x: Partial<DayStatus> = {}) => Object.assign(r, { k: key }, x);
  if (punch?.in) {
    if (T) {
      const l = minOf(f, punch.in) - T[0];
      if (l > c.toleranceMin) r.lateMin = l;
      if (punch.out) { const b = T[1] - minOf(f, punch.out); if (b > c.toleranceMin) r.earlyMin = b; }
    }
    if (punch.out) return set("salio");
    if (T && minOf(f, now) > T[1] + 240) return set("sinsalida");
    return set(r.lateMin ? "tarde" : "atiempo");
  }
  if (!liveOn(c, f) || (p.from && f < p.from) || (p.until && f > p.until)) return r;
  const lv = leaveOn(w, p.id, f);
  if (lv) return set("prog", { leave: lv });
  if (p.exempt) return set("exento");
  if (!worksOn(w, p, f)) return set("descanso");
  if (!T) return set("sinturno");
  if (cs?.decision === "JUST_PAID" || cs?.decision === "JUST_UNPAID") return set("just");
  if (cs?.decision === "UNJUSTIFIED") return set("injust");
  const n = minOf(f, now);
  // Con motivo registrado queda en revisión, salvo que Talento Humano lo haya devuelto después
  if (cs?.motive && cs.reportedAt && !(cs.decision === "RETURNED" && cs.decidedAt && cs.decidedAt > cs.reportedAt)) return set("rev");
  if (n < T[0]) return set("noini");
  if (n <= T[0] + c.toleranceMin) return set("esperado", { min: n - T[0] });
  if (n <= T[0] + c.absentAfterMin) return set("retraso", { min: n - T[0] });
  return set("falta", { min: n - T[0] });
}

export const returned = (s: DayStatus) => s.k === "falta" && s.case?.decision === "RETURNED";
export const statusLabel = (s: DayStatus) =>
  s.k === "prog" && s.leave ? LEAVE_LABEL[s.leave.type] ?? "Ausencia programada"
    : s.k === "retraso" ? `Retraso · ${duration(s.min ?? 0)}`
      : s.k === "tarde" ? `Tarde · ${duration(s.lateMin)}`
        : returned(s) ? "Devuelta al jefe" : STATUS[s.k].label;

// ───────────── Qué marca ahora: entrada o salida ─────────────

export type Next =
  | { kind: "already"; at: Date }
  | { kind: "done"; at: Date }
  | { kind: "punch"; f: string; q: "in" | "out" };

/** Una segunda marca dentro de 2 minutos se ignora (doble toque). Considera turnos que cruzan la medianoche. */
export function nextPunch(w: World, p: Person, now: Date | number): Next {
  const t = +now, hoy = coKey(t), ay = addDays(hoy, -1), T = shiftOf(p.shiftStart, p.shiftEnd);
  const y = w.punches.get(k(p.id, ay)), h = w.punches.get(k(p.id, hoy));
  const last = Math.max(0, ...[y?.in, y?.out, h?.in, h?.out].filter((x): x is Date => !!x).map((x) => +x));
  if (last && t - last < 2 * MIN && t >= last) return { kind: "already", at: new Date(last) };
  if (T && T[1] > 1440) {
    const n = minOf(ay, t);
    if (y?.in && !y.out && n <= T[1] + 240) return { kind: "punch", f: ay, q: "out" };
    if (!y?.in && n < T[1] - 30 && ["falta", "retraso", "rev", "esperado"].includes(dayStatus(w, p, ay, t).k)) return { kind: "punch", f: ay, q: "in" };
  }
  if (h?.in && !h.out) return { kind: "punch", f: hoy, q: "out" };
  if (h?.in && h.out) return { kind: "done", at: h.out };
  return { kind: "punch", f: hoy, q: "in" };
}

/** Minutos tarde (entrada) o antes de tiempo (salida) de una marca, por encima de la tolerancia. */
export function punchDelta(cfg: Config, p: Pick<Person, "shiftStart" | "shiftEnd">, f: string, q: "in" | "out", at: Date | number) {
  const T = shiftOf(p.shiftStart, p.shiftEnd);
  if (!T) return 0;
  const d = q === "in" ? minOf(f, at) - T[0] : T[1] - minOf(f, at);
  return d > cfg.toleranceMin ? d : 0;
}

// ───────────── Cobertura de turnos ─────────────

export type Candidate = { p: Person; gap: number; samePosition: boolean; resting: boolean };

/**
 * Quién puede cubrir el turno de `e` en la jornada `f`: mismo cargo o misma área, que no esté ausente ni cubriendo
 * a otra persona y cuyo turno (del día anterior, el mismo o el siguiente) no se cruce. Primero el mismo cargo y
 * quien queda con 8 horas o más de descanso.
 */
export function coverCandidates(w: World, people: Person[], e: Person, f: string, now: Date | number): Candidate[] {
  const T = shiftOf(e.shiftStart, e.shiftEnd);
  if (!T) return [];
  const out: Candidate[] = [];
  const busy = new Set([...w.covers.entries()].filter(([key]) => key.endsWith(`|${f}`) && !key.startsWith(`${e.id}|`)).map(([, v]) => v.replacementId));
  for (const p of people) {
    if (p.id === e.id || !p.active || p.exempt) continue;
    if (p.position !== e.position && (!e.area || p.area !== e.area)) continue;
    const s = dayStatus(w, p, f, now).k;
    if ([...ABSENT, "prog", "retraso"].includes(s)) continue;
    if (busy.has(p.id)) continue;
    const P = shiftOf(p.shiftStart, p.shiftEnd);
    let gap = 1e9, ok = true;
    if (P) for (const d of [-1, 0, 1]) {
      const g = addDays(f, d), x = dayStatus(w, p, g, now).k;
      if (["prog", "descanso", ...ABSENT].includes(x) || (x === "nodato" && !p.workDays.includes(weekday(g)))) continue;
      const a = P[0] + d * 1440, b = P[1] + d * 1440;
      if (a < T[1] && b > T[0]) { ok = false; break; }
      gap = Math.min(gap, a >= T[1] ? a - T[1] : T[0] - b);
    }
    if (ok) out.push({ p, gap, samePosition: p.position === e.position, resting: s === "descanso" });
  }
  return out.sort((a, b) => Number(b.samePosition) - Number(a.samePosition) || Number(b.gap >= 480) - Number(a.gap >= 480) || b.gap - a.gap || a.p.name.localeCompare(b.p.name));
}

// ───────────── Quincena: novedades para nómina ─────────────

export type Summary = {
  p: Person;
  /** Faltas injustificadas (se descuentan) */ unjustified: number;
  /** Justificadas no remuneradas (se descuentan) */ justUnpaid: number;
  /** Justificadas remuneradas */ justPaid: number;
  vacation: number; incapacity: number; paidLeave: number; unpaidLeave: number;
  /** Faltas sin decidir */ pending: number;
  lateCount: number; lateMin: number; earlyCount: number; earlyMin: number; noExit: number;
  /** Turnos programados (para el % de ausentismo) */ scheduled: number;
};
const isPaidLeave = (l: Leave) => (l.type === "UNPAID" ? false : l.type === "PERMIT" || l.type === "LEAVE" ? l.isPaid !== false : true);

export function summarize(w: World, people: Person[], a: string, b: string, now: Date | number): Summary[] {
  const today = coKey(now);
  return people.map((p) => {
    const r: Summary = { p, unjustified: 0, justUnpaid: 0, justPaid: 0, vacation: 0, incapacity: 0, paidLeave: 0, unpaidLeave: 0, pending: 0, lateCount: 0, lateMin: 0, earlyCount: 0, earlyMin: 0, noExit: 0, scheduled: 0 };
    for (let f = a; f <= b && f <= today; f = addDays(f, 1)) {
      const s = dayStatus(w, p, f, now);
      if (!["descanso", "exento", "nodato"].includes(s.k)) r.scheduled++;
      if (s.k === "injust") r.unjustified++;
      else if (s.k === "just") { if (s.case?.decision === "JUST_PAID") r.justPaid++; else r.justUnpaid++; }
      else if (s.k === "falta" || s.k === "rev") r.pending++;
      else if (s.k === "prog" && s.leave) {
        if (!worksOn(w, p, f)) continue;
        const t = s.leave.type;
        if (t === "VACATION") r.vacation++; else if (t === "INCAPACITY") r.incapacity++; else if (isPaidLeave(s.leave)) r.paidLeave++; else r.unpaidLeave++;
      } else if (s.k === "sinsalida") r.noExit++;
      if (s.lateMin) { r.lateCount++; r.lateMin += s.lateMin; }
      if (s.earlyMin) { r.earlyCount++; r.earlyMin += s.earlyMin; }
    }
    return r;
  });
}
export const hasNews = (r: Summary) => !!(r.unjustified || r.justUnpaid || r.justPaid || r.vacation || r.incapacity || r.paidLeave || r.unpaidLeave || r.pending || r.lateCount || r.earlyCount || r.noExit);
export function summaryText(r: Summary): string[] {
  const d = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : "");
  return [
    d(r.unjustified, "falta injustificada", "faltas injustificadas"), d(r.justUnpaid, "falta justificada sin pago", "faltas justificadas sin pago"),
    d(r.justPaid, "falta justificada con pago", "faltas justificadas con pago"), d(r.vacation, "día de vacaciones", "días de vacaciones"),
    d(r.incapacity, "día de incapacidad", "días de incapacidad"), d(r.paidLeave, "día de permiso remunerado", "días de permiso remunerado"),
    d(r.unpaidLeave, "día de permiso no remunerado", "días de permiso no remunerado"),
    r.lateCount ? `${r.lateCount} ${r.lateCount === 1 ? "llegada tarde" : "llegadas tarde"} (${duration(r.lateMin)})` : "",
    r.earlyCount ? `${r.earlyCount} ${r.earlyCount === 1 ? "salida antes" : "salidas antes"} (${duration(r.earlyMin)})` : "",
    d(r.noExit, "salida sin marcar", "salidas sin marcar"), d(r.pending, "caso sin decidir", "casos sin decidir"),
  ].filter(Boolean);
}

/** Faltas (por justificar, en revisión o decididas) de las personas entre dos jornadas, la más reciente primero. */
export function absences(w: World, people: Person[], a: string, b: string, now: Date | number) {
  const today = coKey(now), out: { p: Person; f: string; s: DayStatus }[] = [];
  const from = w.cfg.startDate && w.cfg.startDate > a ? w.cfg.startDate : a, to = b < today ? b : today;
  for (let f = to; f >= from; f = addDays(f, -1)) for (const p of people) {
    const s = dayStatus(w, p, f, now);
    if (ABSENT.includes(s.k)) out.push({ p, f, s });
  }
  return out;
}

/** Texto para avisar por WhatsApp o correo a un jefe de quién no ha marcado. */
export function alertText(boss: string, items: { p: Person; f: string }[]) {
  return `Asistencia Workezt · ${boss}\n${items.length} ${items.length === 1 ? "persona no ha marcado" : "personas no han marcado"} su entrada:\n`
    + items.map((x) => `- ${x.p.name} (${x.p.position || "Sin cargo"}, ${shiftText(x.p.shiftStart, x.p.shiftEnd)}, ${shortDay(x.f)})`).join("\n")
    + "\nRegistra el motivo o busca reemplazo.";
}

// ───────────── Ubicación del portal ─────────────

export type Site = { name: string; lat: number; lng: number; radiusM: number };
/** Distancia en metros entre dos puntos (fórmula del haversine). */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6_371_000, rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}
/** Sitio más cercano y si la marca quedó fuera del radio (la precisión del GPS cuenta a favor). */
export function locate(sites: Site[], g: { lat: number; lng: number; acc?: number | null }): Geo {
  if (!sites.length) return { lat: g.lat, lng: g.lng, acc: g.acc ?? null };
  const best = sites.map((s) => ({ s, d: distanceM(s, g) })).sort((x, y) => x.d - y.d)[0];
  return { lat: g.lat, lng: g.lng, acc: g.acc ?? null, site: best.s.name, dist: best.d, out: best.d - Math.min(g.acc ?? 0, 200) > best.s.radiusM };
}
