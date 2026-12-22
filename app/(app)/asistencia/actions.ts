"use server";

import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { deleteFile, formFile, saveFile } from "@/lib/core/files";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { ValidationError } from "@/lib/apps/crm";
import { decideTimeOff, myEmployee, parseDay, revokeTimeOff } from "@/lib/apps/hr";
import { decodeCsv, parseCsv } from "@/lib/import/engine";
import {
  actorOf, addPerson, assignCover, checkPin, clearPin, closePeriod, decideCase, importRoster, kioskIdentify, kioskPunch, loadSettings, manualPunch,
  portalPunch, removeCover, reopenPeriod, reportCase, requestLeave, saveProfile, saveSettings, setPin, type ImportReport,
} from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const on = (f: FormData, k: string) => f.get(k) === "on" || f.get(k) === "1";
const days = (f: FormData) => f.getAll("workDays").map(Number).filter((n) => Number.isInteger(n));

async function ctxActor() {
  const ctx = await actionContext(undefined, "attendance");
  const actor = await actorOf(ctx);
  if (!actor.read && !actor.decide && !actor.kiosk) throw new Error("No tienes acceso a Asistencia");
  return { ctx, actor };
}
const done = () => { revalidatePath("/asistencia", "layout"); revalidatePath("/empleado/asistencia"); };

// ───────────── Justificar y decidir ─────────────

export async function reportCaseAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const file = formFile(form, "file");
    const fileId = file ? await saveFile(ctx, file, { entityType: "hr_attendance" }) : null;
    try {
      await reportCase(ctx, actor, { employeeId: s(form, "employeeId"), date: s(form, "date"), motive: s(form, "motive"), note: s(form, "note"), hasSupport: on(form, "hasSupport"), fileId });
    } catch (e) {
      if (fileId) await deleteFile(ctx, fileId).catch(() => undefined);
      throw e;
    }
    done();
    return { ok: "Motivo guardado. Talento Humano lo revisará." };
  });
}

export async function decideCaseAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const decision = s(form, "decision");
    await decideCase(ctx, actor, { employeeId: s(form, "employeeId"), date: s(form, "date"), decision, note: s(form, "note") });
    done();
    return { ok: decision === "RETURNED" ? "Caso devuelto al jefe." : "Decisión guardada." };
  });
}

export async function manualPunchAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    await manualPunch(ctx, actor, { employeeId: s(form, "employeeId"), date: s(form, "date"), checkIn: s(form, "checkIn"), checkOut: s(form, "checkOut"), reason: s(form, "reason") });
    done();
    return { ok: s(form, "checkIn") ? "Marcación guardada." : "Marcación borrada." };
  });
}

// ───────────── Cobertura ─────────────

export async function assignCoverAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const c = await assignCover(ctx, actor, { absentId: s(form, "absentId"), date: s(form, "date"), replacementId: s(form, "replacementId") });
    done();
    return { ok: `${c.p.name} cubre el turno.${c.gap < 480 ? ` Ojo: ${c.gap <= 0 ? "doblaría turno" : `solo tiene ${R.duration(c.gap)} de descanso`}.` : ""}` };
  });
}
export async function removeCoverAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    await removeCover(ctx, actor, { absentId: s(form, "absentId"), date: s(form, "date") });
    done();
    return { ok: "Reemplazo quitado." };
  });
}

// ───────────── Permisos (ausencias de Talento Humano) ─────────────

export async function requestLeaveAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const type = s(form, "type");
    const { overlaps } = await requestLeave(ctx, actor, s(form, "employeeId"), {
      type, subType: type === "PERMIT" ? s(form, "subType") || "OTRO" : null, startDate: parseDay(s(form, "startDate"), "startDate"),
      endDate: parseDay(s(form, "endDate") || s(form, "startDate"), "endDate"), reason: s(form, "reason") || null,
    });
    done();
    revalidatePath("/hr", "layout");
    return { ok: `Solicitud registrada: queda por aprobar.${overlaps.length ? ` Coincide con otras ausencias del área: ${overlaps.join(", ")}.` : ""}` };
  });
}

