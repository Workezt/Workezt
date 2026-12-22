"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { kioskExitAction, kioskIdentifyAction, kioskPunchAction, type KioskOut } from "../../(app)/asistencia/actions";

type View =
  | { st: "id" }
  | { st: "pin" }
  | { st: "ok"; who: Extract<KioskOut, { ok: true }>; q: "in" | "out"; saving?: boolean }
  | { st: "fin"; good: boolean; big: string; title: string; text: string }
  | { st: "exit"; error?: string };

const TZ = "America/Bogota";
const hm = (d: Date) => d.toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", timeZone: TZ });
const today = (d: Date) => { const s = d.toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long", timeZone: TZ }); return s.charAt(0).toUpperCase() + s.slice(1); };

function Keypad({ onKey }: { onKey: (k: string) => void }) {
  return (
    <div className="my-3 grid grid-cols-3 gap-2.5">
      {["1", "2", "3", "4", "5", "6", "7", "8", "9", "Borrar", "0", "←"].map((k) => (
        <button key={k} type="button" onClick={() => onKey(k)} aria-label={k === "←" ? "Borrar último número" : k}
          className={`min-h-[64px] rounded-2xl bg-[#3a2170] font-semibold text-white active:bg-[#4b2c8f] ${k === "Borrar" ? "text-lg" : "text-3xl"}`}>{k}</button>
      ))}
    </div>
  );
}

/** Pantalla del kiosco: cédula → PIN → confirma nombre y turno → marca entrada o salida. */
export function Kiosk({ org }: { org: string }) {
  const router = useRouter();
  const [now, setNow] = useState(() => new Date());
  const [view, setView] = useState<View>({ st: "id" });
  const [doc, setDoc] = useState("");
  const [pin, setPin] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const reset = () => { setDoc(""); setPin(""); setCode(""); setView({ st: "id" }); };
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 15_000); return () => clearInterval(t); }, []);
  // Vuelve sola al inicio: después del resultado o si nadie confirma en 20 segundos
  useEffect(() => {
    if (view.st === "id") { input.current?.focus({ preventScroll: true }); return; }
    const ms = view.st === "fin" ? (view.good ? 3500 : 6000) : 20_000;
    const t = setTimeout(() => { if (!(view.st === "ok" && view.saving)) reset(); }, ms);
    return () => clearTimeout(t);
  }, [view]);

  const key = (set: (f: (v: string) => string) => void, max: number) => (k: string) =>
    set((v) => (k === "Borrar" ? "" : k === "←" ? v.slice(0, -1) : (v + k).slice(0, max)));
  // Teclado físico para el PIN y el código de salida
  useEffect(() => {
    if (view.st !== "pin" && view.st !== "exit") return;
    const set = view.st === "pin" ? setPin : setCode, max = view.st === "pin" ? 4 : 8;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) set((v) => (v + e.key).slice(0, max));
      else if (e.key === "Backspace") set((v) => v.slice(0, -1));
      else if (e.key === "Escape") reset();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [view.st]);

  async function identify() {
    if (pin.length !== 4 || busy) return;
    setBusy(true);
    const r = await kioskIdentifyAction(doc, pin);
    setBusy(false);
    if (!r.ok) { setPin(""); return setView({ st: "fin", good: false, big: "No se pudo", title: "Revisa tus datos", text: r.error }); }
    if (r.next.kind === "already") return setView({ st: "fin", good: true, big: hm(new Date(r.next.at)), title: r.name, text: "Tu marcación ya quedó registrada." });
    if (r.next.kind === "done") return setView({ st: "fin", good: true, big: hm(new Date(r.next.at)), title: r.name, text: "Ya marcaste entrada y salida en esta jornada." });
    setView({ st: "ok", who: r, q: r.next.q });
  }

  async function punch() {
    if (view.st !== "ok" || view.saving) return;
    setView({ ...view, saving: true });
    const r = await kioskPunchAction(doc, pin);
    setPin(""); setDoc("");
    if (!r.ok) return setView({ st: "fin", good: false, big: "No se guardó", title: "Tu marcación no quedó", text: `${r.error} Si sigue igual, avisa a tu jefe.` });
    const title = r.kind === "in" ? "Entrada registrada" : r.kind === "out" ? "Salida registrada" : r.name;
    setView({ st: "fin", good: true, big: hm(new Date(r.at)), title, text: `${r.name}. ${r.message}` });
  }

  async function exit() {
    if (busy) return;
    setBusy(true);
    const r = await kioskExitAction(code);
    setBusy(false);
    if (r.ok) router.push("/asistencia");
    else { setCode(""); setView({ st: "exit", error: r.error ?? "Código incorrecto" }); }
  }

  const field = "w-full rounded-2xl border-0 bg-white text-center text-3xl font-bold text-[#1b1530] min-h-[62px] tracking-widest";
  const go = "mt-1 w-full min-h-[64px] rounded-[18px] bg-violet-500 text-xl font-semibold text-white disabled:opacity-50";
  const ghost = "mt-3 w-full bg-transparent py-2 text-violet-200";
  return (
    <main className="grid min-h-screen place-items-center px-4 py-6">
      <div className="w-full max-w-[420px] text-center">
        <p className="text-sm text-violet-200">{org}</p>
        <h1 className="text-6xl font-extrabold tracking-tight tabular-nums">{hm(now)}</h1>
        <p className="mb-4 mt-1 text-violet-200">{today(now)}</p>

        {view.st === "id" && (
          <form onSubmit={(e) => { e.preventDefault(); if (doc.replace(/\D/g, "").length >= 3) { setPin(""); setView({ st: "pin" }); } }}>
            <input ref={input} value={doc} onChange={(e) => setDoc(e.target.value.replace(/[^\dA-Za-z]/g, "").slice(0, 15))} inputMode="none" autoComplete="off" aria-label="Número de documento" placeholder="Número de cédula" className={field} />
            <Keypad onKey={key(setDoc, 15)} />
            <button className={go} disabled={doc.length < 3}>Continuar</button>
            <button type="button" className={ghost} onClick={() => { setCode(""); setView({ st: "exit" }); }}>Salir de la pantalla de marcación</button>
          </form>
        )}

        {view.st === "pin" && (
          <form onSubmit={(e) => { e.preventDefault(); identify(); }}>
            <p className="mb-2 text-lg">Escribe tu PIN</p>
            <div className={`${field} grid place-items-center`} aria-live="polite" aria-label={`${pin.length} de 4 números`}>{pin.length ? "•".repeat(pin.length) : <span className="text-base font-normal text-slate-400">4 números</span>}</div>
            <Keypad onKey={key(setPin, 4)} />
            <button className={go} disabled={pin.length !== 4 || busy}>{busy ? "Revisando…" : "Continuar"}</button>
            <button type="button" className={ghost} onClick={reset}>Volver</button>
          </form>
        )}

        {view.st === "ok" && (
          <div className="rounded-3xl bg-white px-5 py-7 text-[#1b1530]">
            <p className="text-[#5f5775]">{view.who.shift}</p>
            <h2 className="my-2 text-3xl font-bold">{view.who.name}</h2>
            <p className="mb-4 text-[#5f5775]">{view.who.position}</p>
            <button type="button" className={go} disabled={view.saving} onClick={punch}>{view.saving ? "Guardando…" : view.q === "in" ? "Marcar entrada" : "Marcar salida"}</button>
            <button type="button" className={`${ghost} !text-[#5f5775]`} onClick={reset}>No soy yo</button>
          </div>
        )}

        {view.st === "fin" && (
          <div role="status" className={`rounded-3xl px-5 py-7 ${view.good ? "bg-emerald-700" : "bg-rose-700"}`}>
            <span className="block text-5xl font-extrabold leading-tight">{view.big}</span>
            <h2 className="my-2 text-3xl font-bold">{view.title}</h2>
            <p className="text-lg">{view.text}</p>
            <button type="button" className={ghost + " !text-white"} onClick={reset}>Listo</button>
          </div>
        )}

        {view.st === "exit" && (
          <form onSubmit={(e) => { e.preventDefault(); exit(); }} className="rounded-3xl bg-white px-5 py-7 text-[#1b1530]">
            <h2 className="mb-3 text-2xl font-bold">Código para salir</h2>
            <div className={`${field} grid place-items-center border-2 border-violet-200`}>{code ? "•".repeat(code.length) : <span className="text-base font-normal text-slate-400">Código de Talento Humano</span>}</div>
            <div className="[&_button]:bg-[#efe8ff] [&_button]:text-[#1b1530]"><Keypad onKey={key(setCode, 8)} /></div>
            {view.error && <p role="alert" className="mb-2 font-semibold text-rose-700">{view.error}</p>}
            <button className={go} disabled={code.length < 4 || busy}>Salir</button>
            <button type="button" className={`${ghost} !text-[#5f5775]`} onClick={reset}>Volver a marcar</button>
          </form>
        )}
      </div>
    </main>
  );
}
