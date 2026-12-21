import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { seatUsage, withSeat } from "@/lib/core/seats";
import { ensureBaseRoles } from "@/lib/templates/apply";
import { createEmployee } from "@/lib/apps/hr";

/** Cupo de usuarios por empresa: alta, simultaneidad, desactivados, portal de RRHH y cupo sin definir. */
const SLUG = "test-seats", MAIL = "@test-seats.example", GROUP = ["test-seats-g1", "test-seats-g2", "test-seats-x"];
async function cleanup() {
  const orgs = await prisma.organization.findMany({ where: { slug: { in: [SLUG, ...GROUP] } } });
  for (const { id } of orgs) for (const m of ["employee", "domainEvent", "auditLog"] as const) await (prisma[m] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({ where: { organizationId: id } });
  for (const { id } of orgs) { await prisma.membership.deleteMany({ where: { organizationId: id } }); await prisma.role.deleteMany({ where: { organizationId: id } }); }
  await prisma.organization.deleteMany({ where: { slug: { in: [SLUG, ...GROUP] } } });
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
  const free = await seatUsage(org.id);
  assert.deepEqual({ used: free.used, limit: free.limit, full: free.full }, { used: 2, limit: null, full: false }, "sin cupo definido no hay tope");

  // ── Cupo compartido de un grupo empresarial: cada persona cuenta una vez en todo el grupo ──
  const pool = { seatPool: { key: "grupo-prueba", users: 3 }, platformTerms: { users: 1 } };
  const [g1, g2] = await Promise.all(GROUP.slice(0, 2).map((slug) => prisma.organization.create({ data: { slug, name: slug, status: "ACTIVE", settings: pool } })));
  const other = await prisma.organization.create({ data: { slug: GROUP[2], name: "Fuera del grupo", status: "ACTIVE", settings: { seatPool: { key: "otro-grupo", users: 1 } } } });
  const roleOf = async (id: string) => { await ensureBaseRoles({ orgId: id, db: tenantDb(id), actorId: null }); return prisma.role.findFirstOrThrow({ where: { organizationId: id, key: "VIEWER" } }); };
  const [r1, r2, rx] = [await roleOf(g1.id), await roleOf(g2.id), await roleOf(other.id)];
  const grant = (orgId: string, roleId: string, userId: string) => withSeat(orgId, (tx) => tx.membership.create({ data: { organizationId: orgId, userId, roleId } }), userId);
  const person = (n: string) => prisma.user.create({ data: { email: `g-${n}${MAIL}`, name: n, passwordHash: "x" } });
  const [p1, p2, p3, p4] = [await person("1"), await person("2"), await person("3"), await person("4")];
  await grant(g1.id, r1.id, p1.id);
  await grant(g1.id, r1.id, p2.id); // pasa el cupo propio (1): manda el del grupo (3)
  await grant(g2.id, r2.id, p1.id); // la misma persona en otra empresa del grupo no gasta cupo
  await grant(g2.id, r2.id, p3.id);
  const u = await seatUsage(g2.id);
  assert.deepEqual({ used: u.used, limit: u.limit, full: u.full, companies: u.pool?.companies }, { used: 3, limit: 3, full: true, companies: 2 });
  await assert.rejects(() => grant(g2.id, r2.id, p4.id), /Cupo de usuarios del grupo completo \(3 de 3\)/);
  await grant(g2.id, r2.id, p2.id); // ya ocupa cupo en el grupo: aunque esté lleno, puede entrar a otra empresa del grupo
  await grant(other.id, rx.id, p4.id); // otro grupo lleva su propia cuenta
  await assert.rejects(() => grant(other.id, rx.id, p3.id), /grupo completo \(1 de 1\)/);
  console.log("✓ Cupo de usuarios: todos los escenarios, incluido el cupo compartido del grupo");
}
main().then(cleanup).catch(async (e) => { console.error(e); await cleanup(); process.exit(1); }).finally(() => prisma.$disconnect());
