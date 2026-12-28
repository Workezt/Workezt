import type { ExecContext } from "@/lib/core/context";
import type { Prisma } from "@/lib/generated/prisma/client";
import { addActivity } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { operationalProducts } from "./operational-products";

/**
 * Variantes desde la ficha del producto. Un producto principal agrupa sus variantes (parentId);
 * cada variante sigue siendo un producto con su SKU, precio e inventario.
 * Los productos sueltos que en realidad son variantes se VINCULAN al principal: no se recrean,
 * así conservan SKU, existencias, movimientos e historial de ventas y compras.
 */
const n = (v: unknown) => Number(v ?? 0);

const words = (s: string) => s.replace(/\[[^\]]*\]/g, " ").split(/\s+/).filter(Boolean);
const key = (w: string) => w.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Lo que distingue un nombre de los demás: las palabras que siguen al prefijo común. */
export function variantValueFromName(name: string, common: string[]) {
  const w = words(name);
  let i = 0;
  while (i < common.length && i < w.length && key(w[i]) === key(common[i])) i++;
  return w.slice(i).join(" ").trim() || name.trim();
}

/** Palabras iniciales que comparten todos los nombres. */
export function commonPrefix(names: string[]) {
  const lists = names.map(words);
  const first = lists[0] ?? [];
  let i = 0;
  while (i < first.length && lists.every((l) => l[i] !== undefined && key(l[i]) === key(first[i]))) i++;
  return first.slice(0, i);
}

/** Variantes de un producto y sus totales (existencias consolidadas y rango de precios). */
export async function variantSummary(ctx: ExecContext, parentId: string) {
  const variants = await ctx.db.product.findMany({
    where: { parentId }, orderBy: [{ active: "desc" }, { sku: "asc" }],
    select: { id: true, sku: true, name: true, price: true, stock: true, unit: true, active: true, variantValues: true },
  });
  const active = variants.filter((v) => v.active);
  const prices = active.map((v) => n(v.price));
  return {
    variants: variants.map((v) => ({ ...v, price: n(v.price), stock: n(v.stock), values: (v.variantValues ?? {}) as Record<string, string> })),
    totalStock: active.reduce((s, v) => s + n(v.stock), 0),
    minPrice: prices.length ? Math.min(...prices) : 0,
    maxPrice: prices.length ? Math.max(...prices) : 0,
  };
}

/** Productos sueltos con nombre parecido que podrían ser variantes de este principal. */
export async function variantCandidates(ctx: ExecContext, parent: { id: string; name: string; kind: string; unit: string }, orgSlug: string) {
  // Se busca con las palabras tal cual (con tildes): la base compara sin distinguir mayúsculas, pero sí acentos
  const sig = words(parent.name).map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}-]/gu, "")).filter((w) => w.length > 2 && /\p{L}/u.test(w)).slice(0, 2);
  if (!sig.length) return [];
  const found = await ctx.db.product.findMany({
    where: {
      ...operationalProducts(orgSlug), id: { not: parent.id }, parentId: null, active: true, kind: parent.kind, unit: parent.unit,
      AND: sig.map((w) => ({ name: { contains: w, mode: "insensitive" as const } })),
    },
    select: { id: true, sku: true, name: true, stock: true, price: true }, orderBy: { name: "asc" }, take: 60,
  });
  if (!found.length) return [];
  // Un producto que ya agrupa variantes no puede pasar a ser variante de otro
  const withChildren = new Set((await ctx.db.product.findMany({ where: { parentId: { in: found.map((f) => f.id) } }, select: { parentId: true }, distinct: ["parentId"] })).map((p) => p.parentId));
  const list = found.filter((f) => !withChildren.has(f.id));
  const common = commonPrefix([parent.name, ...list.map((l) => l.name)]);
  return list.map((l) => ({ ...l, stock: n(l.stock), price: n(l.price), suggested: variantValueFromName(l.name, common) }));
}

