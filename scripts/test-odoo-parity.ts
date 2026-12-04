import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { ensureBaseRoles, applyTemplate } from "@/lib/templates/apply";
import { createWarehouse, qtyAt } from "@/lib/apps/stock";
import { createProduct } from "@/lib/apps/inventory";
import { createBom, createProduction, produce, unbuild, unbuiltQty } from "@/lib/apps/manufacturing";
import { createRequisition, requisitionEstimate, rfqFromRequisition } from "@/lib/apps/purchasing";
import { createSalesOrder } from "@/lib/apps/sales-orders";
import { createCustomer, customerTags, normalizeTags, updateCustomer } from "@/lib/apps/crm";
import { requestApproval } from "@/lib/core/approvals";
import { applyStatus, executeTransition, getWorkflow } from "@/lib/core/workflow";
import { runReplenishment } from "@/lib/apps/replenishment";

/**
 * Funciones traídas de la personalización de Odoo (gcinternational1):
 * RQ con costo estimado, aprobaciones que se anulan al cambiar de estado, campaña en el pedido,
 * prioridad de reabastecimiento, etiquetas de cliente, desarmado y habilidades.
 */
let n = 0;
const ok = (m: string) => { n++; console.log(`✔ ${m}`); };

async function rejects(p: Promise<unknown>, re: RegExp, m: string) {
  await assert.rejects(p, (e: Error) => re.test(e.message), m);
  ok(m);
}

