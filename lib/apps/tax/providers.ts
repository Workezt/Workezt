/**
 * Proveedores tecnológicos de facturación electrónica. Cada uno convierte el documento normalizado de Workezt a
 * XML UBL 2.1, lo firma con el certificado de la empresa y lo transmite a la DIAN.
 * Para conectar un proveedor real: implementar `EProvider` con su API (pruebas y producción) y registrarlo en PROVIDERS.
 */

export type SendInput = { docType: string; number: string; uuid: string; environment: string; payload: Record<string, unknown> };
export type SendResult = { status: "accepted" | "rejected" | "sent"; providerRef?: string; messages: string[] };
/** Estado de un documento ya transmitido. «unknown»: el proveedor no lo tiene (nunca llegó) y se puede transmitir de nuevo. */
export type StatusResult = { status: "accepted" | "rejected" | "sent" | "unknown"; providerRef?: string; messages: string[] };
export type StatusInput = SendInput & { providerRef: string };
export type ProviderSettings = { environment: string; softwareId: string; softwarePin: string; apiUser: string };

export interface EProvider {
  key: string;
  name: string;
  /** Puede emitir documentos con validez (ambiente de producción) */
  production: boolean;
  send(doc: SendInput, cfg: ProviderSettings): Promise<SendResult>;
  /**
   * Consulta a la DIAN (por medio del proveedor) el estado de un documento ya enviado, por su código único.
   * Se usa antes de reenviar uno que quedó «enviado»: retransmitirlo sin consultar puede duplicarlo o pisar una validación.
   */
  getStatus(doc: StatusInput, cfg: ProviderSettings): Promise<StatusResult>;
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
    // IVA: 0, 5 o 19 %; impuesto nacional al consumo (INC, código 04): 8 % (restaurantes y bares, art. 512-1 E.T.)
    type L = { taxRate: number; taxCode?: string; vatType?: string };
    const odd = [...new Set(p.lines.filter((l: L) => (l.taxCode ?? "01") === "01").map((l: L) => Number(l.taxRate)).filter((r: number) => ![0, 5, 19].includes(r)))];
    if (odd.length) errs.push(`Tarifa de IVA no válida para la DIAN: ${odd.join(", ")} % (solo 0, 5 o 19 %; el impuesto al consumo va al 8 %)`);
    const oddInc = [...new Set(p.lines.filter((l: L) => l.taxCode === "04").map((l: L) => Number(l.taxRate)).filter((r: number) => r !== 8))];
    if (oddInc.length) errs.push(`Tarifa de impuesto al consumo no soportada: ${oddInc.join(", ")} % (solo 8 %)`);
    if (p.lines.some((l: L) => l.vatType === "EXCLUDED" && Number(l.taxRate) > 0)) errs.push("Una línea de un producto excluido de IVA no puede llevar IVA");
    if (p.lines.some((l: L) => l.vatType === "EXEMPT" && Number(l.taxRate) !== 0)) errs.push("Una línea de un producto exento debe ir con IVA 0 %");
  }
  if (doc.docType === "CREDIT_NOTE" && !["1", "2", "3", "4", "5"].includes(String(p.correction?.code ?? ""))) errs.push("La nota crédito debe llevar el concepto de corrección (1 a 5)");
  if (doc.docType === "DEBIT_NOTE" && !["1", "2", "3", "4"].includes(String(p.correction?.code ?? ""))) errs.push("La nota débito debe llevar el concepto de corrección (1 a 4)");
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
  // El simulador no guarda nada: un documento con su referencia ya fue «validado»; sin referencia nunca llegó
  async getStatus(doc) {
    if (doc.providerRef) return { status: "accepted", providerRef: doc.providerRef, messages: ["Simulado: consulta de estado, el documento figura validado. No se consultó a la DIAN."] };
    return { status: "unknown", messages: ["Simulado: el documento no figura en el proveedor."] };
  },
};

export const PROVIDERS: EProvider[] = [simulated];
export const providerFor = (key: string) => PROVIDERS.find((p) => p.key === key);
