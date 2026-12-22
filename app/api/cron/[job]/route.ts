import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { processPendingEvents } from "@/lib/core/events";
import { deliverPendingWebhooks } from "@/lib/core/webhooks";
import { runRadarAllOrgs } from "@/lib/radar/engine";
import { reapStaleCreations } from "@/lib/core/purge-org";
import { publishScheduledAnnouncements } from "@/lib/apps/hr";
import { syncOdooAll } from "@/lib/integrations/odoo/runner";
import { logisticsExpiryAlertsAllOrgs } from "@/lib/apps/logistics";
import { sstRemindersAllOrgs } from "@/lib/apps/sst/reminders";
import { knowledgeReadRemindersAllOrgs } from "@/lib/apps/knowledge";

/**
 * Tareas programadas. Vercel Cron llama con "Authorization: Bearer $CRON_SECRET".
 *  - /api/cron/events   reintenta eventos de dominio pendientes o fallidos, revisa Radar (vencimientos y atrasos)
 *                       deshace creaciones de empresa que quedaron a medias, avisa las noticias programadas del día
 *                       avisa a logística los documentos de vehículos y licencias que vencen en 15 días
 *                       y a los responsables del SG-SST los plazos legales (ARL, Ministerio, investigación, COPASST, exámenes)
 *                       y recuerda a quienes no han confirmado «Leí y entendí» de un documento distribuido (una vez por día)
 *  - /api/cron/webhooks entrega los webhooks en cola
 *  - /api/cron/odoo     trae de Odoo lo que cambió desde la última pasada (empresas con la sincronización encendida)
 * Sin CRON_SECRET configurado, las tareas quedan cerradas.
 */
const JOBS: Record<string, () => Promise<number>> = {
  events: async () => {
    const n = await processPendingEvents(200);
    // Radar con tiempo límite (2 min): las empresas que no alcancen quedan primero para la próxima pasada; si falla, lo demás sigue
    try { const r = await runRadarAllOrgs({ budgetMs: 120_000 }); if (r.failed || r.pending) console.error("[radar] cron", r); }
    catch (e) { console.error("[radar] cron", e); }
    await reapStaleCreations(); await publishScheduledAnnouncements(); await logisticsExpiryAlertsAllOrgs();
    try { await sstRemindersAllOrgs(); } catch (e) { console.error("[sst] avisos", e); }
    try { await knowledgeReadRemindersAllOrgs(); } catch (e) { console.error("[knowledge] recordatorios de lectura", e); }
    return n;
  },
  webhooks: () => deliverPendingWebhooks(undefined, 200),
  odoo: async () => { const r = await syncOdooAll(); const bad = r.filter((x) => !x.ok); if (bad.length) console.error("odoo sync", bad); return r.filter((x) => x.ok && !x.skipped).length; },
};

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function GET(req: Request, { params }: RouteContext<"/api/cron/[job]">) {
  if (!authorized(req)) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const { job } = await params;
  const run = JOBS[job];
  if (!run) return NextResponse.json({ error: "Tarea desconocida" }, { status: 404 });
  const started = Date.now();
  const processed = await run();
  return NextResponse.json({ job, processed, ms: Date.now() - started });
}
