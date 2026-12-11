import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader } from "@/components/ui";
import { num } from "@/lib/ui/format";
import { coDate as date } from "@/lib/apps/sst/dates";
import { CHAPTERS, FORMS } from "@/lib/apps/quality/catalog";
import { LIVE } from "../_ui/data";

export const metadata = { title: "Formatos del SGC" };

/** Catálogo de formatos del SGC agrupados por capítulo de la NTC-ISO 9001:2015, con cuántos registros tiene cada uno. */
export default async function QualityForms() {
  const ctx = await requireModule("quality", "quality.read");
  const groups = await ctx.db.qualityRecord.groupBy({ by: ["formKey"], where: LIVE, _count: { _all: true }, _max: { date: true } });
  const stat = new Map(groups.map((g) => [g.formKey, g]));
  const canWrite = ctx.can("quality.write");
  return (
    <>
      <PageHeader title="Formatos del SGC"
        subtitle="Organizados por capítulo de la NTC-ISO 9001:2015. Diligéncialos en la app con firma digital o imprímelos en blanco. Cada formato indica el numeral o la norma que atiende y cada cuánto se diligencia." />
      <nav className="mb-6 flex flex-wrap gap-2 text-sm">
        {CHAPTERS.map((c) => <a key={c.key} href={`#${c.key}`} className="rounded-full bg-white px-3 py-1 text-slate-600 ring-1 ring-slate-200 hover:text-[var(--ork-violet)]">{c.clause} · {c.label}</a>)}
      </nav>
      <div className="space-y-8">
        {CHAPTERS.map((c) => (
          <section key={c.key} id={c.key} className="scroll-mt-20">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-400">{c.phva} · Numeral {c.clause}</p>
            <h2 className="mb-1 font-display text-xl font-bold text-[var(--ork-ink)]">{c.label}</h2>
            <p className="mb-3 text-sm text-slate-500">{c.hint}</p>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {FORMS.filter((f) => f.phase === c.key).map((f) => {
                const s = stat.get(f.key);
                return (
                  <Card key={f.key} className="flex flex-col">
                    <div className="flex items-start justify-between gap-2">
                      <Link href={`/quality/forms/${f.key}`} className="font-semibold leading-snug text-[var(--ork-ink)] hover:text-[var(--ork-violet)]">{f.name}</Link>
                      <span className="shrink-0 font-mono text-[11px] text-slate-400">{f.prefix}</span>
                    </div>
                    <p className="mt-2 text-sm text-slate-600">{f.description}</p>
                    <p className="mt-2 text-xs text-slate-400">{f.norm} · {f.frequency}</p>
                    <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
                      {canWrite && <Link href={`/quality/forms/${f.key}/new`} className={btn.small}>Diligenciar</Link>}
                      <Link href={`/quality/forms/${f.key}`} className={btn.small}>Registros ({num(s?._count._all ?? 0)})</Link>
                      <Link href={`/print/quality/form/${f.key}`} target="_blank" className={btn.small}>Formato en blanco</Link>
                      {s?._max.date && <span className="text-xs text-slate-400">Último: {date(s._max.date)}</span>}
                    </div>
                  </Card>
                );
              })}
              {c.key === "mejora" && (
                <Card className="flex flex-col">
                  <div className="flex items-start justify-between gap-2">
                    <Link href="/quality/nc" className="font-semibold leading-snug text-[var(--ork-ink)] hover:text-[var(--ork-violet)]">No conformidad y acción correctiva</Link>
                    <span className="shrink-0 font-mono text-[11px] text-slate-400">NC</span>
                  </div>
                  <p className="mt-2 text-sm text-slate-600">Hallazgos de auditorías, quejas, salidas no conformes o indicadores: corrección, acciones con responsable y fecha, y verificación de eficacia antes del cierre.</p>
                  <p className="mt-2 text-xs text-slate-400">ISO 9001:2015 10.2 · Cuando se detecte</p>
                  <div className="mt-auto flex flex-wrap gap-2 pt-3">
                    {canWrite && <Link href="/quality/new" className={btn.small}>Registrar</Link>}
                    <Link href="/quality/nc" className={btn.small}>Ver no conformidades</Link>
                  </div>
                </Card>
              )}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
