import type { ExecContext } from "@/lib/core/context";
import { ValidationError } from "./crm";
import { addActivity } from "@/lib/core/notify";
import { applyStatus } from "@/lib/core/workflow";
import { createProduction, produce } from "./manufacturing";
import { assertCanAdjust, defaultWarehouse, moveNow, operationType, undoTransfer, virtualLocation } from "./stock";

/**
 * Combos (traído de KLINIU), sobre el modelo de Workezt: un combo es un producto tipo "Kit / combo"
 * cuyos componentes viven en su lista de materiales tipo KIT. Al despachar la venta salen los
 * componentes del inventario (sales-orders ya explota los kits). Aquí se arma desde la ficha del
 * producto, sin pasar por Manufactura, y se calculan precio normal, ahorro y unidades armables.
 */
const n = (v: unknown) => Number(v ?? 0);
/** Código de la lista de un kit preensamblado (se arma por adelantado y se guarda en inventario). */
const ASSEMBLED = "KIT";

/** Lista del kit: tipo KIT (se arma al vender) o NORMAL con código KIT (se arma antes y se guarda). */
async function kitBom(ctx: ExecContext, comboId: string, create = false) {
  const found = await ctx.db.bom.findFirst({ where: { productId: comboId, active: true, OR: [{ type: "KIT" }, { type: "NORMAL", code: ASSEMBLED }] }, include: { lines: true } });
  if (found || !create) return found;
  return ctx.db.bom.create({ data: { organizationId: ctx.orgId, productId: comboId, type: "KIT", quantity: 1, code: "COMBO" }, include: { lines: true } });
}

/** Componentes con precio, costo y existencia; precio normal, ahorro y cuántos combos se pueden armar. */
export async function comboDetail(ctx: ExecContext, comboId: string) {
  const combo = await ctx.db.product.findUniqueOrThrow({ where: { id: comboId } });
  const bom = await kitBom(ctx, comboId);
  const per = n(bom?.quantity) || 1;
  const parts = bom?.lines.length ? await ctx.db.product.findMany({ where: { id: { in: bom.lines.map((l) => l.componentId) } } }) : [];
  const byId = new Map(parts.map((p) => [p.id, p]));
  const items = (bom?.lines ?? []).map((l) => {
    const p = byId.get(l.componentId);
    const qty = n(l.quantity) / per;
    return { lineId: l.id, productId: l.componentId, sku: p?.sku ?? "", name: p?.name ?? "Producto eliminado", unit: p?.unit ?? "UND", quantity: qty, price: n(p?.price), cost: n(p?.cost), stock: n(p?.stock) };
  });
  const normalPrice = items.reduce((a, i) => a + i.price * i.quantity, 0);
  const cost = items.reduce((a, i) => a + i.cost * i.quantity, 0);
  const comboPrice = n(combo.price);
  // Un mismo componente puede venir en varias líneas: se suma lo requerido por producto antes de dividir.
  const need = new Map<string, { qty: number; stock: number }>();
  for (const i of items) {
    const cur = need.get(i.productId);
    need.set(i.productId, { qty: (cur?.qty ?? 0) + i.quantity, stock: i.stock });
  }
  const buildable = need.size ? Math.max(0, Math.min(...[...need.values()].map((x) => (x.qty > 0 ? Math.floor(x.stock / x.qty) : Infinity)))) : 0;
  const mode: "virtual" | "assembled" = bom?.type === "NORMAL" ? "assembled" : "virtual";
  // Se arma en UN almacén: cuántos alcanzan en cada uno y cuántos kits armados hay en cada uno
  const byWarehouse: { id: string; code: string; name: string; buildable: number; kits: number; short: string | null }[] = [];
  if (mode === "assembled" && need.size) {
    const whs = (await ctx.db.warehouse.findMany({ where: { active: true }, orderBy: { position: "asc" } })).filter((w) => w.stockLocationId);
    const quants = await ctx.db.stockQuant.findMany({ where: { locationId: { in: whs.map((w) => w.stockLocationId!) }, productId: { in: [...need.keys(), comboId] } }, select: { productId: true, locationId: true, quantity: true } });
    const at = (pid: string, loc: string) => n(quants.find((q) => q.productId === pid && q.locationId === loc)?.quantity);
    for (const w of whs) {
      let best = Infinity, short: string | null = null;
      for (const [pid, x] of need) {
        const can = x.qty > 0 ? Math.floor(at(pid, w.stockLocationId!) / x.qty) : Infinity;
        if (can < best) { best = can; short = byId.get(pid)?.name ?? null; }
      }
      byWarehouse.push({ id: w.id, code: w.code, name: w.name, buildable: Number.isFinite(best) ? Math.max(0, best) : 0, kits: at(comboId, w.stockLocationId!), short: best < 1 ? short : null });
    }
  }
  return {
    byWarehouse,
    combo, items, normalPrice, cost, comboPrice, mode, kitStock: n(combo.stock),
    savings: normalPrice - comboPrice, savingsPct: normalPrice > 0 ? ((normalPrice - comboPrice) / normalPrice) * 100 : 0,
    marginPct: comboPrice > 0 ? ((comboPrice - cost) / comboPrice) * 100 : 0,
    buildable: Number.isFinite(buildable) ? buildable : 0,
  };
}

