/**
 * Proveedores tecnológicos de facturación electrónica. Cada uno convierte el documento normalizado de Workezt a
 * XML UBL 2.1, lo firma con el certificado de la empresa y lo transmite a la DIAN.
 * Para conectar un proveedor real: implementar `EProvider` con su API (pruebas y producción) y registrarlo en PROVIDERS.
 */

export type SendInput = { docType: string; number: string; uuid: string; environment: string; payload: Record<string, unknown> };
export type SendResult = { status: "accepted" | "rejected" | "sent"; providerRef?: string; messages: string[] };
export type ProviderSettings = { environment: string; softwareId: string; softwarePin: string; apiUser: string };

export interface EProvider {
  key: string;
  name: string;
  /** Puede emitir documentos con validez (ambiente de producción) */
  production: boolean;
  send(doc: SendInput, cfg: ProviderSettings): Promise<SendResult>;
}

/** Revisión local de las reglas que la DIAN rechaza con más frecuencia (sirve también como prevalidación). */
export function prevalidate(doc: SendInput): string[] {
  const p = doc.payload as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const errs: string[] = [];
  if (!/^[0-9a-f]{96}$/.test(doc.uuid)) errs.push("El código único (CUFE/CUDE/CUDS/CUNE) debe ser un SHA-384 de 96 caracteres");
  const issuer = p.issuer ?? p.buyer ?? p.employer;
  if (!issuer?.id) errs.push("Falta el NIT del emisor");
  if (doc.docType === "INVOICE" || doc.docType === "CREDIT_NOTE" || doc.docType === "DEBIT_NOTE") {
    if (!p.customer?.id) errs.push("Falta el documento del adquiriente");
    if (!p.customer?.email) errs.push("Falta el correo del adquiriente");
  }
  if (doc.docType === "SUPPORT_DOC" && !p.seller?.id) errs.push("Falta el documento del vendedor");
  if ((doc.docType === "CREDIT_NOTE" || doc.docType === "DEBIT_NOTE") && !p.reference?.uuid) errs.push("La nota debe referenciar el CUFE de la factura");
  if (Array.isArray(p.lines)) {
    if (!p.lines.length) errs.push("El documento no tiene líneas");
    const sum = p.lines.reduce((s: number, l: { subtotal: number }) => s + Number(l.subtotal), 0);
    if (Math.abs(sum - Number(p.totals?.lineExtension ?? sum)) > 1) errs.push("La suma de las líneas no coincide con el subtotal");
    const odd = [...new Set(p.lines.map((l: { taxRate: number }) => Number(l.taxRate)).filter((r: number) => ![0, 5, 19].includes(r)))];
    if (odd.length) errs.push(`Tarifa de IVA no válida para la DIAN: ${odd.join(", ")} % (solo 0, 5 o 19 %)`);
  }
  if (Array.isArray(p.taxes) && p.totals?.taxInclusive != null) {
    const taxes = p.taxes.reduce((s: number, t: { amount: number }) => s + Number(t.amount), 0);
    const diff = Number(p.totals.lineExtension) + taxes - Number(p.totals.taxInclusive);
    if (Math.abs(diff) > 1) errs.push(`El subtotal más el IVA por tarifa no da el total del documento (diferencia de ${Math.round(diff)} pesos): revisa las tarifas de IVA de las líneas`);
  }
  if (doc.docType === "PAYROLL" && !p.employee?.id) errs.push("Falta el documento del empleado");
  return errs;
}

/** Simulador: prevalida y acepta en ambiente de pruebas. No transmite a la DIAN ni da validez legal. */
const simulated: EProvider = {
  key: "simulated",
  name: "Simulador (sin validez ante la DIAN)",
  production: false,
  async send(doc) {
    const errs = prevalidate(doc);
    if (errs.length) return { status: "rejected", messages: errs };
    return { status: "accepted", providerRef: `SIM-${doc.uuid.slice(0, 12)}`, messages: ["Simulado: el documento pasó la prevalidación. No se transmitió a la DIAN."] };
  },
};

export const PROVIDERS: EProvider[] = [simulated];
export const providerFor = (key: string) => PROVIDERS.find((p) => p.key === key);
