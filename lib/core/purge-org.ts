import { prisma } from "./prisma";

/** Código de PostgreSQL para «otro registro todavía apunta a este» (llave foránea). */
const FK_VIOLATION = "23503";

const pgCode = (e: unknown): string | undefined => {
  const err = e as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
  return err.meta?.code ?? err.meta?.driverAdapterError?.cause?.originalCode ?? err.code;
};
const isFkViolation = (e: unknown) => pgCode(e) === FK_VIOLATION || pgCode(e) === "P2003" || /violates foreign key constraint/i.test(String((e as Error)?.message));

/**
 * Borra una organización recién creada y todo lo que tiene. Solo se usa para deshacer una creación
 * que falló a mitad de camino; nunca para empresas con operación.
 *
 * La lista de tablas sale de la propia base de datos (todas las que tienen la columna
 * "organizationId"), así no depende de mantener una lista a mano. Si un registro depende de otro,
 * se reintenta en la siguiente pasada. La organización solo se borra cuando una pasada completa
 * terminó sin bloqueos; cualquier otro error detiene todo y devuelve false.
 */
export async function purgeNewOrganization(orgId: string): Promise<boolean> {
  const tables = (await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns
    WHERE column_name = 'organizationId' AND table_schema = current_schema()
  `).map((t) => t.table_name).filter((t) => t !== "Organization");

  for (let pass = 0; pass < 8; pass++) {
    let blocked = false;
    for (const table of tables) {
      try {
        // El nombre viene de information_schema y se escapa como identificador; el id va como parámetro
        await prisma.$executeRawUnsafe(`DELETE FROM "${table.replace(/"/g, '""')}" WHERE "organizationId" = $1`, orgId);
      } catch (e) {
        if (!isFkViolation(e)) {
          console.error("[purge] no se pudo borrar", table, orgId, e);
          return false;
        }
        blocked = true;
      }
    }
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
