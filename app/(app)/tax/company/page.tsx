import { requireModule } from "@/lib/core/context";
import { Card, PageHeader } from "@/components/ui";
import { nitDv, orgProfile, splitNit } from "@/lib/apps/tax/fiscal";
import { ProfileForm } from "../_ui/profile-form";

export const metadata = { title: "Datos tributarios de la empresa" };

export default async function Company() {
  const ctx = await requireModule("tax", "tax.read");
  const p = await orgProfile(ctx);
  const org = await ctx.db.organization.findUnique({ where: { id: ctx.orgId }, select: { name: true, legalName: true, taxId: true } });
  const nit = splitNit(org?.taxId ?? "");
  const data = p ?? {
    personType: "JURIDICA", idType: "31", idNumber: nit.number, dv: nit.dv || nitDv(nit.number), legalName: org?.legalName || org?.name || "", tradeName: "", vatRegime: "RESPONSABLE_IVA",
    responsibilities: [] as string[], incomeDeclarant: true, invoiceObligated: true, cityCode: "", cityName: "", department: "", address: "", postalCode: "",
    einvoiceEmail: "", phone: "", ciiu: "", icaRatePerMil: 0, defaultConceptId: null, vatPeriod: "BIMESTRAL", icaPeriod: "ANUAL",
  };
  return (
    <>
      <PageHeader title="Empresa (RUT)" subtitle="Con estos datos se calculan las retenciones y se emiten los documentos electrónicos. Cópialos del RUT vigente." crumbs={[{ label: "Impuestos", href: "/tax" }, { label: "Empresa" }]} />
      <Card><ProfileForm partnerType="org" partnerId={ctx.orgId} p={data} canWrite={ctx.can("tax.write")} /></Card>
      <p className="mt-3 text-xs text-slate-400">Gran contribuyente (O-13) o agente de retención de IVA (O-23) activan la ReteIVA en las compras. Una persona jurídica siempre es agente de retención en la fuente.</p>
    </>
  );
}
