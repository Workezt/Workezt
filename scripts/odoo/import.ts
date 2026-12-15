/**
 * Conecta una empresa de Workezt con Odoo y hace la copia inicial. Desde ahí, la tarea programada
 * /api/cron/odoo trae cada pocos minutos solo lo que cambió en Odoo (ver lib/integrations/odoo).
 *
 * - Odoo es SOLO LECTURA: nunca se crea, modifica ni borra nada allá.
 * - La empresa debe existir (scripts/create-kliniu.ts). Repetirlo no duplica: actualiza lo ya copiado.
 * - Historial: documentos desde ODOO_SINCE (por defecto, últimos 12 meses). Se fija en la primera corrida.
 *
 * Uso:  npx tsx --env-file=.env.workezt --env-file=.env.odoo scripts/odoo/import.ts [--org kliniu] [--full] [--pause|--resume]
 *   --full    vuelve a revisar todo (no solo lo que cambió)
 *   --since AAAA-MM-DD  cambia desde cuándo se copia el historial (implica --full)
 *   --pause   apaga la sincronización automática · --resume la vuelve a encender
 */
// Cargas grandes por la conexión de sesión (no por el pooler de transacciones)
if (process.env.DIRECT_URL) process.env.DATABASE_URL = process.env.DIRECT_URL;
process.env.DB_POOL_MAX ??= "5";

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const has = (k: string) => process.argv.includes(k);
const log = (...a: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

async function main() {
  const { prisma } = await import("@/lib/core/prisma");
  const { tenantDb } = await import("@/lib/core/db");
  const { applyTemplate } = await import("@/lib/templates/apply");
  const { SYSTEM } = await import("@/lib/integrations/odoo/sync");
  const { syncOdooOrganization } = await import("@/lib/integrations/odoo/runner");
  const { odoo } = await import("@/lib/integrations/odoo/client");

  const slug = arg("--org") ?? "kliniu";
  const org = await prisma.organization.findUniqueOrThrow({ where: { slug } });
  const key = { organizationId_system: { organizationId: org.id, system: SYSTEM } };

  if (has("--pause") || has("--resume")) {
    await prisma.externalSync.update({ where: key, data: { enabled: has("--resume") } });
    log(`Sincronización con Odoo ${has("--resume") ? "encendida" : "apagada"} para ${org.name}`);
    return;
  }

  const newSince = arg("--since");
  if (newSince && !/^\d{4}-\d{2}-\d{2}$/.test(newSince)) throw new Error("--since debe ser AAAA-MM-DD");
  const since = newSince ?? process.env.ODOO_SINCE ?? new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  const state = await prisma.externalSync.upsert({ where: key, create: { organizationId: org.id, system: SYSTEM, since },
    update: { ...(has("--full") || newSince ? { cursor: null } : {}), ...(newSince ? { since: newSince } : {}) } });
  const firstRun = !state.cursor;
  log(`${org.name} ← Odoo · historial desde ${state.since} · ${firstRun ? "copia completa" : `cambios desde ${state.cursor} UTC`}`);

  if (firstRun) {
    const [company] = await odoo<{ name: string; vat: string | false }[]>("res.company", "search_read", [[]], { fields: ["name", "vat"], limit: 1 });
    if (!org.taxId && company?.vat) await prisma.organization.update({ where: { id: org.id }, data: { taxId: company.vat } });
  }

  const r = await syncOdooOrganization(org.id, { log });
  if (r.skipped) { log("No corrió:", r.skipped); return; }
  if (!r.ok) throw new Error(r.error);
  for (const [table, s] of Object.entries(r.stats ?? {})) log(`  ${table.padEnd(22)} +${s.created}  ~${s.updated}${s.deleted ? `  -${s.deleted}` : ""}`);

  if (firstRun || newSince) {
    const ctx = { orgId: org.id, db: tenantDb(org.id), actorId: null } as never;
    // Odoo trae listas de materiales y órdenes de producción: se enciende Manufactura además de la plantilla de la empresa
    const extra = [...((await prisma.bom.count({ where: { organizationId: org.id } })) ? ["manufacturing"] : []), ...((await prisma.employee.count({ where: { organizationId: org.id } })) ? ["hr"] : [])];
    await applyTemplate(ctx, org.templateKey ?? "distribution", extra);
    const { existsSync } = await import("node:fs");
    if (existsSync(`config/orgs/${slug}.json`)) await (await import("../org-config")).applyOrgConfig(`config/orgs/${slug}.json`);
    // La bodega que se creó con la empresa queda archivada si no se usa: las bodegas reales vienen de Odoo
    const linked = new Set((await prisma.externalRef.findMany({ where: { organizationId: org.id, system: SYSTEM, model: "stock.warehouse" }, select: { localId: true } })).map((x) => x.localId));
    for (const w of await prisma.warehouse.findMany({ where: { organizationId: org.id, active: true } })) {
      if (linked.has(w.id) || !w.stockLocationId) continue;
      const used = await prisma.stockQuant.count({ where: { organizationId: org.id, location: { warehouseId: w.id } } });
      if (!used && linked.size) { await prisma.warehouse.update({ where: { id: w.id }, data: { active: false } }); log(`  bodega ${w.code} archivada (sin uso; las bodegas vienen de Odoo)`); }
    }
  }
  log(`✔ Listo en ${Math.round(r.ms / 1000)} s. ${firstRun ? "Desde ahora la tarea programada trae los cambios de Odoo." : ""}`);
}

main()
  .then(async () => { const { prisma } = await import("@/lib/core/prisma"); await prisma.$disconnect(); })
  .catch((e) => { console.error("✖", e instanceof Error ? e.message : e); process.exit(1); });
