import { requireModule } from "@/lib/core/context";
import { ACCOUNT_TYPE_LABEL, balanceSheet, COSTS_HIDDEN_MSG, dayDate, incomeStatement, isCostAccount, ledger, localDay, trialBalance } from "@/lib/apps/accounting";

/**
 * Descarga los reportes contables en CSV (punto y coma, coma decimal y BOM: abre bien en Excel en español).
 * ?r=trial|pl|bs|ledger&from=AAAA-MM-DD&to=AAAA-MM-DD[&account=id]
 */
const isYmd = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(dayDate(v).getTime());
const num = (v: number) => v.toFixed(2).replace(".", ",");
/** Texto seguro para Excel: comillas si hace falta y sin fórmulas (=, +, -, @ al inicio). */
const txt = (v: unknown) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const cell = (v: unknown) => (typeof v === "number" ? num(v) : txt(v));

export async function GET(request: Request) {
  const ctx = await requireModule("accounting", "accounting.read");
  if (ctx.restricted("deny:export")) return new Response("Tu rol no permite descargar listas.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const url = new URL(request.url);
  const r = url.searchParams.get("r") ?? "";
  const today = localDay();
  const from = isYmd(url.searchParams.get("from")) ? url.searchParams.get("from")! : `${today.slice(0, 4)}-01-01`;
  const to = isYmd(url.searchParams.get("to")) ? url.searchParams.get("to")! : today;
  if (from > to) return new Response("La fecha inicial es posterior a la final", { status: 400 });
  const fromDate = dayDate(from), toDate = dayDate(to);
  // «Ocultar costos» (deny:costs): sin estado de resultados ni balance general, sin cuentas de costo (6, 7) ni de resultado (36)
  const hideCosts = ctx.restricted("deny:costs");
  const denied = () => new Response(COSTS_HIDDEN_MSG, { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  if (hideCosts && (r === "pl" || r === "bs")) return denied();
  let rows: unknown[][];
  let name: string;

  if (r === "trial") {
    const tb = await trialBalance(ctx, fromDate, toDate);
    rows = [["Código", "Cuenta", "Tipo", "Saldo inicial", "Débitos", "Créditos", "Saldo final"],
      ...tb.rows.filter((x) => !hideCosts || !isCostAccount(x.code)).map((x) => [x.code, x.name, ACCOUNT_TYPE_LABEL[x.type] ?? x.type, x.opening, x.debit, x.credit, x.closing]),
      ...(hideCosts ? [] : [["", "Totales", "", "", tb.totals.debit, tb.totals.credit, ""]])];
    name = `balance-de-prueba-${from}-a-${to}`;
  } else if (r === "pl") {
    const is = await incomeStatement(ctx, fromDate, toDate);
    const block = (title: string, groups: typeof is.income, total: number) => [
      [title, "", "", ""],
      ...groups.flatMap((g) => [[g.code, g.name, "", g.total], ...g.accounts.map((a) => [a.code, a.name, a.amount, ""])]),
      [`Total ${title.toLowerCase()}`, "", "", total],
    ];
    rows = [["Código", "Concepto", "Cuenta", "Grupo"],
      ...block("Ingresos", is.income, is.totalIncome), ...block("Costos", is.costs, is.totalCosts),
      ["Utilidad bruta", "", "", is.grossProfit],
      ...block("Gastos", is.expenses, is.totalExpenses),
      [is.netResult >= 0 ? "Utilidad del periodo" : "Pérdida del periodo", "", "", is.netResult]];
    name = `estado-de-resultados-${from}-a-${to}`;
  } else if (r === "bs") {
    const bs = await balanceSheet(ctx, toDate);
    const block = (groups: typeof bs.assets) => groups.flatMap((g) => [[g.code, g.name, "", g.total], ...g.accounts.map((a) => [a.code, a.name, a.amount, ""])]);
    rows = [["Código", "Concepto", "Cuenta", "Grupo"],
      ["Activo", "", "", ""], ...block(bs.assets), ["Total activo", "", "", bs.totalAssets],
      ["Pasivo", "", "", ""], ...block(bs.liabilities), ["Total pasivo", "", "", bs.totalLiabilities],
      ["Patrimonio", "", "", ""], ...block(bs.equity), ["", "Resultado del periodo (sin cerrar)", "", bs.unclosed], ["Total patrimonio", "", "", bs.totalEquity],
      ["Total pasivo + patrimonio", "", "", Math.round((bs.totalLiabilities + bs.totalEquity) * 100) / 100]];
    name = `balance-general-al-${to}`;
  } else if (r === "ledger") {
    // ctx.db filtra por empresa: una cuenta de otra empresa no se encuentra
    const account = await ctx.db.account.findUnique({ where: { id: url.searchParams.get("account") ?? "" }, select: { id: true, code: true } });
    if (!account) return new Response("Elige una cuenta", { status: 400 });
    if (hideCosts && isCostAccount(account.code)) return denied();
    const lg = await ledger(ctx, account.id, fromDate, toDate, 50_000);
    rows = [["Fecha", "Asiento", "Tercero", "NIT", "Concepto", "Débito", "Crédito", "Saldo"],
      ["", "", "", "", "Saldo inicial", "", "", lg.opening],
      ...lg.rows.map((x) => [x.entry.date.toISOString().slice(0, 10), x.entry.number, x.partnerName, x.partnerNit, x.description || x.entry.memo, x.debit, x.credit, x.balance]),
      ["", "", "", "", "Saldo final", "", "", lg.closing]];
    name = `libro-mayor-${lg.account.code}-${from}-a-${to}`;
  } else {
    return new Response("Reporte no válido", { status: 400 });
  }
  const csv = rows.map((l) => l.map(cell).join(";")).join("\r\n");
  return new Response(`﻿${csv}\r\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"`, "Cache-Control": "private, no-store" },
  });
}
