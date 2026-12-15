import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { hashPassword } from "@/lib/core/auth";
import { applyTemplate, ensureBaseRoles } from "@/lib/templates/apply";
import { createWarehouse } from "@/lib/apps/stock";

/**
 * Cliente Kliniu: empresa con plantilla de distribución, bodega principal y un usuario propietario.
 * Idempotente: si la empresa ya existe, no hace nada.
 * Uso: npx tsx --env-file=.env.workezt scripts/create-kliniu.ts
 */
const SLUG = "kliniu";
const EMAIL = "ventas@kliniu.com";

async function main() {
  if (await prisma.organization.findUnique({ where: { slug: SLUG } })) {
    console.log("Kliniu ya existe; no se cambió nada.");
    return;
  }
  const o = await prisma.organization.create({
    data: {
      slug: SLUG, name: "Kliniu", legalName: "Kliniu", status: "ACTIVE", onboardingStep: 11, industry: "Distribución",
      branding: { displayName: "Kliniu" },
      settings: { platformTerms: { users: 20 } },
    },
  });
  const ctx = { orgId: o.id, db: tenantDb(o.id), actorId: null } as ExecContext;
  await prisma.subscription.create({ data: { organizationId: o.id, planKey: "enterprise", status: "TRIAL" } });
  await ensureBaseRoles(ctx);
  await createWarehouse(ctx, { code: "PRI", name: "Bodega principal" });
  await applyTemplate(ctx, "distribution");

  const existing = await prisma.user.findUnique({ where: { email: EMAIL } });
  const password = existing ? null : `Kliniu-${randomBytes(6).toString("base64url")}`;
  const user = existing ?? await prisma.user.create({
    data: { email: EMAIL, name: "Administrador Kliniu", passwordHash: await hashPassword(password!) },
  });
  const owner = await ctx.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
  await ctx.db.membership.create({ data: { organizationId: o.id, userId: user.id, roleId: owner.id, title: "Propietario" } });
  console.log(`✔ Kliniu creada · usuario ${EMAIL} · ${password ? `clave inicial: ${password}` : "el usuario ya existía: conserva su clave"}`);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
