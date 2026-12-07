import "dotenv/config";
import { prisma } from "@/lib/core/prisma";

/**
 * Activa la app «Impuestos y DIAN» en las organizaciones que ya usan Facturación y agrega sus permisos a los roles base
 * (Administrador y Finanzas: todo; Gerencia: ver). Idempotente.
 *   npx tsx scripts/enable-tax.ts
 */
const ROLE_PERMS: Record<string, string[]> = { ADMIN: ["tax.*"], FINANCE: ["tax.*"], MANAGEMENT: ["tax.read"] };

async function main() {
  const orgs = await prisma.organization.findMany({ select: { id: true, name: true } });
  for (const o of orgs) {
    const invoicing = await prisma.organizationModule.findFirst({ where: { organizationId: o.id, moduleKey: "invoicing", enabled: true } });
    if (!invoicing) { console.log(`· ${o.name}: sin Facturación, se omite`); continue; }
    const mod = await prisma.organizationModule.findFirst({ where: { organizationId: o.id, moduleKey: "tax" } });
    if (!mod) await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: "tax" } });
    else if (!mod.enabled) await prisma.organizationModule.update({ where: { id: mod.id }, data: { enabled: true } });
    const roles = await prisma.role.findMany({ where: { organizationId: o.id, key: { in: Object.keys(ROLE_PERMS) } } });
    for (const r of roles) {
      const add = ROLE_PERMS[r.key].filter((p) => !r.permissions.includes(p));
      if (add.length) await prisma.role.update({ where: { id: r.id }, data: { permissions: [...r.permissions, ...add] } });
    }
    console.log(`✓ ${o.name}: Impuestos y DIAN activo${roles.length ? ` · ${roles.map((r) => r.key).join(", ")} actualizados` : ""}`);
  }
}

main().finally(() => prisma.$disconnect());
