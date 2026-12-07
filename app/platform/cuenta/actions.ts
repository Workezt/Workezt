"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/components/action-form";
import { requirePlatformAdmin } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import { hashPassword, readSession, verifyPassword, writeSession } from "@/lib/core/auth";
import { passwordProblem } from "@/lib/core/password";
import { clearLoginFailures, loginBlocked, recordLoginFailure } from "@/lib/core/login-throttle";
import { decryptSecret, encryptSecret, generateTotpSecret, verifyTotp } from "@/lib/core/totp";

/**
 * Seguridad de la cuenta del administrador de Workezt. Vive fuera de las empresas: el administrador
 * no necesita entrar a ninguna para cambiar su contraseña, activar la verificación en dos pasos
 * o cerrar sus sesiones. Todo queda en la auditoría de plataforma.
 */
const PATH = "/platform/cuenta";

const log = (actorId: string, action: string) =>
  prisma.platformAuditLog.create({ data: { actorId, action: `account.${action}`, details: {} } });

export async function changeAdminPassword(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const admin = await requirePlatformAdmin();
  const current = String(form.get("current") ?? "");
  const next = String(form.get("next") ?? "");
  const confirm = String(form.get("confirm") ?? "");
  const key = [`pw:${admin.id}`];
  const wait = loginBlocked(key);
  if (wait) return { error: `Demasiados intentos. Intenta de nuevo en ${wait} min.` };
  const row = await prisma.user.findUniqueOrThrow({ where: { id: admin.id }, select: { passwordHash: true } });
  if (!(await verifyPassword(current, row.passwordHash))) {
    recordLoginFailure(key);
    return { error: "La contraseña actual no es correcta." };
  }
  if (next !== confirm) return { error: "La confirmación no coincide con la nueva contraseña." };
  if (next === current) return { error: "La nueva contraseña debe ser distinta de la actual." };
  const problem = passwordProblem(next, { email: admin.email, name: admin.name });
  if (problem) return { error: problem };
  // Se resta 1 s para que la sesión nueva (emitida justo después) quede posterior al cambio
  await prisma.user.update({ where: { id: admin.id }, data: { passwordHash: await hashPassword(next), passwordChangedAt: new Date(Date.now() - 1000), mustChangePassword: false } });
  clearLoginFailures(key);
  const session = await readSession();
  await prisma.userSession.updateMany({ where: { userId: admin.id, revokedAt: null, ...(session?.sid ? { id: { not: session.sid } } : {}) }, data: { revokedAt: new Date() } });
  await writeSession({ sub: admin.id, org: session?.org });
  await log(admin.id, "password_changed");
  revalidatePath(PATH);
  return { ok: "Contraseña actualizada. Se cerró la sesión en los demás equipos." };
}

export async function startAdminTwoFactor() {
  const admin = await requirePlatformAdmin();
  const row = await prisma.user.findUniqueOrThrow({ where: { id: admin.id }, select: { totpEnabledAt: true } });
  if (row.totpEnabledAt) return;
  await prisma.user.update({ where: { id: admin.id }, data: { totpSecret: encryptSecret(generateTotpSecret()) } });
  revalidatePath(PATH);
}

export async function confirmAdminTwoFactor(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const admin = await requirePlatformAdmin();
  const key = [`2fa-setup:${admin.id}`];
  const wait = loginBlocked(key);
  if (wait) return { error: `Demasiados intentos. Intenta de nuevo en ${wait} min.` };
  const row = await prisma.user.findUniqueOrThrow({ where: { id: admin.id }, select: { totpSecret: true, totpEnabledAt: true } });
  if (row.totpEnabledAt) return { ok: "La verificación en dos pasos ya está activa." };
  if (!row.totpSecret) return { error: "Vuelve a empezar la activación." };
  if (!verifyTotp(decryptSecret(row.totpSecret), String(form.get("code") ?? ""))) {
    recordLoginFailure(key);
    return { error: "El código no coincide. Escribe el que muestra la app en este momento." };
  }
  clearLoginFailures(key);
  await prisma.user.update({ where: { id: admin.id }, data: { totpEnabledAt: new Date() } });
  await log(admin.id, "two_factor_enabled");
  revalidatePath(PATH);
  return { ok: "Verificación en dos pasos activada. Desde ahora Workezt te pedirá el código al ingresar." };
}

export async function cancelAdminTwoFactorSetup() {
  const admin = await requirePlatformAdmin();
  await prisma.user.updateMany({ where: { id: admin.id, totpEnabledAt: null }, data: { totpSecret: null } });
  revalidatePath(PATH);
}

/** Desactivar exige la contraseña y un código vigente: quien solo robe la sesión no puede quitarla. */
export async function disableAdminTwoFactor(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const admin = await requirePlatformAdmin();
  const key = [`pw:${admin.id}`];
  const wait = loginBlocked(key);
  if (wait) return { error: `Demasiados intentos. Intenta de nuevo en ${wait} min.` };
  const row = await prisma.user.findUniqueOrThrow({ where: { id: admin.id }, select: { passwordHash: true, totpSecret: true } });
  const codeOk = row.totpSecret && verifyTotp(decryptSecret(row.totpSecret), String(form.get("code") ?? ""));
  if (!(await verifyPassword(String(form.get("password") ?? ""), row.passwordHash)) || !codeOk) {
    recordLoginFailure(key);
    return { error: "La contraseña o el código no son correctos." };
  }
  clearLoginFailures(key);
  await prisma.user.update({ where: { id: admin.id }, data: { totpSecret: null, totpEnabledAt: null } });
  await log(admin.id, "two_factor_disabled");
  revalidatePath(PATH);
  return { ok: "Verificación en dos pasos desactivada." };
}

export async function revokeAdminDevice(form: FormData) {
  const admin = await requirePlatformAdmin();
  await prisma.userSession.updateMany({ where: { id: String(form.get("id") ?? ""), userId: admin.id, revokedAt: null }, data: { revokedAt: new Date() } });
  revalidatePath(PATH);
}

export async function revokeOtherAdminDevices() {
  const admin = await requirePlatformAdmin();
  const sid = (await readSession())?.sid;
  await prisma.userSession.updateMany({ where: { userId: admin.id, revokedAt: null, ...(sid ? { id: { not: sid } } : {}) }, data: { revokedAt: new Date() } });
  await log(admin.id, "devices_revoked");
  revalidatePath(PATH);
}