/** Aprobar o rechazar: misma regla de Talento Humano (hr.approve o jefe inmediato). */
export async function decideLeaveAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "attendance");
    const status = s(form, "status");
    if (status !== "APPROVED" && status !== "REJECTED") throw new ValidationError({ status: "Decisión inválida" });
    const paid = s(form, "isPaid");
    await decideTimeOff(ctx, s(form, "id"), status, s(form, "reviewNote") || null, paid === "" ? null : paid === "yes");
    done();
    revalidatePath("/hr", "layout");
    return { ok: status === "APPROVED" ? "Solicitud aprobada." : "Solicitud rechazada." };
  });
}
export async function revokeLeaveAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext(undefined, "attendance");
    await revokeTimeOff(ctx, s(form, "id"), s(form, "reviewNote"));
    done();
    revalidatePath("/hr", "layout");
    return { ok: "Ausencia anulada." };
  });
}

// ───────────── Nómina: cierre de quincena ─────────────

export async function closePeriodAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    await closePeriod(ctx, actor, s(form, "period"));
    done();
    return { ok: "Quincena cerrada. Nómina ya puede liquidarla." };
  });
}
export async function reopenPeriodAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    await reopenPeriod(ctx, actor, s(form, "period"), s(form, "reason"));
    done();
    return { ok: "Quincena reabierta." };
  });
}

// ───────────── Personas, turnos y PIN ─────────────

const profileOf = (form: FormData) => ({ shiftStart: s(form, "shiftStart"), shiftEnd: s(form, "shiftEnd"), workDays: days(form), exempt: on(form, "exempt") });

export async function saveProfileAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    await saveProfile(ctx, actor, s(form, "employeeId"), { ...profileOf(form), managerId: form.has("managerId") ? s(form, "managerId") || null : undefined });
    done();
    return { ok: "Turno guardado." };
  });
}
export async function addPersonAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const e = await addPerson(ctx, actor, { name: s(form, "name"), documentNumber: s(form, "documentNumber"), position: s(form, "position"), area: s(form, "area"), site: s(form, "site"), managerId: s(form, "managerId") || null, ...profileOf(form) });
    done();
    return { ok: `${e.name} quedó registrada. Completa su ficha (ingreso, salario) en Talento Humano.` };
  });
}
export async function setPinAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    if (on(form, "clear")) { await clearPin(ctx, actor, s(form, "employeeId")); done(); return { ok: "PIN borrado. La persona debe crear uno nuevo." }; }
    await setPin(ctx, s(form, "employeeId"), s(form, "pin"), { actor });
    done();
    return { ok: "PIN asignado. Entrégaselo a la persona en privado." };
  });
}

export type ImportState = { error?: string; report?: ImportReport } | undefined;
export async function importRosterAction(_: ImportState, form: FormData): Promise<ImportState> {
  const r = await safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const file = formFile(form, "file");
    if (!file) return { error: "Elige el archivo de Excel" };
    if (file.size > 8 * 1024 * 1024) return { error: "El archivo pesa más de 8 MB" };
    const name = file.name.toLowerCase(), buf = await file.arrayBuffer();
    let rows: string[][];
    try {
      if (name.endsWith(".xlsx")) {
        // Filas tal cual (el reporte puede traer títulos encima de los encabezados)
        const { readSheet } = await import("read-excel-file/node");
        const cell = (v: unknown) => (v == null ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());
        rows = ((await readSheet(Buffer.from(buf))) as unknown[][]).map((r) => r.map(cell));
      } else if (name.endsWith(".csv")) {
        const t = parseCsv(decodeCsv(buf));
        rows = [t.headers, ...t.rows.map((r) => t.headers.map((h) => r[h] ?? ""))];
      } else return { error: name.endsWith(".xls") ? "Es un Excel antiguo (.xls). Guárdalo como .xlsx e intenta de nuevo." : "Usa un archivo .xlsx o .csv" };
    } catch { return { error: "No se pudo leer el archivo. Ábrelo, guárdalo de nuevo como .xlsx e intenta otra vez." }; }
    const report = await importRoster(ctx, actor, rows, { dryRun: s(form, "mode") !== "save", createMissing: on(form, "createMissing") });
    if (!report.dryRun) done();
    return { ok: JSON.stringify(report) };
  });
  if (r?.error) return { error: r.error };
  return r?.ok ? { report: JSON.parse(r.ok) as ImportReport } : undefined;
}

export async function saveSettingsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    await saveSettings(ctx, actor, { startDate: s(form, "startDate"), toleranceMin: s(form, "toleranceMin"), absentAfterMin: s(form, "absentAfterMin"), holidaysOff: on(form, "holidaysOff"), exitPin: s(form, "exitPin"), sitesText: String(form.get("sitesText") ?? "") });
    done();
    return { ok: "Configuración guardada." };
  });
}

