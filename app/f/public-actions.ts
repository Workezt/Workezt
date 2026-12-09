"use server";

import { redirect } from "next/navigation";
import { ValidationError } from "@/lib/apps/crm";
import { requestDevice } from "@/lib/core/auth";
import { customerReply, rateTicket, submitPublicTicket } from "@/lib/apps/helpdesk";
import { submitPublicSurvey } from "@/lib/apps/surveys";
import { acceptQuote, declineQuote } from "@/lib/apps/sales-extras";

/** Acciones públicas (sin sesión): soporte y encuestas. Los errores vuelven a la página como ?error=. */
const s = (form: FormData, k: string) => String(form.get(k) ?? "");
const msg = (e: unknown) => {
  if (e instanceof ValidationError) return Object.values(e.errors)[0] ?? "Revisa los datos";
  console.error("[ORKEST] Error en formulario público:", e);
  return "No se pudo enviar. Intenta de nuevo.";
};

export async function sendTicket(slug: string, form: FormData) {
  let token = "";
  try {
    const { ip } = await requestDevice();
    const r = await submitPublicTicket(slug, {
      ip: ip ?? undefined,
      teamId: s(form, "teamId"), name: s(form, "name"), email: s(form, "email"), phone: s(form, "phone"),
      subject: s(form, "subject"), description: s(form, "description"), honeypot: s(form, "website"), startedAt: Number(s(form, "t")) || 0,
    });
    token = r.token;
  } catch (e) {
    redirect(`/f/${encodeURIComponent(slug)}/soporte?error=${encodeURIComponent(msg(e))}`);
  }
  redirect(`/f/t/${token}?new=1`);
}

export async function sendCustomerReply(token: string, form: FormData) {
  try {
    await customerReply(token, s(form, "body"));
  } catch (e) {
    redirect(`/f/t/${token}?error=${encodeURIComponent(msg(e))}`);
  }
  redirect(`/f/t/${token}?sent=1`);
}

export async function sendRating(token: string, form: FormData) {
  try {
    await rateTicket(token, Number(s(form, "rating")), s(form, "comment"));
  } catch (e) {
    redirect(`/f/t/${token}?error=${encodeURIComponent(msg(e))}`);
  }
  redirect(`/f/t/${token}?rated=1`);
}

export async function sendSurvey(token: string, form: FormData) {
  try {
    const answers: Record<string, string | string[]> = {};
    for (const [k, v] of form.entries()) {
      if (!k.startsWith("q_")) continue;
      const id = k.slice(2);
      const prev = answers[id];
      answers[id] = prev === undefined ? String(v) : [...(Array.isArray(prev) ? prev : [prev]), String(v)];
    }
    const { ip } = await requestDevice();
    await submitPublicSurvey(token, { name: s(form, "respondentName"), answers, honeypot: s(form, "website"), ip: ip ?? undefined });
  } catch (e) {
    redirect(`/f/s/${token}?error=${encodeURIComponent(msg(e))}`);
  }
  redirect(`/f/s/${token}?done=1`);
}

/** Cotización en línea: aceptar con firma o rechazar (devuelven error al formulario o redirigen al terminar). */
export async function acceptQuoteAction(token: string, _: { error?: string } | undefined, form: FormData) {
  try {
    await acceptQuote(token, { name: s(form, "name"), signature: s(form, "signature"), accept: form.get("accept") === "on" });
  } catch (e) {
    return { error: msg(e) };
  }
  redirect(`/f/q/${token}?done=accepted`);
}

export async function declineQuoteAction(token: string, _: { error?: string } | undefined, form: FormData) {
  try {
    await declineQuote(token, s(form, "reason"));
  } catch (e) {
    return { error: msg(e) };
  }
  redirect(`/f/q/${token}?done=declined`);
}
