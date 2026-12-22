import type { ExecContext } from "@/lib/core/context";
import { orgProfile } from "../fiscal";
import { orgUvt, liveWithholdings } from "../withholding";
import { income220 } from "../forms/f220";
import { FORMATS } from "./formats";
import { FINAL_CONSUMER_ID, loadThirds, minorThird, posThird, thirdGaps, type Third } from "./thirds";

/**
 * Arma los formatos de exógena del año con lo registrado en Workezt.
 *
 * Reglas de agrupación (Resolución 000162 de 2023, compilada en la Res. 000227 de 2025):
 *  - 1001: los pagos a un tercero por debajo de 3 UVT en el año se agrupan como cuantías menores (NIT 222222222, tipo
 *    de documento 43, «CUANTÍAS MENORES»), salvo que se le haya practicado retención: esos siempre se identifican.
 *  - 1006 y 1007: las ventas a consumidores que no se pueden identificar (consumidor final 222222222222 en la factura
 *    o el punto de venta) van en un solo registro por concepto con el NIT 222222222 y tipo 43. Sin cuantía mínima.
 *  - 1008 y 1009: saldos al 31 de diciembre de 12 UVT o más por tercero; los menores se agrupan en 222222222.
 *  - 1005: la resolución no trae regla de cuantías menores: se reportan todos los terceros.
 */

export const MINOR_1001_UVT = 3;
export const MINOR_BALANCE_UVT = 12;
/** Ingresos brutos que obligan a reportar (art. 1 Res. 162 de 2023, num. 4 y 5) */
export const OBLIGATED_PJ_UVT = 2400;
export const OBLIGATED_PN_UVT = 11800;

const n = (v: unknown) => Number(v ?? 0);

export type ExoRecord = { cpt: string; third: Third; values: Record<string, number>; docs: number };
export type ExoGap = { third: Third; missing: string[]; formats: string[] };

/** Concepto del 1001 según el concepto de retención de la compra (WithholdingConcept.code). */
const CONCEPT_1001: Record<string, string> = {
  HONORARIOS_PJ: "5002", HONORARIOS_PN: "5002", COMISIONES: "5003", SERVICIOS: "5004", TEMPORALES: "5004", ASEO_VIGILANCIA: "5004", TRANSP_CARGA: "5004",
  TRANSP_PASAJEROS: "5004", HOTELES: "5004", ARREND_INMUEBLES: "5005", ARREND_MUEBLES: "5005", COMPRAS: "5007", AGRICOLAS: "5007", COMBUSTIBLES: "5007",
};

/** Concepto del 1003 según el nombre de la retención que registró el cliente. */
export function concept1003(kind: string, name: string) {
  if (kind === "RTEIVA") return "1309";
  const s = name.toLowerCase();
  if (/salari|laboral/.test(s)) return "1301";
  if (/honorari/.test(s)) return "1304";
  if (/comisi/.test(s)) return "1305";
  if (/arrend/.test(s)) return "1307";
  if (/inter[eé]s|rendimient/.test(s)) return "1306";
  if (/servici/.test(s)) return "1303";
  if (/compra|venta/.test(s)) return "1302";
  return "1308";
}

class Acc {
  map = new Map<string, ExoRecord>();
  add(cpt: string, third: Third, values: Record<string, number>) {
    const k = `${cpt}|${third.idType}|${third.id || third.key}`;
    const r = this.map.get(k) ?? { cpt, third, values: {}, docs: 0 };
    for (const [a, v] of Object.entries(values)) r.values[a] = (r.values[a] ?? 0) + v;
    r.docs++;
    this.map.set(k, r);
  }
  list() { return [...this.map.values()]; }
}

/** Agrupa como cuantías menores los registros que cumplan `small` (uno por concepto). */
export function foldMinor(rows: ExoRecord[], small: (r: ExoRecord) => boolean, label = "CUANTÍAS MENORES") {
  const keep: ExoRecord[] = [];
  const minor = new Map<string, ExoRecord>();
  for (const r of rows) {
    if (r.third.kind !== "minor" && !small(r)) { keep.push(r); continue; }
    const m = minor.get(r.cpt) ?? { cpt: r.cpt, third: minorThird(label), values: {}, docs: 0 };
    for (const [a, v] of Object.entries(r.values)) m.values[a] = (m.values[a] ?? 0) + v;
    m.docs += r.docs;
    minor.set(r.cpt, m);
  }
  const round = (r: ExoRecord) => ({ ...r, values: Object.fromEntries(Object.entries(r.values).map(([k, v]) => [k, Math.max(0, Math.round(v))])) });
  return [...keep.sort((a, b) => a.cpt.localeCompare(b.cpt) || a.third.name.localeCompare(b.third.name)), ...minor.values()].map(round);
}

