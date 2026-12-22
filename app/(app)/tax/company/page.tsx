import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, PageHeader } from "@/components/ui";
import { taxConfig } from "@/lib/apps/tax/config";
import { saveAgentAction } from "../actions";
import { nitDv, orgProfile, splitNit } from "@/lib/apps/tax/fiscal";
import { ProfileForm } from "../_ui/profile-form";

export const metadata = { title: "Datos tributarios de la empresa" };

export default async function Company() {
  const ctx = await requireModule("tax", "tax.read");
  const [p, tc] = await Promise.all([orgProfile(ctx), taxConfig(ctx)]);
  const canWrite = ctx.can("tax.write");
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
      <Card><ProfileForm partnerType="org" partnerId={ctx.orgId} p={data} canWrite={canWrite} /></Card>
      <Card title="Agente retenedor" className="mt-6">
        <ActionForm action={saveAgentAction} className="space-y-3">
          <fieldset disabled={!canWrite} className="space-y-2 text-sm">
            <label className="flex items-start gap-2"><input type="checkbox" name="reteIca" defaultChecked={tc.agent.reteIca} className="mt-1" /><span>Agente de retención de ICA en el municipio <span className="block text-xs text-slate-500">Lo designa el acuerdo municipal (en Bogotá, entre otros, los grandes contribuyentes y quienes la Secretaría de Hacienda designe). Sin esta marca no se practica ReteICA en las compras.</span></span></label>
            <label className="flex items-start gap-2"><input type="checkbox" name="naturalPerson" defaultChecked={tc.agent.naturalPerson} className="mt-1" /><span>Persona natural agente de retención en la fuente <span className="block text-xs text-slate-500">Si en el año anterior tuvo ingresos brutos o patrimonio bruto de 30.000 UVT o más (art. 368-2 E.T.). Una persona jurídica siempre es agente.</span></span></label>
          </fieldset>
          {canWrite && <SubmitButton className={btn.secondary}>Guardar</SubmitButton>}
        </ActionForm>
      </Card>
      <p className="mt-3 text-xs text-slate-400">Gran contribuyente (O-13) o agente de retención de IVA (O-23) activan la ReteIVA en las compras. Una persona jurídica siempre es agente de retención en la fuente.</p>
    </>
  );
}
