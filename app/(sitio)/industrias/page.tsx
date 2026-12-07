import Link from "next/link";
import { AppIcon } from "@/components/app-icons";
import { SiteCta, SiteHero } from "@/components/site/site-chrome";
import { paletteOf } from "@/lib/launcher-categories";
import { SITE_INDUSTRIES } from "@/lib/site/catalog";

export const metadata = { title: "Industrias", description: "Workezt viene preconfigurado para manufactura, distribución, servicios y retail." };

const PITCH: Record<string, string> = {
  manufacturing: "Desde la cotización hasta el despacho: listas de materiales, órdenes de producción, mantenimiento de planta, calidad y SG-SST en el mismo sistema.",
  distribution: "Inventario de alta rotación, compras por reposición, rutas de entrega y cartera bajo control.",
  services: "Proyectos, igualas y horas facturables, con el conocimiento de tu equipo organizado.",
  retail: "Catálogo amplio, punto de venta, promociones y existencias por tienda.",
};

export default function IndustriasPage() {
  const ready = SITE_INDUSTRIES.filter((i) => !i.soon);
  const soon = SITE_INDUSTRIES.filter((i) => i.soon);
  return (
    <>
      <SiteHero eyebrow="Industrias" title={<>Empieza con la configuración de tu sector.</>}>
        Cada industria trae sus apps, roles, campos, flujos de aprobación y tableros listos. Después ajustas todo a tu manera, sin programar.
      </SiteHero>

      <div className="mx-auto grid max-w-7xl gap-6 px-5 py-16 sm:px-8 md:grid-cols-2">
        {ready.map((ind) => (
          <article key={ind.key} id={ind.key} className="flex flex-col rounded-3xl border border-[var(--ork-rule)] bg-white p-8 [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
            <h2 className="font-display text-3xl font-bold">{ind.name}</h2>
            <p className="mt-2 text-slate-600">{ind.description}</p>
            {PITCH[ind.key] && <p className="mt-3 text-sm leading-relaxed text-slate-500">{PITCH[ind.key]}</p>}
            <p className="mt-6 text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">{ind.apps.length} apps incluidas</p>
            <ul className="mt-3 flex flex-wrap gap-2">
              {ind.apps.map((a) => (
                <li key={a.key}>
                  <Link href={`/aplicaciones#app-${a.key}`} className="flex items-center gap-1.5 rounded-full border border-[var(--ork-rule)] py-1 pl-1 pr-3 text-xs font-medium text-slate-700 hover:border-[var(--ork-violet)]">
                    <AppIcon name={a.key} size={22} pack="area" palette={paletteOf(a.key)} />{a.name}
                  </Link>
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>

      {soon.length > 0 && (
        <section className="mx-auto max-w-7xl px-5 sm:px-8">
          <h2 className="font-display text-2xl font-bold">Próximamente</h2>
          <ul className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {soon.map((ind) => (
              <li key={ind.key} className="rounded-2xl border border-dashed border-[var(--ork-rule)] p-6">
                <h3 className="font-semibold">{ind.name}</h3>
                <p className="mt-1 text-sm text-slate-500">{ind.description}</p>
              </li>
            ))}
            <li className="rounded-2xl border border-dashed border-[var(--ork-rule)] p-6">
              <h3 className="font-semibold">¿Otro sector?</h3>
              <p className="mt-1 text-sm text-slate-500">Workezt se adapta: partimos de la configuración más cercana y la ajustamos a tus procesos.</p>
            </li>
          </ul>
        </section>
      )}

      <SiteCta title="Cuéntanos cómo funciona tu empresa" />
    </>
  );
}
