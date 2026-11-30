import { SCALE_LABELS } from "@/lib/apps/surveys";

type Question = { id: string; kind: string; label: string; options: unknown; required: boolean };
const opts = (q: Question) => (Array.isArray(q.options) ? (q.options as string[]) : []);

/** Campos de una encuesta (name="q_<id>"). Sin JavaScript: radios, casillas y textos. */
export function SurveyFields({ questions, inputClass, answers }: { questions: Question[]; inputClass: string; answers?: Record<string, unknown> }) {
  return (
    <ol className="space-y-6">
      {questions.map((q, i) => {
        const prev = answers?.[q.id];
        return (
          <li key={q.id}>
            <fieldset>
              <legend className="mb-2 text-[15px] font-medium text-slate-800">{i + 1}. {q.label}{q.required && <span className="text-rose-500"> *</span>}</legend>
              {q.kind === "scale" && (
                <div className="flex flex-wrap gap-2">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <label key={n} className="cursor-pointer">
                      <input type="radio" name={`q_${q.id}`} value={n} required={q.required} defaultChecked={Number(prev) === n} className="peer sr-only" />
                      <span className="flex w-20 flex-col items-center rounded-xl border border-slate-300 px-2 py-2 text-sm transition peer-checked:border-[var(--pf-accent,var(--brand))] peer-checked:bg-[var(--pf-accent,var(--brand))] peer-checked:text-white peer-focus-visible:ring-2">
                        <span className="text-lg font-semibold">{n}</span><span className="text-[11px] opacity-80">{SCALE_LABELS[n]}</span>
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {q.kind === "single" && (
                <div className="space-y-1.5">
                  {opts(q).map((o) => <label key={o} className="flex items-center gap-2 text-sm"><input type="radio" name={`q_${q.id}`} value={o} required={q.required} defaultChecked={prev === o} /> {o}</label>)}
                </div>
              )}
              {q.kind === "multiple" && (
                <div className="space-y-1.5">
                  {opts(q).map((o) => <label key={o} className="flex items-center gap-2 text-sm"><input type="checkbox" name={`q_${q.id}`} value={o} defaultChecked={Array.isArray(prev) && prev.includes(o)} /> {o}</label>)}
                </div>
              )}
              {q.kind === "text" && <input name={`q_${q.id}`} required={q.required} defaultValue={typeof prev === "string" ? prev : ""} className={inputClass} />}
              {q.kind === "textarea" && <textarea name={`q_${q.id}`} required={q.required} rows={4} defaultValue={typeof prev === "string" ? prev : ""} className={inputClass} />}
            </fieldset>
          </li>
        );
      })}
    </ol>
  );
}

/** Lee las respuestas q_<id> de un FormData (las casillas múltiples llegan como lista). */
export function answersFromForm(form: FormData) {
  const answers: Record<string, string | string[]> = {};
  for (const [k, v] of form.entries()) {
    if (!k.startsWith("q_")) continue;
    const id = k.slice(2);
    const prev = answers[id];
    answers[id] = prev === undefined ? String(v) : [...(Array.isArray(prev) ? prev : [prev]), String(v)];
  }
  return answers;
}

/** Respuestas en solo lectura. */
export function SurveyAnswers({ questions, answers }: { questions: Question[]; answers: Record<string, unknown> }) {
  return (
    <dl className="space-y-3 text-sm">
      {questions.map((q, i) => {
        const v = answers[q.id];
        return (
          <div key={q.id}>
            <dt className="text-slate-500">{i + 1}. {q.label}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap font-medium text-slate-800">
              {v === undefined || v === "" ? <span className="text-slate-300">—</span> : q.kind === "scale" ? `${v} · ${SCALE_LABELS[Number(v)] ?? ""}` : Array.isArray(v) ? v.join(", ") : String(v)}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
