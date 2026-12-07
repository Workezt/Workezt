/**
 * Los servidores de Vercel trabajan en UTC. Todas las empresas están en Colombia, así que las horas,
 * "hoy", "este mes" y los vencimientos se calculan y se muestran con la hora de Bogotá.
 */
export function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") process.env.TZ = "America/Bogota";
}
