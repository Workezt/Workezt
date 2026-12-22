import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { Card, Empty, PageHeader } from "@/components/ui";
import { isPsychologist, psychologistAccess } from "@/lib/apps/sst/psychosocial/campaign";
import type { InstrumentKey } from "@/lib/apps/sst/psychosocial/instruments";
import { RespondFlow } from "../../../../_ui/respond";
import { transcribeAction, transcribeConsentAction } from "../../../../actions";

export const metadata = { title: "Transcribir formatos · batería psicosocial", robots: { index: false } };

/** La psicóloga transcribe el consentimiento y los cuestionarios diligenciados en papel. */
export default async function Transcribe({ params, searchParams }: PageProps<"/sst/psicosocial/[id]/p/[pid]/transcribir">) {
  const ctx = await requireModule("sst", "sst.read");
  const [{ id, pid }, sp] = await Promise.all([params, searchParams]);
  const c = await ctx.db.psyCampaign.findUnique({ where: { id } });
  if (!c) notFound();
  if (!isPsychologist(ctx, c)) return <><PageHeader title="Transcribir formatos" /><Empty title="Solo la psicóloga responsable de esta aplicación puede transcribir respuestas." /></>;
  const a = await psychologistAccess(ctx, pid);
  if (a.campaign.id !== id) notFound();
  const emp = await ctx.db.employee.findUnique({ where: { id: a.participant.employeeId }, select: { name: true } });
  const base = `/sst/psicosocial/${id}/p/${pid}/transcribir`;
  return (
    <>
      <PageHeader title={`Transcribir · ${emp?.name ?? ""}`} crumbs={[{ label: "Riesgo psicosocial", href: "/sst/psicosocial" }, { label: c.code, href: `/sst/psicosocial/${id}` }]}
        subtitle={c.status !== "open" ? "La aplicación no está abierta." : `Forma ${a.participant.forma}. Registre exactamente lo que el trabajador marcó en el formato impreso.`} />
      <Card>
        {c.status !== "open" ? <p className="text-sm text-slate-500">Abra la aplicación para transcribir.</p> : (
          <RespondFlow a={a} requested={typeof sp.i === "string" ? sp.i : undefined} href={(i) => `${base}?i=${i}`}
            consentAction={transcribeConsentAction.bind(null, pid)} saveAction={(i: InstrumentKey) => transcribeAction.bind(null, pid, i)} defaultName={emp?.name} />
        )}
      </Card>
    </>
  );
}
