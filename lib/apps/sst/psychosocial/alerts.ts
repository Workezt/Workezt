// Recordatorio de reaplicación de la batería (cálculo puro; lo suma `legalAlerts` del SG-SST).
//
// Res. 2764/2022 art. 3: la evaluación es anual si la empresa tiene factores intralaborales de riesgo alto (o con efectos
// negativos en la salud, el bienestar o el trabajo) y cada dos años si el riesgo es medio o bajo; el nivel se calcula por
// separado para la forma A y la B, y si alguna es alta o muy alta, anual. La periodicidad cuenta desde el inicio de las
// acciones de intervención. `nextDueDate` lo calcula `closeCampaign` / `setInterventionStart` (campaign.ts).

const DAY = 86_400_000;

export type PsyAlertCampaign = { id: string; code: string; name: string; status: string; nextDueDate: Date | null; closedAt: Date | null; interventionStart?: Date | null };
export type PsyAlert = { kind: "psicosocial"; recordId: string; title: string; detail: string; norm: string; due: Date; href: string };

/**
 * Una alerta por la última aplicación cerrada cuando la próxima vence en los próximos 60 días o ya venció, y no hay otra
 * aplicación abierta o en preparación posterior. Sin aplicaciones cerradas no se avisa nada.
 */
export function psychosocialAlerts(campaigns: PsyAlertCampaign[], now = new Date()): PsyAlert[] {
  const closed = campaigns.filter((c) => c.status === "closed" && c.nextDueDate).sort((a, b) => b.closedAt!.getTime() - a.closedAt!.getTime());
  const last = closed[0];
  if (!last?.nextDueDate) return [];
  const inProgress = campaigns.some((c) => c.status !== "closed" && c.id !== last.id);
  if (inProgress) return [];
  if (last.nextDueDate.getTime() - now.getTime() > 60 * DAY) return [];
  const from = last.interventionStart ?? last.closedAt;
  const months = from && last.nextDueDate.getTime() - from.getTime() < 18 * 30 * DAY ? "anual" : "cada dos años";
  return [{
    kind: "psicosocial", recordId: last.id,
    title: `Reaplicar la batería de riesgo psicosocial (${last.code})`,
    detail: `La última evaluación (${last.name}) define una periodicidad ${months}. Programe la nueva aplicación con la psicóloga responsable.`,
    norm: "Res. 2764/2022 art. 3 · anual con riesgo alto, cada 2 años con riesgo medio o bajo",
    due: last.nextDueDate, href: "/sst/psicosocial",
  }];
}
