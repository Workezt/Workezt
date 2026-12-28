"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { getFieldDefs, customFieldsFromForm, validateField } from "@/lib/core/custom-fields";
import { sameLabel } from "@/lib/ui/same-label";
import { createProduct, setProductActive, updateProduct } from "@/lib/apps/inventory";
import { addPackPrice, removePackPrice } from "@/lib/apps/pricing";
import { deleteSupplierPrice, saveSupplierPrice } from "@/lib/apps/supplier-prices";
import { addComboItem, assembleKits, disassembleKits, removeComboItem, setComboMode } from "@/lib/apps/combos";
import { ValidationError } from "@/lib/apps/crm";
import { ifExists, safeAction } from "@/lib/ui/action";
import { addActivity } from "@/lib/core/notify";
import { FileError, MAX_FILE_BYTES, formFile, saveFile } from "@/lib/core/files";
import type { OrgContext } from "@/lib/core/context";
import { operationalProducts } from "@/lib/apps/operational-products";
import { generateVariants, saveAttribute } from "@/lib/apps/sales-extras";
import { linkVariants, unlinkVariant } from "@/lib/apps/variants";
import { archiveFamily, assignFamily, listFamilies, loadSuggestedFamilies, resolveClassification, saveFamily, specsFromForm } from "@/lib/apps/families";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

/** IVA elegido en la ficha («TAXED:19», «EXEMPT:0», «EXCLUDED:0») → tipo y tarifa. Sin el selector, la tarifa escrita. */
function vatFrom(form: FormData) {
  const choice = s(form, "vatChoice");
  if (!choice) return {};
  const [vatType, rate] = choice.split(":");
  return { vatType, taxRate: vatType === "TAXED" ? rate : "0" };
}

/** Ficha ampliada: solo los campos que trae el formulario (vacío = se borra). */
function detailsFrom(form: FormData) {
  const keys = ["brand", "manufacturerRef", "salesDescription", "internalNotes", "weightKg", "volumeL", "lengthCm", "widthCm", "heightCm",
    "unspscCode", "incRate", "invimaCode", "purchaseUnit", "purchaseFactor", "contentQty", "contentUnit", "maxStock", "leadTimeDays"] as const;
  const out: Record<string, unknown> = Object.fromEntries(keys.filter((k) => form.has(k)).map((k) => [k, (k === "unspscCode" ? s(form, k).replace(/\s+/g, "") : s(form, k)) || null]));
  // Casilla: el formulario manda un campo oculto para saber que la trae (sin marcar no llega nada)
  if (form.has("requiresLotExpiryShown")) out.requiresLotExpiry = form.get("requiresLotExpiry") === "on";
  return out;
}

/** SKU libre a partir del nombre (p. ej. «Filtro de aire» → FIL-001) para quien crea sin escribirlo. */
async function autoSku(ctx: Awaited<ReturnType<typeof actionContext>>, name: string) {
  const prefix = (name.normalize("NFD").replace(/[^A-Za-z0-9]/g, "").slice(0, 3).toUpperCase() || "PRD").padEnd(3, "X");
  const taken = new Set((await ctx.db.product.findMany({ where: { sku: { startsWith: `${prefix}-` } }, select: { sku: true } })).map((p) => p.sku));
  for (let n = 1; ; n++) { const sku = `${prefix}-${String(n).padStart(3, "0")}`; if (!taken.has(sku)) return sku; }
}

