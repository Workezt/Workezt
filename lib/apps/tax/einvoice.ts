import { createHash } from "node:crypto";
import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { nextNumber } from "@/lib/core/db";
import { ValidationError } from "../crm";
import { einvoiceGaps, orgProfile, partnerProfile } from "./fiscal";
import { providerFor, type SendResult } from "./providers";
import { certificateAlert, taxConfig } from "./config";
import { prisma } from "@/lib/core/prisma";
import type { TenantDb } from "@/lib/core/db";
import { audit } from "@/lib/core/notify";
import { monthEmployeeShare, payrollParams } from "../payroll";
import { payProfile } from "../payroll-run";

/**
 * Documentos electrónicos DIAN por medio de un proveedor tecnológico:
 * - Factura electrónica de venta (Res. 000165 de 2023, anexo técnico 1.9) → CUFE
 * - Notas crédito y débito → CUDE
 * - Documento soporte en adquisiciones a no obligados a facturar (Res. 000167 de 2021) → CUDS
 * - Nómina electrónica (Res. 000013 de 2021) → CUNE
 * Workezt arma el documento, numera con la resolución vigente y calcula el código único; el proveedor lo
 * convierte a XML UBL 2.1, lo firma y lo valida ante la DIAN (validación previa), y devuelve el resultado.
 */

const n = (v: unknown) => Number(v ?? 0);
const f2 = (v: number) => (Math.round(v * 100) / 100).toFixed(2);
const TZ = "America/Bogota";

export const DOC_LABEL: Record<string, string> = {
  INVOICE: "Factura electrónica de venta", CREDIT_NOTE: "Nota crédito electrónica", DEBIT_NOTE: "Nota débito electrónica",
  SUPPORT_DOC: "Documento soporte", PAYROLL: "Nómina electrónica",
};
export const RESOLUTION_TYPES = [
  { code: "INVOICE", label: "Factura electrónica de venta", needsDian: true },
  { code: "SUPPORT_DOC", label: "Documento soporte (compras a no obligados)", needsDian: true },
  { code: "CREDIT_NOTE", label: "Notas crédito (prefijo propio)", needsDian: false },
  { code: "DEBIT_NOTE", label: "Notas débito (prefijo propio)", needsDian: false },
  { code: "PAYROLL", label: "Nómina electrónica (prefijo propio)", needsDian: false },
] as const;
export const STATUS_LABEL: Record<string, string> = { draft: "Por enviar", sending: "Enviando", sent: "Enviado", accepted: "Aceptado DIAN", rejected: "Rechazado" };
export const STATUS_TONE: Record<string, "slate" | "blue" | "emerald" | "rose"> = { draft: "slate", sending: "blue", sent: "blue", accepted: "emerald", rejected: "rose" };
export const SIMULATED_PROVIDER = "simulated";
export const SIMULATED_LABEL = "Simulado (sin validez)";
/** Un documento «aceptado» por el simulador no fue validado por la DIAN: nunca se muestra como «Aceptado DIAN». */
export const isSimulated = (doc: { provider: string }) => doc.provider === SIMULATED_PROVIDER;
export function eDocStatusLabel(doc: { status: string; provider: string }) {
  if (isSimulated(doc) && doc.status === "accepted") return SIMULATED_LABEL;
  return STATUS_LABEL[doc.status] ?? doc.status;
}
export function eDocStatusTone(doc: { status: string; provider: string }): "slate" | "blue" | "emerald" | "rose" | "amber" {
  if (isSimulated(doc) && doc.status === "accepted") return "amber";
  return STATUS_TONE[doc.status] ?? "slate";
}
/** Un envío que lleva más que esto «enviando» se considera caído y se puede reintentar. */
const SENDING_TIMEOUT_MS = 2 * 60_000;

const sha384 = (s: string) => createHash("sha384").update(s, "utf8").digest("hex");

/** Fecha y hora local de emisión en el formato del anexo técnico (AAAA-MM-DD y HH:MM:SS-05:00). */
export function stamp(d: Date) {
  const date = d.toLocaleDateString("en-CA", { timeZone: TZ });
  const time = d.toLocaleTimeString("en-GB", { timeZone: TZ, hour12: false });
  return { date, time: `${time}-05:00` };
}

/** CUFE (factura) o CUDE (notas, con el PIN del software en lugar de la clave técnica). Anexo 1.9 §11.2. */
export function cufe(d: { number: string; date: string; time: string; subtotal: number; iva: number; inc: number; ica: number; total: number; issuerNit: string; buyerId: string; key: string; env: string }) {
  return sha384(`${d.number}${d.date}${d.time}${f2(d.subtotal)}01${f2(d.iva)}04${f2(d.inc)}03${f2(d.ica)}${f2(d.total)}${d.issuerNit}${d.buyerId}${d.key}${d.env}`);
}

/** CUDS del documento soporte (Res. 000167 de 2021, anexo técnico). */
export function cuds(d: { number: string; date: string; time: string; subtotal: number; iva: number; total: number; sellerId: string; buyerNit: string; pin: string; env: string }) {
  return sha384(`${d.number}${d.date}${d.time}${f2(d.subtotal)}01${f2(d.iva)}${f2(d.total)}${d.sellerId}${d.buyerNit}${d.pin}${d.env}`);
}

/** CUNE de la nómina individual (Res. 000013 de 2021; tipo de XML 102). */
export function cune(d: { number: string; date: string; time: string; earned: number; deducted: number; net: number; employerNit: string; employeeDoc: string; pin: string; env: string }) {
  return sha384(`${d.number}${d.date}${d.time}${f2(d.earned)}${f2(d.deducted)}${f2(d.net)}${d.employerNit}${d.employeeDoc}102${d.pin}${d.env}`);
}

