import type { ExecContext } from "@/lib/core/context";
import { orgProfile } from "../fiscal";
import { liveWithholdings } from "../withholding";
import { type Box, type Draft, n, round1000 } from "./common";
import { BOX_110, type Box110Key } from "./boxes";
import { monthIncome } from "./f350";
import { autoRateFor, formsConfig } from "./settings";

/**
 * Borrador del formulario 110 (renta y complementario de personas jurídicas) del año gravable, con los saldos contables:
 * patrimonio con las clases 1 y 2 al 31 de diciembre; ingresos (4), costos (6 y 7) y gastos (5) del año.
 * Las cuentas que alimentan cada renglón son editables por empresa (mapeo guardado en la configuración de Impuestos).
 *
 * IMPORTANTE: los valores fiscales no son los contables. La conciliación fiscal (formato 2516) — diferencias por
 * depreciación fiscal, provisiones no deducibles, gastos sin soporte, ingresos no gravados, impuesto diferido, etc. —
 * está fuera del alcance de Workezt: el contador debe ajustar cada renglón antes de presentar.
 */

/** Tarifa general de renta de personas jurídicas: 35 % (art. 240 E.T., modificado por la Ley 2277 de 2022). */
export const RATE_PJ = 0.35;

/**
 * Mapeo por defecto (PUC del Decreto 2650 de 1993). Un prefijo con «-» se resta del grupo (p. ej. 41 sin 4175, que son
 * las devoluciones en ventas y tienen su propio renglón).
 */
export const DEFAULT_MAP_110: Record<string, string[]> = {
  cash: ["11"], investments: ["12"], receivables: ["13"], inventories: ["14"], intangibles: ["16"], biological: [], ppe: ["15"], otherAssets: ["17", "18", "19"],
  liabilities: ["2"],
  ordinaryIncome: ["41", "-4175"], financialIncome: ["4210"], otherIncome: ["42", "-4210"], returns: ["4175"],
  costs: ["6", "7"], adminExpenses: ["51"], salesExpenses: ["52"], financialExpenses: ["5305"], otherExpenses: ["53", "-5305"],
};
export const MAP_110_KEYS = Object.keys(DEFAULT_MAP_110) as (keyof typeof DEFAULT_MAP_110)[];

/** Saldo neto (en su naturaleza) de las cuentas que cumplen el mapeo. */
function sumMapped(rows: { code: string; type: string; debit: number; credit: number }[], prefixes: string[]) {
  const plus = prefixes.filter((p) => !p.startsWith("-")), minus = prefixes.filter((p) => p.startsWith("-")).map((p) => p.slice(1));
  return rows.filter((r) => plus.some((p) => r.code.startsWith(p)) && !minus.some((p) => r.code.startsWith(p)))
    .reduce((s, r) => s + (r.type === "ASSET" || r.type === "EXPENSE" ? r.debit - r.credit : r.credit - r.debit), 0);
}

