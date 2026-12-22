import type { ExecContext } from "@/lib/core/context";
import { orgProfile } from "../fiscal";
import { liveWithholdings } from "../withholding";
import { type Box, type Draft, MONTHS, n, round1000 } from "./common";
import { BOX_350, type Box350Key } from "./boxes";
import { autoRateFor, formsConfig } from "./settings";

/**
 * Borrador del formulario 350 (declaración mensual de retenciones en la fuente):
 * - Retenciones practicadas en compras (Withholding de facturas de proveedor), por concepto del formulario y separadas
 *   entre personas jurídicas y naturales (según el RUT del tercero en Workezt).
 * - Rentas de trabajo: retención por salarios de los desprendibles del mes (solo si la nómina la calcula).
 * - Autorretención especial de renta (arts. 1.2.6.6 a 1.2.6.11 DUR 1625 de 2016): tarifa de la actividad (Decreto 572 de
 *   2025, o la anterior según el mes; ver settings.ts) sobre los ingresos del mes (facturas − notas crédito + punto de venta).
 * - ReteIVA practicada a proveedores responsables de IVA.
 */

/** Concepto de retención de Workezt (WithholdingConcept.code) → renglón del 350. Lo que no esté va a «otros pagos». */
type Cat = "honorarios" | "comisiones" | "servicios" | "arrendamientos" | "compras" | "otros";
const CATEGORY: Record<string, Cat> = {
  HONORARIOS_PJ: "honorarios", HONORARIOS_PN: "honorarios", COMISIONES: "comisiones",
  SERVICIOS: "servicios", TEMPORALES: "servicios", ASEO_VIGILANCIA: "servicios", TRANSP_CARGA: "servicios", TRANSP_PASAJEROS: "servicios", HOTELES: "servicios",
  ARREND_INMUEBLES: "arrendamientos", ARREND_MUEBLES: "arrendamientos",
  COMPRAS: "compras", AGRICOLAS: "compras", COMBUSTIBLES: "compras",
};
export const CATEGORIES_350: Cat[] = ["honorarios", "comisiones", "servicios", "arrendamientos", "compras", "otros"];

export function monthRange(year: number, month: number) {
  return {
    days: { gte: new Date(Date.UTC(year, month - 1, 1)), lt: new Date(Date.UTC(year, month, 1)) },
    instants: { gte: new Date(Date.UTC(year, month - 1, 1, 5)), lt: new Date(Date.UTC(year, month, 1, 5)) },
  };
}

/** Ingresos brutos del mes para la autorretención: facturas y notas débito − notas crédito + punto de venta (neto de devoluciones). */
export async function monthIncome(ctx: ExecContext, range: { gte: Date; lt: Date }) {
  const [inv, pos] = await Promise.all([
    ctx.db.invoice.groupBy({ by: ["type"], where: { issuedAt: range, status: { notIn: ["void", "draft"] } }, _sum: { subtotal: true } }),
    ctx.db.posOrder.aggregate({ where: { createdAt: range }, _sum: { subtotal: true } }),
  ]);
  const sales = inv.filter((r) => r.type !== "OUT_REFUND").reduce((s, r) => s + n(r._sum.subtotal), 0);
  const refunds = inv.filter((r) => r.type === "OUT_REFUND").reduce((s, r) => s + n(r._sum.subtotal), 0);
  return { invoices: sales - refunds, pos: n(pos._sum.subtotal), total: sales - refunds + n(pos._sum.subtotal) };
}

