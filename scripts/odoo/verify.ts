/**
 * Compara Odoo con Workezt para una empresa sincronizada: cantidades, totales y existencias.
 * Uso: npx tsx --env-file=.env.workezt --env-file=.env.odoo scripts/odoo/verify.ts [--org kliniu]
 */
import { odoo, readAll } from "@/lib/integrations/odoo/client";
import { prisma } from "@/lib/core/prisma";

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  const org = await prisma.organization.findUniqueOrThrow({ where: { slug: arg("--org") ?? "kliniu" } });
  const state = await prisma.externalSync.findUniqueOrThrow({ where: { organizationId_system: { organizationId: org.id, system: "odoo" } } });
  const since = state.since, orgId = org.id;
  const count = (model: string, domain: unknown[]) => odoo<number>(model, "search_count", [domain], { context: { active_test: false } });
  const sumOdoo = async (model: string, domain: unknown[], field: string) => (await readAll<R>(model, domain, [field])).reduce((a, r) => a + (Number(r[field]) || 0), 0);
  const soDomain = [["date_order", ">=", since], ["state", "in", ["sale", "done", "cancel"]]];
  const moveDomain = (t: string[]) => [["move_type", "in", t], ["invoice_date", ">=", since], ["state", "!=", "draft"]];
  const dec = (v: unknown) => Number(v ?? 0);

  const checks: [string, number, number][] = [
    ["Productos", await count("product.product", []), await prisma.product.count({ where: { organizationId: orgId, sku: { not: "" } } })],
    ["Pedidos de venta", await count("sale.order", soDomain), await prisma.salesOrder.count({ where: { organizationId: orgId } })],
    ["Total ventas (no anuladas)", Math.round(await sumOdoo("sale.order", [["date_order", ">=", since], ["state", "in", ["sale", "done"]]], "amount_total")),
      Math.round(dec((await prisma.salesOrder.aggregate({ where: { organizationId: orgId, status: { not: "canceled" } }, _sum: { total: true } }))._sum.total))],
    ["Órdenes de compra", await count("purchase.order", [["date_order", ">=", since]]), await prisma.purchaseOrder.count({ where: { organizationId: orgId } })],
    ["Facturas de cliente", await count("account.move", moveDomain(["out_invoice", "out_refund"])), await prisma.invoice.count({ where: { organizationId: orgId } })],
    ["Facturas de proveedor", await count("account.move", moveDomain(["in_invoice", "in_refund"])), await prisma.bill.count({ where: { organizationId: orgId } })],
    ["Órdenes de producción", await count("mrp.production", [["date_start", ">=", since]]), await prisma.productionOrder.count({ where: { organizationId: orgId } })],
    ["Listas de materiales", await count("mrp.bom", []), await prisma.bom.count({ where: { organizationId: orgId } })],
    ["Existencias (suma)", Math.round(await sumOdoo("stock.quant", [["location_id.usage", "=", "internal"]], "quantity")),
      Math.round(dec((await prisma.stockQuant.aggregate({ where: { organizationId: orgId }, _sum: { quantity: true } }))._sum.quantity))],
  ];
  console.log(`\n${org.name}: Odoo → Workezt (historial desde ${since}; último cursor ${state.cursor ?? "—"} UTC)`);
  for (const [label, a, b] of checks) console.log(`  ${a === b ? "✔" : "✖"} ${label.padEnd(28)} Odoo ${a.toLocaleString("es-CO").padStart(14)}   Workezt ${b.toLocaleString("es-CO").padStart(14)}`);
  if (state.lastError) console.log(`\n  Último error: ${state.lastError}`);
  await prisma.$disconnect();
}
main().catch((e) => { console.error("✖", e.message); process.exit(1); });