/** Agrega los valores al atributo (lo crea si no existe). */
async function ensureAttribute(ctx: ExecContext, name: string, values: string[]) {
  const found = await ctx.db.productAttribute.findFirst({ where: { name: { equals: name, mode: "insensitive" } } });
  if (!found) return ctx.db.productAttribute.create({ data: { organizationId: ctx.orgId, name, values: [...new Set(values)] } });
  const merged = [...new Set([...found.values, ...values])].slice(0, 500);
  if (merged.length !== found.values.length) await ctx.db.productAttribute.update({ where: { id: found.id }, data: { values: merged } });
  return found;
}

/** Vincula productos existentes como variantes del principal (sin recrearlos). */
export async function linkVariants(ctx: ExecContext, parentId: string, attribute: string, items: { id: string; value: string }[]) {
  const attr = attribute.trim();
  if (!attr) throw new ValidationError({ attribute: "Escribe qué los diferencia (ej. Medida, Talla, Color)" });
  const picked = items.map((i) => ({ id: i.id, value: i.value.trim() })).filter((i) => i.id && i.id !== parentId);
  if (!picked.length) throw new ValidationError({ items: "Marca al menos un producto" });
  if (picked.some((i) => !i.value)) throw new ValidationError({ items: "Cada producto marcado necesita su valor (ej. 10-06)" });
  if (new Set(picked.map((i) => key(i.value))).size !== picked.length) throw new ValidationError({ items: "Hay valores repetidos: cada variante debe tener un valor distinto" });

  const parent = await ctx.db.product.findUniqueOrThrow({ where: { id: parentId } });
  if (parent.parentId) throw new ValidationError({ parentId: "Este producto ya es una variante: abre su producto principal" });
  if (parent.kind === "COMBO") throw new ValidationError({ parentId: "Un combo no lleva variantes" });
  const products = await ctx.db.product.findMany({ where: { id: { in: picked.map((p) => p.id) } } });
  const hasChildren = await ctx.db.product.count({ where: { parentId: { in: picked.map((p) => p.id) } } });
  if (hasChildren) throw new ValidationError({ items: "Uno de los productos ya agrupa sus propias variantes" });
  for (const p of products) {
    if (p.parentId) throw new ValidationError({ items: `${p.name} ya es variante de otro producto` });
    if (p.kind !== parent.kind) throw new ValidationError({ items: `${p.name} es de otro tipo de producto` });
    if (p.unit !== parent.unit) throw new ValidationError({ items: `${p.name} usa otra unidad (${p.unit}); deben coincidir para sumar existencias` });
  }
  // Valores ya usados por las variantes actuales de este principal
  const current = await ctx.db.product.findMany({ where: { parentId }, select: { variantValues: true } });
  const taken = new Set(current.map((c) => key(String(((c.variantValues ?? {}) as Record<string, string>)[attr] ?? ""))).filter(Boolean));
  const dup = picked.find((p) => taken.has(key(p.value)));
  if (dup) throw new ValidationError({ items: `Ya hay una variante con ${attr} = ${dup.value}` });

  await ctx.db.$transaction(picked.map((p) => {
    const prev = (products.find((x) => x.id === p.id)?.variantValues ?? {}) as Record<string, string>;
    return ctx.db.product.update({ where: { id: p.id }, data: { parentId, variantValues: { ...prev, [attr]: p.value } as Prisma.InputJsonValue } });
  }));
  await ensureAttribute(ctx, attr, picked.map((p) => p.value));
  await addActivity(ctx, "product", parentId, `${picked.length} producto(s) vinculado(s) como variantes (${attr})`);
  for (const p of products) await addActivity(ctx, "product", p.id, `Ahora es variante de ${parent.name} · ${attr}: ${picked.find((x) => x.id === p.id)?.value}`, "TRACKING");
  return picked.length;
}

/** Saca una variante del grupo: vuelve a ser un producto independiente (nada se borra). */
export async function unlinkVariant(ctx: ExecContext, variantId: string) {
  const v = await ctx.db.product.findUniqueOrThrow({ where: { id: variantId } });
  if (!v.parentId) throw Object.assign(new ValidationError({ id: "Este producto no es una variante" }), { gone: true });
  await ctx.db.product.update({ where: { id: v.id }, data: { parentId: null } });
  await addActivity(ctx, "product", v.parentId, `Se desvinculó la variante ${v.name}`);
  await addActivity(ctx, "product", v.id, "Se desvinculó de su producto principal", "TRACKING");
  return v.parentId;
}
