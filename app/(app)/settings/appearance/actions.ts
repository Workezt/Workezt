"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/core/prisma";
import { actionContext } from "@/lib/core/context";
import { audit } from "@/lib/core/notify";
import { json } from "@/lib/core/db";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { normalizeTheme } from "@/lib/ui/theme";

export async function saveAppearance(d: { theme: unknown; displayName: string; logoUrl: string }): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("org.settings.manage");
    const theme = normalizeTheme(d?.theme);
    const logo = String(d?.logoUrl ?? "").trim(), displayName = String(d?.displayName ?? "").trim().slice(0, 80);
    // Solo https:// o una ruta interna de la app ("//otro-sitio.com" es una URL externa disfrazada de ruta)
    const internal = logo.startsWith("/") && !logo.startsWith("//") && !logo.startsWith("/\\");
    const valid = (/^https:\/\/[^\s"'<>]+$/i.test(logo) || internal) && logo.length <= 2000;
    if (logo && logo !== ctx.org.branding.logoUrl && !valid) return { error: "El logo debe ser una dirección que empiece por https:// (o una ruta interna)" };
    const branding = { ...(ctx.org.branding as object), displayName: displayName || undefined, logoUrl: logo || undefined, primaryColor: theme.accent, theme };
    await prisma.organization.update({ where: { id: ctx.orgId }, data: { branding: json(branding) } });
    await audit(ctx, "AppearanceUpdated", "organization", ctx.orgId, { theme });
    revalidatePath("/", "layout");
    return { ok: "Apariencia guardada" };
  });
}

export async function saveCompanyLogo(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("org.settings.manage");
    const branding = { ...ctx.org.branding };
    if (form.get("operation") === "remove") {
      delete branding.logoUrl;
    } else {
      const file = form.get("logo");
      if (!(file instanceof File) || file.size === 0) return { error: "Selecciona una imagen." };
      if (file.size > 900 * 1024) return { error: "La imagen debe pesar hasta 900 KB." };
      try {
        const { default: sharp } = await import("sharp");
        const image = sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 16_000_000 });
        const { format } = await image.metadata();
        if (!format || !["png", "jpeg", "webp"].includes(format)) return { error: "Usa una imagen PNG, JPG o WebP." };
        const buffer = await image.rotate().resize(512, 256, { fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
        branding.logoUrl = `data:image/webp;base64,${buffer.toString("base64")}`;
      } catch {
        return { error: "No se pudo leer la imagen. Usa un PNG, JPG o WebP válido." };
      }
    }
    await prisma.organization.update({ where: { id: ctx.orgId }, data: { branding: json(branding) } });
    await audit(ctx, "CompanyLogoUpdated", "organization", ctx.orgId, { hasLogo: Boolean(branding.logoUrl) });
    revalidatePath("/", "layout");
    return { ok: branding.logoUrl ? "Logo guardado." : "Logo eliminado." };
  });
}
