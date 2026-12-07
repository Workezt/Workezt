"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { askOrca } from "@/app/(app)/orca-actions";

type App = { key: string; name: string; match: string[] };
/** `label` es lo que se ve en la burbuja cuando el texto enviado es una instrucción interna. */
type Turn = { role: "user" | "assistant"; text: string; label?: string };

const SEEN_KEY = "wz.orca.seen";
const OFF_KEY = "wz.orca.off";

const ORCA_URL = "url(/brand/orca-asistente.png)";
const ORCA_MASK = {
  maskImage: ORCA_URL, maskSize: "contain", maskRepeat: "no-repeat", maskPosition: "center",
  WebkitMaskImage: ORCA_URL, WebkitMaskSize: "contain", WebkitMaskRepeat: "no-repeat", WebkitMaskPosition: "center",
};

/** Orca blanca en círculo violeta (avatar de Or-k). */
function Avatar({ size = 28 }: { size?: number }) {
  return (
    <span aria-hidden="true" className="grid shrink-0 place-items-center rounded-full text-white" style={{ width: size, height: size, background: "radial-gradient(circle at 35% 30%, #8b5cf6, #5b21b6 65%, #2a1160)" }}>
      <OrcaMark size={Math.round(size * 0.62)} />
    </span>
  );
}

/** Silueta de la orca (máscara): toma el color del texto. */
export function OrcaMark({ size = 28, className = "" }: { size?: number; className?: string }) {
  return (
    <span aria-hidden="true" className={`inline-block shrink-0 bg-current ${className}`}
      style={{ width: size, height: size, ...ORCA_MASK }} />
  );
}

const HOME: App = { key: "__inicio", name: "Workezt", match: ["/"] };
const tourPrompt = (a: App) => a.key === HOME.key
  ? "Es mi primera vez en Workezt y quiero un recorrido. Empieza solo con el primer paso: salúdame por mi nombre en una frase y pregúntame qué quiero lograr, con opciones según mi rol. No expliques nada más todavía."
  : `Estoy entrando a ${a.name} y quiero un recorrido. Empieza solo con el primer paso: en máximo 2 frases dime para qué me sirve según mi rol y pregúntame qué quiero hacer primero, con opciones. No listes todas las secciones.`;

