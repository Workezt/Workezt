/**
 * Fechas del SG-SST en hora de Colombia (UTC−5, sin horario de verano), sin importar la zona del servidor.
 * Los formularios mandan días («AAAA-MM-DD») u horas locales («AAAA-MM-DDTHH:mm»): se guardan como el instante
 * real en Colombia (los días, a mediodía) y se muestran, agrupan por mes y comparan con «hoy» en esa misma zona.
 */

export const TZ = "America/Bogota";
const OFFSET = "-05:00";
export const DAY = 86_400_000;

/** Día civil en Colombia (AAAA-MM-DD) de un instante; sin argumento, hoy. */
export const coDay = (d: Date = new Date()) => d.toLocaleDateString("en-CA", { timeZone: TZ });
export const coYear = (d: Date = new Date()) => Number(coDay(d).slice(0, 4));
/** Mes en Colombia, 0 = enero */
export const coMonth = (d: Date = new Date()) => Number(coDay(d).slice(5, 7)) - 1;
/** Primer instante (medianoche en Colombia) de un día AAAA-MM-DD */
export const coStart = (ymd: string) => new Date(`${ymd}T00:00:00${OFFSET}`);
/** Primer instante de un mes en Colombia (m puede pasarse de 11: se corre al año siguiente) */
export const coMonthStart = (y: number, m: number) => new Date(Date.UTC(y, m, 1, 5));
/**
 * Día civil de una fecha de Talento humano u otra columna: medianoche UTC exacta es un día elegido en un
 * calendario (se lee tal cual); cualquier otra hora es un instante y se lee en Colombia.
 */
export const civilDay = (d: Date) => (d.getTime() % DAY === 0 ? d.toISOString().slice(0, 10) : coDay(d));

/** Fecha de un formulario como instante en Colombia: los días quedan a mediodía para no cambiar de día. */
export function parseCo(v: unknown): Date | null {
  if (typeof v !== "string" || !v) return null;
  const s = /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T12:00:00${OFFSET}`
    : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v) ? `${v}${v.length === 16 ? ":00" : ""}${OFFSET}`
    : v;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Presentación en hora de Colombia */
export const coDate = (d: Date | string | null | undefined) => {
  const v = typeof d === "string" ? parseCo(d) : d;
  return v ? v.toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric", timeZone: TZ }) : "—";
};
export const coDateTime = (d: Date | string | null | undefined) => {
  const v = typeof d === "string" ? parseCo(d) : d;
  return v ? v.toLocaleString("es-CO", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: TZ }) : "—";
};
