import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { operationalWorkspace } from "./workezt-environment";
import { prisma } from "./prisma";
import { tenantDb } from "./db";
import { hasPermission, isRestrictionKey, membershipPermissions } from "./permissions";
import { getContext, type ExecContext } from "./context";
import { isOrgBlocked } from "./org-status";

/**
 * API Platform (API-first). Autenticación por:
 *  - Authorization: Bearer ok_<prefix>_<secret>   (API key de la organización, con scopes)
 *  - Cookie de sesión (para el frontend propio)
 * Cada request resuelve organización + permisos + módulos antes de tocar datos.
 */
export type ApiContext = ExecContext & { permissions: string[]; modules: Set<string>; via: "api_key" | "session" };

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Permisos efectivos de una llave: nunca más que los que su creador tiene HOY.
 * Si al creador le quitan un permiso (o una restricción nueva), la llave lo pierde también.
 */
export function effectiveKeyScopes(keyScopes: string[], creatorPermissions: string[]) {
  const granted = keyScopes.filter((p) => !isRestrictionKey(p) && hasPermission(creatorPermissions, p));
  const restrictions = [...keyScopes, ...creatorPermissions].filter(isRestrictionKey);
  return [...new Set([...granted, ...restrictions])];
}

export function generateApiKey() {
  const prefix = randomBytes(4).toString("hex");
  const secret = randomBytes(24).toString("hex");
  return { prefix, token: `ok_${prefix}_${secret}`, hash: sha256(secret) };
}

export async function apiContext(req: Request): Promise<ApiContext | null> {
  const auth = req.headers.get("authorization") ?? "";
  const m = auth.match(/^Bearer ok_([a-f0-9]+)_([a-f0-9]+)$/);
  if (m) {
    const key = await prisma.apiKey.findUnique({ where: { prefix: m[1] } });
    if (!key || key.revokedAt || !sameHash(key.keyHash, sha256(m[2]))) return null;
    if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) return null;
    const org = await prisma.organization.findUnique({ where: { id: key.organizationId, AND: [operationalWorkspace()] } });
    if (!org || isOrgBlocked(org.status)) return null;
    // La llave actúa en nombre de quien la creó: si ya no está activo en la empresa, la llave deja de servir
    // (las llaves de la plataforma OR-K las crea un operador de plataforma, que no es miembro: valen sus scopes,
    //  ya validados contra los módulos de la empresa al crearlas, mientras el operador siga siéndolo)
    const creator = await prisma.membership.findFirst({ where: { organizationId: org.id, userId: key.createdById, status: "ACTIVE" }, include: { role: true } });
    let permissions: string[];
    if (creator) permissions = effectiveKeyScopes(key.scopes, membershipPermissions(creator));
    else if ((await prisma.user.findUnique({ where: { id: key.createdById }, select: { isPlatformAdmin: true } }))?.isPlatformAdmin) permissions = key.scopes;
    else return null;
    const mods = await prisma.organizationModule.findMany({ where: { organizationId: org.id, enabled: true } });
    await prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
    return { orgId: org.id, db: tenantDb(org.id), actorId: key.createdById, permissions, modules: new Set(mods.map((x) => x.moduleKey)), via: "api_key" };
  }
  const ctx = await getContext();
  if (!ctx) return null;
  return { orgId: ctx.orgId, db: ctx.db, actorId: ctx.user.id, permissions: ctx.permissions, modules: ctx.modules, via: "session" };
}

export const apiError = (status: number, message: string, details?: unknown) =>
  NextResponse.json({ error: { message, details } }, { status });

/** Envuelve un handler exigiendo app activa y permiso. */
export function withApi(moduleKey: string, permission: string, handler: (ctx: ApiContext, req: Request) => Promise<Response>) {
  return async (req: Request) => {
    const ctx = await apiContext(req);
    if (!ctx) return apiError(401, "No autenticado");
    if (!ctx.modules.has(moduleKey)) return apiError(404, "Recurso no disponible");
    if (!hasPermission(ctx.permissions, permission)) return apiError(403, `Permiso requerido: ${permission}`);
    try {
      return await handler(ctx, req);
    } catch (e) {
      const err = e as Error & { errors?: unknown };
      if (err.errors) return apiError(422, "Datos inválidos", err.errors);
      console.error("[api] request failed", err);
      return apiError(500, "No se pudo completar la operación");
    }
  };
}
