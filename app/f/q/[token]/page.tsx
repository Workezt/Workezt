import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { markViewed, quoteByToken } from "@/lib/apps/sales-extras";
import { nowMs } from "@/lib/ui/clock";
import { isQuoteExpired, validDisplay } from "@/lib/ui/quote-validity";
import { acceptQuoteAction, declineQuoteAction } from "../../public-actions";
import { Notice, PublicShell } from "../../public-shell";
import { AcceptForm } from "./accept-form";
import { PaymentPlanTable } from "@/components/payment-plan";
import { readLines } from "@/lib/ui/payment-plan";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string }> };
export const metadata: Metadata = { title: "Cotización", robots: { index: false } };

const money = (v: unknown) => Number(v ?? 0).toLocaleString("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const day = (d: Date) => d.toLocaleDateString("es-CO", { day: "2-digit", month: "long", year: "numeric", timeZone: "America/Bogota" });

/** Cotización en línea: el cliente la ve, la acepta con su firma o la rechaza. */
export default async function OnlineQuote({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const r = await quoteByToken(token);
  if (!r) notFound();
  await markViewed(token);
  const { q, org, term } = r;
  const b = (org.branding ?? {}) as { logoUrl?: string; primaryColor?: string; displayName?: string };
  const closed = ["rejected", "converted"].includes(q.status);
  const expired = isQuoteExpired(q.validUntil, nowMs());
  const canRespond = !closed && !expired && !q.signedAt && !q.declinedAt;

  return (
    <PublicShell name={b.displayName ?? org.name} logoUrl={b.logoUrl} color={b.primaryColor}>
      {sp.done === "accepted" && <Notice tone="ok">¡Gracias! Recibimos tu aceptación. Tu asesor te contactará para continuar.</Notice>}
      {sp.done === "declined" && <Notice tone="ok">Gracias por responder. Le avisamos a tu asesor.</Notice>}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Cotización</p>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">{q.number}</h1>
          <p className="text-sm text-slate-600">Para {q.customer.name} · {day(q.createdAt)}</p>
          {q.validUntil && <p className={`text-sm ${expired ? "font-semibold text-rose-600" : "text-slate-600"}`}>{expired ? "Venció el" : "Válida hasta el"} {validDisplay(q.validUntil)!.toLocaleDateString("es-CO", { day: "2-digit", month: "long", year: "numeric", timeZone: "UTC" })}</p>}
        </div>
        <p className="text-right text-sm text-slate-500">{org.legalName ?? org.name}{org.taxId ? <><br />NIT {org.taxId}</> : null}</p>
      </div>

      <table className="mt-6 w-full text-sm">
        <thead><tr className="border-b-2 border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500"><th className="py-2">Descripción</th><th className="py-2 text-right">Cant.</th><th className="hidden py-2 text-right sm:table-cell">Precio</th><th className="py-2 text-right">Subtotal</th></tr></thead>
        <tbody>
          {q.lines.map((l) => l.kind === "SECTION" ? <tr key={l.id}><td colSpan={4} className="pt-4 pb-1 font-semibold">{l.description}</td></tr>
            : l.kind === "NOTE" ? <tr key={l.id}><td colSpan={4} className="py-1 italic text-slate-600">{l.description}</td></tr>
              : l.kind === "DISCOUNT" ? <tr key={l.id} className="border-b border-slate-100 text-emerald-700"><td colSpan={3} className="py-2">{l.description}</td><td className="py-2 text-right">{money(l.total)}</td></tr>
                : (
                  <tr key={l.id} className="border-b border-slate-100">
                    <td className="py-2 pr-2">{l.description}{Number(l.discountPct) ? <span className="text-xs text-emerald-700"> · −{Number(l.discountPct)} %</span> : null}</td>
                    <td className="py-2 text-right">{Number(l.quantity).toLocaleString("es-CO")}</td>
                    <td className="hidden py-2 text-right sm:table-cell">{money(l.unitPrice)}</td>
                    <td className="py-2 text-right">{money(l.total)}</td>
                  </tr>
                ))}
        </tbody>
      </table>
      <dl className="ml-auto mt-4 w-full max-w-xs space-y-1 text-sm">
        <div className="flex justify-between"><dt className="text-slate-500">Subtotal</dt><dd>{money(q.subtotal)}</dd></div>
        <div className="flex justify-between"><dt className="text-slate-500">IVA</dt><dd>{money(q.tax)}</dd></div>
        <div className="flex justify-between border-t-2 border-slate-200 pt-1 text-lg font-bold"><dt>Total</dt><dd>{money(q.total)}</dd></div>
      </dl>
      {(term || q.paymentMethod || q.terms) && (
        <div className="mt-6 space-y-1 border-t border-slate-200 pt-4 text-sm text-slate-600">
          {term && (
            <div className="mb-3">
              <p><b>Plan de pagos:</b> {term.name}</p>
              <div className="mt-2 max-w-md"><PaymentPlanTable lines={readLines(term.lines)} total={Number(q.total)} compact /></div>
            </div>
          )}
          {q.paymentMethod && <p><b>Método de pago:</b> {q.paymentMethod}</p>}
          {q.terms && <p className="whitespace-pre-wrap">{q.terms}</p>}
        </div>
      )}

      <div className="mt-8 border-t border-slate-200 pt-6">
        {q.signedAt ? (
          <div className="rounded-2xl bg-emerald-50 p-4 text-emerald-900">
            <p className="font-semibold">Aceptada por {q.signedName} el {day(q.signedAt)}</p>
            {/* eslint-disable-next-line @next/next/no-img-element -- firma del cliente */}
            {q.signatureData && <img src={q.signatureData} alt="Firma" className="mt-2 h-16 rounded bg-white px-2" />}
          </div>
        ) : q.declinedAt ? <Notice tone="error">Rechazaste esta cotización. Si cambiaste de opinión, escríbele a tu asesor.</Notice>
          : closed ? <Notice tone="error">Esta cotización ya no está disponible.</Notice>
            : expired ? <Notice tone="error">Esta cotización venció. Pídele una nueva a tu asesor.</Notice>
              : canRespond && <AcceptForm accept={acceptQuoteAction.bind(null, token)} decline={declineQuoteAction.bind(null, token)} total={money(q.total)} />}
      </div>
    </PublicShell>
  );
}
