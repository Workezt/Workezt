import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader } from "@/components/ui";
import { num } from "@/lib/ui/format";
import { coDate as date } from "@/lib/apps/sst/dates";
import { FORMS, PHASES } from "@/lib/apps/sst/catalog";

export const metadata = { title: "Formatos SG-SST" };

/** Catálogo de formatos del SG-SST agrupados por el ciclo PHVA, con cuántos registros tiene cada uno. */
export default async function SstForms() {
  const ctx = await requireModule("sst", "sst.read");
  const groups = await ctx.db.sstRecord.groupBy({ by: ["formKey"], where: { status: { not: "void" } }, _count: { _all: true }, _max: { date: true } });
  const confidential = ctx.can("sst.confidential");
  const stat = new Map(groups.map((g) => [g.formKey, g]));
  return (
    <>
      <PageHeader title="Formatos del SG-SST" subtitle="Diligéncialos en la app con firma digital o imprímelos en blanco para llenarlos en papel. Cada formato indica la norma que lo exige y cada cuánto se diligencia." />
      <div className="space-y-6">
        {PHASES.map((ph) => (
          <section key={ph.key}>
            <h2 className="mb-1 font-display text-xl font-bold text-[var(--ork-ink)]">{ph.label}</h2>
            <p className="mb-3 text-sm text-slate-500">{ph.hint}</p>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {FORMS.filter((f) => f.phase === ph.key).map((f) => {
                const s = stat.get(f.key);
                return (
                  <Card key={f.key} className="flex flex-col">
                    <div className="flex items-start justify-between gap-2">
                      {f.sensitive && !confidential ? <span className="font-semibold leading-snug text-[var(--ork-ink)]">{f.name}</span> : <Link href={`/sst/forms/${f.key}`} className="font-semibold leading-snug text-[var(--ork-ink)] hover:text-[var(--ork-violet)]">{f.name}</Link>}
                      <span className="shrink-0 font-mono text-[11px] text-slate-400">{f.prefix}</span>
                    </div>
                    <p className="mt-2 text-sm text-slate-600">{f.description}</p>
                    <p className="mt-2 text-xs text-slate-400">{f.norm} · {f.frequency}</p>
                    {(f.sensitive || f.retain20) && <div className="mt-2 flex gap-1.5">{f.sensitive && <Badge tone="amber">Confidencial</Badge>}{f.retain20 && <Badge tone="violet">Conservar 20 años</Badge>}</div>}
                    <div className="mt-3 flex flex-wrap items-center gap-2 pt-1">
                      {f.sensitive && !confidential ? <span className="text-xs text-slate-400">Requiere permiso de información confidencial</span> : <>
                        {ctx.can("sst.write") && <Link href={`/sst/forms/${f.key}/new`} className={btn.small}>Diligenciar</Link>}
                        <Link href={`/sst/forms/${f.key}`} className={btn.small}>Registros ({num(s?._count._all ?? 0)})</Link>
                      </>}
                      <Link href={`/print/sst/form/${f.key}`} target="_blank" className={btn.small}>Formato en blanco</Link>
                      {s?._max.date && <span className="text-xs text-slate-400">Último: {date(s._max.date)}</span>}
                    </div>
                  </Card>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
