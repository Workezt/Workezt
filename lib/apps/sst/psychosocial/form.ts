import type { ConsentInput, ResponseData } from "./campaign";

/** Lee el formulario de un cuestionario: `q.<ítem>` = índice de la opción, `f.servicio` / `f.jefe` = si|no, `x.<campo>` en la ficha. */
export function readResponseForm(form: FormData): { data: ResponseData; submit: boolean; allowMissing: boolean } {
  const answers: Record<number, number> = {};
  const fields: Record<string, string> = {};
  const filters: { servicio?: boolean; jefe?: boolean } = {};
  for (const [k, v] of form.entries()) {
    if (typeof v !== "string") continue;
    if (k.startsWith("q.")) answers[Number(k.slice(2))] = Number(v);
    else if (k === "f.servicio" || k === "f.jefe") { if (v === "si" || v === "no") filters[k.slice(2) as "servicio" | "jefe"] = v === "si"; }
    else if (k.startsWith("x.")) fields[k.slice(2)] = v;
  }
  return { data: { answers, filters, fields }, submit: form.get("intent") === "submit", allowMissing: form.get("allowMissing") === "on" };
}

export function readConsentForm(form: FormData): ConsentInput {
  return {
    accepted: form.get("decision") === "acepto",
    understood: form.get("understood") === "si",
    name: String(form.get("name") ?? ""),
    document: String(form.get("document") ?? ""),
    signature: String(form.get("signature") ?? "") || undefined,
  };
}
