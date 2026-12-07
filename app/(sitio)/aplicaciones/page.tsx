import Link from "next/link";
import { AppIcon } from "@/components/app-icons";
import { SiteCta, SiteHero } from "@/components/site/site-chrome";
import { SITE_APP_COUNT, SITE_AREAS } from "@/lib/site/catalog";

export const metadata = { title: "Aplicaciones", description: "Todas las aplicaciones de Workezt por área: comercial, operaciones, finanzas, calidad, gerencia y administración." };

export default function AplicacionesPage() {
  return (
    <>
      <SiteHero eyebrow="Aplicaciones" title={<>{SITE_APP_COUNT} apps conectadas.<br />Una sola empresa.</>}>
        Ventas, inventario, producción, contabilidad, impuestos, calidad y personas trabajan sobre los mismos datos.
        Activa solo lo que usas y suma apps cuando las necesites.
      </SiteHero>

      <nav aria-label="Áreas" className="sticky top-16 z-40 border-b border-[var(--ork-rule)] bg-white/90 backdrop-blur [html[data-mode=dark]_&]:bg-[var(--ork-paper-light)]/90">
        <ul className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-5 py-2 sm:px-8">
          {SITE_AREAS.map((a) => (
            <li key={a.key} className="shrink-0">
              <a href={`#${a.key}`} className="flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-[var(--ork-paper)] hover:text-[var(--ork-ink)]">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: a.palette.base }} />{a.name}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <div className="mx-auto max-w-7xl space-y-20 px-5 py-16 sm:px-8">
        {SITE_AREAS.map((area) => (
          <section key={area.key} id={area.key} aria-labelledby={`h-${area.key}`} className="scroll-mt-32">
            <div className="flex items-center gap-4">
              <AppIcon name={area.icon} size={56} pack="area" palette={area.palette} />
              <div>
                <h2 id={`h-${area.key}`} className="font-display text-3xl font-bold">{area.name}</h2>
                <p className="text-sm text-slate-500">{area.apps.length} aplicaciones</p>
              </div>
            </div>
            <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {area.apps.map((app) => (
                <li key={app.key} id={`app-${app.key}`} className="scroll-mt-32">
                  <article className="group flex h-full gap-4 rounded-2xl border border-[var(--ork-rule)] bg-white p-5 transition hover:-translate-y-0.5 hover:shadow-lg [html[data-mode=dark]_&]:bg-[var(--ork-paper)]"
                    style={{ ["--area" as string]: area.palette.base }}>
                    <div className="shrink-0"><AppIcon name={app.key} size={48} pack="area" palette={area.palette} /></div>
                    <div className="min-w-0">
                      <h3 className="flex items-center gap-2 font-semibold text-[var(--ork-ink)]">
                        {app.name}
                        {app.soon && <span className="rounded-full bg-[var(--ork-paper)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Próximamente</span>}
                      </h3>
                      <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{app.description}</p>
                    </div>
                  </article>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <section className="border-y border-[var(--ork-rule)] bg-[var(--ork-paper-light)]">
        <div className="mx-auto grid max-w-7xl gap-8 px-5 py-16 sm:px-8 md:grid-cols-3">
          {[
            ["Todo conectado", "Una cotización aprobada mueve inventario, producción, facturación y cartera sin volver a digitar."],
            ["A la medida, sin programar", "Con Builder agregas campos, flujos, aprobaciones y tableros propios de tu empresa."],
            ["Hecho para Colombia", "Retenciones, factura electrónica, nómina electrónica, exógena y SG-SST según la norma local."],
          ].map(([t, d]) => (
            <div key={t}>
              <h3 className="font-display text-xl font-bold">{t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{d}</p>
            </div>
          ))}
        </div>
      </section>

      <p className="mx-auto max-w-7xl px-5 pt-12 text-center text-sm text-slate-500 sm:px-8">
        ¿Tu sector tiene necesidades propias? Mira las <Link href="/industrias" className="font-semibold text-[var(--ork-violet)]">configuraciones por industria</Link>.
      </p>
      <SiteCta />
    </>
  );
}
