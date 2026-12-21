import type { ExecContext } from "@/lib/core/context";
import { ValidationError } from "../crm";
import { orgProfile } from "./fiscal";
import { liveWithholdings } from "./withholding";
import { csvSafe } from "@/lib/ui/csv";

/** Reportes tributarios: libro auxiliar por tercero, información exógena, ICA y calendario de vencimientos. */

const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round(v * 100) / 100;

// ───────────────────────────── Libro auxiliar por tercero ─────────────────────────────

/** Movimientos de una cuenta (o grupo de cuentas por prefijo) agrupados por tercero, con saldo inicial y final. */
export async function auxiliaryByPartner(ctx: ExecContext, prefix: string, from: Date, to: Date, partner?: string) {
  const accounts = await ctx.db.account.findMany({ where: { code: { startsWith: prefix } }, select: { id: true, code: true, name: true, type: true } });
  const ids = accounts.map((a) => a.id);
  const base = { accountId: { in: ids }, entry: { organizationId: ctx.orgId, status: { in: ["posted", "reversed"] } }, ...(partner ? { partnerName: partner } : {}) };
  const [opening, moves] = await Promise.all([
    ctx.db.journalEntryLine.groupBy({ by: ["partnerName"], where: { ...base, entry: { ...base.entry, date: { lt: from } } }, _sum: { debit: true, credit: true } }),
    ctx.db.journalEntryLine.findMany({ where: { ...base, entry: { ...base.entry, date: { gte: from, lt: to } } }, include: { entry: { select: { number: true, date: true, memo: true, reference: true } }, account: { select: { code: true } } }, orderBy: { entry: { date: "asc" } }, take: 5000 }),
  ]);
  const debitNature = accounts.every((a) => a.type === "ASSET" || a.type === "EXPENSE");
  const sign = (d: number, c: number) => (debitNature ? d - c : c - d);
  const parties = new Map<string, { name: string; opening: number; debit: number; credit: number; lines: typeof moves }>();
  for (const o of opening) parties.set(o.partnerName, { name: o.partnerName, opening: sign(n(o._sum.debit), n(o._sum.credit)), debit: 0, credit: 0, lines: [] });
  for (const m of moves) {
    const p = parties.get(m.partnerName) ?? { name: m.partnerName, opening: 0, debit: 0, credit: 0, lines: [] };
    p.debit += n(m.debit); p.credit += n(m.credit); p.lines.push(m);
    parties.set(m.partnerName, p);
  }
  const rows = [...parties.values()].map((p) => ({ ...p, closing: r2(p.opening + sign(p.debit, p.credit)) }))
    .filter((p) => p.lines.length || Math.abs(p.opening) > 0.005).sort((a, b) => a.name.localeCompare(b.name));
  return { accounts, rows, debitNature };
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
  RENTA: "Renta personas jurídicas (formulario 110)", EXOGENA: "Información exógena (medios magnéticos)", NOMINA: "Nómina electrónica (transmisión)",
};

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
  out.push({ obligation: "RENTA", period: `${year - 1}`, label: `Año gravable ${year - 1}` });
  out.push({ obligation: "EXOGENA", period: `${year - 1}`, label: `Año gravable ${year - 1}` });
  if ((await ctx.db.employee.count()) > 0) for (let m = 1; m <= 12; m++) out.push({ obligation: "NOMINA", period: `${year}-${String(m).padStart(2, "0")}`, label: months[m - 1] });
  const saved = await ctx.db.taxDeadline.findMany({ where: { period: { startsWith: String(year - 1) } } });
  const saved2 = await ctx.db.taxDeadline.findMany({ where: { period: { startsWith: String(year) } } });
  const map = new Map([...saved, ...saved2].map((d) => [`${d.obligation}|${d.period}`, d]));
  // Los plazos de la DIAN van por el último dígito del NIT sin el dígito de verificación (la cédula es el NIT de una persona natural)
  const lastDigit = org && (org.idType === "31" || org.idType === "13") ? org.idNumber.replace(/\D/g, "").slice(-1) : "";
  return { lastDigit, org, rows: out.map((o) => ({ ...o, deadline: map.get(`${o.obligation}|${o.period}`) ?? null })) };
}

export async function saveDeadline(ctx: ExecContext, d: { obligation: string; period: string; dueDate?: string; filed?: boolean; notes?: string }) {
  if (!OBLIGATION_LABEL[d.obligation]) throw new ValidationError({ obligation: "Obligación inválida" });
  if (!/^\d{4}(-(\d{2}|B[1-6]|C[1-3]))?$/.test(d.period)) throw new ValidationError({ period: "Periodo inválido" });
  if (d.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(d.dueDate)) throw new ValidationError({ dueDate: "Fecha inválida" });
  const day = (v: string) => new Date(`${v}T00:00:00.000Z`);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
  const data = { ...(d.dueDate !== undefined ? { dueDate: d.dueDate ? day(d.dueDate) : null } : {}), ...(d.filed !== undefined ? { filedAt: d.filed ? day(today) : null } : {}), ...(d.notes !== undefined ? { notes: d.notes.trim() } : {}) };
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
