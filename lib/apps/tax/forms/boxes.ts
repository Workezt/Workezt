/**
 * Casillas de los formularios oficiales, verificadas contra los PDF de la DIAN (año 2026; los de 2025 traen la misma
 * numeración):
 *  - 350: https://www.dian.gov.co/atencionciudadano/formulariosinstructivos/Formularios/2026/Formulario_350_2026.pdf
 *    (prescrito por la Resolución 000031 de 2024, DO 52.685)
 *  - 300: https://www.dian.gov.co/atencionciudadano/formulariosinstructivos/Formularios/2026/Formulario_300_2026.pdf
 *  - 110: https://www.dian.gov.co/atencionciudadano/formulariosinstructivos/Formularios/2026/Formulario_110_2026.pdf
 *    (Resolución 000022 de 2023, compilada en la Resolución Única 000227 de 2025)
 *  - 220: https://www.dian.gov.co/atencionciudadano/formulariosinstructivos/Formularios/2026/Formulario_220_2026.pdf
 * Si la DIAN prescribe una versión nueva, revisa estos números: un renglón con `box: ""` se muestra como
 * «verificar con el formulario oficial».
 */

type Def = { box: string; label: string; section: string };
const d = (box: string, label: string, section: string): Def => ({ box, label, section });

const S350 = { base: "Base sujeta a retención", wh: "Retenciones a título de renta", auto: "Autorretenciones", iva: "Retenciones de IVA y timbre", tot: "Totales" };
export const BOX_350 = {
  laborBase: d("77", "Rentas de trabajo (personas naturales): pagos laborales del mes", S350.base),
  honorariosBasePJ: d("29", "Honorarios · personas jurídicas", S350.base), honorariosBasePN: d("79", "Honorarios · personas naturales", S350.base),
  comisionesBasePJ: d("30", "Comisiones · personas jurídicas", S350.base), comisionesBasePN: d("80", "Comisiones · personas naturales", S350.base),
  serviciosBasePJ: d("31", "Servicios · personas jurídicas", S350.base), serviciosBasePN: d("81", "Servicios · personas naturales", S350.base),
  arrendamientosBasePJ: d("33", "Arrendamientos (muebles e inmuebles) · personas jurídicas", S350.base), arrendamientosBasePN: d("83", "Arrendamientos · personas naturales", S350.base),
  comprasBasePJ: d("36", "Compras · personas jurídicas", S350.base), comprasBasePN: d("86", "Compras · personas naturales", S350.base),
  otrosBasePJ: d("41", "Otros pagos sujetos a retención · personas jurídicas", S350.base), otrosBasePN: d("92", "Otros pagos sujetos a retención · personas naturales", S350.base),
  laborWh: d("93", "Rentas de trabajo (retención por salarios)", S350.wh),
  honorariosWhPJ: d("42", "Honorarios · personas jurídicas", S350.wh), honorariosWhPN: d("95", "Honorarios · personas naturales", S350.wh),
  comisionesWhPJ: d("43", "Comisiones · personas jurídicas", S350.wh), comisionesWhPN: d("96", "Comisiones · personas naturales", S350.wh),
  serviciosWhPJ: d("44", "Servicios · personas jurídicas", S350.wh), serviciosWhPN: d("97", "Servicios · personas naturales", S350.wh),
  arrendamientosWhPJ: d("46", "Arrendamientos · personas jurídicas", S350.wh), arrendamientosWhPN: d("99", "Arrendamientos · personas naturales", S350.wh),
  comprasWhPJ: d("49", "Compras · personas jurídicas", S350.wh), comprasWhPN: d("102", "Compras · personas naturales", S350.wh),
  otrosWhPJ: d("54", "Otros pagos · personas jurídicas", S350.wh), otrosWhPN: d("108", "Otros pagos · personas naturales", S350.wh),
  autoBase: d("59", "Base: contribuyentes exonerados de aportes (art. 114-1 E.T.) — autorretención especial", S350.auto),
  auto: d("68", "Autorretención especial: contribuyentes exonerados de aportes (art. 114-1 E.T.)", S350.auto),
  rentaTotal: d("130", "Total retenciones renta y complementario", S350.tot),
  reteIva: d("131", "Retenciones de IVA a responsables del impuesto", S350.iva),
  timbre: d("135", "Retención del impuesto de timbre nacional", S350.iva),
  total: d("136", "Total retenciones (130 + 134 + 135)", S350.tot),
  sanctions: d("137", "Sanciones", S350.tot),
  payable: d("138", "Total retenciones más sanciones", S350.tot),
} as const;
export type Box350Key = keyof typeof BOX_350;

