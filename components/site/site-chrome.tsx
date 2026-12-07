import Link from "next/link";
import type { ReactNode } from "react";
import { WorkeztLogo } from "@/components/workezt-logo";
import { SITE_AREAS, SITE_CONTACT, SITE_NAV } from "@/lib/site/catalog";
import { SiteNav } from "./site-nav";

/** Encabezado del sitio público (servidor): arma los datos del menú y los pasa al menú interactivo. */
export function SiteHeader() {
  const areas = SITE_AREAS.map(({ key, name, icon, palette, apps }) => ({
    key, name, icon, palette, apps: apps.map(({ key, name, soon }) => ({ key, name, soon })),
  }));
  return <SiteNav areas={areas} links={SITE_NAV} />;
}

export function SiteFooter() {
  return (
    <footer className="border-t border-[var(--ork-rule)] bg-[var(--ork-ink)] text-white/75 [html[data-mode=dark]_&]:bg-black/40">
      <div className="mx-auto grid max-w-7xl gap-10 px-5 py-14 sm:px-8 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <WorkeztLogo size={26} tone="light" />
          <p className="mt-4 max-w-xs text-sm leading-relaxed">La operación de tu empresa, en armonía. Cada empresa se configura; ninguna se reprograma.</p>
        </div>
        <FooterCol title="Producto">
          <Link href="/aplicaciones">Aplicaciones</Link>
          <Link href="/industrias">Industrias</Link>
          <Link href="/precios">Precios</Link>
        </FooterCol>
        <FooterCol title="Empresa">
          <Link href="/comunidad">Comunidad</Link>
          <Link href="/ayuda">Ayuda</Link>
          {SITE_CONTACT.email && <a href={`mailto:${SITE_CONTACT.email}`}>{SITE_CONTACT.email}</a>}
        </FooterCol>
        <FooterCol title="Legal">
          <Link href="/legal/privacidad">Privacidad</Link>
          <Link href="/legal/tratamiento-de-datos">Tratamiento de datos</Link>
          <Link href="/legal/terminos">Términos de uso</Link>
        </FooterCol>
      </div>
      <div className="border-t border-white/10">
        <p className="mx-auto max-w-7xl px-5 py-5 text-xs text-white/50 sm:px-8">© {new Date().getFullYear()} Workezt by OR-K</p>
      </div>
    </footer>
  );
}

function FooterCol({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-white">{title}</p>
      <div className="mt-4 flex flex-col gap-2.5 text-sm [&_a:hover]:text-white">{children}</div>
    </div>
  );
}

/** Encabezado de cada página del sitio. */
export function SiteHero({ eyebrow, title, children }: { eyebrow: string; title: ReactNode; children?: ReactNode }) {
  return (
    <section className="relative overflow-hidden border-b border-[var(--ork-rule)] bg-[var(--ork-paper-light)]">
      <div aria-hidden="true" className="pointer-events-none absolute -right-40 -top-40 h-[28rem] w-[28rem] rounded-full bg-[var(--ork-violet)] opacity-[0.12] blur-3xl" />
      <div className="relative mx-auto max-w-7xl px-5 py-16 sm:px-8 sm:py-20">
        <p className="text-xs font-semibold uppercase tracking-[0.22em] text-[var(--ork-violet)]">{eyebrow}</p>
        <h1 className="mt-3 max-w-3xl font-display text-4xl font-bold leading-[1.05] text-[var(--ork-ink)] sm:text-6xl">{title}</h1>
        {children && <div className="mt-5 max-w-2xl text-lg leading-relaxed text-slate-600">{children}</div>}
      </div>
    </section>
  );
}

/** Llamado final de cada página: contacto si hay canales, si no, ingresar. */
export function SiteCta({ title = "¿Listo para ordenar tu operación?" }: { title?: string }) {
  return (
    <section className="mx-auto max-w-7xl px-5 py-20 sm:px-8">
      <div className="relative overflow-hidden rounded-3xl px-8 py-14 text-white sm:px-14" style={{ background: "linear-gradient(135deg, #2a1160 0%, #5b21b6 55%, #7c3aed 100%)" }}>
        <h2 className="max-w-xl font-display text-3xl font-bold leading-tight sm:text-4xl">{title}</h2>
        <p className="mt-3 max-w-xl text-white/80">Te mostramos Workezt con los procesos de tu empresa y te ayudamos a activar solo lo que necesitas.</p>
        <div className="mt-8 flex flex-wrap gap-3">
          <ContactButtons />
          <Link href="/login#ingresar" className="rounded-xl border border-white/40 px-5 py-3 text-sm font-semibold hover:bg-white/10">Ya tengo cuenta · Ingresar</Link>
        </div>
      </div>
    </section>
  );
}

export function ContactButtons({ light = true }: { light?: boolean }) {
  const solid = light ? "bg-white text-[var(--ork-purple)] hover:bg-white/90" : "bg-[var(--ork-violet)] text-white hover:bg-[var(--ork-purple)]";
  return (
    <>
      {SITE_CONTACT.whatsapp && (
        <a href={`https://wa.me/${SITE_CONTACT.whatsapp.replace(/\D/g, "")}`} target="_blank" rel="noreferrer" className={`rounded-xl px-5 py-3 text-sm font-semibold ${solid}`}>Escríbenos por WhatsApp</a>
      )}
      {SITE_CONTACT.email && (
        <a href={`mailto:${SITE_CONTACT.email}?subject=${encodeURIComponent("Quiero conocer Workezt")}`} className={`rounded-xl px-5 py-3 text-sm font-semibold ${SITE_CONTACT.whatsapp ? (light ? "border border-white/40 text-white hover:bg-white/10" : "border border-[var(--ork-rule)] hover:border-[var(--ork-violet)]") : solid}`}>Escríbenos un correo</a>
      )}
    </>
  );
}

export const hasContact = Boolean(SITE_CONTACT.email || SITE_CONTACT.whatsapp);
