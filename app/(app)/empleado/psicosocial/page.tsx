import NextLink from "next/link";
import { Badge, Card, Empty, PageHeader } from "@/components/ui";
import { PARTICIPANT_STATUS } from "@/lib/apps/sst/psychosocial/campaign";
import { NoProfile, portal } from "../_me";

export const metadata = { title: "Evaluación psicosocial" };

/** Evaluaciones de riesgo psicosocial abiertas para la persona (solo si la empresa activó la aplicación en línea). */
export default async function MyPsychosocial() {
  const { ctx, me } = await portal();
  if (!me) return <NoProfile title="Evaluación psicosocial" />;
  const parts = await ctx.db.psyParticipant.findMany({ where: { employeeId: me.id }, orderBy: { createdAt: "desc" } });
  const camps = await ctx.db.psyCampaign.findMany({ where: { id: { in: parts.map((p) => p.campaignId) }, status: "open", virtualEnabled: true } });
  const open = parts.filter((p) => camps.some((c) => c.id === p.campaignId));
  return (
    <>
      <PageHeader title="Evaluación psicosocial" subtitle="Cuestionarios de la batería de riesgo psicosocial del Ministerio del Trabajo. Sus respuestas son confidenciales: solo la psicóloga responsable conoce sus resultados." />
      {open.length === 0 ? <Empty title="No tiene evaluaciones pendientes en línea.">Si la empresa aplica la evaluación en papel, la psicóloga le indicará cuándo y dónde.</Empty> : (
        <Card padded={false}>
          <ul className="divide-y divide-slate-100">
            {open.map((p) => {
              const c = camps.find((x) => x.id === p.campaignId)!;
              const st = PARTICIPANT_STATUS[p.status] ?? PARTICIPANT_STATUS.pending;
              return (
                <li key={p.id} className="flex items-center justify-between gap-3 p-4">
                  <div><NextLink href={`/empleado/psicosocial/${p.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{c.name}</NextLink><p className="text-xs text-slate-400">Psicóloga responsable: {c.psychologistName}</p></div>
                  <Badge tone={st.tone}>{st.label}</Badge>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </>
  );
}
