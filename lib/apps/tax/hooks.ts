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

export async function afterInvoiceIssued(ctx: ExecContext, invoiceId: string, soId?: string | null) {
  if (!(await enabled(ctx))) return;
  const cfg = await ctx.db.eInvoiceSettings.findFirst({ select: { autoSend: true } });
  if (!cfg?.autoSend) return;
  try {
    const { emitInvoice } = await import("./einvoice");
    const doc = await emitInvoice(ctx, invoiceId);
    if (soId) await addActivity(ctx, "sales_order", soId, `Factura electrónica ${doc.number}: ${doc.status === "accepted" ? "aceptada" : "con problemas"}`);
  } catch (e) {
    if (soId) await addActivity(ctx, "sales_order", soId, `No se emitió la factura electrónica: ${(e as Error).message}`);
  }
}