export async function draft350(ctx: ExecContext, year: number, month: number): Promise<Draft> {
  const { days, instants } = monthRange(year, month);
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  const [org, cfg, rows, concepts, profiles, slips, income] = await Promise.all([
    orgProfile(ctx), formsConfig(ctx),
    ctx.db.withholding.findMany({ where: { sourceType: "bill", kind: { in: ["RTEFTE", "RTEIVA"] }, date: days, ...(await liveWithholdings(ctx)) } }),
    ctx.db.withholdingConcept.findMany({ select: { id: true, code: true } }),
    ctx.db.fiscalProfile.findMany({ where: { partnerType: "supplier" }, select: { idNumber: true, personType: true } }),
    ctx.db.payslip.findMany({ where: { period: { startsWith: ym } }, select: { grossAmount: true, withholdingAmount: true, employee: { select: { contractType: true } } } }),
    monthIncome(ctx, instants),
  ]);
  const code = new Map(concepts.map((c) => [c.id, c.code]));
  const natural = new Set(profiles.filter((p) => p.personType === "NATURAL").map((p) => p.idNumber));
  const sums: Record<string, { pjBase: number; pnBase: number; pj: number; pn: number }> = {};
  const get = (k: string) => (sums[k] ??= { pjBase: 0, pnBase: 0, pj: 0, pn: 0 });
  let reteIva = 0, reteIvaBase = 0;
  for (const w of rows) {
    if (w.kind === "RTEIVA") { reteIva += n(w.amount); reteIvaBase += n(w.base); continue; }
    const cat = CATEGORY[code.get(w.conceptId ?? "") ?? ""] ?? "otros";
    const s = get(cat);
    if (natural.has(w.partnerIdNumber)) { s.pnBase += n(w.base); s.pn += n(w.amount); } else { s.pjBase += n(w.base); s.pj += n(w.amount); }
  }
  // Rentas de trabajo: todos los pagos laborales del mes son la base; la retención, la que calculó la nómina
  const labor = slips.filter((s) => s.employee.contractType !== "APPRENTICESHIP");
  const laborBase = labor.reduce((s, p) => s + n(p.grossAmount), 0);
  const laborWh = labor.reduce((s, p) => s + n(p.withholdingAmount), 0);
  const ar = autoRateFor(cfg, year, month);
  const auto = ar.rate ? (income.total * ar.rate) / 100 : 0;

  const R = round1000;
  const q = `year=${year}&month=${month}`;
  const B = (k: Box350Key, value: number, extra: Partial<Box> = {}): Box => ({ key: k, box: BOX_350[k].box, label: BOX_350[k].label, section: BOX_350[k].section, value: R(value), ...extra });
  const boxes: Box[] = [];
  boxes.push(B("laborBase", laborBase, { href: `/tax/forms/350/detail?${q}&kind=labor`, hint: `${labor.length} desprendibles del mes` }));
  for (const c of CATEGORIES_350) {
    const s = sums[c] ?? { pjBase: 0, pnBase: 0, pj: 0, pn: 0 };
    boxes.push(B(`${c}BasePJ` as Box350Key, s.pjBase, { href: `/tax/forms/350/detail?${q}&kind=${c}` }));
    boxes.push(B(`${c}BasePN` as Box350Key, s.pnBase, { href: `/tax/forms/350/detail?${q}&kind=${c}` }));
  }
  boxes.push(B("autoBase", ar.rate ? income.total : 0, { hint: ar.rate ? `Ingresos del mes: facturas ${Math.round(income.invoices).toLocaleString("es-CO")} + punto de venta ${Math.round(income.pos).toLocaleString("es-CO")}. Casilla 27: actividad ${org?.ciiu || "(sin CIIU en Empresa)"}; casilla 28: ${ar.rate} %` : "La empresa no tiene tarifa de autorretención configurada para este mes" }));
  boxes.push(B("laborWh", laborWh, { href: `/tax/forms/350/detail?${q}&kind=labor`, hint: cfg.payrollWithholding ? "Retención por salarios calculada en la nómina (procedimiento 1)" : "La nómina no calcula la retención por salarios: llénala a mano o enciéndela en Formularios → 220", manual: !cfg.payrollWithholding }));
  for (const c of CATEGORIES_350) {
    const s = sums[c] ?? { pjBase: 0, pnBase: 0, pj: 0, pn: 0 };
    boxes.push(B(`${c}WhPJ` as Box350Key, s.pj, { href: `/tax/forms/350/detail?${q}&kind=${c}` }));
    boxes.push(B(`${c}WhPN` as Box350Key, s.pn, { href: `/tax/forms/350/detail?${q}&kind=${c}` }));
  }
  boxes.push(B("auto", auto, { hint: ar.rate ? `${ar.rate} % (${ar.prior ? "tarifa anterior al Decreto 572 de 2025" : "Decreto 572 de 2025"})` : "Sin tarifa configurada" }));
  // Los totales se suman con los renglones ya redondeados a miles, como en el formulario
  const whKeys = new Set<string>(["laborWh", "auto", ...CATEGORIES_350.flatMap((c) => [`${c}WhPJ`, `${c}WhPN`])]);
  const rentaTotal = boxes.filter((b) => whKeys.has(b.key ?? "")).reduce((s, b) => s + b.value, 0);
  boxes.push({ ...B("rentaTotal", 0, { total: true }), value: rentaTotal });
  boxes.push(B("reteIva", reteIva, { href: `/tax/forms/350/detail?${q}&kind=reteiva`, hint: `Base (IVA facturado) ${Math.round(reteIvaBase).toLocaleString("es-CO")}` }));
  boxes.push(B("timbre", 0, { manual: true, hint: "Impuesto de timbre: llénalo a mano si aplica" }));
  const totalWh = rentaTotal + R(reteIva);
  boxes.push({ ...B("total", 0, { total: true }), value: totalWh });
  boxes.push(B("sanctions", 0, { manual: true }));
  boxes.push({ ...B("payable", 0, { total: true }), value: totalWh });

  const warnings: string[] = [];
  if (!org) warnings.push("Faltan los datos tributarios de la empresa (Impuestos → Empresa).");
  if (!cfg.payrollWithholding && labor.length) warnings.push("Hay nómina en el mes pero Workezt no calcula la retención por salarios: el renglón de rentas de trabajo va solo con la base.");
  if (!ar.rate) warnings.push("Sin tarifa de autorretención especial de renta para este mes: si la empresa es sociedad exonerada de aportes (art. 114-1 E.T.) configúrala abajo según su CIIU.");
  if (ar.split) warnings.push("Mayo de 2026: el Decreto 572 se suspendió el 7 de mayo. Del 1 al 6 de mayo rige su tarifa y desde el 7 la anterior; Workezt usó la anterior para todo el mes. Ajusta a mano.");
  if (ar.rate) warnings.push("Desde la sentencia del Consejo de Estado del 25-sep-2026 (Exp. 30246) las bases mínimas de retención también aplican a la autorretención especial: los ingresos por debajo de la base de su concepto no se autorretienen. Workezt calcula sobre todos los ingresos del mes: revisa.");
  if (rows.some((w) => w.kind === "RTEFTE" && !w.partnerIdNumber)) warnings.push("Hay retenciones a proveedores sin número de documento: se contaron como personas jurídicas.");
  return {
    form: "350", title: "Formulario 350 · Declaración de retenciones en la fuente", period: ym, periodLabel: `${MONTHS[month - 1]} ${year}`, obligation: "RTEFTE",
    boxes, warnings, payable: totalWh,
    sources: [
      "Formulario 350 prescrito por la DIAN (dian.gov.co → Formularios): verifica las casillas en el formulario oficial",
      "Autorretención especial de renta: arts. 1.2.6.6 a 1.2.6.11 DUR 1625 de 2016 (Decreto 2201 de 2016): https://www.funcionpublica.gov.co/eva/gestornormativo/norma.php?i=83233",
      "Retención por salarios: arts. 383, 385, 387 y 388 E.T.",
    ],
  };
}