/** URL del QR para consultar el documento en el catálogo de la DIAN. */
export const qrUrl = (uuid: string, env: string) => `https://catalogo-vpfe${env === "1" ? "" : "-hab"}.dian.gov.co/document/searchqr?documentkey=${uuid}`;

// ───────────────────────────── Configuración ─────────────────────────────

export async function settings(ctx: ExecContext) {
  return (await ctx.db.eInvoiceSettings.findUnique({ where: { organizationId: ctx.orgId } }))
    ?? { provider: "simulated", environment: "2", softwareId: "", softwarePin: "", apiUser: "", autoSend: false };
}

export async function saveSettings(ctx: ExecContext, d: { provider: string; environment: string; softwareId: string; softwarePin: string; apiUser: string; autoSend: boolean }) {
  const p = providerFor(d.provider);
  if (!p) throw new ValidationError({ provider: "Proveedor no disponible" });
  if (!["1", "2"].includes(d.environment)) throw new ValidationError({ environment: "Ambiente inválido" });
  if (d.environment === "1" && !p.production) throw new ValidationError({ environment: "El proveedor simulado no emite en producción: conecta un proveedor tecnológico autorizado" });
  const data = { provider: d.provider, environment: d.environment, softwareId: d.softwareId.trim(), softwarePin: d.softwarePin.trim(), apiUser: d.apiUser.trim(), autoSend: d.autoSend };
  return ctx.db.eInvoiceSettings.upsert({ where: { organizationId: ctx.orgId }, create: { organizationId: ctx.orgId, ...data }, update: data });
}

/**
 * Guarda una resolución. Los números ya usados por documentos reales no se pueden reutilizar. Los que solo usaron
 * documentos simulados (sin validez) se liberan cuando la empresa ya trabaja con un proveedor real: esos documentos
 * de prueba se borran al bajar el «siguiente número» (quedan en la auditoría). Con el simulador activo siguen
 * protegidos; para empezar de cero está «Borrar documentos de prueba (simulados)».
 */
