"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { clearLoginFailures, loginBlocked, recordLoginFailure } from "@/lib/core/login-throttle";
import { isWorkeztOperational, operationalWorkspace } from "@/lib/core/workezt-environment";
import { prisma } from "@/lib/core/prisma";
import { clearSession, verifyPassword, writeSession } from "@/lib/core/auth";
import type { ActionResult } from "@/components/action-form";
import { safeRedirectPath } from "@/lib/core/redirect-path";

export async function login(_: ActionResult, form: FormData): Promise<ActionResult> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const ip = ((await headers()).get("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
  const keys = [`e:${email}`, `ip:${ip}`];
  const wait = loginBlocked(keys);
  if (wait) return { error: `Demasiados intentos fallidos. Intenta de nuevo en ${wait} min.` };
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    recordLoginFailure(keys);
    return { error: "Credenciales inválidas" };
  }
  clearLoginFailures([`e:${email}`]);
  // Desde el login propio de una empresa (/login/<slug>) se entra a esa empresa si la persona pertenece a ella
  const orgSlug = String(form.get("org") ?? "");
  const available = { status: { not: "SUSPENDED" }, ...operationalWorkspace() };
  const preferred = orgSlug
    ? await prisma.membership.findFirst({
      where: { userId: user.id, status: "ACTIVE", organization: { AND: [available, { slug: orgSlug }] } },
    })
    : null;
  if (isWorkeztOperational() && orgSlug && !preferred) {
    if (!user.isPlatformAdmin) return { error: "Esta cuenta no tiene acceso a esta empresa." };
    await writeSession({ sub: user.id });
    redirect("/platform");
  }
  const first = preferred ?? await prisma.membership.findFirst({
    where: { userId: user.id, status: "ACTIVE", organization: available },
    orderBy: { createdAt: "asc" },
  });
  if (isWorkeztOperational() && !first && !user.isPlatformAdmin) {
    return { error: "Esta cuenta no tiene acceso a una empresa operativa." };
  }
  await writeSession({ sub: user.id, org: first?.organizationId });
  const next = String(form.get("next") ?? "");
  if (!first) redirect(user.isPlatformAdmin ? "/platform" : "/onboarding/new");
  // Quien administra varias empresas elige con cuál trabajar (salvo que haya entrado por el login de una empresa o a un enlace concreto)
  if (!preferred && safeRedirectPath(next) === "/") {
    const count = await prisma.membership.count({ where: { userId: user.id, status: "ACTIVE", organization: available } });
    if (count > 1) redirect("/empresas");
  }
  redirect(safeRedirectPath(next));
}

export async function logout() {
  await clearSession();
  redirect("/login");
}
