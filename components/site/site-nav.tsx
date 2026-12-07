"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AppIcon } from "@/components/app-icons";
import { WorkeztLogo } from "@/components/workezt-logo";

type NavArea = { key: string; name: string; icon: string; palette: { light: string; base: string; dark: string }; apps: { key: string; name: string; soon: boolean }[] };

/**
 * Menú del sitio público: Aplicaciones (con menú desplegable por área), Industrias, Comunidad, Precios y Ayuda.
 * En celular se vuelve un panel que se abre con el botón de menú.
 */
export function SiteNav({ areas, links }: { areas: NavArea[]; links: readonly { href: string; label: string }[] }) {
  const pathname = usePathname();
  const [appsOpen, setAppsOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Al cambiar de página se cierran los menús (ajuste durante el render, sin efecto).
  const [shownPath, setShownPath] = useState(pathname);
  if (shownPath !== pathname) {
    setShownPath(pathname);
    setAppsOpen(false);
    setMobileOpen(false);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setAppsOpen(false); setMobileOpen(false); } };
    const onClick = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setAppsOpen(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onClick); };
  }, []);

  const open = () => { if (closeTimer.current) clearTimeout(closeTimer.current); setAppsOpen(true); };
  const closeSoon = () => { closeTimer.current = setTimeout(() => setAppsOpen(false), 160); };
  const isActive = (href: string) => pathname === href;

  return (
    <header className="sticky top-0 z-50 border-b border-[var(--ork-rule)] bg-white/90 backdrop-blur-md [html[data-mode=dark]_&]:bg-[var(--ork-paper-light)]/90">
      <div ref={wrap} className="relative mx-auto flex h-16 max-w-7xl items-center gap-6 px-5 sm:px-8">
        <Link href="/login" aria-label="Workezt, inicio" className="shrink-0"><WorkeztLogo size={26} /></Link>

        <nav aria-label="Sitio" className="hidden flex-1 items-center justify-center gap-1 lg:flex">
          {links.map((l) =>
            l.href === "/aplicaciones" ? (
              <div key={l.href} onMouseEnter={open} onMouseLeave={closeSoon}>
                <button
                  type="button"
                  aria-expanded={appsOpen}
                  aria-controls="site-apps-menu"
                  onClick={() => setAppsOpen((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-lg px-4 py-2 text-[15px] font-semibold transition hover:text-[var(--ork-violet)] ${isActive(l.href) || appsOpen ? "text-[var(--ork-ink)]" : "text-slate-600"}`}
                >
                  {l.label}
                  <svg aria-hidden="true" viewBox="0 0 20 20" className={`h-4 w-4 transition ${appsOpen ? "rotate-180" : ""}`} fill="currentColor"><path d="M5.3 7.3a1 1 0 0 1 1.4 0L10 10.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 0 1 0-1.4z" /></svg>
                </button>
              </div>
            ) : (
              <Link key={l.href} href={l.href} aria-current={isActive(l.href) ? "page" : undefined}
                className={`rounded-lg px-4 py-2 text-[15px] font-semibold transition hover:text-[var(--ork-violet)] ${isActive(l.href) ? "text-[var(--ork-ink)]" : "text-slate-600"}`}>
                {l.label}
              </Link>
            ),
          )}
        </nav>

        <div className="ml-auto hidden items-center gap-2 lg:flex">
          <Link href="/login#ingresar" className="rounded-lg px-4 py-2 text-sm font-semibold text-slate-700 hover:text-[var(--ork-violet)]">Ingresar</Link>
          <Link href="/precios#hablemos" className="rounded-lg bg-[var(--ork-violet)] px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-[var(--ork-purple)]">Hablemos</Link>
        </div>

        <button type="button" className="ml-auto rounded-lg p-2 text-slate-700 lg:hidden" aria-expanded={mobileOpen} aria-controls="site-mobile-menu"
          aria-label={mobileOpen ? "Cerrar menú" : "Abrir menú"} onClick={() => setMobileOpen((v) => !v)}>
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            {mobileOpen ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
          </svg>
        </button>

        {appsOpen && (
          <div id="site-apps-menu" onMouseEnter={open} onMouseLeave={closeSoon}
            className="absolute inset-x-5 top-full mt-2 hidden rounded-2xl border border-[var(--ork-rule)] bg-white p-6 shadow-2xl sm:inset-x-8 lg:block [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
            <div className="grid grid-cols-3 gap-x-8 gap-y-6 xl:grid-cols-6">
              {areas.map((a) => (
                <div key={a.key}>
                  <Link href={`/aplicaciones#${a.key}`} className="flex items-center gap-2 font-semibold text-[var(--ork-ink)] hover:text-[var(--ork-violet)]">
                    <AppIcon name={a.icon} size={26} pack="area" palette={a.palette} />
                    <span className="text-sm">{a.name}</span>
                  </Link>
                  <ul className="mt-3 space-y-1.5 border-l-2 pl-3" style={{ borderColor: a.palette.light }}>
                    {a.apps.map((app) => (
                      <li key={app.key}>
                        <Link href={`/aplicaciones#app-${app.key}`} className="text-[13px] text-slate-600 hover:text-[var(--ork-violet)]">
                          {app.name}{app.soon && <span className="ml-1 text-[10px] uppercase tracking-wide text-slate-400">pronto</span>}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <div className="mt-6 flex items-center justify-between border-t border-[var(--ork-rule)] pt-4 text-sm">
              <span className="text-slate-500">Activa solo las apps que tu empresa usa. Todas comparten los mismos datos.</span>
              <Link href="/aplicaciones" className="font-semibold text-[var(--ork-violet)]">Ver todas las aplicaciones →</Link>
            </div>
          </div>
        )}
      </div>

      {mobileOpen && (
        <nav id="site-mobile-menu" aria-label="Sitio" className="border-t border-[var(--ork-rule)] bg-white px-5 pb-6 pt-2 lg:hidden [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
          <ul>
            {links.map((l) => (
              <li key={l.href}>
                <Link href={l.href} aria-current={isActive(l.href) ? "page" : undefined}
                  className="block border-b border-[var(--ork-rule)] py-3.5 text-base font-semibold text-[var(--ork-ink)]">{l.label}</Link>
              </li>
            ))}
          </ul>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <Link href="/login#ingresar" className="rounded-lg border border-[var(--ork-rule)] py-2.5 text-center text-sm font-semibold">Ingresar</Link>
            <Link href="/precios#hablemos" className="rounded-lg bg-[var(--ork-violet)] py-2.5 text-center text-sm font-semibold text-white">Hablemos</Link>
          </div>
        </nav>
      )}
    </header>
  );
}
