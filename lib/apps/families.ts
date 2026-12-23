import type { ExecContext } from "@/lib/core/context";
import type { Prisma } from "@/lib/generated/prisma/client";
import { addActivity } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { sameLabel } from "@/lib/ui/same-label";

/**
 * Clasificación en tres niveles: familia › grupo de inventario › subgrupo. Dice QUÉ es el producto (la categoría
 * puede seguir siendo comercial). El producto guarda solo el nivel más específico; los de arriba se deducen.
 * Cada familia trae su plantilla de características; sus grupos y subgrupos la heredan y suman las suyas.
 * Nada es obligatorio: un producto sin familia funciona igual («Sin clasificar»).
 */
export type SpecField = { key: string; label: string; type: "text" | "number" | "select"; options?: string[]; unit?: string; /** Obligatoria al guardar el producto */ required?: boolean };

const slug = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);

/**
 * Plantilla escrita como texto, una característica por línea:
 *   Material: Acero inoxidable, Acero galvanizado   → lista de opciones
 *   Diámetro (mm)#                                  → número, con unidad entre paréntesis
 *   Norma                                           → texto libre
 *   Talla*: S, M, L                                 → «*» al final del nombre: obligatoria
 */
export function parseTemplate(text: string): SpecField[] {
  const out: SpecField[] = [];
  const seen = new Set<string>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    const head = (colon < 0 ? line : line.slice(0, colon)).trim();
    const opts = colon < 0 ? "" : line.slice(colon + 1).trim();
    const required = /\*\s*#?$/.test(head) || /#\s*\*$/.test(head);
    const bare = head.replace(/[*#\s]+$/, "").replace(/\*$/, "").trim();
    let label = bare;
    const isNumber = /#\s*\*?$/.test(head);
    const unit = label.match(/\(([^)]+)\)\s*$/)?.[1];
    if (unit) label = label.replace(/\s*\([^)]+\)\s*$/, "");
    if (!label) continue;
    const key = slug(label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const options = opts ? [...new Set(opts.split(",").map((o) => o.trim()).filter(Boolean))] : [];
    out.push({ key, label, type: options.length ? "select" : isNumber ? "number" : "text", ...(options.length ? { options } : {}), ...(unit ? { unit } : {}), ...(required ? { required: true } : {}) });
  }
  return out.slice(0, 30);
}

export function templateToText(fields: SpecField[]) {
  return fields.map((f) => `${f.label}${f.unit ? ` (${f.unit})` : ""}${f.type === "number" ? "#" : ""}${f.required ? "*" : ""}${f.options?.length ? `: ${f.options.join(", ")}` : ""}`).join("\n");
}

/** Familias sugeridas (sección 10 de la especificación): punto de partida, no clasificación cerrada. */
export const SUGGESTED: { name: string; template: string; subs: string[] }[] = [
  { name: "Industriales y técnicos", template: "Material: Acero inoxidable, Acero galvanizado, Acero al carbono, Aluminio, Plástico, Caucho\nMedida\nNorma o referencia técnica\nPresión máxima (psi)#", subs: ["Abrazaderas", "Mangueras", "Repuestos y componentes", "Herramientas", "Maquinaria"] },
  { name: "Textiles, moda y accesorios", template: "Talla: XS, S, M, L, XL, XXL\nColor\nMaterial\nGénero: Mujer, Hombre, Unisex", subs: ["Prendas", "Calzado", "Accesorios"] },
  { name: "Alimentos y bebidas", template: "Presentación\nContenido neto (g)#\nVida útil (días)#\nRegistro sanitario\nAlmacenamiento: Ambiente, Refrigerado, Congelado", subs: ["Alimentos procesados", "Bebidas", "Ingredientes"] },
  { name: "Salud y medicina", template: "Registro sanitario\nPrincipio activo\nPresentación\nRequiere fórmula: Sí, No", subs: ["Medicamentos", "Equipos médicos", "Insumos médicos"] },
  { name: "Belleza, higiene y bienestar", template: "Contenido (ml)#\nTipo de piel: Todo tipo, Seca, Grasa, Mixta, Sensible\nRegistro sanitario", subs: ["Cosméticos", "Higiene", "Equipos de belleza"] },
  { name: "Tecnología y electrónica", template: "Marca\nModelo\nGarantía (meses)#\nVoltaje: 110 V, 220 V, Bivoltaje", subs: ["Equipos", "Software y licencias", "Accesorios"] },
  { name: "Consumo general, hogar y mobiliario", template: "Material\nColor\nDimensiones\nPeso (kg)#", subs: ["Muebles", "Hogar", "Papelería", "Envases"] },
];

/** Los tres niveles de la clasificación, de lo general a lo particular. */
export const LEVELS = ["Familia", "Grupo de inventario", "Subgrupo"] as const;

