import "dotenv/config";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CustomLines } from "@/components/custom-lines";
import { CustomFieldInputs } from "@/components/custom-fields";
import { createRecord, createCustomEntity, updateRecord } from "@/lib/apps/custom-objects";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { formatFieldValue, getFieldDefs, type FieldDef } from "@/lib/core/custom-fields";
import { tenantDb } from "@/lib/core/db";
import { hasPermission, membershipPermissions } from "@/lib/core/permissions";
import { prisma } from "@/lib/core/prisma";
import { ensureBaseRoles } from "@/lib/templates/apply";

/** Builder: las líneas usan los mismos controles que la cabecera y validan igual. */
const SLUG = "test-builder-lines", MAIL = "@test-builder-lines.local";
const cleanup = async () => {
  await prisma.organization.deleteMany({ where: { slug: { startsWith: SLUG } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: MAIL } } });
};
const def = (type: string, options: unknown = []): FieldDef => ({ key: type, label: type, type, required: false, options, validation: {} });

function controls() {
  const options = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
  const defs = [def("datetime"), def("user"), def("multiselect", options), def("select", options), def("relation", { entityType: "customer" }), def("date"), def("boolean"), def("textarea"), def("email")];
  const values = { datetime: "2026-12-28T16:00:00.000Z", user: "u1", multiselect: ["b"], select: "a", relation: "c1", date: "2026-12-28", boolean: true, textarea: "nota", email: "a@b.co" };
  const users = [{ id: "u1", name: "Ana Técnica" }], relations = { customer: [{ id: "c1", name: "Clínica Norte" }] };
  const lines = renderToStaticMarkup(createElement(CustomLines, { defs, relations, users, initial: [values] }));
  const header = renderToStaticMarkup(CustomFieldInputs({ defs: defs.map((d) => ({ ...d, id: d.key })), values, users, relations })!);
  for (const [where, html] of [["líneas", lines], ["cabecera", header]]) {
    assert.match(html, /type="datetime-local"[^>]*value="2026-12-28T16:00"/, where);
    assert.match(html, /<option value="u1" selected="">Ana Técnica/, where);
    assert.match(html, /<option value="c1" selected="">Clínica Norte/, where);
    assert.match(html, /<option value="a" selected="">A/, where);
    assert.match(html, /type="date"[^>]*value="2026-12-28"/, where);
    assert.match(html, /<textarea/, where);
    assert.match(html, /type="email"/, where);
    assert.equal((html.match(/checked=""/g) ?? []).length, 2, `${where}: sí/no y opción marcada`);
  }
  // Una persona retirada no se borra sola al editar
  assert.match(renderToStaticMarkup(createElement(CustomLines, { defs, relations, users: [], initial: [values] })), /<option value="u1" selected="">Valor guardado/);
}

async function main() {
  controls();
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Test líneas", status: "ACTIVE" } });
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
    const lineOf = async (id: string) => (await db.customRecord.findFirstOrThrow({ where: { id }, include: { lines: true } })).lines[0].data as Record<string, string>;

    // Fecha y hora: se ve igual a como se registró, y guardar de nuevo no la corre
    const rec = await fresh(), lineDefs = await getFieldDefs(db, `${T}:line`);
    let line = await lineOf(rec.id);
    assert.match(formatFieldValue(lineDefs.find((d) => d.key === "inicio")!, line.inicio), /4:00\s*p/);
    await updateRecord(owner, "caso", rec.id, { nombre: "y" }, [line]);
    assert.equal((await lineOf(rec.id)).inicio, line.inicio);

    // Persona retirada: lo ya registrado se conserva, pero no se puede asignar de nuevo
    await prisma.membership.updateMany({ where: { userId: tech.user.id }, data: { status: "DISABLED" } });
    await updateRecord(owner, "caso", rec.id, { nombre: "z" }, [line]);
    line = await lineOf(rec.id);
    assert.equal(line.resp, tech.user.id);
    await assert.rejects(fresh(), /no existe/);
    await prisma.membership.updateMany({ where: { userId: tech.user.id }, data: { status: "ACTIVE" } });
    const outsider = await prisma.user.create({ data: { email: `fuera${MAIL}`, name: "fuera", passwordHash: "x" } });
    await assert.rejects(updateRecord(owner, "caso", rec.id, { nombre: "z" }, [{ resp: outsider.id }]), /no existe/);

    console.log("✓ Builder: controles y validación de las líneas");
  } finally { await cleanup(); }
}
main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
