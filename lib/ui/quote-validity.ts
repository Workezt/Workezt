/**
 * Vigencia de cotizaciones por día de Bogotá (UTC−5, sin horario de verano).
 * Se guarda como el FIN del día elegido en Bogotá (23:59:59.999 −05:00). Las cotizaciones antiguas
 * quedaron a medianoche UTC del día elegido: también se leen como ese día.
 */
const OFFSET = 5 * 3600_000;
const DAY = 86_400_000;

export const bogotaKey = (d: Date | number = Date.now()) => new Date((typeof d === "number" ? d : d.getTime()) - OFFSET).toISOString().slice(0, 10);
export const endOfBogotaDay = (key: string) => new Date(`${key}T23:59:59.999-05:00`);

/** Día de vigencia (AAAA-MM-DD) de lo guardado, sea fin de día en Bogotá o medianoche UTC (antiguo). */
export function validDayKey(d: Date | string | null | undefined) {
  if (!d) return "";
  const v = new Date(d);
  return v.getTime() % DAY === 0 ? v.toISOString().slice(0, 10) : bogotaKey(v);
}

/** Venció si su día ya pasó en Bogotá (vence al terminar el día, no a la medianoche UTC). */
export const isQuoteExpired = (d: Date | string | null | undefined, now: Date | number = Date.now()) => !!d && validDayKey(d) < bogotaKey(now);

/**
 * Filtro de base de datos para «vencidas»: vigencia antes del inicio de hoy en Bogotá, sin contar
 * la antigua de hoy a medianoche UTC (que vence al final de hoy).
 */
export function expiredWhere(now: Date | number = Date.now()) {
  const today = bogotaKey(now);
  return { lt: new Date(`${today}T05:00:00.000Z`), not: new Date(`${today}T00:00:00.000Z`) };
}

/** Fecha para mostrar (medianoche UTC del día de vigencia: `date()` la pinta como ese mismo día). */
export const validDisplay = (d: Date | string | null | undefined) => (d ? new Date(`${validDayKey(d)}T00:00:00.000Z`) : null);
