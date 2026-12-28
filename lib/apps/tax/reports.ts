import { parseDateKey } from "@/lib/core/parse";
import type { ExecContext } from "@/lib/core/context";
import { ValidationError } from "../crm";
import { orgProfile } from "./fiscal";
import { liveWithholdings } from "./withholding";
import { csvSafe } from "@/lib/ui/csv";

/** Reportes tributarios: libro auxiliar por tercero, información exógena, ICA y calendario de vencimientos. */

const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;

// ───────────────────────────── Libro auxiliar por tercero ─────────────────────────────

/** Movimientos que se muestran en pantalla como máximo (los saldos y totales siempre incluyen todos). */
export const AUX_LINE_CAP = 20_000;
const AUX_PAGE = 5_000;

/**
 * Movimientos de una cuenta (o grupo de cuentas por prefijo) agrupados por tercero, con saldo inicial y final.
 * El tercero es su NIT cuando la línea lo tiene (el mismo tercero escrito con nombres distintos queda junto) y, si no,
 * su nombre. Saldos y totales se suman en la base (sin límite de filas); el detalle se lee por páginas hasta AUX_LINE_CAP.
 */
export async function auxiliaryByPartner(ctx: ExecContext, prefix: string, from: Date, to: Date, partner?: string, opts: { lineCap?: number } = {}) {
  const cap = opts.lineCap ?? AUX_LINE_CAP;
  const accounts = await ctx.db.account.findMany({ where: { code: { startsWith: prefix } }, select: { id: true, code: true, name: true, type: true } });
  const ids = accounts.map((a) => a.id);
  const base = { accountId: { in: ids }, entry: { organizationId: ctx.orgId, status: { in: ["posted", "reversed"] } }, ...(partner ? { OR: [{ partnerNit: partner }, { partnerName: partner }] } : {}) };
  const inPeriod = { ...base, entry: { ...base.entry, date: { gte: from, lt: to } } };
  const [opening, period] = await Promise.all([
    ctx.db.journalEntryLine.groupBy({ by: ["partnerNit", "partnerName"], where: { ...base, entry: { ...base.entry, date: { lt: from } } }, _sum: { debit: true, credit: true } }),
    ctx.db.journalEntryLine.groupBy({ by: ["partnerNit", "partnerName"], where: inPeriod, _sum: { debit: true, credit: true }, _count: { _all: true } }),
  ]);
  const fetchPage = (skip: number, take: number) => ctx.db.journalEntryLine.findMany({
    where: inPeriod, include: { entry: { select: { number: true, date: true, memo: true, reference: true } }, account: { select: { code: true } } },
    orderBy: [{ entry: { date: "asc" } }, { id: "asc" }], skip, take,
  });
  type Move = Awaited<ReturnType<typeof fetchPage>>[number];
  const moves: Move[] = [];
  for (let skip = 0; moves.length < cap; skip += AUX_PAGE) {
    const page = await fetchPage(skip, Math.min(AUX_PAGE, cap - moves.length));
    moves.push(...page);
    if (page.length < AUX_PAGE) break;
  }
  const debitNature = accounts.every((a) => a.type === "ASSET" || a.type === "EXPENSE");
  const sign = (d: number, c: number) => (debitNature ? d - c : c - d);
  const keyOf = (l: { partnerNit: string; partnerName: string }) => (l.partnerNit ? `nit:${l.partnerNit}` : `name:${l.partnerName}`);
  type Party = { key: string; name: string; nit: string; opening: number; debit: number; credit: number; count: number; lines: Move[] };
  const parties = new Map<string, Party>();
  const get = (l: { partnerNit: string; partnerName: string }) => {
    const k = keyOf(l);
    let p = parties.get(k);
    if (!p) { p = { key: k, name: l.partnerName, nit: l.partnerNit, opening: 0, debit: 0, credit: 0, count: 0, lines: [] }; parties.set(k, p); }
    if (!p.name && l.partnerName) p.name = l.partnerName;
    return p;
  };
  for (const o of opening) get(o).opening += sign(n(o._sum.debit), n(o._sum.credit));
  for (const g of period) { const p = get(g); p.debit += n(g._sum.debit); p.credit += n(g._sum.credit); p.count += g._count._all; }
  for (const m of moves) get(m).lines.push(m);
  const rows = [...parties.values()].map((p) => ({ ...p, opening: r2(p.opening), debit: r2(p.debit), credit: r2(p.credit), closing: r2(p.opening + sign(p.debit, p.credit)), hidden: p.count - p.lines.length }))
    .filter((p) => p.count || Math.abs(p.opening) > 0.005).sort((a, b) => a.name.localeCompare(b.name) || a.nit.localeCompare(b.nit));
  const total = period.reduce((s, g) => s + g._count._all, 0);
  return { accounts, rows, debitNature, truncated: total > moves.length, shown: moves.length, total };
}