type FamilyRow = Prisma.ProductFamilyGetPayload<object>;
export type FamilyNode = Omit<FamilyRow, "fields"> & { fields: SpecField[]; subs: FamilyNode[] };
/** `path` y `names` van de la familia al nivel elegido: [familia, grupo, subgrupo]. */
export type FamilyOption = { id: string; label: string; fields: SpecField[]; path: string[]; names: string[] };

export async function listFamilies(ctx: ExecContext) {
  const all = await ctx.db.productFamily.findMany({ where: { active: true }, orderBy: [{ position: "asc" }, { name: "asc" }] });
  const children = (parentId: string | null, depth: number): FamilyNode[] => depth > LEVELS.length ? []
    : all.filter((f) => f.parentId === parentId).map((f) => ({ ...f, fields: (f.fields ?? []) as SpecField[], subs: children(f.id, depth + 1) }));
  const tree = children(null, 1);
  /** Cada nivel hereda las características de los anteriores y suma las suyas. */
  const flatten = (nodes: FamilyNode[], up?: FamilyOption): FamilyOption[] => nodes.flatMap((f) => {
    const names = [...(up?.names ?? []), f.name];
    const o = { id: f.id, label: names.join(" › "), fields: mergeFields(up?.fields ?? [], f.fields), path: [...(up?.path ?? []), f.id], names };
    return [o, ...flatten(f.subs, o)];
  });
  return { all, tree, /** Opciones para un selector: «Familia», «Familia › Grupo» y «Familia › Grupo › Subgrupo». */ options: flatten(tree) };
}

/** Los niveles elegidos y todo lo que contienen: filtrar por una familia trae también sus grupos y subgrupos. */
export const withDescendants = (options: Pick<FamilyOption, "id" | "path">[], ids: string[]) => options.filter((o) => o.path.some((x) => ids.includes(x))).map((o) => o.id);

const mergeFields = (a: SpecField[], b: SpecField[]) => [...a, ...b.filter((x) => !a.some((y) => y.key === x.key))];

export async function saveFamily(ctx: ExecContext, d: { id?: string; name: string; parentId?: string | null; template?: string }) {
  const name = d.name.trim().replace(/\s+/g, " ");
  if (!name) throw new ValidationError({ name: "Escribe el nombre" });
  if (name.length > 80) throw new ValidationError({ name: "Máximo 80 caracteres" });
  const parentId = d.parentId || null;
  if (parentId) {
    const { options } = await listFamilies(ctx);
    const parent = options.find((o) => o.id === parentId);
    if (!parent) throw new ValidationError({ parentId: "La familia o el grupo al que pertenece no existe" });
    if (d.id && parent.path.includes(d.id)) throw new ValidationError({ parentId: "No puede quedar dentro de sí misma" });
    // Al mover un nivel con contenido, todo lo que lleva dentro también debe caber
    const own = d.id ? options.find((o) => o.id === d.id) : undefined;
    const height = own ? Math.max(...options.filter((o) => o.path.includes(own.id)).map((o) => o.path.length)) - own.path.length + 1 : 1;
    if (parent.path.length + height > LEVELS.length) throw new ValidationError({ parentId: "Solo se permiten tres niveles: familia, grupo de inventario y subgrupo" });
  }
  // Mismo nombre aunque cambien tildes, mayúsculas o espacios («Construcción» = «construccion»)
  const siblings = await ctx.db.productFamily.findMany({ where: { parentId, ...(d.id ? { id: { not: d.id } } : {}) }, select: { id: true, name: true, active: true } });
  const clash = siblings.find((x) => x.active && sameLabel(x.name) === sameLabel(name));
  if (clash) throw new ValidationError({ name: `Ya existe «${clash.name}» en ese nivel` });
  // Un nombre archivado se puede volver a usar: el archivado cede el suyo (la base no admite repetidos)
  const archived = siblings.find((x) => !x.active && x.name === name);
  if (archived) await ctx.db.productFamily.update({ where: { id: archived.id }, data: { name: `${name} (archivado ${archived.id})` } });
  const fields = (d.template !== undefined ? parseTemplate(d.template) : undefined) as Prisma.InputJsonValue | undefined;
  if (d.id) return ctx.db.productFamily.update({ where: { id: d.id }, data: { name, parentId, ...(fields !== undefined ? { fields } : {}) } });
  const position = await ctx.db.productFamily.count({ where: { parentId } });
  return ctx.db.productFamily.create({ data: { organizationId: ctx.orgId, name, parentId, position, fields: fields ?? [] } });
}

/**
 * Clasificación elegida en la ficha del producto: el nivel existente más específico (`familyId`) y, si se
 * escribieron, nombres nuevos por nivel. Lo nuevo se crea dentro de lo elegido; si ya existe con ese nombre, se usa.
 * Devuelve el id del nivel más específico, o null si queda sin clasificar.
 */