export async function draft110(ctx: ExecContext, year: number): Promise<Draft> {
  const end = new Date(Date.UTC(year, 11, 31, 23, 59, 59));
  const start = new Date(Date.UTC(year, 0, 1));
  const [org, cfg, accounts, balanceRows, plRows, withheld] = await Promise.all([
    orgProfile(ctx), formsConfig(ctx),
    ctx.db.account.findMany({ select: { id: true, code: true, type: true } }),
    ctx.db.journalEntryLine.groupBy({ by: ["accountId"], where: { entry: { organizationId: ctx.orgId, status: { in: ["posted", "reversed"] }, date: { lte: end } } }, _sum: { debit: true, credit: true } }),
    // Resultados del año sin el asiento de cierre (si ya se cerró, el cierre deja las clases 4 a 7 en cero)
    ctx.db.journalEntryLine.groupBy({ by: ["accountId"], where: { entry: { organizationId: ctx.orgId, status: { in: ["posted", "reversed"] }, sourceType: { not: "closing" }, date: { gte: start, lte: end } } }, _sum: { debit: true, credit: true } }),
    ctx.db.withholding.groupBy({ by: ["kind"], where: { sourceType: "invoice", date: { gte: start, lt: new Date(Date.UTC(year + 1, 0, 1)) }, ...(await liveWithholdings(ctx)) }, _sum: { amount: true } }),
  ]);
  const acc = new Map(accounts.map((a) => [a.id, a]));
  const toRows = (g: typeof balanceRows) => g.map((r) => ({ code: acc.get(r.accountId)?.code ?? "", type: acc.get(r.accountId)?.type ?? "ASSET", debit: n(r._sum.debit), credit: n(r._sum.credit) }));
  const bal = toRows(balanceRows).filter((r) => /^[12]/.test(r.code));
  const pl = toRows(plRows).filter((r) => /^[4-7]/.test(r.code));
  const map = { ...DEFAULT_MAP_110, ...cfg.map110 };
  const v = (k: string) => sumMapped(/^(cash|investments|receivables|inventories|intangibles|biological|ppe|otherAssets|liabilities)$/.test(k) ? bal : pl, map[k] ?? []);

  const R = round1000;
  const B = (k: Box110Key, value: number, extra: Partial<Box> = {}): Box => ({ key: k, box: BOX_110[k].box, label: BOX_110[k].label, section: BOX_110[k].section, value: R(value), hint: map[k as string] ? `Cuentas ${map[k as string].join(", ") || "(ninguna)"}` : undefined, ...extra });
  const boxes: Box[] = [];
  const assetKeys: Box110Key[] = ["cash", "investments", "receivables", "inventories", "intangibles", "biological", "ppe", "otherAssets"];
  for (const k of assetKeys) boxes.push(B(k, v(k)));
  const grossEquity = boxes.filter((b) => assetKeys.includes(b.key as Box110Key)).reduce((s, b) => s + b.value, 0);
  boxes.push({ ...B("grossEquity", 0, { total: true, hint: undefined }), value: grossEquity });
  boxes.push(B("liabilities", v("liabilities")));
  const liabilities = boxes.at(-1)!.value;
  boxes.push({ ...B("netEquity", 0, { total: true, hint: undefined }), value: Math.max(0, grossEquity - liabilities) });

  const incomeKeys: Box110Key[] = ["ordinaryIncome", "financialIncome", "otherIncome"];
  for (const k of incomeKeys) boxes.push(B(k, v(k)));
  const grossIncome = boxes.filter((b) => incomeKeys.includes(b.key as Box110Key)).reduce((s, b) => s + b.value, 0);
  boxes.push({ ...B("grossIncome", 0, { total: true, hint: undefined }), value: grossIncome });
  // Las devoluciones (4175) son de naturaleza débito dentro de una cuenta de ingreso: el saldo sale negativo
  boxes.push(B("returns", Math.abs(v("returns"))));
  const returns = boxes.at(-1)!.value;
  boxes.push(B("nonTaxable", 0, { manual: true, hint: "Ingresos no constitutivos de renta (arts. 36 a 57-2 E.T.): según la conciliación fiscal" }));
  const netIncome = Math.max(0, grossIncome - returns);
  boxes.push({ ...B("netIncome", 0, { total: true, hint: undefined }), value: netIncome });

  const costKeys: Box110Key[] = ["costs", "adminExpenses", "salesExpenses", "financialExpenses", "otherExpenses"];
  for (const k of costKeys) boxes.push(B(k, v(k)));
  const totalCosts = boxes.filter((b) => costKeys.includes(b.key as Box110Key)).reduce((s, b) => s + b.value, 0);
  boxes.push({ ...B("totalCosts", 0, { total: true, hint: undefined }), value: totalCosts });

  const ordinary = netIncome - totalCosts;
  boxes.push({ ...B("ordinaryProfit", 0, { total: true, hint: undefined }), value: Math.max(0, ordinary) });
  boxes.push({ ...B("loss", 0, { total: true, hint: undefined }), value: Math.max(0, -ordinary) });
  boxes.push(B("compensations", 0, { manual: true, hint: "Compensación de pérdidas fiscales o excesos de renta presuntiva de años anteriores" }));
  boxes.push(B("presumptive", 0, { hint: "Renta presuntiva: 0 % desde 2021 (art. 188 E.T.)" }));
  boxes.push(B("exemptIncome", 0, { manual: true }));
  const taxable = Math.max(0, ordinary);
  boxes.push({ ...B("taxableIncome", 0, { total: true, hint: undefined }), value: taxable });
  const tax = R(taxable * RATE_PJ);
  boxes.push({ ...B("incomeTax", 0, { hint: `Tarifa general ${RATE_PJ * 100} % (art. 240 E.T.)` }), value: tax });
  boxes.push(B("discounts", 0, { manual: true, hint: "Descuentos tributarios (arts. 254 a 260 E.T.)" }));
  boxes.push(B("minimumTax", 0, { manual: true, hint: "Impuesto a adicionar por la tasa mínima de tributación del 15 % (par. 6 art. 240 E.T.): requiere la utilidad contable depurada" }));
  boxes.push({ ...B("netTax", 0, { total: true, hint: undefined }), value: tax });
  boxes.push(B("priorAdvance", 0, { manual: true, hint: "Anticipo liquidado en la declaración del año anterior" }));
  boxes.push(B("nextAdvance", 0, { manual: true, hint: "Anticipo del año siguiente (art. 807 E.T.): depende del impuesto de los dos últimos años" }));
  boxes.push(B("priorBalance", 0, { manual: true }));
  // Créditos: autorretenciones del año (calculadas como en el 350) y retenciones que los clientes le practicaron
  let autoYear = 0;
  for (let m = 0; m < 12; m++) {
    const rate = autoRateFor(cfg, year, m + 1).rate;
    if (rate) autoYear += R(((await monthIncome(ctx, { gte: new Date(Date.UTC(year, m, 1, 5)), lt: new Date(Date.UTC(year, m + 1, 1, 5)) })).total * rate) / 100);
  }
  boxes.push(B("selfWithholdings", autoYear, { hint: autoYear ? "Autorretención especial de renta de los 12 meses (como en los borradores del 350); usa lo realmente declarado" : "Sin tarifa de autorretención configurada" }));
  const custWh = n(withheld.find((w) => w.kind === "RTEFTE")?._sum.amount);
  boxes.push(B("otherWithholdings", custWh, { hint: "Retenciones en la fuente que los clientes le practicaron a la empresa (registradas en las facturas de venta)" }));
  const credits = R(autoYear) + R(custWh);
  boxes.push({ ...B("totalWithholdings", 0, { total: true, hint: undefined }), value: credits });
  const balance = tax - credits;
  boxes.push({ ...B("payable", 0, { total: true, hint: undefined }), value: Math.max(0, balance) });
  boxes.push({ ...B("favor", 0, { total: true, hint: undefined }), value: Math.max(0, -balance) });

  const warnings = [
    "Los valores salen de la contabilidad: ajusta las diferencias fiscales (conciliación fiscal, formato 2516) antes de presentar. Workezt no genera el formato 2516.",
    "Revisa también ganancias ocasionales, renta por recuperación de deducciones, descuentos tributarios, la tasa mínima de tributación y el anticipo: quedan para llenar a mano.",
  ];
  if (!org) warnings.push("Faltan los datos tributarios de la empresa (Impuestos → Empresa).");
  if (org?.personType === "NATURAL") warnings.push("La empresa está registrada como persona natural: su declaración es el formulario 210, no el 110.");
  if (org?.vatRegime === "SIMPLE" || org?.responsibilities.includes("O-47")) warnings.push("La empresa está en el régimen simple: declara en el formulario 260, no en el 110.");
  if (!bal.length && !pl.length) warnings.push("No hay movimientos contables del año: activa Contabilidad o revisa el año.");
  return {
    form: "110", title: "Formulario 110 · Renta y complementario personas jurídicas", period: String(year), periodLabel: `Año gravable ${year}`, obligation: "RENTA",
    boxes, warnings, payable: Math.max(0, balance),
    sources: [
      "Formulario 110 prescrito para el año gravable (dian.gov.co → Formularios): verifica las casillas en el formulario oficial",
      "Art. 240 E.T. (tarifa 35 %): http://www.secretariasenado.gov.co/senado/basedoc/estatuto_tributario_pr009.html",
    ],
  };
}