export async function buildExogena(ctx: ExecContext, year: number) {
  const from = new Date(Date.UTC(year, 0, 1, 5)), to = new Date(Date.UTC(year + 1, 0, 1, 5));
  const dFrom = new Date(Date.UTC(year, 0, 1)), dTo = new Date(Date.UTC(year + 1, 0, 1));
  const [thirds, uvt, live, org] = await Promise.all([loadThirds(ctx), orgUvt(ctx, year), liveWithholdings(ctx), orgProfile(ctx)]);
  const U = uvt.value;
  const third = (key: string) => thirds.get(key) ?? minorThird();
  const finalConsumer = minorThird();

  const [bills, invoices, posOrders, whBills, whInv, concepts, expenses, incomes, slips] = await Promise.all([
    ctx.db.bill.findMany({ where: { issuedAt: { gte: from, lt: to }, status: { not: "void" } }, select: { id: true, type: true, refundOfId: true, supplierId: true, subtotal: true, tax: true, lines: { select: { productId: true } } } }),
    ctx.db.invoice.findMany({ where: { issuedAt: { gte: from, lt: to }, status: { notIn: ["void", "draft"] } }, select: { id: true, type: true, customerId: true, subtotal: true, tax: true } }),
    ctx.db.posOrder.findMany({ where: { createdAt: { gte: from, lt: to } }, select: { customerId: true, customerDocType: true, customerDoc: true, customerName: true, subtotal: true, tax: true } }),
    ctx.db.withholding.findMany({ where: { sourceType: "bill", date: { gte: dFrom, lt: dTo }, kind: { in: ["RTEFTE", "RTEIVA"] }, ...live } }),
    ctx.db.withholding.findMany({ where: { sourceType: "invoice", date: { gte: dFrom, lt: dTo }, kind: { in: ["RTEFTE", "RTEIVA"] }, ...live } }),
    ctx.db.withholdingConcept.findMany({ select: { id: true, code: true } }),
    ctx.db.finExpense.findMany({ where: { spentOn: { gte: dFrom, lt: dTo } }, select: { supplierId: true, vendor: true, amount: true, taxAmount: true } }),
    ctx.db.finIncome.findMany({ where: { receivedOn: { gte: dFrom, lt: dTo }, status: "received", kind: { in: ["other", "interest", "asset_sale"] } }, select: { customerId: true, amount: true, kind: true } }),
    ctx.db.payslip.findMany({ where: { period: { startsWith: String(year) }, status: "PUBLISHED" }, select: { employeeId: true, grossAmount: true, epsAmount: true, pensionAmount: true, withholdingAmount: true, lines: true } }),
  ]);
  const code = new Map(concepts.map((c) => [c.id, c.code]));
  const services = new Set((await ctx.db.product.findMany({ where: { kind: "SERVICE", id: { in: bills.flatMap((b) => b.lines.map((l) => l.productId ?? "")).filter(Boolean) } }, select: { id: true } })).map((p) => p.id));
  const whByBill = new Map<string, typeof whBills>();
  for (const w of whBills) whByBill.set(w.sourceId, [...(whByBill.get(w.sourceId) ?? []), w]);
  const invById = new Map(invoices.map((i) => [i.id, i]));

  // ── 1001 y 1005 (compras) · 1006 (IVA recuperado en notas crédito de proveedor)
  const f1001 = new Acc(), f1005 = new Acc(), f1006 = new Acc(), f1007 = new Acc(), f1003 = new Acc();
  const conceptOfBill = new Map<string, string>();
  for (const b of bills.filter((x) => x.type !== "IN_REFUND")) {
    const ws = whByBill.get(b.id) ?? [];
    const fte = ws.find((w) => w.kind === "RTEFTE");
    const fromWh = fte?.conceptId ? CONCEPT_1001[code.get(fte.conceptId) ?? ""] : undefined;
    const allSvc = b.lines.length > 0 && b.lines.every((l) => l.productId && services.has(l.productId));
    const cpt = fromWh ?? (allSvc ? "5004" : "5007");
    conceptOfBill.set(b.id, cpt);
    const t = third(`supplier:${b.supplierId}`);
    f1001.add(cpt, t, { pago: n(b.subtotal), retp: ws.filter((w) => w.kind === "RTEFTE").reduce((s, w) => s + n(w.amount), 0), comun: ws.filter((w) => w.kind === "RTEIVA").reduce((s, w) => s + n(w.amount), 0) });
    if (n(b.tax)) f1005.add("", t, { vimp: n(b.tax) });
  }
  for (const b of bills.filter((x) => x.type === "IN_REFUND")) {
    const t = third(`supplier:${b.supplierId}`);
    // La nota crédito del proveedor disminuye el pago del año (mismo concepto de compras o servicios)
    f1001.add((b.refundOfId && conceptOfBill.get(b.refundOfId)) || "5007", t, { pago: -n(b.subtotal) });
    if (n(b.tax)) f1006.add("", t, { iva: n(b.tax) });
  }
  let expensesWithoutThird = 0;
  for (const e of expenses) {
    const t = e.supplierId ? third(`supplier:${e.supplierId}`) : null;
    if (!t) expensesWithoutThird++;
    const tt = t ?? minorThird();
    f1001.add("5016", tt, { pago: n(e.amount) - n(e.taxAmount) });
    if (n(e.taxAmount)) f1005.add("", tt, { vimp: n(e.taxAmount) });
  }

  // ── 1006 y 1007 (ventas) · 1005 (IVA de devoluciones en ventas)
  for (const i of invoices) {
    const t = third(`customer:${i.customerId}`);
    const consumer = t.id === FINAL_CONSUMER_ID ? finalConsumer : t;
    if (i.type === "OUT_REFUND") {
      f1007.add("4001", consumer, { dred: n(i.subtotal) });
      if (n(i.tax)) f1005.add("", consumer, { ivade: n(i.tax) });
    } else {
      f1007.add("4001", consumer, { ibru: n(i.subtotal) });
      if (n(i.tax)) f1006.add("", consumer, { imp: n(i.tax) });
    }
  }
  let posUnidentified = 0;
  for (const o of posOrders) {
    const t = o.customerId ? third(`customer:${o.customerId}`) : posThird(o);
    const tt = !t || t.id === FINAL_CONSUMER_ID ? finalConsumer : t;
    if (tt === finalConsumer) posUnidentified++;
    // Las devoluciones del punto de venta son órdenes con valores negativos
    if (n(o.subtotal) < 0) { f1007.add("4001", tt, { dred: -n(o.subtotal) }); if (n(o.tax)) f1005.add("", tt, { ivade: -n(o.tax) }); }
    else { f1007.add("4001", tt, { ibru: n(o.subtotal) }); if (n(o.tax)) f1006.add("", tt, { imp: n(o.tax) }); }
  }
  for (const x of incomes) f1007.add(x.kind === "interest" ? "4003" : "4002", x.customerId ? third(`customer:${x.customerId}`) : minorThird(), { ibru: n(x.amount) });

  // ── 1003 (retenciones que los clientes le practicaron a la empresa)
  for (const w of whInv) {
    const inv = invById.get(w.sourceId) ?? (await ctx.db.invoice.findUnique({ where: { id: w.sourceId }, select: { id: true, type: true, customerId: true, subtotal: true, tax: true } }));
    const t = inv ? third(`customer:${inv.customerId}`) : minorThird();
    f1003.add(concept1003(w.kind, w.conceptName), t, { valor: n(w.base), ret: n(w.amount) });
  }

  // ── 1008 y 1009 (saldos al 31 de diciembre: total − pagos − retenciones − notas crédito hasta esa fecha)
  const cut = new Date(Date.UTC(year + 1, 0, 1, 5));
  const [openInv, openBills, payments, whAll, refunds] = await Promise.all([
    ctx.db.invoice.findMany({ where: { issuedAt: { lt: cut }, status: { notIn: ["void", "draft"] }, type: { not: "OUT_REFUND" } }, select: { id: true, customerId: true, total: true } }),
    ctx.db.bill.findMany({ where: { issuedAt: { lt: cut }, status: { not: "void" }, type: { not: "IN_REFUND" } }, select: { id: true, supplierId: true, total: true } }),
    ctx.db.payment.findMany({ where: { date: { lt: cut } }, select: { invoiceId: true, billId: true, amount: true } }),
    ctx.db.withholding.findMany({ where: { date: { lt: dTo }, ...live }, select: { sourceType: true, sourceId: true, amount: true } }),
    ctx.db.invoice.findMany({ where: { issuedAt: { lt: cut }, status: { not: "void" }, type: "OUT_REFUND" }, select: { refundOfId: true, total: true } }),
  ]);
  const billRefunds = await ctx.db.bill.findMany({ where: { issuedAt: { lt: cut }, status: { not: "void" }, type: "IN_REFUND" }, select: { refundOfId: true, total: true } });
  const paid = new Map<string, number>();
  const bump = (id: string | null | undefined, v: number) => { if (id) paid.set(id, (paid.get(id) ?? 0) + v); };
  for (const p of payments) { bump(p.invoiceId, n(p.amount)); bump(p.billId, n(p.amount)); }
  for (const w of whAll) bump(w.sourceId, n(w.amount));
  for (const r of refunds) bump(r.refundOfId, n(r.total));
  for (const r of billRefunds) bump(r.refundOfId, n(r.total));
  const f1008 = new Acc(), f1009 = new Acc();
  for (const i of openInv) { const bal = n(i.total) - (paid.get(i.id) ?? 0); if (bal > 0.5) f1008.add("1315", third(`customer:${i.customerId}`), { sal: bal }); }
  for (const b of openBills) { const bal = n(b.total) - (paid.get(b.id) ?? 0); if (bal > 0.5) f1009.add("2201", third(`supplier:${b.supplierId}`), { sal: bal }); }

  // ── 2276 (rentas de trabajo, de los desprendibles publicados)
  const f2276: ExoRecord[] = [];
  for (const id of [...new Set(slips.map((s) => s.employeeId))]) {
    const inc = income220(slips.filter((s) => s.employeeId === id));
    f2276.push({ cpt: "", third: third(`employee:${id}`), docs: inc.slips, values: { pasa: inc.salaries, papre: inc.benefits, potro: inc.otherPayments, cein: inc.severance, tingbtp: inc.gross, apos: inc.health, apof: inc.pension, apov: inc.voluntary, apafc: inc.afc, vare: inc.withholding } });
  }

  const has = (r: ExoRecord, attrs: string[]) => attrs.some((a) => (r.values[a] ?? 0) > 0.5);
  const formats: Record<string, ExoRecord[]> = {
    "1001": foldMinor(f1001.list().filter((r) => has(r, ["pago", "retp", "comun"])), (r) => (r.values.pago ?? 0) < MINOR_1001_UVT * U && !has(r, ["retp", "comun"])),
    "1003": foldMinor(f1003.list(), () => false),
    "1005": foldMinor(f1005.list(), () => false),
    "1006": foldMinor(f1006.list(), () => false),
    "1007": foldMinor(f1007.list(), () => false),
    "1008": foldMinor(f1008.list(), (r) => (r.values.sal ?? 0) < MINOR_BALANCE_UVT * U),
    "1009": foldMinor(f1009.list(), (r) => (r.values.sal ?? 0) < MINOR_BALANCE_UVT * U),
    "2276": f2276.sort((a, b) => a.third.name.localeCompare(b.third.name)).map((r) => ({ ...r, values: Object.fromEntries(Object.entries(r.values).map(([k, v]) => [k, Math.round(v)])) })),
  };

  // Terceros con datos incompletos (los agrupados en cuantías menores no cuentan)
  const gaps = new Map<string, ExoGap>();
  for (const [f, rows] of Object.entries(formats)) for (const r of rows) {
    const missing = thirdGaps(r.third);
    if (!missing.length) continue;
    const g = gaps.get(r.third.key) ?? { third: r.third, missing, formats: [] };
    if (!g.formats.includes(f)) g.formats.push(f);
    gaps.set(r.third.key, g);
  }

  // ¿Está obligada? Ingresos brutos del año o del anterior y agente de retención (art. 1 Res. 162 de 2023)
  const gross = async (y: number) => {
    const r = { gte: new Date(Date.UTC(y, 0, 1, 5)), lt: new Date(Date.UTC(y + 1, 0, 1, 5)) };
    const [i, p, f] = await Promise.all([
      ctx.db.invoice.aggregate({ where: { issuedAt: r, status: { notIn: ["void", "draft"] }, type: { not: "OUT_REFUND" } }, _sum: { subtotal: true } }),
      ctx.db.posOrder.aggregate({ where: { createdAt: r, subtotal: { gt: 0 } }, _sum: { subtotal: true } }),
      ctx.db.finIncome.aggregate({ where: { receivedOn: { gte: new Date(Date.UTC(y, 0, 1)), lt: new Date(Date.UTC(y + 1, 0, 1)) }, status: "received", kind: { in: ["other", "interest", "asset_sale"] } }, _sum: { amount: true } }),
    ]);
    return n(i._sum.subtotal) + n(p._sum.subtotal) + n(f._sum.amount);
  };
  const [g0, g1, prevUvt] = await Promise.all([gross(year), gross(year - 1), orgUvt(ctx, year - 1)]);
  const natural = org?.personType === "NATURAL";
  const threshold = natural ? OBLIGATED_PN_UVT : OBLIGATED_PJ_UVT;
  const agent = whBills.length > 0 || !!org?.responsibilities.includes("O-15");
  const byIncome = g0 > threshold * U || g1 > threshold * prevUvt.value;
  const obligated = {
    natural, threshold, uvt: U, gross: Math.round(g0), grossPrev: Math.round(g1), limit: Math.round(threshold * U), limitPrev: Math.round(threshold * prevUvt.value),
    byIncome, agent, likely: byIncome || agent,
    reasons: [
      byIncome ? `Ingresos brutos por encima de ${threshold.toLocaleString("es-CO")} UVT en ${year} o ${year - 1}` : null,
      agent ? "Practicó retenciones en la fuente o es autorretenedora en el año" : null,
      natural ? "Persona natural: además de los ingresos, la resolución exige más de 2.400 UVT de rentas de capital o no laborales (salvo régimen simple): verifica" : null,
    ].filter(Boolean) as string[],
  };

  const warnings: string[] = [];
  if (expensesWithoutThird) warnings.push(`${expensesWithoutThird} gastos de Finanzas sin proveedor quedaron en cuantías menores del 1001 y el 1005: si superan 3 UVT por tercero, asígnales el proveedor.`);
  if (posUnidentified) warnings.push(`${posUnidentified} ventas del punto de venta a consumidor final sin identificar quedaron agrupadas en el NIT 222222222 (1006 y 1007).`);
  if (!uvt.official) warnings.push(`No hay UVT para ${year}: se usó la de ${uvt.year}.`);
  return { year, formats, gaps: [...gaps.values()].sort((a, b) => a.third.name.localeCompare(b.third.name)), obligated, warnings, uvt: U, conceptOfBill };
}

