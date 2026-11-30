import { isWorkeztOperational } from "@/lib/core/workezt-environment";
import type { Prisma } from "@/lib/generated/prisma/client";

/** Excluye las referencias que scripts/seed-geu-demo.ts identifica como datos de prueba. */
export function operationalProducts(slug: string): Prisma.ProductWhereInput {
  if (!isWorkeztOperational() || slug !== "geu") return {};
  return { NOT: [{ sku: { startsWith: "GEU-DEMO-" } }, { name: { startsWith: "[DEMO GEU]" } }] };
}
