"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { btn } from "@/components/ui-base";
import { portalPunchAction } from "../../asistencia/actions";

type Geo = { lat: number; lng: number; acc: number | null } | null;
const locate = () => new Promise<Geo>((ok) => {
  if (!("geolocation" in navigator)) return ok(null);
  navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy ?? null }), () => ok(null), { enableHighAccuracy: true, timeout: 12_000, maximumAge: 30_000 });
});

/** Botón de marcar desde el celular: pide la ubicación (si la persona la permite) y registra la entrada o la salida. */
export function PunchButton({ label }: { label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"" | "geo" | "save">("");
  const [msg, setMsg] = useState<{ tone: "ok" | "bad" | "warn"; title: string; text: string } | null>(null);
  return (
    <div className="space-y-3">
      <button type="button" disabled={!!busy} className={`${btn.primary} min-h-14 w-full text-lg sm:w-auto sm:px-10`} onClick={async () => {
        setMsg(null); setBusy("geo");
        const geo = await locate();
        setBusy("save");
        const r = await portalPunchAction(geo);
        setBusy("");
        if (!r.ok) setMsg({ tone: "bad", title: "No se registró", text: r.error });
        else {
          const time = new Date(r.at).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" });
          const title = r.kind === "in" ? `Entrada registrada · ${time}` : r.kind === "out" ? `Salida registrada · ${time}` : r.kind === "done" ? "Ya marcaste entrada y salida" : "Ya quedó registrada";
          const where = !geo ? " No se pudo tomar tu ubicación." : r.outOfRange ? ` Estás fuera de ${r.site ?? "los sitios de la empresa"}: Talento Humano lo verá.` : "";
          setMsg({ tone: !geo || r.outOfRange ? "warn" : "ok", title, text: r.message + where });
          router.refresh();
        }
      }}>{busy === "geo" ? "Buscando tu ubicación…" : busy === "save" ? "Guardando…" : label}</button>
      {msg && (
        <div role="status" className={`rounded-xl border px-4 py-3 text-sm ${msg.tone === "ok" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : msg.tone === "warn" ? "border-amber-200 bg-amber-50 text-amber-900" : "border-rose-200 bg-rose-50 text-rose-800"}`}>
          <b className="block">{msg.title}</b>{msg.text}
        </div>
      )}
    </div>
  );
}
