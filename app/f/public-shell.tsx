import type { ReactNode } from "react";

const isColor = (c?: string) => !!c && /^#[0-9a-f]{3,8}$/i.test(c);

/** Marco de las páginas públicas (soporte y encuestas) con el logo y el color de la empresa. */
export function PublicShell({ name, logoUrl, color, children }: { name: string; logoUrl?: string; color?: string; children: ReactNode }) {
  const accent = isColor(color) ? color! : "#5b21b6";
  return (
    <main style={{ ["--pf-accent" as string]: accent }} className="min-h-screen bg-[#f5f6f8] px-4 py-10 sm:py-16">
      <div className="mx-auto max-w-2xl">
        <header className="mb-8 flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- logo configurado por la empresa */}
          {logoUrl ? <img src={logoUrl} alt={name} className="h-10 w-auto max-w-44 object-contain" /> : <span className="text-xl font-bold text-slate-900">{name}</span>}
        </header>
        <section className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200 sm:p-8">{children}</section>
        <p className="mt-6 text-center text-xs text-slate-400">Con la tecnología de Workezt</p>
      </div>
    </main>
  );
}

export const pubInput = "w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-[15px] text-slate-900 outline-none focus:border-[var(--pf-accent)] focus:ring-2 focus:ring-[var(--pf-accent)]/20";
export const pubButton = "inline-flex items-center justify-center rounded-full bg-[var(--pf-accent)] px-6 py-3 text-[15px] font-semibold text-white shadow-sm transition hover:brightness-110";

export function Notice({ tone, children }: { tone: "ok" | "error"; children: ReactNode }) {
  return <div role={tone === "error" ? "alert" : "status"} className={`mb-5 rounded-xl px-4 py-3 text-sm ${tone === "ok" ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{children}</div>;
}
