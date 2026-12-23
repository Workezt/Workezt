import "dotenv/config";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import { installProjectFlow } from "@/lib/templates/project-flow";

/** Instala el flujo de proyectos en una empresa: tsx scripts/setup-project-flow.ts <slug> [--apply] [--approver=OWNER] */
async function main() {
  const slug = process.argv[2], apply = process.argv.includes("--apply");
  const approver = process.argv.find((a) => a.startsWith("--approver="))?.slice(11) ?? "OWNER";
  const org = await prisma.organization.findUniqueOrThrow({ where: { slug } });
  const db = tenantDb(org.id);
  const show = async () => {
    for (const wf of await db.workflow.findMany({ where: { entityType: { in: ["x:proyecto", "x:cambio_alcance"] } }, include: { states: true, transitions: true } }))
      console.log(`  ${wf.name}: ${wf.states.length} etapas, ${wf.transitions.length} pasos, ${await db.customFieldDefinition.count({ where: { entityType: wf.entityType } })} campos`);
  };
  console.log(`${org.name} (${slug}) · aprueba ${approver} (${await db.membership.count({ where: { status: "ACTIVE", role: { key: approver } } })} personas) · ${apply ? "APLICAR" : "solo revisar"}`);
  await show();
  if (apply) { await installProjectFlow({ orgId: org.id, db, actorId: null }, approver); console.log("Instalado:"); await show(); }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
