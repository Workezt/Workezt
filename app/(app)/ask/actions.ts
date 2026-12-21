"use server";

import { actionContext } from "@/lib/core/context";
import { askAI, askEnabled, AskProviderError, ASK_MODEL, type ChatTurn } from "@/lib/intelligence/agent";
import { ask } from "@/lib/intelligence/tools";
import { ASK_ACTION, ASK_PER_HOUR, completeAiSlot, reserveAiSlot } from "@/lib/intelligence/limits";

/** «ia»: respondió la IA (OpenAI) con las herramientas de lectura; «basic»: el planificador por palabras clave. */
export type AskResult = { text: string; tools: string[]; mode: "ia" | "basic"; error?: boolean };
/** Un dato guardado (nombre de cliente, nota…) no puede volverse enlace ni formato en la respuesta. */
const cell = (c: unknown) => String(c).replace(/[|\n]/g, " ").replace(/[[\]*`]/g, "");

/** Pregunta a Ask Workezt. Con la IA del asistente (OPENAI_API_KEY) responde con herramientas de lectura; sin ella, el planificador básico por palabras clave. */
export async function askOrkest(history: ChatTurn[], question: string): Promise<AskResult> {
  const ctx = await actionContext("intelligence.ask");
  if (!ctx.flags.has("intelligence.ask")) throw new Error("Ask Workezt no está habilitado");
  const q = String(question ?? "").trim().slice(0, 2000);
  // Llega del navegador: solo turnos válidos y de tamaño razonable
  const turns = (Array.isArray(history) ? history : []).filter((t) => (t?.role === "user" || t?.role === "assistant") && typeof t.text === "string" && t.text.trim()).slice(-10).map((t) => ({ role: t.role, text: t.text.slice(0, 6000) }));
  if (!q) return { text: "Escribe una pregunta.", tools: [], mode: "basic" };

  if (!askEnabled()) {
    // Sin IA no hay costo: basta el conteo por hora (cada consulta básica deja su fila de auditoría)
    const recent = await ctx.db.auditLog.count({ where: { actorId: ctx.user.id, action: ASK_ACTION, createdAt: { gte: new Date(Date.now() - 3600_000) } } });
    if (recent >= ASK_PER_HOUR) return { text: `Llegaste al límite de ${ASK_PER_HOUR} preguntas por hora. Intenta de nuevo más tarde.`, tools: [], mode: "basic", error: true };
    let r: Awaited<ReturnType<typeof ask>>;
    try { r = await ask(ctx, q); } catch (e) {
      console.error("[ask]", e);
      return { text: "No pude completar la consulta. Intenta de nuevo o reformúlala.", tools: [], mode: "basic", error: true };
    }
    const table = r.table?.rows.length ? `\n\n| ${r.table.columns.join(" | ")} |\n|${r.table.columns.map(() => "---").join("|")}|\n${r.table.rows.map((row) => `| ${row.map(cell).join(" | ")} |`).join("\n")}` : "";
    const links = r.links?.length ? `\n\n${r.links.map((l) => `[${l.label}](${l.href})`).join(" · ")}` : "";
    return { text: r.answer + table + links, tools: r.tool ? [r.tool] : [], mode: "basic" };
  }

  // El cupo se reserva antes de llamar a la IA (por persona y por empresa): varias preguntas a la vez no pasan el tope
  const slot = await reserveAiSlot(ctx, "ask", { question: q, model: ASK_MODEL });
  if (!slot.ok) return { text: slot.message, tools: [], mode: "ia", error: true };
  try {
    const reply = await askAI(ctx, turns, q);
    await completeAiSlot(ctx, slot.id, { question: q, tools: reply.tools, model: ASK_MODEL });
    return { ...reply, mode: "ia" };
  } catch (e) {
    console.error("[ask]", e);
    // La fila reservada se queda: una pregunta fallida igual consume
    await completeAiSlot(ctx, slot.id, { question: q, model: ASK_MODEL, error: e instanceof Error ? e.name : "error" });
    if (e instanceof AskProviderError && (e.status === 401 || e.status === 403)) return { text: "La conexión con la IA no está funcionando. Avisa al administrador de Workezt.", tools: [], mode: "ia", error: true };
    if (e instanceof AskProviderError && /insufficient_quota|credit_balance/.test(e.message)) return { text: "La IA no tiene saldo disponible en este momento. Avisa al administrador de Workezt.", tools: [], mode: "ia", error: true };
    if (e instanceof AskProviderError && e.status === 429) return { text: "Hay muchas consultas en este momento. Intenta de nuevo en unos segundos.", tools: [], mode: "ia", error: true };
    if (e instanceof AskProviderError) return { text: `El servicio de IA respondió con un error (${e.status}). Intenta de nuevo.`, tools: [], mode: "ia", error: true };
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) return { text: "La IA tardó demasiado en responder. Intenta con una pregunta más concreta.", tools: [], mode: "ia", error: true };
    return { text: "No pude completar la consulta. Intenta reformularla.", tools: [], mode: "ia", error: true };
  }
}
