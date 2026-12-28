/* Apps activadas después, doble clic al crear fichas y fechas imposibles. npx tsx scripts/test-module-bases.ts */
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { applyTemplate, enableModules, ensureModuleBases } from "@/lib/templates/apply";
import { createEmployee } from "@/lib/apps/hr";
import { createCustomer } from "@/lib/apps/crm";
import { createExpense } from "@/lib/apps/finance";

const rejected = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === "rejected").length;

async function main() {
  const org = await prisma.organization.create({ data: { slug: `bases-${Date.now()}`, name: "Bases SAS", status: "ACTIVE" } });
  const ctx: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: null };
  try {
    await applyTemplate(ctx, "services");
    const flows = () => ctx.db.workflow.count({ where: { entityType: { in: ["requisition", "purchase_order", "production"] } } });
    assert.equal(await flows(), 0, "la plantilla de servicios no trae Compras ni Producción");
    const keys = await enableModules(ctx, ["purchasing", "manufacturing"]);
    await ensureModuleBases(ctx, keys); await ensureModuleBases(ctx, keys);
    assert.equal(await flows(), 3, "al activarlas quedan sus tres flujos, una sola vez");
    assert.equal(await ctx.db.warehouse.count(), 1);
    console.log("✓ Activar Compras y Producción después instala sus flujos y bodega una sola vez");

    const e = { name: "Ana", position: "Auxiliar", hireDate: new Date("2026-01-15T00:00:00Z"), documentNumber: "1.023.456" };
    assert.equal(rejected(await Promise.allSettled([1, 2, 3].map(() => createEmployee(ctx, { ...e })))), 2);
    const c = { name: "Cliente SAS", taxId: "901777888" };
    assert.equal(rejected(await Promise.allSettled([1, 2, 3].map(() => createCustomer(ctx, { ...c })))), 2);
    console.log("✓ Triple clic crea un solo colaborador y un solo cliente");

    await assert.rejects(createEmployee(ctx, { ...e, documentNumber: "999888", birthDate: new Date("2020-01-01T00:00:00Z") }), /menos de 14 años/);
    await assert.rejects(createExpense(ctx, { spentOn: "2026-02-31", category: "rent", amount: 100, vendor: "x" }), /Fecha inválida/);
    await assert.rejects(createExpense(ctx, { spentOn: "2026-02-28", category: "rent", amount: 0, vendor: "x" }), /mayor que cero/);
    console.log("✓ Rechaza fechas imposibles, gastos en cero y edades imposibles");
  } finally { await prisma.organization.delete({ where: { id: org.id } }); await prisma.$disconnect(); }
}
main().catch((e) => { console.error(e); process.exit(1); });
