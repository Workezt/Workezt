"use client";

import { usePathname } from "next/navigation";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { askOrca } from "@/app/(app)/orca-actions";

type App = { key: string; name: string; match: string[] };
type Turn = { role: "user" | "assistant"; text: string };

const SEEN_KEY = "wz.orca.seen";
const OFF_KEY = "wz.orca.off";

/** Silueta de la orca (máscara): toma el color del texto. */
export function OrcaMark({ size = 28, className = "" }: { size?: number; className?: string }) {
  return (
    <span aria-hidden="true" className={`inline-block shrink-0 bg-current ${className}`}
      style={{ width: size, height: size, WebkitMask: "url(/brand/orca-asistente.png) center / contain no-repeat", mask: "url(/brand/orca-asistente.png) center / contain no-repeat" }} />
  );
}

const HOME: App = { key: "__inicio", name: "Workezt", match: ["/"] };
const tourPrompt = (a: App) => a.key === HOME.key
  ? "Es mi primera vez en Workezt. Dame un recorrido rápido: cómo encuentro las apps, la barra superior, el dock y por dónde empiezo según mi rol."
  : `Estoy entrando a ${a.name}. Dame un recorrido rápido: para qué sirve, sus secciones y cómo hago lo más común.`;

function appAt(apps: App[], path: string) {
  let best: App | undefined;
  let len = 0;
  for (const a of apps) for (const m of a.match) if ((path === m || path.startsWith(`${m}/`)) && m.length > len) { best = a; len = m.length; }
  return best;
}

const readSeen = (): string[] => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]"); } catch { return []; } };
const markSeen = (key: string) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify([...new Set([...readSeen(), key])])); } catch {} };

