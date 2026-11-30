import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { publicSupport } from "@/lib/apps/helpdesk";
import { sendTicket } from "../../public-actions";
import { Notice, PublicShell, pubButton, pubInput } from "../../public-shell";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ error?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const s = await publicSupport((await params).slug);
  return { title: s ? `Soporte · ${s.org.name}` : "Soporte", robots: { index: false } };
}

/** Formulario público para que los clientes abran un ticket de soporte. */
export default async function PublicSupport({ params, searchParams }: Props) {
  const [{ slug }, { error }] = await Promise.all([params, searchParams]);
  const s = await publicSupport(slug);
  if (!s) notFound();
  // eslint-disable-next-line react-hooks/purity -- marca de tiempo del render para el control antirrobots
  const startedAt = Date.now();

  return (
    <PublicShell name={s.org.name} logoUrl={s.org.logoUrl} color={s.org.color}>
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">¿En qué te ayudamos?</h1>
      <p className="mt-1 text-[15px] text-slate-600">Cuéntanos tu caso. Te daremos un enlace para seguir la respuesta.</p>
      <form action={sendTicket.bind(null, s.org.slug)} className="mt-6 space-y-4">
        {error && <Notice tone="error">{error}</Notice>}
        <input type="hidden" name="t" value={startedAt} />
        <input type="text" name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
        {s.teams.length > 1 ? (
          <label className="block text-sm font-medium text-slate-700">Tipo de solicitud
            <select name="teamId" required className={`${pubInput} mt-1`}>{s.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          </label>
        ) : <input type="hidden" name="teamId" value={s.teams[0].id} />}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium text-slate-700">Nombre *<input name="name" required autoComplete="name" className={`${pubInput} mt-1`} /></label>
          <label className="block text-sm font-medium text-slate-700">Correo *<input type="email" name="email" required autoComplete="email" className={`${pubInput} mt-1`} /></label>
        </div>
        <label className="block text-sm font-medium text-slate-700">Teléfono<input name="phone" autoComplete="tel" className={`${pubInput} mt-1`} /></label>
        <label className="block text-sm font-medium text-slate-700">Asunto<input name="subject" maxLength={200} className={`${pubInput} mt-1`} /></label>
        <label className="block text-sm font-medium text-slate-700">Descripción *<textarea name="description" required rows={6} className={`${pubInput} mt-1`} /></label>
        <button className={pubButton}>Enviar solicitud</button>
      </form>
    </PublicShell>
  );
}
