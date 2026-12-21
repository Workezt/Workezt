import { prisma } from "@/lib/core/prisma";
import { organizationTerms, readTerms } from "@/app/platform/terms";
import type { Prisma } from "@/lib/generated/prisma/client";

/**
 * Cupo compartido de un grupo empresarial: `settings.seatPool = { key, users }` en cada empresa del grupo.
 * Las personas se cuentan una sola vez aunque entren a varias empresas del grupo.
 */
export type SeatPool = { key: string; users: number };

export function seatPoolOf(settings: unknown): SeatPool | null {
  const p = (settings as { seatPool?: { key?: unknown; users?: unknown } } | null)?.seatPool;
  if (!p || typeof p.key !== "string" || !p.key || !Number.isSafeInteger(Number(p.users)) || Number(p.users) < 0) return null;
  return { key: p.key, users: Number(p.users) };
}

async function poolOrgIds(db: Prisma.TransactionClient, key: string) {
  const rows = await db.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Organization" WHERE "settings"->'seatPool'->>'key' = ${key}`;
  return rows.map((r) => r.id);
}

/**
 * Cupo de usuarios. En un grupo: personas distintas con acceso no desactivado en cualquiera de sus empresas,
 * frente al cupo del grupo. Si no: las condiciones de la empresa o, si no tiene, las del plan.
 */
export async function seatUsage(orgId: string, db: Prisma.TransactionClient = prisma) {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { settings: true, subscription: { select: { plan: { select: { limits: true } } } } } });
  const pool = seatPoolOf(org.settings);
  if (pool) {
    const ids = await poolOrgIds(db, pool.key);
    const people = await db.membership.findMany({ where: { organizationId: { in: ids }, status: { not: "DISABLED" } }, distinct: ["userId"], select: { userId: true } });
    const used = people.length;
    return { used, limit: pool.users, full: used >= pool.users, pool: { key: pool.key, companies: ids.length }, counted: new Set(people.map((p) => p.userId)) };
  }
  const limit = organizationTerms(org.settings).users ?? readTerms(org.subscription?.plan.limits).users ?? null;
  const used = await db.membership.count({ where: { organizationId: orgId, status: { not: "DISABLED" } } });
  return { used, limit, full: limit !== null && used >= limit, pool: null, counted: null };
}

/**
 * Otorga un acceso nuevo solo si queda cupo. Bloquea la empresa (o el grupo): dos altas simultáneas no pueden
 * tomar el último cupo. `userId`: si esa persona ya ocupa un cupo del grupo, darle otra empresa no gasta cupo.
 */
export function withSeat<T>(orgId: string, grant: (tx: Prisma.TransactionClient) => Promise<T>, userId?: string | null): Promise<T> {
  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ settings: unknown }[]>`SELECT "settings" FROM "Organization" WHERE "id" = ${orgId} FOR UPDATE`;
    const pool = seatPoolOf(row?.settings);
    if (pool) await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`seat-pool:${pool.key}`}))::text`;
    const { used, limit, full, counted } = await seatUsage(orgId, tx);
    if (full && !(userId && counted?.has(userId))) {
      throw new Error(pool
        ? `Cupo de usuarios del grupo completo (${used} de ${limit}). Desactiva a alguien en alguna empresa del grupo o solicita ampliar el cupo.`
        : `Cupo de usuarios completo (${used} de ${limit}). Desactiva a alguien o solicita ampliar el cupo.`);
    }
    return grant(tx);
  }, { maxWait: 10_000, timeout: 15_000 });
}
