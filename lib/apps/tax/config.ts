import type { ExecContext } from "@/lib/core/context";
import { json } from "@/lib/core/db";
import { parseDateKey } from "@/lib/core/parse";
import { ValidationError } from "../crm";

/**
 * Ajustes del módulo que no tienen columna propia: se guardan en la configuración de la app «tax» (OrganizationModule.config).
 * - uvt: valor de la UVT por año, para cuando la DIAN publique uno que Workezt aún no trae (o para corregirlo).
 * - certificate: vencimiento del certificado de firma digital con el que el proveedor firma los documentos.
 * - agent: la empresa como agente retenedor que el RUT no dice por sí solo:
 *   · reteIca: agente de retención de ICA en su municipio (lo designa cada acuerdo municipal); sin esto no se practica ReteICA.
 *   · naturalPerson: persona natural agente de retención en la fuente (ingresos o patrimonio del año anterior ≥ 30.000 UVT, art. 368-2 E.T.).
 */
export type AgentConfig = { reteIca: boolean; naturalPerson: boolean };
export type TaxConfig = { uvt: Record<string, number>; certificate: { expiresAt: string; holder: string } | null; agent: AgentConfig };

export async function taxConfig(ctx: ExecContext): Promise<TaxConfig> {
  const m = await ctx.db.organizationModule.findFirst({ where: { moduleKey: "tax" }, select: { config: true } });
  const c = (m?.config ?? {}) as Partial<TaxConfig>;
  const uvt = Object.fromEntries(Object.entries(c.uvt ?? {}).filter(([y, v]) => /^\d{4}$/.test(y) && Number(v) > 0).map(([y, v]) => [y, Number(v)]));
  const cert = c.certificate && /^\d{4}-\d{2}-\d{2}$/.test(String(c.certificate.expiresAt)) ? { expiresAt: String(c.certificate.expiresAt), holder: String(c.certificate.holder ?? "") } : null;
  const ag = (c.agent ?? {}) as Partial<AgentConfig>;
  return { uvt, certificate: cert, agent: { reteIca: ag.reteIca === true, naturalPerson: ag.naturalPerson === true } };
}

/** Cambia la configuración guardada de la app Impuestos (lo usan también los borradores de formularios, ver forms/settings.ts). */
export async function patch(ctx: ExecContext, change: (c: Record<string, unknown>) => Record<string, unknown>) {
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
  if (expiresAt && parseDateKey(expiresAt) !== expiresAt) throw new ValidationError({ certExpiresAt: "Fecha inválida" });
  await patch(ctx, (c) => ({ ...c, certificate: expiresAt ? { expiresAt, holder: holder.trim() } : null }));
}

/** La empresa como agente de ReteICA y, si es persona natural, como agente de retención en la fuente. */
export async function saveAgent(ctx: ExecContext, d: Partial<AgentConfig>) {
  await patch(ctx, (c) => {
    const cur = (c.agent ?? {}) as Partial<AgentConfig>;
    return { ...c, agent: { reteIca: d.reteIca ?? cur.reteIca === true, naturalPerson: d.naturalPerson ?? cur.naturalPerson === true } };
  });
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