async function main() {
  await prisma.organization.deleteMany({ where: { slug: "test-odoo-parity" } });
  const o = await prisma.organization.create({ data: { slug: "test-odoo-parity", name: "Test Odoo", status: "ACTIVE" } });
  const u = await prisma.user.upsert({ where: { email: "test-f1@x.co" }, update: {}, create: { email: "test-f1@x.co", name: "Tester", passwordHash: "x" } });
  const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: u.id };
  await ensureBaseRoles(base);
  const ctx = { ...base, user: { ...u, isPlatformAdmin: false }, role: { id: "x", key: "OWNER", name: "x" }, can: () => true, restricted: () => false, hasModule: () => true } as unknown as OrgContext;
  const plt = await createWarehouse(ctx, { code: "PLT", name: "Planta" });
  await applyTemplate(ctx, "manufacturing");
  const sup = await ctx.db.supplier.create({ data: { organizationId: o.id, name: "Resinas SAS" } });

  // 1) RQ: costo estimado por línea, total y paso a SdC
  const resin = await createProduct(ctx, { sku: "PP", name: "Polipropileno", cost: 0, stock: 0, defaultSupplierId: sup.id });
  const rq = await createRequisition(ctx, {
    area: "Inyección", warehouseId: plt.id,
    lines: [{ productId: resin.id, description: "Polipropileno", quantity: 10, unitPrice: 7000 }, { description: "Guantes", quantity: 4, unitPrice: 2500 }],
  });
  const rqLines = await ctx.db.requisitionLine.findMany({ where: { requisitionId: rq.id } });
  assert.equal(requisitionEstimate(rqLines), 80000);
  ok("RQ guarda el costo estimado por línea y calcula el total (10×7.000 + 4×2.500 = 80.000)");
  await applyStatus(ctx, "requisition", rq.id, "approved", "prueba");
  const po = await rfqFromRequisition(ctx, rq.id, sup.id);
  const poLines = await ctx.db.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
  assert.deepEqual(poLines.map((l) => Number(l.unitPrice)).sort(), [2500, 7000]);
  ok("La SdC toma el costo estimado de la RQ cuando el producto no tiene costo");

  // 2) Aprobaciones: se anulan si el documento cambia de estado por otra vía
  const rq2 = await createRequisition(ctx, { lines: [{ description: "Tornillos", quantity: 1 }] });
  await applyStatus(ctx, "requisition", rq2.id, "submitted", "prueba");
  const ap = await requestApproval(ctx, { entityType: "requisition", entityId: rq2.id, requiredRoleKey: "OWNER", reason: "Aprobar RQ", onApproveState: "approved", onRejectState: "draft" });
  await applyStatus(ctx, "requisition", rq2.id, "canceled", "Cancelada por el solicitante");
  const apAfter = await ctx.db.approval.findUniqueOrThrow({ where: { id: ap.id } });
  assert.equal(apAfter.status, "CANCELED");
  ok("Una aprobación pendiente se anula cuando el documento cambia de estado (Reset approval entries)");
  // y el flujo con aprobación del workflow sigue funcionando: la transición crea su aprobación pendiente
  const wf = await getWorkflow(ctx.db, "purchase_order");
  const withApproval = wf?.transitions.find((t) => t.approval);
  if (withApproval) {
    const big = await ctx.db.purchaseOrder.update({ where: { id: po.id }, data: { status: withApproval.fromKey === "*" ? po.status : withApproval.fromKey, total: 999_999_999 } });
    const r = await executeTransition(ctx, "purchase_order", big.id, withApproval.id).catch(() => null);
    if (r?.pendingApproval) {
      assert.equal(await ctx.db.approval.count({ where: { entityId: big.id, status: "PENDING" } }), 1);
      ok("Una transición con aprobación deja su aprobación pendiente (no se autoanula)");
    }
  }

  // 3) Campaña en el pedido de venta
  const campaign = await ctx.db.campaign.create({ data: { organizationId: o.id, name: "Black Friday", sellerId: u.id } });
  const cust = await createCustomer(ctx, { name: "Distribuidora Uno", tags: "Mayorista, VIP, mayorista ,  " });
  const tank = await createProduct(ctx, { sku: "TQ", name: "Tanque", price: 100000, stock: 0 });
  const so = await createSalesOrder(ctx, { customerId: cust.id, warehouseId: plt.id, campaignId: campaign.id, lines: [{ productId: tank.id, description: "Tanque", quantity: 1, unitPrice: 100000, taxRate: 19 }] });
  assert.equal((await ctx.db.salesOrder.findUniqueOrThrow({ where: { id: so.id } })).campaignId, campaign.id);
  ok("El pedido de venta queda atribuido a su campaña");
  await rejects(createSalesOrder(ctx, { customerId: cust.id, warehouseId: plt.id, campaignId: "no-existe", lines: [{ productId: tank.id, description: "Tanque", quantity: 1, unitPrice: 1, taxRate: 19 }] }), /Campaña no encontrada/, "No se acepta una campaña de otra empresa o inexistente");

  // 4) Etiquetas de cliente
  assert.deepEqual(cust.tags, ["Mayorista", "VIP"]);
  assert.deepEqual(normalizeTags(["  a ", "A", "b"]), ["a", "b"]);
  ok("Etiquetas: se limpian, recortan y deduplican sin distinguir mayúsculas");
  await createCustomer(ctx, { name: "Tienda Dos", tags: "VIP" });
  assert.deepEqual((await customerTags(ctx)).map((t) => `${t.tag}:${t.n}`), ["VIP:2", "Mayorista:1"]);
  assert.equal(await ctx.db.customer.count({ where: { tags: { has: "VIP" } } }), 2);
  ok("Etiquetas en uso ordenadas por frecuencia y filtro por etiqueta");
  await updateCustomer(ctx, cust.id, { name: "Distribuidora Uno" });
  assert.deepEqual((await ctx.db.customer.findUniqueOrThrow({ where: { id: cust.id } })).tags, ["Mayorista", "VIP"]);
  ok("Editar sin enviar etiquetas (importación/API) no las borra");

  // 5) Prioridad de reabastecimiento: se ejecuta primero lo más prioritario
  const a = await createProduct(ctx, { sku: "A", name: "Producto A", cost: 1, stock: 0, defaultSupplierId: sup.id });
  const b = await createProduct(ctx, { sku: "B", name: "Producto B", cost: 1, stock: 0, defaultSupplierId: sup.id });
  await ctx.db.reorderRule.create({ data: { organizationId: o.id, productId: a.id, locationId: plt.stockLocationId!, minQty: 1, maxQty: 5, trigger: "MANUAL", priority: 0 } });
  await ctx.db.reorderRule.create({ data: { organizationId: o.id, productId: b.id, locationId: plt.stockLocationId!, minQty: 1, maxQty: 5, trigger: "MANUAL", priority: 3 } });
  const res = await runReplenishment(ctx, { manual: true, productIds: [a.id, b.id] });
  assert.deepEqual(res.map((r) => r.product), ["Producto B", "Producto A"]);
  ok("Reabastecimiento: la regla 'Muy alta' se ejecuta antes que la 'Baja'");

  // 6) Desarmar
  const lam = await createProduct(ctx, { sku: "LAM", name: "Lámina", cost: 10, stock: 20 });
  const kit = await createProduct(ctx, { sku: "TQ2", name: "Tanque armado", price: 1 });
  await createBom(ctx, { productId: kit.id, lines: [{ componentId: lam.id, quantity: 2 }] });
  const mo = await createProduction(ctx, { productId: kit.id, quantity: 3, warehouseId: plt.id });
  const pwf = await getWorkflow(ctx.db, "production");
  await executeTransition(ctx, "production", mo.id, pwf!.transitions.find((t) => t.toKey === "confirmed")!.id);
  await produce(ctx, mo.id, 3);
  const loc = plt.stockLocationId!;
  assert.equal(await qtyAt(ctx, lam.id, loc), 14);
  assert.equal(await qtyAt(ctx, kit.id, loc), 3);
  const des = await unbuild(ctx, mo.id, 2);
  assert.match(des.number, /DES/);
  assert.equal(await qtyAt(ctx, kit.id, loc), 1);
  assert.equal(await qtyAt(ctx, lam.id, loc), 18);
  assert.equal(await unbuiltQty(ctx, mo.id, kit.id), 2);
  ok("Desarmar 2 tanques: sale el terminado y vuelven 4 láminas");
  await rejects(unbuild(ctx, mo.id, 2), /Solo se pueden desarmar 1/, "No se desarma más de lo producido menos lo ya desarmado");

  // 7) Habilidades: categoría + nombre únicos por colaborador y aislamiento por empresa
  const emp = await ctx.db.employee.create({ data: { organizationId: o.id, name: "Operaria" } });
  await ctx.db.employeeSkill.create({ data: { organizationId: o.id, employeeId: emp.id, category: "Máquinas", name: "Inyectora 250T", level: 4 } });
  await assert.rejects(ctx.db.employeeSkill.create({ data: { organizationId: o.id, employeeId: emp.id, category: "Máquinas", name: "Inyectora 250T", level: 2 } }));
  const other = tenantDb("otra-empresa");
  assert.equal(await other.employeeSkill.count(), 0);
  ok("Habilidades: sin duplicados por colaborador y aisladas por empresa");

  await prisma.organization.deleteMany({ where: { slug: "test-odoo-parity" } });
  console.log(`\nParidad Odoo: ${n} ✓`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
