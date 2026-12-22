import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { CAMPAIGN_STATUS, daysUntil } from "@/lib/apps/sst/psychosocial/campaign";
import { RISK_LABEL, type RiskLevel } from "@/lib/apps/sst/psychosocial/instruments";

export const metadata = { title: "Riesgo psicosocial" };

const day = (d: Date | null) => (d ? d.toLocaleDateString("es-CO", { timeZone: "America/Bogota", dateStyle: "medium" }) : "—");
const tone = (l?: string | null) => (l === "muy-alto" || l === "alto" ? "rose" : l === "medio" ? "amber" : l ? "emerald" : "slate");

/** Aplicaciones de la batería de riesgo psicosocial: avance, nivel de la empresa y próxima aplicación. */
export default async function Psychosocial() {
  const ctx = await requireModule("sst", "sst.read");
  const [campaigns, counts] = await Promise.all([
    ctx.db.psyCampaign.findMany({ orderBy: { periodStart: "desc" }, take: 100 }),
    ctx.db.psyParticipant.groupBy({ by: ["campaignId", "status"], _count: { _all: true } }),
  ]);
  const count = (id: string, st?: string) => counts.filter((c) => c.campaignId === id && (!st || c.status === st)).reduce((s, c) => s + c._count._all, 0);
  const last = campaigns.find((c) => c.status === "closed");
  const risk = (last?.companyRisk ?? {}) as Record<string, { level: RiskLevel | null; n: number }>;

  return (
    <>
      <PageHeader title="Riesgo psicosocial"
        subtitle="Batería de instrumentos del Ministerio del Trabajo (Res. 2646/2008 y 2764/2022): consentimiento, cuestionarios intralaboral (formas A y B), extralaboral, estrés y ficha de datos, calificados con los baremos oficiales. Los resultados individuales solo los ve la psicóloga responsable."
        actions={ctx.can("sst.write") ? <Link href="/sst/psicosocial/new" className={btn.primary}>Nueva aplicación</Link> : null} />
      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <Stat label="Última evaluación cerrada" value={last ? last.code : "—"} hint={last ? `${last.name} · ${day(last.closedAt)}` : "Aún no hay aplicaciones cerradas"} />
        <Stat label="Nivel intralaboral de la empresa" value={last ? (["A", "B"].filter((f) => risk[f]).map((f) => `${f}: ${risk[f].level ? RISK_LABEL[risk[f].level!].replace("Riesgo ", "") : "—"}`).join(" · ") || "—") : "—"} hint="Promedio por forma (Res. 2764/2022 art. 3)" />
        <Stat label="Próxima aplicación" value={last?.nextDueDate ? day(last.nextDueDate) : "—"} hint={last?.nextDueDate ? (daysUntil(last.nextDueDate) < 0 ? "Vencida" : `En ${daysUntil(last.nextDueDate)} días`) : "Anual si alguna forma queda en riesgo alto; si no, cada dos años"} />
      </div>
      <Card padded={false}>
        <Table head={["Aplicación", "Periodo", "Estado", "Avance", "Nivel por forma", ""]} empty={campaigns.length === 0 && "Todavía no hay aplicaciones de la batería"}>
          {campaigns.map((c) => {
            const cr = (c.companyRisk ?? {}) as Record<string, { level: RiskLevel | null }>;
            const st = CAMPAIGN_STATUS[c.status] ?? CAMPAIGN_STATUS.draft;
            return (
              <tr key={c.id}>
                <td className={td}><Link href={`/sst/psicosocial/${c.id}`} className="font-medium hover:text-[var(--ork-violet)]">{c.name}</Link><p className="text-xs text-slate-400">{c.code} · {c.psychologistName || "Sin psicóloga"}</p></td>
                <td className={`${td} text-sm`}>{day(c.periodStart)} – {day(c.periodEnd)}</td>
                <td className={td}><Badge tone={st.tone}>{st.label}</Badge></td>
                <td className={`${td} text-sm`}>{count(c.id, "completed")} de {count(c.id)} completaron</td>
                <td className={td}>{["A", "B"].filter((f) => cr[f]).map((f) => <span key={f} className="mr-1"><Badge tone={tone(cr[f].level)}>{f}: {cr[f].level ? RISK_LABEL[cr[f].level!].replace("Riesgo ", "") : "—"}</Badge></span>)}</td>
                <td className={td}><Link href={`/sst/psicosocial/${c.id}`} className={btn.small}>Abrir</Link></td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </>
  );
}
