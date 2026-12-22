import type { ActionResult } from "@/components/action-form";
import type { Access, ResponseData } from "@/lib/apps/sst/psychosocial/campaign";
import { readResponse } from "@/lib/apps/sst/psychosocial/campaign";
import { INSTRUMENT_ORDER, INSTRUMENT_SHORT, type Forma, type InstrumentKey } from "@/lib/apps/sst/psychosocial/instruments";
import { ConsentForm } from "./consent";
import { Questionnaire } from "./questionnaire";

type Action = (prev: ActionResult, form: FormData) => Promise<ActionResult>;

/** Estado de cada instrumento de la persona: none | draft | submitted. */
export async function statusesOf(a: Access) {
  const rows = await a.ctx.db.psyResponse.findMany({ where: { participantId: a.participant.id }, select: { instrument: true, status: true } });
  return Object.fromEntries(rows.map((r) => [r.instrument, r.status])) as Record<string, string>;
}

/**
 * Flujo de respuesta de una persona: consentimiento → instrumentos en el orden del manual → fin. Lo comparten el portal,
 * el enlace personal y la transcripción de la psicóloga (cambian las acciones y la ruta).
 */
export async function RespondFlow({ a, requested, href, consentAction, saveAction, tone = "app", defaultName }: {
  a: Access; requested?: string; href: (inst: InstrumentKey) => string; consentAction: Action; saveAction: (inst: InstrumentKey) => Action;
  tone?: "app" | "public"; defaultName?: string;
}) {
  const { campaign, participant } = a;
  if (participant.status === "pending") {
    return <ConsentForm text={campaign.consentText} psychologist={campaign.psychologistName} action={consentAction} byPsychologist={a.by === "psychologist"} defaultName={defaultName} />;
  }
  if (participant.status === "declined") return <p className="text-[15px] text-slate-700">Quedó registrado que no aceptó participar en la evaluación. Gracias por su tiempo.</p>;
  if (participant.status === "completed") return <p className="text-[15px] text-slate-700">La evaluación está completa. Gracias por su colaboración: sus respuestas son confidenciales y solo las conoce la psicóloga responsable.</p>;

  const st = await statusesOf(a);
  const list = INSTRUMENT_ORDER.filter((i) => campaign.instruments.includes(i));
  const pending = list.filter((i) => st[i] !== "submitted");
  const current = (list.includes(requested as InstrumentKey) && st[requested!] !== "submitted" ? requested : pending[0]) as InstrumentKey;
  const saved = await readResponse(a, current);
  return (
    <div className="space-y-5">
      <nav className="flex flex-wrap gap-2 text-sm" aria-label="Cuestionarios">
        {list.map((i, k) => (
          <a key={i} href={st[i] === "submitted" ? undefined : href(i)} aria-current={i === current ? "step" : undefined}
            className={`rounded-full border px-3 py-1 ${i === current ? "border-slate-900 bg-slate-900 text-white" : st[i] === "submitted" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-slate-300 text-slate-700 hover:bg-slate-50"}`}>
            {k + 1}. {INSTRUMENT_SHORT[i]}{st[i] === "submitted" ? " ✓" : st[i] === "draft" ? " (en curso)" : ""}
          </a>
        ))}
      </nav>
      <Questionnaire key={current} instrument={current} forma={participant.forma as Forma} initial={(saved?.data as ResponseData) ?? null} action={saveAction(current)} tone={tone} />
    </div>
  );
}
