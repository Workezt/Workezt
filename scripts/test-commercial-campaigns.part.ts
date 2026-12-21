import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext } from "@/lib/core/context";
import { purgeNewOrganization } from "@/lib/core/purge-org";
import {
  addCampaignDay, deleteCampaignDay, getCampaignDays, listCampaigns, saveCampaign, saveCampaignDays, updateCampaignDay, type CampaignScope,
} from "@/lib/apps/campaigns";
import { closeSellerDay } from "@/lib/apps/commercial-calendar-data";
import { addDays, campaignDateRange, lastDaysRange, localNow, previousRange } from "@/lib/apps/commercial-calendar";
import { calcCampaignDailyTotals, calcROAS, campaignInvestmentLocal, channelLabel } from "@/lib/apps/campaign-calc";
import { marketingMetrics } from "@/lib/apps/marketing-metrics";
import { bogotaTodayKey, getUsdRate, getUsdRates, getUsdRatesInfo, setTrmFetcherForTests } from "@/lib/apps/trm";

/** Campañas: TRM por día, "hoy" de Bogotá sin caché del respaldo, periodos de n días, días bloqueados, objetivo/presupuesto y prospectos web. */
const SLUGS = ["test-commercial-campaigns", "test-commercial-campaigns-b"];
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≠ ${b}`);
const days = (r: [string | null, string | null]) => Math.round((new Date(`${r[1]}T12:00:00Z`).getTime() - new Date(`${r[0]}T12:00:00Z`).getTime()) / 86400000) + 1;

// TRM simulada: cada día tiene una tasa distinta; "hoy" no tiene tasa oficial todavía.
const realRate = (k: string) => 4000 + (Number(k.slice(5, 7)) * 31 + Number(k.slice(8, 10))) * 3;
type Mode = "online" | "offline" | "partial";
let mode: Mode = "online";
let partialDay = "";

function installFakeTrm(today: string) {
  setTrmFetcherForTests(async (url: string) => {
    if (mode === "offline") return null;
    if (url.includes("er-api")) return { rates: { COP: 4321 } };
    const spans: { valor: string; vigenciadesde: string; vigenciahasta: string }[] = [];
    for (let i = 1; i <= 400; i++) {
      const k = addDays(today, -i);
      if (mode === "partial" && k !== partialDay) continue;
      spans.push({ valor: String(realRate(k)), vigenciadesde: `${k}T00:00:00.000`, vigenciahasta: `${k}T00:00:00.000` });
    }
    return spans;
  });
}

async function cleanup() {
  const orgs = await prisma.organization.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } });
  for (const o of orgs) await purgeNewOrganization(o.id);
}

export async function campaignChecks(check: (name: string) => void): Promise<void> {
  await cleanup();
  const today = localNow("America/Bogota").key;
  installFakeTrm(today);
  try {
    const org = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Campañas de prueba", status: "ACTIVE", timezone: "America/Bogota", currency: "COP" } });
    const other = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra empresa", status: "ACTIVE", timezone: "America/Bogota", currency: "COP" } });
    const user = await prisma.user.findFirstOrThrow();
    const ctx: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: user.id };
    const BOSS: CampaignScope = { userId: user.id, own: false, manage: true, tz: "America/Bogota", currency: "COP" };
    const SELLER: CampaignScope = { userId: user.id, own: true, manage: false, tz: "America/Bogota", currency: "COP" };

    // ── 9. TRM: "hoy" de Bogotá y el respaldo nunca queda en caché ──
    assert.equal(bogotaTodayKey(new Date("2026-12-21T03:00:00Z")), "2026-12-20"); // 10 pm del 20 en Bogotá
    assert.equal(bogotaTodayKey(new Date("2026-12-21T15:00:00Z")), "2026-12-21");
    const past = addDays(today, -40), past2 = addDays(today, -41);
    mode = "offline";
    let info = await getUsdRatesInfo("COP", [past]);
    assert.equal(info.rates[past], 4000);
    assert.ok(info.estimated.has(past));
    mode = "partial"; partialDay = past2;
    info = await getUsdRatesInfo("COP", [past, past2]);
    assert.equal(info.rates[past2], realRate(past2));
    assert.ok(!info.estimated.has(past2));
    assert.equal(info.rates[past], 4321); // última conocida, marcada como estimada
    assert.ok(info.estimated.has(past));
    mode = "online";
    info = await getUsdRatesInfo("COP", [past]);
    assert.equal(info.rates[past], realRate(past)); // ya no sale el respaldo de antes
    assert.equal(info.estimated.size, 0);
    info = await getUsdRatesInfo("COP", [today]);
    assert.ok(info.estimated.has(today)); // hoy sin TRM oficial: estimada
    assert.equal(typeof (await getUsdRates("COP", [past]))[past], "number");
    assert.equal(await getUsdRate("COP", past), realRate(past));
    assert.equal(await getUsdRate("USD", past), 1);
    check("TRM: hoy de Bogotá, respaldo marcado como estimado y nunca guardado en caché");

    // ── 8. TRM por día igual en lista, métricas y matriz ──
    const start = addDays(today, -10), d5 = addDays(today, -5), d3 = addDays(today, -3);
    assert.notEqual(realRate(start), realRate(d5));
    const camp = await saveCampaign(ctx, BOSS, { name: "Pauta diaria", sellerId: user.id, startDate: start, targetMultiple: 10 });
    await addCampaignDay(ctx, BOSS, camp.id, { fecha: d5, presupuestoPublicidad: 10, ventaDelDia: 400000 });
    await addCampaignDay(ctx, BOSS, camp.id, { fecha: d3, presupuestoPublicidad: 20, ventaDelDia: 600000 });
    const manual = await saveCampaign(ctx, BOSS, { name: "Manual", sellerId: user.id, startDate: start, investment: 50, sales: 900000 });
    const expected = 10 * realRate(d5) + 20 * realRate(d3);
    const list = await listCampaigns(ctx, BOSS);
    const item = list.find((c) => c.id === camp.id)!;
    close(item.daily.investmentLocal, expected);
    close(campaignInvestmentLocal(item), expected);
    assert.equal(item.dailyRows.find((r) => r.fecha === d5)!.trm, realRate(d5));
    assert.equal(item.trmEstimated, false);
    const totals = calcCampaignDailyTotals(await getCampaignDays(ctx, BOSS, camp.id));
    close(totals.totalInversion, expected);
    const man = list.find((c) => c.id === manual.id)!;
    close(campaignInvestmentLocal(man), 50 * realRate(start)); // sin matriz: TRM de la fecha de inicio
    const metrics = await marketingMetrics(ctx, BOSS);
    const seller = metrics.ranking.find((r) => r.id === user.id)!;
    close(seller.investment, expected + 50 * realRate(start));
    close(calcROAS(item.daily.sales, campaignInvestmentLocal(item)), totals.kpiGeneral);
    check("ROAS: lista, métricas y matriz usan la TRM de cada día");

    // ── 10. Últimos n días = n días; el periodo anterior es igual de largo y termina el día antes ──
    for (const [f, n] of [["week", 7], ["days15", 15], ["month", 30], ["quarter", 90]] as const) {
      const r = campaignDateRange(f, "", "", "2026-12-21");
      assert.equal(days(r), n);
      assert.equal(r[1], "2026-12-21");
      const p = previousRange(r, "2026-12-21");
      assert.equal(days(p), n);
      assert.equal(p[1], addDays(r[0]!, -1));
    }
    assert.deepEqual(lastDaysRange("2026-12-21", 7), ["2026-12-15", "2026-12-21"]);
    assert.deepEqual(previousRange(["2026-12-21", "2026-12-21"], "2026-12-21"), ["2026-12-20", "2026-12-20"]);
    check("Periodos: últimos 7/15/30/90 días cuentan exactamente esos días y comparan con un periodo igual");

    // ── 11. Días cerrados, fuera de la campaña o futuros ──
    const ended = await saveCampaign(ctx, BOSS, { name: "Con fin", sellerId: user.id, startDate: start, endDate: addDays(today, -2) });
    await assert.rejects(addCampaignDay(ctx, BOSS, ended.id, { fecha: addDays(today, -1) }), /terminó/);
    await assert.rejects(addCampaignDay(ctx, BOSS, ended.id, { fecha: addDays(start, -1) }), /empieza/);
    await assert.rejects(addCampaignDay(ctx, BOSS, camp.id, { fecha: addDays(today, 1) }), /futuros/);
    const d4 = addDays(today, -4);
    const row = await addCampaignDay(ctx, SELLER, camp.id, { fecha: d4, ventaDelDia: 100 });
    const closed = await closeSellerDay(ctx, SELLER, { date: d4, noSales: false });
    assert.equal(closed.totalSold, 100);
    await assert.rejects(updateCampaignDay(ctx, SELLER, row.id, { ventaDelDia: 200 }), /ya fue cerrado/);
    await assert.rejects(addCampaignDay(ctx, SELLER, ended.id, { fecha: d4, ventaDelDia: 5 }), /ya fue cerrado/);
    await assert.rejects(deleteCampaignDay(ctx, SELLER, row.id), /ya fue cerrado/);
    const d5row = (await getCampaignDays(ctx, BOSS, camp.id)).find((r) => r.fecha === d5)!;
    // Lote con un día cerrado: no queda nada a medias
    await assert.rejects(saveCampaignDays(ctx, SELLER, camp.id, { deleted: [], updated: { [d5row.id]: { ventaDelDia: 1 }, [row.id]: { ventaDelDia: 999 } } }), /ya fue cerrado/);
    assert.equal((await ctx.db.campaignDaily.findFirstOrThrow({ where: { id: d5row.id } })).ventaDelDia, 400000);
    await assert.rejects(updateCampaignDay(ctx, SELLER, d5row.id, { fecha: d4 }), /Ya existe|ya fue cerrado/);
    await assert.rejects(updateCampaignDay(ctx, BOSS, row.id, { fecha: addDays(today, 1) }), /futuros/);
    await updateCampaignDay(ctx, BOSS, row.id, { ventaDelDia: 300 });
    const closeOf = () => ctx.db.sellerDailyClose.findFirstOrThrow({ where: { sellerId: user.id, date: new Date(`${d4}T00:00:00Z`) } });
    assert.equal((await closeOf()).totalSold, 300);
    await addCampaignDay(ctx, BOSS, ended.id, { fecha: d4, ventaDelDia: 50 });
    assert.equal((await closeOf()).totalSold, 350);
    await saveCampaignDays(ctx, BOSS, camp.id, { deleted: [row.id], updated: {} });
    assert.equal((await closeOf()).totalSold, 50);
    check("Matriz: días cerrados, fuera de fechas o futuros se bloquean; el administrador corrige y el cierre se recalcula");

    // ── 12. Objetivo, presupuesto planeado, canal y utm_campaign ──
    const bf = await saveCampaign(ctx, BOSS, {
      name: "Black Friday", sellerId: user.id, startDate: start, investment: 100, objective: "ventas", plannedBudget: 2_000_000, plannedCurrency: "COP", utmCampaign: " Black-Friday ",
    });
    assert.equal(bf.objective, "Ventas");
    assert.equal(bf.plannedCurrency, "COP");
    assert.equal(bf.utmCampaign, "Black-Friday");
    const kept = await saveCampaign(ctx, BOSS, { name: "Black Friday", sellerId: user.id, investment: 100 }, bf.id);
    assert.equal(kept.plannedBudget, 2_000_000); // lo que no se envía se conserva
    assert.equal(kept.objective, "Ventas");
    assert.equal(kept.platform, "Meta Ads");
    const legacy = await saveCampaign(ctx, BOSS, { name: "Lanzamiento", sellerId: user.id, startDate: start, objective: "Posicionar marca", plannedBudget: 300, platform: "Facebook" });
    assert.equal(legacy.objective, "Posicionar marca");
    assert.equal(legacy.plannedCurrency, "USD");
    assert.equal(legacy.platform, "Facebook");
    await assert.rejects(saveCampaign(ctx, BOSS, { name: "X", plannedBudget: 10, plannedCurrency: "EUR" }), /COP o USD/);
    await assert.rejects(saveCampaign(ctx, BOSS, { name: "X", plannedBudget: -1 }), /positivo/);
    assert.equal(channelLabel("Meta Ads"), "Meta");
    assert.equal(channelLabel("Facebook"), "Facebook");
    const list2 = await listCampaigns(ctx, BOSS);
    const bfItem = list2.find((c) => c.id === bf.id)!;
    close(bfItem.plannedUsd!, 2_000_000 / realRate(start));
    assert.equal(bfItem.spentUsd, 100);
    assert.equal(list2.find((c) => c.id === legacy.id)!.plannedUsd, 300);
    check("Campaña: objetivo, presupuesto planeado (COP/USD) frente a lo invertido, canal y utm_campaign");

    // ── 13. Prospectos del sitio web por utm_campaign (solo de la empresa) ──
    const lead = (organizationId: string, utm: Record<string, string>) =>
      prisma.webLead.create({ data: { organizationId, name: "Prospecto", email: "p@example.com", utm } });
    await lead(org.id, { utm_campaign: "black-friday" });
    await lead(org.id, { utm_campaign: "  BLACK-FRIDAY ", utm_source: "meta" });
    await lead(org.id, { utm_campaign: "manual" });
    await lead(org.id, {});
    await lead(other.id, { utm_campaign: "black-friday" });
    const list3 = await listCampaigns(ctx, BOSS);
    assert.equal(list3.find((c) => c.id === bf.id)!.webLeads, 2);
    assert.equal(list3.find((c) => c.id === manual.id)!.webLeads, 1); // sin utm propio: por nombre
    assert.equal(list3.find((c) => c.id === camp.id)!.webLeads, 0);
    assert.equal(list3.find((c) => c.id === bf.id)!.leads, 0); // los leads manuales no cambian
    check("Prospectos del sitio web: se cuentan por utm_campaign o nombre, sin mezclar empresas");
  } finally {
    setTrmFetcherForTests(null);
    mode = "online";
    await cleanup();
  }
}

if (process.argv[1]?.endsWith("test-commercial-campaigns.part.ts")) {
  let n = 0;
  campaignChecks((name) => { n++; console.log(`✔ ${name}`); })
    .then(() => console.log(`\n${n} verificaciones de campañas: ok`))
    .catch((e) => { console.error(e); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
}
