import { randomUUID } from "node:crypto";
import { type Kit, load, plus } from "./kit";
import { eq, persona } from "./caja";
import { createCustomer } from "@/lib/apps/crm";
import { createProduct } from "@/lib/apps/inventory";
import { validateTransfer } from "@/lib/apps/stock";
import { executeTransition } from "@/lib/core/workflow";
import { decideApproval } from "@/lib/core/approvals";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const idOf = (redirect?: string) => (redirect ?? "").split("/").pop()!.split("?")[0];
/** Totales a mano: precio neto redondeado, base por línea e IVA por línea. */
const totals = (rows: { q: number; p: number; d?: number; iva: number }[], g = 0) => {
  let sub = 0, tax = 0;
  for (const l of rows) { const net = r2(l.p * (1 - (l.d ?? 0) / 100) * (1 - g / 100)), base = r2(l.q * net); sub += base; tax += r2(base * l.iva / 100); }
  return { sub: r2(sub), tax: r2(tax), total: r2(sub + tax) };
};

export async function run(k: Kit) {
  const Q = await load("app/(app)/sales/actions.ts"), O = await load("app/(app)/sales/order-actions.ts"), C = await load("app/(app)/sales/config-actions.ts");
  const T = await load("app/(app)/sales/payment-term-actions.ts"), S = await load("app/(app)/sales/calculator/actions.ts");
  const [p0, p1, p2] = k.goods, db = k.db;
  const cli = await createCustomer(k.sys, { name: "Cliente ventas", taxId: "901777001", email: "ventas-cli@ejemplo.local", phone: "3009998877", ownerId: k.users.ventas.id });
  const otherCli = await k.other.db.customer.create({ data: { organizationId: k.other.org.id, name: "De otra empresa" } });
  const line = (p: Any, quantity: number, x: object = {}) => ({ kind: "PRODUCT", productId: p.id, description: p.name, quantity, unitPrice: n(p.price), discountPct: 0, taxRate: n(p.taxRate), ...x });

  // ───────── Equipos
  const team = { name: "Equipo norte", leaderId: k.users.gerente.id, monthlyTarget: "25.000.000", memberIds: [k.users.ventas.id] };
  await k.act("gerente", C.upsertTeam, team);
  const tm = await db.salesTeam.findFirstOrThrow({ where: { name: "Equipo norte" } });
  k.check("upsertTeam", eq(tm.monthlyTarget, 25_000_000) && tm.memberIds.length === 2 && tm.active, `meta ${tm.monthlyTarget}, miembros ${tm.memberIds.length}`);
  await k.act("gerente", C.upsertTeam, { ...team, id: tm.id, monthlyTarget: "1.500.000,50" });
  // El formulario de edición trae la meta como la escribe la pantalla: Number(meta) → 1500000.5
  const shown = String(Number((await db.salesTeam.findUniqueOrThrow({ where: { id: tm.id } })).monthlyTarget));
  await k.act("gerente", C.upsertTeam, { ...team, id: tm.id, monthlyTarget: shown });
  k.check("upsertTeam", eq((await db.salesTeam.findUniqueOrThrow({ where: { id: tm.id } })).monthlyTarget, 1_500_000.5), `volver a guardar sin tocar la meta (1500000.5) la dejó en ${(await db.salesTeam.findUniqueOrThrow({ where: { id: tm.id } })).monthlyTarget}`);
  await k.act("gerente", C.toggleTeam, { id: tm.id });
  await k.act("gerente", C.upsertTeam, { ...team, id: tm.id, name: "Equipo norte 2" });
  k.check("upsertTeam", !(await db.salesTeam.findUniqueOrThrow({ where: { id: tm.id } })).active, "editar el nombre de un equipo archivado lo reactivó");
  await db.salesTeam.update({ where: { id: tm.id }, data: { active: false } });
  await k.act("gerente", C.toggleTeam, { id: tm.id });
  k.check("toggleTeam", (await db.salesTeam.findUniqueOrThrow({ where: { id: tm.id } })).active, "debía quedar activo");
  await k.act("gerente", C.upsertTeam, { ...team, name: "" }, { fails: /nombre del equipo/ });
  await k.act("gerente", C.upsertTeam, { ...team, name: "X", memberIds: [k.users.ajeno.id] }, { fails: /no pertenecen/ });
  await k.act("ventas", C.upsertTeam, team, { fails: /[Pp]ermiso/ });
  await k.act("ajeno", C.toggleTeam, { id: tm.id }, { fails: /encontr/i });

  // ───────── Métodos de entrega
  await k.act("gerente", C.upsertDelivery, { name: "Domicilio", price: "12.500,50", taxRate: 19, freeOver: "300.000" });
  const dm = await db.deliveryMethod.findFirstOrThrow({ where: { name: "Domicilio" } });
  k.check("upsertDelivery", eq(dm.price, 12_500.5) && eq(dm.freeOver, 300_000), `${dm.price} / ${dm.freeOver}`);
  await k.act("gerente", C.upsertDelivery, { name: "Recoge", price: "0", taxRate: 0, freeOver: "" });
  await k.act("gerente", C.upsertDelivery, { name: "Malo", price: "abc", taxRate: 19 }, { fails: /Precio inválido/ });
  await k.act("ventas", C.upsertDelivery, { name: "Mío", price: "1", taxRate: 19 }, { fails: /[Pp]ermiso/ });
  await k.act("gerente", C.toggleDelivery, { id: dm.id });
  k.check("toggleDelivery", !(await db.deliveryMethod.findUniqueOrThrow({ where: { id: dm.id } })).active, "debía quedar inactivo");
  await k.act("ajeno", C.toggleDelivery, { id: dm.id }, { fails: /encontr/i });

  // ───────── Descuento máximo
  await k.act("gerente", O.saveSalesControls, { maxDiscountPct: "12.5" });
  k.check("saveSalesControls", (await import("@/lib/core/prisma")).prisma && ((await (await import("@/lib/core/prisma")).prisma.organization.findUniqueOrThrow({ where: { id: k.org.id } })).settings as Any).sales.maxDiscountPct === 12.5, "no quedó en 12,5 %");
  await k.act("gerente", O.saveSalesControls, { maxDiscountPct: "10" });
  await k.act("gerente", O.saveSalesControls, { maxDiscountPct: "101" }, { fails: /0 a 100/ });
  await k.act("ventas", O.saveSalesControls, { maxDiscountPct: "90" }, { fails: /[Pp]ermiso/ });

  // ───────── Listas de precios
  await k.act("gerente", O.savePricelist, { name: "Mayorista", currency: "COP" });
  const pl = await db.pricelist.findFirstOrThrow({ where: { name: "Mayorista" } });
  await k.act("gerente", O.savePricelist, { op: "list", pricelistId: pl.id, validFrom: plus(-1), validTo: plus(30) });
  const item = (x: object) => k.act("gerente", O.savePricelist, { op: "item", pricelistId: pl.id, productId: "", category: "", minQty: "", discountPct: "", fixedPrice: "", ...x });
  await item({ discountPct: "5" });                                     // general: −5 %
  await item({ productId: p0.id, minQty: 10, fixedPrice: "9000.5" });   // P0 desde 10
  await item({ productId: p0.id, minQty: 50, fixedPrice: "8000" });     // P0 desde 50
  await item({ productId: p1.id, discountPct: "12.5" });
  k.check("savePricelist", (await db.pricelist.findUniqueOrThrow({ where: { id: pl.id }, include: { items: true } })).items.length === 4, "debían quedar 4 reglas");
  await k.act("gerente", O.savePricelist, { op: "item", pricelistId: pl.id }, { fails: /precio fijo o descuento/ });
  await k.act("gerente", O.savePricelist, { op: "item", pricelistId: pl.id, fixedPrice: "1", discountPct: "1" }, { fails: /no los dos/ });
  await k.act("gerente", O.savePricelist, { op: "list", pricelistId: pl.id, validFrom: plus(5), validTo: plus(1) }, { fails: /antes de empezar/ });
  await k.act("gerente", O.savePricelist, { name: "" }, { fails: /obligatorio/ });
  await k.act("ventas", O.savePricelist, { name: "Mía" }, { fails: /[Pp]ermiso/ });
  await k.act("ajeno", O.savePricelist, { op: "delete-item", pricelistId: pl.id, itemId: "x" }, { fails: /no encontrada/ });
  await item({ category: "Temporal", discountPct: "1" });
  const tmp = await db.pricelist.findUniqueOrThrow({ where: { id: pl.id }, include: { items: { where: { category: "Temporal" } } } });
  await k.act("gerente", O.savePricelist, { op: "delete-item", pricelistId: pl.id, itemId: tmp.items[0].id });
  k.check("savePricelist", (await db.pricelist.findUniqueOrThrow({ where: { id: pl.id }, include: { items: true } })).items.length === 4, "debía borrarse solo la regla elegida");

  // ───────── Condiciones de pago
  const half = JSON.stringify([{ percent: 50, trigger: "order", days: 0 }, { percent: 50, trigger: "delivery", days: 15 }]);
  await k.act("gerente", T.savePaymentTermAction, { name: "50/50", lines: half, description: "Acordado" });
  const term = await db.paymentTerm.findFirstOrThrow({ where: { name: "50/50" } });
  await k.act("gerente", T.savePaymentTermAction, { name: "Solo para cliente", lines: half, customerId: cli.id, makeCustomerDefault: true });
  const own = await db.paymentTerm.findFirstOrThrow({ where: { customerId: cli.id } });
  const ct = await k.call("ventas", T.customerDefaultTerm, [cli.id]);
  k.check("customerDefaultTerm", ct.value === own.id, `esperaba el escenario del cliente y dio ${ct.value}`);
  await k.act("gerente", T.savePaymentTermAction, { name: "Malo", lines: JSON.stringify([{ percent: 60, trigger: "order", days: 0 }]) }, { fails: /100/ });
  await k.act("ventas", T.savePaymentTermAction, { name: "Mío", lines: half }, { fails: /[Pp]ermiso/ });
  await k.act("ventas", T.setCustomerTermAction, { customerId: cli.id, termId: term.id });
  k.check("setCustomerTermAction", (await db.customer.findUniqueOrThrow({ where: { id: cli.id } })).paymentTermId === term.id, "no cambió");
  await k.act("ventas", T.setCustomerTermAction, { customerId: k.customers[0].id, termId: own.id }, { fails: /no disponible/ });
  await k.act("gerente", T.archivePaymentTermAction, { id: own.id });
  k.check("archivePaymentTermAction", !(await db.paymentTerm.findUniqueOrThrow({ where: { id: own.id } })).active, "debía archivarse");

  // ───────── Cotización: secciones, línea libre, descuentos de línea y global, lista de precios
  const free = { kind: "PRODUCT", productId: null, description: "Instalación", quantity: 1, unitPrice: 33_333.33, discountPct: 0, taxRate: 5 };
  const base = { customerId: cli.id, validUntil: plus(20), paymentTermId: term.id, pricelistId: pl.id, terms: "Entrega en 5 días", notes: "Nota interna", teamId: tm.id, paymentMethod: "Transferencia", channel: "WhatsApp", customerPoRef: "OC-1", deliveryPlace: "Bogotá", deliveryTime: "5 días", globalDiscountPct: "3" };
  const L = [{ kind: "SECTION", description: "Equipos" }, line(p0, 12, { discountPct: 2 }), line(p1, 3), line(p2, 1), { kind: "NOTE", description: "Incluye guía" }, free];
  const want = totals([{ q: 12, p: 9000.5, d: 2, iva: 19 }, { q: 3, p: 17_500, iva: 19 }, { q: 1, p: 28_500, iva: 19 }, { q: 1, p: 33_333.33, iva: 5 }], 3);
  const q1 = await k.act("ventas", Q.saveQuote, { ...base, lines: JSON.stringify(L) });
  const qid = idOf(q1.redirect), quote = () => db.quote.findUniqueOrThrow({ where: { id: qid }, include: { lines: { orderBy: { position: "asc" } } } });
  let q = await quote();
  k.check("saveQuote", eq(q.subtotal, want.sub) && eq(q.tax, want.tax) && eq(q.total, want.total), `quedó ${q.subtotal}+${q.tax}=${q.total}; esperaba ${want.sub}+${want.tax}=${want.total}`);
  k.check("saveQuote", q.lines.length === 6 && q.terms === base.terms && q.notes === base.notes && q.teamId === tm.id && q.customerPoRef === "OC-1" && !q.approvalReasons && q.status === "draft", `estado ${q.status}, motivos ${q.approvalReasons}`);
  await k.act("ventas", Q.saveQuote, { ...base, lines: "[]" }, { fails: /al menos un producto/ });
  await k.act("ventas", Q.saveQuote, { ...base, customerId: "", lines: JSON.stringify(L) }, { fails: /[Cc]liente/ });
  await k.act("ventas", Q.saveQuote, { ...base, customerId: otherCli.id, lines: JSON.stringify(L) }, { fails: /Cliente no encontrado/ });
  await k.act("ventas", Q.saveQuote, { ...base, paymentTermId: own.id, customerId: k.customers[0].id, lines: JSON.stringify(L) }, { fails: /otro cliente/ });
  await k.act("ventas", Q.saveQuote, { ...base, lines: JSON.stringify([line(p0, -1)]) }, { fails: /[Cc]antidad/ });
  await k.act("ventas", Q.saveQuote, { ...base, lines: JSON.stringify([{ ...free, taxRate: 7 }]) }, { fails: /0, 5 o 19/ });
  await k.act("lector", Q.saveQuote, { ...base, lines: JSON.stringify(L) }, { fails: /[Pp]ermiso/ });
  await k.act("ajeno", Q.saveQuote, { ...base, id: qid, lines: JSON.stringify(L) }, { fails: /no encontrad/ });
  // Editar: borra términos y notas; el resto no cambia
  await k.act("ventas", Q.saveQuote, { ...base, id: qid, terms: "", notes: "", lines: JSON.stringify(L) });
  q = await quote();
  k.check("saveQuote", eq(q.total, want.total) && q.lines.length === 6 && q.channel === "WhatsApp", `editar cambió el total a ${q.total}`);
  k.check("saveQuote", !q.terms && !q.notes, `la persona borró condiciones y notas y siguen: «${q.terms}» / «${q.notes}»`);

  // Vendedor limitado a lo suyo: ni edita, ni comparte, ni copia lo de otra persona, ni vende a clientes ajenos
  const lim = await persona(k, "limitado", ["sales.quotes.read", "sales.quotes.write", "crm.customers.read", "scope:own:sales"]);
  await k.act(lim, Q.saveQuote, { ...base, id: qid, lines: JSON.stringify(L) }, { fails: /no encontrad/ });
  await k.act(lim, Q.saveQuote, { ...base, lines: JSON.stringify(L) }, { fails: /Cliente no encontrado/ });
  await k.act(lim, Q.saveAsTemplate, { id: qid, name: "Ajena" }, { fails: /no encontrada/ });
  await k.call(lim, Q.shareQuoteAction, [qid, "link"], { fails: /no encontrada/ });
  await k.act(lim, T.setCustomerTermAction, { customerId: cli.id, termId: "" }, { fails: /no encontrado/ });
  k.check("rewardsOf", ((await k.call(lim, Q.rewardsOf, [cli.id])).value ?? []).length === 0, "ve recompensas de un cliente ajeno");

  // ───────── Programas: puntos, cupón, código y tarjeta regalo
  const mkProg = async (x: Any) => { const r = await k.act("gerente", C.createProgram, { discountMode: "pct", discount: "", code: "", ...x }); return db.loyaltyProgram.findUniqueOrThrow({ where: { id: idOf(r.redirect) } }); };
  const pts = await mkProg({ name: "Puntos V", type: "loyalty" }), promo = await mkProg({ name: "Promo V", type: "promo_code", discount: "7,5", code: "VERANO" });
  const coup = await mkProg({ name: "Cupón V", type: "coupons", discountMode: "fixed", discount: "15.000" }), gift = await mkProg({ name: "Regalo V", type: "gift_card" });
  k.check("createProgram", eq(promo.discountPct, 7.5) && eq(coup.discountFixed, 15_000), `${promo.discountPct} % / ${coup.discountFixed}`);
  await k.act("gerente", C.createProgram, { name: "Repetido", type: "promo_code", discountMode: "pct", discount: "5", code: "verano" }, { fails: /ya existe/ });
  await k.act("gerente", C.createProgram, { name: "Sin descuento", type: "coupons", discountMode: "pct", discount: "" }, { fails: /descuento/ });
  await k.act("ventas", C.createProgram, { name: "Mío", type: "gift_card" }, { fails: /[Pp]ermiso/ });
  // Guardar de nuevo sin cambiar nada, con los valores tal como los pinta la pantalla: Number(valor)
  const again = (p: Any, x: object = {}) => ({ id: p.id, type: p.type, name: p.name, active: true, pos: true, discountMode: p.discountFixed !== null ? "fixed" : "pct", discount: String(Number(p.discountPct ?? p.discountFixed ?? 0)), code: p.code ?? "", minAmount: Number(p.minAmount) || "", validFrom: "", validUntil: "", earnPoints: String(Number(p.earnPoints)), earnPerAmount: String(Number(p.earnPerAmount)), pointValue: String(Number(p.pointValue)), minRedeem: String(Number(p.minRedeem)), ...x });
  const prog = (id: string) => db.loyaltyProgram.findUniqueOrThrow({ where: { id } });
  await k.act("gerente", C.updateProgram, again(promo));
  k.check("updateProgram", eq((await prog(promo.id)).discountPct, 7.5), `volver a guardar un código de 7,5 % sin tocarlo lo dejó en ${(await prog(promo.id)).discountPct} %`);
  await db.loyaltyProgram.update({ where: { id: promo.id }, data: { discountPct: 7.5 } });
  await k.act("gerente", C.updateProgram, again(pts, { earnPerAmount: "10.000", pointValue: "2,5", minRedeem: "2" }));
  await k.act("gerente", C.updateProgram, again(await prog(pts.id)));
  k.check("updateProgram", eq((await prog(pts.id)).pointValue, 2.5) && eq((await prog(pts.id)).earnPerAmount, 10_000), `volver a guardar un punto de $2,5 lo dejó en $${(await prog(pts.id)).pointValue}`);
  await db.loyaltyProgram.update({ where: { id: pts.id }, data: { pointValue: 1.2 } });
  await k.act("ajeno", C.updateProgram, again(pts), { fails: /encontr/i });
  await k.act("gerente", C.makeCards, { programId: coup.id, count: 3, customerId: cli.id, expiresAt: plus(10) });
  await k.act("gerente", C.makeCards, { programId: gift.id, count: 1, amount: "50.000", customerId: "", expiresAt: "" });
  await k.act("gerente", C.makeCards, { programId: gift.id, count: 1, amount: "" }, { fails: /saldo/ });
  await k.act("gerente", C.makeCards, { programId: coup.id, count: 501 }, { fails: /500/ });
  await k.act("ventas", C.makeCards, { programId: gift.id, count: 1, amount: "9" }, { fails: /[Pp]ermiso/ });
  const cc = await db.loyaltyCard.findMany({ where: { programId: coup.id } }), gc = await db.loyaltyCard.findFirstOrThrow({ where: { programId: gift.id } });
  k.check("makeCards", cc.length === 3 && eq(gc.points, 50_000), `${cc.length} cupones, regalo ${gc.points}`);
  // Importar: como lo escribe una persona en Colombia y como lo exporta Odoo (1250.0)
  await k.act("gerente", C.importProgramCards, { programId: pts.id, text: `código;cliente;puntos\nIMP-1;901777001;1.250\nIMP-2;ventas-cli@ejemplo.local;300,5\nIMP-3;;1250.0` });
  const imp = async (code: string) => (await db.loyaltyCard.findFirst({ where: { code } }))?.points;
  k.check("importProgramCards", eq(await imp("IMP-1"), 1250) && eq(await imp("IMP-2"), 300.5), `${await imp("IMP-1")} / ${await imp("IMP-2")}`);
  k.check("importProgramCards", eq(await imp("IMP-3"), 1250), `1250.0 puntos (exportado de Odoo) entró como ${await imp("IMP-3")}`);
  await k.act("ventas", C.importProgramCards, { programId: pts.id, text: "A;;1" }, { fails: /[Pp]ermiso/ });
  const pc = await db.loyaltyCard.findFirstOrThrow({ where: { code: "IMP-1" } });
  const setPts = (v: number) => db.loyaltyCard.update({ where: { id: pc.id }, data: { points: v } });
  await setPts(10);
  await k.act("gerente", C.adjustPoints, { cardId: pc.id, delta: "-3", reason: "Corrección" });
  k.check("adjustPoints", eq(await imp("IMP-1"), 7), `10 − 3 = 7 y quedó ${await imp("IMP-1")}`);
  await k.act("gerente", C.adjustPoints, { cardId: pc.id, delta: "0.5", reason: "Medio punto" });
  k.check("adjustPoints", eq(await imp("IMP-1"), 7.5), `sumar 0.5 a 7 dejó ${await imp("IMP-1")}`);
  await k.act("gerente", C.adjustPoints, { cardId: pc.id, delta: "-99999", reason: "Todo" }, { fails: /negativo/ });
  await k.act("gerente", C.adjustPoints, { cardId: pc.id, delta: "1", reason: "" }, { fails: /motivo/ });
  await setPts(7);

  // ───────── Recompensas en la cotización
  const doc = { customerId: cli.id, subtotal: 100_000, total: 119_000, taxRate: 19 };
  const rp = await k.call("ventas", Q.quoteReward, [doc, { code: "verano" }]);
  k.check("quoteReward", eq(rp.value?.line?.unitPrice, -7_500), `7,5 % de 100.000 y dio ${rp.value?.line?.unitPrice}`);
  await k.call("ventas", Q.quoteReward, [doc, { code: "NOEXISTE" }], { fails: /no existe/ });
  await k.call("ventas", Q.quoteReward, [{ ...doc, customerId: "" }, { code: "VERANO" }], { fails: /elige el cliente/ });
  await k.call("ventas", Q.quoteReward, [{ ...doc, customerId: k.customers[0].id }, { code: cc[0].code }], { fails: /otro cliente/ });
  const rc = await k.call("ventas", Q.quoteReward, [doc, { code: cc[0].code }]);
  const rw = await k.call("ventas", Q.rewardsOf, [cli.id]);
  k.check("rewardsOf", rw.value?.some((x: Any) => x.code === "IMP-1"), "no ofrece los puntos del cliente");
  const rk = await k.call("ventas", Q.quoteReward, [doc, { cardId: pc.id }]);
  k.check("quoteReward", eq(rk.value?.line?.unitPrice, -8.4) && n(rk.value?.line?.rewardPoints) <= 7, `7 puntos × $1,2 = $8,4 usan 7 puntos y pide ${rk.value?.line?.rewardPoints}`);
  const order = (x: Any = {}) => ({ clientKey: randomUUID(), customerId: cli.id, ownerId: "", warehouseId: k.wh.id, pricelistId: "", paymentTermId: "", commitmentAt: plus(5), paymentMethod: "Crédito", channel: "Otro", campaignId: "", customerPoRef: "", deliveryPlace: "", deliveryTime: "", globalDiscountPct: "", taxMode: "", ...x, lines: JSON.stringify(x.lines ?? [line(p0, 2)]) });

  // ───────── Compartir, plantilla y paso a pedido
  const sh = await k.call("ventas", Q.shareQuoteAction, [qid, "whatsapp"]);
  k.check("shareQuoteAction", (await quote()).status === "sent" && /wa\.me\/573009998877/.test(sh.value?.wa ?? "") && /\/f\/q\//.test(sh.value?.url ?? ""), `${(await quote()).status} ${sh.value?.wa?.slice(0, 40)}`);
  await k.call("ajeno", Q.shareQuoteAction, [qid, "link"], { fails: /no encontrada/ });
  await k.act("ventas", Q.saveAsTemplate, { id: qid, name: "Plantilla V" });
  const tpl = await db.quoteTemplate.findFirstOrThrow({ where: { name: "Plantilla V" } });
  await k.act("ventas", C.upsertTemplate, { id: tpl.id, name: "Plantilla V2", validityDays: 45, terms: "Nuevas" });
  const tpl2 = await db.quoteTemplate.findUniqueOrThrow({ where: { id: tpl.id } });
  k.check("upsertTemplate", (tpl2.lines as Any[]).length === 6 && tpl2.validityDays === 45, "editar la plantilla perdió líneas");
  await k.act("ventas", C.upsertTemplate, { name: "Vacía", validityDays: 30 }, { fails: /al menos una línea/ });
  await k.act("ventas", C.upsertTemplate, { id: tpl.id, name: "V", validityDays: 0 }, { fails: /1 a 365/ });
  await k.act("ajeno", C.deleteTemplate, { id: tpl.id }, { fails: /encontr/i });
  await k.act("ventas", C.deleteTemplate, { id: tpl.id });
  k.check("deleteTemplate", !(await db.quoteTemplate.findUnique({ where: { id: tpl.id } })), "sigue");
  const vend = await k.ctx("ventas"), jefe = await k.ctx("gerente");
  const wf = await db.workflow.findFirstOrThrow({ where: { entityType: "quote" }, include: { transitions: true } });
  const move = (from: string, to: string) => k.run("ventas", () => executeTransition(vend, "quote", qid, wf.transitions.find((t) => t.fromKey === from && t.toKey === to)!.id));
  await move("sent", "approved");
  await k.act("ventas", Q.saveQuote, { ...base, id: qid, lines: JSON.stringify(L) }, { fails: /borrador o enviadas/ });
  await move("approved", "converted");
  const so = await db.salesOrder.findFirstOrThrow({ where: { quoteId: qid }, include: { lines: true } });
  k.check("saveQuote", eq(so.total, want.total) && eq(so.subtotal, want.sub) && so.status === "confirmed" && so.lines.length === 6, `el pedido quedó en ${so.total} (${so.status}); la cotización en ${want.total}`);

  // ───────── Pedido directo: total, puntos, entrega única y doble clic
  await db.loyaltyProgram.update({ where: { id: pts.id }, data: { pointValue: 10 } });
  const cli2 = await createCustomer(k.sys, { name: "Cliente puntos", ownerId: k.users.ventas.id });
  const od = order({ customerId: cli2.id, globalDiscountPct: "5", lines: [line(p0, 7, { discountPct: 3.3 }), line(p2, 2)] });
  const w2 = totals([{ q: 7, p: 10_000, d: 3.3, iva: 19 }, { q: 2, p: 30_000, iva: 19 }], 5);
  const r1 = await k.act("ventas", O.saveSalesOrder, od), soid = idOf(r1.redirect);
  const get = (id: string) => db.salesOrder.findUniqueOrThrow({ where: { id } });
  const s1 = await get(soid);
  k.check("saveSalesOrder", eq(s1.subtotal, w2.sub) && eq(s1.tax, w2.tax) && eq(s1.total, w2.total) && s1.status === "confirmed", `${s1.subtotal}+${s1.tax}=${s1.total} (${s1.status}); esperaba ${w2.total}`);
  const pointsOf = async () => n((await db.loyaltyCard.findFirst({ where: { programId: pts.id, customerId: cli2.id } }))?.points);
  k.check("saveSalesOrder", (await pointsOf()) === Math.floor(w2.total / 10_000), `puntos ${await pointsOf()}, esperaba ${Math.floor(w2.total / 10_000)}`);
  const r1b = await k.act("ventas", O.saveSalesOrder, od);
  k.check("saveSalesOrder", idOf(r1b.redirect) === soid && (await db.salesOrder.count({ where: { customerId: cli2.id } })) === 1 && (await pointsOf()) === Math.floor(w2.total / 10_000), "el doble clic duplicó pedido o puntos");
  const deliveries = () => db.transfer.findMany({ where: { sourceType: "sales_order", sourceId: soid } });
  await k.act("ventas", O.soAction, { id: soid, op: "delivery" });
  k.check("soAction", (await deliveries()).length === 1, `entregas ${(await deliveries()).length}`);
  await k.run("bodega", async () => validateTransfer(await k.ctx("bodega"), (await deliveries())[0].id));
  const dl = await k.act("ventas", O.soAction, { id: soid, op: "delivery" });
  k.check("soAction", /nada pendiente/.test(dl.ok ?? ""), dl.ok);
  await k.act("ventas", O.soAction, { id: soid, op: "invoice" }, { fails: /[Pp]ermiso/ });
  await k.act("finanzas", O.soAction, { id: soid, op: "invoice" });
  const inv = await db.invoice.findMany({ where: { salesOrderId: soid } });
  k.check("soAction", inv.length === 1 && eq(inv[0].total, w2.total) && eq(inv[0].tax, w2.tax), `factura ${inv.map((i) => i.total)}; pedido ${w2.total}`);
  await k.act("finanzas", O.soAction, { id: soid, op: "invoice" }, { fails: /factur|pendiente/i });
  await k.act("ajeno", O.soAction, { id: soid, op: "delivery" }, { fails: /no encontrado/ });
  await k.act("ventas", O.saveSalesOrder, order({ lines: [] }), { fails: /línea/ });
  await k.act("ventas", O.saveSalesOrder, order({ customerId: "" }), { fails: /Cliente/ });
  await k.act("ventas", O.saveSalesOrder, order({ ownerId: k.users.ajeno.id }), { fails: /Vendedor/ });
  await k.act("ventas", O.saveSalesOrder, order({ globalDiscountPct: "120" }), { fails: /0 a 100/ });
  await k.act("lector", O.saveSalesOrder, order(), { fails: /[Pp]ermiso/ });
  const ex = await k.act("ventas", O.saveSalesOrder, order({ customerId: cli2.id, taxMode: "exempt" }));
  k.check("saveSalesOrder", eq((await get(idOf(ex.redirect))).tax, 0) && eq((await get(idOf(ex.redirect))).total, 20_000), "pedido sin IVA");

  // Descuento sobre el máximo: por aprobar, sin entrega ni puntos hasta que lo aprueben
  const before = await pointsOf();
  const hi = idOf((await k.act("ventas", O.saveSalesOrder, order({ customerId: cli2.id, lines: [line(p1, 4, { discountPct: 25 })] }))).redirect);
  k.check("saveSalesOrder", (await get(hi)).status === "to_approve" && !(await db.transfer.count({ where: { sourceId: hi } })) && (await pointsOf()) === before, `25 % de descuento quedó ${(await get(hi)).status}`);
  await k.act("ventas", O.soAction, { id: hi, op: "delivery" }, { fails: /confirmados/ });
  const ap = async (id: string) => (await db.approval.findFirstOrThrow({ where: { entityId: id, status: "PENDING" } })).id;
  await k.run("gerente", async () => decideApproval(jefe, await ap(hi), true));
  k.check("saveSalesOrder", (await get(hi)).status === "confirmed" && (await db.transfer.count({ where: { sourceId: hi } })) === 1 && (await pointsOf()) === before + 7, `aprobado: ${(await get(hi)).status}, puntos ${await pointsOf()} (esperaba ${before + 7})`);
  const low = idOf((await k.act("ventas", O.saveSalesOrder, order({ customerId: cli2.id, lines: [line(p1, 1, { unitPrice: 15_000 })] }))).redirect);
  k.check("saveSalesOrder", /por debajo de la lista/.test((await get(low)).approvalReasons ?? ""), "precio bajo la lista sin aprobación");

  // Cupo exacto: 119.000 cabe en 119.000; un peso más, no
  const cr = await createCustomer(k.sys, { name: "Cliente con cupo", ownerId: k.users.ventas.id });
  await db.customer.update({ where: { id: cr.id }, data: { creditLimit: 119_000 } });
  const c1 = idOf((await k.act("ventas", O.saveSalesOrder, order({ customerId: cr.id, lines: [line(p0, 10)] }))).redirect);
  const c2 = idOf((await k.act("ventas", O.saveSalesOrder, order({ customerId: cr.id, lines: [{ ...free, unitPrice: 1, taxRate: 0 }] }))).redirect);
  k.check("saveSalesOrder", (await get(c1)).status === "confirmed" && (await get(c2)).status === "to_approve" && /Supera el cupo/.test((await get(c2)).approvalReasons ?? ""), `cupo: ${(await get(c1)).status} / ${(await get(c2)).status}`);

  // Cartera vencida: aunque haya cupo, el pedido espera aprobación
  await db.customer.update({ where: { id: cr.id }, data: { creditLimit: 9_000_000 } });
  await k.run("bodega", async () => validateTransfer(await k.ctx("bodega"), (await db.transfer.findFirstOrThrow({ where: { sourceId: c1 } })).id));
  await k.act("finanzas", O.soAction, { id: c1, op: "invoice" });
  await db.invoice.updateMany({ where: { salesOrderId: c1 }, data: { dueDate: new Date(`${plus(-5)}T05:00:00Z`) } });
  const c3 = idOf((await k.act("ventas", O.saveSalesOrder, order({ customerId: cr.id }))).redirect);
  k.check("saveSalesOrder", (await get(c3)).status === "to_approve" && /vencidas por/.test((await get(c3)).approvalReasons ?? ""), `mora: ${(await get(c3)).status} ${(await get(c3)).approvalReasons}`);

  // Combo: se cobra su precio y se despachan los componentes (2 de P0 y 1 de P1 por combo)
  const combo = await createProduct(k.sys, { sku: "CMB-V", name: "Combo V", kind: "COMBO", price: 35_000.5, cost: 0, stock: 0 });
  await db.bom.create({ data: { organizationId: k.org.id, productId: combo.id, type: "KIT", quantity: 1, code: "COMBO", lines: { create: [{ componentId: p0.id, quantity: 2 }, { componentId: p1.id, quantity: 1 }] } } });
  const st = async (id: string) => n((await db.product.findUniqueOrThrow({ where: { id } })).stock), [a0, a1] = [await st(p0.id), await st(p1.id)];
  const co = idOf((await k.act("ventas", O.saveSalesOrder, order({ customerId: cli2.id, lines: [line(combo, 3)] }))).redirect), wc = totals([{ q: 3, p: 35_000.5, iva: 19 }]);
  await k.run("bodega", async () => validateTransfer(await k.ctx("bodega"), (await db.transfer.findFirstOrThrow({ where: { sourceId: co } })).id));
  k.check("saveSalesOrder", eq((await get(co)).total, wc.total) && (await st(p0.id)) === a0 - 6 && (await st(p1.id)) === a1 - 3 && (await get(co)).deliveryStatus === "full", `combo: ${(await get(co)).total} (esperaba ${wc.total}), entrega ${(await get(co)).deliveryStatus}, P0 ${a0}→${await st(p0.id)}`);

  // Lista vencida no aplica; por categoría sí
  await db.product.update({ where: { id: p2.id }, data: { category: "Especial" } });
  await item({ category: "Especial", discountPct: "20" });
  const priceOf = async () => n((await db.salesOrderLine.findFirstOrThrow({ where: { order: { id: idOf((await k.act("ventas", O.saveSalesOrder, order({ customerId: cli2.id, pricelistId: pl.id, lines: [line(p2, 1)] }))).redirect) } } })).unitPrice);
  k.check("savePricelist", (await priceOf()) === 24_000, "regla por categoría (−20 % de 30.000)");
  await k.act("gerente", O.savePricelist, { op: "list", pricelistId: pl.id, validFrom: plus(-9), validTo: plus(-1) });
  k.check("savePricelist", (await priceOf()) === 30_000, "la lista vencida siguió aplicando");
  await k.act("gerente", O.savePricelist, { op: "list", pricelistId: pl.id, validFrom: "", validTo: plus(0), isDefault: true });
  k.check("savePricelist", (await priceOf()) === 24_000, "la lista vence al terminar hoy, no antes");
  await k.act("gerente", O.savePricelist, { op: "list", pricelistId: pl.id, validFrom: "", validTo: "" });

  // Cupón y tarjeta regalo dentro de una cotización convertida: se usan una sola vez
  const lr = [line(p0, 10), rc.value?.line, (await k.call("ventas", Q.quoteReward, [doc, { code: gc.code }])).value?.line].filter(Boolean);
  const q2 = idOf((await k.act("ventas", Q.saveQuote, { ...base, pricelistId: "", globalDiscountPct: "", lines: JSON.stringify(lr) })).redirect);
  const wr = r2(100_000 - 15_000 - 50_000 + 19_000 - 2_850);
  const qq = await db.quote.findUniqueOrThrow({ where: { id: q2 } });
  k.check("saveQuote", eq(qq.total, wr), `cupón 15.000 + regalo 50.000 sobre 100.000: ${qq.total}, esperaba ${wr}`);
  await k.call("ventas", Q.shareQuoteAction, [q2, "link"]);
  for (const [f, t] of [["sent", "approved"], ["approved", "converted"]]) await k.run("ventas", () => executeTransition(vend, "quote", q2, wf.transitions.find((x) => x.fromKey === f && x.toKey === t)!.id));
  k.check("saveQuote", eq((await db.loyaltyCard.findUniqueOrThrow({ where: { id: gc.id } })).points, 0) && eq((await db.loyaltyCard.findUniqueOrThrow({ where: { id: cc[0].id } })).points, 0), "convertir no consumió cupón y tarjeta regalo");
  await k.call("ventas", Q.quoteReward, [doc, { code: cc[0].code }], { fails: /ya fue usado/ });

  // ───────── Datos del pedido y producción de faltantes
  await k.act("gerente", O.saveSalesOrderFields, { id: soid, ownerId: k.users.ventas2.id, teamId: tm.id, paymentMethod: "Tarjeta", channel: "Otro", campaignId: "", customerPoRef: "OC-9", deliveryPlace: "Cali", deliveryTime: "Mañana", commissionPct: "2,5" });
  const s1f = await get(soid);
  k.check("saveSalesOrderFields", eq(s1f.commissionPct, 2.5) && s1f.ownerId === k.users.ventas2.id && s1f.customerPoRef === "OC-9" && eq(s1f.total, w2.total), "datos del pedido");
  await k.act("gerente", O.saveSalesOrderFields, { id: soid, commissionPct: "200" }, { fails: /0 a 100/ });
  await k.act("ajeno", O.saveSalesOrderFields, { id: soid }, { fails: /no encontrado/ });
  const fab = await createProduct(k.sys, { sku: "FAB-V", name: "Fabricado", price: 50_000, cost: 1_000, stock: 0 });
  await db.bom.create({ data: { organizationId: k.org.id, productId: fab.id, type: "NORMAL", quantity: 1, code: "LV", lines: { create: [{ componentId: k.raw.id, quantity: 2 }] } } });
  const fo = idOf((await k.act("ventas", O.saveSalesOrder, order({ customerId: cli2.id, lines: [line(fab, 6)] }))).redirect);
  await k.act("produccion", O.produceShortagesAction, { id: fo });
  const mo = await db.productionOrder.findMany({ where: { salesOrderId: fo } });
  k.check("produceShortagesAction", mo.length === 1 && eq(mo[0].quantity, 6), `órdenes ${mo.map((m) => m.quantity)}`);
  await k.act("produccion", O.produceShortagesAction, { id: fo }, { fails: /No hay faltantes/ });

  // ───────── Variantes: repetir no duplica (atributos con nombres de distinto largo)
  await k.act("bodega", C.upsertAttribute, { name: "Acabado V", values: "Mate, Brillante" });
  await k.act("bodega", C.upsertAttribute, { name: "Talla V", values: "S\nM" });
  await k.act("bodega", C.upsertAttribute, { name: "talla v", values: "L" }, { fails: /Ya existe/ });
  await k.act("bodega", C.upsertAttribute, { name: "Color", values: " " }, { fails: /al menos un valor/ });
  const attr = await db.productAttribute.findFirstOrThrow({ where: { name: "Talla V" } });
  await k.act("bodega", C.upsertAttribute, { id: attr.id, name: "Talla V", values: "S,M,L" });
  const vp = await createProduct(k.sys, { sku: "CAMV", name: "Camisa", price: 40_000, cost: 10_000, stock: 0 });
  const sel = { productId: vp.id, "attr:Talla V": ["S", "M"], "attr:Acabado V": ["Mate", "Brillante"] };
  await k.act("bodega", C.makeVariants, sel);
  const count = () => db.product.count({ where: { parentId: vp.id } });
  k.check("makeVariants", (await count()) === 4, `variantes ${await count()}`);
  await k.act("bodega", C.makeVariants, sel);
  k.check("makeVariants", (await count()) === 4, `repetir la misma selección dejó ${await count()} variantes (debían seguir 4)`);
  await k.act("bodega", C.makeVariants, { productId: vp.id }, { fails: /al menos un valor/ });
  await k.act("ventas", C.makeVariants, sel, { fails: /[Pp]ermiso/ });

  // ───────── Calculadora de precio (cada quien ve las suyas)
  const sim = { name: "Caja", shipping: 5000, picking: 1000, commissionPct: 3, campaignPct: 2.5, marginPct: 30, items: [{ productId: p0.id, name: "Producto 0", quantity: 2, unitCost: 4000.5 }] };
  const sr = await k.act("ventas", S.saveSimulationAction, { payload: JSON.stringify(sim) });
  const sid = (sr.redirect ?? "").split("id=")[1];
  await k.act("ventas", S.saveSimulationAction, { id: sid, payload: JSON.stringify({ ...sim, marginPct: 35 }) });
  const sv = await db.priceSimulation.findUniqueOrThrow({ where: { id: sid }, include: { items: true } });
  k.check("saveSimulationAction", eq(sv.marginPct, 35) && sv.items.length === 1 && eq(sv.items[0].unitCost, 4000.5), "simulación");
  await k.act("ventas", S.saveSimulationAction, { payload: JSON.stringify({ ...sim, marginPct: 100 }) }, { fails: /99,99/ });
  await k.act("ventas2", S.saveSimulationAction, { id: sid, payload: JSON.stringify(sim) }, { fails: /no encontrada/ });
  await k.act("ventas", S.duplicateSimulationAction, { id: sid }, { plain: true });
  k.check("duplicateSimulationAction", (await db.priceSimulation.count({ where: { userId: k.users.ventas.id } })) === 2, "copia");
  await k.act("ventas2", S.deleteSimulationAction, { id: sid }, { plain: true });
  k.check("deleteSimulationAction", !!(await db.priceSimulation.findUnique({ where: { id: sid } })), "otra persona la borró");
  await k.act("ventas", S.deleteSimulationAction, { id: sid }, { plain: true });
  k.check("deleteSimulationAction", !(await db.priceSimulation.findUnique({ where: { id: sid } })), "sigue");
}
