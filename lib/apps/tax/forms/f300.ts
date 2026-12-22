import type { ExecContext } from "@/lib/core/context";
import { orgProfile } from "../fiscal";
import { vatPeriods } from "../reports";
import { liveWithholdings } from "../withholding";
import { type Box, type Draft, n, r2, round1000 } from "./common";
import { BOX_300, type Box300Key } from "./boxes";

/**
 * Borrador del formulario 300 (declaración del impuesto sobre las ventas — IVA) de un bimestre o cuatrimestre
 * (según la periodicidad de la empresa en Impuestos → Empresa).
 *
 * - Ingresos: facturas y notas débito emitidas y ventas del punto de venta, por tarifa (19 %, 5 %) y, en tarifa 0,
 *   exentos o excluidos según el producto (Inventario → producto → tipo de IVA). Las notas crédito y las devoluciones
 *   del punto de venta van como devoluciones en ventas.
 * - Compras e IVA descontable: facturas de proveedor por bienes o servicios y tarifa; sus notas crédito van como
 *   devoluciones en compras (casilla 56) y su IVA como IVA recuperado (casilla 66). Gastos de Finanzas con IVA.
 * - Retenciones de IVA que los clientes le practicaron a la empresa (anticipo del impuesto).
 * No incluye importaciones, IVA de periodos anteriores (saldo a favor), proporcionalidad del IVA descontable
 * (art. 490 E.T.) ni ajustes: se marcan para llenar a mano.
 */