const S300 = { inc: "Ingresos", buy: "Compras", gen: "Impuesto generado", ded: "Impuesto descontable", bal: "Liquidación privada" };
export const BOX_300 = {
  g5: d("27", "Por operaciones gravadas al 5 %", S300.inc),
  g19: d("28", "Por operaciones gravadas a la tarifa general", S300.inc),
  gOther: d("", "Operaciones a otra tarifa (revisar)", S300.inc),
  exempt: d("35", "Por operaciones exentas", S300.inc),
  excluded: d("39", "Por operaciones excluidas", S300.inc),
  grossIncome: d("41", "Total ingresos brutos", S300.inc),
  returns: d("42", "Devoluciones en ventas anuladas, rescindidas o resueltas", S300.inc),
  netIncome: d("43", "Total ingresos netos recibidos durante el período (41 − 42)", S300.inc),
  buyGoods5: d("50", "Compras nacionales de bienes gravados a la tarifa del 5 %", S300.buy),
  buyGoods19: d("51", "Compras nacionales de bienes gravados a la tarifa general", S300.buy),
  buySvc5: d("52", "Compras nacionales de servicios gravados a la tarifa del 5 %", S300.buy),
  buySvc19: d("53", "Compras nacionales de servicios gravados a la tarifa general", S300.buy),
  buyOther: d("54", "Compras de bienes y servicios excluidos, exentos y no gravados", S300.buy),
  buyGross: d("55", "Total compras e importaciones brutas", S300.buy),
  buyReturns: d("56", "Devoluciones en compras anuladas, rescindidas o resueltas", S300.buy),
  buyNet: d("57", "Total compras netas realizadas durante el período (55 − 56)", S300.buy),
  iva5: d("58", "IVA generado a la tarifa del 5 %", S300.gen),
  iva19: d("59", "IVA generado a la tarifa general", S300.gen),
  ivaOther: d("", "IVA generado a otra tarifa (revisar)", S300.gen),
  ivaBuyReturns: d("66", "IVA recuperado en devoluciones en compras anuladas, rescindidas o resueltas", S300.gen),
  generated: d("67", "Total impuesto generado (58 a 66)", S300.gen),
  imports: d("", "IVA descontable por importaciones (casillas 68 a 70)", S300.ded),
  dedGoods5: d("71", "Por compras de bienes gravados a la tarifa del 5 %", S300.ded),
  dedGoods19: d("72", "Por compras de bienes gravados a la tarifa general", S300.ded),
  dedSvc5: d("74", "Por servicios gravados a la tarifa del 5 %", S300.ded),
  dedSvc19: d("75", "Por servicios gravados a la tarifa general", S300.ded),
  deductibleTotal: d("77", "Total impuesto pagado o facturado (68 a 76)", S300.ded),
  ivaReturns: d("79", "IVA resultante por devoluciones en ventas anuladas, rescindidas o resueltas", S300.ded),
  deductibleNet: d("81", "Total impuestos descontables (77 a 79 − 80)", S300.ded),
  periodPayable: d("82", "Saldo a pagar por el período fiscal (67 − 81)", S300.bal),
  periodFavor: d("83", "Saldo a favor del período fiscal (81 − 67)", S300.bal),
  priorBalance: d("84", "Saldo a favor del período fiscal anterior", S300.bal),
  withheld: d("85", "Retenciones por IVA que le practicaron", S300.bal),
  sanctions: d("87", "Sanciones", S300.bal),
  payable: d("88", "Total saldo a pagar (82 − 84 − 85 + 87)", S300.bal),
  favor: d("89", "Total saldo a favor (83 + 84 + 85 − 87)", S300.bal),
} as const;
export type Box300Key = keyof typeof BOX_300;

