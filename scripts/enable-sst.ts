import "dotenv/config";
import { prisma } from "@/lib/core/prisma";

/**
 * Activa la app SG-SST en todas las organizaciones existentes y agrega sus permisos a los roles base
 * (Administrador: todo, incluida la información confidencial; Calidad: ver y diligenciar; Gerencia y Producción: ver).
 * La información confidencial (sst.confidential) se asigna a mano solo a quien la necesita (responsable del SG-SST). Idempotente: se puede correr varias veces.
 *   npx tsx scripts/enable-sst.ts
 */
const ROLE_PERMS: Record<string, string[]> = {
  ADMIN: ["sst.*"],
  QUALITY: ["sst.read", "sst.write"],
  MANAGEMENT: ["sst.read"],
  PRODUCTION: ["sst.read"],
};

async function main() {
  const orgs = await prisma.organization.findMany({ select: { id: true, name: true } });
  for (const o of orgs) {
    const mod = await prisma.organizationModule.findFirst({ where: { organizationId: o.id, moduleKey: "sst" } });
    if (!mod) await prisma.organizationModule.create({ data: { organizationId: o.id, moduleKey: "sst" } });
    else if (!mod.enabled) await prisma.organizationModule.update({ where: { id: mod.id }, data: { enabled: true } });
    const roles = await prisma.role.findMany({ where: { organizationId: o.id, key: { in: Object.keys(ROLE_PERMS) } } });
    for (const r of roles) {
      const add = ROLE_PERMS[r.key].filter((p) => !r.permissions.includes(p));
      if (add.length) await prisma.role.update({ where: { id: r.id }, data: { permissions: [...r.permissions, ...add] } });
    }
    console.log(`✓ ${o.name}: SG-SST activo${roles.length ? ` · ${roles.map((r) => r.key).join(", ")} actualizados` : ""}`);
  }
}

main().finally(() => prisma.$disconnect());
