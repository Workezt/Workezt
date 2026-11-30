"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { audit } from "@/lib/core/notify";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { parseAmount } from "@/lib/apps/accounting";
import { buildOrder, closeSession, createOrder, openSession, refundOrder, saveRegister, type CartLine, type CartPayment, type PayMethod } from "@/lib/apps/pos";
import { customerRewards } from "@/lib/apps/loyalty";

const sell = () => actionContext("pos.write", "pos");
const s = (form: FormData, k: string) => String(form.get(k) ?? "").trim();
const money = (v: string) => (v ? parseAmount(v) : 0);

export async function openShift(_: ActionResult, form: FormData): Promise<ActionResult> {
  let id = "";
  const res = await safeAction(async () => {
    const ctx = await sell();
    id = (await openSession(ctx, s(form, "registerId"), money(s(form, "openingCash")))).id;
  });
  if (res?.error) return res;
  revalidatePath("/pos", "layout");
  redirect(`/pos/session/${id}`);
}

export async function closeShift(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await sell();
    const r = await closeSession(ctx, s(form, "sessionId"), money(s(form, "closingCash")), s(form, "note"));
    await audit(ctx, "close", "pos_session", s(form, "sessionId"), { expected: r.expectedCash, difference: r.difference });
    revalidatePath("/pos", "layout");
    const diff = r.difference === 0 ? "sin diferencias" : `${r.difference > 0 ? "sobrante" : "faltante"} de ${Math.abs(r.difference).toLocaleString("es-CO")}`;
    return { ok: `Turno cerrado: ${diff}` };
  });
}

export type CheckoutResult = { ok?: boolean; error?: string; orderId?: string; number?: string; change?: number; warning?: string | null; points?: number };
export type CartPayload = { customerId?: string; lines: CartLine[]; payments: CartPayment[]; rewardCodes?: string[]; redeemCardId?: string };
export type PreviewResult = { error?: string; subtotal?: number; tax?: number; total?: number; rewards?: { description: string; amount: number }[] };

/** Vista previa de la venta con recompensas (mismo cálculo que el cobro). */
export async function previewOrder(payload: Omit<CartPayload, "payments">): Promise<PreviewResult> {
  let out: PreviewResult = {};
  const res = await safeAction(async () => {
    const ctx = await sell();
    const r = await buildOrder(ctx, payload);
    out = { subtotal: r.priced.subtotal, tax: r.priced.tax, total: r.priced.total, rewards: r.rewards.map((x) => ({ description: x.description, amount: Math.round(x.unitPrice * (1 + x.taxRate / 100) * 100) / 100 })) };
  });
  return res?.error ? { error: res.error } : out;
}

/** Tarjetas de puntos y regalo del cliente (para canjear en caja). */
export async function posCustomerCards(customerId: string) {
  const ctx = await sell();
  if (!customerId) return [];
  return (await customerRewards(ctx, customerId)).filter((c) => c.program.pos).map((c) => ({ id: c.id, code: c.code, points: Number(c.points), program: c.program.name, type: c.program.type, value: Number(c.program.pointValue) }));
}

/** Cobro desde la terminal (llamado directo desde el componente cliente). */
export async function checkout(sessionId: string, payload: CartPayload): Promise<CheckoutResult> {
  let out: CheckoutResult = {};
  const res = await safeAction(async () => {
    const ctx = await sell();
    const r = await createOrder(ctx, sessionId, payload);
    out = { ok: true, orderId: r.order.id, number: r.order.number, change: r.change, warning: r.stockWarning, points: r.points };
  });
  if (res?.error) return { error: res.error };
  revalidatePath(`/pos/session/${sessionId}`);
  return out;
}

export async function refund(_: ActionResult, form: FormData): Promise<ActionResult> {
  let id = "";
  const res = await safeAction(async () => {
    const ctx = await actionContext("pos.manage", "pos");
    const r = await refundOrder(ctx, s(form, "orderId"), (s(form, "method") || "cash") as PayMethod);
    await audit(ctx, "refund", "pos_order", s(form, "orderId"), { refund: r.number });
    id = r.id;
  });
  if (res?.error) return res;
  revalidatePath("/pos", "layout");
  redirect(`/pos/orders/${id}`);
}

export async function upsertRegister(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("pos.manage", "pos");
    await saveRegister(ctx, {
      id: s(form, "id") || undefined, name: s(form, "name"), warehouseId: s(form, "warehouseId"),
      cashJournalId: s(form, "cashJournalId"), cardJournalId: s(form, "cardJournalId"), transferJournalId: s(form, "transferJournalId"),
    });
    revalidatePath("/pos", "layout");
    return { ok: "Caja guardada" };
  });
}

export async function toggleRegister(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("pos.manage", "pos");
    const r = await ctx.db.posRegister.findUniqueOrThrow({ where: { id: s(form, "id") } });
    await ctx.db.posRegister.update({ where: { id: r.id }, data: { active: !r.active } });
    revalidatePath("/pos", "layout");
    return { ok: r.active ? "Caja desactivada" : "Caja activada" };
  });
}
