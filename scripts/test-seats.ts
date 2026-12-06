import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { seatUsage, withSeat } from "@/lib/core/seats";
import { ensureBaseRoles } from "@/lib/templates/apply";
import { createEmployee } from "@/lib/apps/hr";

/** Cupo de usuarios por empresa: alta, simultaneidad, desactivados, portal de RRHH y cupo sin definir. */
const SLUG = "test-seats", MAIL = "@test-seats.example";
async function cleanup() {
  const orgs = await prisma.organization.findMany({ where: { slug: SLUG } });
  for (const { id } of orgs) for (const m of ["employee", "domainEvent", "auditLog"] as const) await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({ where: { organizationId: id } });
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: { endsWith: MAIL } } });
}
async function main() {
  await cleanup();
  const org = await prisma.organization.create({ data: { slug: SLUG, name: "Cupos", status: "ACTIVE", settings: { platformTerms: { users: 2 } } } });
  const ctx: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: null };
  await ensureBaseRoles(ctx);
  const role = await ctx.db.role.findFirstOrThrow({ where: { key: "VIEWER" } });
  const add = (n: string) => withSeat(org.id, async (tx) => {
    const u = await tx.user.create({ data: { email: n + MAIL, name: n, passwordHash: "x" } });
    return tx.membership.create({ data: { organizationId: org.id, userId: u.id, roleId: role.id } });
  });
  const a = await add("a");
  const race = await Promise.allSettled(["b", "c", "d"].map(add));
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1, "tres altas a la vez: solo entra la del último cupo");
  assert.equal(await prisma.user.count({ where: { email: { endsWith: MAIL } } }), 2, "lo rechazado no deja cuentas sueltas");
  await assert.rejects(() => createEmployee(ctx, { name: "Eva", email: "eva" + MAIL, documentNumber: "123", position: "Auxiliar", hireDate: new Date(), createAccount: true }), /Cupo de usuarios completo \(2 de 2\)/);
  await createEmployee(ctx, { name: "Sin acceso", documentNumber: "456", position: "Auxiliar", hireDate: new Date() }); // una ficha sin acceso no ocupa cupo
  await prisma.membership.update({ where: { id: a.id }, data: { status: "DISABLED" } });
  assert.equal((await seatUsage(org.id)).used, 1, "desactivar libera el cupo");
  await createEmployee(ctx, { name: "Eva", email: "eva" + MAIL, documentNumber: "123", position: "Auxiliar", hireDate: new Date(), createAccount: true });
  await assert.rejects(() => withSeat(org.id, (tx) => tx.membership.update({ where: { id: a.id }, data: { status: "ACTIVE" } })), /Cupo/);
  await prisma.organization.update({ where: { id: org.id }, data: { settings: {} } });
  assert.deepEqual(await seatUsage(org.id), { used: 2, limit: null, full: false }, "sin cupo definido no hay tope");
  console.log("✓ Cupo de usuarios: todos los escenarios");
}
main().then(cleanup).catch(async (e) => { console.error(e); await cleanup(); process.exit(1); }).finally(() => prisma.$disconnect());
