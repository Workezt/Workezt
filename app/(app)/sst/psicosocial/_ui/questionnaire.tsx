"use client";

import { useState } from "react";
import { ActionForm, type ActionResult } from "@/components/action-form";
import {
  EXTRA_INSTRUCTIONS, EXTRA_ITEMS, EXTRA_SECTIONS, FICHA_FIELDS, FICHA_INTRO, FICHA_PLACE, FICHA_YEARS, FILTER_ITEMS, INSTRUMENT_LABEL,
  INTRA_A_ITEMS, INTRA_B_ITEMS, INTRA_INSTRUCTIONS, INTRA_SECTIONS, LIKERT4, LIKERT5, STRESS_INSTRUCTION, STRESS_ITEMS,
  type Forma, type InstrumentKey, type Section,
} from "@/lib/apps/sst/psychosocial/instruments";

type Data = { answers?: Record<number, number>; filters?: { servicio?: boolean | null; jefe?: boolean | null }; fields?: Record<string, string> };

/**
 * Formulario de un instrumento de la batería, con los textos oficiales sin cambios. Las preguntas filtro del intralaboral
 * (clientes o usuarios; jefe de otras personas) ocultan sus ítems cuando la respuesta es «No», como indica el formato.
 * Lo usan el portal del empleado, el enlace personal y la transcripción de la psicóloga.
 */
