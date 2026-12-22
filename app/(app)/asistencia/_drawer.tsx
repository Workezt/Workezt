"use client";

import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";

/** Panel lateral derecho (detalle de una persona, un caso o una solicitud). Se cierra con Esc o tocando afuera. */
export function Drawer({ title, closeHref, children }: { title: ReactNode; closeHref: string; children: ReactNode }) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") router.push(closeHref, { scroll: false }); };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [closeHref, router]);
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <NextLink href={closeHref} scroll={false} aria-label="Cerrar" className="absolute inset-0 bg-slate-950/40" />
      <section role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : "Detalle"}
        className="relative h-full w-full max-w-xl overflow-y-auto bg-slate-50 p-5 pb-16 shadow-2xl">
        <header className="mb-4 flex items-start justify-between gap-3">
          <h2 className="font-display text-2xl font-bold leading-tight text-[var(--ork-ink)]">{title}</h2>
          <NextLink href={closeHref} scroll={false} aria-label="Cerrar" className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-slate-300 bg-white text-slate-600 hover:text-slate-900">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </NextLink>
        </header>
        <div className="space-y-4">{children}</div>
      </section>
    </div>
  );
}
