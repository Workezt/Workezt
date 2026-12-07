import { requireModule } from "@/lib/core/context";
import { PrintButton } from "@/components/print-button";
import { money, num } from "@/lib/ui/format";
import { certificateData, KIND_LABEL } from "@/lib/apps/tax/withholding";
import { orgProfile } from "@/lib/apps/tax/fiscal";

export const metadata = { title: "Certificado de retención" };

/** Certificado de retención en la fuente / IVA / ICA (art. 381 E.T. y Decreto 1625 de 2016). */
export default async function Certificate({ searchParams }: PageProps<"/print/tax/certificate">) {
  const ctx = await requireModule("tax", "tax.read");
  const sp = await searchParams;
  const year = Number(sp.year) > 2000 ? Number(sp.year) : new Date().getFullYear() - 1;
  const kind = KIND_LABEL[String(sp.kind)] ? String(sp.kind) : "RTEFTE";
  const bim = Number(sp.bim) >= 1 && Number(sp.bim) <= 6 ? Number(sp.bim) : 0;
  const from = bim ? new Date(Date.UTC(year, (bim - 1) * 2, 1)) : new Date(Date.UTC(year, 0, 1));
  const to = bim ? new Date(Date.UTC(year, bim * 2, 1)) : new Date(Date.UTC(year + 1, 0, 1));
  const partner = { idNumber: String(sp.id ?? ""), name: String(sp.name ?? "") };
  const [org, data] = await Promise.all([orgProfile(ctx), certificateData(ctx, { partnerIdNumber: partner.idNumber, partnerName: partner.name, kind, from, to })]);
  const today = new Date().toLocaleDateString("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "long", year: "numeric" });
  return (
    <main className="mx-auto max-w-[800px] bg-white p-10 text-sm text-stone-900 print:p-0">
      <div className="mb-6 flex items-start justify-between">
        <div>
          <p className="font-semibold">{org?.legalName ?? ctx.org.name}</p>
          <p>NIT {org?.idNumber ?? "—"}{org?.dv ? `-${org.dv}` : ""}</p>
          <p>{[org?.address, org?.cityName].filter(Boolean).join(", ")}</p>
        </div>
        <span className="print:hidden"><PrintButton /></span>
      </div>
      <h1 className="mb-1 text-center font-display text-xl uppercase">Certificado de {KIND_LABEL[kind].toLowerCase()}</h1>
      <p className="mb-6 text-center">{bim ? `Bimestre ${bim} de ${year}` : `Año gravable ${year}`}</p>
      <p className="mb-4">El agente de retención certifica que durante el periodo indicado practicó a <b>{partner.name}</b>, identificado con el documento <b>{partner.idNumber || "—"}</b>, las siguientes retenciones, que fueron declaradas y consignadas oportunamente a favor de la {kind === "RTEICA" ? `tesorería de ${org?.cityName || "el municipio"}` : "Dirección de Impuestos y Aduanas Nacionales (DIAN)"} en {org?.cityName || "la ciudad del agente"}.</p>
      <table className="mb-6 w-full border-collapse">
        <thead><tr className="border-b-2 border-stone-700 text-left"><th className="py-1">Concepto</th><th className="text-right">Tarifa</th><th className="text-right">Base sometida a retención</th><th className="text-right">Valor retenido</th></tr></thead>
        <tbody>
          {data.lines.map((l) => <tr key={l.concept + l.rate} className="border-b border-stone-200"><td className="py-1">{l.concept}</td><td className="text-right">{num(l.rate)} %</td><td className="text-right">{money(l.base)}</td><td className="text-right">{money(l.amount)}</td></tr>)}
          <tr className="font-semibold"><td className="py-1">Total</td><td /><td className="text-right">{money(data.base)}</td><td className="text-right">{money(data.amount)}</td></tr>
        </tbody>
      </table>
      <p className="mb-16">Expedido el {today}. {kind === "RTEFTE" ? "Este certificado se expide en cumplimiento del artículo 381 del Estatuto Tributario." : ""} Los certificados expedidos por computador no requieren firma autógrafa (art. 10 del Decreto 836 de 1991).</p>
      <p className="border-t border-stone-400 pt-1 w-64">Agente retenedor</p>
    </main>
  );
}
