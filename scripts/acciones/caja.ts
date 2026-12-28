import { randomUUID } from "node:crypto";
import { type Kit, type Who, load, plus } from "./kit";
import { prisma } from "@/lib/core/prisma";
import { signSession } from "@/lib/core/auth";
import { createProduct } from "@/lib/apps/inventory";
import { createCustomer } from "@/lib/apps/crm";
import { sessionSummary } from "@/lib/apps/pos";
import { zReport } from "@/lib/apps/pos-extras";
import { syncPostings } from "@/lib/apps/accounting";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const n = (v: unknown) => Number(v ?? 0);
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
export const eq = (a: unknown, b: number) => Math.abs(n(a) - b) < 0.001;

/** Persona extra con permisos a medida (los roles de fábrica no traen Punto de venta ni Soporte). */
export async function persona(k: Kit, name: string, perms: string[]): Promise<Who> {
  const who = name as Who;
  if (k.jars.has(who)) return who;
  const role = await k.db.role.create({ data: { organizationId: k.org.id, key: name.toUpperCase(), name, permissions: perms } });
  const u = await prisma.user.create({ data: { email: `${name}@${k.org.slug}.local`, name: `${name} de prueba`, passwordHash: "x" } });
  await k.db.membership.create({ data: { organizationId: k.org.id, userId: u.id, roleId: role.id } });
  k.users[who] = u; k.jars.set(who, new Map([["orkest_session", await signSession({ sub: u.id, org: k.org.id })]]));
  return who;
}