export async function saveProductForm(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const defs = await getFieldDefs(ctx.db, "product");
    const cf = customFieldsFromForm(defs, form);
    if (!cf.ok) throw new ValidationError(cf.errors);
    const payload = {
      sku: s(form, "sku"), barcode: form.has("barcode") ? s(form, "barcode") : undefined, name: s(form, "name"), category: s(form, "category") || undefined, unit: s(form, "unit") || "UND",
      price: s(form, "price") || 0, cost: s(form, "cost") || 0, minStock: s(form, "minStock") || 0, taxRate: s(form, "taxRate") || 19,
      kind: s(form, "kind") || "GOODS", invoicePolicy: s(form, "invoicePolicy") || "ORDER", tracking: form.has("tracking") ? s(form, "tracking") || "none" : undefined, defaultSupplierId: s(form, "defaultSupplierId") || null,
      canBeSold: form.get("canBeSold") === "on", canBePurchased: form.get("canBePurchased") === "on", customFields: cf.values,
      ...vatFrom(form), ...detailsFrom(form),
    };
    const id = s(form, "id");
    // Un rol con costos ocultos no ve el campo: se conserva el costo actual
    if (ctx.restricted("deny:costs")) payload.cost = id ? String((await ctx.db.product.findUniqueOrThrow({ where: { id } })).cost) : 0;
    // Familia, grupo y subgrupo (los escritos como nuevos se crean aquí) con sus características, solo si el formulario los trae
    const familyId = form.has("familyId") ? await resolveClassification(ctx, s(form, "familyId") || null, [s(form, "newFamily"), s(form, "newGroup"), s(form, "newSubgroup")]) : null;
    const familyData = form.has("familyId") ? { familyId, specs: await specsFromForm(ctx, familyId, form) } : null;
    // Un campo personalizado con el mismo nombre que una característica de la familia se muestra una sola vez: se mantiene igual a ella
    if (familyData?.familyId) {
      const fam = (await listFamilies(ctx)).options.find((o) => o.id === familyData.familyId);
      for (const d of defs) {
        const f = fam?.fields.find((x) => sameLabel(x.label) === sameLabel(d.label));
        if (!f) continue;
        const [v, err] = validateField(d, (familyData.specs as Record<string, unknown>)[f.key] ?? "");
        if (!err) (payload.customFields as Record<string, unknown>)[d.key] = v;
      }
    }
    const image = formFile(form, "image");
    if (image && !image.type.startsWith("image/")) throw new ValidationError({ image: "La imagen debe ser PNG, JPG, WEBP o GIF" });
    // Se revisa antes de guardar nada: una imagen muy pesada no deja el producto creado a medias
    if (image && image.size > MAX_FILE_BYTES) throw new ValidationError({ image: `La imagen supera ${MAX_FILE_BYTES / 1024 / 1024} MB: redúcela e intenta de nuevo` });
    if (id) {
      const prevFamily = familyData ? (await ctx.db.product.findUniqueOrThrow({ where: { id }, select: { familyId: true } })).familyId : null;
      await updateProduct(ctx, id, payload);
      if (familyData) {
        await ctx.db.product.update({ where: { id }, data: familyData });
        if (prevFamily !== familyData.familyId) {
          const { options } = await listFamilies(ctx);
          const nm = (x: string | null) => (x && options.find((f) => f.id === x)?.label) || "Sin clasificar";
          await addActivity(ctx, "product", id, `Clasificación: ${nm(prevFamily)} → ${nm(familyData.familyId)}`, "TRACKING");
        }
      }
      await applyImage(ctx, id, image, form.get("removeImage") === "1");
      revalidatePath(`/products/${id}`);
      return { ok: "Producto guardado" };
    }
    if (!payload.sku && payload.name.length >= 2) payload.sku = await autoSku(ctx, payload.name);
    // Producto, familia y existencia inicial en una sola transacción
    const p = await createProduct(ctx, { ...payload, stock: s(form, "stock") || 0 }, { family: familyData ?? undefined });
    // El producto ya quedó creado: si la imagen falla se avisa en su ficha (no un error que invite a guardarlo otra vez)
    const imageOk = await applyImage(ctx, p.id, image, false).then(() => true, (e) => { console.error("[ORKEST] Imagen del producto", p.id, e); return false; });
    if (!imageOk) redirect(`/products/${p.id}?aviso=imagen`);
    // Creado desde Existencias: se vuelve allí con el producto ya elegido en el panel
    if (s(form, "back") === "inventory" && p.kind === "GOODS") { revalidatePath("/inventory"); redirect(`/inventory?move=${p.id}`); }
    redirect(`/products/${p.id}`);
  });
}

export async function toggleArchive(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const active = s(form, "active") === "1";
    await setProductActive(ctx, s(form, "id"), active);
    revalidatePath(`/products/${s(form, "id")}`);
    return { ok: active ? "Producto restaurado" : "Producto archivado" };
  });
}

