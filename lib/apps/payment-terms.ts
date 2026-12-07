import type { ExecContext } from "@/lib/core/context";
import { ValidationError } from "./crm";
import { readLines, validateLines, type PayLine, type TermOpt } from "@/lib/ui/payment-plan";

/** Escenarios que se pueden usar con un cliente: los generales y los propios de ese cliente. */
export async function termsFor(ctx: ExecContext, customerId?: string | null): Promise<TermOpt[]> {
  const rows = await ctx.db.paymentTerm.findMany({
    where: { active: true, OR: [{ customerId: null }, ...(customerId ? [{ customerId }] : [])] },
    orderBy: [{ customerId: { sort: "desc", nulls: "last" } }, { name: "asc" }],
  });
  return rows.map((t) => ({ id: t.id, name: t.name, lines: readLines(t.lines), customerId: t.customerId, isDefault: t.isDefault }));
}

/** Todos los escenarios propios de clientes (para el editor de cotizaciones, que cambia de cliente sin recargar). */
export async function allTermOptions(ctx: ExecContext): Promise<TermOpt[]> {
  const rows = await ctx.db.paymentTerm.findMany({ where: { active: true }, orderBy: [{ customerId: { sort: "desc", nulls: "last" } }, { name: "asc" }] });
  return rows.map((t) => ({ id: t.id, name: t.name, lines: readLines(t.lines), customerId: t.customerId, isDefault: t.isDefault }));
}

/** Opciones del editor más el escenario que ya tiene el documento (aunque esté archivado). */
export async function termsWithCurrent(ctx: ExecContext, currentId: string | null | undefined): Promise<TermOpt[]> {
  const list = await allTermOptions(ctx);
  if (!currentId || list.some((t) => t.id === currentId)) return list;
  const t = await ctx.db.paymentTerm.findUnique({ where: { id: currentId } });
  return t ? [...list, { id: t.id, name: `${t.name} (archivado)`, lines: readLines(t.lines), customerId: t.customerId }] : list;
}

export async function savePaymentTerm(ctx: ExecContext, d: { id?: string; name: string; lines: PayLine[]; customerId?: string | null; description?: string; isDefault?: boolean; makeCustomerDefault?: boolean }) {
  const name = d.name.trim().slice(0, 80);
  if (name.length < 2) throw new ValidationError({ name: "Ponle un nombre al escenario" });
  const lines = readLines(d.lines);
  const problem = validateLines(lines);
  if (problem) throw new ValidationError({ lines: problem });
  const customerId = d.customerId || null;
  if (customerId && !(await ctx.db.customer.findUnique({ where: { id: customerId }, select: { id: true } }))) throw new ValidationError({ customerId: "Cliente no encontrado" });
  const data = { name, lines, customerId, description: d.description?.trim().slice(0, 300) || null, isDefault: !customerId && !!d.isDefault };
  const term = d.id
    ? await ctx.db.paymentTerm.update({ where: { id: d.id }, data })
    : await ctx.db.paymentTerm.create({ data: { organizationId: ctx.orgId, ...data } });
  // Un solo escenario general por defecto
  if (data.isDefault) await ctx.db.paymentTerm.updateMany({ where: { id: { not: term.id }, isDefault: true }, data: { isDefault: false } });
  if (customerId && d.makeCustomerDefault) await ctx.db.customer.update({ where: { id: customerId }, data: { paymentTermId: term.id } });
  return term;
}

/** Archiva (no borra): las cotizaciones, pedidos y facturas que ya lo usan siguen mostrando su plan. */
export async function archivePaymentTerm(ctx: ExecContext, id: string) {
  const t = await ctx.db.paymentTerm.findUniqueOrThrow({ where: { id } });
  await ctx.db.paymentTerm.update({ where: { id }, data: { active: false, isDefault: false } });
  await ctx.db.customer.updateMany({ where: { paymentTermId: id }, data: { paymentTermId: null } });
  return t;
}

/** Escenario efectivo de un documento: el elegido o, si no, el del cliente o el general por defecto. */
export async function effectiveTerm(ctx: ExecContext, paymentTermId: string | null | undefined, customerId?: string | null) {
  let id = paymentTermId ?? null;
  if (!id && customerId) id = (await ctx.db.customer.findUnique({ where: { id: customerId }, select: { paymentTermId: true } }))?.paymentTermId ?? null;
  const t = id ? await ctx.db.paymentTerm.findUnique({ where: { id } }) : await ctx.db.paymentTerm.findFirst({ where: { isDefault: true, active: true } });
  return t ? { id: t.id, name: t.name, lines: readLines(t.lines), inherited: !paymentTermId } : null;
}