export async function draft300(ctx: ExecContext, year: number, idx: number): Promise<Draft> {
  const org = await orgProfile(ctx);
  const periodicity = org?.vatPeriod === "CUATRIMESTRAL" ? "CUATRIMESTRAL" : "BIMESTRAL";
  const periods = vatPeriods(year, periodicity);
  const p = periods[Math.min(Math.max(idx, 1), periods.length) - 1];
  const range = { gte: p.from, lt: p.to };
  // Columnas @db.Date (retenciones, gastos): del primer día del periodo al primero del siguiente
  const days = { gte: new Date(Date.UTC(year, p.from.getUTCMonth(), 1)), lt: new Date(Date.UTC(p.to.getUTCFullYear(), p.to.getUTCMonth(), 1)) };
  const live = await liveWithholdings(ctx);
  const [invLines, posLines, billLines, expenses, withheld] = await Promise.all([
    ctx.db.invoiceLine.findMany({ where: { invoice: { organizationId: ctx.orgId, issuedAt: range, status: { notIn: ["void", "draft"] } } }, select: { productId: true, taxRate: true, subtotal: true, invoice: { select: { type: true } } } }),
    ctx.db.posOrderLine.findMany({ where: { order: { organizationId: ctx.orgId, createdAt: range } }, select: { productId: true, taxRate: true, subtotal: true } }),
    ctx.db.billLine.findMany({ where: { bill: { organizationId: ctx.orgId, issuedAt: range, status: { not: "void" } } }, select: { productId: true, purchaseOrderLineId: true, taxRate: true, subtotal: true, bill: { select: { type: true } } } }),
    ctx.db.finExpense.findMany({ where: { spentOn: days, taxAmount: { gt: 0 } }, select: { amount: true, taxAmount: true } }),
    ctx.db.withholding.aggregate({ where: { sourceType: "invoice", kind: "RTEIVA", date: days, ...live }, _sum: { amount: true }, _count: true }),
  ]);
  const productIds = [...new Set([...invLines, ...posLines, ...billLines].map((l) => l.productId).filter((x): x is string => !!x))];
  const products = await ctx.db.product.findMany({ where: { id: { in: productIds } }, select: { id: true, vatType: true, kind: true } });
  const vatType = new Map(products.map((x) => [x.id, x.vatType]));
  const services = new Set(products.filter((x) => x.kind === "SERVICE").map((x) => x.id));
  const poIds = billLines.filter((l) => !l.productId && l.purchaseOrderLineId).map((l) => l.purchaseOrderLineId!);
  const poService = new Set(poIds.length ? (await ctx.db.purchaseOrderLine.findMany({ where: { id: { in: poIds }, isService: true }, select: { id: true } })).map((l) => l.id) : []);

  const acc = { g19: 0, g5: 0, gOther: 0, exempt: 0, excluded: 0, unclassified: 0, returns: 0, iva19: 0, iva5: 0, ivaOther: 0, ivaReturns: 0 };
  const is = (rate: number, v: number) => Math.abs(rate - v) < 0.01;
  const add = (rate: number, base: number, productId: string | null, refund: boolean) => {
    if (refund) { acc.returns += base; acc.ivaReturns += (base * rate) / 100; return; }
    if (is(rate, 19)) { acc.g19 += base; acc.iva19 += (base * rate) / 100; }
    else if (is(rate, 5)) { acc.g5 += base; acc.iva5 += (base * rate) / 100; }
    else if (rate > 0) { acc.gOther += base; acc.ivaOther += (base * rate) / 100; }
    else {
      const t = productId ? vatType.get(productId) : undefined;
      if (t === "EXEMPT") acc.exempt += base; else if (t === "EXCLUDED") acc.excluded += base; else acc.unclassified += base;
    }
  };
  for (const l of invLines) add(n(l.taxRate), n(l.subtotal), l.productId, l.invoice.type === "OUT_REFUND");
  // Punto de venta: las devoluciones son órdenes con valores negativos
  for (const l of posLines) add(n(l.taxRate), Math.abs(n(l.subtotal)), l.productId, n(l.subtotal) < 0);

  // Compras: por bienes o servicios y por tarifa; las notas crédito de proveedor son devoluciones en compras
  const buy = { goods5: 0, goods19: 0, svc5: 0, svc19: 0, other: 0, returns: 0, tGoods5: 0, tGoods19: 0, tSvc5: 0, tSvc19: 0, tOther: 0, tReturns: 0 };
  for (const l of billLines) {
    const base = n(l.subtotal), rate = n(l.taxRate), tax = (base * rate) / 100;
    if (l.bill.type === "IN_REFUND") { buy.returns += base; buy.tReturns += tax; continue; }
    const svc = l.productId ? services.has(l.productId) : !!l.purchaseOrderLineId && poService.has(l.purchaseOrderLineId);
    if (is(rate, 5)) { if (svc) { buy.svc5 += base; buy.tSvc5 += tax; } else { buy.goods5 += base; buy.tGoods5 += tax; } }
    else if (rate > 0) { if (svc) { buy.svc19 += base; buy.tSvc19 += tax; } else { buy.goods19 += base; buy.tGoods19 += tax; } }
    else buy.other += base;
  }
  // Gastos de Finanzas con IVA: no dicen si son bienes o servicios; se suman a servicios a la tarifa general
  const expTax = expenses.reduce((s, e) => s + n(e.taxAmount), 0);
  const expBase = expenses.reduce((s, e) => s + n(e.amount) - n(e.taxAmount), 0);

  const R = (v: number) => round1000(v);
  const q = `year=${year}&p=${idx}`;
  const B = (k: Box300Key, value: number, extra: Partial<Box> = {}): Box => ({ key: k, box: BOX_300[k].box, label: BOX_300[k].label, section: BOX_300[k].section, value: R(value), ...extra });
  const sumOf = (bs: Box[], keys: Box300Key[]) => bs.filter((b) => keys.includes(b.key as Box300Key)).reduce((s, b) => s + b.value, 0);
  const boxes: Box[] = [
    B("g5", acc.g5, { href: `/tax/forms/300/detail?${q}&kind=5` }),
    B("g19", acc.g19, { href: `/tax/forms/300/detail?${q}&kind=19` }),
    ...(acc.gOther ? [B("gOther", acc.gOther, { hint: "Líneas con una tarifa distinta de 19 % y 5 %: revisa" })] : []),
    B("exempt", acc.exempt, { href: `/tax/forms/300/detail?${q}&kind=exempt`, hint: "Ventas en tarifa 0 de productos marcados como exentos (si son exportaciones o ventas a zona franca van en las casillas 30 a 33)" }),
    B("excluded", acc.excluded + acc.unclassified, { hint: acc.unclassified ? `Incluye ${Math.round(acc.unclassified).toLocaleString("es-CO")} de líneas sin producto o sin tipo de IVA: revisa si son excluidas, exentas o no gravadas (casilla 40)` : "Ventas de productos excluidos" }),
  ];
  boxes.push({ ...B("grossIncome", 0, { total: true }), value: sumOf(boxes, ["g5", "g19", "gOther", "exempt", "excluded"]) });
  boxes.push(B("returns", acc.returns, { href: `/tax/forms/300/detail?${q}&kind=returns`, hint: "Notas crédito y devoluciones del punto de venta" }));
  boxes.push({ ...B("netIncome", 0, { total: true }), value: sumOf(boxes, ["grossIncome"]) - sumOf(boxes, ["returns"]) });
  boxes.push(B("buyGoods5", buy.goods5, { href: `/tax/forms/300/detail?${q}&kind=bills` }), B("buyGoods19", buy.goods19, { href: `/tax/forms/300/detail?${q}&kind=bills` }),
    B("buySvc5", buy.svc5), B("buySvc19", buy.svc19 + expBase, { hint: expBase ? "Incluye la base de los gastos de Finanzas con IVA (reclasifica a bienes si corresponde)" : undefined }), B("buyOther", buy.other));
  boxes.push({ ...B("buyGross", 0, { total: true, hint: "Sin importaciones (casillas 44 a 49): Workezt no las registra" }), value: sumOf(boxes, ["buyGoods5", "buyGoods19", "buySvc5", "buySvc19", "buyOther"]) });
  boxes.push(B("buyReturns", buy.returns, { hint: "Notas crédito de proveedor" }));
  boxes.push({ ...B("buyNet", 0, { total: true }), value: sumOf(boxes, ["buyGross"]) - sumOf(boxes, ["buyReturns"]) });
  boxes.push(B("iva5", acc.iva5), B("iva19", acc.iva19), ...(acc.ivaOther ? [B("ivaOther", acc.ivaOther)] : []), B("ivaBuyReturns", buy.tReturns, { hint: "IVA de las notas crédito de proveedor" }));
  const generated = sumOf(boxes, ["iva5", "iva19", "ivaOther", "ivaBuyReturns"]);
  boxes.push({ ...B("generated", 0, { total: true }), value: generated });
  boxes.push(B("imports", 0, { manual: true, hint: "Workezt no registra importaciones" }));
  boxes.push(B("dedGoods5", buy.tGoods5, { href: `/tax/forms/300/detail?${q}&kind=bills` }), B("dedGoods19", buy.tGoods19, { href: `/tax/forms/300/detail?${q}&kind=bills` }),
    B("dedSvc5", buy.tSvc5), B("dedSvc19", buy.tSvc19 + expTax, { href: expTax ? `/tax/forms/300/detail?${q}&kind=expenses` : undefined, hint: expTax ? "Incluye el IVA de los gastos de Finanzas" : undefined }));
  const paid = sumOf(boxes, ["dedGoods5", "dedGoods19", "dedSvc5", "dedSvc19"]);
  boxes.push({ ...B("deductibleTotal", 0, { total: true }), value: paid });
  boxes.push(B("ivaReturns", acc.ivaReturns, { hint: "IVA de las notas crédito y devoluciones en ventas" }));
  const deductible = paid + sumOf(boxes, ["ivaReturns"]);
  boxes.push({ ...B("deductibleNet", 0, { total: true, hint: "Sin ajustes de la casilla 80 (pérdidas, hurto o castigo de inventarios)" }), value: deductible });
  const p82 = Math.max(0, generated - deductible), p83 = Math.max(0, deductible - generated);
  boxes.push({ ...B("periodPayable", 0, { total: true }), value: p82 }, { ...B("periodFavor", 0, { total: true }), value: p83 });
  boxes.push(B("priorBalance", 0, { manual: true, hint: "Saldo a favor del periodo anterior sin solicitud de devolución" }));
  boxes.push(B("withheld", n(withheld._sum.amount), { href: `/tax/forms/300/detail?${q}&kind=withheld`, hint: `${withheld._count} retenciones de IVA registradas en facturas de venta` }));
  boxes.push(B("sanctions", 0, { manual: true }));
  const w85 = sumOf(boxes, ["withheld"]);
  // Saldo neto: lo del periodo menos el saldo a favor anterior y las retenciones (casillas 84 y 85 en 0 por defecto, a mano)
  const net = p82 - p83 - w85;
  const payable = Math.max(0, net);
  boxes.push({ ...B("payable", 0, { total: true }), value: payable }, { ...B("favor", 0, { total: true }), value: Math.max(0, -net) });
  const warnings: string[] = [];
  if (!org) warnings.push("Faltan los datos tributarios de la empresa (Impuestos → Empresa).");
  if (org && org.vatRegime !== "RESPONSABLE_IVA") warnings.push("La empresa no está marcada como responsable de IVA: revisa si debe presentar el formulario 300.");
  if (acc.unclassified) warnings.push("Hay ventas en tarifa 0 sin producto o con producto sin tipo de IVA: Workezt las dejó como excluidas.");
  if (acc.excluded + acc.exempt > 0 && paid > 0) warnings.push("Hay ingresos exentos o excluidos: el IVA descontable común puede requerir proporcionalidad (art. 490 E.T.). Ajusta a mano.");
  return {
    form: "300", title: "Formulario 300 · Declaración del impuesto sobre las ventas (IVA)", period: p.key, periodLabel: p.label, obligation: "IVA",
    boxes, warnings, payable,
    sources: [
      "Formulario 300 (2026): https://www.dian.gov.co/atencionciudadano/formulariosinstructivos/Formularios/2026/Formulario_300_2026.pdf",
      "Arts. 437-2, 468, 468-1, 477, 481, 485, 490 y 600 E.T.: http://www.secretariasenado.gov.co/senado/basedoc/estatuto_tributario.html",
    ],
  };
}