export async function addPackPriceAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const productId = s(form, "productId");
    await addPackPrice(ctx, productId, { label: s(form, "label"), qty: Number(s(form, "qty")), totalPrice: Number(s(form, "totalPrice")) });
    revalidatePath(`/products/${productId}`);
    return { ok: "Paquete agregado" };
  });
}

export async function removePackPriceAction(form: FormData) {
  const ctx = await actionContext("products.write", "products");
  await ifExists(() => removePackPrice(ctx, s(form, "id")));
  revalidatePath("/products", "layout");
}

/** Lista de precios del proveedor (ficha del producto). Requiere permiso de compras. */
export async function saveSupplierPriceAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("purchasing.write", "purchasing");
    const productId = s(form, "productId");
    const r = await saveSupplierPrice(ctx, { productId, supplierId: s(form, "supplierId"), price: s(form, "price"), minQty: s(form, "minQty"), leadDays: s(form, "leadDays"), validUntil: s(form, "validUntil") });
    const sup = await ctx.db.supplier.findUnique({ where: { id: r.supplierId }, select: { name: true } });
    await addActivity(ctx, "product", productId, `Precio de compra de ${sup?.name ?? "proveedor"}: ${Number(r.price).toLocaleString("es-CO")}`);
    revalidatePath(`/products/${productId}`);
    return { ok: `Precio de ${sup?.name ?? "proveedor"} guardado` };
  });
}

export async function deleteSupplierPriceAction(form: FormData) {
  const ctx = await actionContext("purchasing.write", "purchasing");
  await ifExists(() => deleteSupplierPrice(ctx, s(form, "id")));
  revalidatePath("/products", "layout");
}

export async function addComboItemAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const comboId = s(form, "comboId");
    // El buscador entrega "[SKU] Nombre": se resuelve por SKU
    const sku = s(form, "component").match(/^\[(.+?)\]/)?.[1] ?? s(form, "component");
    const part = await ctx.db.product.findFirst({ where: { sku } });
    if (!part) throw new ValidationError({ component: "Elige un producto de la lista" });
    await addComboItem(ctx, comboId, part.id, Number(s(form, "quantity")) || 1);
    revalidatePath(`/products/${comboId}`);
    return { ok: "Producto agregado al combo" };
  });
}

export async function removeComboItemAction(form: FormData) {
  const ctx = await actionContext("products.write", "products");
  await ifExists(() => removeComboItem(ctx, s(form, "comboId"), s(form, "lineId")));
  revalidatePath(`/products/${s(form, "comboId")}`);
}

/**
 * Productos parecidos al nombre que se está escribiendo, para preguntar «¿es una variante?»
 * antes de crear un registro repetido (p. ej. la misma abrazadera en otra medida).
 */
export async function similarProducts(name: string): Promise<{ id: string; sku: string; name: string; parentId: string | null }[]> {
  const ctx = await actionContext("products.read", "products");
  const words = name.replace(/\[[^\]]*\]/g, " ").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2).slice(0, 2);
  if (!words.length) return [];
  return ctx.db.product.findMany({
    where: { ...operationalProducts(ctx.org.slug), active: true, kind: { not: "COMBO" }, AND: words.map((w) => ({ name: { contains: w, mode: "insensitive" as const } })) },
    select: { id: true, sku: true, name: true, parentId: true }, orderBy: { name: "asc" }, take: 5,
  });
}

/**
 * Crea variantes desde la ficha: con atributos existentes (casillas) o con uno nuevo escrito ahí mismo
 * («Medida: 10-04, 10-06»), sin tener que ir a otra pantalla.
 */