// ───────────────────────────── Información exógena ─────────────────────────────

/** Concepto del formato 1001 según el concepto de retención usado en la compra (verificar con la resolución del año). */
const CONCEPT_1001: Record<string, string> = { HONORARIOS_PJ: "5002", HONORARIOS_PN: "5002", SERVICIOS: "5004", TEMPORALES: "5004", ASEO_VIGILANCIA: "5004", TRANSP_CARGA: "5004", TRANSP_PASAJEROS: "5004", HOTELES: "5004", ARREND_INMUEBLES: "5005", ARREND_MUEBLES: "5005", COMPRAS: "5007", AGRICOLAS: "5007", COMBUSTIBLES: "5007" };

type Third = { idType: string; id: string; dv: string; name: string; address: string; department: string; city: string; country: string };
const MINOR: Third = { idType: "43", id: "222222222", dv: "", name: "Cuantías menores", address: "", department: "", city: "", country: "169" };

async function thirds(ctx: ExecContext, partnerType: "customer" | "supplier", ids: string[], names: Map<string, { name: string; taxId: string | null }>) {
  const profiles = await ctx.db.fiscalProfile.findMany({ where: { partnerType, partnerId: { in: ids } } });
  const byId = new Map(profiles.map((p) => [p.partnerId, p]));
  return (id: string): Third => {
    const p = byId.get(id);
    const fb = names.get(id);
    return p
      ? { idType: p.idType, id: p.idNumber, dv: p.dv, name: p.legalName, address: p.address, department: p.cityCode.slice(0, 2), city: p.cityCode.slice(2), country: "169" }
      : { idType: "31", id: (fb?.taxId ?? "").replace(/-\d$/, "").replace(/\D/g, ""), dv: "", name: fb?.name ?? "", address: "", department: "", city: "", country: "169" };
  };
}

export type ExoRow = Third & { concept: string; values: Record<string, number> };

/**
 * Formatos 1001 (pagos y retenciones practicadas), 1007 (ingresos), 1008 (cuentas por cobrar) y 1009 (cuentas por pagar)
 * del año gravable. Los terceros por debajo de la cuantía se agrupan como «cuantías menores» (NIT 222222222).
 */
