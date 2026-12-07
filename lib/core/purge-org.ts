import { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "./prisma";

type Deletable = { deleteMany: (args: { where: { organizationId: string } }) => Promise<{ count: number }> };

const delegate = (model: string) => (prisma as unknown as Record<string, Deletable | undefined>)[model[0].toLowerCase() + model.slice(1)];
const code = (e: unknown) => (e as { code?: string }).code;

/**
 * Borra una organización recién creada y todo lo que tiene. Solo se usa para deshacer una creación
 * que falló a mitad de camino; nunca para empresas con operación.
 * Recorre todos los modelos con `organizationId`. Si un registro depende de otro, lo reintenta en
 * la siguiente pasada, cuando el otro ya se borró.
 * Devuelve true si la organización quedó borrada.
 */
export async function purgeNewOrganization(orgId: string): Promise<boolean> {
  const models = Object.values(Prisma.ModelName).filter((m) => m !== "Organization");
  for (let pass = 0; pass < 6; pass++) {
    let blocked = false;
    for (const model of models) {
      const d = delegate(model);
      if (!d) continue;
      try {
        await d.deleteMany({ where: { organizationId: orgId } });
      } catch (e) {
        // P2003: otro registro todavía apunta a este, se reintenta en la siguiente pasada.
        // Un modelo sin campo organizationId lanza un error de validación: no tiene nada de la empresa.
        if (code(e) === "P2003") blocked = true;
      }
    }
    try {
      await prisma.organization.delete({ where: { id: orgId } });
      return true;
    } catch (e) {
      if (code(e) === "P2025") return true;
      if (!blocked && code(e) !== "P2003") break;
    }
  }
  return false;
}