const S110 = { eq: "Patrimonio", inc: "Ingresos", cost: "Costos y deducciones", rent: "Renta", liq: "Liquidación privada" };
export const BOX_110 = {
  cash: d("36", "Efectivo y equivalentes al efectivo", S110.eq),
  investments: d("37", "Inversiones e instrumentos financieros derivados", S110.eq),
  receivables: d("38", "Cuentas, documentos y arrendamientos financieros por cobrar", S110.eq),
  inventories: d("39", "Inventarios", S110.eq),
  intangibles: d("40", "Activos intangibles", S110.eq),
  biological: d("41", "Activos biológicos", S110.eq),
  ppe: d("42", "Propiedades, planta y equipo, propiedades de inversión y ANCMV", S110.eq),
  otherAssets: d("43", "Otros activos", S110.eq),
  grossEquity: d("44", "Total patrimonio bruto", S110.eq),
  liabilities: d("45", "Pasivos", S110.eq),
  netEquity: d("46", "Total patrimonio líquido", S110.eq),
  ordinaryIncome: d("47", "Ingresos brutos de actividades ordinarias", S110.inc),
  financialIncome: d("48", "Ingresos financieros", S110.inc),
  otherIncome: d("57", "Otros ingresos", S110.inc),
  grossIncome: d("58", "Total ingresos brutos", S110.inc),
  returns: d("59", "Devoluciones, rebajas y descuentos en ventas", S110.inc),
  nonTaxable: d("60", "Ingresos no constitutivos de renta ni ganancia ocasional", S110.inc),
  netIncome: d("61", "Total ingresos netos", S110.inc),
  costs: d("62", "Costos", S110.cost),
  adminExpenses: d("63", "Gastos de administración", S110.cost),
  salesExpenses: d("64", "Gastos de distribución y ventas", S110.cost),
  financialExpenses: d("65", "Gastos financieros", S110.cost),
  otherExpenses: d("66", "Otros gastos y deducciones", S110.cost),
  totalCosts: d("67", "Total costos y gastos deducibles", S110.cost),
  ordinaryProfit: d("72", "Renta líquida ordinaria del ejercicio", S110.rent),
  loss: d("73", "Pérdida líquida del ejercicio", S110.rent),
  compensations: d("74", "Compensaciones", S110.rent),
  presumptive: d("76", "Renta presuntiva", S110.rent),
  exemptIncome: d("77", "Renta exenta", S110.rent),
  taxableIncome: d("79", "Renta líquida gravable", S110.rent),
  incomeTax: d("84", "Impuesto sobre la renta líquida gravable", S110.liq),
  discounts: d("93", "Descuentos tributarios", S110.liq),
  minimumTax: d("95", "Impuesto a adicionar (IA) — tasa mínima de tributación", S110.liq),
  netTax: d("96", "Impuesto neto de renta (con impuesto a adicionar)", S110.liq),
  priorAdvance: d("103", "Anticipo renta liquidado año gravable anterior", S110.liq),
  priorBalance: d("104", "Saldo a favor año gravable anterior sin solicitud de devolución o compensación", S110.liq),
  selfWithholdings: d("105", "Autorretenciones", S110.liq),
  otherWithholdings: d("106", "Otras retenciones", S110.liq),
  totalWithholdings: d("107", "Total retenciones año gravable", S110.liq),
  nextAdvance: d("108", "Anticipo renta para el año gravable siguiente", S110.liq),
  payable: d("111", "Saldo a pagar por impuesto", S110.liq),
  favor: d("114", "Total saldo a favor", S110.liq),
} as const;
export type Box110Key = keyof typeof BOX_110;

/** Formulario 220: casillas de ingresos, aportes y retención (las del trabajador, 61 a 82, las llena la persona). */
export const BOX_220 = {
  salaries: d("36", "Pagos por salarios", "Concepto de los ingresos"),
  benefits: d("42", "Pagos por prestaciones sociales", "Concepto de los ingresos"),
  otherPayments: d("46", "Otros pagos", "Concepto de los ingresos"),
  severance: d("47", "Cesantías e intereses de cesantías efectivamente pagadas en el periodo", "Concepto de los ingresos"),
  gross: d("52", "Total de ingresos brutos (suma 36 a 51)", "Concepto de los ingresos"),
  health: d("53", "Aportes obligatorios por salud a cargo del trabajador", "Concepto de los aportes"),
  pension: d("54", "Aportes obligatorios a fondos de pensiones y solidaridad pensional a cargo del trabajador", "Concepto de los aportes"),
  voluntary: d("56", "Aportes voluntarios a fondos de pensiones", "Concepto de los aportes"),
  afc: d("57", "Aportes a cuentas AFC", "Concepto de los aportes"),
  withholding: d("60", "Valor de la retención en la fuente por ingresos laborales y de pensiones", "Concepto de los aportes"),
} as const;
