import { prisma } from "@/lib/core/prisma";
import { organizationTerms, readTerms } from "@/app/platform/terms";
import type { Prisma } from "@/lib/generated/prisma/client";

/** Cupo de usuarios: las condiciones de la empresa o, si no tiene, las del plan. Cuentan los accesos no desactivados. */
export async function seatUsage(orgId: string, db: Prisma.TransactionClient = prisma) {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { settings: true, subscription: { select: { plan: { select: { limits: true } } } } } });
  const limit = organizationTerms(org.settings).users ?? readTerms(org.subscription?.plan.limits).users ?? null;
  const used = await db.membership.count({ where: { organizationId: orgId, status: { not: "DISABLED" } } });
  return { used, limit, full: limit !== null && used >= limit };
}

/** Otorga un acceso nuevo solo si queda cupo. Bloquea la empresa: dos altas simultáneas no pueden tomar el último cupo. */
export function withSeat<T>(orgId: string, grant: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${orgId} FOR UPDATE`;
    const { used, limit, full } = await seatUsage(orgId, tx);
    if (full) throw new Error(`Cupo de usuarios completo (${used} de ${limit}). Desactiva a alguien o solicita ampliar el cupo.`);
    return grant(tx);
  }, { maxWait: 10_000, timeout: 15_000 });
}
