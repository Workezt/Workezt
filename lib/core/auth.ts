import { SignJWT, jwtVerify } from "jose";
import { cookies, headers } from "next/headers";
import { prisma } from "@/lib/core/prisma";
import bcrypt from "bcryptjs";

export const SESSION_COOKIE = "orkest_session";
const MAX_AGE = 60 * 60 * 24 * 7;

export type SessionPayload = {
  sub: string;
  org?: string;
  /** Emitida en (segundos epoch) */
  iat?: number;
  /** Id de la sesión del dispositivo (UserSession): permite verla y cerrarla desde Mi perfil */
  sid?: string;
};

/**
 * Clave de firma de sesiones. Sin AUTH_SECRET (mín. 32 caracteres) nadie puede iniciar sesión:
 * firmar con una clave vacía permitiría fabricar sesiones de cualquier usuario.
 */
export function authSecret() {
  const s = process.env.AUTH_SECRET ?? "";
  if (s.length < 32) throw new Error("AUTH_SECRET no está configurado o es demasiado corto (mínimo 32 caracteres)");
  return new TextEncoder().encode(s);
}
const secret = authSecret;

export async function signSession(payload: SessionPayload) {
  return new SignJWT({ org: payload.org, sid: payload.sid })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(`${MAX_AGE}s`)
    .sign(secret());
}

export async function verifySession(token: string | undefined): Promise<SessionPayload | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    // Solo tokens de sesión: el de "falta el código de dos pasos" (purpose/aud) no abre sesión aunque esté bien firmado
    if (!payload.sub || payload.purpose !== undefined || payload.aud !== undefined) return null;
    return {
      sub: payload.sub,
      org: typeof payload.org === "string" ? payload.org : undefined,
      iat: payload.iat,
      sid: typeof payload.sid === "string" ? payload.sid : undefined,
    };
  } catch {
    return null;
  }
}

export async function readSession() {
  const store = await cookies();
  return verifySession(store.get(SESSION_COOKIE)?.value);
}

/** Equipo y dirección IP de la petición actual (para la lista de dispositivos). */
export async function requestDevice() {
  const h = await headers();
  return {
    userAgent: (h.get("user-agent") ?? "").slice(0, 400) || null,
    ip: (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || null,
  };
}

/**
 * Escribe la cookie de sesión. Con `newDevice` (ingreso) abre una sesión de dispositivo nueva;
 * si no (cambio de empresa, cambio de contraseña), conserva la del navegador actual cuando es del mismo usuario.
 */
export async function writeSession(payload: SessionPayload, opts: { newDevice?: boolean } = {}) {
  const store = await cookies();
  let sid = payload.sid;
  if (!sid && !opts.newDevice) {
    const current = await verifySession(store.get(SESSION_COOKIE)?.value);
    if (current?.sub === payload.sub && current.sid) sid = current.sid;
  }
  if (!sid) sid = (await prisma.userSession.create({ data: { userId: payload.sub, ...(await requestDevice()) } })).id;
  store.set(SESSION_COOKIE, await signSession({ ...payload, sid }), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function clearSession() {
  const store = await cookies();
  const current = await verifySession(store.get(SESSION_COOKIE)?.value);
  if (current?.sid) await prisma.userSession.updateMany({ where: { id: current.sid, revokedAt: null }, data: { revokedAt: new Date() } });
  store.delete(SESSION_COOKIE);
}

export const hashPassword = (pw: string) => bcrypt.hash(pw, 10);
export const verifyPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);
