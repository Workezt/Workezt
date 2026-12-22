import type { ExecContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import { addActivity } from "@/lib/core/notify";

/**
 * Enganches desde Facturación (se importan de forma diferida para no acoplar los módulos):
 * retenciones automáticas al registrar la compra y emisión electrónica al facturar (si está activada).
 * Nunca hacen fallar el documento de origen: si algo falta, se deja una nota en la actividad.
 */
async function enabled(ctx: ExecContext) {
  return !!(await prisma.organizationModule.findFirst({ where: { organizationId: ctx.orgId, moduleKey: "tax", enabled: true }, select: { id: true } }));
}

export async function afterBillPosted(ctx: ExecContext, billId: string, poId?: string | null) {
  if (!(await enabled(ctx))) return;
  if (!(await ctx.db.fiscalProfile.findFirst({ where: { partnerType: "org" }, select: { id: true } }))) return;
  try {
    const { setBillWithholdings } = await import("./withholding");
    const r = await setBillWithholdings(ctx, billId);
    if (r.total > 0 && poId) await addActivity(ctx, "purchase_order", poId, `Retenciones aplicadas a la factura: ${r.total.toLocaleString("es-CO")}`);
  } catch (e) {
    if (poId) await addActivity(ctx, "purchase_order", poId, `No se calcularon las retenciones: ${(e as Error).message}`);
  }
}

/**
 * Después de emitir una factura o una nota (crédito o débito): si está activado el envío automático, la transmite.
 * Las notas referencian el CUFE de la factura original, que debe estar aceptada (si no, queda la nota en la actividad).
 */
export async function afterInvoiceIssued(ctx: ExecContext, invoiceId: string, soId?: string | null) {
  if (!(await enabled(ctx))) return;
  const cfg = await ctx.db.eInvoiceSettings.findFirst({ select: { autoSend: true } });
  if (!cfg?.autoSend) return;
  // Sin pedido (notas, facturas sueltas) la nota queda en la actividad de la propia factura
  const note = (text: string) => (soId ? addActivity(ctx, "sales_order", soId, text) : addActivity(ctx, "invoice", invoiceId, text));
  try {
    const { emitInvoice, eDocStatusLabel, DOC_LABEL } = await import("./einvoice");
    const doc = await emitInvoice(ctx, invoiceId);
    await note(`${DOC_LABEL[doc.docType] ?? "Documento electrónico"} ${doc.number}: ${doc.status === "accepted" || doc.status === "rejected" ? eDocStatusLabel(doc).toLowerCase() : "con problemas"}`);
  } catch (e) {
    await note(`No se emitió el documento electrónico: ${(e as Error).message}`).catch(() => undefined);
  }
}
