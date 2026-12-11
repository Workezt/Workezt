import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader } from "@/components/ui";
import { num } from "@/lib/ui/format";
import { coDate as date } from "@/lib/apps/sst/dates";
import { FORMS, QMS_EDITIONS } from "@/lib/apps/quality/catalog";
import { STANDARDS } from "@/lib/apps/quality/systems";
import { NC_CARD, PLAIN, SST_CARD, titleOf, visibleGroups } from "@/lib/apps/quality/guide";
import { LIVE, qualityStandards } from "../_ui/data";

export const metadata = { title: "Formatos" };

/** Referencia corta a la norma para el auditor (la completa está en el formato). */
const shortNorm = (norm: string) => norm.split(" · ")[0].replace(/ \(.*\)$/, "");

/** Formatos del SGC agrupados por la situación en la que se usan, en lenguaje sencillo, con cuántos registros tiene cada uno. */
export default async function QualityForms() {
  const ctx = await requireModule("quality", "quality.read");
  const [groups, openNc] = await Promise.all([
    ctx.db.qualityRecord.groupBy({ by: ["formKey"], where: LIVE, _count: { _all: true }, _max: { date: true } }),
    ctx.db.nonconformity.count({ where: { status: "open" } }),
  ]);
  const stat = new Map(groups.map((g) => [g.formKey, g]));
  const canWrite = ctx.can("quality.write");
  const confidential = ctx.can("quality.confidential");
  const enabled = qualityStandards(ctx);
  const shownGroups = visibleGroups(enabled);
  const others = STANDARDS.filter((x) => !x.always && enabled.includes(x.key));
  const byKey = new Map(FORMS.map((f) => [f.key, f]));
  return (
    <>
      <PageHeader title="Formatos"
        subtitle={<>Busca lo que estás haciendo y dale «Llenar». Cada formato queda guardado con su firma; también puedes imprimirlo en blanco.<br /><span className="text-xs text-slate-400">Cumple {QMS_EDITIONS}{others.map((x) => ` · ${x.short}`).join("")}. <Link href="/quality/normas" className="text-[var(--ork-violet)] hover:underline">Agregar o quitar normas</Link></span></>} />
      <nav className="mb-6 flex flex-wrap gap-2 text-sm">
        {shownGroups.map((g) => <a key={g.key} href={`#${g.key}`} className="rounded-full bg-white px-3 py-1 text-slate-600 ring-1 ring-slate-200 hover:text-[var(--ork-violet)]">{g.label}</a>)}
      </nav>
      <div className="space-y-8">
        {shownGroups.map((g) => (
          <section key={g.key} id={g.key} className="scroll-mt-40">
            <h2 className="mb-1 font-display text-xl font-bold text-[var(--ork-ink)]">{g.label}</h2>
            <p className="mb-3 text-sm text-slate-500">{g.hint}</p>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {g.forms.map((key, i) => {
                const plain = PLAIN[key];
                if (key === NC_CARD) {
                  return (
                    <Card key={key} className="flex flex-col">
                      <Link href="/quality/nc" className="font-semibold leading-snug text-[var(--ork-ink)] hover:text-[var(--ork-violet)]">{plain.title}</Link>
                      <p className="mt-2 text-sm text-slate-600">{plain.what}</p>
                      <p className="mt-2 text-xs text-slate-500"><span className="font-medium text-slate-600">Cuándo:</span> {plain.when}</p>
                      <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
                        {canWrite && <Link href="/quality/new" className={btn.small}>Reportar</Link>}
                        <Link href="/quality/nc" className={btn.small}>Ver ({num(openNc)} abiertos)</Link>
                        <span className="ml-auto text-[11px] text-slate-400">ISO 9001 10.2</span>
                      </div>
                    </Card>
                  );
                }
                if (key === SST_CARD) {
                  return (
                    <Card key={key} className="flex flex-col">
                      <Link href="/sst" className="font-semibold leading-snug text-[var(--ork-ink)] hover:text-[var(--ork-violet)]">{plain.title}</Link>
                      <p className="mt-2 text-sm text-slate-600">{plain.what}</p>
                      <p className="mt-2 text-xs text-slate-500"><span className="font-medium text-slate-600">Cuándo:</span> {plain.when}</p>
                      <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
                        {ctx.hasModule("sst") ? <Link href="/sst" className={btn.small}>Abrir SG-SST</Link> : <span className="text-xs text-slate-500">Activa la app SG-SST para usarlo</span>}
                        <span className="ml-auto text-[11px] text-slate-400">Decreto 1072 · Res. 0312</span>
                      </div>
                    </Card>
                  );
                }
                const f = byKey.get(key);
                if (!f) return null;
                const locked = f.sensitive && !confidential;
                const s = stat.get(f.key);
                const fallback = g.steps && key === "salida-nc";
                return (
                  <Card key={key} className="flex flex-col">
                    <div className="flex items-start gap-2">
                      {g.steps && (fallback
                        ? <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-amber-200">Si algo sale mal</span>
                        : <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--ork-violet)]/10 text-xs font-bold text-[var(--ork-violet)]">{i + 1}</span>)}
                      <Link href={`/quality/forms/${f.key}`} className="font-semibold leading-snug text-[var(--ork-ink)] hover:text-[var(--ork-violet)]">{titleOf(f.key, f.name)}</Link>
                      {f.sensitive && <span className="ml-auto shrink-0"><Badge tone="amber">Reservado</Badge></span>}
                    </div>
                    <p className="mt-2 text-sm text-slate-600">{plain?.what ?? f.description}</p>
                    <p className="mt-2 text-xs text-slate-500"><span className="font-medium text-slate-600">Cuándo:</span> {plain?.when ?? f.frequency}</p>
                    <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
                      {locked ? <span className="text-xs text-slate-500">Solo lo ve quien tiene permiso de información reservada (oficial de cumplimiento).</span> : <>
                      {canWrite && <Link href={`/quality/forms/${f.key}/new`} className={btn.small}>Llenar</Link>}
                      <Link href={`/quality/forms/${f.key}`} className={btn.small}>Ver llenados ({num(s?._count._all ?? 0)})</Link></>}
                      <Link href={`/print/quality/form/${f.key}`} target="_blank" className={btn.small}>Imprimir en blanco</Link>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-slate-400">
                      <span>{s?._max.date ? `Último: ${date(s._max.date)}` : ""}</span>
                      <span title={`${f.name} · ${f.norm}`}>{shortNorm(f.norm)}</span>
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
