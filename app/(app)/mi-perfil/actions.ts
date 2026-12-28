"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/components/action-form";
import { requireContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import { hashPassword, readSession, verifyPassword, writeSession } from "@/lib/core/auth";
import { passwordProblem } from "@/lib/core/password";
import { clearLoginFailures, loginBlocked, recordLoginFailure } from "@/lib/core/login-throttle";
import { audit } from "@/lib/core/notify";
import { decryptSecret, encryptSecret, generateTotpSecret, verifyTotp } from "@/lib/core/totp";

const str = (form: FormData, key: string, max = 200) => {
  const v = form.get(key);
  return typeof v === "string" ? v.trim().slice(0, max) : "";
};
const orNull = (v: string) => (v === "" ? null : v);
const done = (ok: string): ActionResult => { revalidatePath("/mi-perfil"); return { ok }; };

/** Encabezado del perfil: nombre visible y teléfonos. */
export async function saveIdentity(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const { user } = await requireContext();
  const name = str(form, "name", 100);
  if (name.length < 2) return { error: "Escribe un nombre de entre 2 y 100 caracteres." };
  const phone = str(form, "phone", 40);
  const mobile = str(form, "mobile", 40);
  if ([phone, mobile].some((p) => p && !/^[+()\d\s.-]{6,40}$/.test(p))) return { error: "Revisa los teléfonos: solo números, espacios, +, guiones y paréntesis." };
  await prisma.user.update({ where: { id: user.id }, data: { name, phone: orNull(phone), mobile: orNull(mobile) } });
  revalidatePath("/", "layout");
  return { ok: "Datos guardados." };
}

/** Pestaña Preferencias: firma y bodega predeterminada (el tema vive en el navegador). */
export async function savePreferences(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const signature = str(form, "signature", 2000);
  const warehouseId = str(form, "defaultWarehouseId", 40);
  if (warehouseId && !(await ctx.db.warehouse.findFirst({ where: { id: warehouseId, active: true }, select: { id: true } }))) {
    return { error: "La bodega elegida no existe en esta empresa." };
  }
  await prisma.user.update({ where: { id: ctx.user.id }, data: { signature: orNull(signature) } });
  await prisma.membership.update({
    where: { organizationId_userId: { organizationId: ctx.orgId, userId: ctx.user.id } },
    data: { defaultWarehouseId: orNull(warehouseId) },
  });
  return done("Preferencias guardadas.");
}

/** Pestaña Calendario: zona horaria y horario laboral. */
export async function saveCalendar(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const { user } = await requireContext();
  const timezone = str(form, "timezone", 60);
  if (timezone) try { new Intl.DateTimeFormat("es", { timeZone: timezone }); } catch { return { error: "Zona horaria no válida." }; }
  const days = form.getAll("days").map(Number).filter((d) => d >= 1 && d <= 7);
  const start = str(form, "start", 5);
  const end = str(form, "end", 5);
  const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!hhmm.test(start) || !hhmm.test(end) || start >= end) return { error: "Revisa el horario: la hora de salida debe ser posterior a la de entrada." };
  await prisma.user.update({ where: { id: user.id }, data: { timezone: orNull(timezone), workHours: { days: [...new Set(days)].sort(), start, end } } });
  return done("Calendario guardado.");
}

/** Pestaña Privado: datos personales en la ficha de colaborador de esta empresa. */
export async function savePrivate(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const employee = await ctx.db.employee.findFirst({ where: { userId: ctx.user.id }, select: { id: true } });
  if (!employee) return { error: "No tienes ficha de colaborador en esta empresa." };
  const privateEmail = str(form, "privateEmail", 120);
  if (privateEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(privateEmail)) return { error: "El correo personal no es válido." };
  const birth = str(form, "birthDate", 10);
  const birthDate = birth ? new Date(`${birth}T00:00:00Z`) : null;
  if (birthDate && (isNaN(birthDate.getTime()) || birthDate > new Date())) return { error: "La fecha de nacimiento no es válida." };
  await ctx.db.employee.update({
    where: { id: employee.id },
    data: {
      privateEmail: orNull(privateEmail),
      privatePhone: orNull(str(form, "privatePhone", 40)),
      privateAddress: orNull(str(form, "privateAddress", 300)),
      birthDate,
      emergencyContact: orNull(str(form, "emergencyContact", 120)),
      emergencyPhone: orNull(str(form, "emergencyPhone", 40)),
      ...(form.has("city") ? { city: orNull(str(form, "city", 80)) } : {}),
      ...(form.has("emergencyRelation") ? { emergencyRelation: orNull(str(form, "emergencyRelation", 60)) } : {}),
    },
  });
  return done("Información privada guardada.");
}