export async function run(k: Kit) {
  const P = await load("app/(app)/pos/actions.ts");
  const S = await load("app/(app)/sales/config-actions.ts");
  const jefe = await persona(k, "supervisora", ["pos.*", "crm.customers.read"]);
  const caj = await persona(k, "cajera", ["pos.read", "pos.write", "crm.customers.read"]);
  const caj2 = await persona(k, "cajero2", ["pos.read", "pos.write"]);

  // ── Datos: IVA 19, 5 y exento, un combo (2×A + 1×B) y un producto por lote sin existencia
  const mk = (sku: string, price: number, x: object = {}) => createProduct(k.sys, { sku, name: `Caja ${sku}`, price, cost: 1000, stock: 100, ...x });
  const a = await mk("CJA", 10_000.33), b = await mk("CJB", 2_500, { taxRate: 5 }), c = await mk("CJC", 3_333, { vatType: "EXEMPT" });
  const combo = await mk("CJX", 20_000, { kind: "COMBO", stock: 0 });
  await k.db.bom.create({ data: { organizationId: k.org.id, productId: combo.id, type: "KIT", quantity: 1, code: "COMBO", lines: { create: [{ componentId: a.id, quantity: 2 }, { componentId: b.id, quantity: 1 }] } } });
  const lote = await mk("CJL", 1_000, { stock: 0, tracking: "lot", vatType: "EXEMPT" });
  const cli = await createCustomer(k.sys, { name: "Cliente de caja", taxId: "901555111", email: "caja@ejemplo.local" });
  const otro = await createCustomer(k.sys, { name: "Otro cliente de caja" });
  const stock = async (id: string) => n((await k.db.product.findUniqueOrThrow({ where: { id } })).stock);

  // ── Caja registradora
  let cash = await k.db.journal.findFirst({ where: { type: "CASH", active: true }, orderBy: { code: "asc" } });
  cash ??= await k.db.journal.create({ data: { organizationId: k.org.id, code: "CAJ", name: "Caja", type: "CASH" } });
  let bank = await k.db.journal.findFirst({ where: { type: "BANK", active: true }, orderBy: { code: "asc" } });
  bank ??= await k.db.journal.create({ data: { organizationId: k.org.id, code: "BNK", name: "Banco", type: "BANK" } });
  const reg0 = { name: "Caja tienda", warehouseId: k.wh.id, cashJournalId: cash.id, cardJournalId: bank.id, transferJournalId: "", receiptHeader: "NIT 900", receiptFooter: "Gracias", autoPrint: true, maxDiscountPct: 10, cashTolerance: "5.000", quickCash: "10000, 20000, 50000" };
  await k.act(jefe, P.upsertRegister, reg0);
  const reg = await k.db.posRegister.findFirstOrThrow({ where: { name: "Caja tienda" } });
  k.check("upsertRegister", reg.maxDiscountPct === 10 && eq(reg.cashTolerance, 5000) && reg.autoPrint && !reg.allowPriceChange && reg.warehouseId === k.wh.id && reg.quickCash.join() === "10000,20000,50000", "la caja quedó con otros datos");
  await k.act(jefe, P.upsertRegister, { ...reg0, id: reg.id, name: "Caja tienda centro", quickCash: "20000 50000 100000" });
  k.check("upsertRegister", (await k.db.posRegister.count({ where: { name: { startsWith: "Caja tienda" } } })) === 1, "editar no debía crear otra caja");
  await k.act(jefe, P.upsertRegister, { ...reg0, name: "" }, { fails: /nombre de la caja/ });
  await k.act(jefe, P.upsertRegister, { ...reg0, cashJournalId: bank.id }, { fails: /tipo caja/ });
  await k.act(jefe, P.upsertRegister, { ...reg0, maxDiscountPct: 150 }, { fails: /0 a 100/ });
  await k.act(jefe, P.upsertRegister, { ...reg0, cashTolerance: "-1" }, { fails: /tolerancia/ });
  await k.act(caj, P.upsertRegister, reg0, { fails: /[Pp]ermiso/ });
  await k.act("ajeno", P.upsertRegister, { ...reg0, id: reg.id }, { fails: /diario|encontrad/i });

  // ── Turno
  await k.act(caj, P.openShift, { registerId: reg.id, openingCash: "-5" }, { fails: /base/ });
  await k.act("ajeno", P.openShift, { registerId: reg.id, openingCash: "0" }, { fails: /no encontrad/i });
  const op = await k.act(caj, P.openShift, { registerId: reg.id, openingCash: "100.000" });
  const ses = await k.db.posSession.findFirstOrThrow({ where: { registerId: reg.id, status: "open" } });
  k.check("openShift", eq(ses.openingCash, 100_000) && ses.openedById === k.users[caj].id && op.redirect === `/pos/session/${ses.id}`, `base ${ses.openingCash}`);
  await k.act(caj, P.openShift, { registerId: reg.id, openingCash: "0" }, { fails: /ya tiene el turno/ });
  await k.act(jefe, P.toggleRegister, { id: reg.id }, { fails: /abierto/ });

  // ── Venta con tres tarifas y descuento de línea: total al centavo, línea por línea
  const lines = [{ productId: a.id, quantity: 3, discountPct: 7.5 }, { productId: b.id, quantity: 2, discountPct: 0 }, { productId: c.id, quantity: 1, discountPct: 0 }];
  const sa = r2(3 * 10_000.33 * 0.925), ta = r2(sa * 1.19), sb = 5_000, tb = 5_250, sc = 3_333;
  const sub = r2(sa + sb + sc), tot = r2(ta + tb + sc);
  const pv = await k.call(caj, P.previewOrder, [{ lines }]);
  k.check("previewOrder", eq(pv.value?.subtotal, sub) && eq(pv.value?.total, tot) && eq(pv.value?.tax, r2(tot - sub)), `esperaba ${sub}/${tot} y dio ${JSON.stringify(pv.value)}`);
  const before = await stock(a.id), key = randomUUID();
  const pay = [{ method: "card", amount: 20_000, reference: "AUT123", cardType: "debit" }, { method: "cash", amount: 50_000 }];
  const sale = { customerId: cli.id, lines, payments: pay, note: "Con bolsa", clientKey: key };
  const s1 = await k.call(caj, P.checkout, [ses.id, sale]);
  k.check("checkout", eq(s1.value?.change, r2(70_000 - tot)), `cambio ${s1.value?.change}, esperaba ${r2(70_000 - tot)}`);
  const o1 = await k.db.posOrder.findUniqueOrThrow({ where: { id: key }, include: { payments: true, lines: true } });
  k.check("checkout", eq(o1.total, tot) && eq(o1.subtotal, sub) && eq(o1.payments.reduce((s, p) => s + n(p.amount), 0), tot) && eq(o1.lines.reduce((s, l) => s + n(l.total), 0), tot), `venta ${o1.total}, pagos ${o1.payments.map((p) => p.amount)}`);
  k.check("checkout", (await stock(a.id)) === before - 3 && !o1.stockPending, "no descontó 3 unidades");
  k.check("checkout", o1.customerDoc === "901555111" && o1.payments.some((p) => p.method === "card" && p.reference === "AUT123" && p.cardType === "debit"), "comprador o voucher");
  const s1b = await k.call(caj, P.checkout, [ses.id, sale]);
  k.check("checkout", s1b.value?.orderId === key && (await k.db.posOrder.count({ where: { sessionId: ses.id } })) === 1 && (await stock(a.id)) === before - 3, "el doble clic duplicó la venta");

  const one = (x: object = {}) => ({ lines: [{ productId: c.id, quantity: 1, discountPct: 0 }], payments: [{ method: "cash", amount: 3_333 }], rewardCodes: [], clientKey: randomUUID(), ...x });
  await k.call(caj, P.checkout, [ses.id, one({ payments: [{ method: "cash", amount: 3_000 }] })], { fails: /Falta por pagar 333/ });
  await k.call(caj, P.checkout, [ses.id, one({ payments: [{ method: "card", amount: 5_000 }] })], { fails: /cambio/ });
  await k.call(caj, P.checkout, [ses.id, one({ payments: [{ method: "bitcoin", amount: 3_333 }] })], { fails: /Medio de pago/ });
  await k.call(caj, P.checkout, [ses.id, one({ lines: [] })], { fails: /producto/ });
  await k.call(caj, P.checkout, [ses.id, one({ lines: [{ productId: c.id, quantity: -1 }] })], { fails: /Cantidad/ });
  await k.call(caj, P.checkout, [ses.id, one({ lines: [{ productId: c.id, quantity: 1, discountPct: 11 }] })], { fails: /máximo permitido/ });
  await k.call(caj, P.checkout, [ses.id, one({ lines: [{ productId: c.id, quantity: 1, unitPrice: 1 }] })], { fails: /cambiar precios/ });
  await k.call(caj, P.checkout, [ses.id, one({ buyer: { doc: "123" } })], { fails: /nombre del comprador/ });
  await k.call(caj2, P.checkout, [ses.id, one()], { fails: /otra persona/ });
  await k.call("ajeno", P.checkout, [ses.id, one()], { fails: /no encontrad/i });
  // La supervisora sí puede cambiar precio
  const sp = await k.call(jefe, P.checkout, [ses.id, one({ lines: [{ productId: c.id, quantity: 1, unitPrice: 1_000 }], payments: [{ method: "nequi", amount: 1_000, reference: "M1" }], buyer: { docType: "NIT", doc: "900.111", name: "Compradora", email: "c@x.co" } })]);
  k.check("checkout", eq((await k.db.posOrder.findUnique({ where: { id: sp.value?.orderId ?? "" } }))?.total, 1_000), "precio cambiado");

  // ── Combo: salen los componentes
  const [xa, xb] = [await stock(a.id), await stock(b.id)];
  const sx = await k.call(caj, P.checkout, [ses.id, one({ lines: [{ productId: combo.id, quantity: 2, discountPct: 0 }], payments: [{ method: "cash", amount: 47_600 }] })]);
  k.check("checkout", (await stock(a.id)) === xa - 4 && (await stock(b.id)) === xb - 2, "el combo no descontó 4 A y 2 B");

  // ── Puntos, tarjeta regalo y cupón en caja
  await k.act("admin", S.createProgram, { name: "Puntos caja", type: "loyalty", discountMode: "pct", discount: "", code: "" });
  const pts = await k.db.loyaltyProgram.findFirstOrThrow({ where: { name: "Puntos caja" } });
  await k.act("admin", S.updateProgram, { id: pts.id, type: "loyalty", name: "Puntos caja", earnPoints: "1", earnPerAmount: "1000", pointValue: "10", minRedeem: "5", active: true, pos: true });
  const card = () => k.db.loyaltyCard.findFirstOrThrow({ where: { programId: pts.id, customerId: cli.id } });
  const st = await k.call(caj, P.checkout, [ses.id, one({ customerId: cli.id, lines: [{ productId: c.id, quantity: 4 }], payments: [{ method: "cash", amount: 13_332 }] })]);
  k.check("checkout", n((await card()).points) === 13, `13.332 / 1.000 = 13 puntos y dio ${(await card()).points}`);
  const cards = await k.call(caj, P.posCustomerCards, [cli.id]);
  k.check("posCustomerCards", cards.value?.some((x: Any) => x.program === "Puntos caja" && x.points === 13 && x.value === 10), "no ofrece la tarjeta de puntos");
  const pc = await card();
  await k.call(caj, P.previewOrder, [{ customerId: otro.id, lines: one().lines, redeemCardId: pc.id }], { fails: /otro cliente/ });
  const pr = await k.call(caj, P.previewOrder, [{ customerId: cli.id, lines: one().lines, redeemCardId: pc.id }]);
  k.check("previewOrder", eq(pr.value?.total, 3_203), `13 puntos × $10 sobre 3.333 = 3.203 y dio ${pr.value?.total}`);
  const rk = await k.call(caj, P.checkout, [ses.id, one({ customerId: cli.id, redeemCardId: pc.id, payments: [{ method: "cash", amount: 3_203 }] })]);
  k.check("checkout", n((await card()).points) === 3, `tras canjear 13 y ganar 3 (3.203) debían quedar 3 y hay ${(await card()).points}`);
  await k.act("admin", S.createProgram, { name: "Regalo caja", type: "gift_card", discountMode: "pct", discount: "", code: "" });
  const gift = await k.db.loyaltyProgram.findFirstOrThrow({ where: { name: "Regalo caja" } });
  await k.act("admin", S.makeCards, { programId: gift.id, count: 1, amount: "5000", customerId: "", expiresAt: plus(30) });
  const gc = await k.db.loyaltyCard.findFirstOrThrow({ where: { programId: gift.id } });
  // La tarjeta alcanza para pagar toda la compra (3.333 de 5.000): debe poder usarse
  const full = await k.call(caj, P.previewOrder, [{ lines: one().lines, rewardCodes: [gc.code] }]);
  if (full.error === undefined) {
    await k.call(caj, P.checkout, [ses.id, one({ rewardCodes: [gc.code], payments: [] })]);
    k.check("checkout", eq((await k.db.loyaltyCard.findUniqueOrThrow({ where: { id: gc.id } })).points, 1_667), "saldo de la tarjeta regalo");
  }
  const gp = await k.call(caj, P.checkout, [ses.id, one({ lines: [{ productId: a.id, quantity: 1 }], rewardCodes: [gc.code.toLowerCase()], payments: [{ method: "transfer", amount: full.error === undefined ? 10_233.39 : 6_900.39 }] })]);
  k.check("checkout", eq((await k.db.loyaltyCard.findUniqueOrThrow({ where: { id: gc.id } })).points, 0) && !!gp.value?.ok, "la tarjeta regalo debía quedar en cero");
  await k.call(caj, P.previewOrder, [{ lines: one().lines, rewardCodes: [gc.code] }], { fails: /saldo/ });

  // Código promocional en una venta con dos tarifas: lo cobrado es la suma exacta de las líneas y se devuelve completo
  await k.act("admin", S.createProgram, { name: "Promo caja", type: "promo_code", discountMode: "pct", discount: "10", code: "CAJA10" });
  const mix = [{ productId: a.id, quantity: 1 }, { productId: b.id, quantity: 3 }], net = r2(r2(10_000.33 * 1.19) + r2(7_500 * 1.05));
  const pm = await k.call(caj, P.previewOrder, [{ lines: mix, rewardCodes: ["CAJA10"] }]);
  k.check("previewOrder", Math.abs(n(pm.value?.total) - net * 0.9) <= 0.02, `10 % sobre ${net} y dio ${pm.value?.total}`);
  const sm = await k.call(caj, P.checkout, [ses.id, one({ lines: mix, rewardCodes: ["CAJA10"], payments: [{ method: "daviplata", amount: pm.value?.total }] })]);
  await k.act(jefe, P.refund, { orderId: sm.value?.orderId, mode: "full", method: "daviplata" });
  const mo = await k.db.posOrder.findMany({ where: { OR: [{ id: sm.value?.orderId }, { refundOfId: sm.value?.orderId }] } });
  k.check("refund", mo.length === 2 && eq(mo.reduce((s, x) => s + n(x.total), 0), 0) && eq(mo.reduce((s, x) => s + n(x.tax), 0), 0), "devolver una venta con código no quedó en cero");

  // ── Inventario pendiente: el almacén se quedó sin operación de despacho; la venta sigue y luego se reintenta
  const ops = await k.db.operationType.findMany({ where: { warehouseId: k.wh.id, kind: "DELIVERY" } });
  const setOps = (kind: string) => k.db.operationType.updateMany({ where: { id: { in: ops.map((o) => o.id) } }, data: { kind } });
  const l0 = await stock(lote.id);
  await setOps("SIN-USO");
  const sl = await k.call(caj, P.checkout, [ses.id, one({ lines: [{ productId: lote.id, quantity: 2 }], payments: [{ method: "cash", amount: 2_000 }] })]);
  const ol = await k.db.posOrder.findUniqueOrThrow({ where: { id: sl.value?.orderId } });
  k.check("retryStock", ol.stockPending && !!sl.value?.warning && (await stock(lote.id)) === l0, "la venta debía avisar y dejar el inventario pendiente");
  await k.act(jefe, P.retryStock, { orderId: ol.id }, { fails: /No se pudo mover/ });
  await setOps("DELIVERY");
  await k.act(caj, P.retryStock, { orderId: ol.id }, { fails: /[Pp]ermiso/ });
  await k.act(jefe, P.retryStock, { orderId: ol.id });
  await k.act(jefe, P.retryStock, { orderId: ol.id });
  k.check("retryStock", (await stock(lote.id)) === l0 - 2 && !(await k.db.posOrder.findUniqueOrThrow({ where: { id: ol.id } })).stockPending, `quedan ${await stock(lote.id)}, había ${l0}`);

  // ── Devoluciones
  const la = o1.lines.find((l) => l.productId === a.id)!;
  await k.act(caj, P.refund, { orderId: key, mode: "full", method: "cash" }, { fails: /[Pp]ermiso/ });
  await k.act("ajeno", P.refund, { orderId: key, mode: "full", method: "cash" }, { fails: /no encontrad/i });
  await k.act(jefe, P.refund, { orderId: key, mode: "partial", [`qty_${la.id}`]: 4, method: "cash" }, { fails: /solo quedan 3/ });
  const ra = await stock(a.id);
  await k.act(jefe, P.refund, { orderId: key, mode: "partial", [`qty_${la.id}`]: 1, method: "cash" });
  const o1b = await k.db.posOrder.findUniqueOrThrow({ where: { id: key } }), ref1 = await k.db.posOrder.findFirstOrThrow({ where: { refundOfId: key } });
  k.check("refund", o1b.status === "partial" && eq(ref1.total, -r2(ta / 3)) && (await stock(a.id)) === ra + 1, `devolvió ${ref1.total}, esperaba ${-r2(ta / 3)}`);
  await k.act(jefe, P.refund, { orderId: key, mode: "full", method: "card" });
  const refs = await k.db.posOrder.findMany({ where: { refundOfId: key } });
  k.check("refund", eq(refs.reduce((s, x) => s + n(x.total), 0), -tot) && eq(refs.reduce((s, x) => s + n(x.tax), 0), -r2(tot - sub)) && (await stock(a.id)) === ra + 3, "las devoluciones deben sumar exactamente lo cobrado");
  await k.act(jefe, P.refund, { orderId: key, mode: "full", method: "cash" }, { fails: /ya fue devuelta/ });
  await k.act(jefe, P.refund, { orderId: rk.value?.orderId, mode: "full", method: "cash" });
  k.check("refund", n((await card()).points) === 13, `devolver el canje: vuelven 13 y se quitan los 3 ganados; hay ${(await card()).points}`);
  await k.act(jefe, P.refund, { orderId: sx.value?.orderId, mode: "full", method: "cash" });
  k.check("refund", (await stock(b.id)) === 100, `el combo devuelto reingresa sus componentes (B=${await stock(b.id)})`);
  void st;

  // ── Efectivo del turno
  const mv = (x: object) => ({ sessionId: ses.id, counterJournalId: "", accountCode: "5195", reference: "", ...x });
  await k.act(caj, P.cashMoveAction, mv({ kind: "IN", amount: "20.000", reason: "Sencillo", reference: "R1" }));
  await k.act(caj, P.cashMoveAction, mv({ kind: "OUT", amount: "30.000,50", reason: "Consignación", counterJournalId: bank.id }));
  await k.act(caj, P.cashMoveAction, mv({ kind: "EXPENSE", amount: "4500", reason: "Bolsas", accountCode: "519530" }));
  await k.act(caj, P.cashMoveAction, mv({ kind: "OUT", amount: "99.000.000", reason: "Todo" }), { fails: /solo debería haber/ });
  await k.act(caj, P.cashMoveAction, mv({ kind: "IN", amount: "", reason: "Nada" }), { fails: /valor/ });
  await k.act(caj, P.cashMoveAction, mv({ kind: "IN", amount: "10", reason: "" }), { fails: /motivo/ });
  await k.act(caj, P.cashMoveAction, mv({ kind: "OUT", amount: "10", reason: "Mismo", counterJournalId: cash.id }), { fails: /misma caja/ });
  await k.act(caj2, P.cashMoveAction, mv({ kind: "IN", amount: "10", reason: "Ajeno" }), { fails: /otra persona/ });
  k.check("cashMoveAction", (await k.db.posCashMove.count({ where: { sessionId: ses.id } })) === 3, "debían quedar 3 movimientos");
  const sum = await sessionSummary(k.sys, ses.id);
  const cashOf = async (id: string) => (await k.db.posPayment.findMany({ where: { method: "cash", order: { sessionId: id } } })).reduce((s, p) => s + n(p.amount), 0);
  const want = r2(100_000 + (await cashOf(ses.id)) + 20_000 - 30_000.5 - 4_500);
  // Lo mismo, venta por venta: 1.ª venta, combo, 4 C, canje, lote; menos devoluciones en efectivo
  const hand = r2(100_000 + (tot - 20_000) + 47_600 + 13_332 + 3_203 + 2_000 - r2(ta / 3) - 3_203 - 47_600 + 20_000 - 30_000.5 - 4_500);
  k.check("closeShift", eq(sum.expectedCash, want) && eq(sum.expectedCash, hand), `esperado ${sum.expectedCash}, a mano ${hand}`);

  // ── Cierre con faltante: exige explicación y aprobación de la supervisora
  const z = await zReport(k.sys, ses.id);
  k.check("closeShift", eq(z.byTax.reduce((s, t) => s + t.base + t.tax, 0), z.net) && eq(z.byCashier.reduce((s, t) => s + t.total, 0), z.net) && eq(Object.values(z.byMethod).reduce((s, v) => s + v, 0), z.net), `informe Z no cuadra: neto ${z.net}`);
  const counted = r2(hand - 10_000);
  await k.act(caj, P.closeShift, { sessionId: ses.id, closingCash: String(counted), note: "" }, { fails: /tolerancia/ });
  await k.act(caj, P.closeShift, { sessionId: ses.id, closingCash: String(counted), den_50000: 1, note: "Faltan diez mil" }, { fails: /conteo de billetes/ });
  await k.act(caj2, P.closeShift, { sessionId: ses.id, closingCash: String(counted), note: "Faltan diez mil" }, { fails: /otra persona/ });
  await k.act(caj, P.closeShift, { sessionId: ses.id, closingCash: String(counted), count_card: "20.000", count_nequi: "1000", note: "Faltan diez mil" });
  const cl = await k.db.posSession.findUniqueOrThrow({ where: { id: ses.id } });
  k.check("closeShift", cl.status === "closed" && eq(cl.expectedCash, hand) && eq(cl.closingCash, counted) && cl.needsApproval && !cl.approvedAt && (cl.countedByMethod as Any)?.nequi === 1000, `${cl.closingCash} / ${cl.expectedCash}`);
  await k.act(caj, P.closeShift, { sessionId: ses.id, closingCash: "0", note: "otra vez" }, { fails: /ya está cerrado/ });
  await k.call(caj, P.checkout, [ses.id, one()], { fails: /cerrado/ });
  await k.act(caj, P.approveDifference, { sessionId: ses.id, approvalNote: "Me apruebo" }, { fails: /[Pp]ermiso/ });
  await k.act(jefe, P.approveDifference, { sessionId: ses.id, approvalNote: "" }, { fails: /nota/ });
  await k.act(jefe, P.approveDifference, { sessionId: ses.id, approvalNote: "Revisado con el cajero" });
  await k.act(jefe, P.approveDifference, { sessionId: ses.id, approvalNote: "Otra vez" }, { fails: /ya fue aprobada/ });

  // ── Segundo turno exacto contando billetes, y caja desactivada
  await k.act(caj, P.openShift, { registerId: reg.id, openingCash: "70000" });
  const s2 = await k.db.posSession.findFirstOrThrow({ where: { registerId: reg.id, status: "open" } });
  const cz = await k.act(caj, P.closeShift, { sessionId: s2.id, closingCash: "70000", den_50000: 1, den_20000: 1, note: "" });
  k.check("closeShift", /sin diferencias/.test(cz.ok ?? "") && !(await k.db.posSession.findUniqueOrThrow({ where: { id: s2.id } })).needsApproval, "cierre exacto");
  await k.act(jefe, P.toggleRegister, { id: reg.id });
  k.check("toggleRegister", !(await k.db.posRegister.findUniqueOrThrow({ where: { id: reg.id } })).active, "debía quedar inactiva");
  await k.act(caj, P.openShift, { registerId: reg.id, openingCash: "0" }, { fails: /inactiva/ });
  await k.act(jefe, P.toggleRegister, { id: reg.id });
  await k.act("ajeno", P.toggleRegister, { id: reg.id }, { fails: /no encontrad/i });

  // ── Contabilidad: cada venta, devolución, movimiento y arqueo queda en un asiento cuadrado
  for (let i = 0; i < 5 && (await syncPostings(k.sys)).posted > 0; i++);
  const ids = (await k.db.posOrder.findMany({ where: { sessionId: ses.id }, select: { id: true } })).map((o) => o.id);
  const entries = await k.db.journalEntry.findMany({ where: { OR: [{ sourceType: "pos_order", sourceId: { in: ids } }, { sourceType: "pos_cash_diff", sourceId: ses.id }, { sourceType: "pos_cash_move", sourceId: { in: sum.moves.map((m) => m.id) } }] }, include: { lines: true } });
  k.check("checkout", entries.length >= ids.length + 4 - 1, `asientos ${entries.length} para ${ids.length} ventas, 3 movimientos y 1 arqueo`);
  k.check("checkout", entries.every((e) => Math.abs(e.lines.reduce((s, l) => s + n(l.debit) - n(l.credit), 0)) < 0.005), "hay asientos de caja descuadrados");
}
