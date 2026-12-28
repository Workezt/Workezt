import { type Kit, load, pdf, plus, png } from "./kit";
import { decideDocument, payAdvance } from "@/lib/apps/expense-reports";

const n = (v: unknown) => Number(v ?? 0);

export async function run(k: Kit) {
  const G = await load("app/(app)/empleado/gastos/actions.ts"), db = k.db, me = k.emp.raso.id;
  const advance = (purpose: string) => db.employeeAdvance.findFirstOrThrow({ where: { purpose, employeeId: me } });
  const report = (title: string) => db.expenseReport.findFirstOrThrow({ where: { title, employeeId: me }, include: { lines: { orderBy: { createdAt: "asc" } } } });
  const fin = await k.ctx("finanzas");

  // ── Anticipos ──
  await k.act("raso", G.myAdvanceAction, { amount: "300000", purpose: "Viáticos Cali" });
  await k.act("raso", G.myAdvanceAction, { amount: "0", purpose: "Nada" }, { fails: /mayor que cero/ });
  await k.act("raso", G.myAdvanceAction, { amount: "1000", purpose: "" }, { fails: /para qué/ });
  await k.act("ajeno", G.myAdvanceAction, { amount: "1000", purpose: "x" }, { fails: /ficha de colaborador/ });
  const a = await advance("Viáticos Cali");
  k.check("myAdvanceAction", a.status === "requested" && n(a.amount) === 300_000 && (await db.approval.count({ where: { entityId: a.id, status: "PENDING" } })) === 1, "pedido con una aprobación");
  await k.act("raso", G.myAdvanceAction, { amount: "50000", purpose: "Taxi" });
  const taxi = await advance("Taxi");
  await k.act("raso2", G.myCancelAdvanceAction, { id: taxi.id }, { fails: /Solo se anula/ });
  await k.act("raso", G.myCancelAdvanceAction, { id: taxi.id });
  await k.act("raso", G.myCancelAdvanceAction, { id: taxi.id }, { fails: /Solo se anula/ });
  k.check("myCancelAdvanceAction", (await advance("Taxi")).status === "canceled" && !(await db.approval.count({ where: { entityId: taxi.id, status: "PENDING" } })), "anulado, sin aprobación pendiente");
  await k.act("raso", G.myReportAction, { title: "Antes de tiempo", advanceId: a.id }, { fails: /anticipo girado/ });
  await decideDocument(fin, "employee_advance", a.id, true);
  await payAdvance(fin, a.id, {});
  await k.act("raso", G.myCancelAdvanceAction, { id: a.id }, { fails: /aún no se ha girado/ });

  // ── Legalización ──
  await k.act("raso", G.myReportAction, { title: "", advanceId: "" }, { fails: /Ponle un nombre/ });
  await k.act("raso2", G.myReportAction, { title: "Ajeno", advanceId: a.id }, { fails: /no encontrado/ });
  await k.act("raso", G.myReportAction, { title: "Viaje a Cali (portal)", advanceId: a.id });
  let r = await report("Viaje a Cali (portal)");
  k.check("myReportAction", r.status === "draft" && r.advanceId === a.id, "borrador contra el anticipo");
  await k.act("raso", G.mySubmitAction, { id: r.id }, { fails: /al menos un gasto/ });
  const line = { reportId: r.id, spentOn: plus(-1), category: "travel", amount: "119000", taxRate: "19", taxAmount: "", vendor: "Hotel Sol", vendorNit: "900111222", description: "Hotel" };
  await k.act("raso", G.myLineAction, { ...line, receipt: pdf("hotel.pdf") });
  await k.act("raso", G.myLineAction, { ...line, amount: "81000", taxRate: "0", vendor: "Taxi", description: "Taxi" });
  await k.act("raso", G.myLineAction, { ...line, vendor: "Error", description: "Error" });
  await k.act("raso", G.myLineAction, { ...line, spentOn: plus(2) }, { fails: /futura/ });
  await k.act("raso", G.myLineAction, { ...line, amount: "" }, { fails: /valor|número|mayor/i });
  await k.act("raso", G.myLineAction, { ...line, vendor: "" }, { fails: /a quién le pagaste/ });
  await k.act("raso", G.myLineAction, { ...line, category: "inventada" }, { fails: /Categoría inválida/ });
  await k.act("raso2", G.myLineAction, line, { fails: /no encontrada/ });
  r = await report("Viaje a Cali (portal)");
  k.check("myLineAction", r.lines.length === 3 && n(r.total) === 319_000 && n(r.taxTotal) === 38_000 && n(r.lines[0].taxAmount) === 19_000, `total ${r.total}, IVA ${r.taxTotal}`);
  await k.act("raso2", G.myRemoveLineAction, { id: r.lines[2].id }, { fails: /no encontrada/ });
  await k.act("raso", G.myRemoveLineAction, { id: r.lines[2].id });
  await k.act("raso", G.myRemoveLineAction, { id: r.lines[2].id }, { fails: /ya no existe/ });
  k.check("myRemoveLineAction", n((await report("Viaje a Cali (portal)")).total) === 200_000, "el total baja");
  await k.act("raso", G.mySubmitAction, { id: r.id }, { fails: /Falta el soporte/ });
  await k.act("raso", G.myReceiptAction, { id: r.lines[1].id }, { fails: /Elige el archivo/ });
  await k.act("raso2", G.myReceiptAction, { id: r.lines[1].id, receipt: png() }, { fails: /no encontrado/ });
  await k.act("raso", G.myReceiptAction, { id: r.lines[1].id, receipt: png("taxi.png") });
  k.check("myReceiptAction", (await db.fileObject.count({ where: { entityId: r.lines[1].id } })) === 1, "soporte adjunto");
  await k.act("raso2", G.mySubmitAction, { id: r.id }, { fails: /no encontrada/ });
  await k.act("raso", G.mySubmitAction, { id: r.id });
  await k.act("raso", G.mySubmitAction, { id: r.id }, { fails: /ya se envió/ });
  await k.act("raso", G.myLineAction, line, { fails: /ya se envió/ });
  await k.act("raso", G.myDeleteAction, { id: r.id }, { fails: /ya se envió/ });
  k.check("mySubmitAction", (await db.approval.count({ where: { entityId: r.id, status: "PENDING" } })) === 1, "una sola aprobación");
  await decideDocument(fin, "expense_report", r.id, false, "Falta detalle");
  k.check("mySubmitAction", (await report("Viaje a Cali (portal)")).status === "rejected", "rechazada por Finanzas");
  await k.act("raso", G.myLineAction, { ...line, amount: "10000", taxRate: "", vendor: "Peaje", description: "Peaje", receipt: png("peaje.png") });
  k.check("myLineAction", (await report("Viaje a Cali (portal)")).status === "draft", "al corregir vuelve a borrador");
  await k.act("raso", G.mySubmitAction, { id: r.id });
  await decideDocument(fin, "expense_report", r.id, true);
  r = await report("Viaje a Cali (portal)");
  k.check("mySubmitAction", n(r.total) === 210_000 && n(r.advanceApplied) === 210_000 && n(r.balance) === -90_000 && r.lines.every((l) => l.finExpenseId), `aprobada: aplicado ${r.advanceApplied}, saldo ${r.balance}`);

  // ── Borrar un borrador ──
  await k.act("raso", G.myReportAction, { title: "Por error", advanceId: "" });
  const bad = await report("Por error");
  await k.act("raso", G.myLineAction, { ...line, reportId: bad.id, receipt: pdf("x.pdf") });
  const l = (await report("Por error")).lines[0];
  await k.act("raso2", G.myDeleteAction, { id: bad.id }, { fails: /no encontrada/ });
  await k.act("raso", G.myDeleteAction, { id: bad.id });
  k.check("myDeleteAction", !(await db.expenseReport.count({ where: { id: bad.id } })) && !(await db.fileObject.count({ where: { entityId: l.id } })), "se borra con gastos y soportes");
}