export async function createVariantsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const productId = s(form, "productId");
    const selection: Record<string, string[]> = {};
    for (const [k, v] of form.entries()) if (k.startsWith("attr:")) (selection[k.slice(5)] ??= []).push(String(v));
    const newName = s(form, "newAttr"), newValues = s(form, "newValues").split(/[,\n]/).map((v) => v.trim()).filter(Boolean);
    if (newName || newValues.length) {
      if (!newName) throw new ValidationError({ newAttr: "Escribe qué cambia entre variantes (ej. Talla)" });
      if (!newValues.length) throw new ValidationError({ newValues: "Escribe los valores separados por coma" });
      const existing = await ctx.db.productAttribute.findFirst({ where: { name: { equals: newName, mode: "insensitive" } } });
      const attr = await saveAttribute(ctx, { id: existing?.id, name: existing?.name ?? newName, values: [...(existing?.values ?? []), ...newValues] });
      selection[attr.name] = [...new Set([...(selection[attr.name] ?? []), ...newValues])];
    }
    const r = await generateVariants(ctx, productId, selection);
    revalidatePath(`/products/${productId}`);
    return { ok: `${r.created} variante(s) creada(s)${r.skipped ? ` · ${r.skipped} ya existían` : ""}` };
  });
}

/** Vincula productos sueltos como variantes de este (conservan SKU, existencias e historial). */
export async function linkVariantsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const parentId = s(form, "parentId");
    const items = form.getAll("pick").map(String).map((id) => ({ id, value: s(form, `value:${id}`) }));
    const count = await linkVariants(ctx, parentId, s(form, "attribute"), items);
    revalidatePath(`/products/${parentId}`);
    return { ok: `${count} producto(s) agrupado(s) como variantes` };
  });
}

export async function unlinkVariantAction(form: FormData) {
  const ctx = await actionContext("products.write", "products");
  await ifExists(() => unlinkVariant(ctx, s(form, "id")));
  revalidatePath("/products", "layout");
}

/** Guarda la imagen principal (o la quita). La anterior queda en el historial de archivos. */
async function applyImage(ctx: OrgContext, productId: string, image: File | null, remove: boolean) {
  if (image) {
    try {
      const fileId = await saveFile(ctx, image, { entityType: "product_image", entityId: productId });
      await ctx.db.product.update({ where: { id: productId }, data: { imageFileId: fileId } });
    } catch (e) {
      if (e instanceof FileError) throw new ValidationError({ image: e.message });
      throw e;
    }
  } else if (remove) {
    await ctx.db.product.update({ where: { id: productId }, data: { imageFileId: null } });
  }
}

// ───────────── Familias ─────────────

export async function saveFamilyAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const f = await saveFamily(ctx, { id: s(form, "id") || undefined, name: s(form, "name"), parentId: s(form, "parentId") || null, template: form.has("template") ? String(form.get("template") ?? "") : undefined });
    revalidatePath("/products/families");
    return { ok: `«${f.name}» quedó guardado` };
  });
}

export async function archiveFamilyAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    await archiveFamily(ctx, s(form, "id"));
    revalidatePath("/products/families");
    return { ok: "Archivado" };
  });
}

export async function loadSuggestedFamiliesAction(_: ActionResult): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const n = await loadSuggestedFamilies(ctx);
    revalidatePath("/products/families");
    return { ok: n ? `${n} familias y grupos creados` : "Ya tenías todas las familias sugeridas" };
  });
}

export async function assignFamilyAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const n = await assignFamily(ctx, form.getAll("pick").map(String), s(form, "familyId") || null);
    revalidatePath("/products/families");
    revalidatePath("/products");
    return { ok: `${n} producto(s) clasificados` };
  });
}

// ───────────── Kits ─────────────
export async function comboModeAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const mode = s(form, "mode") === "assembled" ? "assembled" : "virtual";
    await setComboMode(ctx, s(form, "comboId"), mode);
    revalidatePath(`/products/${s(form, "comboId")}`);
    return { ok: mode === "assembled" ? "Ahora se arma por adelantado" : "Ahora se arma al vender" };
  });
}

export async function assembleKitsAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const qty = Number(s(form, "quantity"));
    if (s(form, "op") === "disassemble") await disassembleKits(ctx, s(form, "comboId"), qty, s(form, "warehouseId") || undefined);
    else await assembleKits(ctx, s(form, "comboId"), qty, s(form, "warehouseId") || undefined);
    revalidatePath(`/products/${s(form, "comboId")}`);
    const pl = qty === 1 ? "" : "s";
    return { ok: s(form, "op") === "disassemble" ? `${qty} kit${pl} desarmado${pl}: sus componentes volvieron al almacén` : `${qty} kit${pl} armado${pl} y guardado${pl} en inventario` };
  });
}
