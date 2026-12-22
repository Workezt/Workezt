/**
 * Formatos de información exógena del año gravable 2025 (se presentan en 2026): Resolución 000162 de 2023, modificada
 * por la 000188 de 2024 y compilada en la Resolución Única 000227 de 2025; especificaciones técnicas (anexos T3.x
 * publicados en el Diario Oficial 53.254 del 25-sep-2025).
 *  - Resolución 162 de 2023: https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0162_2023.htm
 *  - Anexos de la Res. 227 de 2025 (espejo del Diario Oficial): https://normograma.com/documentospdf/PDF/R_DIAN_0227_2025_ANEXOT3.18.pdf
 *    (T3.18 = 1001 v10, T3.19 = 1003 v7, T3.20 = 1007 v9, T3.22 = 1005 v8 y 1006 v8, T3.23 = 1009 v7, T3.24 = 1008 v7,
 *    T3.45 = 2276 v4)
 * Para el año gravable 2026 cambian versiones (1001 v11 y 1005 v9 por las Res. 000233 y 000237 de 2025; 2276 v5 desde
 * el año gravable 2027 por la Res. 000033 de 2026): `VERSIONS` es por año.
 *
 * Cada formato define el elemento XML de cada registro y sus atributos en el orden del XSD oficial; `cols` es la
 * etiqueta que se ve en pantalla y en el CSV.
 */

export type Field = { attr: string; label: string; kind: "text" | "money" };
export type FormatDef = {
  code: string; title: string; element: string; version: Record<number, number>;
  /** Atributo cuya suma va en <ValorTotal> del encabezado (así lo pide cada anexo técnico) */
  totalAttr: string;
  fields: Field[];
  /** Atributos de valor (para mostrar en pantalla) */
  money: string[];
  concepts?: Record<string, string>;
  note?: string;
};

const T = (attr: string, label: string): Field => ({ attr, label, kind: "text" });
const M = (attr: string, label: string): Field => ({ attr, label, kind: "money" });
const PERSON = [T("tdoc", "Tipo de documento"), T("nid", "Número de identificación")];
const NAMES = [T("apl1", "Primer apellido"), T("apl2", "Segundo apellido"), T("nom1", "Primer nombre"), T("nom2", "Otros nombres"), T("raz", "Razón social")];
const PLACE = [T("dir", "Dirección"), T("dpto", "Código departamento"), T("mun", "Código municipio"), T("pais", "País de residencia o domicilio")];

