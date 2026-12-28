/**
 * Número escrito por una persona o exportado de Excel: "1.500.000", "1,500,000.50", "1.500,5", "$ 2.000", "12.5".
 * Vacío → null; texto que no es número → NaN (quien llama decide el mensaje).
 */
export function parseAmount(raw: unknown): number | null {
  if (typeof raw === "number") return raw;
  let t = String(raw ?? "").replace(/[$\s ]|COP|USD|EUR/gi, "");
  if (!t) return null;
  if (!/^-?[\d.,]+$/.test(t)) return NaN;
  const dot = t.lastIndexOf("."), comma = t.lastIndexOf(",");
  if (dot >= 0 && comma >= 0) {
    // Con los dos signos, el último es el decimal
    t = dot > comma ? t.replaceAll(",", "") : t.replaceAll(".", "").replace(",", ".");
  } else if (dot >= 0 || comma >= 0) {
    const sep = dot >= 0 ? "." : ",";
    // Grupos exactos de tres cifras son miles ("1.500"), salvo "0.500"; lo demás es decimal ("1,5")
    const thousands = new RegExp(`^-?[1-9]\\d{0,2}(\\${sep}\\d{3})+$`).test(t);
    t = thousands ? t.replaceAll(sep, "") : t.replace(sep, ".");
  }
  return Number(t);
}

/** Fecha "2026-03-31", "31/03/2026" o "31-03-2026" → "2026-03-31"; null si no existe en el calendario. */
export function parseDateKey(raw: unknown): string | null {
  const t = String(raw ?? "").trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  const local = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(t);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : local ? [local[3], local[2], local[1]] : ["", "", ""];
  if (!y) return null;
  const key = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const date = new Date(`${key}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === key ? key : null;
}

/**
 * Fecha y hora escrita por una persona → «AAAA-MM-DDTHH:MM:SS.000Z». La Z no es una conversión: los campos «Fecha y hora»
 * guardan la hora de Colombia tal como se escribió y así se muestran, sin depender de la zona del servidor.
 * Acepta «2026-12-28 16:00», «2026-12-28T16:00», «28/12/2026 4:00 p. m.» y lo ya guardado. Con desfase
 * («…-05:00») es un instante y se pasa a la hora de Colombia. null si no es una fecha u hora válida.
 */
export function parseDateTimeKey(raw: unknown): string | null {
  const m = /^(\S+?)(?:(?:T|,?\s+)(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([ap])?\.?\s*(?:m\.?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(String(raw ?? "").trim());
  const day = m && parseDateKey(m[1]);
  if (!m || !day) return null;
  let h = Number(m[2] ?? 0);
  const min = Number(m[3] ?? 0), sec = Number(m[4] ?? 0), half = m[5]?.toLowerCase();
  if (half && (h < 1 || h > 12)) return null;
  if (half) h = (h % 12) + (half === "p" ? 12 : 0);
  if (h > 23 || min > 59 || sec > 59) return null;
  const written = Date.parse(`${day}T00:00:00.000Z`) + ((h * 60 + min) * 60 + sec) * 1000;
  const offset = /^([+-])(\d{2}):?(\d{2})$/.exec(m[6] ?? "");
  // Colombia es UTC−5 todo el año
  const shift = offset ? (offset[1] === "-" ? 1 : -1) * (Number(offset[2]) * 60 + Number(offset[3])) - 300 : 0;
  return new Date(written + shift * 60_000).toISOString();
}

/** Pesos por unidad de la moneda del documento: 1 en COP; en otra moneda, su TRM. */
export const copRate = (d: { currency?: unknown; exchangeRate?: unknown }) => (!d.currency || d.currency === "COP" ? 1 : Number(d.exchangeRate ?? 0) || 1);
