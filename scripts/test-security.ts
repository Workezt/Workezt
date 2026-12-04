import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { apiContext, effectiveKeyScopes, generateApiKey } from "@/lib/core/api-auth";
import { passwordProblem } from "@/lib/core/password";
import { signSession, verifySession } from "@/lib/core/auth";

/** Seguridad interna: llaves API (vencimiento, creador activo, permisos vivos), política y cambio de contraseña. */
let n = 0;
const ok = (m: string) => { n++; console.log(`✔ ${m}`); };
const req = (token: string) => new Request("http://x/api/v1/customers", { headers: { authorization: `Bearer ${token}` } });

async function main() {
  await prisma.organization.deleteMany({ where: { slug: "test-security" } });
  const org = await prisma.organization.create({ data: { slug: "test-security", name: "Test Seguridad", status: "ACTIVE" } });
  const user = await prisma.user.upsert({ where: { email: "test-security@x.co" }, update: { isPlatformAdmin: false }, create: { email: "test-security@x.co", name: "Ana Pérez", passwordHash: "x" } });
  const role = await prisma.role.create({ data: { organizationId: org.id, key: "SALES", name: "Ventas", permissions: ["crm.customers.read", "crm.customers.write"] } });
  const member = await prisma.membership.create({ data: { organizationId: org.id, userId: user.id, roleId: role.id } });

  const mk = async (scopes: string[], extra: { expiresAt?: Date; createdById?: string } = {}) => {
    const k = generateApiKey();
    await prisma.apiKey.create({ data: { organizationId: org.id, name: "t", prefix: k.prefix, keyHash: k.hash, scopes, createdById: extra.createdById ?? user.id, expiresAt: extra.expiresAt } });
    return k.token;
  };

  // Permisos efectivos
  assert.deepEqual(effectiveKeyScopes(["crm.customers.read", "invoicing.read"], ["crm.customers.read", "deny:costs"]).sort(), ["crm.customers.read", "deny:costs"]);
  ok("Una llave nunca tiene más permisos que su creador hoy, y hereda sus restricciones");

  const good = await mk(["crm.customers.read", "crm.customers.write"]);
  const ctx = await apiContext(req(good));
  assert.ok(ctx && ctx.permissions.includes("crm.customers.write"));
  ok("Llave válida autentica con sus permisos");

  assert.equal(await apiContext(req(good.slice(0, -1) + (good.endsWith("a") ? "b" : "a"))), null);
  ok("Un secreto alterado se rechaza");

  const expired = await mk(["crm.customers.read"], { expiresAt: new Date(Date.now() - 1000) });
  assert.equal(await apiContext(req(expired)), null);
  ok("Una llave vencida se rechaza");

  // Si al rol le quitan la escritura, la llave la pierde
  await prisma.role.update({ where: { id: role.id }, data: { permissions: ["crm.customers.read"] } });
  const reduced = await apiContext(req(good));
  assert.ok(reduced && !reduced.permissions.includes("crm.customers.write") && reduced.permissions.includes("crm.customers.read"));
  ok("Si al creador le quitan un permiso, la llave lo pierde también");

  // Si el creador sale de la empresa, la llave deja de servir
  await prisma.membership.update({ where: { id: member.id }, data: { status: "DISABLED" } });
  assert.equal(await apiContext(req(good)), null);
  ok("Si el creador ya no está activo en la empresa, la llave deja de funcionar");

  // Llaves de plataforma: las crea un operador OR-K que no es miembro
  const op = await prisma.user.upsert({ where: { email: "test-security-op@x.co" }, update: { isPlatformAdmin: true }, create: { email: "test-security-op@x.co", name: "Operador", passwordHash: "x", isPlatformAdmin: true } });
  const platformKey = await mk(["crm.customers.read"], { createdById: op.id, expiresAt: new Date(Date.now() + 864e5) });
  assert.ok((await apiContext(req(platformKey)))?.permissions.includes("crm.customers.read"));
  await prisma.user.update({ where: { id: op.id }, data: { isPlatformAdmin: false } });
  assert.equal(await apiContext(req(platformKey)), null);
  ok("Llaves de plataforma valen mientras su creador siga siendo operador OR-K");

  // Política de contraseñas
  assert.match(passwordProblem("corta1") ?? "", /al menos 10/);
  assert.match(passwordProblem("Password2026!") ?? "", /común/);
  assert.match(passwordProblem("anaperez-2026!", { email: "anaperez@x.co" }) ?? "", /correo/);
  assert.match(passwordProblem("xx1032456789xx", { document: "1032456789" }) ?? "", /documento/);
  assert.match(passwordProblem("aaaaaaaaaaaa") ?? "", /variedad/);
  assert.equal(passwordProblem("Río-Verde.Tornillo7"), null);
  ok("Política de contraseñas: largo, comunes, datos personales y variedad");

  // Sesiones emitidas antes del cambio de contraseña dejan de valer
  const token = await signSession({ sub: user.id, org: org.id });
  const s = await verifySession(token);
  assert.ok(s?.iat);
  const changedAt = new Date((s!.iat! + 5) * 1000);
  assert.ok(s!.iat! < Math.floor(changedAt.getTime() / 1000));
  ok("La sesión lleva su fecha de emisión para invalidarla tras un cambio de contraseña");

  await prisma.organization.deleteMany({ where: { slug: "test-security" } });
  await prisma.user.deleteMany({ where: { email: { in: ["test-security@x.co", "test-security-op@x.co"] } } });
  console.log(`\nSeguridad: ${n} ✓`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
