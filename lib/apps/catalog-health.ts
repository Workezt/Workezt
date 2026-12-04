import type { ExecContext } from "@/lib/core/context";
import { operationalProducts } from "./operational-products";

/**
 * Salud del catálogo: detecta lo que hace difícil vender y controlar inventario, con un paso claro para arreglarlo.
 * Solo alerta lo pertinente para cada tipo de producto (un servicio no necesita costo de inventario ni existencias).
 */
const n = (v: unknown) => Number(v ?? 0);
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

/** Palabras que indican medida/talla/color al final de un nombre («10-04», «500», «XL», «300 L»). */
const SIZE_WORD = /^(\d[\w.,/-]*|[\w.,/-]*\d[\w.,/-]*|xxs|xs|s|m|l|xl|xxl|xxxl|und|un|mm|cm|m|kg|g|lb|ml|l|lt|gal|psi|pulg|")$/i;
/** Raíz del nombre sin la medida final: «Abrazadera con cremallera 10-04» → «abrazadera con cremallera». */
export function familyKey(name: string) {
  const words = name.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").split(/\s+/).filter(Boolean);
  while (words.length > 1 && SIZE_WORD.test(words[words.length - 1])) words.pop();
  return words.length < 2 ? "" : norm(words.join(" "));
}

/** Categorías que en realidad son roles operativos (H-03) o que están en otro idioma (H-04). */
const ROLE_WORDS = ["materia prima", "materias primas", "repuesto", "repuestos", "insumo", "insumos", "consumible", "consumibles", "producto terminado", "semielaborado"];
const ENGLISH = ["energy", "plastic", "plastics", "structure", "structures", "rubber", "tools", "parts", "spare parts", "food", "electrical", "hardware", "equipment", "supplies"];
export function categoryIssue(category: string) {
  const c = norm(category);
  if (ROLE_WORDS.includes(c)) return "Es un rol operativo, no una categoría";
  if (ENGLISH.includes(c)) return "Está en inglés; el resto del catálogo en español";
  return null;
}

export async function catalogHealth(ctx: ExecContext, orgSlug: string) {
  const products = await ctx.db.product.findMany({
    where: { ...operationalProducts(orgSlug), active: true },
    select: { id: true, sku: true, name: true, category: true, kind: true, unit: true, price: true, cost: true, stock: true, canBeSold: true, parentId: true },
    orderBy: { name: "asc" },
  });
  const parents = new Set(products.filter((p) => p.parentId).map((p) => p.parentId!));

  // 1) Productos sueltos que parecen variantes de un mismo producto (H-01)
  const groups = new Map<string, typeof products>();
  for (const p of products) {
    if (p.parentId || parents.has(p.id) || p.kind === "COMBO") continue;
    const k = familyKey(p.name);
    if (!k) continue;
    const key = `${k}|${p.kind}|${p.unit}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const variantGroups = [...groups.values()].filter((g) => g.length >= 2).sort((a, b) => b.length - a.length)
    .map((g) => ({ root: g[0].name.replace(/\s+\S*\d\S*$/, ""), items: g }));

  // 2) Datos que faltan, solo donde aplican
  const noCost = products.filter((p) => p.kind === "GOODS" && n(p.stock) > 0 && !(n(p.cost) > 0));
  const noPrice = products.filter((p) => p.canBeSold && p.kind !== "COMBO" && !(n(p.price) > 0));
  const negative = products.filter((p) => p.kind === "GOODS" && n(p.stock) < 0);

  // 3) Categorías mal usadas
  const catCount = new Map<string, number>();
  for (const p of products) if (p.category) catCount.set(p.category, (catCount.get(p.category) ?? 0) + 1);
  const badCategories = [...catCount.entries()].map(([name, count]) => ({ name, count, issue: categoryIssue(name) })).filter((c) => c.issue);
  const uncategorized = products.filter((p) => !p.category && !p.parentId);

  const flagged = new Set([...variantGroups.flatMap((g) => g.items.map((i) => i.id)), ...noCost.map((p) => p.id), ...noPrice.map((p) => p.id), ...negative.map((p) => p.id)]);
  const score = products.length ? Math.round(((products.length - flagged.size) / products.length) * 100) : 100;
  return {
    total: products.length, score, variantGroups, noCost, noPrice, negative, badCategories, uncategorized,
    issues: variantGroups.length + noCost.length + noPrice.length + negative.length + badCategories.length,
  };
}
