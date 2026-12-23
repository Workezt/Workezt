import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { membershipPermissions } from "@/lib/core/permissions";
import { managedCompanies, passwordResetScope, setGroupAccess } from "@/lib/core/group-access";

/** Grupo empresarial: un administrador da a su gente acceso a otras empresas que también administra, y a ninguna más. */
const SLUGS = ["test-grupo-a", "test-grupo-b", "test-grupo-c"];
const MAILS = ["admin@test-grupo.co", "ana@test-grupo.co", "jefe@test-grupo.co"];

async function cleanup() {
  const orgs = await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } });
  const w = { where: { organizationId: { in: orgs.map((o) => o.id) } } };
  await prisma.auditLog.deleteMany(w);
  await prisma.membership.deleteMany(w);
  await prisma.role.deleteMany(w);
  await prisma.organization.deleteMany({ where: { slug: { in: SLUGS } } });
  await prisma.user.deleteMany({ where: { email: { in: MAILS } } });
}

async function company(slug: string, name: string) {
  const org = await prisma.organization.create({ data: { slug, name, status: "ACTIVE" } });
  const role = (key: string, perms: string[]) => prisma.role.create({ data: { organizationId: org.id, key, name: key, permissions: perms } });
  return { org, owner: await role("OWNER", ["*"]), admin: await role("ADMIN", ["org.*", "crm.*", "sales.*"]), seller: await role("SELLER", ["crm.*"]) };
}

async function main() {
  await cleanup();
  const [A, B, C] = [await company(SLUGS[0], "Grupo A"), await company(SLUGS[1], "Grupo B"), await company(SLUGS[2], "Grupo C")];
  const user = (email: string) => prisma.user.create({ data: { email, name: email.split("@")[0], passwordHash: "x" } });
  const [admin, ana, jefe] = [await user(MAILS[0]), await user(MAILS[1]), await user(MAILS[2])];
  const join = (orgId: string, userId: string, roleId: string) => prisma.membership.create({ data: { organizationId: orgId, userId, roleId }, include: { role: true } });

  // admin administra A y B; en C solo vende. ana es vendedora en A. jefe es propietario en B.
  const adminA = await join(A.org.id, admin.id, A.admin.id);
  await join(B.org.id, admin.id, B.admin.id);
  await join(C.org.id, admin.id, C.seller.id);
  const anaA = await join(A.org.id, ana.id, A.seller.id);
  const jefeA = await join(A.org.id, jefe.id, A.seller.id);
  await join(B.org.id, jefe.id, B.owner.id);

  const ctx = { orgId: A.org.id, actorId: admin.id, user: { id: admin.id }, org: { name: "Grupo A" }, role: { key: "ADMIN" }, permissions: membershipPermissions(adminA) };

  // Solo aparecen las empresas que administra (B), nunca C ni la propia
  const managed = await managedCompanies(admin.id, A.org.id);
  assert.deepEqual(managed.map((c) => c.orgName), ["Grupo B"]);
  assert.ok(!managed[0].roles.some((r) => r.key === "OWNER"), "un administrador no ofrece el perfil Propietario");

  // Dar acceso a B
  let r = await setGroupAccess(ctx, { memberId: anaA.id, orgId: B.org.id, roleId: B.seller.id });
  assert.ok(r.ok, r.error);
  const inB = () => prisma.membership.findUnique({ where: { organizationId_userId: { organizationId: B.org.id, userId: ana.id } }, include: { role: true } });
  assert.equal((await inB())?.role.key, "SELLER");
  assert.equal(await prisma.auditLog.count({ where: { organizationId: B.org.id, action: "GroupAccessGranted" } }), 1, "queda en la auditoría de la empresa destino");

  // Cambiar perfil
  r = await setGroupAccess(ctx, { memberId: anaA.id, orgId: B.org.id, roleId: B.admin.id });
  assert.ok(r.ok, r.error);
  assert.equal((await inB())?.role.key, "ADMIN");

  // Quitar y volver a dar
  r = await setGroupAccess(ctx, { memberId: anaA.id, orgId: B.org.id, revoke: true });
  assert.ok(r.ok, r.error);
  assert.equal((await inB())?.status, "DISABLED");
  r = await setGroupAccess(ctx, { memberId: anaA.id, orgId: B.org.id, roleId: B.seller.id });
  assert.ok(r.ok, r.error);
  assert.equal((await inB())?.status, "ACTIVE");

  // Contraseña: se puede si administra todas las empresas de la persona
  let p = await passwordResetScope(admin.id, A.org.id, ana.id);
  assert.deepEqual(p.otherOrgIds, [B.org.id]);
  p = await passwordResetScope(admin.id, A.org.id, jefe.id);
  assert.match(p.error ?? "", /propietario/, "no a quien es propietario en otra empresa");
  // ...y no si está en una que no administra, aunque allí esté desactivada
  const anaC = await join(C.org.id, ana.id, C.seller.id);
  p = await passwordResetScope(admin.id, A.org.id, ana.id);
  assert.match(p.error ?? "", /no administras/);
  await prisma.membership.update({ where: { id: anaC.id }, data: { status: "DISABLED" } });
  p = await passwordResetScope(admin.id, A.org.id, ana.id);
  assert.match(p.error ?? "", /no administras/);
  await prisma.membership.delete({ where: { id: anaC.id } });

  // Nunca a una empresa que no administra
  r = await setGroupAccess(ctx, { memberId: anaA.id, orgId: C.org.id, roleId: C.seller.id });
  assert.equal(r.error, "No administras usuarios en esa empresa");
  assert.equal(await prisma.membership.count({ where: { organizationId: C.org.id, userId: ana.id } }), 0);

  // Perfiles de otra empresa no sirven (roleId de A usado en B)
  r = await setGroupAccess(ctx, { memberId: anaA.id, orgId: B.org.id, roleId: A.seller.id });
  assert.equal(r.error, "Elige un perfil de la lista");
  // Nadie asigna Propietario sin serlo
  r = await setGroupAccess(ctx, { memberId: anaA.id, orgId: B.org.id, roleId: B.owner.id });
  assert.equal(r.error, "Elige un perfil de la lista");

  // Un propietario en B no puede ser rebajado ni quitado por un administrador
  r = await setGroupAccess(ctx, { memberId: jefeA.id, orgId: B.org.id, revoke: true });
  assert.match(r.error ?? "", /propietario/);

  // Ni a sí mismo, ni a alguien de otra empresa
  r = await setGroupAccess(ctx, { memberId: adminA.id, orgId: B.org.id, roleId: B.seller.id });
  assert.equal(r.error, "No puedes cambiar tu propio acceso");
  const someoneInC = await prisma.membership.findFirstOrThrow({ where: { organizationId: C.org.id } });
  r = await setGroupAccess(ctx, { memberId: someoneInC.id, orgId: B.org.id, roleId: B.seller.id });
  assert.equal(r.error, "Esa persona no pertenece a esta empresa");

  // Cupo lleno en la empresa destino
  await prisma.membership.deleteMany({ where: { organizationId: B.org.id, userId: ana.id } });
  await prisma.organization.update({ where: { id: B.org.id }, data: { settings: { platformTerms: { users: 2 } } } });
  await assert.rejects(setGroupAccess(ctx, { memberId: anaA.id, orgId: B.org.id, roleId: B.seller.id }), /Cupo de usuarios completo/);

  await cleanup();
  console.log("✓ test-group-access: acceso entre empresas del grupo");
}

main().catch(async (e) => { console.error(e); await cleanup().catch(() => {}); process.exit(1); }).finally(() => prisma.$disconnect());
