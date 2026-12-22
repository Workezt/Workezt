import { Card, Empty, PageHeader } from "@/components/ui";
import { portalAccess } from "@/lib/apps/sst/psychosocial/campaign";
import type { InstrumentKey } from "@/lib/apps/sst/psychosocial/instruments";
import { RespondFlow } from "../../../sst/psicosocial/_ui/respond";
import { NoProfile, portal } from "../../_me";
import { myConsentAction, mySaveAction } from "../actions";

export const metadata = { title: "Evaluación psicosocial", robots: { index: false } };

export default async function MyEvaluation({ params, searchParams }: PageProps<"/empleado/psicosocial/[pid]">) {
  const { ctx, me } = await portal();
  if (!me) return <NoProfile title="Evaluación psicosocial" />;
  const [{ pid }, sp] = await Promise.all([params, searchParams]);
  const a = await portalAccess(ctx, me.id, pid).catch(() => null);
  if (!a) return <><PageHeader title="Evaluación psicosocial" /><Empty title="Esta evaluación no está disponible para responder en línea." /></>;
  return (
    <>
      <PageHeader title={a.campaign.name} crumbs={[{ label: "Evaluación psicosocial", href: "/empleado/psicosocial" }]} subtitle="Sus respuestas se guardan cifradas y solo las conoce la psicóloga responsable." />
      <Card>
        <RespondFlow a={a} requested={typeof sp.i === "string" ? sp.i : undefined} href={(i) => `/empleado/psicosocial/${pid}?i=${i}`}
          consentAction={myConsentAction.bind(null, pid)} saveAction={(i: InstrumentKey) => mySaveAction.bind(null, pid, i)} defaultName={me.name} />
      </Card>
    </>
  );
}
