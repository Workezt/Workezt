import { createHash } from "node:crypto";
import { unstable_cache } from "next/cache";
import type { OrgContext } from "@/lib/core/context";
import type { Board, BoardData, Range } from "./shared";

/** Los tableros se recalculan como máximo cada 5 minutos por empresa, alcance, tablero y periodo. */
export const BOARD_CACHE_SECONDS = 300;

/**
 * Llave de caché: todo lo que cambia el resultado. Empresa y su moneda, apps activas, permisos y restricciones
 * (ocultar costos, «solo lo suyo»…), y la persona cuando su rol solo ve lo suyo. Así nunca se comparte entre usuarios
 * que ven cosas distintas.
 */
export function boardCacheKey(ctx: Pick<OrgContext, "orgId" | "org" | "permissions" | "modules" | "user">, board: string, r: Range) {
  const perms = [...ctx.permissions].sort();
  const own = perms.some((p) => p.startsWith("scope:own:")) ? ctx.user.id : "";
  const scope = createHash("sha256").update(JSON.stringify([perms, [...ctx.modules].sort(), own, ctx.org.currency])).digest("hex").slice(0, 32);
  return ["board", ctx.orgId, scope, board, r.from.toISOString(), r.to.toISOString(), r.prevFrom.toISOString(), r.prevTo.toISOString()];
}

export const boardsTag = (orgId: string) => `boards:${orgId}`;

/** Resultado del tablero desde la caché de Next (unstable_cache: datos que no salen de fetch). */
export function cachedBoard(ctx: OrgContext, board: Board, r: Range): Promise<BoardData> {
  return unstable_cache(() => board.compute(ctx, r), boardCacheKey(ctx, board.key, r), { revalidate: BOARD_CACHE_SECONDS, tags: [boardsTag(ctx.orgId)] })();
}
