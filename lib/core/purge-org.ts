import { prisma } from "./prisma";

/** Código de PostgreSQL para «otro registro todavía apunta a este» (llave foránea). */
const FK_VIOLATION = "23503";

const pgCode = (e: unknown): string | undefined => {
  const err = e as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
  return err.meta?.code ?? err.meta?.driverAdapterError?.cause?.originalCode ?? err.code;
};
// 23001 = restrict_violation (llaves ON DELETE RESTRICT): también se resuelve borrando en otro orden
const isFkViolation = (e: unknown) => pgCode(e) === FK_VIOLATION || pgCode(e) === "23001" || pgCode(e) === "P2003" || /RestrictViolation|violates RESTRICT/i.test(String((e as Error)?.message)) || /violates foreign key constraint/i.test(String((e as Error)?.message));

/**
 * Borra una organización recién creada y todo lo que tiene. Solo se usa para deshacer una creación
 * que falló a mitad de camino; nunca para empresas con operación.
 *
 * La lista de tablas sale de la propia base de datos (todas las que tienen la columna
 * "organizationId"), así no depende de mantener una lista a mano. Si un registro depende de otro,
 * se reintenta en la siguiente pasada. La organización solo se borra cuando una pasada completa
 * terminó sin bloqueos. Si alguna tabla falla por otra razón, se intenta con las demás y se
 * devuelve false (la empresa no se da por borrada).
 */
export async function purgeNewOrganization(orgId: string): Promise<boolean> {
  // Solo tablas reales (no vistas): las vistas no se borran y no guardan datos propios
  const tables = (await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.column_name = 'organizationId' AND c.table_schema = current_schema() AND t.table_type = 'BASE TABLE'
  `).map((t) => t.table_name).filter((t) => t !== "Organization");

  const failed = new Set<string>();
  for (let pass = 0; pass < 8; pass++) {
    let blocked = false;
    for (const table of tables) {
      try {
        // El nombre viene de information_schema y se escapa como identificador; el id va como parámetro
        await prisma.$executeRawUnsafe(`DELETE FROM "${table.replace(/"/g, '""')}" WHERE "organizationId" = $1`, orgId);
      } catch (e) {
        // Un error distinto de dependencias no detiene las demás tablas, pero impide dar el borrado por completo
        if (!isFkViolation(e)) {
          if (!failed.has(table)) console.error("[purge] no se pudo borrar", table, orgId, e);
          failed.add(table);
        } else blocked = true;
      }
    }
    if (failed.size) return false;
    if (blocked) continue;
    try {
      await prisma.organization.delete({ where: { id: orgId } });
      return true;
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") return true;
      if (!isFkViolation(e)) {
        console.error("[purge] no se pudo borrar la organización", orgId, e);
        return false;
      }
    }
  }
  console.error("[purge] quedaron registros bloqueados por llaves foráneas", orgId);
  return false;
}

/** Una creación lleva más de esto en CREATING: el proceso se cayó (tiempo agotado o reinicio) sin deshacerla. */
export const STALE_CREATION_MS = 30 * 60_000;

/**
 * Deshace las creaciones de empresa que quedaron a medias porque el proceso murió sin llegar al
 * «catch» (tiempo agotado del servidor, reinicio). Si no se pueden borrar, quedan suspendidas y
 * marcadas como fallidas. Lo corre la tarea programada diaria.
 */
export async function reapStaleCreations(now = Date.now()): Promise<number> {
  const stale = await prisma.organization.findMany({
    where: { status: "CREATING", createdAt: { lt: new Date(now - STALE_CREATION_MS) } },
    select: { id: true, slug: true, settings: true },
  });
  for (const org of stale) {
    if (await purgeNewOrganization(org.id)) continue;
    await prisma.organization.updateMany({
      where: { id: org.id, status: "CREATING" },
      data: { status: "SUSPENDED", slug: `${org.slug}-fallida-${now.toString(36)}`, settings: { ...(org.settings as object), onboardingFailed: true } },
    }).catch((err) => console.error("[purge] no se pudo suspender la creación atascada", org.id, err));
  }
  return stale.length;
}
