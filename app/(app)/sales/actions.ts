"use server";

import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { createQuote, updateQuote } from "@/lib/apps/sales";
import { revalidatePath } from "next/cache";
import { safeAction } from "@/lib/ui/action";
import { addActivity } from "@/lib/core/notify";
import type { ActionResult } from "@/components/action-form";
import { customFieldsFromForm, getFieldDefs } from "@/lib/core/custom-fields";
import { headers } from "next/headers";
import { customerRewards, redeemCard, resolveCode, type RewardLine } from "@/lib/apps/loyalty";
import { ensurePortalToken, shareQuote, templateFromQuote } from "@/lib/apps/sales-extras";
import { canSeeCustomer, canSeeOpportunity, ValidationError } from "@/lib/apps/crm";
import type { OrgContext } from "@/lib/core/context";

/** El vendedor limitado a lo suyo solo trabaja con sus clientes (o los que no tienen responsable). */
async function assertCustomerVisible(ctx: OrgContext, customerId: string) {
  if (!customerId) return;
  const c = await ctx.db.customer.findUnique({ where: { id: customerId }, select: { ownerId: true } });
  if (!c || !canSeeCustomer(ctx, c)) throw new ValidationError({ customerId: "Cliente no encontrado" });
}

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const quotePayload = (form: FormData) => ({
  customerId: s(form, "customerId"), validUntil: s(form, "validUntil") || null, paymentTermId: s(form, "paymentTermId") || null,
  pricelistId: s(form, "pricelistId") || null, // Al editar, vaciarlas las borra; al crear, vacías toman las de la empresa
  terms: s(form, "terms") || (s(form, "id") && form.has("terms") ? "" : undefined), notes: s(form, "notes") || (s(form, "id") && form.has("notes") ? "" : undefined),
  teamId: form.has("teamId") ? s(form, "teamId") || null : undefined, paymentMethod: form.has("paymentMethod") ? s(form, "paymentMethod") || null : undefined,
  channel: form.has("channel") ? s(form, "channel") || null : undefined,
  customerPoRef: s(form, "customerPoRef") || null, deliveryPlace: s(form, "deliveryPlace") || null, deliveryTime: s(form, "deliveryTime") || null,
  globalDiscountPct: s(form, "globalDiscountPct").replace(",", ".") || 0,
  lines: JSON.parse(s(form, "lines") || "[]"),
});
/** La comisión del vendedor solo la fija quien administra Ventas. */
const commission = (ctx: OrgContext, form: FormData) => (ctx.can("sales.settings") && form.has("commissionPct") ? { commissionPct: s(form, "commissionPct").replace(",", ".") || null } : {});

export async function saveQuote(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sales.quotes.write", "sales");
    const id = s(form, "id");
    // Campos de Studio de la cotización (se validan de nuevo al guardar)
    const defs = await getFieldDefs(ctx.db, "quote");
    const cf = customFieldsFromForm(defs, form);
    if (!cf.ok) return { error: Object.values(cf.errors).join(" · ") };
    const payload = { ...quotePayload(form), ...commission(ctx, form), ...(defs.length ? { customFields: cf.values } : {}) };
    await assertCustomerVisible(ctx, payload.customerId);
    if (id) {
      const q = await ctx.db.quote.findUnique({ where: { id }, select: { ownerId: true } });
      if (!q || (ctx.restricted("scope:own:sales") && q.ownerId !== ctx.user.id)) return { error: "Cotización no encontrada" };
      const { reasons } = await updateQuote(ctx, id, payload);
      revalidatePath(`/sales/quotes/${id}`);
      return { ok: reasons.length ? `Cambios guardados. Al registrar la aceptación requerirá aprobación: ${reasons.join(" · ")}` : "Cambios guardados" };
    }
    const q = await createQuote(ctx, payload);
    const oppId = s(form, "opportunityId");
    const opp = oppId ? await ctx.db.opportunity.findUnique({ where: { id: oppId }, select: { id: true, ownerId: true } }) : null;
    if (opp && canSeeOpportunity(ctx, opp)) {
      await ctx.db.quote.update({ where: { id: q.id }, data: { opportunityId: oppId } });
      await ctx.db.opportunity.update({ where: { id: oppId }, data: { lastActivityAt: new Date() } });
      await addActivity(ctx, "opportunity", oppId, `Cotización ${q.number} creada`, "SYSTEM");
    }
    redirect(`/sales/quotes/${q.id}`);
  });
}

// ───────────────────────────── Ventas 2: recompensas, compartir, plantillas ─────────────────────────────

export type RewardResult = { line?: RewardLine; error?: string };
type DocTotals = { customerId: string; subtotal: number; total: number; taxRate: number };

/** El editor pide la línea de descuento de un cupón, código, tarjeta regalo o canje de puntos. */
export async function quoteReward(doc: DocTotals, input: { code?: string; cardId?: string }): Promise<RewardResult> {
  let out: RewardLine | undefined;
  const res = await safeAction(async () => {
    const ctx = await actionContext("sales.quotes.write", "sales");
    if (!doc.customerId) throw new ValidationError({ customerId: "Primero elige el cliente" });
    await assertCustomerVisible(ctx, doc.customerId);
    out = input.cardId ? await redeemCard(ctx, input.cardId, doc) : await resolveCode(ctx, input.code ?? "", doc);
  });
  return res?.error ? { error: res.error } : { line: out };
}

/** Tarjetas de puntos / regalo del cliente con saldo (para el botón Recompensa). */
export async function rewardsOf(customerId: string) {
  const ctx = await actionContext("sales.quotes.read", "sales");
  if (!customerId) return [];
  // Los códigos de tarjetas regalo sirven como dinero: solo los ve quien ve al cliente
  const c = await ctx.db.customer.findUnique({ where: { id: customerId }, select: { ownerId: true } });
  if (!c || !canSeeCustomer(ctx, c)) return [];
  const cards = await customerRewards(ctx, customerId);
  return cards.map((c) => ({ id: c.id, code: c.code, points: Number(c.points), program: c.program.name, type: c.program.type, value: Number(c.program.pointValue) }));
}

async function origin() {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

export type ShareResult = { error?: string; url?: string; wa?: string; mail?: string; portal?: string; hasPhone?: boolean; hasEmail?: boolean };

export async function shareQuoteAction(quoteId: string, channel: "whatsapp" | "email" | "link"): Promise<ShareResult> {
  let out: ShareResult = {};
  const res = await safeAction(async () => {
    const ctx = await actionContext("sales.quotes.write", "sales");
    const q = await ctx.db.quote.findUnique({ where: { id: quoteId }, select: { ownerId: true, customerId: true } });
    if (!q || (ctx.restricted("scope:own:sales") && q.ownerId !== ctx.user.id)) throw new ValidationError({ id: "Cotización no encontrada" });
    const o = await origin();
    const r = await shareQuote(ctx, quoteId, o, channel);
    out = { ...r, portal: `${o}/f/c/${await ensurePortalToken(ctx, q.customerId)}` };
  });
  if (res?.error) return { error: res.error };
  revalidatePath(`/sales/quotes/${quoteId}`);
  return out;
}

export async function saveAsTemplate(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("sales.quotes.write", "sales");
    const q = await ctx.db.quote.findUnique({ where: { id: s(form, "id") }, select: { ownerId: true } });
    if (!q || (ctx.restricted("scope:own:sales") && q.ownerId !== ctx.user.id)) return { error: "Cotización no encontrada" };
    const t = await templateFromQuote(ctx, s(form, "id"), s(form, "name"));
    revalidatePath("/sales/templates");
    return { ok: `Plantilla "${t.name}" guardada` };
  });
}
