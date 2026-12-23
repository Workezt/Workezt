import { prisma } from "./prisma";
import { usableOrgStatus } from "./org-status";
import { operationalWorkspace } from "./workezt-environment";
import { canGrantPermissions, hasPermission, membershipPermissions } from "./permissions";
import { withSeat } from "./seats";
import { Prisma } from "@/lib/generated/prisma/client";

/**
 * Grupo empresarial: un administrador puede dar a una persona acceso a otra empresa
 * solo si él mismo administra usuarios en esa empresa. Así nadie llega, desde una empresa,
 * a una que no administra.
 */
export async function managedCompanies(adminUserId: string, exceptOrgId: string) {
  const rows = await prisma.membership.findMany({
    where: {
      userId: adminUserId, status: "ACTIVE", organizationId: { not: exceptOrgId },
      organization: { status: usableOrgStatus(), ...operationalWorkspace() },
    },
    include: {
      role: true,
      organization: { select: { id: true, name: true, roles: { orderBy: { name: "asc" } } } },
    },
    orderBy: { organization: { name: "asc" } },
  });
  return rows
    .map((m) => {
      const permissions = membershipPermissions(m);
      if (!hasPermission(permissions, "org.users.manage")) return null;
      const isOwner = m.role.key === "OWNER";
      return {
        orgId: m.organizationId,
        orgName: m.organization.name,
        isOwner,
        permissions,
        roles: m.organization.roles.filter((r) => (r.key !== "OWNER" || isOwner) && canGrantPermissions(permissions, r.permissions)),
      };
    })
    .filter((c) => c !== null);
}

export type ManagedCompany = Awaited<ReturnType<typeof managedCompanies>>[number];

type Actor = {
  orgId: string; actorId: string | null;
  user: { id: string }; org: { name: string }; role: { key: string }; permissions: string[];
};

/**
 * Da, cambia o quita el acceso de un miembro de la empresa activa a otra empresa del grupo.
 * Quien lo hace debe administrar usuarios también en la empresa destino y no puede otorgar más de lo que tiene allá.
 */
export async function setGroupAccess(
  ctx: Actor,
  input: { memberId: string; orgId: string; roleId?: string; revoke?: boolean },
): Promise<{ ok: string; error?: undefined } | { error: string; ok?: undefined }> {
  const member = await prisma.membership.findFirst({ where: { id: input.memberId, organizationId: ctx.orgId }, include: { role: true, user: true } });
  if (!member) return { error: "Esa persona no pertenece a esta empresa" };
  if (member.userId === ctx.user.id) return { error: "No puedes cambiar tu propio acceso" };
  if (member.role.key === "OWNER" && ctx.role.key !== "OWNER") return { error: "Solo un propietario puede hacerlo con otro propietario" };
  if (!canGrantPermissions(ctx.permissions, membershipPermissions(member))) return { error: "No puedes gestionar a un usuario con más acceso que el tuyo" };

  const company = (await managedCompanies(ctx.user.id, ctx.orgId)).find((c) => c.orgId === input.orgId);
  if (!company) return { error: "No administras usuarios en esa empresa" };
  const targetOrgId = company.orgId;

  const existing = await prisma.membership.findUnique({
    where: { organizationId_userId: { organizationId: targetOrgId, userId: member.userId } },
    include: { role: true },
  });
  if (existing) {
    if (existing.role.key === "OWNER" && !company.isOwner) return { error: `En ${company.orgName} es propietario: solo otro propietario puede cambiarlo` };
    if (!canGrantPermissions(company.permissions, membershipPermissions(existing))) return { error: `En ${company.orgName} tiene más acceso que el tuyo` };
  }

  const log = (tx: Prisma.TransactionClient, action: string, entityId: string, changes: object = {}) =>
    tx.auditLog.create({ data: {
      organizationId: targetOrgId, actorId: ctx.actorId, action, entityType: "membership", entityId,
      changes: { ...changes, user: member.user.email, grantedFrom: ctx.org.name },
    } });

  if (input.revoke) {
    if (!existing || existing.status === "DISABLED") return { ok: "No tenía acceso a esa empresa" };
    await prisma.$transaction(async (tx) => {
      await tx.membership.update({ where: { id: existing.id, roleId: existing.roleId, status: existing.status }, data: { status: "DISABLED" } });
      await log(tx, "GroupAccessRevoked", existing.id);
    });
    return { ok: `${member.user.name} ya no tiene acceso a ${company.orgName}` };
  }

  const role = company.roles.find((r) => r.id === input.roleId);
  if (!role) return { error: "Elige un perfil de la lista" };
  if (existing) {
    const save = async (tx: Prisma.TransactionClient) => {
      await tx.membership.update({
        where: { id: existing.id, roleId: existing.roleId, status: existing.status },
        data: { status: "ACTIVE", ...(role.id !== existing.roleId ? { roleId: role.id, permissionsOverride: Prisma.DbNull } : {}) },
      });
      await log(tx, "GroupAccessUpdated", existing.id, { role: role.key });
    };
    // Reactivar vuelve a ocupar un cupo de la empresa destino
    if (existing.status === "DISABLED") await withSeat(targetOrgId, save, member.userId);
    else await prisma.$transaction(save);
  } else {
    await withSeat(targetOrgId, async (tx) => {
      const m = await tx.membership.create({ data: { organizationId: targetOrgId, userId: member.userId, roleId: role.id, title: member.title } });
      await log(tx, "GroupAccessGranted", m.id, { role: role.key });
    }, member.userId);
  }
  return { ok: `${member.user.name} ahora entra a ${company.orgName} como ${role.name}` };
}

/**
 * La contraseña es de la persona, no de la empresa: quien la restablece podría entrar a todas sus empresas.
 * Por eso se permite solo si quien lo hace administra usuarios en TODAS las demás empresas de esa persona
 * (también donde está desactivada, porque podrían reactivarla) y en ninguna ella tiene más acceso.
 */
export async function passwordResetScope(
  adminUserId: string, orgId: string, targetUserId: string,
): Promise<{ otherOrgIds: string[]; error?: undefined } | { error: string; otherOrgIds?: undefined }> {
  const others = await prisma.membership.findMany({ where: { userId: targetUserId, organizationId: { not: orgId } }, include: { role: true } });
  if (others.length === 0) return { otherOrgIds: [] };
  const companies = new Map((await managedCompanies(adminUserId, orgId)).map((c) => [c.orgId, c]));
  for (const m of others) {
    const company = companies.get(m.organizationId);
    if (!company) return { error: "Este usuario también pertenece a una empresa donde tú no administras usuarios: debe cambiar su contraseña él mismo" };
    if (m.role.key === "OWNER" && !company.isOwner) return { error: `En ${company.orgName} es propietario: solo otro propietario puede cambiar su contraseña` };
    if (!canGrantPermissions(company.permissions, membershipPermissions(m))) return { error: `En ${company.orgName} tiene más acceso que el tuyo: debe cambiar su contraseña él mismo` };
  }
  return { otherOrgIds: others.map((m) => m.organizationId) };
}
