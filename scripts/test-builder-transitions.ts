import "dotenv/config";
import assert from "node:assert/strict";
import { createRecord, createCustomEntity } from "@/lib/apps/custom-objects";
import { decideApproval } from "@/lib/core/approvals";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { json, tenantDb } from "@/lib/core/db";
import { hasPermission, membershipPermissions } from "@/lib/core/permissions";
import { prisma } from "@/lib/core/prisma";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { ensureBaseRoles } from "@/lib/templates/apply";

/** Builder: un cambio de estado repetido o simultáneo se ejecuta una sola vez. */
const SLUG = "test-builder-transitions", MAIL = "@test-builder-transitions.local";
const cleanup = async () => {
  await prisma.organization.deleteMany({ where: { slug: { startsWith: SLUG } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: MAIL } } });
};

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Test líneas", status: "ACTIVE" } });
  const other = await prisma.organization.create({ data: { slug: `${SLUG}-b`, name: "Otra", status: "ACTIVE" } });
  try {
    const db = tenantDb(o.id), sys: ExecContext = { orgId: o.id, db, actorId: null };
    await ensureBaseRoles(sys);
    await prisma.role.updateMany({ where: { organizationId: o.id, key: "QUALITY" }, data: { permissions: { push: ["custom.caso.read"] } } });
    const join = async (name: string, key: string) => {
      const role = await db.role.findFirstOrThrow({ where: { key } });
      const user = await prisma.user.create({ data: { email: `${name}${MAIL}`, name, passwordHash: "x" } });
      const m = await prisma.membership.create({ data: { organizationId: o.id, userId: user.id, roleId: role.id }, include: { role: true } });
      const perms = membershipPermissions(m);
      return { ...sys, actorId: user.id, user: { ...user, isPlatformAdmin: false }, org: o, role: { id: role.id, key, name: role.name }, permissions: perms, can: (p: string) => hasPermission(perms, p), restricted: () => false, hasModule: () => true } as unknown as OrgContext;
    };
    const owner = await join("ana", "OWNER"), tech = await join("tecnico", "QUALITY");
    const T = "x:caso";
    await createCustomEntity(sys, { key: "caso", label: "Caso", labelPlural: "Casos", prefix: "ZL", hasLines: true, states: ["A", "B", "C"] });
    await createCustomEntity(sys, { key: "ajeno", label: "Ajeno", labelPlural: "Ajenos", prefix: "ZM" });
    const field = (entityType: string, key: string, type: string) => db.customFieldDefinition.create({ data: { organizationId: o.id, entityType, key, label: key, type } });
    await field(T, "nombre", "text"); await field(`${T}:line`, "inicio", "datetime"); await field(`${T}:line`, "resp", "user");
    const fresh = () => createRecord(owner, "caso", { nombre: "x" }, [{ inicio: "2026-12-28 16:00", resp: tech.user.id }]);

    // ── Transiciones ──
    const wf = (await getWorkflow(db, T))!, go = wf.transitions.find((t) => t.fromKey === "draft" && t.toKey === "s1")!, next = wf.transitions.find((t) => t.fromKey === "s1" && t.toKey === "s2")!;
    await prisma.workflowTransition.update({ where: { id: go.id }, data: { actions: json([{ type: "ADD_ACTIVITY", content: "acción única" }]) } });
    const seen = async (id: string) => ({
      status: (await db.customRecord.findFirstOrThrow({ where: { id } })).status,
      history: await db.activity.count({ where: { entityId: id, type: "TRACKING" } }),
      events: await db.domainEvent.count({ where: { entityId: id, type: "CustomRecordStatusChanged" } }),
      actions: await db.activity.count({ where: { entityId: id, content: "acción única" } }),
    });
    const once = { status: "s1", history: 1, events: 1, actions: 1 };
    // Doble clic: el segundo llega cuando el primero ya terminó
    const a = await fresh();
    assert.deepEqual(await executeTransition(owner, T, a.id, go.id, "draft"), { pendingApproval: false });
    assert.deepEqual(await executeTransition(owner, T, a.id, go.id, "draft"), { pendingApproval: false, repeated: true });
    assert.deepEqual(await seen(a.id), once);
    // Varios a la vez
    for (let i = 0; i < 5; i++) {
      const b = await fresh();
      const rs = await Promise.all([1, 2, 3].map(() => executeTransition(owner, T, b.id, go.id, "draft")));
      assert.equal(rs.filter((r) => !r.repeated).length, 1);
      assert.deepEqual(await seen(b.id), once);
    }
    // Pantalla vieja: no se confunde con un doble clic
    await executeTransition(owner, T, a.id, next.id, "s1");
    await assert.rejects(executeTransition(owner, T, a.id, go.id, "draft"), /cambió de estado mientras tanto/);
    // Sin estado en pantalla (otros llamadores) todo sigue igual
    await assert.rejects(executeTransition(owner, T, a.id, go.id), /no aplica al estado actual/);
    // Repetir tampoco se salta permisos ni objeto
    const nobody = { ...owner, can: () => false } as unknown as OrgContext;
    await assert.rejects(executeTransition(nobody, T, a.id, next.id, "s1"), /Permiso requerido/);
    await assert.rejects(executeTransition(owner, "x:ajeno", a.id, next.id, "s1"), /no encontrado/);
    await assert.rejects(executeTransition({ ...owner, orgId: other.id, db: tenantDb(other.id) } as OrgContext, T, a.id, next.id, "s1"), /no encontrado/);

    // Con aprobación, esperando en otro estado y en el mismo: una sola solicitud, y se puede decidir
    for (const pendingState of ["s2", "draft"]) {
      await prisma.workflowTransition.update({ where: { id: go.id }, data: { approval: json({ role: "QUALITY", pendingState }) } });
      const c = await fresh();
      assert.deepEqual(await executeTransition(owner, T, c.id, go.id, "draft"), { pendingApproval: true });
      assert.equal((await executeTransition(owner, T, c.id, go.id, "draft")).pendingApproval, true);
      const asked = await db.approval.findMany({ where: { entityId: c.id } });
      assert.equal(asked.length, 1, pendingState);
      await decideApproval(tech, asked[0].id, true);
      assert.equal((await seen(c.id)).status, "s1");
      assert.equal((await seen(c.id)).actions, 1);
    }
    console.log("✓ Builder: transiciones sin repetir");
  } finally { await cleanup(); }
}
main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
