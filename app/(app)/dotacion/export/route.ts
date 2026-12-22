import { requireModule } from "@/lib/core/context";
import { groupByGarment, loadBoard, pickPeriod } from "@/lib/apps/dotacion/engine";
import { CHECKS, CUT_LABEL, ENTITLEMENT, periodLabel, threeMonthsFrom } from "@/lib/apps/dotacion/rules";
import { buildXlsx, xlsxResponse, type Sheet } from "@/lib/apps/dotacion/xlsx";

/**
 * Dotación del periodo en Excel: Personas (con una columna por prenda para volver a importarla), Por comprar,
 * Entregas y Pendientes. ?only=comprar descarga solo lo que falta comprar.
 */
export async function GET(request: Request) {
  const ctx = await requireModule("dotacion", "dotacion.read");
  if (ctx.restricted("deny:export")) return new Response("Tu rol no permite descargar listas.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const url = new URL(request.url);
  const { period } = await pickPeriod(ctx, url.searchParams.get("p"));
  if (!period) return new Response("Dotación aún no está preparada.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const b = await loadBoard(ctx, period.id);
  const company = b.org.legalName || b.org.name;
  const name = (id: string) => b.itemMap.get(id)?.name ?? "Prenda";
  const items = [...b.itemMap.values()].filter((i) => b.people.some((p) => p.kit.some((k) => k.itemId === i.id)));
  const seeSalary = ctx.can("hr.payroll.read") || ctx.can("hr.payroll.write");

  const buy: Sheet = {
    name: "Por comprar",
    rows: [["Prenda", "Corte", "Talla", "Cantidad"], ...groupByGarment(b, b.bal.toBuy).flatMap((g) => g.sizes.map((s) => [b.itemMap.get(g.itemId)?.name ?? "", CUT_LABEL[g.cut] ?? "", s.size, s.qty]))],
  };
  if (url.searchParams.get("only") === "comprar") return xlsxResponse(buildXlsx([buy]), `Dotacion por comprar ${periodLabel(period)}.xlsx`);

  const people: Sheet = {
    name: "Personas",
    rows: [
      ["Empresa", "Nombres", "Cédula", "Fecha de ingreso", "Área", "Sede", "Cargo", "Sexo", ...(seeSalary ? ["Salario"] : []), "Derecho", "Cumple 3 meses", "Recibe", ...items.map((i) => i.name), "Por revisar"],
      ...b.people.map((p) => [
        company, p.name, p.document ?? "", p.hireDate ?? "", p.department ?? "", p.site ?? "", p.position ?? "", p.sex ?? "", ...(seeSalary ? [p.salary ?? ""] : []),
        ENTITLEMENT[p.right].label, p.hireDate ? threeMonthsFrom(p.hireDate) : "", p.receives ? "Sí" : "No",
        ...items.map((i) => { const k = p.kit.find((x) => x.itemId === i.id); return k ? k.size || "SIN TALLA" : ""; }),
        p.notes.join(", "),
      ]),
    ],
  };
  const byEmp = new Map(b.people.map((p) => [p.id, p]));
  const deliveries: Sheet = {
    name: "Entregas",
    rows: [["Número", "Fecha", "Nombres", "Cédula", "Movimiento", "Prenda", "Corte", "Talla", "Cantidad", "Devolvió talla", "Firma", "Estado", "Observación"],
      ...b.deliveries.flatMap((d) => b.lines.filter((l) => l.deliveryId === d.id).map((l) => [
        d.number, d.deliveredAt.toISOString().slice(0, 10), byEmp.get(d.employeeId)?.name ?? "", byEmp.get(d.employeeId)?.document ?? "", d.type === "EXCHANGE" ? "Cambio de talla" : "Entrega",
        name(l.itemId), CUT_LABEL[l.cut] ?? "", l.size, l.qty, l.returnedSize ?? "", d.type === "EXCHANGE" ? "" : d.signatureFileId ? "En pantalla" : "En papel", d.canceledAt ? `Anulada: ${d.cancelReason}` : "Vigente", d.note,
      ]))],
  };
  const pending: Sheet = {
    name: "Pendientes",
    rows: [["Nombres", "Cédula", "Área", "Sede", "Prenda", "Talla", "Cantidad"], ...b.people.flatMap((p) => p.pending.map((x) => [p.name, p.document ?? "", p.department ?? "", p.site ?? "", name(x.itemId), x.size || "Sin talla", x.qty]))],
  };
  const review: Sheet = {
    name: "Por revisar",
    rows: [["Nombres", ...Object.values(CHECKS)], ...b.people.filter((p) => p.checks.size).map((p) => [p.name, ...Object.keys(CHECKS).map((k) => (p.checks.has(k) ? "Sí" : ""))])],
  };
  return xlsxResponse(buildXlsx([people, buy, deliveries, pending, review]), `Dotacion ${periodLabel(period)}.xlsx`);
}