/** Documentos de un renglón del 350. */
export async function detail350(ctx: ExecContext, year: number, month: number, kind: string) {
  const { days } = monthRange(year, month);
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  type Row = { date: Date | null; doc: string; party: string; base: number; amount: number; href: string };
  const rows: Row[] = [];
  if (kind === "labor") {
    const slips = await ctx.db.payslip.findMany({ where: { period: { startsWith: ym } }, include: { employee: { select: { name: true } } }, orderBy: { period: "asc" } });
    for (const s of slips) rows.push({ date: s.paymentDueDate, doc: s.period, party: s.employee.name, base: n(s.grossAmount), amount: n(s.withholdingAmount), href: `/hr/payroll/${s.id}` });
  } else {
    const ws = await ctx.db.withholding.findMany({ where: { sourceType: "bill", kind: kind === "reteiva" ? "RTEIVA" : "RTEFTE", date: days, ...(await liveWithholdings(ctx)) }, orderBy: { date: "asc" } });
    const code = new Map((await ctx.db.withholdingConcept.findMany({ select: { id: true, code: true } })).map((c) => [c.id, c.code]));
    for (const w of ws) {
      if (kind !== "reteiva" && (CATEGORY[code.get(w.conceptId ?? "") ?? ""] ?? "otros") !== kind) continue;
      rows.push({ date: w.date, doc: w.conceptName, party: `${w.partnerName}${w.partnerIdNumber ? ` · ${w.partnerIdNumber}` : ""}`, base: n(w.base), amount: n(w.amount), href: `/invoicing/bills/${w.sourceId}` });
    }
  }
  return rows;
}