export type Exogena = Awaited<ReturnType<typeof buildExogena>>;

/** Fila de un registro en el orden de los atributos del formato (texto ya listo para CSV/XML). */
export function recordAttrs(code: string, r: ExoRecord): Record<string, string> {
  const t = r.third;
  const nat = t.natural && t.kind !== "minor";
  const id = { tdoc: t.idType, nid: t.id || "", dv: t.idType === "31" ? t.dv : "" };
  const names = { apl1: nat ? t.last1 : "", apl2: nat ? t.last2 : "", nom1: nat ? t.first1 : "", nom2: nat ? t.first2 : "", raz: nat ? "" : t.company || t.name };
  const place = { dir: t.address, dpto: t.dept, mun: t.city, mcpo: t.city, pais: t.country };
  const base: Record<string, string> = { cpt: r.cpt, ...id, ...names, ...place };
  if (code === "2276") Object.assign(base, { entinfo: "1", tdocb: t.idType, nitb: t.id, pap: t.last1, sap: t.last2, pno: t.first1, ono: t.first2 });
  const out: Record<string, string> = {};
  for (const f of FORMATS[code].fields) out[f.attr] = f.kind === "money" ? String(Math.max(0, Math.round(r.values[f.attr] ?? 0))) : base[f.attr] ?? "";
  return out;
}