export async function exogena(ctx: ExecContext, year: number, minor = 100_000) {
  // Año gravable en hora de Colombia (una factura del 31 de diciembre a las 8 p. m. es de ese año)
  const from = bogotaDay(year, 0), to = bogotaDay(year + 1, 0);
  const [bills, invoices, wh, suppliers, customers] = await Promise.all([
    ctx.db.bill.findMany({ where: { issuedAt: { gte: from, lt: to }, status: { not: "void" } }, select: { id: true, supplierId: true, subtotal: true, tax: true, balance: true } }),
    ctx.db.invoice.findMany({ where: { issuedAt: { gte: from, lt: to }, status: { notIn: ["void", "draft"] } }, select: { id: true, customerId: true, type: true, subtotal: true, balance: true } }),
    ctx.db.withholding.findMany({ where: { sourceType: "bill", date: { gte: from, lt: to }, ...(await liveWithholdings(ctx)) } }),
    ctx.db.supplier.findMany({ select: { id: true, name: true, taxId: true } }),
    ctx.db.customer.findMany({ select: { id: true, name: true, taxId: true } }),
  ]);
  const concepts = await ctx.db.withholdingConcept.findMany({ select: { id: true, code: true } });
  const codeOf = new Map(concepts.map((c) => [c.id, c.code]));
  const sup = await thirds(ctx, "supplier", suppliers.map((s) => s.id), new Map(suppliers.map((s) => [s.id, s])));
  const cus = await thirds(ctx, "customer", customers.map((c) => c.id), new Map(customers.map((c) => [c.id, c])));

  // 1001: un renglón por tercero y concepto
  const billWh = new Map<string, typeof wh>();
  for (const w of wh) billWh.set(w.sourceId, [...(billWh.get(w.sourceId) ?? []), w]);
  const f1001 = new Map<string, ExoRow>();
  for (const b of bills) {
    const ws = billWh.get(b.id) ?? [];
    const fte = ws.find((w) => w.kind === "RTEFTE");
    const concept = (fte?.conceptId && CONCEPT_1001[codeOf.get(fte.conceptId) ?? ""]) || "5016";
    const t = sup(b.supplierId);
    const k = `${concept}|${t.id || b.supplierId}`;
    const row = f1001.get(k) ?? { ...t, concept, values: { pagoDeducible: 0, ivaDescontable: 0, retFuente: 0, retIva: 0 } };
    row.values.pagoDeducible += n(b.subtotal); row.values.ivaDescontable += n(b.tax);
    row.values.retFuente += ws.filter((w) => w.kind === "RTEFTE").reduce((s, w) => s + n(w.amount), 0);
    row.values.retIva += ws.filter((w) => w.kind === "RTEIVA").reduce((s, w) => s + n(w.amount), 0);
    f1001.set(k, row);
  }
  const f1007 = new Map<string, ExoRow>();
  for (const i of invoices) {
    const t = cus(i.customerId);
    const k = t.id || i.customerId;
    const row = f1007.get(k) ?? { ...t, concept: "4001", values: { ingresos: 0, devoluciones: 0 } };
    if (i.type === "OUT_REFUND") row.values.devoluciones += n(i.subtotal); else row.values.ingresos += n(i.subtotal);
    f1007.set(k, row);
  }
  // Saldos al 31 de diciembre (documentos del año o anteriores que siguen abiertos)
  const [openInv, openBills] = await Promise.all([
    ctx.db.invoice.findMany({ where: { issuedAt: { lt: to }, status: "issued", type: { not: "OUT_REFUND" } }, select: { customerId: true, balance: true } }),
    ctx.db.bill.findMany({ where: { issuedAt: { lt: to }, status: "posted" }, select: { supplierId: true, balance: true } }),
  ]);
  const f1008 = new Map<string, ExoRow>();
  for (const i of openInv) { const t = cus(i.customerId); const k = t.id || i.customerId; const row = f1008.get(k) ?? { ...t, concept: "1315", values: { saldo: 0 } }; row.values.saldo += n(i.balance); f1008.set(k, row); }
  const f1009 = new Map<string, ExoRow>();
  for (const b of openBills) { const t = sup(b.supplierId); const k = t.id || b.supplierId; const row = f1009.get(k) ?? { ...t, concept: "2201", values: { saldo: 0 } }; row.values.saldo += n(b.balance); f1009.set(k, row); }

  const fold = (rows: ExoRow[], key: string) => {
    const big: ExoRow[] = [], small = new Map<string, ExoRow>();
    for (const r of rows) {
      if (r.values[key] >= minor) { big.push(r); continue; }
      const m = small.get(r.concept) ?? { ...MINOR, concept: r.concept, values: Object.fromEntries(Object.keys(r.values).map((k) => [k, 0])) };
      for (const [k, v] of Object.entries(r.values)) m.values[k] += v;
      small.set(r.concept, m);
    }
    return [...big.sort((a, b) => a.concept.localeCompare(b.concept) || b.values[key] - a.values[key]), ...small.values()]
      .map((r) => ({ ...r, values: Object.fromEntries(Object.entries(r.values).map(([k, v]) => [k, Math.round(v)])) }));
  };
  const missingId = [...f1001.values(), ...f1007.values()].filter((r) => !r.id).map((r) => r.name);
  return {
    f1001: fold([...f1001.values()], "pagoDeducible"),
    f1007: fold([...f1007.values()], "ingresos"),
    f1008: fold([...f1008.values()], "saldo"),
    f1009: fold([...f1009.values()], "saldo"),
    missingId: [...new Set(missingId)],
  };
}

export const EXO_COLUMNS: Record<string, { label: string; title: string; cols: [string, string][] }> = {
  "1001": { label: "1001", title: "Pagos o abonos en cuenta y retenciones practicadas", cols: [["pagoDeducible", "Pago o abono deducible"], ["ivaDescontable", "IVA mayor valor del costo o descontable"], ["retFuente", "Retención en la fuente practicada"], ["retIva", "Retención de IVA practicada"]] },
  "1007": { label: "1007", title: "Ingresos recibidos", cols: [["ingresos", "Ingresos brutos recibidos"], ["devoluciones", "Devoluciones, rebajas y descuentos"]] },
  "1008": { label: "1008", title: "Saldo de cuentas por cobrar al 31 de diciembre", cols: [["saldo", "Saldo cuentas por cobrar"]] },
  "1009": { label: "1009", title: "Saldo de cuentas por pagar al 31 de diciembre", cols: [["saldo", "Saldo cuentas por pagar"]] },
};

