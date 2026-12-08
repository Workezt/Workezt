/**
 * Unidades de medida de los productos. `code` es lo que se guarda en Product.unit y se muestra en documentos
 * («5 KG»); `dian` es el código UN/ECE Rec. 20 que exige la factura electrónica (Anexo técnico DIAN).
 * `decimals`: si se maneja en fracciones (1,250 kg) o solo en cantidades enteras (3 cajas).
 */
export type Unit = { code: string; name: string; dian: string; group: UnitGroup; decimals: boolean; aliases?: string[] };
export type UnitGroup = "Unidad y empaque" | "Peso" | "Volumen" | "Longitud y área" | "Tiempo y servicio";

export const UNIT_GROUPS: UnitGroup[] = ["Unidad y empaque", "Peso", "Volumen", "Longitud y área", "Tiempo y servicio"];

export const UNITS: Unit[] = [
  { code: "UND", name: "Unidad", dian: "94", group: "Unidad y empaque", decimals: false, aliases: ["UN", "UNIDAD", "UNIDADES", "U", "EA", "PZA", "PIEZA"] },
  { code: "PAR", name: "Par", dian: "PR", group: "Unidad y empaque", decimals: false, aliases: ["PARES"] },
  { code: "DOC", name: "Docena", dian: "DZN", group: "Unidad y empaque", decimals: false, aliases: ["DOCENA", "DZ"] },
  { code: "CIENTO", name: "Ciento", dian: "CEN", group: "Unidad y empaque", decimals: false },
  { code: "MILLAR", name: "Millar", dian: "MIL", group: "Unidad y empaque", decimals: false, aliases: ["MIL"] },
  { code: "CAJA", name: "Caja", dian: "BX", group: "Unidad y empaque", decimals: false, aliases: ["CJ", "CAJAS"] },
  { code: "PAQ", name: "Paquete", dian: "PK", group: "Unidad y empaque", decimals: false, aliases: ["PAQUETE", "PQ"] },
  { code: "BOLSA", name: "Bolsa", dian: "BG", group: "Unidad y empaque", decimals: false },
  { code: "BULTO", name: "Bulto / saco", dian: "SA", group: "Unidad y empaque", decimals: false, aliases: ["SACO"] },
  { code: "BOT", name: "Botella", dian: "BO", group: "Unidad y empaque", decimals: false, aliases: ["BOTELLA"] },
  { code: "LATA", name: "Lata", dian: "CA", group: "Unidad y empaque", decimals: false },
  { code: "ROLLO", name: "Rollo", dian: "RO", group: "Unidad y empaque", decimals: false, aliases: ["ROL"] },
  { code: "HOJA", name: "Hoja / pliego", dian: "ST", group: "Unidad y empaque", decimals: false, aliases: ["PLIEGO"] },
  { code: "JUEGO", name: "Juego", dian: "SET", group: "Unidad y empaque", decimals: false, aliases: ["SET", "JGO"] },
  { code: "KIT", name: "Kit", dian: "KT", group: "Unidad y empaque", decimals: false },
  { code: "G", name: "Gramo", dian: "GRM", group: "Peso", decimals: true, aliases: ["GR", "GRS", "GRAMO", "GRAMOS"] },
  { code: "KG", name: "Kilogramo", dian: "KGM", group: "Peso", decimals: true, aliases: ["KILO", "KILOS", "KGS"] },
  { code: "LB", name: "Libra", dian: "LBR", group: "Peso", decimals: true, aliases: ["LIBRA", "LIBRAS", "LBS"] },
  { code: "OZ", name: "Onza", dian: "ONZ", group: "Peso", decimals: true, aliases: ["ONZA"] },
  { code: "TON", name: "Tonelada", dian: "TNE", group: "Peso", decimals: true, aliases: ["T", "TONELADA"] },
  { code: "ML", name: "Mililitro", dian: "MLT", group: "Volumen", decimals: true, aliases: ["CC", "MILILITRO"] },
  { code: "L", name: "Litro", dian: "LTR", group: "Volumen", decimals: true, aliases: ["LT", "LTS", "LITRO", "LITROS"] },
  { code: "GAL", name: "Galón", dian: "GLL", group: "Volumen", decimals: true, aliases: ["GALON"] },
  { code: "M3", name: "Metro cúbico", dian: "MTQ", group: "Volumen", decimals: true },
  { code: "MM", name: "Milímetro", dian: "MMT", group: "Longitud y área", decimals: true },
  { code: "CM", name: "Centímetro", dian: "CMT", group: "Longitud y área", decimals: true },
  { code: "M", name: "Metro", dian: "MTR", group: "Longitud y área", decimals: true, aliases: ["MT", "MTS", "METRO", "METROS", "ML LINEAL"] },
  { code: "KM", name: "Kilómetro", dian: "KMT", group: "Longitud y área", decimals: true },
  { code: "M2", name: "Metro cuadrado", dian: "MTK", group: "Longitud y área", decimals: true },
  { code: "MIN", name: "Minuto", dian: "MIN", group: "Tiempo y servicio", decimals: true },
  { code: "H", name: "Hora", dian: "HUR", group: "Tiempo y servicio", decimals: true, aliases: ["HR", "HRS", "HORA", "HORAS"] },
  { code: "DIA", name: "Día", dian: "DAY", group: "Tiempo y servicio", decimals: true, aliases: ["DIAS"] },
  { code: "MES", name: "Mes", dian: "MON", group: "Tiempo y servicio", decimals: true, aliases: ["MESES"] },
  { code: "SERV", name: "Servicio", dian: "E48", group: "Tiempo y servicio", decimals: false, aliases: ["SERVICIO", "SV"] },
];

const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toUpperCase().replace(/\.$/, "");
const BY_KEY = new Map<string, Unit>();
for (const u of UNITS) for (const k of [u.code, u.name, ...(u.aliases ?? [])]) BY_KEY.set(plain(k), u);

/** La unidad del catálogo que corresponde a lo escrito («und», «Kilos», «KG»…), o null si no se reconoce. */
export function findUnit(raw: string | null | undefined): Unit | null {
  return raw ? BY_KEY.get(plain(raw)) ?? null : null;
}

/** Código DIAN de la unidad; lo no reconocido se factura como «94» (unidad). */
export const dianUnitCode = (raw: string | null | undefined) => findUnit(raw)?.dian ?? "94";

/** ¿Admite cantidades con decimales? Lo no reconocido sí (no se bloquea a nadie por una unidad antigua). */
export const unitAllowsDecimals = (raw: string | null | undefined) => findUnit(raw)?.decimals ?? true;