export async function saveResolution(ctx: ExecContext, d: { id?: string; docType: string; number: string; issuedAt?: string; prefix: string; rangeFrom: number; rangeTo: number; next?: number; validFrom?: string; validTo?: string; technicalKey?: string; active: boolean }) {
  const type = RESOLUTION_TYPES.find((t) => t.code === d.docType);
  const errors: Record<string, string> = {};
  let freeSimulated: { docType: string; prefix: string; consecutive: { gte: number; lte: number }; provider: string } | null = null;
  if (!type) errors.docType = "Tipo inválido";
  const prefix = d.prefix.trim().toUpperCase();
  if (!/^[A-Z0-9]{0,4}$/.test(prefix)) errors.prefix = "El prefijo tiene máximo 4 letras o números";
  if (!Number.isInteger(d.rangeFrom) || d.rangeFrom < 1) errors.rangeFrom = "Rango inválido";
  if (!Number.isInteger(d.rangeTo) || d.rangeTo < d.rangeFrom) errors.rangeTo = "El rango final debe ser mayor que el inicial";
  const next = d.next ?? d.rangeFrom;
  if (!Number.isInteger(next) || next < d.rangeFrom || next > d.rangeTo + 1) errors.next = "El siguiente número debe estar dentro del rango";
  if (type?.needsDian) {
    if (!d.number.trim()) errors.number = "Escribe el número de la resolución de la DIAN";
    if (!d.validFrom || !d.validTo) errors.validTo = "Escribe la vigencia de la resolución";
    else if (d.validTo < d.validFrom) errors.validTo = "La vigencia final es anterior a la inicial";
    if (d.docType === "INVOICE" && !d.technicalKey?.trim()) errors.technicalKey = "La clave técnica la entrega la DIAN con la resolución (servicio de rangos de numeración)";
  }
  if (!errors.next && type) {
    // Un número ya emitido no se puede volver a usar (la DIAN rechaza el duplicado y la base también)
    const range = { docType: d.docType, prefix, consecutive: { gte: d.rangeFrom, lte: d.rangeTo } };
    const real = await ctx.db.eDocument.aggregate({ where: { ...range, provider: { not: SIMULATED_PROVIDER } }, _max: { consecutive: true } });
    const sim = await ctx.db.eDocument.aggregate({ where: { ...range, provider: SIMULATED_PROVIDER }, _max: { consecutive: true } });
    const cfg = await settings(ctx);
    const realMax = real?._max?.consecutive ?? null, simMax = sim?._max?.consecutive ?? null;
    if (realMax != null && next <= realMax) errors.next = `El ${prefix}${realMax} ya se emitió: el siguiente número debe ser ${realMax + 1} o mayor`;
    else if (simMax != null && next <= simMax) {
      if (cfg.provider === SIMULATED_PROVIDER) errors.next = `El ${prefix}${simMax} ya se emitió: el siguiente número debe ser ${simMax + 1} o mayor (son documentos simulados: para liberar esos números usa «Borrar documentos de prueba»)`;
      else freeSimulated = { ...range, consecutive: { gte: next, lte: d.rangeTo }, provider: SIMULATED_PROVIDER };
    }
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (freeSimulated) {
    const gone = await ctx.db.eDocument.findMany({ where: freeSimulated, select: { id: true, number: true, sourceType: true, sourceId: true } });
    await ctx.db.eDocument.deleteMany({ where: { ...freeSimulated, organizationId: ctx.orgId } });
    await audit(ctx, "edocument.simulated_purged", "dian_resolution", d.id ?? null, { reason: "Siguiente número bajado con proveedor real", count: gone.length, numbers: gone.map((g) => g.number).slice(0, 200) });
  }
  const day = (v?: string) => (v ? new Date(`${v}T00:00:00.000Z`) : null);
  const data = {
    docType: d.docType, number: d.number.trim(), issuedAt: day(d.issuedAt), prefix, rangeFrom: d.rangeFrom, rangeTo: d.rangeTo, next,
    validFrom: day(d.validFrom), validTo: day(d.validTo), technicalKey: d.technicalKey?.trim() ?? "", active: d.active,
  };
  if (d.active) await ctx.db.dianResolution.updateMany({ where: { docType: d.docType, active: true, ...(d.id ? { id: { not: d.id } } : {}) }, data: { active: false } });
  return d.id ? ctx.db.dianResolution.update({ where: { id: d.id }, data }) : ctx.db.dianResolution.create({ data: { organizationId: ctx.orgId, ...data } });
}

/** Alertas de las resoluciones: vencimiento cercano o rango casi agotado. */
export function resolutionAlerts(list: { docType: string; prefix: string; number: string; next: number; rangeTo: number; validTo: Date | null; active: boolean; rangeFrom: number }[], now = new Date()) {
  const out: string[] = [];
  for (const r of list.filter((x) => x.active)) {
    const name = `${DOC_LABEL[r.docType] ?? r.docType}${r.prefix ? ` ${r.prefix}` : ""}`;
    if (r.validTo) {
      // Días de calendario: la resolución vale todo su último día (validTo es una fecha, hoy se toma en hora de Colombia)
      const today = now.toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
      const days = Math.round((Date.parse(r.validTo.toISOString().slice(0, 10)) - Date.parse(today)) / 86_400_000);
      if (days < 0) out.push(`La resolución ${r.number} (${name}) venció: solicita una nueva en el portal de la DIAN.`);
      else if (days <= 30) out.push(`La resolución ${r.number} (${name}) vence en ${days} días.`);
    }
    const left = r.rangeTo - r.next + 1;
    const size = r.rangeTo - r.rangeFrom + 1;
    if (left <= 0) out.push(`Se agotó el rango de ${name}.`);
    else if (left <= Math.max(10, size * 0.1)) out.push(`Quedan ${left} números en el rango de ${name}.`);
  }
  return out;
}

// ───────────────────────────── Documentos de prueba (simulador) ─────────────────────────────

export const PURGE_CONFIRM = "BORRAR";

/** Cuántos documentos simulados hay, por tipo (para ofrecer borrarlos antes de emitir con validez). */
export async function simulatedSummary(ctx: ExecContext) {
  const rows = await ctx.db.eDocument.groupBy({ by: ["docType"], where: { provider: SIMULATED_PROVIDER }, _count: { _all: true } });
  return { total: rows.reduce((s, r) => s + r._count._all, 0), byType: Object.fromEntries(rows.map((r) => [r.docType, r._count._all])) as Record<string, number> };
}

/**
 * Borra los documentos electrónicos del simulador (todos los tipos) y devuelve la numeración al punto donde la deja
 * lo emitido con validez: cada resolución queda en el número siguiente al último documento real de su rango (o en
 * el inicial si no hay ninguno), y lo mismo el consecutivo propio de notas y nómina. Las facturas, compras y nóminas
 * de origen no se tocan: después se pueden emitir de nuevo, ya con el proveedor real.
 * Se exige escribir la confirmación y queda en la auditoría.
 */
export async function purgeSimulated(ctx: ExecContext, confirm: string) {
  if (confirm.trim().toUpperCase() !== PURGE_CONFIRM) throw new ValidationError({ confirm: `Escribe ${PURGE_CONFIRM} para confirmar` });
  const docs = await ctx.db.eDocument.findMany({ where: { provider: SIMULATED_PROVIDER }, select: { id: true, docType: true, number: true } });
  if (!docs.length) throw new ValidationError({ confirm: "No hay documentos simulados para borrar" });
  const cfg = await settings(ctx);
  const resets: { resolution: string; from: number; to: number }[] = [];
  await ctx.db.$transaction(async (t) => {
    const tx = t as unknown as TenantDb;
    // organizationId explícito además del filtro de tenantDb: un borrado masivo nunca puede salir de la empresa
    const org = ctx.orgId;
    await tx.eDocument.deleteMany({ where: { organizationId: org, provider: SIMULATED_PROVIDER } });
    for (const r of await tx.dianResolution.findMany({ where: { organizationId: org } })) {
      const used = await tx.eDocument.aggregate({ where: { organizationId: org, docType: r.docType, prefix: r.prefix, consecutive: { gte: r.rangeFrom, lte: r.rangeTo } }, _max: { consecutive: true } });
      const next = used._max.consecutive != null ? used._max.consecutive + 1 : r.rangeFrom;
      if (next !== r.next) {
        await tx.dianResolution.update({ where: { id: r.id, organizationId: org }, data: { next } });
        resets.push({ resolution: `${DOC_LABEL[r.docType] ?? r.docType} ${r.prefix}`.trim(), from: r.next, to: next });
      }
    }
    // Notas y nómina sin resolución: consecutivo propio (E-<tipo>) con prefijo fijo
    for (const docType of ["CREDIT_NOTE", "DEBIT_NOTE", "PAYROLL"]) {
      const used = await tx.eDocument.aggregate({ where: { organizationId: org, docType, resolutionId: null }, _max: { consecutive: true } });
      await tx.sequence.updateMany({ where: { organizationId: org, key: `E-${docType}` }, data: { value: used._max.consecutive ?? 0 } });
    }
  });
  const byType = docs.reduce<Record<string, number>>((m, d) => ({ ...m, [d.docType]: (m[d.docType] ?? 0) + 1 }), {});
  await audit(ctx, "edocument.simulated_purged", "edocument", null, { count: docs.length, byType, provider: cfg.provider, numbers: docs.map((d) => d.number).slice(0, 500), resets });
  return { count: docs.length, byType, resets };
}

/** Toma el siguiente consecutivo de la resolución activa (sin carreras: compara y suma). */
async function takeNumber(ctx: ExecContext, docType: string, at: Date) {
  const r = await ctx.db.dianResolution.findFirst({ where: { docType, active: true } });
  const type = RESOLUTION_TYPES.find((t) => t.code === docType)!;
  if (!r) {
    if (type.needsDian) throw new ValidationError({ resolution: `No hay resolución de numeración activa para ${DOC_LABEL[docType]}. Regístrala en Impuestos → Facturación electrónica.` });
    // Notas y nómina sin prefijo configurado: consecutivo propio
    const seq = await nextNumber(ctx.db, ctx.orgId, `E-${docType}`, 1);
    const consecutive = Number(seq.split("-").pop());
    const prefix = docType === "CREDIT_NOTE" ? "NC" : docType === "DEBIT_NOTE" ? "ND" : "NE";
    return { resolution: null, prefix, consecutive, number: `${prefix}${consecutive}` };
  }
  if (type.needsDian) {
    // La vigencia es por días calendario de Colombia (no por hora UTC)
    const today = stamp(at).date;
    const ymd = (d: Date) => d.toISOString().slice(0, 10);
    if (r.validFrom && today < ymd(r.validFrom)) throw new ValidationError({ resolution: `La resolución ${r.number} rige desde el ${ymd(r.validFrom)}: todavía no está vigente` });
    if (r.validTo && today > ymd(r.validTo)) throw new ValidationError({ resolution: `La resolución ${r.number} venció el ${ymd(r.validTo)}. Registra la nueva.` });
  }
  if (r.next > r.rangeTo) throw new ValidationError({ resolution: "Se agotó el rango autorizado. Solicita una nueva resolución." });
  const claimed = await ctx.db.dianResolution.updateMany({ where: { id: r.id, next: r.next }, data: { next: { increment: 1 } } });
  if (claimed.count !== 1) return takeNumber(ctx, docType, at);
  return { resolution: r, prefix: r.prefix, consecutive: r.next, number: `${r.prefix}${r.next}` };
}

// ───────────────────────────── Emisión ─────────────────────────────

type Party = { idType: string; idNumber: string; dv: string; legalName: string; personType: string; vatRegime: string; responsibilities: string[]; address: string; cityCode: string; cityName: string; department: string; country: string; einvoiceEmail: string; phone: string };
const party = (p: Party) => ({
  idType: p.idType, id: p.idNumber, dv: p.dv, name: p.legalName, personType: p.personType === "NATURAL" ? "2" : "1", vatRegime: p.vatRegime,
  responsibilities: p.responsibilities, address: { line: p.address, cityCode: p.cityCode, city: p.cityName, department: p.department, country: p.country }, email: p.einvoiceEmail, phone: p.phone,
});

/**
 * Agrupa impuestos por tributo y tarifa (TaxTotal del UBL): IVA (01) o impuesto nacional al consumo (04).
 * Las líneas excluidas de IVA no llevan TaxTotal (están fuera del impuesto); las exentas sí, al 0 %.
 */
function taxTotals(lines: { subtotal: number; taxRate: number; taxCode?: string; vatType?: string }[]) {
  const map = new Map<string, { code: string; rate: number; base: number; amount: number }>();
  for (const l of lines) {
    if (l.vatType === "EXCLUDED" && l.taxRate === 0) continue;
    const code = l.taxCode ?? "01";
    const k = `${code}|${l.taxRate}`;
    const cur = map.get(k) ?? { code, rate: l.taxRate, base: 0, amount: 0 };
    cur.base += l.subtotal; cur.amount += Math.round(l.subtotal * l.taxRate) / 100;
    map.set(k, cur);
  }
  return [...map.values()].map((t) => ({ code: t.code, name: t.code === "04" ? "INC" : "IVA", rate: t.rate, base: Math.round(t.base * 100) / 100, amount: Math.round(t.amount * 100) / 100 }));
}

/**
 * Tributo de cada línea según la ficha del producto: una tarifa del 8 % en un producto con impuesto al consumo del
 * 8 % (restaurantes, bares) es INC, no IVA; un 0 % se marca exento o excluido según el producto.
 */
async function lineTaxes<L extends { productId: string | null; taxRate: number }>(ctx: ExecContext, lines: L[]) {
  const ids = [...new Set(lines.map((l) => l.productId).filter(Boolean))] as string[];
  const products = ids.length ? await ctx.db.product.findMany({ where: { id: { in: ids } }, select: { id: true, vatType: true, incRate: true } }) : [];
  const byId = new Map(products.map((p) => [p.id, p]));
  return lines.map(({ productId, ...l }) => {
    const p = productId ? byId.get(productId) : undefined;
    const inc = p?.incRate != null && Number(p.incRate) > 0 && Number(p.incRate) === l.taxRate;
    const vatType = p && l.taxRate === 0 && (p.vatType === "EXEMPT" || p.vatType === "EXCLUDED") ? p.vatType : undefined;
    return { ...l, taxCode: inc ? "04" : "01", ...(vatType ? { vatType } : {}) };
  });
}

/** Conceptos de corrección de las notas (anexo técnico 1.9, tablas 13.2.4 y 13.2.5). */
export const CREDIT_CORRECTION: Record<string, string> = { "1": "Devolución parcial de los bienes o no aceptación parcial del servicio", "2": "Anulación de factura electrónica", "3": "Rebaja o descuento parcial o total", "4": "Ajuste de precio", "5": "Otros" };
export const DEBIT_CORRECTION: Record<string, string> = { "1": "Intereses", "2": "Gastos por cobrar", "3": "Cambio del valor", "4": "Otros" };

async function existing(ctx: ExecContext, docType: string, sourceType: string, sourceId: string) {
  return ctx.db.eDocument.findFirst({ where: { docType, sourceType, sourceId } });
}

type Prev = { id: string; status: string; updatedAt: Date; resolutionId: string | null; prefix: string; consecutive: number; number: string; messages: unknown };

/**
 * Número del documento: uno nuevo de la resolución o, si el documento anterior fue rechazado, el mismo
 * (un documento rechazado no existe para la DIAN: se corrige y se vuelve a enviar con el mismo número).
 */
async function numberFor(ctx: ExecContext, docType: string, at: Date, prev: Prev | null) {
  if (!prev) return takeNumber(ctx, docType, at);
  const resolution = prev.resolutionId ? await ctx.db.dianResolution.findUnique({ where: { id: prev.resolutionId } }) : null;
  return { resolution, prefix: prev.prefix, consecutive: prev.consecutive, number: prev.number };
}

const isUniqueError = (e: unknown) => (e as { code?: string })?.code === "P2002";

async function persistAndSend(ctx: ExecContext, d: { docType: string; sourceType: string; sourceId: string; resolutionId: string | null; prefix: string; consecutive: number; number: string; uuid: string; env: string; payload: object; refId?: string | null; issuedAt: Date }, prev: Prev | null = null) {
  const cfg = await settings(ctx);
  const data = { uuid: d.uuid, environment: d.env, provider: cfg.provider, qrData: qrUrl(d.uuid, d.env), payload: d.payload as object, refId: d.refId ?? null, issuedAt: d.issuedAt };
  if (prev) {
    const messages = [...((prev.messages as { at: string; text: string }[]) ?? []), { at: new Date().toISOString(), text: "Documento corregido con los datos actuales y enviado de nuevo con el mismo número." }];
    const claimed = await ctx.db.eDocument.updateMany({ where: { id: prev.id, status: "rejected", updatedAt: prev.updatedAt }, data: { ...data, status: "draft", messages } });
    if (claimed.count !== 1) throw new ValidationError({ status: "El documento cambió mientras se corregía. Recarga e inténtalo de nuevo." });
    return sendDocument(ctx, prev.id);
  }
  let doc;
  try {
    doc = await ctx.db.eDocument.create({ data: {
      organizationId: ctx.orgId, docType: d.docType, sourceType: d.sourceType, sourceId: d.sourceId, resolutionId: d.resolutionId, prefix: d.prefix, consecutive: d.consecutive,
      number: d.number, createdById: ctx.actorId, ...data,
    } });
  } catch (e) {
    // Dos clics al tiempo: el otro ya creó el documento de este origen; no se emite dos veces
    const other = isUniqueError(e) ? await existing(ctx, d.docType, d.sourceType, d.sourceId) : null;
    if (other) return other;
    if (isUniqueError(e)) throw new ValidationError({ number: `El número ${d.number} ya está usado por otro documento. Revisa el «siguiente número» de la resolución.` });
    throw e;
  }
  await emitEvent(ctx, "EDocumentCreated", "edocument", doc.id, { docType: d.docType, number: d.number });
  return sendDocument(ctx, doc.id);
}

/** Envía (o reenvía) el documento al proveedor tecnológico y guarda la respuesta de la DIAN. */
export async function sendDocument(ctx: ExecContext, id: string) {
  const doc = await ctx.db.eDocument.findUniqueOrThrow({ where: { id } });
  if (doc.status === "accepted") throw new ValidationError({ status: "El documento ya fue aceptado por la DIAN" });
  const cfg = await settings(ctx);
  const provider = providerFor(doc.provider) ?? providerFor(cfg.provider);
  if (!provider) throw new ValidationError({ provider: "Proveedor tecnológico no configurado" });
  // Un solo envío a la vez: dos clics en «Reenviar» no transmiten el documento dos veces
  const stale = new Date(Date.now() - SENDING_TIMEOUT_MS);
  const claimed = await ctx.db.eDocument.updateMany({
    where: { id, status: { notIn: ["accepted", "sending"] } },
    data: { status: "sending", sentAt: new Date() },
  });
  const retaken = claimed.count === 1 ? null : await ctx.db.eDocument.updateMany({ where: { id, status: "sending", sentAt: { lt: stale } }, data: { status: "sending", sentAt: new Date() } });
  if (claimed.count !== 1 && retaken?.count !== 1) throw new ValidationError({ status: "Este documento se está enviando en este momento. Espera unos segundos y recarga." });
  let res: Omit<SendResult, "status"> & { status: SendResult["status"] | "draft" };
  const input = { docType: doc.docType, number: doc.number, uuid: doc.uuid, environment: doc.environment, payload: doc.payload as Record<string, unknown> };
  // Ya transmitido (o un envío que se cayó a mitad): primero se consulta el estado; solo se retransmite si el
  // proveedor no lo tiene. Retransmitir sin consultar puede duplicar el documento ante la DIAN.
  let transmit = true;
  res = { status: "draft", messages: [] };
  if (doc.status === "sent" || doc.status === "sending") {
    try {
      const st = await provider.getStatus({ ...input, providerRef: doc.providerRef }, cfg);
      if (st.status !== "unknown") { res = { status: st.status, providerRef: st.providerRef, messages: st.messages }; transmit = false; }
    } catch (e) {
      res = { status: "sent", messages: [`No se pudo consultar el estado en el proveedor tecnológico (${(e as Error).message || "sin respuesta"}). No se retransmitió: vuelve a intentarlo en unos minutos.`] };
      transmit = false;
    }
  }
  if (transmit) {
    try {
      res = await provider.send(input, cfg);
    } catch (e) {
      // Caída de red o del proveedor: el documento queda pendiente (no rechazado) para reintentarlo
      res = { status: doc.status === "sent" ? "sent" : "draft", messages: [`No se pudo comunicar con el proveedor tecnológico (${(e as Error).message || "sin respuesta"}). El documento quedó pendiente: vuelve a enviarlo en unos minutos.`] };
    }
  }
  const messages = [...((doc.messages as { at: string; text: string }[]) ?? []), ...res.messages.map((text) => ({ at: new Date().toISOString(), text }))];
  const updated = await ctx.db.eDocument.update({ where: { id }, data: {
    status: res.status, providerRef: res.providerRef ?? doc.providerRef, messages, ...(res.status === "accepted" ? { acceptedAt: new Date() } : {}),
  } });
  if (res.status === "accepted" || res.status === "rejected") {
    await emitEvent(ctx, res.status === "accepted" ? "EDocumentAccepted" : "EDocumentRejected", "edocument", id, { number: doc.number, status: res.status, simulated: isSimulated(doc) });
  }
  return updated;
}

/** Mensajes de la última respuesta (para mostrarlos al usuario tal cual los dio el proveedor o la DIAN). */
export function lastMessages(doc: { messages: unknown; sentAt: Date | null }) {
  const list = (Array.isArray(doc.messages) ? doc.messages : []) as { at: string; text: string }[];
  const since = doc.sentAt ? doc.sentAt.getTime() - 1000 : 0;
  const recent = list.filter((m) => Date.parse(m.at) >= since);
  return (recent.length ? recent : list.slice(-1)).map((m) => m.text);
}

/**
 * «Reenviar» desde la lista: solo un rechazo definitivo regenera el documento desde su origen con los datos actuales
 * (mismo número); si quedó enviado se consulta primero su estado en el proveedor, y si quedó pendiente (nunca llegó)
 * se transmite tal cual.
 */
export async function retryDocument(ctx: ExecContext, id: string) {
  const doc = await ctx.db.eDocument.findUniqueOrThrow({ where: { id } });
  if (doc.status !== "rejected") return sendDocument(ctx, id);
  if (doc.sourceType === "invoice") return emitInvoice(ctx, doc.sourceId);
  if (doc.sourceType === "bill") return emitSupportDoc(ctx, doc.sourceId);
  if (doc.sourceType === "payroll") { const [employeeId, month] = doc.sourceId.split(":"); return emitPayroll(ctx, employeeId, month); }
  return sendDocument(ctx, id);
}

async function issuer(ctx: ExecContext) {
  const org = await orgProfile(ctx);
  const gaps = einvoiceGaps(org, "emisor");
  if (gaps.length || !org) throw new ValidationError({ issuer: `Completa los datos de la empresa: ${gaps.join(", ")}` });
  if (org.idType !== "31") throw new ValidationError({ issuer: "El emisor debe identificarse con NIT" });
  const cert = certificateAlert((await taxConfig(ctx)).certificate);
  if (cert?.tone === "rose") throw new ValidationError({ certificate: cert.text });
  return org;
}

/** Factura electrónica, nota crédito (OUT_REFUND) o nota débito (OUT_DEBIT) a partir del documento de venta. */
export async function emitInvoice(ctx: ExecContext, invoiceId: string) {
  const inv = await ctx.db.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { customer: true, lines: true } });
  if (inv.status === "void" || inv.status === "draft") throw new ValidationError({ status: "Solo se emiten documentos vigentes" });
  const docType = inv.type === "OUT_REFUND" ? "CREDIT_NOTE" : inv.type === "OUT_DEBIT" ? "DEBIT_NOTE" : "INVOICE";
  const prev = await existing(ctx, docType, "invoice", inv.id);
  if (prev && prev.status !== "rejected") return prev.status === "accepted" ? prev : sendDocument(ctx, prev.id);
  const org = await issuer(ctx);
  const buyer = await partnerProfile(ctx, "customer", inv.customerId, { name: inv.customer.name, taxId: inv.customer.taxId, email: inv.customer.email, city: (inv.customer as { city?: string | null }).city, address: (inv.customer as { address?: string | null }).address });
  const gaps = einvoiceGaps(buyer, "adquiriente");
  if (gaps.length) throw new ValidationError({ buyer: `Completa los datos tributarios del cliente: ${gaps.join(", ")}` });
  let ref: { id: string; number: string; uuid: string; date: string; algorithm: string } | null = null;
  let correction: { code: string; description: string } | null = null;
  if (docType !== "INVOICE") {
    const orig = inv.refundOfId ? await existing(ctx, "INVOICE", "invoice", inv.refundOfId) : null;
    if (!orig || orig.status !== "accepted") throw new ValidationError({ ref: "La factura original debe estar emitida y aceptada por la DIAN antes de la nota" });
    // BillingReference del UBL: número, CUFE y fecha de la factura que corrige la nota
    ref = { id: orig.id, number: orig.number, uuid: orig.uuid, date: stamp(orig.issuedAt).date, algorithm: "CUFE-SHA384" };
    const table = docType === "CREDIT_NOTE" ? CREDIT_CORRECTION : DEBIT_CORRECTION;
    let code = inv.correctionCode && table[inv.correctionCode] ? inv.correctionCode : null;
    if (!code && docType === "CREDIT_NOTE") {
      // Sin concepto escrito: anula si devuelve todo el valor de la factura; si no, devolución parcial
      const original = await ctx.db.invoice.findUnique({ where: { id: inv.refundOfId! }, select: { total: true } });
      code = original && Math.abs(n(original.total) - n(inv.total)) < 0.005 ? "2" : "1";
    }
    code ??= "4";
    correction = { code, description: table[code] };
  }
  const cfg = await settings(ctx);
  const at = new Date();
  const { resolution, prefix, consecutive, number } = await numberFor(ctx, docType, at, prev);
  const s = stamp(at);
  const lines = await lineTaxes(ctx, inv.lines.map((l, i) => ({ n: i + 1, description: l.description, quantity: n(l.quantity), unitPrice: n(l.unitPrice), subtotal: n(l.subtotal), taxRate: n(l.taxRate), productId: l.productId })));
  const taxes = taxTotals(lines);
  const iva = taxes.filter((x) => x.code === "01").reduce((t, x) => t + x.amount, 0);
  const inc = taxes.filter((x) => x.code === "04").reduce((t, x) => t + x.amount, 0);
  const withholdings = await ctx.db.withholding.findMany({ where: { sourceType: "invoice", sourceId: inv.id } });
  const key = docType === "INVOICE" ? resolution?.technicalKey ?? "" : cfg.softwarePin;
  const uuid = cufe({ number, date: s.date, time: s.time, subtotal: n(inv.subtotal), iva, inc, ica: 0, total: n(inv.total), issuerNit: org.idNumber, buyerId: buyer.idNumber, key, env: cfg.environment });
  const payload = {
    profile: "DIAN 2.1", type: docType, number, prefix, issueDate: s.date, issueTime: s.time, dueDate: stamp(inv.dueDate).date, currency: "COP", operation: "10",
    paymentMeans: { method: inv.dueDate > at ? "2" : "1" },
    resolution: resolution ? { number: resolution.number, from: resolution.rangeFrom, to: resolution.rangeTo, validFrom: resolution.validFrom, validTo: resolution.validTo } : null,
    reference: ref, correction, issuer: party(org), customer: party(buyer as Party), lines, taxes,
    withholdings: withholdings.map((w) => ({ kind: w.kind, rate: n(w.rate), base: n(w.base), amount: n(w.amount) })),
    totals: { lineExtension: n(inv.subtotal), taxExclusive: n(inv.subtotal), taxInclusive: n(inv.total), payable: n(inv.total) },
    internalNumber: inv.number, softwareId: cfg.softwareId,
  };
  return persistAndSend(ctx, { docType, sourceType: "invoice", sourceId: inv.id, resolutionId: resolution?.id ?? null, prefix, consecutive, number, uuid, env: cfg.environment, payload, refId: ref?.id, issuedAt: at }, prev);
}

