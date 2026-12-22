import { requireModule } from "@/lib/core/context";
import { PrintButton } from "@/components/print-button";
import { money } from "@/lib/ui/format";
import { certificates220 } from "@/lib/apps/tax/forms/f220";
import { BOX_220 } from "@/lib/apps/tax/forms/boxes";
import { DRAFT_NOTICE } from "@/lib/apps/tax/forms/common";
import { orgProfile } from "@/lib/apps/tax/fiscal";
import { splitPersonName } from "@/lib/apps/tax/exogena/thirds";

export const metadata = { title: "Certificado de ingresos y retenciones (220)" };

const DOC: Record<string, string> = { CC: "13", CE: "22", TI: "12", PPT: "48", PEP: "47", PASAPORTE: "41", NIT: "31" };

/** Formulario 220 por colaborador (o todos), para imprimir o guardar como PDF. Casillas según el formulario DIAN 2026. */
export default async function Print220({ searchParams }: PageProps<"/print/tax/220">) {
  const ctx = await requireModule("tax", "tax.read");
  if (!ctx.can("hr.payroll.read")) return <p className="p-10 text-sm">Necesitas el permiso de ver nómina.</p>;
  const sp = await searchParams;
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : new Date().getFullYear() - 1;
  const [org, { rows }] = await Promise.all([orgProfile(ctx), certificates220(ctx, year, sp.employee ? String(sp.employee) : undefined)]);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
  const Row = ({ k, v }: { k: keyof typeof BOX_220; v: number }) => (
    <tr className="border-b border-stone-200"><td className="w-12 py-1 text-center font-mono text-xs">{BOX_220[k].box}</td><td className="py-1">{BOX_220[k].label}</td><td className="py-1 text-right tabular-nums">{money(Math.round(v / 1000) * 1000)}</td></tr>
  );
  return (
    <main className="mx-auto max-w-[820px] bg-white p-8 text-sm text-stone-900 print:p-0">
      <div className="mb-4 flex items-center justify-between print:hidden"><p className="rounded bg-amber-100 px-3 py-1 text-amber-900">{DRAFT_NOTICE}. El formulario oficial se diligencia en el portal DIAN (Formulario 220).</p><PrintButton /></div>
      {rows.length === 0 && <p>No hay desprendibles publicados en {year}.</p>}
      {rows.map(({ employee: e, income: i }) => {
        const nm = splitPersonName(e.name);
        return (
          <section key={e.id} className="mb-10 break-after-page">
            <h1 className="text-center font-display text-lg uppercase">Certificado de ingresos y retenciones por rentas de trabajo y de pensiones</h1>
            <p className="mb-1 text-center text-xs">Formulario 220 · Año gravable {year} · Borrador para revisión</p>
            <p className="mb-4 text-center text-xs text-amber-800">{DRAFT_NOTICE}</p>
            <table className="mb-4 w-full border border-stone-400 text-xs">
              <tbody>
                <tr><td className="border p-1">5. NIT retenedor: {org?.idNumber || "—"}</td><td className="border p-1">6. DV: {org?.dv || "—"}</td><td className="border p-1" colSpan={2}>11. Razón social: {org?.legalName || ctx.org.name}</td></tr>
                <tr><td className="border p-1">24. Tipo de documento: {DOC[e.documentType] ?? e.documentType}</td><td className="border p-1">25. Número: {e.documentNumber || "—"}</td><td className="border p-1" colSpan={2}>26–29. Apellidos y nombres: {[nm.last1, nm.last2, nm.first1, nm.first2].filter(Boolean).join(" ")} <span className="text-amber-700">(verifica el orden)</span></td></tr>
                <tr><td className="border p-1">30. Periodo: {year}-01-01</td><td className="border p-1">31. a {year}-12-31</td><td className="border p-1">32. Fecha de expedición: {today}</td><td className="border p-1">33. Lugar: {org?.cityName || "—"} · 34–35. Dpto/Mpio: {org?.cityCode || "—"}</td></tr>
              </tbody>
            </table>
            <table className="mb-4 w-full border-collapse">
              <thead><tr className="border-b-2 border-stone-700 text-left text-xs"><th>Casilla</th><th>Concepto de los ingresos</th><th className="text-right">Valor</th></tr></thead>
              <tbody>
                <Row k="salaries" v={i.salaries} /><Row k="benefits" v={i.benefits} /><Row k="otherPayments" v={i.otherPayments} /><Row k="severance" v={i.severance} />
                <tr className="border-b border-stone-200 font-semibold"><td className="py-1 text-center font-mono text-xs">{BOX_220.gross.box}</td><td>{BOX_220.gross.label}</td><td className="text-right tabular-nums">{money(Math.round(i.salaries / 1000) * 1000 + Math.round(i.benefits / 1000) * 1000 + Math.round(i.otherPayments / 1000) * 1000 + Math.round(i.severance / 1000) * 1000)}</td></tr>
              </tbody>
            </table>
            <table className="mb-4 w-full border-collapse">
              <thead><tr className="border-b-2 border-stone-700 text-left text-xs"><th>Casilla</th><th>Concepto de los aportes y retención</th><th className="text-right">Valor</th></tr></thead>
              <tbody><Row k="health" v={i.health} /><Row k="pension" v={i.pension} /><Row k="voluntary" v={i.voluntary} /><Row k="afc" v={i.afc} /><Row k="withholding" v={i.withholding} /></tbody>
            </table>
            <p className="text-xs text-stone-600">Casillas 37 a 41, 43 a 45 y 48 a 51 en cero (Workezt no registra bonos de alimentación, honorarios a empleados, viáticos, gastos de representación, cesantías consignadas al fondo ni pensiones). Las casillas 61 a 82 las diligencia el trabajador. Valores aproximados al múltiplo de mil (art. 577 E.T.).</p>
            <p className="mt-10 w-64 border-t border-stone-400 pt-1 text-xs">Firma del retenedor</p>
          </section>
        );
      })}
    </main>
  );
}
