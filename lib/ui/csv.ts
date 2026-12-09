/**
 * Texto seguro para una celda de CSV que se abrirá en Excel o Google Sheets: si empieza por = + - @
 * (o tabulador / retorno) la hoja lo ejecutaría como fórmula (inyección CSV). Se antepone un apóstrofo.
 * Los números (también negativos como "-1.500,25") se dejan tal cual para que sigan sumando.
 */
export function csvSafe(v: unknown): string {
  const s = String(v ?? "");
  if (typeof v === "number" || /^[-+]?\d[\d.,]*%?$/.test(s.trim())) return s;
  return /^\s*[=+\-@]|^[\t\r]/.test(s) ? `'${s}` : s;
}
