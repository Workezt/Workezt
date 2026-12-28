import { type Kit, load, plus } from "./kit";
import { balanceSheet, bookBalances, dayDate, pendingPostings, reconcileSummary, syncPostings, trialBalance } from "@/lib/apps/accounting";

// ───────── Ayudas compartidas por finanzas, activos, impuestos y facturación ─────────
export const n = (v: unknown) => Number(v ?? 0);
export const r2 = (v: number) => Math.round(v * 100) / 100;
export const same = (a: unknown, b: number) => Math.abs(n(a) - b) < 0.005;
export const ymd = (d: Date | null | undefined) => d?.toISOString().slice(0, 10) ?? "";
/** Id con el que termina la redirección de una acción («/finance/reports/<id>?saved=1»). */
export const idOf = (r: { redirect?: string }) => r.redirect?.split("?")[0].split("/").pop() ?? "";
export const journal = (k: Kit, type: "BANK" | "CASH" | "GENERAL") => k.db.journal.findFirstOrThrow({ where: { type, active: true }, orderBy: { code: "asc" } });
export const acc = (k: Kit, code: string) => k.db.account.findFirstOrThrow({ where: { code } });
/** Contabiliza lo pendiente (como hace la pantalla de Contabilidad) y exige que no quede nada con error. */
export async function sync(k: Kit) {
  const r = await syncPostings(k.sys, 1000);
  k.check("syncPostings", !r.errors.length && r.pending === 0, `contabilización con errores o pendientes: ${r.errors.join(" | ")} (${r.pending})`);
}
/** Neto (débito − crédito) por cuenta de los asientos de un documento; con sus reversiones si `all`. */
export async function neto(k: Kit, sourceType: string, sourceId: string) {
  const es = await k.db.journalEntry.findMany({ where: { sourceType, sourceId, status: "posted" }, include: { lines: { include: { account: { select: { code: true } } } } } });
  const out: Record<string, number> = {};
  for (const l of es.flatMap((e) => e.lines)) out[l.account.code] = r2((out[l.account.code] ?? 0) + n(l.debit) - n(l.credit));
  return { out, count: es.length };
}
/** El documento tiene un solo asiento vigente y con exactamente estas cuentas y valores. */
export async function asiento(k: Kit, action: string, sourceType: string, sourceId: string, want: Record<string, number>) {
  const { out, count } = await neto(k, sourceType, sourceId);
  const ok = count === 1 && Object.keys(out).length === Object.keys(want).length && Object.entries(want).every(([c, v]) => same(out[c], v));
  k.check(action, ok, `asiento de ${sourceType}: esperaba ${JSON.stringify(want)} y quedó ${JSON.stringify(out)} (${count} vigentes)`);
}
/** Todos los asientos cuadran al centavo y el balance general también. */
export async function cuadra(k: Kit, action: string) {
  const bad = await k.db.$queryRawUnsafe<{ number: string }[]>(
    `SELECT e."number" FROM "JournalEntry" e JOIN "JournalEntryLine" l ON l."entryId" = e."id" WHERE e."organizationId" = $1 GROUP BY e."id" HAVING SUM(l."debit") <> SUM(l."credit") OR SUM(l."debit") <> e."total"`, k.org.id);
  k.check(action, !bad.length, `asientos descuadrados: ${bad.map((b) => b.number).join(", ")}`);
  const bs = await balanceSheet(k.sys, dayDate(plus(400)));
  k.check(action, bs.balanced, `balance: activos ${bs.totalAssets} ≠ pasivos ${bs.totalLiabilities} + patrimonio ${bs.totalEquity}`);
}
/** Saldo (débito − crédito) de una cuenta con todos los asientos. */
export async function saldo(k: Kit, code: string, partnerNit?: string) {
  const s = await k.db.journalEntryLine.aggregate({ where: { account: { code, organizationId: k.org.id }, entry: { organizationId: k.org.id }, ...(partnerNit ? { partnerNit } : {}) }, _sum: { debit: true, credit: true } });
  return r2(n(s._sum.debit) - n(s._sum.credit));
}