export function exoCsv(format: string, rows: ExoRow[]) {
  const def = EXO_COLUMNS[format];
  const head = ["Concepto", "Tipo documento", "Número identificación", "DV", "Razón social / nombres", "Dirección", "Departamento", "Municipio", "País", ...def.cols.map((c) => c[1])];
  const esc = (v: unknown) => { const s = csvSafe(v); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [head, ...rows.map((r) => [r.concept, r.idType, r.id, r.dv, r.name, r.address, r.department, r.city, r.country, ...def.cols.map((c) => r.values[c[0]] ?? 0)])].map((l) => l.map(esc).join(";")).join("\n");
}

// ───────────────────────────── IVA ─────────────────────────────

const MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
/** Inicio de un día en Colombia (UTC−5) como instante: una factura de las 8 p. m. del 31 es del mes que termina. */
const bogotaDay = (y: number, m0: number) => new Date(Date.UTC(y, m0, 1, 5));

/** Periodos de la declaración de IVA (formulario 300): bimestres o cuatrimestres del año. */
export function vatPeriods(year: number, period: string) {
  const size = period === "CUATRIMESTRAL" ? 4 : 2;
  return Array.from({ length: 12 / size }, (_, i) => ({
    key: `${year}-${size === 4 ? "C" : "B"}${i + 1}`, label: `${MONTHS[i * size]} – ${MONTHS[i * size + size - 1]} ${year}`,
    from: bogotaDay(year, i * size), to: bogotaDay(year, (i + 1) * size),
  }));
}

/**
 * Resumen para el formulario 300: IVA generado en ventas (facturas, notas débito y punto de venta, menos notas crédito)
 * contra IVA descontable en compras, y las retenciones de IVA que los clientes le practicaron a la empresa.
 */
export async function vatSummary(ctx: ExecContext, from: Date, to: Date) {
  const range = { gte: from, lt: to };
  const live = await liveWithholdings(ctx);
  // Las retenciones guardan el día (fecha sin hora): el periodo va del día inicial al final en Colombia
  const days = { gte: new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate())), lt: new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate())) };
  const [inv, pos, bills, withheld, practiced] = await Promise.all([
    ctx.db.invoice.groupBy({ by: ["type"], where: { issuedAt: range, status: { notIn: ["void", "draft"] } }, _sum: { subtotal: true, tax: true }, _count: true }),
    ctx.db.posOrder.aggregate({ where: { createdAt: range }, _sum: { subtotal: true, tax: true }, _count: true }),
    ctx.db.bill.aggregate({ where: { issuedAt: range, status: { not: "void" } }, _sum: { subtotal: true, tax: true }, _count: true }),
    ctx.db.withholding.aggregate({ where: { sourceType: "invoice", kind: "RTEIVA", date: days, ...live }, _sum: { amount: true } }),
    ctx.db.withholding.aggregate({ where: { sourceType: "bill", kind: "RTEIVA", date: days, ...live }, _sum: { amount: true } }),
  ]);
  const of = (t: string) => inv.find((r) => r.type === t);
  const sales = { base: n(of("OUT_INVOICE")?._sum.subtotal) + n(of("OUT_DEBIT")?._sum.subtotal), tax: n(of("OUT_INVOICE")?._sum.tax) + n(of("OUT_DEBIT")?._sum.tax), count: (of("OUT_INVOICE")?._count ?? 0) + (of("OUT_DEBIT")?._count ?? 0) };
  const returns = { base: n(of("OUT_REFUND")?._sum.subtotal), tax: n(of("OUT_REFUND")?._sum.tax), count: of("OUT_REFUND")?._count ?? 0 };
  const posRow = { base: n(pos._sum.subtotal), tax: n(pos._sum.tax), count: pos._count };
  const purchases = { base: n(bills._sum.subtotal), tax: n(bills._sum.tax), count: bills._count };
  const generated = r2(sales.tax + posRow.tax - returns.tax);
  const deductible = r2(purchases.tax);
  const withheldBy = n(withheld._sum.amount);
  const balance = r2(generated - deductible - withheldBy);
  return {
    sales: { base: r2(sales.base), tax: r2(sales.tax), count: sales.count }, pos: { base: r2(posRow.base), tax: r2(posRow.tax), count: posRow.count },
    returns: { base: r2(returns.base), tax: r2(returns.tax), count: returns.count }, purchases: { base: r2(purchases.base), tax: r2(purchases.tax), count: purchases.count },
    generated, deductible, withheld: withheldBy, practiced: n(practiced._sum.amount),
    /** Positivo: saldo a pagar; negativo: saldo a favor */
    balance,
  };
}

// ───────────────────────────── ICA ─────────────────────────────

