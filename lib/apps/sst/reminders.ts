/**
 * Avisos diarios de plazos legales del SG-SST (tarea /api/cron/events): reporte a la ARL y al Ministerio del Trabajo
 * (2 días hábiles), investigación (15 días), reunión extraordinaria del COPASST (5 días), examen de egreso y
 * post-incapacidad. Llegan como notificación a los responsables del SG-SST (quienes tienen sst.write); las alertas con
 * datos de salud solo a quienes además tienen sst.confidential. Cada alerta avisa una sola vez por día a cada persona.
 */
import type { ExecContext } from "@/lib/core/context";
import { tenantDb } from "@/lib/core/db";
import { prisma } from "@/lib/core/prisma";
import { notify, usersWithPermission } from "@/lib/core/notify";
import { coDate, coDay, DAY } from "./dates";
import { legalAlerts, type LegalAlert } from "./engine";

/** Ventana de aviso: lo que vence en los próximos 3 días y lo vencido en los últimos 30 (más atrás ya no se repite cada día). */
const AHEAD = 3 * DAY, BEHIND = 30 * DAY;

const when = (a: LegalAlert, now: Date) => {
  const today = coDay(now), due = coDay(a.due);
  return due < today ? `Vencido el ${coDate(a.due)}` : due === today ? "Vence hoy" : `Vence el ${coDate(a.due)}`;
};

export async function sstReminders(ctx: ExecContext, now = new Date()) {
  const [writers, confidentialUsers] = await Promise.all([usersWithPermission(ctx, "sst.write"), usersWithPermission(ctx, "sst.confidential")]);
  if (!writers.length) return 0;
  const conf = new Set(confidentialUsers);
  const groups = [
    { users: writers.filter((u) => conf.has(u)), confidential: true },
    { users: writers.filter((u) => !conf.has(u)), confidential: false },
  ].filter((g) => g.users.length);
  // Inicio del día en Bogotá (UTC−5): avisos ya enviados hoy, por persona, título y enlace
  const dayStart = new Date(`${coDay(now)}T05:00:00.000Z`);
  let count = 0;
  for (const g of groups) {
    const alerts = (await legalAlerts(ctx, { now, confidential: g.confidential }))
      .filter((a) => a.due.getTime() <= now.getTime() + AHEAD && a.due.getTime() >= now.getTime() - BEHIND);
    if (!alerts.length) continue;
    const sent = await ctx.db.notification.findMany({ where: { createdAt: { gte: dayStart }, userId: { in: g.users }, link: { in: [...new Set(alerts.map((a) => a.href))] } }, select: { userId: true, title: true, link: true } });
    const done = new Set(sent.map((n) => `${n.userId}|${n.title}|${n.link}`));
    for (const a of alerts) {
      const title = `SG-SST · ${a.title}`;
      const to = g.users.filter((u) => !done.has(`${u}|${title}|${a.href}`));
      if (!to.length) continue;
      await notify(ctx, to, { title, link: a.href, body: `${when(a, now)} · ${a.norm}. ${a.detail}` });
      count++;
    }
  }
  return count;
}

/** Corre los avisos en cada empresa activa con el SG-SST encendido (tarea diaria). */
export async function sstRemindersAllOrgs(now = new Date()) {
  const mods = await prisma.organizationModule.findMany({ where: { moduleKey: "sst", enabled: true, organization: { status: "ACTIVE" } }, select: { organizationId: true } });
  let sent = 0;
  for (const m of mods) {
    try { sent += await sstReminders({ orgId: m.organizationId, db: tenantDb(m.organizationId), actorId: null }, now); } catch (e) { console.error(`[sst] avisos de plazos legales ${m.organizationId}`, e); }
  }
  return sent;
}
