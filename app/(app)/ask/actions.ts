"use server";

import { actionContext } from "@/lib/core/context";
import { askAI, askEnabled, AskProviderError, ASK_MODEL, type ChatTurn } from "@/lib/intelligence/agent";
import { ask } from "@/lib/intelligence/tools";

export type AskResult = { text: string; tools: string[]; mode: "claude" | "basic"; error?: boolean };

/** Tope de preguntas por persona y hora: cada consulta con IA tiene costo. */
const MAX_PER_HOUR = 60;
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
  const recent = await ctx.db.auditLog.count({ where: { actorId: ctx.user.id, action: "IntelligenceQuery", createdAt: { gte: new Date(Date.now() - 3600_000) } } });
  if (recent >= MAX_PER_HOUR) return { text: `Llegaste al límite de ${MAX_PER_HOUR} preguntas por hora. Intenta de nuevo más tarde.`, tools: [], mode: askEnabled() ? "claude" : "basic", error: true };

  if (!askEnabled()) {
    let r: Awaited<ReturnType<typeof ask>>;
    try { r = await ask(ctx, q); } catch (e) {
      console.error("[ask]", e);
      return { text: "No pude completar la consulta. Intenta de nuevo o reformúlala.", tools: [], mode: "basic", error: true };
    }
    const table = r.table?.rows.length ? `\n\n| ${r.table.columns.join(" | ")} |\n|${r.table.columns.map(() => "---").join("|")}|\n${r.table.rows.map((row) => `| ${row.map(cell).join(" | ")} |`).join("\n")}` : "";
    const links = r.links?.length ? `\n\n${r.links.map((l) => `[${l.label}](${l.href})`).join(" · ")}` : "";
    return { text: r.answer + table + links, tools: r.tool ? [r.tool] : [], mode: "basic" };
  }

  try {
    const reply = await askAI(ctx, turns, q);
    await ctx.db.auditLog.create({ data: { organizationId: ctx.orgId, actorId: ctx.user.id, action: "IntelligenceQuery", entityType: "intelligence", changes: { question: q, tools: reply.tools, model: ASK_MODEL } } });
    return { ...reply, mode: "claude" };
  } catch (e) {
    console.error("[ask]", e);
    // También cuenta para el tope por hora: una pregunta fallida igual consume
    await ctx.db.auditLog.create({ data: { organizationId: ctx.orgId, actorId: ctx.user.id, action: "IntelligenceQuery", entityType: "intelligence", changes: { question: q, model: ASK_MODEL, error: e instanceof Error ? e.name : "error" } } }).catch(() => {});
    if (e instanceof AskProviderError && (e.status === 401 || e.status === 403)) return { text: "La conexión con la IA no está funcionando. Avisa al administrador de Workezt.", tools: [], mode: "claude", error: true };
    if (e instanceof AskProviderError && /insufficient_quota|credit_balance/.test(e.message)) return { text: "La IA no tiene saldo disponible en este momento. Avisa al administrador de Workezt.", tools: [], mode: "claude", error: true };
    if (e instanceof AskProviderError && e.status === 429) return { text: "Hay muchas consultas en este momento. Intenta de nuevo en unos segundos.", tools: [], mode: "claude", error: true };
    if (e instanceof AskProviderError) return { text: `El servicio de IA respondió con un error (${e.status}). Intenta de nuevo.`, tools: [], mode: "claude", error: true };
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) return { text: "La IA tardó demasiado en responder. Intenta con una pregunta más concreta.", tools: [], mode: "claude", error: true };
    return { text: "No pude completar la consulta. Intenta reformularla.", tools: [], mode: "claude", error: true };
  }
}
