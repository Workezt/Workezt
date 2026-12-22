import { csvSafe } from "@/lib/ui/csv";
import { FORMATS, versionFor } from "./formats";
import { recordAttrs, type ExoRecord } from "./build";

/**
 * Archivo XML para el prevalidador / el servicio de carga de la DIAN, según el anexo técnico de cada formato:
 * raíz <mas> con el encabezado <Cab> (Ano, CodCpt, Formato, Version, NumEnvio, FecEnvio, FecInicial, FecFinal,
 * ValorTotal, CantReg) y un elemento por registro con los atributos del XSD. Codificación ISO-8859-1, máximo 5.000
 * registros por archivo, valores enteros positivos sin puntos ni comas. Nombre: Dmuisca_ccmmmmmvvaaaacccccccc.xml
 * (cc 01 inserción / 02 reemplazo; mmmmm formato; vv versión; aaaa año de envío; cccccccc consecutivo del año).
 * Fuente: anexos T3.x de la Res. DIAN 000227 de 2025 (Diario Oficial 53.254).
 */

export const MAX_RECORDS = 5000;

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\r\n\t]+/g, " ").trim();
const pad = (v: number | string, len: number) => String(v).padStart(len, "0");

/** Texto en mayúsculas sin caracteres fuera de ISO-8859-1 (el prevalidador los rechaza). */
const latin = (v: string) => v.replace(/[^\u0000-\u00ff]/g, "");

export function exoFileName(code: string, year: number, d: { sendYear: number; consecutive: number; replace?: boolean }) {
  const { version } = versionFor(code, year);
  return `Dmuisca_${d.replace ? "02" : "01"}${pad(code, 5)}${pad(version, 2)}${d.sendYear}${pad(d.consecutive, 8)}.xml`;
}

/** XML de un formato (una parte de hasta 5.000 registros). */
export function exoXml(code: string, year: number, rows: ExoRecord[], d: { consecutive: number; now?: Date; replace?: boolean; part?: number }) {
  const def = FORMATS[code];
  const part = Math.max(1, d.part ?? 1);
  const slice = rows.slice((part - 1) * MAX_RECORDS, part * MAX_RECORDS);
  const attrs = slice.map((r) => recordAttrs(code, r));
  const total = attrs.reduce((s, a) => s + (Number(a[def.totalAttr]) || 0), 0);
  const now = (d.now ?? new Date()).toLocaleString("sv-SE", { timeZone: "America/Bogota" }).replace(" ", "T");
  const { version } = versionFor(code, year);
  const head = [
    `<?xml version="1.0" encoding="ISO-8859-1"?>`,
    `<mas xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`,
    `<Cab><Ano>${now.slice(0, 4)}</Ano><CodCpt>${d.replace ? 2 : 1}</CodCpt><Formato>${Number(code)}</Formato><Version>${version}</Version><NumEnvio>${d.consecutive}</NumEnvio>`
      + `<FecEnvio>${now}</FecEnvio><FecInicial>${year}-01-01</FecInicial><FecFinal>${year}-12-31</FecFinal><ValorTotal>${total}</ValorTotal><CantReg>${attrs.length}</CantReg></Cab>`,
  ];
  const body = attrs.map((a) => `<${def.element} ${def.fields.filter((f) => a[f.attr] !== "").map((f) => `${f.attr}="${esc(latin(a[f.attr]))}"`).join(" ")}/>`);
  return [...head, ...body, "</mas>", ""].join("\r\n");
}

/** CSV del formato (punto y coma, para revisar en Excel o cargar en el prevalidador). */
export function exoCsvFormat(code: string, rows: ExoRecord[]) {
  const def = FORMATS[code];
  const cell = (v: unknown) => { const s = csvSafe(v); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [def.fields.map((f) => f.label), ...rows.map((r) => { const a = recordAttrs(code, r); return def.fields.map((f) => a[f.attr]); })].map((l) => l.map(cell).join(";")).join("\r\n");
}