/** Base gravable de ICA del periodo: ingresos facturados (facturas y notas débito) menos notas crédito, por la tarifa de la empresa. */
export async function icaSummary(ctx: ExecContext, from: Date, to: Date, opts: { boards?: boolean } = {}) {
  const org = await orgProfile(ctx);
  const docs = await ctx.db.invoice.findMany({ where: { issuedAt: { gte: from, lt: to }, status: { notIn: ["void", "draft"] } }, select: { type: true, subtotal: true } });
  // Ventas de punto de venta: las devoluciones quedan como órdenes en negativo
  const [posS, posR] = await Promise.all([null, { not: null }].map((refundOfId) => ctx.db.posOrder.aggregate({ where: { createdAt: { gte: from, lt: to }, refundOfId }, _sum: { subtotal: true } })));
  const posSales = n(posS._sum.subtotal), posReturns = -n(posR._sum.subtotal);
  const gross = docs.filter((d) => d.type !== "OUT_REFUND").reduce((s, d) => s + n(d.subtotal), 0) + posSales;
  const returns = docs.filter((d) => d.type === "OUT_REFUND").reduce((s, d) => s + n(d.subtotal), 0) + posReturns;
  const base = r2(gross - returns);
  const rate = n(org?.icaRatePerMil);
  const tax = Math.round((base * rate) / 1000);
  const boards = opts.boards ? Math.round(tax * 0.15) : 0;
  const live = await liveWithholdings(ctx);
  const withheld = (await ctx.db.withholding.aggregate({ where: { sourceType: "invoice", kind: "RTEICA", date: { gte: from, lt: to }, ...live }, _sum: { amount: true } }))._sum.amount;
  const practiced = (await ctx.db.withholding.aggregate({ where: { sourceType: "bill", kind: "RTEICA", date: { gte: from, lt: to }, ...live }, _sum: { amount: true } }))._sum.amount;
  return { gross: r2(gross), returns: r2(returns), base, rate, tax, boards, withheld: n(withheld), practiced: n(practiced), payable: Math.max(0, tax + boards - n(withheld)), city: org?.cityName ?? "", configured: !!org && rate > 0 };
}

// ───────────────────────────── Calendario ─────────────────────────────

export const OBLIGATION_LABEL: Record<string, string> = {
  RTEFTE: "Retención en la fuente (formulario 350)", IVA: "Declaración de IVA (formulario 300)", ICA: "Industria y comercio (municipio)",
  RENTA: "Declaración de renta (formulario 110 o 210)", EXOGENA: "Información exógena (medios magnéticos)", NOMINA: "Nómina electrónica (transmisión)",
};

/** Nombre de la obligación para la empresa: la renta de una persona jurídica es el formulario 110; la de una persona natural, el 210. */
export function obligationLabel(obligation: string, org: { personType: string } | null) {
  if (obligation === "RENTA") return org?.personType === "NATURAL" ? "Renta personas naturales (formulario 210)" : "Renta personas jurídicas (formulario 110)";
  return OBLIGATION_LABEL[obligation] ?? obligation;
}

/** Marca de las fechas llenadas automáticamente: se quita cuando la persona escribe la fecha a mano. */
export const SUGGESTED_NOTE = "Sugerida — verifica con el calendario DIAN";