export async function resolveClassification(ctx: ExecContext, familyId: string | null, names: (string | null | undefined)[]) {
  const wanted = LEVELS.map((_, i) => names[i]?.trim().replace(/\s+/g, " ") ?? "");
  if (!wanted.some(Boolean)) return familyId;
  const { all, options } = await listFamilies(ctx);
  const chosen = familyId ? options.find((o) => o.id === familyId) : undefined;
  if (familyId && !chosen) throw new ValidationError({ familyId: "Esa familia no existe o fue archivada" });
  let depth = chosen?.path.length ?? 0;
  // Todo se revisa antes de crear nada
  for (let i = 0, d = depth; i < LEVELS.length; i++) {
    if (!wanted[i]) continue;
    if (i > d) throw new ValidationError({ familyId: `Para crear «${wanted[i]}» elige primero ${i === 1 ? "la familia" : "el grupo de inventario"}` });
    if (i < d) throw new ValidationError({ familyId: `Elige ${LEVELS[i].toLowerCase()} de la lista o escribe uno nuevo, no ambos` });
    if (wanted[i].length > 80) throw new ValidationError({ familyId: `${LEVELS[i]}: máximo 80 caracteres` });
    d++;
  }
  let current = familyId;
  for (; depth < LEVELS.length && wanted[depth]; depth++) {
    const found = all.find((f) => f.parentId === current && sameLabel(f.name) === sameLabel(wanted[depth]));
    current = (found ?? await saveFamily(ctx, { name: wanted[depth], parentId: current })).id;
  }
  return current;
}

/** Archiva (no borra) el nivel y lo que contiene. No se puede mientras tenga productos activos. */
export async function archiveFamily(ctx: ExecContext, id: string) {
  const ids = withDescendants((await listFamilies(ctx)).options, [id]);
  if (!ids.length) throw new ValidationError({ id: "No existe o ya estaba archivado" });
  const used = await ctx.db.product.count({ where: { familyId: { in: ids }, active: true } });
  if (used) throw new ValidationError({ id: `Tiene ${used} producto(s). Clasifícalos en otro lugar antes de archivar.` });
  await ctx.db.productFamily.updateMany({ where: { id: { in: ids } }, data: { active: false } });
}

/** Crea las familias sugeridas que falten (no duplica las que ya existen). */
export async function loadSuggestedFamilies(ctx: ExecContext) {
  let created = 0;
  for (const s of SUGGESTED) {
    let fam = await ctx.db.productFamily.findFirst({ where: { name: { equals: s.name, mode: "insensitive" }, parentId: null, active: true } });
    if (!fam) { fam = await saveFamily(ctx, { name: s.name, template: s.template }); created++; }
    for (const sub of s.subs) {
      const has = await ctx.db.productFamily.findFirst({ where: { name: { equals: sub, mode: "insensitive" }, parentId: fam.id, active: true } });
      if (!has) { await saveFamily(ctx, { name: sub, parentId: fam.id }); created++; }
    }
  }
  return created;
}

/** Valores de características enviados en el formulario (campos «spec:<clave>») según la plantilla de la familia. */
export async function specsFromForm(ctx: ExecContext, familyId: string | null, form: FormData) {
  if (!familyId) return {};
  const { options } = await listFamilies(ctx);
  const fam = options.find((o) => o.id === familyId);
  if (!fam) throw new ValidationError({ familyId: "Esa familia no existe o fue archivada" });
  const out: Record<string, string | number> = {};
  for (const f of fam.fields) {
    const raw = String(form.get(`spec:${f.key}`) ?? "").trim();
    if (!raw) {
      if (f.required) throw new ValidationError({ [`spec:${f.key}`]: `${f.label} es obligatoria en la familia ${fam.label}` });
      continue;
    }
    if (f.type === "number") {
      const v = Number(raw.replace(",", "."));
      if (!Number.isFinite(v)) throw new ValidationError({ [`spec:${f.key}`]: `${f.label} debe ser un número` });
      out[f.key] = v;
    } else if (f.type === "select" && f.options?.length) {
      // Solo una de las opciones de la plantilla (sin importar mayúsculas)
      const match = f.options.find((o) => o.toLowerCase() === raw.toLowerCase());
      if (!match) throw new ValidationError({ [`spec:${f.key}`]: `${f.label}: elige una de las opciones (${f.options.slice(0, 8).join(", ")})` });
      out[f.key] = match;
    } else out[f.key] = raw.slice(0, 200);
  }
  return out;
}

/** Cambia la familia de varios productos a la vez (deja rastro en cada uno). */
export async function assignFamily(ctx: ExecContext, productIds: string[], familyId: string | null) {
  if (!productIds.length) throw new ValidationError({ ids: "Marca al menos un producto" });
  const fam = familyId ? (await listFamilies(ctx)).options.find((o) => o.id === familyId) : null;
  if (familyId && !fam) throw new ValidationError({ familyId: "Esa familia no existe" });
  const r = await ctx.db.product.updateMany({ where: { id: { in: productIds } }, data: { familyId } });
  for (const id of productIds) await addActivity(ctx, "product", id, `Clasificación: ${fam?.label ?? "Sin clasificar"}`, "TRACKING");
  return r.count;
}