/** Cambio de contraseña propio: exige la actual, aplica la política y cierra las sesiones de otros equipos. */
export async function changeOwnPassword(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const current = String(form.get("current") ?? "");
  const next = String(form.get("next") ?? "");
  const confirm = String(form.get("confirm") ?? "");
  const key = [`pw:${ctx.user.id}`];
  const wait = loginBlocked(key);
  if (wait) return { error: `Demasiados intentos. Intenta de nuevo en ${wait} min.` };
  const row = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id }, select: { passwordHash: true } });
  if (!(await verifyPassword(current, row.passwordHash))) {
    recordLoginFailure(key);
    return { error: "La contraseña actual no es correcta." };
  }
  if (next !== confirm) return { error: "La confirmación no coincide con la nueva contraseña." };
  if (next === current) return { error: "La nueva contraseña debe ser distinta de la actual." };
  const employee = await ctx.db.employee.findFirst({ where: { userId: ctx.user.id }, select: { documentNumber: true } });
  const problem = passwordProblem(next, { email: ctx.user.email, name: ctx.user.name, document: employee?.documentNumber });
  if (problem) return { error: problem };
  // Se resta 1 s para que la sesión nueva (emitida justo después) quede posterior al cambio
  await prisma.user.update({ where: { id: ctx.user.id }, data: { passwordHash: await hashPassword(next), passwordChangedAt: new Date(Date.now() - 1000), mustChangePassword: false } });
  clearLoginFailures(key);
  const sid = (await readSession())?.sid;
  await prisma.userSession.updateMany({ where: { userId: ctx.user.id, revokedAt: null, ...(sid ? { id: { not: sid } } : {}) }, data: { revokedAt: new Date() } });
  await writeSession({ sub: ctx.user.id, org: ctx.orgId });
  await audit(ctx, "PasswordChanged", "user", ctx.user.id, {});
  revalidatePath("/", "layout");
  return { ok: "Contraseña actualizada. Se cerró la sesión en los demás equipos." };
}

/* ── Verificación en dos pasos ─────────────────────────────────────────── */

/** Paso 1: genera un secreto nuevo (aún no activo) para escanear con la app autenticadora. */
export async function startTwoFactor() {
  const { user } = await requireContext();
  const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { totpEnabledAt: true } });
  if (row.totpEnabledAt) return;
  await prisma.user.update({ where: { id: user.id }, data: { totpSecret: encryptSecret(generateTotpSecret()) } });
  revalidatePath("/mi-perfil");
}

/** Paso 2: confirma con el primer código y activa la verificación. */
export async function confirmTwoFactor(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const key = [`2fa-setup:${ctx.user.id}`];
  const wait = loginBlocked(key);
  if (wait) return { error: `Demasiados intentos. Intenta de nuevo en ${wait} min.` };
  const row = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id }, select: { totpSecret: true, totpEnabledAt: true } });
  if (row.totpEnabledAt) return { ok: "La verificación en dos pasos ya está activa." };
  if (!row.totpSecret) return { error: "Vuelve a empezar la activación." };
  if (!verifyTotp(decryptSecret(row.totpSecret), String(form.get("code") ?? ""))) {
    recordLoginFailure(key);
    return { error: "El código no coincide. Escribe el que muestra la app en este momento." };
  }
  clearLoginFailures(key);
  await prisma.user.update({ where: { id: ctx.user.id }, data: { totpEnabledAt: new Date() } });
  await audit(ctx, "TwoFactorEnabled", "user", ctx.user.id, {});
  return done("Verificación en dos pasos activada. Desde ahora Workezt te pedirá el código al ingresar.");
}

export async function cancelTwoFactorSetup() {
  const { user } = await requireContext();
  await prisma.user.updateMany({ where: { id: user.id, totpEnabledAt: null }, data: { totpSecret: null } });
  revalidatePath("/mi-perfil");
}

/** Desactivar exige la contraseña actual. */
export async function disableTwoFactor(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const key = [`pw:${ctx.user.id}`];
  const wait = loginBlocked(key);
  if (wait) return { error: `Demasiados intentos. Intenta de nuevo en ${wait} min.` };
  const row = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id }, select: { passwordHash: true } });
  if (!(await verifyPassword(String(form.get("password") ?? ""), row.passwordHash))) {
    recordLoginFailure(key);
    return { error: "La contraseña no es correcta." };
  }
  clearLoginFailures(key);
  await prisma.user.update({ where: { id: ctx.user.id }, data: { totpSecret: null, totpEnabledAt: null } });
  await audit(ctx, "TwoFactorDisabled", "user", ctx.user.id, {});
  return done("Verificación en dos pasos desactivada.");
}

/* ── Dispositivos y claves API ─────────────────────────────────────────── */

export async function revokeDevice(form: FormData) {
  const { user } = await requireContext();
  const id = String(form.get("id") ?? "");
  await prisma.userSession.updateMany({ where: { id, userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
  revalidatePath("/mi-perfil");
}

export async function revokeOtherDevices() {
  const { user } = await requireContext();
  const sid = (await readSession())?.sid;
  await prisma.userSession.updateMany({ where: { userId: user.id, revokedAt: null, ...(sid ? { id: { not: sid } } : {}) }, data: { revokedAt: new Date() } });
  revalidatePath("/mi-perfil");
}

/** Cada persona puede eliminar las claves API que ella misma creó. */
export async function revokeOwnApiKey(form: FormData) {
  const ctx = await requireContext();
  const key = await ctx.db.apiKey.findFirst({ where: { id: String(form.get("id") ?? ""), createdById: ctx.user.id, revokedAt: null } });
  if (!key) return;
  await ctx.db.apiKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
  await audit(ctx, "ApiKeyRevoked", "api_key", key.id, { prefix: key.prefix });
  revalidatePath("/mi-perfil");
}