// ───── Plazos nacionales DIAN 2026 (Decreto 2229 de 2023 fija el calendario desde 2024) ─────
// Fuente: calendario tributario 2026 publicado por la DIAN (dian.gov.co/Calendarios/Calendario_Tributario_2026.pdf) y su
// página de exógena del año gravable 2025 (Res. 000162 de 2023 y sus modificaciones; Res. 000012 de 2026 movió a los
// grandes contribuyentes con NIT terminado en 1, 2 y 3). Solo están las fechas verificadas contra esas fuentes; las de
// enero de 2026 (periodos de 2025) no se incluyen porque solo se confirmaron los extremos del rango.
/** Diez fechas en el orden del último dígito del NIT: 1, 2, …, 9, 0. */
const byDigit = (dates: string) => { const d = dates.split(" "); return Object.fromEntries(["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"].map((k, i) => [k, d[i]])); };
const M = {
  "2026-02": byDigit("2026-02-10 2026-02-11 2026-02-12 2026-02-13 2026-02-16 2026-02-17 2026-02-18 2026-02-19 2026-02-20 2026-02-23"),
  "2026-03": byDigit("2026-03-10 2026-03-11 2026-03-12 2026-03-13 2026-03-16 2026-03-17 2026-03-18 2026-03-19 2026-03-20 2026-03-24"),
  "2026-04": byDigit("2026-04-13 2026-04-14 2026-04-15 2026-04-16 2026-04-20 2026-04-21 2026-04-22 2026-04-23 2026-04-24 2026-04-27"),
  "2026-05": byDigit("2026-05-12 2026-05-13 2026-05-14 2026-05-15 2026-05-19 2026-05-20 2026-05-21 2026-05-22 2026-05-25 2026-05-26"),
  "2026-06": byDigit("2026-06-10 2026-06-11 2026-06-12 2026-06-16 2026-06-17 2026-06-18 2026-06-19 2026-06-22 2026-06-23 2026-06-24"),
  "2026-07": byDigit("2026-07-09 2026-07-10 2026-07-14 2026-07-15 2026-07-16 2026-07-17 2026-07-21 2026-07-22 2026-07-23 2026-07-24"),
  "2026-08": byDigit("2026-08-12 2026-08-13 2026-08-14 2026-08-18 2026-08-19 2026-08-20 2026-08-21 2026-08-24 2026-08-25 2026-08-26"),
  "2026-09": byDigit("2026-09-09 2026-09-10 2026-09-11 2026-09-14 2026-09-15 2026-09-16 2026-09-17 2026-09-18 2026-09-21 2026-09-22"),
  "2026-10": byDigit("2026-10-09 2026-10-13 2026-10-14 2026-10-15 2026-10-16 2026-10-19 2026-10-20 2026-10-21 2026-10-22 2026-10-23"),
  "2026-11": byDigit("2026-11-11 2026-11-12 2026-11-13 2026-11-17 2026-11-18 2026-11-19 2026-11-20 2026-11-23 2026-11-24 2026-11-25"),
  "2026-12": byDigit("2026-12-10 2026-12-11 2026-12-14 2026-12-15 2026-12-16 2026-12-17 2026-12-18 2026-12-21 2026-12-22 2026-12-23"),
  "2027-01": byDigit("2027-01-13 2027-01-14 2027-01-15 2027-01-18 2027-01-19 2027-01-20 2027-01-21 2027-01-22 2027-01-25 2027-01-26"),
};
/** Retención (350): el periodo se declara el mes siguiente. IVA bimestral y cuatrimestral: misma tabla del mes de vencimiento. */
const NATIONAL: Record<string, Record<string, Record<string, string>>> = {
  RTEFTE: { "2026-01": M["2026-02"], "2026-02": M["2026-03"], "2026-03": M["2026-04"], "2026-04": M["2026-05"], "2026-05": M["2026-06"], "2026-06": M["2026-07"], "2026-07": M["2026-08"], "2026-08": M["2026-09"], "2026-09": M["2026-10"], "2026-10": M["2026-11"], "2026-11": M["2026-12"], "2026-12": M["2027-01"] },
  IVA: { "2026-B1": M["2026-03"], "2026-B2": M["2026-05"], "2026-B3": M["2026-07"], "2026-B4": M["2026-09"], "2026-B5": M["2026-11"], "2026-B6": M["2027-01"], "2026-C1": M["2026-05"], "2026-C2": M["2026-09"], "2026-C3": M["2027-01"] },
};
/** Renta del año gravable 2025: grandes contribuyentes en tres cuotas; las demás personas jurídicas en dos (declaración con la primera). */
const RENTA_GC: Record<string, Record<string, string>> = { "2025-Q1": M["2026-02"], "2025": M["2026-04"], "2025-Q3": M["2026-06"] };
const RENTA_PJ: Record<string, Record<string, string>> = { "2025": M["2026-05"], "2025-Q2": M["2026-07"] };
/** Personas naturales (210) y exógena de personas jurídicas y naturales: por los dos últimos dígitos (rango «desde-hasta», 00 = 100). */
const RENTA_PN_2025: [number, number, string][] = [
  [1, 2, "2026-08-12"], [3, 4, "2026-08-13"], [5, 6, "2026-08-14"], [7, 8, "2026-08-18"], [9, 10, "2026-08-19"], [11, 12, "2026-08-20"], [13, 14, "2026-08-21"], [15, 16, "2026-08-24"], [17, 18, "2026-08-25"], [19, 20, "2026-08-26"],
  [21, 22, "2026-08-27"], [23, 24, "2026-08-28"], [25, 26, "2026-08-31"], [27, 28, "2026-09-01"], [29, 30, "2026-09-02"], [31, 32, "2026-09-03"], [33, 34, "2026-09-04"], [35, 36, "2026-09-07"], [37, 38, "2026-09-08"], [39, 40, "2026-09-09"],
  [41, 42, "2026-09-10"], [43, 44, "2026-09-11"], [45, 46, "2026-09-14"], [47, 48, "2026-09-15"], [49, 50, "2026-09-16"], [51, 52, "2026-09-17"], [53, 54, "2026-09-18"], [55, 56, "2026-09-21"], [57, 58, "2026-09-22"], [59, 60, "2026-09-23"],
  [61, 62, "2026-09-24"], [63, 64, "2026-09-25"], [65, 66, "2026-09-28"], [67, 68, "2026-10-01"], [69, 70, "2026-10-02"], [71, 72, "2026-10-05"], [73, 74, "2026-10-06"], [75, 76, "2026-10-07"], [77, 78, "2026-10-08"], [79, 80, "2026-10-09"],
  [81, 82, "2026-10-13"], [83, 84, "2026-10-14"], [85, 86, "2026-10-15"], [87, 88, "2026-10-16"], [89, 90, "2026-10-19"], [91, 92, "2026-10-20"], [93, 94, "2026-10-21"], [95, 96, "2026-10-22"], [97, 98, "2026-10-23"], [99, 100, "2026-10-26"],
];
const EXOGENA_PJ_PN_2025: [number, number, string][] = [
  [1, 5, "2026-05-14"], [6, 10, "2026-05-15"], [11, 15, "2026-05-19"], [16, 20, "2026-05-20"], [21, 25, "2026-05-21"], [26, 30, "2026-05-22"], [31, 35, "2026-05-25"], [36, 40, "2026-05-26"], [41, 45, "2026-05-27"], [46, 50, "2026-05-28"],
  [51, 55, "2026-05-29"], [56, 60, "2026-06-01"], [61, 65, "2026-06-02"], [66, 70, "2026-06-03"], [71, 75, "2026-06-04"], [76, 80, "2026-06-05"], [81, 85, "2026-06-09"], [86, 90, "2026-06-10"], [91, 95, "2026-06-11"], [96, 100, "2026-06-12"],
];
/** Exógena de grandes contribuyentes (con los NIT terminados en 1, 2 y 3 ya movidos por la Res. 000012 de 2026). */
const EXOGENA_GC_2025 = byDigit("2026-05-14 2026-05-15 2026-05-19 2026-05-05 2026-05-06 2026-05-07 2026-05-08 2026-05-11 2026-05-12 2026-05-13");
const twoDigits = (table: [number, number, string][], last2: number) => table.find(([a, b]) => last2 >= a && last2 <= b)?.[2];

