import { type Kit, load, plus } from "./kit";
import { eq, persona } from "./caja";
import { setTrmFetcherForTests } from "@/lib/apps/trm";
import { E as Engine } from "@/lib/apps/flipper/engine";
import { loadFlipper } from "@/lib/apps/flipper/server";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function run(k: Kit) {
  // La TRM sale de internet: aquí responde «sin servicio» y la app usa la tasa estimada
  setTrmFetcherForTests(async () => null);
  const C = await load("app/(app)/campaigns/actions.ts"), F = await load("app/(app)/flipper/actions.ts");
  const db = k.db, v = k.users.ventas.id;

  // ───────── Campañas
  const base = { name: "Lanzamiento", sellerId: v, productId: k.goods[0].id, investment: 100.5, sales: 0, leads: 3, targetMultiple: 8, platform: "Google Ads", notes: "Nota", status: "ACTIVE", startDate: plus(-10), endDate: plus(20), objective: null, plannedBudget: 500, plannedCurrency: "USD", utmCampaign: "lanza" };
  await k.call("ventas", C.saveCampaignAction, [base]);
  const c = await db.campaign.findFirstOrThrow({ where: { name: "Lanzamiento" } });
  k.check("saveCampaignAction", c.investment === 100.5 && c.targetMultiple === 8 && c.sellerId === v && c.plannedBudget === 500 && c.startDate.toISOString().slice(0, 10) === plus(-10), "campaña");
  await k.call("ventas", C.saveCampaignAction, [{ ...base, name: "Lanzamiento 2", status: "PAUSED" }, c.id]);
  const c2 = await db.campaign.findUniqueOrThrow({ where: { id: c.id } });
  k.check("saveCampaignAction", c2.name === "Lanzamiento 2" && c2.status === "PAUSED" && c2.utmCampaign === "lanza" && c2.plannedBudget === 500 && (await db.campaign.count()) === 1, "editar");
  await k.call("ventas", C.saveCampaignAction, [{ ...base, name: "" }], { fails: /Nombre requerido/ });
  await k.call("ventas", C.saveCampaignAction, [{ ...base, endDate: plus(-20) }], { fails: /anterior a la inicial/ });
  await k.call("ventas", C.saveCampaignAction, [{ ...base, plannedBudget: -1 }], { fails: /positivo/ });
  await k.call("ajeno", C.saveCampaignAction, [base, c.id], { fails: /no encontrada/ });
  await k.call("ventas2", C.saveCampaignAction, [base, c.id], { fails: /tus campañas/ });
  await k.call("lector", C.saveCampaignAction, [base], { fails: /[Pp]ermiso/ });
  await k.call("admin", C.saveCampaignAction, [{ ...base, sellerId: k.users.ajeno.id }], { fails: /no pertenece/ });

  // Matriz diaria
  const add = async (d: number, x: object = {}) => (await k.call("ventas", C.addCampaignDayAction, [c.id, { fecha: plus(d), mensajes: 10, transacciones: 2, presupuestoPublicidad: 12.5, ventaDelDia: 150_000, ...x }])).value?.data;
  const d1 = await add(-3), d2 = await add(-2, { ventaDelDia: 80_000.5 }), d3 = await add(-1, { ventaDelDia: 0 });
  k.check("addCampaignDayAction", d1?.trm > 0 && d1?.trmEstimated === true, "sin internet la TRM va como estimada");
  await k.call("ventas", C.addCampaignDayAction, [c.id, { fecha: plus(-3) }], { fails: /Ya existe/ });
  await k.call("ventas", C.addCampaignDayAction, [c.id, { fecha: plus(1) }], { fails: /futuros/ });
  await k.call("ventas", C.addCampaignDayAction, [c.id, { fecha: plus(-11) }], { fails: /empieza el/ });
  await k.call("ventas2", C.addCampaignDayAction, [c.id, { fecha: plus(-4) }], { fails: /tus campañas/ });
  await k.call("ventas", C.saveCampaignDaysAction, [c.id, { deleted: [], updated: { [d2.id]: { mensajes: 25 } } }]);
  const row = await db.campaignDaily.findUniqueOrThrow({ where: { id: d2.id } });
  k.check("saveCampaignDaysAction", row.mensajes === 25 && row.ventaDelDia === 80_000.5 && row.transacciones === 2, "editar un dato borró otros");
  await k.call("ventas", C.saveCampaignDaysAction, [c.id, { deleted: [d1.id], updated: { [d3.id]: { fecha: plus(-2) } } }], { fails: /Ya existe/ });
  k.check("saveCampaignDaysAction", !!(await db.campaignDaily.findUnique({ where: { id: d1.id } })), "si un día falla no debe borrarse otro");
  const ds = await k.call("ventas", C.campaignDaysAction, [c.id]);
  k.check("campaignDaysAction", ds.value?.data?.length === 3 && ds.value.data[0].fecha === plus(-3), "días");
  await k.call("ajeno", C.campaignDaysAction, [c.id], { fails: /no encontrada/ });

  // Cierre del día: lo vendido se congela y solo lo corrige quien administra
  await k.call("ventas", C.closeDayAction, [{ sellerId: v, date: plus(-2), noSales: false }]);
  await k.call("ventas", C.closeDayAction, [{ sellerId: v, date: plus(-2), noSales: false }]);
  const closes = () => db.sellerDailyClose.findMany({ where: { sellerId: v } });
  k.check("closeDayAction", (await closes()).length === 1 && (await closes())[0].totalSold === 80_000.5, `cierre ${(await closes()).map((x) => x.totalSold)}`);
  await k.call("ventas", C.closeDayAction, [{ sellerId: v, date: plus(2), noSales: true }], { fails: /futuro/ });
  await k.call("ventas", C.saveCampaignDaysAction, [c.id, { deleted: [d2.id], updated: {} }], { fails: /ya fue cerrado/ });
  await k.call("admin", C.saveCampaignDaysAction, [c.id, { deleted: [], updated: { [d2.id]: { ventaDelDia: 90_000 } } }]);
  k.check("saveCampaignDaysAction", (await closes())[0].totalSold === 90_000, "la corrección no actualizó el cierre");
  await k.call("ventas", C.discardCampaignDaysAction, [[d3.id]]);
  k.check("discardCampaignDaysAction", !(await db.campaignDaily.findUnique({ where: { id: d3.id } })), "sigue");
  await k.call("ajeno", C.discardCampaignDaysAction, [[d1.id]]);
  k.check("discardCampaignDaysAction", !!(await db.campaignDaily.findUnique({ where: { id: d1.id } })), "otra empresa borró un día");

  // Buscador, TRM y calendario comercial
  const lp = await k.call("ventas", C.lookupCampaignProducts, ["P0"], { open: true });
  k.check("lookupCampaignProducts", lp.value?.some((x: Any) => x.id === k.goods[0].id), "no encuentra P0");
  k.check("lookupCampaignProducts", ((await k.call("nadie", C.lookupCampaignProducts, ["P0"], { open: true })).value ?? []).length === 0, "sin permisos ve productos");
  const rt = await k.call("ventas", C.rateAction, [plus(-1)]);
  k.check("rateAction", rt.value?.data?.rate > 0 && rt.value.data.estimated === true, JSON.stringify(rt.value));
  const cs = await k.call("admin", C.calendarSettingsAction, []);
  await k.call("ventas", C.calendarSettingsAction, [], { fails: /[Pp]ermiso/ });
  const settings = { deadlineMinutes: 1080, trackingStartDate: plus(-30), holidays: [{ date: plus(10), label: "Aniversario" }], sellers: (cs.value?.data?.sellers ?? []).map((s: Any) => ({ userId: s.id, workDays: s.id === v ? [1, 2, 3] : s.workDays, active: s.active })) };
  await k.call("admin", C.saveCalendarSettingsAction, [settings]);
  const cs2 = (await k.call("admin", C.calendarSettingsAction, [])).value?.data;
  k.check("saveCalendarSettingsAction", cs2?.deadlineMinutes === 1080 && cs2.holidays.length === 1 && cs2.sellers.find((s: Any) => s.id === v)?.workDays.join() === "1,2,3", JSON.stringify(cs2)?.slice(0, 200));
  await k.call("admin", C.saveCalendarSettingsAction, [{ ...settings, deadlineMinutes: 2000 }], { fails: /Hora límite/ });
  await k.call("ventas", C.saveCalendarSettingsAction, [settings], { fails: /[Pp]ermiso/ });
  await k.call("ventas2", C.deleteCampaignAction, [c.id], { fails: /tus campañas/ });
  await k.call("ventas", C.deleteCampaignAction, [c.id]);
  k.check("deleteCampaignAction", (await db.campaign.count()) === 0 && (await db.campaignDaily.count()) === 0, "quedaron días");

  // ───────── Flipper: catálogo del administrador y cotización del vendedor
  const st = Engine.defaultState(), cl = Engine.demoClient(), sfx = k.org.slug;
  cl.id = `cl_${sfx}`; st.clients.push(cl);
  const boss = await persona(k, "jefeflipper", ["flipper.*"]);
  const internal = { team: Engine.defaultTeam(), capProfiles: Engine.defaultCapProfiles(), costs: {}, notes: {} };
  await k.call("nadie", F.saveFlipper, [{ draft: null }], { fails: /[Pp]ermiso/ });
  await k.call(boss, F.saveFlipper, [{ settings: { settings: { ...st.settings, team: undefined }, catalog: st.catalog, counters: { quote: 0 } }, internal }]);
  const q = Engine.newQuote(st, cl);
  q.id = `q_${sfx}`; q.number = "ORK-2026-0001";
  for (const id of ["cap_tech", "cap_design"]) Engine.newLine(q, st.catalog.find((x: Any) => x.id === id), { mode: "shared", brandIds: cl.brands.map((b: Any) => b.id) });
  const s1 = await k.call("ventas", F.saveFlipper, [{ clients: { upsert: [cl], remove: [] }, quotes: { upsert: [q], remove: [] }, counters: { quote: 1 } }]);
  const fq = await db.flipperQuote.findUniqueOrThrow({ where: { id: q.id } });
  k.check("saveFlipper", eq(fq.net, 8_096_000) && fq.number === "ORK-2026-0001", `neto ${fq.net}: 8.800.000 − 8 % = 8.096.000`);
  const ver = s1.value?.result?.versions?.quotes?.[q.id];
  await k.call("ventas", F.saveFlipper, [{ quotes: { upsert: [{ ...q, name: "Editada" }], remove: [] }, versions: { quotes: { [q.id]: ver } } }]);
  const cf = await k.call("ventas", F.saveFlipper, [{ quotes: { upsert: [{ ...q, name: "Pisada" }], remove: [] }, versions: { quotes: { [q.id]: ver } } }], { fails: /cotización|otra persona/i });
  k.check("saveFlipper", cf.value?.conflict === true && (await db.flipperQuote.findUniqueOrThrow({ where: { id: q.id } })).data !== null && ((await db.flipperQuote.findUniqueOrThrow({ where: { id: q.id } })).data as Any).name === "Editada", "dos personas a la vez: se pisó el cambio");
  await k.call("ventas", F.saveFlipper, [{ settings: { settings: {}, catalog: [], counters: {} } }], { fails: /administrador/ });
  await k.call("ventas", F.saveFlipper, [{ internal }], { fails: /interna/ });
  await k.call("ventas", F.saveFlipper, [{ quotes: { upsert: [{ ...q, status: "Aprobada" }], remove: [] } }], { fails: /aprobar/ });
  await k.call("ventas", F.saveFlipper, [{ quotes: { upsert: [{ ...q, discounts: [{ id: "d1", type: "pct", value: 90, scope: "all", reason: "x" }] }], remove: [] } }], { fails: /máximo permitido/ });
  await k.call("ventas", F.saveFlipper, [{ draft: { ...q, id: `d_${sfx}` } }]);
  const sv = await k.run("ventas", async () => loadFlipper(await k.ctx("ventas"))) as Any;
  k.check("saveFlipper", sv.state.draft?.id === `d_${sfx}` && sv.state.settings.team === undefined && sv.state.clients.length === 1, "el vendedor ve costos o perdió su borrador");
  await k.call("ajeno", F.saveFlipper, [{ quotes: { upsert: [], remove: [q.id] }, clients: { upsert: [], remove: [cl.id] } }]);
  k.check("saveFlipper", !!(await db.flipperQuote.findUnique({ where: { id: q.id } })) && !!(await db.flipperClient.findUnique({ where: { id: cl.id } })), "otra empresa borró una cotización");
  await k.call(boss, F.saveFlipper, [{ quotes: { upsert: [{ ...q, name: "Editada", status: "Aprobada" }], remove: [] } }]);
  k.check("saveFlipper", (await db.flipperQuote.findUniqueOrThrow({ where: { id: q.id } })).status === "Aprobada", "aprobar");
  await k.call(boss, F.saveFlipper, [{ quotes: { upsert: [], remove: [q.id] } }]);
  k.check("saveFlipper", !(await db.flipperQuote.findUnique({ where: { id: q.id } })), "borrar");
}
