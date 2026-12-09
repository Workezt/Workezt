import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { SurveyFields } from "@/components/survey-fields";
import { publicSurvey } from "@/lib/apps/surveys";
import { sendSurvey } from "../../public-actions";
import { Notice, PublicShell, pubButton, pubInput } from "../../public-shell";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string; error?: string }> };

export const metadata: Metadata = { title: "Encuesta", robots: { index: false } };

/** Encuesta pública (enlace compartido). */
export default async function PublicSurveyPage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const p = await publicSurvey(token);
  if (!p) notFound();
  const { survey: s, org } = p;
  const b = (org.branding ?? {}) as { logoUrl?: string; primaryColor?: string };

  return (
    <PublicShell name={org.name} logoUrl={b.logoUrl} color={b.primaryColor}>
      <h1 className="text-2xl font-bold tracking-tight text-slate-900">{s.title}</h1>
      {s.description && <p className="mt-1 text-[15px] text-slate-600">{s.description}</p>}
      <div className="mt-6">
        {sp.done ? <Notice tone="ok">¡Gracias! Tu respuesta quedó registrada.</Notice>
          : s.status === "draft" ? <Notice tone="error">Esta encuesta aún no está abierta. Intenta más tarde.</Notice>
          : s.status !== "open" ? <Notice tone="error">Esta encuesta ya no recibe respuestas.</Notice>
            : (
              <form action={sendSurvey.bind(null, token)} className="space-y-6">
                {sp.error && <Notice tone="error">{sp.error}</Notice>}
                <input type="text" name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
                {!s.anonymous && <label className="block text-sm font-medium text-slate-700">Tu nombre<input name="respondentName" autoComplete="name" className={`${pubInput} mt-1`} /></label>}
                <SurveyFields questions={s.questions} inputClass={pubInput} />
                <button className={pubButton}>Enviar</button>
              </form>
            )}
      </div>
    </PublicShell>
  );
}
