/** Dígito de verificación del NIT (algoritmo de la DIAN, módulo 11 con pesos primos). Sin dependencias: sirve en el navegador. */
export function nitDv(nit: string): string {
  const digits = nit.replace(/\D/g, "");
  if (!digits) return "";
  const weights = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];
  let sum = 0;
  [...digits].reverse().forEach((d, i) => { sum += Number(d) * (weights[i] ?? 0); });
  const r = sum % 11;
  return String(r > 1 ? 11 - r : r);
}
