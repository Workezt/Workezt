/** Días hábiles para vacaciones. Lógica pura sobre fechas "YYYY-MM-DD" (sin base de datos). */

const DAY = 86_400_000;
const utc = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);
const key = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function easter(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return utc(y, Math.floor(n / 31), (n % 31) + 1);
}

const cache = new Map<number, Set<string>>();

/** Festivos nacionales de Colombia (Ley 51 de 1983: varios pasan al lunes siguiente). */
export function colombianHolidays(year: number): Set<string> {
  const hit = cache.get(year);
  if (hit) return hit;
  const monday = (ms: number) => ms + ((8 - new Date(ms).getUTCDay()) % 7) * DAY;
  const e = easter(year);
  const set = new Set([
    ...[[1, 1], [5, 1], [7, 20], [8, 7], [12, 8], [12, 25]].map(([m, d]) => utc(year, m, d)),
    ...[[1, 6], [3, 19], [6, 29], [8, 15], [10, 12], [11, 1], [11, 11]].map(([m, d]) => monday(utc(year, m, d))),
    e - 3 * DAY, e - 2 * DAY, e + 43 * DAY, e + 64 * DAY, e + 71 * DAY,
  ].map(key));
  cache.set(year, set);
  return set;
}

export type WorkCalendar = { saturday: boolean; holidays: boolean };

/** Sábado hábil salvo que la empresa diga lo contrario; festivos solo para empresas en Colombia. */
export function workCalendar(org: { settings: unknown; timezone: string }): WorkCalendar {
  const hr = ((org.settings ?? {}) as { hr?: { saturdayWorkday?: boolean } }).hr;
  return { saturday: hr?.saturdayWorkday !== false, holidays: org.timezone === "America/Bogota" };
}

/** Días hábiles entre dos fechas, inclusive. */
export function countWorkdays(from: Date, to: Date, cal: WorkCalendar): number {
  let n = 0;
  for (let t = from.getTime(); t <= to.getTime(); t += DAY) {
    const d = new Date(t), wd = d.getUTCDay();
    if (wd === 0 || (wd === 6 && !cal.saturday)) continue;
    if (cal.holidays && colombianHolidays(d.getUTCFullYear()).has(key(t))) continue;
    n++;
  }
  return n;
}
