import { requireModule } from "@/lib/core/context";
import { PageHeader } from "@/components/ui";
import { defaultConsentText, psychologistCandidates } from "@/lib/apps/sst/psychosocial/campaign";
import { CampaignForm } from "../_form";

export const metadata = { title: "Nueva aplicación de la batería psicosocial" };

export default async function NewCampaign() {
  const ctx = await requireModule("sst", "sst.write");
  const people = await psychologistCandidates(ctx);
  return (
    <>
      <PageHeader title="Nueva aplicación de la batería" crumbs={[{ label: "Riesgo psicosocial", href: "/sst/psicosocial" }]} />
      <CampaignForm people={people} consentDefault={defaultConsentText(ctx.org.name, "")} />
    </>
  );
}
