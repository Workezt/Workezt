import type { ExecContext } from "@/lib/core/context";
import { json } from "@/lib/core/db";
import { ValidationError } from "../crm";

/**
 * Ajustes del módulo que no tienen columna propia: se guardan en la configuración de la app «tax» (OrganizationModule.config).
 * - uvt: valor de la UVT por año, para cuando la DIAN publique uno que Workezt aún no trae (o para corregirlo).
 * - certificate: vencimiento del certificado de firma digital con el que el proveedor firma los documentos.
 */
export type TaxConfig = { uvt: Record<string, number>; certificate: { expiresAt: string; holder: string } | null };

export async function taxConfig(ctx: ExecContext): Promise<TaxConfig> {
  const m = await ctx.db.organizationModule.findFirst({ where: { moduleKey: "tax" }, select: { config: true } });
  const c = (m?.config ?? {}) as Partial<TaxConfig>;
  const uvt = Object.fromEntries(Object.entries(c.uvt ?? {}).filter(([y, v]) => /^\d{4}$/.test(y) && Number(v) > 0).map(([y, v]) => [y, Number(v)]));
  const cert = c.certificate && /^\d{4}-\d{2}-\d{2}$/.test(String(c.certificate.expiresAt)) ? { expiresAt: String(c.certificate.expiresAt), holder: String(c.certificate.holder ?? "") } : null;
  return { uvt, certificate: cert };
}

async function patch(ctx: ExecContext, change: (c: Record<string, unknown>) => Record<string, unknown>) {
  const m = await ctx.db.organizationModule.findFirst({ where: { moduleKey: "tax" } });
  if (!m) throw new ValidationError({ module: "La app Impuestos y DIAN no está activa" });
  await ctx.db.organizationModule.update({ where: { id: m.id }, data: { config: json(change({ ...((m.config ?? {}) as Record<string, unknown>) })) } });
}

/** Fija (o quita, con valor vacío) la UVT de un año. */
export async function saveUvt(ctx: ExecContext, year: number, value: number | null) {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new ValidationError({ year: "Año inválido" });
  if (value != null && (!Number.isFinite(value) || value < 10_000 || value > 500_000)) throw new ValidationError({ value: "Escribe el valor de la UVT en pesos (p. ej. 52374)" });
  await patch(ctx, (c) => {
    const uvt = { ...((c.uvt ?? {}) as Record<string, number>) };
    if (value == null) delete uvt[String(year)]; else uvt[String(year)] = Math.round(value);
    return { ...c, uvt };
  });
}

/** Registra la fecha de vencimiento del certificado de firma digital (vacía = se borra). */
export async function saveCertificate(ctx: ExecContext, expiresAt: string, holder = "") {
  if (expiresAt && !/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) throw new ValidationError({ certExpiresAt: "Fecha inválida" });
  await patch(ctx, (c) => ({ ...c, certificate: expiresAt ? { expiresAt, holder: holder.trim() } : null }));
}

/** Aviso del certificado: vencido o por vencer en 30 días. */
export function certificateAlert(cert: TaxConfig["certificate"], now = new Date()): { text: string; tone: "rose" | "amber" } | null {
  if (!cert) return null;
  const today = now.toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
  const days = Math.round((Date.parse(`${cert.expiresAt}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (days < 0) return { text: `El certificado de firma digital venció el ${cert.expiresAt}: los documentos electrónicos no se pueden firmar hasta renovarlo.`, tone: "rose" };
  if (days <= 30) return { text: `El certificado de firma digital vence en ${days} ${days === 1 ? "día" : "días"} (${cert.expiresAt}). Renuévalo con tu proveedor.`, tone: "amber" };
  return null;
}