export function Questionnaire({ instrument, forma, initial, action, tone = "app" }: {
  instrument: InstrumentKey; forma: Forma; initial: Data | null;
  action: (prev: ActionResult, form: FormData) => Promise<ActionResult>; tone?: "app" | "public";
}) {
  const [answers, setAnswers] = useState<Record<number, number>>(initial?.answers ?? {});
  const [filters, setFilters] = useState(initial?.filters ?? {});
  const pick = (n: number, v: number) => setAnswers((a) => ({ ...a, [n]: v }));

  const items = instrument === "intralaboral" ? (forma === "A" ? INTRA_A_ITEMS : INTRA_B_ITEMS) : instrument === "extralaboral" ? EXTRA_ITEMS : instrument === "estres" ? STRESS_ITEMS : [];
  const options = instrument === "estres" ? LIKERT4 : LIKERT5;
  const sections: Section[] = instrument === "intralaboral" ? INTRA_SECTIONS[forma] : instrument === "extralaboral" ? EXTRA_SECTIONS : [{ from: 1, text: STRESS_INSTRUCTION }];
  const hidden = new Set<number>([
    ...(filters.servicio === false ? FILTER_ITEMS[forma].servicio : []),
    ...(filters.jefe === false && FILTER_ITEMS[forma].jefe ? FILTER_ITEMS[forma].jefe! : []),
  ]);
  const gated = (n: number) => {
    const f = FILTER_ITEMS[forma];
    return (f.servicio.includes(n) && filters.servicio == null) || (!!f.jefe && f.jefe.includes(n) && filters.jefe == null);
  };
  const visible = items.map((_, i) => i + 1).filter((n) => !hidden.has(n));
  const done = visible.filter((n) => answers[n] != null).length;
  const accent = tone === "public" ? "var(--pf-accent)" : "var(--brand, #5b21b6)";
  const instructions = instrument === "intralaboral" ? INTRA_INSTRUCTIONS : instrument === "extralaboral" ? EXTRA_INSTRUCTIONS : [];

  return (
    <ActionForm action={action} className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">{INSTRUMENT_LABEL[instrument]}{instrument === "intralaboral" ? ` · Forma ${forma}` : ""}</h2>
        {instructions.length > 0 && (
          <details className="mt-2 rounded-xl bg-slate-50 p-3 text-sm text-slate-700" open={!initial}>
            <summary className="cursor-pointer font-medium">Instrucciones</summary>
            <div className="mt-2 space-y-2">{instructions.map((t) => <p key={t}>{t}</p>)}</div>
          </details>
        )}
        {instrument === "ficha" && <p className="mt-2 text-sm text-slate-600">{FICHA_INTRO}</p>}
      </div>

      {instrument === "ficha" ? <Ficha initial={initial?.fields ?? {}} /> : (
        <ol className="space-y-3">
          {items.map((text, i) => {
            const n = i + 1;
            const sec = sections.find((s) => s.from === n);
            return (
              <li key={n} className="list-none">
                {sec && (
                  <div className="mb-3 mt-6 space-y-3">
                    {sec.filter && (
                      <fieldset className="rounded-xl border border-slate-300 bg-white p-4">
                        <legend className="px-1 text-sm font-semibold text-slate-900">{sec.filter.question}</legend>
                        <div className="mt-1 flex gap-4">
                          {(["si", "no"] as const).map((v) => (
                            <label key={v} className="flex items-center gap-2 text-[15px]">
                              <input type="radio" name={`f.${sec.filter!.key}`} value={v} checked={filters[sec.filter!.key] === (v === "si")}
                                onChange={() => setFilters((f) => ({ ...f, [sec.filter!.key]: v === "si" }))} />
                              {v === "si" ? "Sí" : "No"}
                            </label>
                          ))}
                        </div>
                        <p className="mt-2 text-xs text-slate-500">{sec.filter.instruction}</p>
                      </fieldset>
                    )}
                    <p className="text-sm font-medium text-slate-700">{sec.text}</p>
                  </div>
                )}
                {!hidden.has(n) && !gated(n) && (
                  <fieldset className="rounded-xl border border-slate-200 bg-white p-3">
                    <legend className="sr-only">Pregunta {n}</legend>
                    <p className="text-[15px] text-slate-900"><span className="mr-2 font-mono text-xs text-slate-400">{n}</span>{text}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {options.map((label, v) => (
                        <label key={v} className="cursor-pointer">
                          <input type="radio" name={`q.${n}`} value={v} checked={answers[n] === v} onChange={() => pick(n, v)} className="peer sr-only" />
                          <span className="inline-block rounded-full border border-slate-300 px-3 py-1.5 text-sm text-slate-700 peer-checked:border-transparent peer-checked:text-white peer-focus-visible:ring-2"
                            style={answers[n] === v ? { background: accent } : undefined}>{label}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
              </li>
            );
          })}
        </ol>
      )}

      <div className="sticky bottom-0 -mx-2 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white/95 p-3 backdrop-blur">
        {instrument !== "ficha" && <span className="text-sm text-slate-600">{done} de {visible.length} respondidas</span>}
        <span className="flex-1" />
        <button type="submit" name="intent" value="save" className="rounded-full border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Guardar avance</button>
        {instrument !== "ficha" && (
          <label className="flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" name="allowMissing" /> Enviar así (con preguntas sin responder)</label>
        )}
        <button type="submit" name="intent" value="submit" className="rounded-full px-5 py-2 text-sm font-semibold text-white shadow-sm hover:brightness-110" style={{ background: accent }}>Enviar</button>
      </div>
    </ActionForm>
  );
}

function Ficha({ initial }: { initial: Record<string, string> }) {
  const input = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-[15px]";
  return (
    <ol className="space-y-4">
      {FICHA_FIELDS.map((f) => (
        <li key={f.key} className="list-none rounded-xl border border-slate-200 bg-white p-3">
          <p className="text-[15px] text-slate-900"><span className="mr-2 font-mono text-xs text-slate-400">{f.n}.</span>{f.label}</p>
          {f.type === "choice" && (
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
              {f.options!.map((o) => (
                <label key={o} className="flex items-center gap-2 text-sm"><input type="radio" name={`x.${f.key}`} value={o} defaultChecked={initial[f.key] === o} />{o}</label>
              ))}
            </div>
          )}
          {f.type === "text" && <input name={`x.${f.key}`} defaultValue={initial[f.key] ?? ""} className={input} aria-label={f.label} />}
          {(f.type === "year" || f.type === "number") && <input name={`x.${f.key}`} defaultValue={initial[f.key] ?? ""} inputMode="numeric" className={`${input} max-w-40`} aria-label={f.label} />}
          {f.type === "place" && (
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="text-xs text-slate-500">{FICHA_PLACE.city}<input name={`x.${f.key}.city`} defaultValue={initial[`${f.key}.city`] ?? ""} className={input} /></label>
              <label className="text-xs text-slate-500">{FICHA_PLACE.dept}<input name={`x.${f.key}.dept`} defaultValue={initial[`${f.key}.dept`] ?? ""} className={input} /></label>
            </div>
          )}
          {f.type === "years" && (
            <div className="mt-2 space-y-2 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" name={`x.${f.key}.less`} value="si" defaultChecked={initial[`${f.key}.less`] === "si"} />{FICHA_YEARS.lessThanOne}</label>
              <label className="block text-xs text-slate-500">{FICHA_YEARS.years}<input name={`x.${f.key}.years`} defaultValue={initial[`${f.key}.years`] ?? ""} inputMode="numeric" className={`${input} max-w-40`} /></label>
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}
