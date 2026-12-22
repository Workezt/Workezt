import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { PageHeader } from "@/components/ui";
import { defaultConsentText, psychologistCandidates } from "@/lib/apps/sst/psychosocial/campaign";
import { CampaignForm } from "../../_form";

export const metadata = { title: "Editar aplicación de la batería psicosocial" };

export default async function EditCampaign({ params }: PageProps<"/sst/psicosocial/[id]/edit">) {
  const ctx = await requireModule("sst", "sst.write");
  const { id } = await params;
  const c = await ctx.db.psyCampaign.findUnique({ where: { id } });
  if (!c) notFound();
  const [people, responses] = await Promise.all([psychologistCandidates(ctx), ctx.db.psyResponse.count({ where: { campaignId: id } })]);
  return (
    <>
      <PageHeader title={`Editar ${c.code}`} crumbs={[{ label: "Riesgo psicosocial", href: "/sst/psicosocial" }, { label: c.code, href: `/sst/psicosocial/${c.id}` }]} />
      <CampaignForm c={c} people={people} consentDefault={defaultConsentText(ctx.org.name, c.psychologistName)} locked={responses > 0} />
    </>
  );
}
