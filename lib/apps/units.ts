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
  { code: "SERV", name: "Servicio", dian: "E48", group: "Tiempo y servicio", decimals: true, aliases: ["SERVICIO", "SV"] },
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

/**
 * Equivalencias entre unidades de una misma magnitud: cuánto vale cada una en la unidad base de su grupo
 * (gramo, mililitro, milímetro, minuto, unidad). Libra y galón son los del código DIAN (453,592 g y 3,785 L).
 */
const SCALES: Record<string, number>[] = [
  { G: 1, OZ: 28.349523125, LB: 453.59237, KG: 1000, TON: 1_000_000 },
  { ML: 1, L: 1000, GAL: 3785.411784, M3: 1_000_000 },
  { MM: 1, CM: 10, M: 1000, KM: 1_000_000 },
  { MIN: 1, H: 60 },
  { UND: 1, PAR: 2, DOC: 12, CIENTO: 100, MILLAR: 1000 },
];
const scaleOf = (code: string) => SCALES.find((s) => Object.hasOwn(s, code));

/** Cuántas unidades `to` hay en `qty` unidades `from` (1 M → 100 CM), o null si no son de la misma magnitud. */
export function convertUnits(qty: number, from: string | null | undefined, to: string | null | undefined): number | null {
  const a = findUnit(from)?.code, b = findUnit(to)?.code;
  if (!a || !b) return null;
  if (a === b) return qty;
  const s = scaleOf(a);
  return s && Object.hasOwn(s, b) ? (qty * s[a]) / s[b] : null;
}

/** Unidades en que se puede expresar una medida (ella misma y las de su magnitud, de mayor a menor). */
export function relatedUnits(code: string | null | undefined): Unit[] {
  const u = findUnit(code);
  if (!u) return [];
  const s = scaleOf(u.code);
  return s ? UNITS.filter((x) => Object.hasOwn(s, x.code)).sort((x, y) => s[y.code] - s[x.code]) : [u];
}

/**
 * Cuántas unidades de inventario son `qty` en la unidad `in`: directo (metros ↔ centímetros) o por el contenido
 * (un rollo de 100 M: 250 CM son 0,025 rollos). Null si no hay cómo convertir.
 */
export function toStockUnits(p: { unit: string; contentQty?: number | null; contentUnit?: string | null }, qty: number, inUnit: string): number | null {
  const direct = convertUnits(qty, inUnit, p.unit);
  if (direct !== null) return direct;
  if (!p.contentQty || p.contentQty <= 0) return null;
  const c = convertUnits(qty, inUnit, p.contentUnit);
  return c === null ? null : c / p.contentQty;
}

/** Empaque de compra: «Rollo» que trae 100 unidades de inventario. */
export type Pack = { name: string; factor: number };
export const packOf = (p: { purchaseUnit?: string | null; purchaseFactor?: unknown }): Pack | null =>
  p.purchaseUnit && Number(p.purchaseFactor) > 0 ? { name: p.purchaseUnit, factor: Number(p.purchaseFactor) } : null;

/** Cantidad y precio que se guardan (en la unidad del producto) para `count` empaques a `price` cada uno. El precio va al centavo, como en la orden. */
export const fromPacks = (pack: Pack, count: number, price: number) => ({ quantity: Math.round(count * pack.factor * 1000) / 1000, unitPrice: Math.round((price / pack.factor) * 100) / 100 });

/** «2 Rollo × 100 M» cuando la cantidad son empaques completos; si no, null. */
export function packText(quantity: number, unit: string, pack: Pack | null): string | null {
  const count = pack ? Math.round((quantity / pack.factor) * 1000) / 1000 : 0;
  return pack && count > 0 && Number.isInteger(count) ? `${count.toLocaleString("es-CO")} ${pack.name} × ${pack.factor.toLocaleString("es-CO")} ${unit}` : null;
}
