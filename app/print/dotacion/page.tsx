import { notFound } from "next/navigation";
import { PrintButton } from "@/components/print-button";
import { pickPeriod } from "@/lib/apps/dotacion/engine";
import { Acta, actaAccess, loadActas, PRINT_CSS } from "./_acta";

export const metadata = { title: "Actas de entrega de dotación" };

/** Todas las actas del periodo (o de una sede) en un solo documento: una por página, para guardar como PDF. */
export default async function PrintActas({ searchParams }: PageProps<"/print/dotacion">) {
  const sp = await searchParams;
  const { ctx, onlyEmployeeId } = await actaAccess();
  if (onlyEmployeeId) notFound();
  const { period } = await pickPeriod(ctx, String(sp.p ?? ""));
  if (!period) notFound();
  const site = String(sp.sede ?? "");
  const ds = await ctx.db.dotacionDelivery.findMany({ where: { periodId: period.id, type: "DELIVERY", canceledAt: null }, orderBy: { deliveredAt: "asc" }, select: { id: true, employeeId: true } });
  const emps = new Map((await ctx.db.employee.findMany({ where: { id: { in: ds.map((d) => d.employeeId) } }, select: { id: true, name: true, site: true } })).map((e) => [e.id, e]));
  const ids = ds.filter((d) => !site || (site === "-" ? !emps.get(d.employeeId)?.site : emps.get(d.employeeId)?.site === site))
    .sort((a, b) => (emps.get(a.employeeId)?.name ?? "").localeCompare(emps.get(b.employeeId)?.name ?? "")).map((d) => d.id);
  const actas = await loadActas(ctx, ids);
  return (
    <>
      <style>{PRINT_CSS}</style>
      <div className="no-print flex items-center justify-between gap-4 p-4 text-sm text-stone-600">
        <span>{actas.length} {actas.length === 1 ? "acta" : "actas"}. Usa «Guardar como PDF» en el diálogo de impresión.</span>
        <PrintButton />
      </div>
      {actas.length === 0 ? <p className="p-10 text-center text-stone-500">No hay entregas para este grupo.</p> : actas.map((a) => <Acta key={a.id} a={a} />)}
    </>
  );
}
