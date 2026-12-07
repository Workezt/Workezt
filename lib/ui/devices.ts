/** Fechas y nombres de equipo para las listas de sesiones abiertas. */
export const when = (d: Date) => d.toLocaleString("es-CO", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" });
export function ago(d: Date) {
  const min = Math.round((Date.now() - d.getTime()) / 60_000);
  if (min < 2) return "ahora";
  if (min < 60) return `hace ${min} minutos`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} ${h === 1 ? "hora" : "horas"}`;
  const days = Math.round(h / 24);
  return `hace ${days} ${days === 1 ? "día" : "días"}`;
}
export function deviceName(ua: string | null) {
  if (!ua) return { name: "Equipo desconocido", mobile: false };
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Otro sistema";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Navegador";
  return { name: `${os} · ${browser}`, mobile: /Mobile|iPhone|Android/.test(ua) };
}

