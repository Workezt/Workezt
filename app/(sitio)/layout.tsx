import type { ReactNode } from "react";
import { SiteFooter, SiteHeader } from "@/components/site/site-chrome";

/** Sitio público de Workezt (sin sesión): Aplicaciones, Industrias, Comunidad, Precios y Ayuda. */
export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-white text-[var(--ork-ink)] [html[data-mode=dark]_&]:bg-[var(--ork-paper-light)]">
      <SiteHeader />
      <main className="flex-1">{children}</main>
      <SiteFooter />
    </div>
  );
}