export const FORMATS: Record<string, FormatDef> = {
  "1001": {
    code: "1001", title: "Pagos o abonos en cuenta y retenciones practicadas", element: "pagos", version: { 2025: 10, 2026: 11 }, totalAttr: "cpt",
    fields: [T("cpt", "Concepto"), ...PERSON, ...NAMES, ...PLACE,
      M("pago", "Pago o abono en cuenta deducible"), M("pnded", "Pago o abono en cuenta no deducible"), M("ided", "IVA mayor valor del costo o gasto deducible"),
      M("inded", "IVA mayor valor del costo o gasto no deducible"), M("retp", "Retención en la fuente practicada en renta"), M("reta", "Retención en la fuente asumida en renta"),
      M("comun", "Retención en la fuente practicada IVA a responsables del IVA"), M("ndom", "Retención en la fuente practicada IVA a no residentes o no domiciliados")],
    money: ["pago", "pnded", "ided", "inded", "retp", "reta", "comun", "ndom"],
    concepts: { "5002": "Honorarios", "5003": "Comisiones", "5004": "Servicios", "5005": "Arrendamientos", "5006": "Intereses y rendimientos financieros causados", "5007": "Compra de activos movibles", "5008": "Compra de activos fijos", "5015": "Impuestos deducibles", "5016": "Demás costos y deducciones" },
    note: "Los pagos laborales no van aquí: se reportan en el formato 2276. Los aportes a seguridad social y parafiscales (5010, 5011, 5012) no se generan: agrégalos por fondo desde la planilla PILA.",
  },
  "1003": {
    code: "1003", title: "Retenciones en la fuente que le practicaron", element: "rets", version: { 2025: 7, 2026: 7 }, totalAttr: "ret",
    fields: [T("cpt", "Concepto"), ...PERSON, T("dv", "DV"), ...NAMES, T("dir", "Dirección"), T("dpto", "Código departamento"), T("mcpo", "Código municipio"),
      M("valor", "Valor acumulado del pago o abono sujeto a retención"), M("ret", "Retención que le practicaron")],
    money: ["valor", "ret"],
    concepts: { "1301": "Retención por salarios", "1302": "Retención por ventas", "1303": "Retención por servicios", "1304": "Retención por honorarios", "1305": "Retención por comisiones", "1306": "Retención por intereses y rendimientos financieros", "1307": "Retención por arrendamientos", "1308": "Retención por otros conceptos", "1309": "Retención en la fuente de IVA" },
  },
  "1005": {
    code: "1005", title: "Impuesto a las ventas por pagar (descontable)", element: "impventas", version: { 2025: 8, 2026: 9 }, totalAttr: "tdoc",
    fields: [...PERSON, T("dv", "DV"), ...NAMES, M("vimp", "Impuesto descontable"), M("ivade", "IVA resultante por devoluciones en ventas anuladas, rescindidas o resueltas")],
    money: ["vimp", "ivade"],
  },
  "1006": {
    code: "1006", title: "Impuesto a las ventas por pagar (generado) e impuesto al consumo", element: "impoventas", version: { 2025: 8, 2026: 8 }, totalAttr: "tdoc",
    fields: [...PERSON, T("dv", "DV"), ...NAMES, M("imp", "Impuesto generado"), M("iva", "IVA recuperado en devoluciones en compras anuladas, rescindidas o resueltas"), M("icon", "Impuesto al consumo")],
    money: ["imp", "iva", "icon"],
  },
  "1007": {
    code: "1007", title: "Ingresos recibidos", element: "ingresos", version: { 2025: 9, 2026: 9 }, totalAttr: "cpt",
    fields: [T("cpt", "Concepto"), ...PERSON, ...NAMES, T("pais", "País de residencia o domicilio"), M("ibru", "Ingresos brutos recibidos"), M("dred", "Devoluciones, rebajas y descuentos")],
    money: ["ibru", "dred"],
    concepts: { "4001": "Ingresos brutos de actividades ordinarias", "4002": "Otros ingresos brutos", "4003": "Ingresos por intereses y rendimientos financieros" },
  },
  "1008": {
    code: "1008", title: "Saldo de cuentas por cobrar al 31 de diciembre", element: "saldoscc", version: { 2025: 7, 2026: 7 }, totalAttr: "sal",
    fields: [T("cpt", "Concepto"), ...PERSON, T("dv", "DV"), ...NAMES, ...PLACE, M("sal", "Saldo cuentas por cobrar al 31-12")],
    money: ["sal"], concepts: { "1315": "Clientes", "1316": "Accionistas, socios, comuneros, cooperados o compañías vinculadas", "1317": "Otras cuentas por cobrar" },
  },
  "1009": {
    code: "1009", title: "Saldo de cuentas por pagar al 31 de diciembre", element: "saldoscp", version: { 2025: 7, 2026: 7 }, totalAttr: "sal",
    fields: [T("cpt", "Concepto"), ...PERSON, T("dv", "DV"), ...NAMES, ...PLACE, M("sal", "Saldo cuentas por pagar al 31-12")],
    money: ["sal"], concepts: { "2201": "Proveedores", "2206": "Otros pasivos" },
  },
  "2276": {
    code: "2276", title: "Información de rentas de trabajo y pensiones", element: "rentra", version: { 2025: 4, 2026: 4, 2027: 5 }, totalAttr: "tdocb",
    fields: [T("entinfo", "Entidad informante"), T("tdocb", "Tipo de documento del beneficiario"), T("nitb", "Número de identificación del beneficiario"),
      T("pap", "Primer apellido"), T("sap", "Segundo apellido"), T("pno", "Primer nombre"), T("ono", "Otros nombres"), T("dir", "Dirección"), T("dpto", "Código departamento"), T("mun", "Código municipio"), T("pais", "País"),
      M("pasa", "Pagos por salarios"), M("paec", "Pagos por emolumentos eclesiásticos"), M("pabop", "Pagos con bonos, cheques, tarjetas, vales"), M("vaex", "Exceso de pagos por alimentación > 41 UVT"),
      M("paho", "Pagos por honorarios"), M("pase", "Pagos por servicios"), M("paco", "Pagos por comisiones"), M("papre", "Pagos por prestaciones sociales"), M("pavia", "Pagos por viáticos"),
      M("paga", "Pagos por gastos de representación"), M("patra", "Compensaciones trabajo asociado cooperativo"), M("vapo", "Apoyos económicos para educación"), M("potro", "Otros pagos"),
      M("cein", "Cesantías e intereses efectivamente pagados"), M("ceco", "Cesantías consignadas al fondo"), M("auce", "Auxilio de cesantías régimen tradicional"), M("peju", "Pensiones de jubilación, vejez o invalidez"),
      M("tingbtp", "Total ingresos brutos por rentas de trabajo y pensión"), M("apos", "Aportes obligatorios a salud"), M("apof", "Aportes obligatorios a pensiones y solidaridad"),
      M("aprais", "Aportes voluntarios RAIS"), M("apov", "Aportes voluntarios a fondos de pensiones voluntarias"), M("apafc", "Aportes a cuentas AFC"), M("apavc", "Aportes a cuentas AVC"),
      M("vare", "Retenciones en la fuente por rentas de trabajo o pensiones"), M("ivav", "IVA mayor valor del costo o gasto"), M("rfiva", "Retención de IVA"), M("pagahuvt", "Pagos por alimentación hasta 41 UVT"),
      M("vilap", "Ingreso laboral promedio de los últimos seis meses"), T("tdocde", "Tipo de documento del dependiente"), T("nitde", "Número de identificación del dependiente")],
    money: ["pasa", "papre", "potro", "cein", "tingbtp", "apos", "apof", "apov", "apafc", "vare"],
    note: "Entidad informante = 1 «informante general» (el empleador; verificar con la tabla de la resolución). El ingreso laboral promedio de los últimos seis meses solo se diligencia para quien se retiró: Workezt lo deja en 0.",
  },
};

export const FORMAT_CODES = Object.keys(FORMATS);

/** Versión del formato para el año gravable; solo la del año gravable 2025 se verificó contra los anexos técnicos. */
export function versionFor(code: string, year: number) {
  const v = FORMATS[code].version;
  const years = Object.keys(v).map(Number).sort((a, b) => a - b);
  const use = years.filter((y) => y <= year).at(-1) ?? years[0];
  return { version: v[use], verified: year === 2025 };
}