/** Documento soporte de una compra a un proveedor no obligado a facturar. */
export async function emitSupportDoc(ctx: ExecContext, billId: string) {
  const bill = await ctx.db.bill.findUniqueOrThrow({ where: { id: billId }, include: { supplier: true, lines: true } });
  if (bill.status === "void") throw new ValidationError({ status: "La compra está anulada" });
  const prev = await existing(ctx, "SUPPORT_DOC", "bill", bill.id);
  if (prev && prev.status !== "rejected") return prev.status === "accepted" ? prev : sendDocument(ctx, prev.id);
  const seller = await partnerProfile(ctx, "supplier", bill.supplierId, { name: bill.supplier.name, taxId: bill.supplier.taxId, email: bill.supplier.email });
  if (seller.invoiceObligated) throw new ValidationError({ supplier: "El proveedor está marcado como obligado a facturar: su factura electrónica es el soporte. Si no lo está, cámbialo en sus datos tributarios." });
  if (!seller.idNumber || !seller.legalName) throw new ValidationError({ supplier: "Completa el documento y el nombre del proveedor" });
  const org = await issuer(ctx);
  const cfg = await settings(ctx);
  const at = new Date();
  const { resolution, prefix, consecutive, number } = await numberFor(ctx, "SUPPORT_DOC", at, prev);
  const s = stamp(at);
  const lines = await lineTaxes(ctx, bill.lines.map((l, i) => ({ n: i + 1, description: l.description, quantity: n(l.quantity), unitPrice: n(l.unitPrice), subtotal: n(l.subtotal), taxRate: n(l.taxRate), productId: l.productId })));
  const taxes = taxTotals(lines);
  const withholdings = await ctx.db.withholding.findMany({ where: { sourceType: "bill", sourceId: bill.id } });
  const uuid = cuds({ number, date: s.date, time: s.time, subtotal: n(bill.subtotal), iva: taxes.reduce((t, x) => t + x.amount, 0), total: n(bill.total), sellerId: seller.idNumber, buyerNit: org.idNumber, pin: cfg.softwarePin, env: cfg.environment });
  const payload = {
    profile: "DIAN 2.1: documento soporte en adquisiciones efectuadas a no obligados a facturar", type: "SUPPORT_DOC", number, prefix, issueDate: s.date, issueTime: s.time, currency: "COP",
    resolution: resolution ? { number: resolution.number, from: resolution.rangeFrom, to: resolution.rangeTo, validFrom: resolution.validFrom, validTo: resolution.validTo } : null,
    seller: party(seller as Party), buyer: party(org), lines, taxes,
    withholdings: withholdings.map((w) => ({ kind: w.kind, concept: w.conceptName, rate: n(w.rate), base: n(w.base), amount: n(w.amount) })),
    totals: { lineExtension: n(bill.subtotal), taxInclusive: n(bill.total), payable: n(bill.total) }, internalNumber: bill.number, softwareId: cfg.softwareId,
  };
  return persistAndSend(ctx, { docType: "SUPPORT_DOC", sourceType: "bill", sourceId: bill.id, resolutionId: resolution?.id ?? null, prefix, consecutive, number, uuid, env: cfg.environment, payload, issuedAt: at }, prev);
}