/** Documentos que suman un renglón del 300 (para el detalle). */
export async function detail300(ctx: ExecContext, year: number, idx: number, kind: string) {
  const org = await orgProfile(ctx);
  const periods = vatPeriods(year, org?.vatPeriod === "CUATRIMESTRAL" ? "CUATRIMESTRAL" : "BIMESTRAL");
  const p = periods[Math.min(Math.max(idx, 1), periods.length) - 1];
  const range = { gte: p.from, lt: p.to };
  const days = { gte: new Date(Date.UTC(year, p.from.getUTCMonth(), 1)), lt: new Date(Date.UTC(p.to.getUTCFullYear(), p.to.getUTCMonth(), 1)) };
  type Row = { date: Date; doc: string; party: string; base: number; tax: number; href: string };
  const rows: Row[] = [];
  if (["19", "5", "exempt", "returns"].includes(kind)) {
    const inv = await ctx.db.invoice.findMany({ where: { issuedAt: range, status: { notIn: ["void", "draft"] }, ...(kind === "returns" ? { type: "OUT_REFUND" } : { type: { not: "OUT_REFUND" } }) }, include: { customer: { select: { name: true } }, lines: { select: { taxRate: true, subtotal: true, productId: true } } }, orderBy: { issuedAt: "asc" } });
    const exemptIds = kind === "exempt" ? new Set((await ctx.db.product.findMany({ where: { vatType: "EXEMPT" }, select: { id: true } })).map((x) => x.id)) : new Set<string>();
    for (const i of inv) {
      const ls = i.lines.filter((l) => kind === "returns" || (kind === "exempt" ? n(l.taxRate) === 0 && l.productId && exemptIds.has(l.productId) : Math.abs(n(l.taxRate) - Number(kind)) < 0.01));
      if (!ls.length) continue;
      const base = ls.reduce((s, l) => s + n(l.subtotal), 0);
      rows.push({ date: i.issuedAt, doc: i.number, party: i.customer.name, base: r2(base), tax: r2(ls.reduce((s, l) => s + (n(l.subtotal) * n(l.taxRate)) / 100, 0)), href: `/invoicing/${i.id}` });
    }
  } else if (kind === "bills") {
    const bills = await ctx.db.bill.findMany({ where: { issuedAt: range, status: { not: "void" }, tax: { not: 0 } }, include: { supplier: { select: { name: true } } }, orderBy: { issuedAt: "asc" } });
    for (const b of bills) { const sg = b.type === "IN_REFUND" ? -1 : 1; rows.push({ date: b.issuedAt, doc: b.supplierRef || b.number, party: b.supplier.name, base: sg * n(b.subtotal), tax: sg * n(b.tax), href: `/invoicing/bills/${b.id}` }); }
  } else if (kind === "expenses") {
    const ex = await ctx.db.finExpense.findMany({ where: { spentOn: days, taxAmount: { gt: 0 } }, orderBy: { spentOn: "asc" } });
    for (const e of ex) rows.push({ date: e.spentOn, doc: e.description || e.category, party: e.vendor, base: r2(n(e.amount) - n(e.taxAmount)), tax: n(e.taxAmount), href: `/finance/expenses` });
  } else if (kind === "withheld") {
    const w = await ctx.db.withholding.findMany({ where: { sourceType: "invoice", kind: "RTEIVA", date: days, ...(await liveWithholdings(ctx)) }, orderBy: { date: "asc" } });
    for (const x of w) rows.push({ date: x.date, doc: x.conceptName, party: x.partnerName, base: n(x.base), tax: n(x.amount), href: `/invoicing/${x.sourceId}` });
  }
  return { period: p, rows };
}
