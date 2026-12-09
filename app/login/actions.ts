"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { clearLoginFailures, loginBlocked, recordLoginFailure } from "@/lib/core/login-throttle";
import { isWorkeztOperational } from "@/lib/core/workezt-environment";
import { prisma } from "@/lib/core/prisma";
import { clearSession, verifyPassword } from "@/lib/core/auth";
import { decryptSecret, verifyTotp } from "@/lib/core/totp";
import type { ActionResult } from "@/components/action-form";
import { clearSecondFactor, completeLogin, firstMembership, readSecondFactor, startSecondFactor } from "./second-factor";

/** Hash bcrypt (costo 10, como hashPassword) de un texto aleatorio que nadie conoce. */
const DUMMY_HASH = "$2b$10$Ik0hmxc.4.D8VqUzzdLScuFmicOG8BuW12mRKwqETMCRtkwE0dtxW";

export async function login(_: ActionResult, form: FormData): Promise<ActionResult> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const ip = ((await headers()).get("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
  const keys = [`e:${email}`, `ip:${ip}`];
  const wait = loginBlocked(keys);
  if (wait) return { error: `Demasiados intentos fallidos. Intenta de nuevo en ${wait} min.` };
  const user = await prisma.user.findUnique({ where: { email } });
  // Sin usuario igual se compara contra un hash de relleno: el tiempo de respuesta no revela qué correos existen
  const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) {
    recordLoginFailure(keys);
    return { error: "Credenciales inválidas" };
  }
  clearLoginFailures([`e:${email}`]);
  const first = await firstMembership(user.id);
  if (isWorkeztOperational() && !first && !user.isPlatformAdmin) {
    return { error: "Esta cuenta no tiene acceso a una empresa operativa." };
  }
  const next = String(form.get("next") ?? "");
  if (user.totpEnabledAt && user.totpSecret) {
    // Segundo paso: el código de la app autenticadora
    await startSecondFactor(user.id, next);
    redirect("/login/verificar");
  }
  await completeLogin(user, next);
}

/** Segundo paso del ingreso: código de 6 dígitos de la app autenticadora. */
export async function verifySecondFactor(_: ActionResult, form: FormData): Promise<ActionResult> {
  const pending = await readSecondFactor();
  if (!pending) return { error: "El tiempo para escribir el código se agotó. Vuelve a ingresar tu correo y contraseña." };
  const keys = [`2fa:${pending.sub}`];
  const wait = loginBlocked(keys);
  if (wait) return { error: `Demasiados códigos incorrectos. Intenta de nuevo en ${wait} min.` };
  const user = await prisma.user.findUnique({ where: { id: pending.sub } });
  if (!user?.totpSecret || !user.totpEnabledAt) return { error: "Vuelve a ingresar tu correo y contraseña." };
  if (!verifyTotp(decryptSecret(user.totpSecret), String(form.get("code") ?? ""))) {
    recordLoginFailure(keys);
    return { error: "El código no es correcto. Revisa que la hora de tu celular esté sincronizada." };
  }
  clearLoginFailures(keys);
  await clearSecondFactor();
  await completeLogin(user, pending.next);
}

export async function logout() {
  await clearSession();
  redirect("/login");
}