export async function addComboItem(ctx: ExecContext, comboId: string, componentId: string, quantity: number) {
  if (!(quantity > 0)) throw new ValidationError({ quantity: "La cantidad debe ser mayor que cero" });
  if (componentId === comboId) throw new ValidationError({ componentId: "Un combo no puede incluirse a sí mismo" });
  const [combo, part] = await Promise.all([
    ctx.db.product.findUniqueOrThrow({ where: { id: comboId } }),
    ctx.db.product.findUnique({ where: { id: componentId } }),
  ]);
  if (combo.kind !== "COMBO" && !(await kitBom(ctx, comboId))) throw new ValidationError({ kind: "Cambia el tipo del producto a «Kit / combo» y guarda antes de agregar productos" });
  if (!part) throw new ValidationError({ componentId: "Elige un producto de la lista" });
  if (part.kind !== "GOODS") throw new ValidationError({ componentId: "Solo se incluyen productos con inventario" });
  const bom = (await kitBom(ctx, comboId, true))!;
  const per = n(bom.quantity) || 1;
  const existing = bom.lines.find((l) => l.componentId === componentId);
  if (existing) await ctx.db.bomLine.update({ where: { id: existing.id }, data: { quantity: n(existing.quantity) + quantity * per } });
  else await ctx.db.bomLine.create({ data: { bomId: bom.id, componentId, quantity: quantity * per } });
  await addActivity(ctx, "product", comboId, `Combo: ${quantity} × ${part.name}`, "TRACKING");
}

export async function removeComboItem(ctx: ExecContext, comboId: string, lineId: string) {
  const bom = await kitBom(ctx, comboId);
  const line = bom?.lines.find((l) => l.id === lineId);
  if (!line) throw Object.assign(new ValidationError({ lineId: "Ese producto ya no está en el combo" }), { gone: true });
  await ctx.db.bomLine.delete({ where: { id: line.id } });
  const part = await ctx.db.product.findUnique({ where: { id: line.componentId }, select: { name: true } });
  await addActivity(ctx, "product", comboId, `Combo: se quitó ${part?.name ?? "un producto"}`, "TRACKING");
}

/** Todos los combos con sus números, para la vista de Combos en Productos. */
export async function listCombos(ctx: ExecContext) {
  const assembled = await ctx.db.bom.findMany({ where: { type: "NORMAL", code: ASSEMBLED, active: true }, select: { productId: true } });
  const combos = await ctx.db.product.findMany({ where: { OR: [{ kind: "COMBO" }, { id: { in: assembled.map((b) => b.productId) } }] }, orderBy: { name: "asc" }, select: { id: true } });
  return Promise.all(combos.map((c) => comboDetail(ctx, c.id)));
}

/** ¿Este producto es un kit (virtual o preensamblado)? */
export async function isKit(ctx: ExecContext, productId: string, kind: string) {
  return kind === "COMBO" || !!(await kitBom(ctx, productId));
}

/**
 * Cambia cómo se arma el kit:
 *  - virtual: se arma al vender; no tiene existencias propias, al despachar salen sus componentes.
 *  - assembled (preensamblado): se arma antes («Armar N») y se guarda; al vender sale el kit armado.
 */
export async function setComboMode(ctx: ExecContext, comboId: string, mode: "virtual" | "assembled") {
  const combo = await ctx.db.product.findUniqueOrThrow({ where: { id: comboId } });
  const bom = await kitBom(ctx, comboId);
  if (!bom || !bom.lines.length) throw new ValidationError({ mode: "Primero agrega los productos que lleva el kit" });
  if (mode === "assembled") {
    if (bom.type === "NORMAL") return;
    await ctx.db.bom.update({ where: { id: bom.id }, data: { type: "NORMAL", code: ASSEMBLED } });
    await ctx.db.product.update({ where: { id: comboId }, data: { kind: "GOODS" } });
    await addActivity(ctx, "product", comboId, "Kit preensamblado: se arma por adelantado y se guarda en inventario");
  } else {
    if (bom.type === "KIT") return;
    if (n(combo.stock) !== 0) throw new ValidationError({ mode: `Hay ${n(combo.stock)} kits armados en inventario: desármalos o véndelos antes de cambiar` });
    await ctx.db.bom.update({ where: { id: bom.id }, data: { type: "KIT", code: "COMBO" } });
    await ctx.db.product.update({ where: { id: comboId }, data: { kind: "COMBO" } });
    await addActivity(ctx, "product", comboId, "Kit virtual: se arma al momento de vender");
  }
}

