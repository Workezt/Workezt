"use server";

import { requireContext } from "@/lib/core/context";
import { askGuide, guideEnabled, guideSystemPrompt, type GuideTurn } from "@/lib/intelligence/guide";

/** Límite simple por persona (en memoria): 30 preguntas cada 10 minutos. */
const WINDOW = 10 * 60_000;
const LIMIT = 30;
const usage = new Map<string, number[]>();

export async function askOrca(path: string, history: GuideTurn[]): Promise<{ text?: string; error?: string }> {
  const ctx = await requireContext();
  if (!guideEnabled()) return { error: "La guía de IA no está configurada." };
  const now = Date.now();
  const recent = (usage.get(ctx.user.id) ?? []).filter((t) => now - t < WINDOW);
  if (recent.length >= LIMIT) return { error: "Hiciste muchas preguntas seguidas. Intenta de nuevo en unos minutos." };
  usage.set(ctx.user.id, [...recent, now]);

  const turns = history
    .filter((t) => (t.role === "user" || t.role === "assistant") && typeof t.text === "string" && t.text.trim())
    .slice(-12)
    .map((t) => ({ role: t.role, text: t.text.slice(0, 2000) }));
  if (turns.at(-1)?.role !== "user") return { error: "Escribe tu pregunta." };
  try {
    return { text: await askGuide(await guideSystemPrompt(ctx, String(path).slice(0, 200)), turns) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "La guía no está disponible en este momento." };
  }
}
