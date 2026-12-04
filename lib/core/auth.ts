import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import bcrypt from "bcryptjs";

export const SESSION_COOKIE = "orkest_session";
const MAX_AGE = 60 * 60 * 24 * 7;

export type SessionPayload = { sub: string; org?: string; /** Emitida en (segundos epoch) */ iat?: number };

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
  return new SignJWT({ org: payload.org })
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
    if (!payload.sub) return null;
    return { sub: payload.sub, org: typeof payload.org === "string" ? payload.org : undefined, iat: payload.iat };
  } catch {
    return null;
  }
}

export async function readSession() {
  const store = await cookies();
  return verifySession(store.get(SESSION_COOKIE)?.value);
}

export async function writeSession(payload: SessionPayload) {
  const store = await cookies();
  store.set(SESSION_COOKIE, await signSession(payload), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function clearSession() {
  (await cookies()).delete(SESSION_COOKIE);
}

export const hashPassword = (pw: string) => bcrypt.hash(pw, 10);
export const verifyPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);
