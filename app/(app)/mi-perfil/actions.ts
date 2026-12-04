"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/components/action-form";
import { requireContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import { hashPassword, verifyPassword, writeSession } from "@/lib/core/auth";
import { passwordProblem } from "@/lib/core/password";
import { clearLoginFailures, loginBlocked, recordLoginFailure } from "@/lib/core/login-throttle";
import { audit } from "@/lib/core/notify";

export async function saveProfileName(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const { user } = await requireContext();
  const value = form.get("name");
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length < 2 || name.length > 100) return { error: "Escribe un nombre de entre 2 y 100 caracteres." };
  if (name !== user.name) {
    await prisma.user.update({ where: { id: user.id }, data: { name } });
    revalidatePath("/", "layout");
  }
  return { ok: "Perfil guardado." };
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
  await writeSession({ sub: ctx.user.id, org: ctx.orgId });
  await audit(ctx, "PasswordChanged", "user", ctx.user.id, {});
  revalidatePath("/", "layout");
  return { ok: "Contraseña actualizada. Se cerró la sesión en los demás equipos." };
}
