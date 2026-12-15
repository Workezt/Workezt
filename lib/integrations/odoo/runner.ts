import { prisma } from "@/lib/core/prisma";
import { odooConfigured } from "./client";
import { runOdooSync, SYSTEM, type SyncStats } from "./sync";

/** write_date de Odoo es UTC "YYYY-MM-DD HH:MM:SS". */
const odooTime = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
/** Margen hacia atrás: lo que se guarda en Odoo mientras corre la pasada entra en la siguiente (copiar dos veces no duplica). */
const OVERLAP_MS = 2 * 60_000;
const LOCK_MS = 15 * 60_000;

export type OdooRunResult = { orgId: string; ok: boolean; full: boolean; ms: number; stats?: SyncStats; error?: string; skipped?: string };

/**
 * Una pasada de sincronización para una empresa. Sin cursor hace la copia completa.
 * Solo corre una a la vez por empresa; si falla, el cursor no avanza y la próxima pasada lo reintenta todo.
 */
export async function syncOdooOrganization(orgId: string, opts: { log?: (...a: unknown[]) => void } = {}): Promise<OdooRunResult> {
  const started = Date.now();
  const state = await prisma.externalSync.findUnique({ where: { organizationId_system: { organizationId: orgId, system: SYSTEM } } });
  if (!state || !state.enabled) return { orgId, ok: true, full: false, ms: 0, skipped: "sincronización apagada" };
  if (!odooConfigured()) return { orgId, ok: false, full: false, ms: 0, error: "Falta configurar ODOO_URL, ODOO_DB, ODOO_USER y ODOO_KEY" };

  const now = new Date();
  const lock = await prisma.externalSync.updateMany({
    where: { id: state.id, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
    data: { lockedUntil: new Date(now.getTime() + LOCK_MS), lastRunAt: now },
  });
  if (!lock.count) return { orgId, ok: true, full: false, ms: 0, skipped: "ya hay una pasada en curso" };

  const nextCursor = odooTime(new Date(now.getTime() - OVERLAP_MS));
  try {
    const stats = await runOdooSync(orgId, { since: state.since, cursor: state.cursor, log: opts.log });
    await prisma.externalSync.update({ where: { id: state.id }, data: { cursor: nextCursor, lockedUntil: null, lastOkAt: new Date(), lastError: null, lastStats: stats } });
    return { orgId, ok: true, full: !state.cursor, ms: Date.now() - started, stats };
  } catch (e) {
    const error = e instanceof Error ? e.message.slice(0, 2000) : String(e);
    await prisma.externalSync.update({ where: { id: state.id }, data: { lockedUntil: null, lastError: error } });
    return { orgId, ok: false, full: !state.cursor, ms: Date.now() - started, error };
  }
}

/** Tarea programada: pasa por cada empresa con la sincronización encendida y la copia inicial ya hecha. */
export async function syncOdooAll() {
  if (!odooConfigured()) return [];
  const orgs = await prisma.externalSync.findMany({ where: { system: SYSTEM, enabled: true, cursor: { not: null } }, select: { organizationId: true } });
  const results: OdooRunResult[] = [];
  for (const o of orgs) results.push(await syncOdooOrganization(o.organizationId));
  return results;
}