// ───────────── Kiosco ─────────────

export type KioskOut = { ok: true; name: string; position: string; shift: string; next: R.Next } | { ok: false; error: string };
const msg = (e: unknown) => (e instanceof ValidationError ? Object.values(e.errors)[0] : e instanceof Error ? e.message : "No se pudo completar");

async function kioskCtx() {
  const ctx = await actionContext(undefined, "attendance");
  const actor = await actorOf(ctx);
  if (!actor.kiosk && !actor.decide) throw new Error("Este usuario no puede usar el kiosco");
  return { ctx, actor };
}

export async function kioskIdentifyAction(doc: string, pin: string): Promise<KioskOut> {
  try {
    const { ctx, actor } = await kioskCtx();
    const v = await kioskIdentify(ctx, actor, String(doc), String(pin));
    return { ok: true, name: v.name, position: v.position, shift: v.shift, next: v.next };
  } catch (e) { return { ok: false, error: msg(e) }; }
}

export type KioskPunchOut = { ok: true; name: string; kind: "in" | "out" | "already" | "done"; at: string; message: string } | { ok: false; error: string };
export async function kioskPunchAction(doc: string, pin: string): Promise<KioskPunchOut> {
  try {
    const { ctx, actor } = await kioskCtx();
    const { view, result } = await kioskPunch(ctx, actor, String(doc), String(pin));
    revalidatePath("/asistencia", "layout");
    return punchOut(view.name, result);
  } catch (e) { return { ok: false, error: msg(e) }; }
}

function punchOut(name: string, r: Awaited<ReturnType<typeof kioskPunch>>["result"]): KioskPunchOut {
  if (r.kind === "already") return { ok: true, name, kind: "already", at: r.at.toISOString(), message: "Tu marcación ya quedó registrada." };
  if (r.kind === "done") return { ok: true, name, kind: "done", at: r.at.toISOString(), message: "Ya marcaste entrada y salida en esta jornada." };
  const m = r.q === "out" ? (r.earlyMin ? `Saliste ${R.duration(r.earlyMin)} antes de terminar el turno.` : "Que descanses.") : r.lateMin ? `Llegaste ${R.duration(r.lateMin)} tarde. Tu jefe lo verá.` : "Buen turno.";
  return { ok: true, name, kind: r.q, at: r.at.toISOString(), message: m };
}

/** Salir del kiosco con el código que eligió Talento Humano. */
export async function kioskExitAction(pin: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const { ctx } = await kioskCtx();
    const cfg = await loadSettings(ctx);
    if (cfg.kioskExitPinHash && !checkPin(String(pin), cfg.kioskExitPinHash)) return { ok: false, error: "Código incorrecto" };
    return { ok: true };
  } catch (e) { return { ok: false, error: msg(e) }; }
}

// ───────────── Portal: marcar desde el celular ─────────────

async function portalCtx() {
  const ctx = await actionContext("hr.portal", "attendance");
  const me = await myEmployee(ctx);
  if (!me) throw new ValidationError({ employee: "Tu usuario no tiene ficha de colaborador. Pide a Talento Humano que te vincule." });
  return { ctx, me };
}

export async function portalPunchAction(geo: { lat: number; lng: number; acc?: number | null } | null): Promise<KioskPunchOut & { outOfRange?: boolean; site?: string | null }> {
  try {
    const { ctx, me } = await portalCtx();
    const { result, geo: g } = await portalPunch(ctx, me.id, geo ? { lat: Number(geo.lat), lng: Number(geo.lng), acc: geo.acc == null ? null : Number(geo.acc) } : null);
    done();
    return { ...punchOut(me.name, result), outOfRange: !!g?.out, site: g?.site ?? null };
  } catch (e) { return { ok: false, error: msg(e) }; }
}

export async function myPinAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, me } = await portalCtx();
    if (s(form, "pin") !== s(form, "pin2")) throw new ValidationError({ pin2: "Los dos PIN no coinciden" });
    await setPin(ctx, me.id, s(form, "pin"), { current: s(form, "current") });
    done();
    return { ok: "Tu PIN quedó guardado. Úsalo con tu cédula en el kiosco." };
  });
}
