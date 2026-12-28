"use server";

import { parseAmount } from "@/lib/core/parse";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { audit } from "@/lib/core/notify";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { ValidationError } from "@/lib/apps/crm";
import { adjustCard, generateCards, importCards, saveProgram } from "@/lib/apps/loyalty";
import { generateVariants, saveAttribute, saveDeliveryMethod, saveTeam, saveTemplate, type TemplateLine } from "@/lib/apps/sales-extras";

const manage = () => actionContext("sales.quotes.write", "sales");
/** Equipos y métodos de entrega: configuración de Ventas (no cualquier vendedor). */
const settings = () => actionContext("sales.settings", "sales");
/** Programas, tarjetas regalo y ajustes de puntos crean saldo canjeable: solo quien administra la lealtad (no cualquier vendedor). */
const manageLoyalty = () => actionContext("sales.loyalty.manage", "sales");
const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const numOrNull = (v: string) => parseAmount(v);
/** Al editar, si el formulario no trae «activo» se conserva como estaba (un archivado no revive). */
const activeOf = (f: FormData, prev?: { active: boolean } | null) => (f.has("active") ? f.get("active") !== "off" : prev?.active ?? true);
const done = (path: string, ok: string): ActionResult => {
  revalidatePath(path, "layout");
  return { ok };
};

export async function upsertTeam(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await settings();
    await saveTeam(ctx, { id: s(form, "id") || undefined, name: s(form, "name"), leaderId: s(form, "leaderId") || undefined, memberIds: form.getAll("memberIds").map(String), monthlyTarget: numOrNull(s(form, "monthlyTarget")) ?? 0, active: activeOf(form, await ctx.db.salesTeam.findUnique({ where: { id: s(form, "id") }, select: { active: true } })) });
    return done("/sales/teams", "Equipo guardado");
  });
}

export async function toggleTeam(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await settings();
    const t = await ctx.db.salesTeam.findUniqueOrThrow({ where: { id: s(form, "id") } });
    await ctx.db.salesTeam.update({ where: { id: t.id }, data: { active: !t.active } });
    return done("/sales/teams", t.active ? "Equipo archivado" : "Equipo activado");
  });
}

export async function upsertTemplate(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await manage();
    const id = s(form, "id");
    const prev = id ? await ctx.db.quoteTemplate.findUniqueOrThrow({ where: { id } }) : null;
    await saveTemplate(ctx, { id: id || undefined, name: s(form, "name"), validityDays: Number(s(form, "validityDays") || 30), terms: s(form, "terms"), lines: (prev?.lines as TemplateLine[]) ?? [] });
    return done("/sales/templates", "Plantilla guardada");
  });
}

export async function deleteTemplate(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await manage();
    await ctx.db.quoteTemplate.delete({ where: { id: s(form, "id") } });
    return done("/sales/templates", "Plantilla eliminada");
  });
}

export async function upsertDelivery(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await settings();
    await saveDeliveryMethod(ctx, { id: s(form, "id") || undefined, name: s(form, "name"), price: numOrNull(s(form, "price")) ?? 0, taxRate: Number(s(form, "taxRate") || 19), freeOver: numOrNull(s(form, "freeOver")), active: activeOf(form, await ctx.db.deliveryMethod.findUnique({ where: { id: s(form, "id") }, select: { active: true } })) });
    return done("/sales/delivery", "Método de entrega guardado");
  });
}

export async function toggleDelivery(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await settings();
    const m = await ctx.db.deliveryMethod.findUniqueOrThrow({ where: { id: s(form, "id") } });
    await ctx.db.deliveryMethod.update({ where: { id: m.id }, data: { active: !m.active } });
    return done("/sales/delivery", m.active ? "Método desactivado" : "Método activado");
  });
}

const programInput = (form: FormData) => ({
  id: s(form, "id") || undefined, name: s(form, "name"), type: s(form, "type"), active: form.get("active") === "on", pos: form.get("pos") === "on",
  earnPoints: Number(s(form, "earnPoints") || 1), earnPerAmount: numOrNull(s(form, "earnPerAmount")) ?? 1000, pointValue: numOrNull(s(form, "pointValue")) ?? 0, minRedeem: Number(s(form, "minRedeem") || 0),
  discountPct: s(form, "discountMode") === "pct" ? numOrNull(s(form, "discount")) : null, discountFixed: s(form, "discountMode") === "fixed" ? numOrNull(s(form, "discount")) : null,
  minAmount: numOrNull(s(form, "minAmount")) ?? 0, code: s(form, "code"), validFrom: s(form, "validFrom"), validUntil: s(form, "validUntil"),
});

export async function createProgram(_: ActionResult, form: FormData): Promise<ActionResult> {
  let id = "";
  const res = await safeAction(async () => {
    const ctx = await manageLoyalty();
    id = (await saveProgram(ctx, { ...programInput(form), active: true, pos: true })).id;
  });
  if (res?.error) return res;
  revalidatePath("/sales/loyalty", "layout");
  redirect(`/sales/loyalty/${id}`);
}

export async function updateProgram(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await manageLoyalty();
    await saveProgram(ctx, programInput(form));
    return done("/sales/loyalty", "Programa guardado");
  });
}

export async function makeCards(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await manageLoyalty();
    const codes = await generateCards(ctx, s(form, "programId"), Number(s(form, "count") || 1), { amount: numOrNull(s(form, "amount")) ?? undefined, customerId: s(form, "customerId") || undefined, expiresAt: s(form, "expiresAt") || undefined });
    await audit(ctx, "generate", "loyalty_program", s(form, "programId"), { count: codes.length });
    return done("/sales/loyalty", `${codes.length} código(s) generado(s): ${codes.slice(0, 10).join(", ")}${codes.length > 10 ? "…" : ""}`);
  });
}

export async function importProgramCards(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await manageLoyalty();
    const r = await importCards(ctx, s(form, "programId"), String(form.get("text") ?? ""));
    await audit(ctx, "import", "loyalty_program", s(form, "programId"), { created: r.created, updated: r.updated });
    const msg = `${r.created} tarjeta(s) creada(s), ${r.updated} actualizada(s)`;
    return done("/sales/loyalty", r.errors.length ? `${msg}. Avisos: ${r.errors.slice(0, 5).join(" | ")}${r.errors.length > 5 ? ` (+${r.errors.length - 5})` : ""}` : msg);
  });
}

export async function adjustPoints(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await manageLoyalty();
    const delta = numOrNull(s(form, "delta"));
    if (delta === null) throw new ValidationError({ delta: "Indica cuánto sumar o restar" });
    await adjustCard(ctx, s(form, "cardId"), delta, s(form, "reason"));
    await audit(ctx, "adjust", "loyalty_card", s(form, "cardId"), { delta, reason: s(form, "reason") });
    return done("/sales/loyalty", "Saldo ajustado");
  });
}

export async function upsertAttribute(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    await saveAttribute(ctx, { id: s(form, "id") || undefined, name: s(form, "name"), values: s(form, "values").split(/[,\n]/) });
    return done("/products/variants", "Atributo guardado");
  });
}

export async function makeVariants(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("products.write", "products");
    const selection: Record<string, string[]> = {};
    for (const [k, v] of form.entries()) if (k.startsWith("attr:")) (selection[k.slice(5)] ??= []).push(String(v));
    const r = await generateVariants(ctx, s(form, "productId"), selection);
    return done("/products/variants", `${r.created} variante(s) creada(s)${r.skipped ? ` · ${r.skipped} ya existían` : ""}`);
  });
}
