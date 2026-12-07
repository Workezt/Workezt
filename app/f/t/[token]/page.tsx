import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { STAGE_LABEL, ticketByToken } from "@/lib/apps/helpdesk";
import { sendCustomerReply, sendRating } from "../../public-actions";
import { Notice, PublicShell, pubButton, pubInput } from "../../public-shell";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ new?: string; sent?: string; rated?: string; error?: string }> };

export const metadata: Metadata = { title: "Seguimiento de tu solicitud", robots: { index: false } };

const when = (d: Date) => d.toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota" });

/** Seguimiento del ticket para el cliente (enlace privado, sin cuenta). */
export default async function TicketPortal({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const r = await ticketByToken(token);
  if (!r || !r.org) notFound();
  const { ticket: t, org } = r;
  const b = (org.branding ?? {}) as { logoUrl?: string; primaryColor?: string };
  const open = !["solved", "cancelled"].includes(t.stage);

  return (
    <PublicShell name={org.name} logoUrl={b.logoUrl} color={b.primaryColor}>
      {sp.new && <Notice tone="ok">Recibimos tu solicitud <strong>{t.number}</strong>. Guarda este enlace para ver nuestra respuesta.</Notice>}
      {sp.sent && <Notice tone="ok">Mensaje enviado.</Notice>}
      {sp.rated && <Notice tone="ok">¡Gracias por calificar la atención!</Notice>}
      {sp.error && <Notice tone="error">{sp.error}</Notice>}
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{t.number} · {t.team.name}</p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">{t.subject}</h1>
      <p className="mt-2 inline-block rounded-full bg-slate-100 px-3 py-1 text-sm font-medium text-slate-700">{STAGE_LABEL[t.stage]}</p>

      <ul className="mt-6 space-y-3">
        {t.description && <li className="rounded-2xl bg-slate-50 p-4 text-[15px]"><p className="mb-1 text-xs text-slate-500">Tú · {when(t.createdAt)}</p><p className="whitespace-pre-wrap">{t.description}</p></li>}
        {t.messages.map((m) => (
          <li key={m.id} className={`rounded-2xl p-4 text-[15px] ${m.fromCustomer ? "bg-slate-50" : "ml-6 bg-[var(--pf-accent)]/10"}`}>
            <p className="mb-1 text-xs text-slate-500">{m.fromCustomer ? "Tú" : `${m.authorName} · ${org.name}`} · {when(m.createdAt)}</p>
            <p className="whitespace-pre-wrap">{m.body}</p>
          </li>
        ))}
      </ul>

      {t.stage !== "cancelled" && (
        <form action={sendCustomerReply.bind(null, token)} className="mt-6 space-y-3">
          <label className="block text-sm font-medium text-slate-700">{open ? "Agregar información" : "¿Sigue el problema? Escríbenos y reabrimos tu caso"}
            <textarea name="body" required rows={4} className={`${pubInput} mt-1`} />
          </label>
          <button className={pubButton}>Enviar</button>
        </form>
      )}

      {t.stage === "solved" && !t.rating && r.askRating && (
        <form action={sendRating.bind(null, token)} className="mt-8 space-y-3 rounded-2xl border border-slate-200 p-4">
          <p className="font-medium text-slate-800">¿Cómo calificas la atención?</p>
          <div className="flex gap-3">
            {[1, 2, 3, 4, 5].map((n) => (
              <label key={n} className="flex cursor-pointer flex-col items-center text-sm"><input type="radio" name="rating" value={n} required className="peer sr-only" /><span className="text-3xl text-slate-300 peer-checked:text-amber-400">★</span>{n}</label>
            ))}
          </div>
          <textarea name="comment" rows={2} placeholder="Comentario (opcional)" className={pubInput} aria-label="Comentario" />
          <button className={pubButton}>Calificar</button>
        </form>
      )}
      {t.rating && <p className="mt-6 text-sm text-slate-500">Tu calificación: {"★".repeat(t.rating)}{"☆".repeat(5 - t.rating)}</p>}
    </PublicShell>
  );
}
