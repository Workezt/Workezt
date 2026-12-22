import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { tokenAccess } from "@/lib/apps/sst/psychosocial/campaign";
import type { InstrumentKey } from "@/lib/apps/sst/psychosocial/instruments";
import { PublicShell } from "../../public-shell";
import { RespondFlow } from "../../../(app)/sst/psicosocial/_ui/respond";
import { linkConsentAction, linkSaveAction } from "./actions";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ i?: string }> };

export const metadata: Metadata = { title: "Evaluación de riesgo psicosocial", robots: { index: false, follow: false }, referrer: "no-referrer" };

/**
 * Enlace personal firmado para quien no tiene acceso al portal. Funciona solo con la aplicación abierta y en línea; la
 * psicóloga lo puede revocar generando uno nuevo. No muestra resultados.
 */
export default async function PsyLink({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const a = await tokenAccess(token);
  if (!a) notFound();
  const b = (a.branding ?? {}) as { logoUrl?: string; primaryColor?: string };
  return (
    <PublicShell name={a.orgName} logoUrl={b.logoUrl} color={b.primaryColor}>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Evaluación de riesgo psicosocial · confidencial</p>
      <h1 className="mb-6 mt-1 text-2xl font-bold tracking-tight text-slate-900">{a.campaign.name}</h1>
      <RespondFlow a={a} requested={sp.i} href={(i) => `/f/psi/${token}?i=${i}`} tone="public"
        consentAction={linkConsentAction.bind(null, token)} saveAction={(i: InstrumentKey) => linkSaveAction.bind(null, token, i)} />
      <p className="mt-8 text-xs text-slate-400">Este enlace es personal: no lo comparta. Sus respuestas se guardan cifradas y solo las conoce la psicóloga responsable.</p>
    </PublicShell>
  );
}