/**
 * Fecha nacional sugerida para una obligación y periodo según el NIT de la empresa (null si no hay fecha verificada:
 * ICA es municipal y la nómina electrónica no tiene calendario por NIT).
 */
export function suggestedDueDate(obligation: string, period: string, org: { idNumber: string; personType: string; responsibilities: string[] }): string | null {
  const digits = org.idNumber.replace(/\D/g, "");
  if (!digits) return null;
  const last = digits.slice(-1);
  const last2 = Number(digits.slice(-2)) || 100;
  const gc = org.responsibilities.includes("O-13");
  if (obligation === "RTEFTE" || obligation === "IVA") return NATIONAL[obligation][period]?.[last] ?? null;
  if (obligation === "RENTA") {
    if (org.personType === "NATURAL") return period === "2025" ? twoDigits(RENTA_PN_2025, last2) ?? null : null;
    return (gc ? RENTA_GC : RENTA_PJ)[period]?.[last] ?? null;
  }
  if (obligation === "EXOGENA" && period === "2025") return gc ? EXOGENA_GC_2025[last] : twoDigits(EXOGENA_PJ_PN_2025, last2) ?? null;
  return null;
}

/** Obligaciones del año según el perfil tributario de la empresa. */
export async function obligations(ctx: ExecContext, year: number) {
  const org = await orgProfile(ctx);
  const out: { obligation: string; period: string; label: string }[] = [];
  const months = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
  for (let m = 1; m <= 12; m++) out.push({ obligation: "RTEFTE", period: `${year}-${String(m).padStart(2, "0")}`, label: months[m - 1] });
  if (!org || org.vatRegime === "RESPONSABLE_IVA") {
    if (org?.vatPeriod === "CUATRIMESTRAL") for (let c = 1; c <= 3; c++) out.push({ obligation: "IVA", period: `${year}-C${c}`, label: `${months[(c - 1) * 4]} – ${months[c * 4 - 1]}` });
    else for (let b = 1; b <= 6; b++) out.push({ obligation: "IVA", period: `${year}-B${b}`, label: `${months[(b - 1) * 2]} – ${months[b * 2 - 1]}` });
  }
  if (org?.icaPeriod === "BIMESTRAL") for (let b = 1; b <= 6; b++) out.push({ obligation: "ICA", period: `${year}-B${b}`, label: `${months[(b - 1) * 2]} – ${months[b * 2 - 1]}` });
  else out.push({ obligation: "ICA", period: `${year - 1}`, label: `Año gravable ${year - 1}` });
  // Renta: persona natural en una sola fecha; gran contribuyente en tres cuotas; las demás personas jurídicas en dos
  const ag = year - 1;
  if (org?.personType === "NATURAL") out.push({ obligation: "RENTA", period: `${ag}`, label: `Año gravable ${ag}` });
  else if (org?.responsibilities.includes("O-13")) {
    out.push({ obligation: "RENTA", period: `${ag}-Q1`, label: `Año gravable ${ag} · primera cuota` });
    out.push({ obligation: "RENTA", period: `${ag}`, label: `Año gravable ${ag} · declaración y segunda cuota` });
    out.push({ obligation: "RENTA", period: `${ag}-Q3`, label: `Año gravable ${ag} · tercera cuota` });
  } else {
    out.push({ obligation: "RENTA", period: `${ag}`, label: `Año gravable ${ag} · declaración y primera cuota` });
    out.push({ obligation: "RENTA", period: `${ag}-Q2`, label: `Año gravable ${ag} · segunda cuota` });
  }
  out.push({ obligation: "EXOGENA", period: `${ag}`, label: `Año gravable ${ag}` });
  if ((await ctx.db.employee.count()) > 0) for (let m = 1; m <= 12; m++) out.push({ obligation: "NOMINA", period: `${year}-${String(m).padStart(2, "0")}`, label: months[m - 1] });
  const saved = await ctx.db.taxDeadline.findMany({ where: { period: { startsWith: String(year - 1) } } });
  const saved2 = await ctx.db.taxDeadline.findMany({ where: { period: { startsWith: String(year) } } });
  const map = new Map([...saved, ...saved2].map((d) => [`${d.obligation}|${d.period}`, d]));
  // Los plazos de la DIAN van por el último dígito del NIT sin el dígito de verificación (la cédula es el NIT de una persona natural)
  const lastDigit = org && (org.idType === "31" || org.idType === "13") ? org.idNumber.replace(/\D/g, "").slice(-1) : "";
  return {
    lastDigit, org, rows: out.map((o) => {
      const deadline = map.get(`${o.obligation}|${o.period}`) ?? null;
      const suggested = org && lastDigit ? suggestedDueDate(o.obligation, o.period, org) : null;
      return { ...o, deadline, suggested, autoFilled: deadline?.notes === SUGGESTED_NOTE };
    }),
  };
}

