/**
 * Política de contraseñas: mínimo 10 caracteres, que no sea fácil de adivinar
 * ni contenga datos de la persona (correo, nombre, documento).
 */
export const PASSWORD_MIN = 10;
const COMMON = ["contraseña", "contrasena", "password", "1234567890", "0123456789", "qwertyuiop", "workezt", "orkest", "colombia", "abcdefghij"];

export function passwordProblem(pw: string, who: { email?: string | null; name?: string | null; document?: string | null } = {}): string | null {
  if (pw.length < PASSWORD_MIN) return `Usa al menos ${PASSWORD_MIN} caracteres`;
  if (pw.length > 128) return "Máximo 128 caracteres";
  if (new Set(pw).size < 4) return "Usa más variedad de caracteres";
  const low = pw.toLowerCase();
  if (COMMON.some((c) => low.includes(c))) return "Es una contraseña muy común, elige otra";
  const parts = [who.email?.split("@")[0], who.document, ...(who.name ?? "").split(/\s+/)].map((x) => (x ?? "").toLowerCase().trim()).filter((x) => x.length >= 4);
  if (parts.some((p) => low.includes(p))) return "No incluyas tu correo, nombre o documento";
  return null;
}