/** Tipo de documento de la ficha de Recursos Humanos → código DIAN (tabla 5.2.1 del anexo de nómina electrónica). */
export const HR_DOC_TYPE: Record<string, string> = { CC: "13", CE: "22", TI: "12", PASAPORTE: "41", PA: "41", PEP: "47", PPT: "48", NIT: "31" };
export const payrollDocType = (t: string | null | undefined) => HR_DOC_TYPE[(t ?? "CC").toUpperCase()] ?? "13";

/** Nómina electrónica individual de un empleado para un mes (suma los desprendibles del mes). */
export async function emitPayroll(ctx: ExecContext, employeeId: string, month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError({ month: "Mes inválido" });
  const sourceId = `${employeeId}:${month}`;
  const prev = await existing(ctx, "PAYROLL", "payroll", sourceId);
  if (prev && prev.status !== "rejected") return prev.status === "accepted" ? prev : sendDocument(ctx, prev.id);
  const nowMonth = stamp(new Date()).date.slice(0, 7);
  if (month > nowMonth) throw new ValidationError({ month: `${month} todavía no ha empezado: la nómina electrónica se transmite después de pagar el mes` });
  // El documento es mensual (suma todos los pagos del mes): se transmite cuando el mes termina, no a mitad
  if (month === nowMonth) throw new ValidationError({ month: `${month} todavía no ha terminado: la nómina electrónica del mes se transmite desde el 1.º del mes siguiente (hasta el día 10)` });
  const emp = await ctx.db.employee.findUniqueOrThrow({ where: { id: employeeId } });
  if (!emp.documentNumber) throw new ValidationError({ employee: `${emp.name} no tiene número de documento` });
  const slips = await ctx.db.payslip.findMany({ where: { employeeId, period: { startsWith: month }, status: "PUBLISHED" } });
  if (!slips.length) throw new ValidationError({ month: `${emp.name} no tiene desprendibles en ${month}` });
  const org = await issuer(ctx);
  const cfg = await settings(ctx);
  const earned = slips.reduce((s, p) => s + n(p.grossAmount), 0);
  const deducted = slips.reduce((s, p) => s + n(p.deductions), 0);
  const net = slips.reduce((s, p) => s + n(p.netAmount), 0);
  // En el desprendible, salud y pensión son el aporte total al fondo (empresa + persona). La nómina electrónica
  // reporta solo lo que se le descuenta a la persona: se calcula desde la ficha y nunca pasa del total descontado.
  const orgSettings = (await prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { settings: true } }))?.settings;
  const share = monthEmployeeShare(payProfile(emp), payrollParams(orgSettings, Number(month.slice(0, 4))), month);
  const legal = share ? [share.health, share.pension, share.solidarity] : [slips.reduce((s, p) => s + n(p.epsAmount), 0), slips.reduce((s, p) => s + n(p.pensionAmount), 0), 0];
  const legalTotal = legal.reduce((a, v) => a + v, 0);
  const scale = legalTotal > deducted && legalTotal > 0 ? deducted / legalTotal : 1;
  const [health, pension, solidarityFund] = legal.map((v) => Math.round(v * scale));
  const transport = Math.min(share?.transport ?? 0, earned);
  const bonus = Math.min(share?.bonus ?? 0, earned - transport);
  const at = new Date();
  const { resolution, prefix, consecutive, number } = await numberFor(ctx, "PAYROLL", at, prev);
  const s = stamp(at);
  const [y, m] = month.split("-").map(Number);
  const uuid = cune({ number, date: s.date, time: s.time, earned, deducted, net, employerNit: org.idNumber, employeeDoc: emp.documentNumber.replace(/\D/g, "") || emp.documentNumber, pin: cfg.softwarePin, env: cfg.environment });
  const payload = {
    profile: "DIAN 2.1: Nómina Individual (102)", type: "PAYROLL", number, prefix, issueDate: s.date, issueTime: s.time,
    period: { from: `${month}-01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10), payDates: slips.map((p) => p.paidAt ?? p.paymentDueDate).filter(Boolean) },
    employer: party(org),
    employee: { docType: payrollDocType(emp.documentType), id: emp.documentNumber, name: emp.name, contractType: emp.contractType, salary: n(emp.salaryAmount) },
    earned: { total: earned, basic: earned - transport - bonus, transport, nonSalaryBonus: bonus },
    deductions: { total: deducted, health, pension, solidarityFund, other: Math.max(0, deducted - health - pension - solidarityFund) },
    net, softwareId: cfg.softwareId,
  };
  return persistAndSend(ctx, { docType: "PAYROLL", sourceType: "payroll", sourceId, resolutionId: resolution?.id ?? null, prefix, consecutive, number, uuid, env: cfg.environment, payload, issuedAt: at }, prev);
}

/** Nota débito: aumenta lo que el cliente debe sobre una factura (intereses, mayor valor, gastos). */
export async function debitNote(ctx: ExecContext, invoiceId: string, d: { amount: number; taxRate: number; reason: string }) {
  const inv = await ctx.db.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
  if (inv.type !== "OUT_INVOICE" || inv.status === "void") throw new ValidationError({ status: "Solo se emiten notas débito sobre facturas vigentes" });
  if (!Number.isFinite(d.amount) || d.amount <= 0) throw new ValidationError({ amount: "Valor inválido" });
  if (![0, 5, 19].includes(d.taxRate)) throw new ValidationError({ taxRate: "Tarifa de IVA inválida" });
  if (!d.reason.trim()) throw new ValidationError({ reason: "Escribe el motivo de la nota débito" });
  const subtotal = Math.round(d.amount * 100) / 100;
  const tax = Math.round(subtotal * d.taxRate) / 100;
  const description = `${d.reason.trim()} · ${inv.number}`;
  const nd = await ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`debit-note:${inv.id}`}))::text`;
    const again = await tx.invoice.findFirst({ where: { organizationId: ctx.orgId, refundOfId: inv.id, type: "OUT_DEBIT", total: subtotal + tax, issuedAt: { gte: new Date(Date.now() - 20_000) }, lines: { some: { description } } }, select: { number: true } });
    if (again) throw new ValidationError({ amount: `Esta nota débito ya se registró (${again.number})` });
    return tx.invoice.create({ data: {
    organizationId: ctx.orgId, number: await nextNumber(tx as unknown as typeof ctx.db, ctx.orgId, "ND"), type: "OUT_DEBIT", refundOfId: inv.id, customerId: inv.customerId,
    paymentTermId: inv.paymentTermId, subtotal, tax, total: subtotal + tax, balance: subtotal + tax, dueDate: inv.dueDate > new Date() ? inv.dueDate : new Date(),
    lines: { create: [{ description, quantity: 1, unitPrice: subtotal, taxRate: d.taxRate, subtotal }] },
    } });
  });
  await emitEvent(ctx, "DebitNoteIssued", "invoice", nd.id, { number: nd.number, invoice: inv.number, amount: subtotal + tax });
  return nd;
}
