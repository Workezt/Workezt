import type { ExecContext } from "@/lib/core/context";
import type { Prisma } from "@/lib/generated/prisma/client";
import { addActivity } from "@/lib/core/notify";
import { ValidationError } from "./crm";
import { sameLabel } from "@/lib/ui/same-label";

/**
 * Familias y subfamilias: dicen QUÉ es el producto (la categoría puede seguir siendo comercial).
 * Cada familia trae su plantilla de características; una subfamilia hereda las de su familia y suma las suyas.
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

export async function listFamilies(ctx: ExecContext) {
  const all = await ctx.db.productFamily.findMany({ where: { active: true }, orderBy: [{ position: "asc" }, { name: "asc" }] });
  const top = all.filter((f) => !f.parentId);
  const byParent = (id: string) => all.filter((f) => f.parentId === id);
  return {
    all,
    tree: top.map((f) => ({ ...f, fields: (f.fields ?? []) as SpecField[], subs: byParent(f.id).map((s) => ({ ...s, fields: (s.fields ?? []) as SpecField[] })) })),
    /** Opciones para un selector: «Familia» y «Familia › Subfamilia», con su plantilla completa (heredada). */
    options: top.flatMap((f) => [
      { id: f.id, label: f.name, fields: (f.fields ?? []) as SpecField[] },
      ...byParent(f.id).map((s) => ({ id: s.id, label: `${f.name} › ${s.name}`, fields: mergeFields((f.fields ?? []) as SpecField[], (s.fields ?? []) as SpecField[]) })),
    ]),
  };
}

const mergeFields = (a: SpecField[], b: SpecField[]) => [...a, ...b.filter((x) => !a.some((y) => y.key === x.key))];

export async function saveFamily(ctx: ExecContext, d: { id?: string; name: string; parentId?: string | null; template?: string }) {
  const name = d.name.trim().replace(/\s+/g, " ");
  if (!name) throw new ValidationError({ name: "Escribe el nombre de la familia" });
  if (name.length > 80) throw new ValidationError({ name: "Máximo 80 caracteres" });
  const parentId = d.parentId || null;
  if (parentId) {
    const parent = await ctx.db.productFamily.findUnique({ where: { id: parentId } });
    if (!parent) throw new ValidationError({ parentId: "La familia principal no existe" });
    if (parent.parentId) throw new ValidationError({ parentId: "Solo se permiten dos niveles: familia y subfamilia" });
    if (d.id && parentId === d.id) throw new ValidationError({ parentId: "Una familia no puede ser subfamilia de sí misma" });
    if (d.id && (await ctx.db.productFamily.count({ where: { parentId: d.id, active: true } }))) throw new ValidationError({ parentId: "Esta familia tiene subfamilias: no puede volverse subfamilia" });
  }
  // Mismo nombre aunque cambien tildes, mayúsculas o espacios («Construcción» = «construccion»)
  const siblings = await ctx.db.productFamily.findMany({ where: { parentId, active: true, ...(d.id ? { id: { not: d.id } } : {}) }, select: { name: true } });
  const clash = siblings.find((x) => sameLabel(x.name) === sameLabel(name));
  if (clash) throw new ValidationError({ name: `Ya existe «${clash.name}» en ese nivel` });
  const fields = (d.template !== undefined ? parseTemplate(d.template) : undefined) as Prisma.InputJsonValue | undefined;
  if (d.id) return ctx.db.productFamily.update({ where: { id: d.id }, data: { name, parentId, ...(fields !== undefined ? { fields } : {}) } });
  const position = await ctx.db.productFamily.count({ where: { parentId } });
  return ctx.db.productFamily.create({ data: { organizationId: ctx.orgId, name, parentId, position, fields: fields ?? [] } });
}

/** Archiva (no borra): sus productos quedan «Sin clasificar» solo si se pide reasignar. */
export async function archiveFamily(ctx: ExecContext, id: string) {
  const subs = await ctx.db.productFamily.findMany({ where: { parentId: id, active: true }, select: { id: true } });
  const ids = [id, ...subs.map((s) => s.id)];
  const used = await ctx.db.product.count({ where: { familyId: { in: ids }, active: true } });
  if (used) throw new ValidationError({ id: `Tiene ${used} producto(s). Cámbialos de familia antes de archivarla.` });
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
  const fam = familyId ? await ctx.db.productFamily.findUnique({ where: { id: familyId } }) : null;
  if (familyId && !fam) throw new ValidationError({ familyId: "Esa familia no existe" });
  const r = await ctx.db.product.updateMany({ where: { id: { in: productIds } }, data: { familyId } });
  for (const id of productIds) await addActivity(ctx, "product", id, `Familia: ${fam?.name ?? "Sin clasificar"}`, "TRACKING");
  return r.count;
}