/** Arma N kits preensamblados: descuenta los componentes y suma kits al inventario (queda una orden de producción como soporte). */
export async function assembleKits(ctx: ExecContext, comboId: string, quantity: number, warehouseId?: string) {
  if (!(quantity > 0) || !Number.isInteger(quantity)) throw new ValidationError({ quantity: "Escribe cuántos kits armar (número entero)" });
  const bom = await kitBom(ctx, comboId);
  if (!bom || bom.type !== "NORMAL") throw new ValidationError({ mode: "Este kit se arma al vender; cámbialo a preensamblado para armarlo antes" });
  // Armar cambia existencias a mano: en una bodega con responsables solo lo hacen ellos
  await assertCanAdjust(ctx, (warehouseId ? await ctx.db.warehouse.findUniqueOrThrow({ where: { id: warehouseId } }) : await defaultWarehouse(ctx)).id);
  const mo = await createProduction(ctx, { productId: comboId, quantity, bomId: bom.id, warehouseId, origin: "Armado de kits" });
  await applyStatus(ctx, "production", mo.id, "confirmed", "Armado de kits");
  try {
    await produce(ctx, mo.id);
  } catch (e) {
    await applyStatus(ctx, "production", mo.id, "canceled", "No alcanzaron los componentes").catch(() => {});
    throw e;
  }
  await addActivity(ctx, "product", comboId, `Se armaron ${quantity} kits (${mo.number})`);
  return mo;
}

/** Desarma kits armados: el kit sale del inventario y sus componentes vuelven al almacén. */
export async function disassembleKits(ctx: ExecContext, comboId: string, quantity: number, warehouseId?: string) {
  if (!(quantity > 0) || !Number.isInteger(quantity)) throw new ValidationError({ quantity: "Escribe cuántos kits desarmar (número entero)" });
  const bom = await kitBom(ctx, comboId);
  if (!bom || bom.type !== "NORMAL") throw new ValidationError({ mode: "Solo se desarman kits preensamblados" });
  const wh = warehouseId ? await ctx.db.warehouse.findUniqueOrThrow({ where: { id: warehouseId } }) : await defaultWarehouse(ctx);
  const prod = await virtualLocation(ctx, "PRODUCTION");
  const op = await operationType(ctx, wh.id, "MANUFACTURING");
  const per = n(bom.quantity) || 1;
  if (!wh.active) throw new ValidationError({ warehouseId: `${wh.name} está archivado` });
  await assertCanAdjust(ctx, wh.id);
  // Antes de sacar el kit: todos sus componentes deben poder volver al inventario
  const parts = await ctx.db.product.findMany({ where: { id: { in: bom.lines.map((l) => l.componentId) } }, select: { id: true, name: true, kind: true } });
  if (!bom.lines.length || parts.length !== new Set(bom.lines.map((l) => l.componentId)).size) throw new ValidationError({ mode: "Un componente del kit ya no existe: corrige la lista antes de desarmar" });
  const bad = parts.find((p) => p.kind !== "GOODS");
  if (bad) throw new ValidationError({ mode: `${bad.name} ya no lleva inventario (es servicio o kit): corrige la lista del kit antes de desarmar` });
  // Sale el kit (falla si no hay suficientes armados) y vuelven sus componentes; si lo segundo falla, el kit vuelve
  const out = await moveNow(ctx, { operationTypeId: op.id, srcLocationId: wh.stockLocationId!, destLocationId: prod.id, origin: "Desarme de kits", sourceType: "production", lines: [{ productId: comboId, quantity }] });
  try {
    await moveNow(ctx, { operationTypeId: op.id, srcLocationId: prod.id, destLocationId: wh.stockLocationId!, origin: "Desarme de kits", sourceType: "production", lines: bom.lines.map((l) => ({ productId: l.componentId, quantity: Math.round((n(l.quantity) / per) * quantity * 1000) / 1000 })) });
  } catch (e) {
    await undoTransfer(ctx, out.id).catch((u) => console.error("[ORKEST] No se pudo devolver el kit tras un desarme fallido", out.number, u));
    throw e;
  }
  await addActivity(ctx, "product", comboId, `Se desarmaron ${quantity} kits: sus componentes volvieron a ${wh.name}`);
}