/**
 * Llena las fechas nacionales sugeridas (las verificadas del calendario DIAN) en las obligaciones de la empresa que
 * todavía no tienen fecha. No pisa ninguna fecha escrita a mano; las llenadas quedan marcadas como sugeridas.
 */
export async function fillSuggestedDeadlines(ctx: ExecContext, year: number) {
  const { rows, lastDigit } = await obligations(ctx, year);
  if (!lastDigit) return { filled: 0, available: 0, missingDigit: true };
  const todo = rows.filter((r) => r.suggested && !r.deadline?.dueDate);
  for (const r of todo) {
    const dueDate = new Date(`${r.suggested}T00:00:00.000Z`);
    await ctx.db.taxDeadline.upsert({
      where: { organizationId_obligation_period: { organizationId: ctx.orgId, obligation: r.obligation, period: r.period } },
      create: { organizationId: ctx.orgId, obligation: r.obligation, period: r.period, dueDate, notes: SUGGESTED_NOTE },
      update: { dueDate, notes: SUGGESTED_NOTE },
    });
  }
  return { filled: todo.length, available: rows.filter((r) => r.suggested).length, missingDigit: false };
}

export async function saveDeadline(ctx: ExecContext, d: { obligation: string; period: string; dueDate?: string; filed?: boolean; notes?: string }) {
  if (!OBLIGATION_LABEL[d.obligation]) throw new ValidationError({ obligation: "Obligación inválida" });
  if (!/^\d{4}(-(\d{2}|B[1-6]|C[1-3]|Q[1-3]))?$/.test(d.period)) throw new ValidationError({ period: "Periodo inválido" });
  if (d.dueDate && parseDateKey(d.dueDate) !== d.dueDate) throw new ValidationError({ dueDate: "Fecha inválida" });
  const day = (v: string) => new Date(`${v}T00:00:00.000Z`);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
  const prev = d.dueDate !== undefined && d.notes === undefined ? await ctx.db.taxDeadline.findUnique({ where: { organizationId_obligation_period: { organizationId: ctx.orgId, obligation: d.obligation, period: d.period } }, select: { notes: true, dueDate: true } }) : null;
  // Cambiar a mano una fecha sugerida la deja como propia (ya no «sugerida»)
  const manual = prev?.notes === SUGGESTED_NOTE && (prev.dueDate?.toISOString().slice(0, 10) ?? "") !== (d.dueDate ?? "");
  const notes = d.notes !== undefined ? d.notes.trim() : manual ? "" : undefined;
  const data = { ...(d.dueDate !== undefined ? { dueDate: d.dueDate ? day(d.dueDate) : null } : {}), ...(d.filed !== undefined ? (d.filed ? { filedAt: day(today) } : { filedAt: null, filingNumber: "", filedAmount: null }) : {}), ...(notes !== undefined ? { notes } : {}) };
  return ctx.db.taxDeadline.upsert({
    where: { organizationId_obligation_period: { organizationId: ctx.orgId, obligation: d.obligation, period: d.period } },
    create: { organizationId: ctx.orgId, obligation: d.obligation, period: d.period, ...data },
    update: data,
  });
}

/** Vencimientos próximos (15 días) o vencidos sin presentar. */
export async function upcomingDeadlines(ctx: ExecContext, now = new Date()) {
  const limit = new Date(now.getTime() + 15 * 86_400_000);
  const rows = await ctx.db.taxDeadline.findMany({ where: { filedAt: null, dueDate: { not: null, lte: limit } }, orderBy: { dueDate: "asc" } });
  return rows.map((r) => ({ ...r, overdue: r.dueDate!.getTime() < new Date(`${now.toLocaleDateString("en-CA", { timeZone: "America/Bogota" })}T00:00:00.000Z`).getTime() }));
}
