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

/** Pesos por unidad de la moneda del documento: 1 en COP; en otra moneda, su TRM. */
export const copRate = (d: { currency?: unknown; exchangeRate?: unknown }) => (!d.currency || d.currency === "COP" ? 1 : Number(d.exchangeRate ?? 0) || 1);
