import type { ExecContext } from "@/lib/core/context";
import type { Prisma } from "@/lib/generated/prisma/client";
import { CHANNELS, OPEN_STAGES, PRIORITY_LABEL } from "./helpdesk";

/**
 * Reportes de soporte del periodo: volumen (creados vs. resueltos por día), tiempos de primera respuesta y
 * resolución, cumplimiento de SLA, por agente, equipo, canal, categoría y prioridad, calificaciones y antigüedad
 * de lo abierto.
 */

const HOUR = 3_600_000;
const TZ = "America/Bogota";
const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null);

export async function helpdeskReport(ctx: ExecContext, d: { from: Date; to: Date; teamId?: string; /** Alcance del rol (solo mis tickets) */ scope?: Prisma.HelpdeskTicketWhereInput }) {
  const team: Prisma.HelpdeskTicketWhereInput = { ...(d.teamId ? { teamId: d.teamId } : {}), ...(d.scope && Object.keys(d.scope).length ? { AND: [d.scope] } : {}) };
  const [created, solved, open, teams, members] = await Promise.all([
    ctx.db.helpdeskTicket.findMany({ where: { ...team, createdAt: { gte: d.from, lt: d.to } }, select: { id: true, createdAt: true, channel: true, category: true, priority: true, firstResponseAt: true, firstResponseDeadline: true, teamId: true } }),
    ctx.db.helpdeskTicket.findMany({ where: { ...team, stage: "solved", closedAt: { gte: d.from, lt: d.to } }, select: { createdAt: true, closedAt: true, slaDeadline: true, assigneeId: true, rating: true, teamId: true, firstResponseAt: true } }),
    ctx.db.helpdeskTicket.findMany({ where: { ...team, stage: { in: OPEN_STAGES } }, select: { createdAt: true, slaDeadline: true, assigneeId: true } }),
    ctx.db.helpdeskTeam.findMany({ select: { id: true, name: true } }),
    ctx.db.membership.findMany({ select: { userId: true, user: { select: { name: true } } } }),
  ]);
  const now = new Date();
  const userName = new Map(members.map((m) => [m.userId, m.user.name]));
  const teamName = new Map(teams.map((t) => [t.id, t.name]));

  // Volumen por día
  const days = new Map<string, { created: number; solved: number }>();
  for (let t = d.from.getTime(); t < d.to.getTime(); t += 24 * HOUR) days.set(day(new Date(t)), { created: 0, solved: 0 });
  for (const t of created) { const k = day(t.createdAt); const v = days.get(k) ?? { created: 0, solved: 0 }; days.set(k, { ...v, created: v.created + 1 }); }
  for (const t of solved) { const k = day(t.closedAt!); const v = days.get(k) ?? { created: 0, solved: 0 }; days.set(k, { ...v, solved: v.solved + 1 }); }

  const responded = created.filter((t) => t.firstResponseAt);
  const firstHours = responded.map((t) => (t.firstResponseAt!.getTime() - t.createdAt.getTime()) / HOUR);
  const firstOnTime = responded.filter((t) => !t.firstResponseDeadline || t.firstResponseAt! <= t.firstResponseDeadline).length;
  const resolveHours = solved.map((t) => (t.closedAt!.getTime() - t.createdAt.getTime()) / HOUR);
  const solvedOnTime = solved.filter((t) => !t.slaDeadline || t.closedAt! <= t.slaDeadline).length;
  const rated = solved.filter((t) => t.rating);

  const group = <T, K extends string>(list: T[], key: (t: T) => K) => { const m = new Map<K, T[]>(); for (const x of list) m.set(key(x), [...(m.get(key(x)) ?? []), x]); return m; };
  const byAgent = [...group(solved, (t) => t.assigneeId ?? "").entries()].map(([id, list]) => {
    const r = list.filter((t) => t.rating);
    return {
      name: id ? userName.get(id) ?? "—" : "Sin asignar", solved: list.length, open: open.filter((o) => (o.assigneeId ?? "") === id).length,
      avgHours: avg(list.map((t) => (t.closedAt!.getTime() - t.createdAt.getTime()) / HOUR)),
      onTime: pct(list.filter((t) => !t.slaDeadline || t.closedAt! <= t.slaDeadline).length, list.length), rating: avg(r.map((t) => t.rating!)), ratings: r.length,
    };
  });
  // Agentes con abiertos pero sin resueltos en el periodo
  for (const [id, list] of group(open, (t) => t.assigneeId ?? "")) {
    const name = id ? userName.get(id) ?? "—" : "Sin asignar";
    if (!byAgent.some((a) => a.name === name)) byAgent.push({ name, solved: 0, open: list.length, avgHours: null, onTime: null, rating: null, ratings: 0 });
  }
  const count = <T>(list: T[], key: (t: T) => string) => [...group(list, key).entries()].map(([label, l]) => ({ label, value: l.length })).sort((a, b) => b.value - a.value);
  const ages = open.map((t) => (now.getTime() - t.createdAt.getTime()) / HOUR);
  return {
    created: created.length, solved: solved.length, open: open.length, overdue: open.filter((t) => t.slaDeadline && t.slaDeadline < now).length,
    firstResponseHours: avg(firstHours), firstOnTime: pct(firstOnTime, responded.length), unanswered: created.length - responded.length,
    resolveHours: avg(resolveHours), solvedOnTime: pct(solvedOnTime, solved.length),
    rating: avg(rated.map((t) => t.rating!)), ratings: rated.length,
    ratingDist: [5, 4, 3, 2, 1].map((n) => ({ label: "★".repeat(n), value: rated.filter((t) => t.rating === n).length })),
    byDay: [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => ({ day: k, ...v })),
    byAgent: byAgent.sort((a, b) => b.solved - a.solved || b.open - a.open),
    byTeam: count(created, (t) => teamName.get(t.teamId) ?? "—"),
    byChannel: count(created, (t) => CHANNELS[t.channel] ?? t.channel),
    byCategory: count(created, (t) => t.category || "Sin categoría"),
    byPriority: count(created, (t) => PRIORITY_LABEL[t.priority] ?? String(t.priority)),
    aging: [
      { label: "Menos de 1 día", value: ages.filter((h) => h < 24).length },
      { label: "1 a 3 días", value: ages.filter((h) => h >= 24 && h < 72).length },
      { label: "3 a 7 días", value: ages.filter((h) => h >= 72 && h < 168).length },
      { label: "Más de 7 días", value: ages.filter((h) => h >= 168).length },
    ],
  };
}
