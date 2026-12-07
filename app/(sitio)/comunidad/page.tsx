import Link from "next/link";
import { ContactButtons, hasContact, SiteCta, SiteHero } from "@/components/site/site-chrome";
import { SITE_CUSTOMERS } from "@/lib/site/catalog";

export const metadata = { title: "Comunidad", description: "Empresas que operan con Workezt y novedades del producto." };

const NEWS = [
  { title: "SG-SST", text: "Estándares mínimos, matriz de peligros, plan de trabajo, indicadores y formatos diligenciables con firma." },
  { title: "Impuestos y DIAN", text: "Retenciones, factura electrónica, documento soporte, nómina electrónica, exógena y calendario tributario." },
  { title: "CRM renovado", text: "Prospectos, pipeline con probabilidad, actividades programadas, pronóstico y análisis por vendedor." },
  { title: "Soporte y punto de venta", text: "Tickets con tablero y reportes; caja con sesiones, tirilla impresa y reportes de ventas." },
];

export default function ComunidadPage() {
  return (
    <>
      <SiteHero eyebrow="Comunidad" title={<>Empresas que ya trabajan en armonía.</>}>
        Fabricantes, distribuidores y empresas de servicios en Colombia operan su día a día en Workezt.
      </SiteHero>

      <section aria-labelledby="h-clientes" className="mx-auto max-w-7xl px-5 py-16 sm:px-8">
        <h2 id="h-clientes" className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Operan en Workezt</h2>
        <ul className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          {SITE_CUSTOMERS.map((c) => (
            <li key={c} className="flex h-24 items-center justify-center rounded-2xl border border-[var(--ork-rule)] bg-[var(--ork-paper-light)] px-4 text-center font-display text-lg font-bold text-slate-700">{c}</li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="h-novedades" className="border-y border-[var(--ork-rule)] bg-[var(--ork-paper-light)]">
        <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8">
          <h2 id="h-novedades" className="font-display text-3xl font-bold">Novedades del producto</h2>
          <p className="mt-2 text-slate-600">Lo más reciente que llegó a Workezt.</p>
          <ul className="mt-8 grid gap-4 sm:grid-cols-2">
            {NEWS.map((n) => (
              <li key={n.title} className="rounded-2xl border border-[var(--ork-rule)] bg-white p-6 [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
                <span className="rounded-full bg-[var(--ork-violet)]/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--ork-violet)]">Nuevo</span>
                <h3 className="mt-3 text-lg font-semibold">{n.title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-slate-600">{n.text}</p>
              </li>
            ))}
          </ul>
          <Link href="/aplicaciones" className="mt-8 inline-block font-semibold text-[var(--ork-violet)]">Ver todas las aplicaciones →</Link>
        </div>
      </section>

      {hasContact && (
        <section className="mx-auto max-w-7xl px-5 pt-16 sm:px-8">
          <h2 className="font-display text-3xl font-bold">Contacto</h2>
          <p className="mt-2 text-slate-600">¿Quieres compartir tu experiencia o sumarte? Escríbenos.</p>
          <div className="mt-6 flex flex-wrap gap-3"><ContactButtons light={false} /></div>
        </section>
      )}

      <SiteCta />
    </>
  );
}
