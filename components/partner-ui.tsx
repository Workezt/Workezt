import Link from "@/components/plink";
import type { ReactNode } from "react";

/** Piezas compartidas de las apps Clientes y Proveedores: indicador, chips de vista y fecha relativa. */
export function Kpi({ label, value, hint, tone = "", href }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "" | "good" | "warn" | "bad"; href?: string }) {
  const color = tone === "bad" ? "text-rose-700" : tone === "warn" ? "text-amber-700" : tone === "good" ? "text-emerald-700" : "";
  const body = (
    <>
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-stone-500">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${color}`}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-stone-500">{hint}</p>}
    </>
  );
  const cls = "block rounded-2xl border border-[var(--ork-rule)] bg-white p-4";
  return href ? <Link href={href} className={`${cls} transition hover:border-[var(--ork-violet)]`}>{body}</Link> : <div className={cls}>{body}</div>;
}

export function ViewChips({ views, current, href, label }: { views: [string, string, number?][]; current: string; href: (view: string) => string; label: string }) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2">
      {views.map(([key, text, count]) => {
        const on = key === current;
        return (
          <Link key={key || "all"} href={href(key)} aria-current={on ? "page" : undefined}
            className={`rounded-full border px-3.5 py-1.5 text-sm transition ${on ? "border-transparent bg-[var(--brand)] font-medium text-white" : "border-stone-300 bg-white text-stone-700 hover:border-[var(--ork-violet)]"}`}>
            {text}{count !== undefined && <span className={`ml-1.5 tabular-nums ${on ? "text-white/80" : "text-stone-400"}`}>{count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

/** «hoy», «hace 12 días», «hace 3 meses». */
export function since(d: Date | null | undefined) {
  if (!d) return "—";
  const days = Math.floor((Date.now() - new Date(d).getTime()) / 864e5);
  if (days < 1) return "hoy";
  if (days === 1) return "ayer";
  if (days < 60) return `hace ${days} días`;
  if (days < 730) return `hace ${Math.round(days / 30)} meses`;
  return `hace ${Math.round(days / 365)} años`;
}

export function Pager({ page, pages, href }: { page: number; pages: number; href: (p: number) => string }) {
  if (pages <= 1) return null;
  const b = "rounded-full border border-stone-300 bg-white px-3 py-1.5 text-sm hover:border-[var(--ork-violet)]";
  return (
    <nav aria-label="Páginas" className="mt-4 flex items-center justify-center gap-2 text-sm">
      {page > 1 && <Link href={href(page - 1)} className={b}>← Anterior</Link>}
      <span className="text-stone-500">Página {page} de {pages}</span>
      {page < pages && <Link href={href(page + 1)} className={b}>Siguiente →</Link>}
    </nav>
  );
}
