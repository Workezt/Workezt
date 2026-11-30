"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/components/action-form";
import { requireContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";

export async function saveProfileName(_previous: ActionResult, form: FormData): Promise<ActionResult> {
  const { user } = await requireContext();
  const value = form.get("name");
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length < 2 || name.length > 100) return { error: "Escribe un nombre de entre 2 y 100 caracteres." };
  if (name !== user.name) {
    await prisma.user.update({ where: { id: user.id }, data: { name } });
    revalidatePath("/", "layout");
  }
  return { ok: "Perfil guardado." };
}