/** Texto de la guía: párrafos, listas y **negritas**, sin HTML. */
function Rich({ text }: { text: string }) {
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => p.startsWith("**") && p.endsWith("**") ? <strong key={i}>{p.slice(2, -2)}</strong> : <Fragment key={i}>{p}</Fragment>);
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const L = list.ordered ? "ol" : "ul";
    blocks.push(<L key={blocks.length} className={`${list.ordered ? "list-decimal" : "list-disc"} space-y-1 pl-5`}>{list.items.map((it, i) => <li key={i}>{inline(it)}</li>)}</L>);
    list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const ol = line.match(/^\d+[.)]\s+(.*)/);
    const ul = line.match(/^[-*•]\s+(.*)/);
    if (ol || ul) {
      const ordered = !!ol;
      if (!list || list.ordered !== ordered) { flush(); list = { ordered, items: [] }; }
      list.items.push((ol ?? ul)![1]);
    } else {
      flush();
      if (line) blocks.push(<p key={blocks.length}>{inline(line.replace(/^#+\s*/, ""))}</p>);
    }
  }
  flush();
  return <div className="space-y-2">{blocks}</div>;
}

/**
 * Or-k, la guía de IA de Workezt. Al entrar por primera vez a cada app pregunta si quieres que te enseñe a usarla;
 * el botón flotante abre el chat en cualquier momento.
 */
export function OrcaAssistant({ apps }: { apps: App[] }) {
  const path = usePathname();
  const app = appAt(apps, path);
  // En el Inicio se ofrece un recorrido general por la plataforma
  const place: App | undefined = app ?? (path === "/" ? HOME : undefined);
  const [open, setOpen] = useState(false);
  const [guideOn, setGuideOn] = useState(true);
  const [offer, setOffer] = useState<App | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Primera visita a una app: ofrece ayuda (con una pausa para no interrumpir la carga)
  useEffect(() => {
    const t = setTimeout(() => {
      let off = false;
      try { off = localStorage.getItem(OFF_KEY) === "1"; } catch {}
      setGuideOn(!off);
      setOffer(place && !off && !open && !readSeen().includes(place.key) ? place : null);
    }, place ? 1200 : 0);
    return () => clearTimeout(t);
  }, [place, open]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [turns, busy]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    const next = [...turns, { role: "user" as const, text: q }];
    setTurns(next);
    setDraft("");
    setError("");
    setBusy(true);
    const r = await askOrca(path, next).catch(() => ({ error: "No pude conectarme. Revisa tu conexión." }) as { text?: string; error?: string });
    setBusy(false);
    if (r.text) setTurns([...next, { role: "assistant", text: r.text }]);
    else setError(r.error ?? "La guía no está disponible.");
  }

  function acceptOffer() {
    if (!offer) return;
    markSeen(offer.key);
    setOffer(null);
    setOpen(true);
    send(tourPrompt(offer));
  }
  function toggleGuide() {
    const on = !guideOn;
    setGuideOn(on);
    try {
      if (on) { localStorage.removeItem(OFF_KEY); localStorage.removeItem(SEEN_KEY); } else localStorage.setItem(OFF_KEY, "1");
    } catch {}
  }
  function declineOffer(forever = false) {
    if (offer) markSeen(offer.key);
    if (forever) { try { localStorage.setItem(OFF_KEY, "1"); } catch {} setGuideOn(false); }
    setOffer(null);
  }

  const suggestions = app
    ? [`¿Cómo empiezo a usar ${app.name}?`, `¿Qué secciones tiene ${app.name}?`, "¿Cómo cambio mis preferencias?"]
    : ["¿Cómo encuentro una app?", "¿Cómo funcionan las aprobaciones?", "¿Cómo activo la verificación en dos pasos?"];

  return (
    <div className="fixed bottom-24 right-4 z-40 flex flex-col items-end gap-3 print:hidden sm:bottom-6 sm:right-6">
      {open && (
        <section role="dialog" aria-label="Or-k, guía de Workezt"
          className="flex h-[min(36rem,calc(100vh-9rem))] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-3xl border border-[var(--ork-rule)] bg-white shadow-2xl [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
          <header className="flex items-center gap-3 px-4 py-3 text-white" style={{ background: "linear-gradient(135deg, #2a1160, #5b21b6 60%, #7c3aed)" }}>
            <span className="grid h-10 w-10 place-items-center rounded-full bg-white/15"><OrcaMark size={26} className="text-white" /></span>
            <div className="min-w-0 flex-1">
              <p className="font-semibold leading-tight">Or-k</p>
              <p className="truncate text-xs text-white/75">{app ? `Te guío en ${app.name}` : "Tu guía de Workezt"}</p>
            </div>
            {turns.length > 0 && <button type="button" onClick={() => { setTurns([]); setError(""); }} className="rounded-lg px-2 py-1 text-xs text-white/80 hover:bg-white/10">Nueva</button>}
            <button type="button" onClick={() => setOpen(false)} aria-label="Cerrar guía" className="rounded-lg p-1.5 hover:bg-white/10">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </header>
          <div className="flex items-center justify-between gap-2 border-b border-[var(--ork-rule)] px-4 py-2 text-xs">
            {place ? (
              <button type="button" onClick={() => send(tourPrompt(place))} disabled={busy}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--ork-violet)]/10 px-3 py-1 font-semibold text-[var(--ork-purple)] hover:bg-[var(--ork-violet)]/15 disabled:opacity-50">
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                {place.key === HOME.key ? "Recorrido" : "Recorrido de la app"}
              </button>
            ) : <span />}
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap text-slate-600">
              <span title="Or-k te ofrece ayuda la primera vez que entras a cada app">Guía automática</span>
              <input type="checkbox" role="switch" checked={guideOn} onChange={toggleGuide} className="peer sr-only" />
              <span aria-hidden="true" className="relative h-5 w-9 rounded-full bg-slate-300 transition peer-checked:bg-[var(--ork-violet)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--ork-violet)]/40 after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow after:transition peer-checked:after:translate-x-4" />
            </label>
          </div>

          <div ref={scroller} className="flex-1 space-y-3 overflow-y-auto px-4 py-4 text-sm leading-relaxed" aria-live="polite">
            {turns.length === 0 && (
              <div>
                <p className="rounded-2xl rounded-tl-sm bg-[var(--ork-paper-light)] px-3.5 py-2.5 text-[var(--ork-ink)]">
                  ¡Hola! Soy Or-k. Te enseño a usar Workezt{app ? ` y ${app.name}` : ""}. Pregúntame cómo hacer algo.
                </p>
                <div className="mt-3 flex flex-col items-start gap-2">
                  {suggestions.map((s) => (
                    <button key={s} type="button" onClick={() => send(s)} className="rounded-full border border-[var(--ork-violet)]/30 px-3 py-1.5 text-left text-xs font-medium text-[var(--ork-purple)] hover:bg-[var(--ork-violet)]/5">{s}</button>
                  ))}
                </div>
              </div>
            )}
            {turns.map((t, i) => t.role === "user" ? (
              <p key={i} className="ml-8 rounded-2xl rounded-tr-sm bg-[var(--ork-violet)] px-3.5 py-2.5 text-white">{t.text}</p>
            ) : (
              <div key={i} className="mr-4 rounded-2xl rounded-tl-sm bg-[var(--ork-paper-light)] px-3.5 py-2.5 text-[var(--ork-ink)]"><Rich text={t.text} /></div>
            ))}
            {busy && (
              <p className="flex items-center gap-2 text-xs text-slate-500"><OrcaMark size={16} className="animate-bounce text-[var(--ork-violet)] motion-reduce:animate-none" />Or-k está pensando…</p>
            )}
            {error && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p>}
          </div>

          <form onSubmit={(e) => { e.preventDefault(); send(draft); }} className="flex items-end gap-2 border-t border-[var(--ork-rule)] p-3">
            <label className="sr-only" htmlFor="orca-input">Pregunta para Or-k</label>
            <textarea id="orca-input" ref={inputRef} rows={1} value={draft} maxLength={2000} onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(draft); } }}
              placeholder="¿Cómo hago…?" className="max-h-28 min-h-10 flex-1 resize-none rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-[var(--ork-violet)]" />
            <button type="submit" disabled={busy || !draft.trim()} aria-label="Enviar" className="grid h-10 w-10 place-items-center rounded-xl bg-[var(--ork-violet)] text-white disabled:opacity-40">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </button>
          </form>
          <p className="px-4 pb-2 text-[10px] text-slate-400">Or-k usa IA y puede equivocarse. No ve los datos de tu empresa.</p>
        </section>
      )}

      {offer && !open && (
        <div role="status" className="w-72 rounded-2xl border border-[var(--ork-rule)] bg-white p-4 text-sm shadow-xl [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
          <p className="text-[var(--ork-ink)]"><strong>¡Hola! Soy Or-k.</strong> {offer.key === HOME.key
            ? <>¿Quieres un <strong>recorrido por Workezt</strong> con ayuda de IA? Te muestro cómo moverte y por dónde empezar.</>
            : <>¿Quieres que te enseñe a usar <strong>{offer.name}</strong> con ayuda de IA?</>}</p>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={acceptOffer} className="rounded-full bg-[var(--ork-violet)] px-3.5 py-1.5 text-xs font-semibold text-white">Sí, enséñame</button>
            <button type="button" onClick={() => declineOffer()} className="rounded-full border border-[var(--ork-rule)] px-3.5 py-1.5 text-xs font-semibold text-slate-600">Ahora no</button>
          </div>
          <button type="button" onClick={() => declineOffer(true)} className="mt-2 text-[11px] text-slate-400 underline">No volver a preguntar</button>
          <p className="mt-1 text-[10px] text-slate-400">Puedes reactivarla desde la orca → &quot;Guía automática&quot;.</p>
        </div>
      )}

      <button type="button" onClick={() => { setOpen((v) => !v); if (offer) declineOffer(); }} aria-expanded={open} aria-label={open ? "Cerrar Or-k" : "Abrir Or-k, guía de Workezt"}
        className="group relative grid h-14 w-14 place-items-center rounded-full text-white shadow-[0_10px_30px_rgba(91,33,182,0.45)] transition hover:scale-105"
        style={{ background: "radial-gradient(circle at 35% 30%, #8b5cf6, #5b21b6 60%, #2a1160)" }}>
        <OrcaMark size={34} className="text-white transition group-hover:-rotate-6" />
        {offer && !open && <span className="absolute -right-0.5 -top-0.5 h-3.5 w-3.5 rounded-full border-2 border-white bg-[var(--ork-pink)]" />}
        {!open && !offer && (
          <span aria-hidden="true" className="pointer-events-none absolute right-full top-1/2 mr-3 -translate-y-1/2 whitespace-nowrap rounded-full bg-[var(--ork-ink)] px-3 py-1.5 text-xs font-semibold text-white opacity-0 shadow-lg transition group-hover:opacity-100 group-focus-visible:opacity-100">
            Or-k · ¿Cómo uso esto?
          </span>
        )}
      </button>
    </div>
  );
}