/** Separa las respuestas rápidas `[[...]]` del texto de la respuesta. */
function splitReplies(text: string) {
  const replies = [...text.matchAll(/\[\[([^\]]{1,60})\]\]/g)].map((m) => m[1].trim()).filter(Boolean);
  return { body: text.replace(/\[\[[^\]]{1,60}\]\]/g, "").replace(/[ \t]+$/gm, "").trim(), replies: [...new Set(replies)].slice(0, 4) };
}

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
  const bold = (s: string, k: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => p.startsWith("**") && p.endsWith("**") ? <strong key={`${k}${i}`}>{p.slice(2, -2)}</strong> : <Fragment key={`${k}${i}`}>{p}</Fragment>);
  // Enlaces [Sección](/ruta): solo rutas internas de Workezt
  // `/` seguido de otra `/` o `\` sería otro sitio (//dominio.com): esos no se vuelven enlace
  const inline = (s: string) => s.split(/(\[[^\]]+\]\(\/(?![/\\])[^)\s]*\))/g).map((p, i) => {
    const m = p.match(/^\[([^\]]+)\]\((\/(?![/\\])[^)\s]*)\)$/);
    return m && !/[\\]/.test(m[2])
      ? <Link key={i} href={m[2]} className="font-semibold text-[var(--ork-purple)] underline decoration-[var(--ork-violet)]/40 underline-offset-2 hover:decoration-[var(--ork-violet)]">{m[1].replace(/\*\*/g, "")}</Link>
      : <Fragment key={i}>{bold(p, `${i}-`)}</Fragment>;
  });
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

  async function send(text: string, label?: string) {
    const q = text.trim();
    if (!q || busy) return;
    const next: Turn[] = [...turns, { role: "user", text: q, label }];
    setTurns(next);
    setDraft("");
    setError("");
    setBusy(true);
    const r = await askOrca(path, next.map(({ role, text }) => ({ role, text }))).catch(() => ({ error: "No pude conectarme. Revisa tu conexión." }) as { text?: string; error?: string });
    setBusy(false);
    if (r.text) setTurns([...next, { role: "assistant", text: r.text }]);
    else setError(r.error ?? "La guía no está disponible.");
  }

  function acceptOffer() {
    if (!offer) return;
    markSeen(offer.key);
    setOffer(null);
    setOpen(true);
    send(tourPrompt(offer), "Sí, enséñame");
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
          className="flex max-h-[min(28rem,calc(100vh-8rem))] w-[min(18.5rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-[var(--ork-rule)] bg-white shadow-xl [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
          <header className="flex items-center gap-2 px-3 pb-1.5 pt-2.5">
            <Avatar size={28} />
            <div className="min-w-0 flex-1 leading-tight">
              <p className="text-[13px] font-bold text-[var(--ork-ink)]">Or-k</p>
              <p className="truncate text-[11px] text-slate-500">{app ? `Te guío en ${app.name}` : "Tu guía de Workezt"}</p>
            </div>
            {turns.length > 0 && <button type="button" onClick={() => { setTurns([]); setError(""); }} className="rounded-full px-2 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-100">Nueva</button>}
            <button type="button" onClick={() => setOpen(false)} aria-label="Cerrar guía" className="rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </header>
          <div className="flex items-center justify-between gap-2 px-3 pb-2 text-[11px]">
            {place ? (
              <button type="button" onClick={() => send(tourPrompt(place), place.key === HOME.key ? "Hazme el recorrido" : `Enséñame ${place.name}`)} disabled={busy}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--ork-violet)] px-2.5 py-1 font-semibold text-white hover:bg-[var(--ork-purple)] disabled:opacity-50">
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3 w-3" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                {place.key === HOME.key ? "Recorrido" : "Recorrido de la app"}
              </button>
            ) : <span />}
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap text-slate-500" title="Or-k te ofrece ayuda la primera vez que entras a cada app">
              <span>Guía automática</span>
              <input type="checkbox" role="switch" checked={guideOn} onChange={toggleGuide} className="peer sr-only" />
              <span aria-hidden="true" className="relative h-4 w-7 rounded-full bg-slate-300 transition peer-checked:bg-[var(--ork-violet)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--ork-violet)]/40 after:absolute after:left-0.5 after:top-0.5 after:h-3 after:w-3 after:rounded-full after:bg-white after:shadow after:transition peer-checked:after:translate-x-3" />
            </label>
          </div>
          <div className="h-px bg-[var(--ork-rule)]" />

          <div ref={scroller} className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 py-3 text-[13px] leading-relaxed" aria-live="polite">
            {turns.length === 0 && (
              <div>
                <p className="rounded-2xl rounded-tl-sm bg-[var(--ork-paper-light)] px-3 py-2 text-[var(--ork-ink)]">
                  ¡Hola! Soy Or-k. Te enseño a usar Workezt{app ? ` y ${app.name}` : ""}. Pregúntame cómo hacer algo.
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {suggestions.map((s) => (
                    <button key={s} type="button" onClick={() => send(s)} className="rounded-full border border-[var(--ork-violet)]/30 px-2.5 py-1 text-left text-[11px] font-medium text-[var(--ork-purple)] hover:bg-[var(--ork-violet)]/5">{s}</button>
                  ))}
                </div>
              </div>
            )}
            {turns.map((t, i) => {
              if (t.role === "user") return <p key={i} className="ml-8 rounded-2xl rounded-tr-sm bg-[var(--ork-violet)] px-3 py-2 text-white">{t.label ?? t.text}</p>;
              const { body, replies } = splitReplies(t.text);
              const last = i === turns.length - 1;
              return (
                <div key={i}>
                  {body && <div className="mr-2 rounded-2xl rounded-tl-sm bg-[var(--ork-paper-light)] px-3 py-2 text-[var(--ork-ink)]"><Rich text={body} /></div>}
                  {last && !busy && replies.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {replies.map((r) => (
                        <button key={r} type="button" onClick={() => send(r)} className="rounded-full border border-[var(--ork-violet)]/30 bg-white px-2.5 py-1 text-left text-[11px] font-medium text-[var(--ork-purple)] hover:bg-[var(--ork-violet)]/5 [html[data-mode=dark]_&]:bg-transparent">{r}</button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {busy && (
              <p className="flex items-center gap-2 text-xs text-slate-500"><OrcaMark size={16} className="animate-bounce text-[var(--ork-violet)] motion-reduce:animate-none" />Or-k está pensando…</p>
            )}
            {error && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p>}
          </div>

          <form onSubmit={(e) => { e.preventDefault(); send(draft); }} className="flex items-end gap-1.5 border-t border-[var(--ork-rule)] px-2.5 pb-1 pt-2">
            <label className="sr-only" htmlFor="orca-input">Pregunta para Or-k</label>
            <textarea id="orca-input" ref={inputRef} rows={1} value={draft} maxLength={2000} onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(draft); } }}
              placeholder="¿Cómo hago…?" className="max-h-24 min-h-8 flex-1 resize-none rounded-2xl border border-slate-200 bg-[var(--ork-paper-light)] px-3 py-1.5 text-[13px] outline-none focus:border-[var(--ork-violet)] focus:bg-white" />
            <button type="submit" disabled={busy || !draft.trim()} aria-label="Enviar" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[var(--ork-violet)] text-white disabled:opacity-40">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </button>
          </form>
          <p className="px-3 pb-1.5 text-center text-[10px] text-slate-400">IA: puede equivocarse. No ve tus datos.</p>
        </section>
      )}

      {offer && !open && (
        <div role="status" className="flex w-64 gap-2.5 rounded-2xl border border-[var(--ork-rule)] bg-white p-3 text-[13px] shadow-xl [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
          <Avatar size={28} />
          <div className="min-w-0">
          <p className="text-[var(--ork-ink)]"><strong>¡Hola! Soy Or-k.</strong> {offer.key === HOME.key
            ? <>¿Quieres un <strong>recorrido por Workezt</strong> con ayuda de IA? Te muestro cómo moverte y por dónde empezar.</>
            : <>¿Quieres que te enseñe a usar <strong>{offer.name}</strong> con ayuda de IA?</>}</p>
          <div className="mt-2.5 flex gap-1.5">
            <button type="button" onClick={acceptOffer} className="rounded-full bg-[var(--ork-violet)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--ork-purple)]">Sí, enséñame</button>
            <button type="button" onClick={() => declineOffer()} className="rounded-full border border-[var(--ork-rule)] px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-slate-300">Ahora no</button>
          </div>
          <button type="button" onClick={() => declineOffer(true)} className="mt-1.5 text-[11px] text-slate-400 underline hover:text-slate-600">No volver a preguntar</button>
          </div>
        </div>
      )}

      <button type="button" onClick={() => { setOpen((v) => !v); if (offer) declineOffer(); }} aria-expanded={open} aria-label={open ? "Cerrar Or-k" : "Abrir Or-k, guía de Workezt"}
        className="group relative grid h-12 w-12 place-items-center rounded-full text-white shadow-[0_10px_30px_rgba(91,33,182,0.45)] transition hover:scale-105"
        style={{ background: "radial-gradient(circle at 35% 30%, #8b5cf6, #5b21b6 60%, #2a1160)" }}>
        <OrcaMark size={28} className="text-white transition group-hover:-rotate-6" />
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