export async function run(k: Kit) {
  const A = await load("app/(app)/accounting/actions.ts"), F = await load("app/(app)/finance/actions.ts"), I = await load("app/(app)/invoicing/actions.ts");
  const bank = await journal(k, "BANK"), cash = await journal(k, "CASH"), gen = await journal(k, "GENERAL"), today = plus(0);
  const banco = await acc(k, "1110"), caja = await acc(k, "1105"), varios = await acc(k, "5195"), ventas = await acc(k, "4135"), fin = await acc(k, "5305");

  // ── Contabilizar pendientes ──
  await k.act("finanzas", F.addExpense, { spentOn: today, category: "rent", amount: "2.380.000", taxRate: "19", vendor: "Arriendos", paid: "1", description: "Arriendo contabilidad" });
  const g = await k.db.finExpense.findFirstOrThrow({ where: { description: "Arriendo contabilidad" } });
  k.check("runSync", (await pendingPostings(k.sys)) > 0, "debía haber pendientes por contabilizar");
  await k.call("finanzas", A.runSync);
  k.check("runSync", (await pendingPostings(k.sys)) === 0, "quedaron pendientes");
  await asiento(k, "runSync", "fin_expense", g.id, { "5120": 2_000_000, "240810": 380_000, "1110": -2_380_000 });
  await k.call("finanzas", A.runSync);
  await asiento(k, "runSync", "fin_expense", g.id, { "5120": 2_000_000, "240810": 380_000, "1110": -2_380_000 });
  await k.call("ventas", A.runSync, [], { fails: /permiso/i });

  // ── Plan de cuentas ──
  await k.act("finanzas", A.addAccount, { code: "139905", name: "Cuenta de prueba", type: "ASSET", reconcile: true });
  const c = await acc(k, "139905"); k.check("addAccount", c.reconcile && c.active && c.type === "ASSET", "cuenta mal guardada");
  await k.act("finanzas", A.addAccount, { code: "139905", name: "Otra", type: "ASSET" }, { fails: /Ya existe la cuenta/ });
  await k.act("finanzas", A.addAccount, { code: "13", name: "Corta", type: "ASSET" }, { fails: /4 dígitos/ });
  await k.act("finanzas", A.addAccount, { code: "139906", name: "", type: "ASSET" }, { fails: /nombre/ });
  await k.act("finanzas", A.addAccount, { code: "519906", name: "Mal tipo", type: "ASSET" }, { fails: /son de tipo/ });
  await k.act("finanzas", A.switchAccount, { id: c.id }); k.check("switchAccount", !(await acc(k, "139905")).active, "debía quedar inactiva");
  await k.act("finanzas", A.switchAccount, { id: c.id }); k.check("switchAccount", (await acc(k, "139905")).active, "debía volver a activarse");
  await k.act("finanzas", A.switchAccount, { id: banco.id }, { fails: /contabilizar automáticamente/ });
  await k.act("ajeno", A.switchAccount, { id: c.id }, { fails: /no encontrad/i });
  await k.act("finanzas", A.removeAccount, { id: banco.id }, { fails: /movimiento/ });
  await k.act("ajeno", A.removeAccount, { id: c.id }, { fails: /no encontrad/i });
  await k.act("finanzas", A.removeAccount, { id: c.id }); k.check("removeAccount", !(await k.db.account.count({ where: { code: "139905" } })), "seguía la cuenta");

  // ── Asiento manual, doble clic y reversión ──
  const asi = (token: string, x = {}) => ({ token, date: today, journalId: gen.id, reference: "Aj-1", memo: "Ajuste de prueba", account_0: varios.id, debit_0: "150.000,50", partner_0: "Proveedor 0", desc_0: "Papelería", account_1: caja.id, credit_1: "150.000,50", ...x });
  const e1 = idOf(await k.act("finanzas", A.addEntry, asi("tok-1")));
  const e = await k.db.journalEntry.findUniqueOrThrow({ where: { id: e1 }, include: { lines: true } });
  k.check("addEntry", same(e.total, 150_000.5) && e.lines.length === 2 && ymd(e.date) === today && e.lines.some((l) => l.partnerNit.startsWith("800000100")), `asiento manual: total ${e.total}, NIT ${e.lines.map((l) => l.partnerNit)}`);
  k.check("addEntry", idOf(await k.act("finanzas", A.addEntry, asi("tok-1"))) === e1 && (await k.db.journalEntry.count({ where: { memo: "Ajuste de prueba" } })) === 1, "doble clic duplicó el asiento");
  await k.act("finanzas", A.addEntry, asi("tok-2", { credit_1: "150.000" }), { fails: /cuadr|débitos/i });
  await k.act("finanzas", A.addEntry, asi("tok-3", { account_1: "" }), { fails: /elige la cuenta/ });
  await k.act("finanzas", A.addEntry, asi("tok-4", { date: "2026-02-31" }), { fails: /Fecha inválida/ });
  await k.act("finanzas", A.addEntry, asi("tok-5", { debit_0: "abc" }), { fails: /Valor inválido/ });
  await k.act("ajeno", A.addEntry, asi("tok-6"), { fails: /no encontrad|no existe/i });
  await k.act("lector", A.addEntry, asi("tok-7"), { fails: /permiso/i });
  await k.act("finanzas", A.reverse, { id: e1, date: plus(-5) }, { fails: /anterior al asiento/ });
  await k.act("ajeno", A.reverse, { id: e1 }, { fails: /no encontrad/i });
  await k.act("finanzas", A.reverse, { id: e1, date: today });
  const rev = await k.db.journalEntry.findFirstOrThrow({ where: { sourceType: "reversal", sourceId: e1 }, include: { lines: true } });
  k.check("reverse", (await k.db.journalEntry.findUniqueOrThrow({ where: { id: e1 } })).status === "reversed" && rev.lines.every((l) => e.lines.some((x) => x.accountId === l.accountId && same(x.debit, n(l.credit)) && same(x.credit, n(l.debit)))), "la reversión no es el espejo");
  await k.act("finanzas", A.reverse, { id: e1 }, { fails: /ya fue reversado/ });
  await k.act("finanzas", A.reverse, { id: rev.id }, { fails: /reversión/ });

  // ── Extracto y conciliación ──
  const st = (d: string) => d.split("-").reverse().join("/");
  const sol = { journalId: bank.id, text: `Fecha;Descripción;Valor\n${st(plus(-2))};Comisión banco;-12.500,50\n${st(plus(-1))};Consignación;1.190.000\n99/99/2026;Mala;5` };
  await k.act("finanzas", A.importStatement, sol);
  const lines = await k.db.bankStatementLine.findMany({ where: { journalId: bank.id }, orderBy: { date: "asc" } });
  k.check("importStatement", lines.length === 2 && same(lines[0]?.amount, -12_500.5) && same(lines[1]?.amount, 1_190_000), `extracto importado mal: ${lines.map((l) => l.amount)}`);
  await k.act("finanzas", A.importStatement, sol); k.check("importStatement", (await k.db.bankStatementLine.count({ where: { journalId: bank.id } })) === 2, "volver a pegar duplicó");
  await k.act("finanzas", A.importStatement, { journalId: bank.id, text: "" }, { fails: /movimientos/ });
  await k.act("finanzas", A.importStatement, { ...sol, journalId: gen.id }, { fails: /banco o caja/ });
  await k.act("ajeno", A.importStatement, sol, { fails: /banco o caja/ });
  await k.act("finanzas", A.addStatementLine, { journalId: bank.id, date: today, direction: "out", amount: "80000", description: "Pago a mano", reference: "R1" });
  const manual = await k.db.bankStatementLine.findFirstOrThrow({ where: { description: "Pago a mano" } }); k.check("addStatementLine", same(manual.amount, -80_000), "la salida debía ser negativa");
  await k.act("finanzas", A.addStatementLine, { journalId: bank.id, date: today, direction: "in", amount: "", description: "Sin valor" }, { fails: /Valor inválido/ });
  await k.act("finanzas", A.addStatementLine, { journalId: bank.id, date: today, direction: "in", amount: "0", description: "En cero" }, { fails: /cero|mayor|valor/i });
  await k.db.bankStatementLine.deleteMany({ where: { description: "En cero" } });

  // Cobro y pago reales para conciliar
  const fac = async (number: string, total: number) => k.db.invoice.create({ data: { organizationId: k.org.id, number, customerId: k.customers[0].id, subtotal: r2(total / 1.19), tax: r2(total - total / 1.19), total, balance: total, dueDate: new Date(), lines: { create: [{ description: "Venta", quantity: 1, unitPrice: r2(total / 1.19), subtotal: r2(total / 1.19) }] } } });
  const inv = await fac("FC-1", 1_190_000), inv2 = await fac("FC-2", 238_000);
  await k.act("finanzas", I.payAction, { invoiceId: inv.id, amount: "1190000", journalId: bank.id, date: plus(-1), reference: "Consig" });
  const pay = await k.db.payment.findFirstOrThrow({ where: { invoiceId: inv.id } });
  await k.act("finanzas", A.matchPayment, { lineId: lines[0].id, paymentId: pay.id }, { fails: /salida del banco/ });
  await k.act("ajeno", A.matchPayment, { lineId: lines[1].id, paymentId: pay.id }, { fails: /no encontrad/i });
  await k.act("finanzas", A.matchPayment, { lineId: lines[1].id, paymentId: pay.id });
  const l1 = await k.db.bankStatementLine.findUniqueOrThrow({ where: { id: lines[1].id } }); k.check("matchPayment", l1.status === "reconciled" && l1.paymentId === pay.id, "no quedó conciliado");
  await k.act("finanzas", A.matchPayment, { lineId: lines[1].id, paymentId: pay.id }, { fails: /ya está conciliado/ });
  await k.act("finanzas", A.removeStatementLine, { lineId: lines[1].id }, { fails: /deshaz/ });
  await k.act("finanzas", A.matchAccount, { lineId: lines[0].id, accountId: "" }, { fails: /contrapartida/ });
  await k.act("finanzas", A.matchAccount, { lineId: lines[0].id, accountId: banco.id }, { fails: /distinta/ });
  await k.act("finanzas", A.matchAccount, { lineId: lines[0].id, accountId: fin.id, memo: "Comisión" });
  await asiento(k, "matchAccount", "bank_line", lines[0].id, { "5305": 12_500.5, "1110": -12_500.5 });
  await k.act("ajeno", A.undoReconcile, { lineId: lines[0].id }, { fails: /no encontrad/i });
  await k.act("finanzas", A.undoReconcile, { lineId: lines[0].id });
  k.check("undoReconcile", (await neto(k, "bank_line", lines[0].id)).count === 0 && (await k.db.bankStatementLine.findUniqueOrThrow({ where: { id: lines[0].id } })).status === "unreconciled", "no se deshizo");
  await k.act("finanzas", A.undoReconcile, { lineId: lines[0].id }, { fails: /no está conciliado/ });
  await k.act("finanzas", A.matchAccount, { lineId: lines[0].id, accountId: fin.id });
  await asiento(k, "matchAccount", "bank_line", lines[0].id, { "5305": 12_500.5, "1110": -12_500.5 });
  await k.act("finanzas", I.payAction, { invoiceId: inv2.id, amount: "238000", journalId: bank.id, date: today, reference: "" });
  await k.act("finanzas", A.addStatementLine, { journalId: bank.id, date: today, direction: "in", amount: "238000", description: "Auto" });
  await k.act("finanzas", A.runAutoReconcile, { journalId: bank.id });
  k.check("runAutoReconcile", (await k.db.bankStatementLine.findFirstOrThrow({ where: { description: "Auto" } })).status === "reconciled", "no casó el cobro exacto");
  await k.act("ajeno", A.removeStatementLine, { lineId: manual.id }, { fails: /no encontrad/i });
  await k.act("finanzas", A.removeStatementLine, { lineId: manual.id }); k.check("removeStatementLine", !(await k.db.bankStatementLine.count({ where: { id: manual.id } })), "seguía el movimiento");
  const sum = await reconcileSummary(k.sys, bank.id), books = await bookBalances(k.sys);
  k.check("conciliación", same(sum.statement, 1_190_000 - 12_500.5 + 238_000) && same(sum.bookBalance, books.get(bank.id) ?? 0) && sum.unreconciled.count === 0, `resumen ${JSON.stringify(sum)}`);

  // ── Configuración de cuentas ──
  const cfg = await k.db.accountingConfig.findUnique({ where: { organizationId: k.org.id } });
  await k.act("finanzas", A.addAccount, { code: "111005", name: "Banco principal", type: "ASSET" });
  await k.act("finanzas", A.saveConfig, { role_sales: "9999" }, { fails: /no existe o está inactiva/ });
  await k.act("finanzas", A.saveConfig, { ...Object.fromEntries(Object.entries((cfg?.accounts ?? {}) as Record<string, string>).map(([r, v]) => [`role_${r}`, v])), [`journal_${cash.id}`]: "1105", [`journal_${bank.id}`]: "111005" });
  await k.act("finanzas", F.addIncome, { receivedOn: today, description: "Al banco propio", amount: "1000", status: "received", kind: "other", journalId: bank.id });
  await sync(k);
  const inc = await k.db.finIncome.findFirstOrThrow({ where: { description: "Al banco propio" } });
  await asiento(k, "saveConfig", "fin_income", inc.id, { "111005": 1_000, "4250": -1_000 });
  await k.act("finanzas", A.saveConfig, { [`journal_${cash.id}`]: "1105", [`journal_${bank.id}`]: "1110" });
  await k.act("finanzas", A.switchAccount, { id: (await acc(k, "111005")).id });

  // ── Bloqueo y cierre del año anterior ──
  const y = Number(today.slice(0, 4)) - 1;
  const asi25 = idOf(await k.act("finanzas", A.addEntry, { token: "c25", date: `${y}-06-30`, memo: "Venta año anterior", account_0: banco.id, debit_0: "1000000", account_1: ventas.id, credit_1: "1000000" }));
  await k.act("finanzas", A.addEntry, { token: "c25b", date: `${y}-07-31`, memo: "Gasto año anterior", account_0: varios.id, debit_0: "300000,25", account_1: banco.id, credit_1: "300000,25" });
  await k.act("finanzas", A.saveLockDate, { lockDate: "2026-02-30" }, { fails: /Fecha inválida/ });
  await k.act("finanzas", A.runCloseYear, { year: String(y + 1) }, { fails: /años terminados/ });
  await k.act("finanzas", A.runCloseYear, { year: "abc" }, { fails: /Año inválido/ });
  const pyg = await k.db.journalEntryLine.aggregate({ where: { account: { type: { in: ["INCOME", "EXPENSE"] } }, entry: { organizationId: k.org.id, date: { gte: dayDate(`${y}-01-01`), lte: dayDate(`${y}-12-31`) } } }, _sum: { debit: true, credit: true } });
  const util = r2(n(pyg._sum.credit) - n(pyg._sum.debit));
  await k.act("finanzas", A.runCloseYear, { year: String(y) });
  const cierre = await k.db.journalEntry.findFirstOrThrow({ where: { sourceType: "closing", sourceId: String(y) } });
  const net = (await neto(k, "closing", String(y))).out;
  k.check("runCloseYear", same(util > 0 ? -net["3605"] : net["3610"], Math.abs(util)), `utilidad ${util} y cierre ${JSON.stringify(net)}`);
  k.check("runCloseYear", ymd((await k.db.accountingConfig.findUniqueOrThrow({ where: { organizationId: k.org.id } })).lockDate) === `${y}-12-31`, "el año no quedó bloqueado");
  const tb = await trialBalance(k.sys, dayDate(`${y}-01-01`), dayDate(`${y}-12-31`));
  k.check("runCloseYear", tb.rows.filter((r) => ["INCOME", "EXPENSE"].includes(r.type)).every((r) => same(r.closing, 0)) && same(tb.totals.debit, tb.totals.credit), "ingresos y gastos no quedaron en cero");
  await k.act("finanzas", A.runCloseYear, { year: String(y) }, { fails: /ya está cerrado/ });
  await k.act("finanzas", A.addEntry, { token: "lk", date: `${y}-12-01`, account_0: banco.id, debit_0: "10", account_1: ventas.id, credit_1: "10" }, { fails: /cerrado|bloquead/i });
  await k.act("finanzas", A.reverse, { id: asi25, date: `${y}-12-15` }, { fails: /cerrado/ });
  await k.act("finanzas", F.addExpense, { spentOn: `${y}-10-10`, category: "rent", amount: "100", paid: "1", description: "Gasto de año cerrado" });
  await sync(k);
  const old = await k.db.finExpense.findFirstOrThrow({ where: { description: "Gasto de año cerrado" } });
  k.check("saveLockDate", ymd((await k.db.journalEntry.findFirstOrThrow({ where: { sourceType: "fin_expense", sourceId: old.id } })).date) === `${y + 1}-01-01`, "debía contabilizarse el primer día abierto");
  await k.act("finanzas", F.deleteExpense, { id: old.id }, { fails: /cerrado/ });
  await k.act("finanzas", A.reverse, { id: cierre.id }, { fails: /quita el bloqueo/ });
  await k.act("gerente", A.saveLockDate, { lockDate: "" }, { fails: /permiso/i });
  await k.act("finanzas", A.saveLockDate, { lockDate: "" });
  await k.act("finanzas", A.reverse, { id: cierre.id });
  await k.act("finanzas", A.runCloseYear, { year: String(y) });
  await k.act("finanzas", A.saveLockDate, { lockDate: "" });
  k.check("saveLockDate", !(await k.db.accountingConfig.findUniqueOrThrow({ where: { organizationId: k.org.id } })).lockDate, "seguía bloqueado");
  await cuadra(k, "contabilidad");
}
