"use server";

import { requireContext } from "@/lib/core/context";
import { askGuide, guideEnabled, guideSystemPrompt, GUIDE_MODEL, type GuideTurn } from "@/lib/intelligence/guide";
import { completeAiSlot, reserveAiSlot } from "@/lib/intelligence/limits";

export async function askOrca(path: string, history: GuideTurn[]): Promise<{ text?: string; error?: string }> {
  const ctx = await requireContext();
  if (!guideEnabled()) return { error: "La guía de IA no está configurada." };
  const turns = history
    .filter((t) => (t.role === "user" || t.role === "assistant") && typeof t.text === "string" && t.text.trim())
    .slice(-12)
    .map((t) => ({ role: t.role, text: t.text.slice(0, 2000) }));
  if (turns.at(-1)?.role !== "user") return { error: "Escribe tu pregunta." };
  // Tope en la base de datos (vale para todas las instancias): 30 preguntas cada 10 minutos por persona y el tope diario de la empresa
  const page = String(path).slice(0, 200);
  const slot = await reserveAiSlot(ctx, "guide", { path: page, model: GUIDE_MODEL });
  if (!slot.ok) return { error: slot.message };
  try {
    const text = await askGuide(await guideSystemPrompt(ctx, page), turns);
    await completeAiSlot(ctx, slot.id, { path: page, model: GUIDE_MODEL });
    return { text };
  } catch (e) {
    await completeAiSlot(ctx, slot.id, { path: page, model: GUIDE_MODEL, error: e instanceof Error ? e.name : "error" });
    return { error: e instanceof Error ? e.message : "La guía no está disponible en este momento." };
  }
}
