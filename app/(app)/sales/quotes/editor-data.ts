import type { OrgContext } from "@/lib/core/context";
import { PAYMENT_METHODS, SALES_CHANNELS } from "@/lib/apps/sales-extras";
import type { DeliveryOpt, EditorLine, TemplateOpt } from "./quote-editor";

/** Opciones del editor de cotizaciones: equipos, métodos de pago, envíos y plantillas. */
export async function editorOptions(ctx: OrgContext) {
  const [teams, methods, templates] = await Promise.all([
    ctx.db.salesTeam.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    ctx.db.deliveryMethod.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    ctx.db.quoteTemplate.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
  ]);
  return {
    teams,
    paymentMethods: PAYMENT_METHODS,
    channels: SALES_CHANNELS,
    deliveryMethods: methods.map((m): DeliveryOpt => ({ id: m.id, name: m.name, price: Number(m.price), taxRate: Number(m.taxRate), freeOver: m.freeOver === null ? null : Number(m.freeOver) })),
    templates: templates.map((t): TemplateOpt => ({ id: t.id, name: t.name, validityDays: t.validityDays, terms: t.terms, lines: (t.lines as EditorLine[]) ?? [] })),
  };
}
