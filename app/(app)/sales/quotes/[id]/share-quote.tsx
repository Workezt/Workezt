"use client";

import { useState, useTransition } from "react";
import { shareQuoteAction, type ShareResult } from "../../actions";

/** Enviar la cotización al cliente: WhatsApp, correo o copiar el enlace para ver, firmar o rechazar. */
export function ShareQuote({ quoteId }: { quoteId: string }) {
  const [open, setOpen] = useState(false);
  const [res, setRes] = useState<ShareResult | null>(null);
  const [copied, setCopied] = useState("");
  const [pending, start] = useTransition();

  const go = (channel: "whatsapp" | "email" | "link") => {
    // La ventana se abre antes de la llamada para que el navegador no la bloquee
    const win = channel === "link" ? null : window.open("about:blank", "_blank");
    start(async () => {
      const r = await shareQuoteAction(quoteId, channel);
      setRes(r);
      if (r.error) { win?.close(); return; }
      if (channel === "whatsapp" && win) win.location.href = r.wa!;
      else if (channel === "email" && win) { win.close(); window.location.href = r.mail!; }
      else if (channel === "link" && r.url) { await navigator.clipboard.writeText(r.url).catch(() => {}); setCopied("cotización"); }
    });
  };
  const copy = async (text: string, what: string) => { await navigator.clipboard.writeText(text).catch(() => {}); setCopied(what); };

  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen(!open)} className="rounded-full bg-emerald-600 px-4 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-emerald-700">Enviar al cliente</button>
      {open && (
        <div className="absolute right-0 z-20 mt-2 w-80 space-y-2 rounded-xl border border-stone-200 bg-white p-3 text-sm shadow-xl">
          <p className="text-xs text-stone-500">El cliente recibe un enlace para ver la cotización, aceptarla con su firma o rechazarla.</p>
          <button type="button" disabled={pending} onClick={() => go("whatsapp")} className="flex w-full items-center gap-2 rounded-lg bg-[#25D366] px-3 py-2 font-medium text-white disabled:opacity-60">WhatsApp</button>
          <button type="button" disabled={pending} onClick={() => go("email")} className="flex w-full items-center gap-2 rounded-lg border border-stone-300 px-3 py-2 font-medium disabled:opacity-60">Correo electrónico</button>
          <button type="button" disabled={pending} onClick={() => go("link")} className="flex w-full items-center gap-2 rounded-lg border border-stone-300 px-3 py-2 font-medium disabled:opacity-60">Copiar enlace</button>
          {res?.error && <p role="alert" className="rounded-lg bg-rose-50 px-2 py-1.5 text-rose-700">{res.error}</p>}
          {res && !res.error && (
            <div className="space-y-1 border-t border-stone-100 pt-2 text-xs">
              {!res.hasPhone && <p className="text-amber-700">El cliente no tiene teléfono: WhatsApp abrirá sin destinatario.</p>}
              {!res.hasEmail && <p className="text-amber-700">El cliente no tiene correo registrado.</p>}
              <button type="button" onClick={() => copy(res.url!, "cotización")} className="block text-left text-[var(--ork-violet)] hover:underline">Copiar enlace de la cotización</button>
              <button type="button" onClick={() => copy(res.portal!, "portal")} className="block text-left text-[var(--ork-violet)] hover:underline">Copiar enlace del portal del cliente</button>
              {copied && <p className="text-emerald-700">Enlace del {copied} copiado</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
