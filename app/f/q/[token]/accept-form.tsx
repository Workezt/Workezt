"use client";

import { useActionState, useEffect, useRef, useState } from "react";

type State = { error?: string } | undefined;

/** Aceptar con firma dibujada (mouse o dedo) o rechazar con motivo. */
export function AcceptForm({ accept, decline, total }: {
  accept: (prev: State, form: FormData) => Promise<State>;
  decline: (prev: State, form: FormData) => Promise<State>;
  total: string;
}) {
  const [mode, setMode] = useState<"" | "accept" | "decline">("");
  const [aState, aAction, aPending] = useActionState(accept, undefined);
  const [dState, dAction, dPending] = useActionState(decline, undefined);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [signature, setSignature] = useState("");

  useEffect(() => {
    const c = canvas.current;
    if (!c || mode !== "accept") return;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.offsetWidth * ratio; c.height = c.offsetHeight * ratio;
    const g = c.getContext("2d")!;
    g.scale(ratio, ratio); g.lineWidth = 2.2; g.lineCap = "round"; g.strokeStyle = "#111";
  }, [mode]);

  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    drawing.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    const g = e.currentTarget.getContext("2d")!; const p = pos(e);
    g.beginPath(); g.moveTo(p.x, p.y);
  };
  const moveTo = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const g = e.currentTarget.getContext("2d")!; const p = pos(e);
    g.lineTo(p.x, p.y); g.stroke();
  };
  const up = () => {
    drawing.current = false;
    // Se reduce el tamaño de la firma antes de enviarla
    const c = canvas.current!;
    const out = document.createElement("canvas");
    out.width = 480; out.height = Math.round((480 * c.height) / c.width);
    out.getContext("2d")!.drawImage(c, 0, 0, out.width, out.height);
    setSignature(out.toDataURL("image/png"));
  };
  const clear = () => {
    const c = canvas.current!;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    setSignature("");
  };

  const btnMain = "inline-flex items-center justify-center rounded-full bg-[var(--pf-accent)] px-6 py-3 text-[15px] font-semibold text-white shadow-sm hover:brightness-110 disabled:opacity-50";
  const box = "w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-[15px] outline-none focus:border-[var(--pf-accent)]";

  if (!mode) {
    return (
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={() => setMode("accept")} className={btnMain}>Aceptar y firmar</button>
        <button type="button" onClick={() => setMode("decline")} className="rounded-full border border-slate-300 px-6 py-3 text-[15px] font-medium text-slate-700">Rechazar</button>
      </div>
    );
  }
  if (mode === "decline") {
    return (
      <form action={dAction} className="space-y-3">
        {dState?.error && <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{dState.error}</p>}
        <label className="block text-sm font-medium text-slate-700">¿Por qué no te sirve? (opcional)<textarea name="reason" rows={3} className={`${box} mt-1`} /></label>
        <div className="flex gap-3">
          <button disabled={dPending} className="rounded-full bg-rose-600 px-6 py-3 text-[15px] font-semibold text-white disabled:opacity-50">{dPending ? "Enviando…" : "Rechazar cotización"}</button>
          <button type="button" onClick={() => setMode("")} className="rounded-full border border-slate-300 px-6 py-3 text-[15px]">Volver</button>
        </div>
      </form>
    );
  }
  return (
    <form action={aAction} className="space-y-4">
      {aState?.error && <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{aState.error}</p>}
      <label className="block text-sm font-medium text-slate-700">Nombre completo *<input name="name" required autoComplete="name" className={`${box} mt-1`} /></label>
      <div>
        <div className="mb-1 flex items-center justify-between text-sm font-medium text-slate-700"><span>Firma *</span><button type="button" onClick={clear} className="text-xs text-slate-500 underline">Borrar</button></div>
        <canvas ref={canvas} onPointerDown={down} onPointerMove={moveTo} onPointerUp={up} onPointerLeave={() => drawing.current && up()}
          className="h-40 w-full touch-none rounded-xl border-2 border-dashed border-slate-300 bg-white" aria-label="Dibuja tu firma aquí" />
        <input type="hidden" name="signature" value={signature} />
      </div>
      <label className="flex items-start gap-2 text-sm text-slate-700"><input type="checkbox" name="accept" required className="mt-1" /> Acepto la cotización por {total} y sus condiciones.</label>
      <div className="flex gap-3">
        <button disabled={aPending || !signature} className={btnMain}>{aPending ? "Enviando…" : "Aceptar y firmar"}</button>
        <button type="button" onClick={() => setMode("")} className="rounded-full border border-slate-300 px-6 py-3 text-[15px]">Volver</button>
      </div>
    </form>
  );
}
