"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { audit } from "@/lib/core/notify";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { parseAmount } from "@/lib/apps/accounting";
import { approveSessionDifference, buildOrder, closeSession, createOrder, DENOMINATIONS, openSession, PAY_METHODS, refundOrder, retryPosStock, saveRegister, setRegisterActive, type Buyer, type CartLine, type CartPayment, type PayMethod } from "@/lib/apps/pos";
import { customerRewards } from "@/lib/apps/loyalty";
import { addCashMove, CASH_KIND } from "@/lib/apps/pos-extras";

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
    // Contado por medio (count_<método>) y conteo de billetes y monedas (den_<valor>)
    const counted: Record<string, number> = {};
    for (const m of PAY_METHODS) if (m.id !== "cash" && s(form, `count_${m.id}`)) counted[m.id] = money(s(form, `count_${m.id}`));
    const denominations: Record<string, number> = {};
    for (const d of DENOMINATIONS) { const v = s(form, `den_${d}`); if (v) denominations[String(d)] = Number(v); }
    const r = await closeSession(ctx, s(form, "sessionId"), money(s(form, "closingCash")), s(form, "note"), { manager: ctx.can("pos.manage"), counted, denominations });
    await audit(ctx, "close", "pos_session", s(form, "sessionId"), { expected: r.expectedCash, difference: r.difference, needsApproval: r.needsApproval });
    revalidatePath("/pos", "layout");
    const diff = r.difference === 0 ? "sin diferencias" : `${r.difference > 0 ? "sobrante" : "faltante"} de ${Math.abs(r.difference).toLocaleString("es-CO")}`;
    return { ok: `Turno cerrado: ${diff}${r.needsApproval && !r.approved ? ". La diferencia queda pendiente de aprobación de un supervisor" : ""}` };
  });
}

export type CheckoutResult = { ok?: boolean; error?: string; orderId?: string; number?: string; change?: number; warning?: string | null; points?: number };
export type CartPayload = { customerId?: string; buyer?: Buyer; lines: CartLine[]; payments: CartPayment[]; rewardCodes?: string[]; redeemCardId?: string; note?: string; /** Clave única del cobro (evita cobrar dos veces) */ clientKey?: string };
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
    const r = await createOrder(ctx, sessionId, payload, { manager: ctx.can("pos.manage") });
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
    // Devolución parcial: qty_<lineId> por cada línea marcada
    const only = [...form.entries()].filter(([k, v]) => k.startsWith("qty_") && Number(v) > 0).map(([k, v]) => ({ lineId: k.slice(4), quantity: Number(String(v).replace(",", ".")) }));
    const r = await refundOrder(ctx, s(form, "orderId"), (s(form, "method") || "cash") as PayMethod, s(form, "mode") === "partial" ? only : undefined);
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
      receiptHeader: s(form, "receiptHeader"), receiptFooter: s(form, "receiptFooter"), autoPrint: form.get("autoPrint") === "on",
      maxDiscountPct: Number(s(form, "maxDiscountPct") || 100), allowPriceChange: form.get("allowPriceChange") === "on",
      quickCash: s(form, "quickCash").split(/[,\s]+/).map((v) => parseAmount(v)).filter((v) => v > 0),
      cashTolerance: s(form, "cashTolerance") ? parseAmount(s(form, "cashTolerance")) : undefined,
    });
    revalidatePath("/pos", "layout");
    return { ok: "Caja guardada" };
  });
}

export async function toggleRegister(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("pos.manage", "pos");
    const r = await ctx.db.posRegister.findUniqueOrThrow({ where: { id: s(form, "id") } });
    await setRegisterActive(ctx, r.id, !r.active);
    revalidatePath("/pos", "layout");
    return { ok: r.active ? "Caja desactivada" : "Caja activada" };
  });
}

export async function cashMoveAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await sell();
    const m = await addCashMove(ctx, s(form, "sessionId"), { kind: s(form, "kind"), amount: money(s(form, "amount")), reason: s(form, "reason"), counterJournalId: s(form, "counterJournalId") || undefined, accountCode: s(form, "accountCode") || undefined, reference: s(form, "reference") || undefined }, { manager: ctx.can("pos.manage") });
    await audit(ctx, "cash_move", "pos_session", s(form, "sessionId"), { kind: m.kind, amount: Number(m.amount), reason: m.reason });
    revalidatePath(`/pos/session/${s(form, "sessionId")}`);
    return { ok: `${CASH_KIND[m.kind]} registrada` };
  });
}

/** El supervisor aprueba la diferencia de arqueo de un turno cerrado por fuera de la tolerancia. */
export async function approveDifference(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("pos.manage", "pos");
    await approveSessionDifference(ctx, s(form, "sessionId"), s(form, "approvalNote"));
    await audit(ctx, "approve_difference", "pos_session", s(form, "sessionId"), { note: s(form, "approvalNote") });
    revalidatePath(`/pos/session/${s(form, "sessionId")}`);
    return { ok: "Diferencia aprobada" };
  });
}

/** Reintenta el inventario que quedó pendiente en una venta o devolución. */
export async function retryStock(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("pos.manage", "pos");
    await retryPosStock(ctx, s(form, "orderId"));
    revalidatePath("/pos", "layout");
    return { ok: "Inventario movido" };
  });
}
