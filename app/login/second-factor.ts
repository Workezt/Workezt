import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { authSecret, writeSession } from "@/lib/core/auth";
import { prisma } from "@/lib/core/prisma";
import { safeRedirectPath } from "@/lib/core/redirect-path";
import { operationalWorkspace } from "@/lib/core/workezt-environment";
import { usableOrgStatus } from "@/lib/core/org-status";

/**
 * Ayudas del ingreso (módulo de servidor, no son acciones invocables desde el navegador).
 * Entre la contraseña y el código de dos pasos se guarda una cookie firmada de 5 minutos que solo
 * sirve para el segundo paso: no da acceso a nada más.
 */
const PENDING_COOKIE = "wz_2fa";
const PENDING_SECONDS = 5 * 60;

const available = () => ({ status: usableOrgStatus(), ...operationalWorkspace() });

export function firstMembership(userId: string) {
  return prisma.membership.findFirst({
    where: { userId, status: "ACTIVE", organization: available() },
    orderBy: { createdAt: "asc" },
  });
}

export async function startSecondFactor(userId: string, next: string) {
  const token = await new SignJWT({ purpose: "2fa", next })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setAudience("wz-2fa")
    .setIssuedAt()
    .setExpirationTime(`${PENDING_SECONDS}s`)
    .sign(authSecret());
  (await cookies()).set(PENDING_COOKIE, token, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/login", maxAge: PENDING_SECONDS,
  });
}

export async function readSecondFactor(): Promise<{ sub: string; next: string } | null> {
  const token = (await cookies()).get(PENDING_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, authSecret(), { audience: "wz-2fa" });
    if (payload.purpose !== "2fa" || !payload.sub) return null;
    return { sub: payload.sub, next: typeof payload.next === "string" ? payload.next : "" };
  } catch {
    return null;
  }
}

export async function clearSecondFactor() {
  (await cookies()).set(PENDING_COOKIE, "", { path: "/login", maxAge: 0 });
}

/** Abre la sesión del dispositivo y lleva a la persona a donde corresponde. */
export async function completeLogin(user: { id: string; isPlatformAdmin: boolean }, next: string): Promise<never> {
  // El administrador de Workezt entra siempre a su panel, sin empresa activa: abre una solo cuando la elige
  if (user.isPlatformAdmin) {
    await writeSession({ sub: user.id }, { newDevice: true });
    // Respeta un enlace al propio panel (p. ej. /platform/cuenta); cualquier otro destino lleva al panel
    // Se normaliza antes de comparar: /platform/../empresas apuntaría fuera del panel
    const url = new URL(safeRedirectPath(next), "http://local");
    const inPanel = url.pathname === "/platform" || url.pathname.startsWith("/platform/");
    redirect(inPanel ? `${url.pathname}${url.search}` : "/platform");
  }
  const first = await firstMembership(user.id);
  await writeSession({ sub: user.id, org: first?.organizationId }, { newDevice: true });
  if (!first) redirect("/onboarding/new");
  // Quien tiene varias empresas elige con cuál trabajar (salvo que vaya a un enlace concreto)
  if (safeRedirectPath(next) === "/") {
    const count = await prisma.membership.count({ where: { userId: user.id, status: "ACTIVE", organization: available() } });
    if (count > 1) redirect("/empresas");
  }
  redirect(safeRedirectPath(next));
}
