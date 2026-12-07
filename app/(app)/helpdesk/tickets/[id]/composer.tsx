"use client";

import { useRef, useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, input } from "@/components/ui-base";
import { reply } from "../../actions";

type Canned = { id: string; name: string; body: string };

/** Respuesta al cliente o nota interna, con respuestas rápidas (variables ya reemplazadas). */
export function Composer({ ticketId, canned, solvedHint }: { ticketId: string; canned: Canned[]; solvedHint: boolean }) {
  // ActionForm vuelve a montar su contenido al guardar: así el borrador se limpia solo
  return (
    <ActionForm action={reply} className="mt-4 space-y-2">
      <Body ticketId={ticketId} canned={canned} solvedHint={solvedHint} />
    </ActionForm>
  );
}

function Body({ ticketId, canned, solvedHint }: { ticketId: string; canned: Canned[]; solvedHint: boolean }) {
  const [body, setBody] = useState("");
  const [kind, setKind] = useState<"public" | "internal">("public");
  const [cannedId, setCannedId] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const insert = (c: Canned) => {
    setCannedId(c.id);
    setBody((b) => (b.trim() ? `${b.trimEnd()}\n\n${c.body}` : c.body));
    area.current?.focus();
  };
  return (
    <>
      <input type="hidden" name="id" value={ticketId} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="cannedId" value={cannedId} />
      <div className="flex gap-1 text-sm">
        <button type="button" onClick={() => setKind("public")} aria-pressed={kind === "public"} className={`rounded-full px-3 py-1 ${kind === "public" ? "bg-[var(--ork-purple)] text-white" : "border border-stone-300"}`}>Responder al cliente</button>
        <button type="button" onClick={() => setKind("internal")} aria-pressed={kind === "internal"} className={`rounded-full px-3 py-1 ${kind === "internal" ? "bg-amber-500 text-white" : "border border-stone-300"}`}>Nota interna</button>
        {canned.length > 0 && (
          <select value="" onChange={(e) => { const c = canned.find((x) => x.id === e.target.value); if (c) insert(c); }} className="ml-auto rounded-full border border-stone-300 px-3 py-1 text-sm" aria-label="Insertar respuesta rápida">
            <option value="">Respuesta rápida…</option>
            {canned.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
      </div>
      <textarea ref={area} name="body" required rows={5} value={body} onChange={(e) => setBody(e.target.value)} className={`${input} ${kind === "internal" ? "border-amber-300 bg-amber-50/50" : ""}`} placeholder={kind === "internal" ? "Nota para el equipo (el cliente no la ve)…" : "Escribe la respuesta al cliente…"} aria-label="Mensaje" />
      <div className="flex flex-wrap items-center gap-2">
        {kind === "public" && <select name="then" defaultValue={solvedHint ? "solved" : ""} className={`${input} max-w-60`} aria-label="Después de responder"><option value="">Sin cambiar etapa</option><option value="waiting">y esperar al cliente</option><option value="solved">y marcar resuelto</option></select>}
        <SubmitButton className={btn.primary} pendingText="Enviando…">{kind === "public" ? "Enviar respuesta" : "Guardar nota"}</SubmitButton>
      </div>
    </>
  );
}
