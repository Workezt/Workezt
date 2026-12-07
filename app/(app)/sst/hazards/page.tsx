import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Stat, td } from "@/components/ui";
import { num } from "@/lib/ui/format";
import { riskOf } from "@/lib/apps/sst/engine";

export const metadata = { title: "Matriz de peligros" };

/** Matriz de identificación de peligros y valoración de riesgos (GTC 45), ordenada del riesgo mayor al menor. */
export default async function Hazards({ searchParams }: PageProps<"/sst/hazards">) {
  const ctx = await requireModule("sst", "sst.read");
  const sp = await searchParams;
  const level = ["I", "II", "III", "IV"].includes(String(sp.level)) ? String(sp.level) : "";
  const recs = await ctx.db.sstRecord.findMany({ where: { formKey: "peligro", status: { not: "void" } }, orderBy: { createdAt: "asc" } });
  const rows = recs.map((r) => ({ r, d: r.data as Record<string, string>, risk: riskOf(r.data as Record<string, unknown>) }))
    .sort((a, b) => (b.risk?.nr ?? -1) - (a.risk?.nr ?? -1));
  const count = (l: string) => rows.filter((x) => x.risk?.level === l).length;
  const shown = level ? rows.filter((x) => x.risk?.level === level) : rows;
  const th = "whitespace-nowrap px-3 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-slate-500";
  return (
    <>
      <PageHeader title="Matriz de peligros" subtitle="Identificación de peligros, evaluación y valoración de riesgos con la metodología GTC 45. Cada fila es un registro del formato «Identificación de peligros»."
        actions={<>
          <Link href="/print/sst/form/peligro" target="_blank" className={btn.secondary}>Formato en blanco</Link>
          {ctx.can("sst.write") && <Link href="/sst/forms/peligro/new" className={btn.primary}>Agregar peligro</Link>}
        </>} />
      <div className="mb-6 grid gap-3 sm:grid-cols-5">
        <Stat label="Peligros identificados" value={num(rows.length)} href="/sst/hazards" />
        <Stat label="Nivel I · No aceptable" value={num(count("I"))} href="/sst/hazards?level=I" />
        <Stat label="Nivel II · Control específico" value={num(count("II"))} href="/sst/hazards?level=II" />
        <Stat label="Nivel III · Mejorable" value={num(count("III"))} href="/sst/hazards?level=III" />
        <Stat label="Nivel IV · Aceptable" value={num(count("IV"))} href="/sst/hazards?level=IV" />
      </div>
      <Card padded={false}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-slate-200">
              {["Proceso / actividad", "Peligro", "Clasificación", "Controles existentes", "ND", "NE", "NP", "NC", "NR", "Nivel", "Expuestos", "Medidas de intervención"].map((h) => <th key={h} className={th}>{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map(({ r, d, risk }) => (
                <tr key={r.id}>
                  <td className={td}><Link href={`/sst/records/${r.id}`} className="font-medium hover:text-[var(--ork-violet)]">{d.process}</Link><p className="text-xs text-slate-500">{[d.zone, d.activity, d.task].filter(Boolean).join(" · ")}</p></td>
                  <td className={td}>{d.hazardDescription}<p className="text-xs text-slate-500">{d.effects}</p></td>
                  <td className={td}>{d.hazardClass}</td>
                  <td className={`${td} text-xs`}>{[["Fuente", d.ctrlSource], ["Medio", d.ctrlMedium], ["Individuo", d.ctrlPerson]].filter(([, v]) => v).map(([k, v]) => <p key={k}><span className="text-slate-400">{k}:</span> {v}</p>)}</td>
                  <td className={`${td} tabular-nums`}>{risk?.nd ?? "—"}</td>
                  <td className={`${td} tabular-nums`}>{risk?.ne ?? "—"}</td>
                  <td className={`${td} tabular-nums`}>{risk ? `${risk.np} ${risk.npLabel}` : "—"}</td>
                  <td className={`${td} tabular-nums`}>{risk?.nc ?? "—"}</td>
                  <td className={`${td} font-semibold tabular-nums`}>{risk?.nr ?? "—"}</td>
                  <td className={td}>{risk ? <Badge tone={risk.tone}>{risk.level} · {risk.acceptability}</Badge> : "—"}</td>
                  <td className={`${td} tabular-nums`}>{d.exposed || "—"}</td>
                  <td className={`${td} text-xs`}>{[["Eliminación", d.mElimination], ["Sustitución", d.mSubstitution], ["Ingeniería", d.mEngineering], ["Administrativos", d.mAdmin], ["EPP", d.mPpe]].filter(([, v]) => v).map(([k, v]) => <p key={k}><span className="text-slate-400">{k}:</span> {v}</p>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {shown.length === 0 && <p className="px-4 py-10 text-center text-sm text-slate-400">Sin peligros registrados todavía.</p>}
        </div>
      </Card>
      <p className="mt-3 text-xs text-slate-400">NP = ND × NE · NR = NP × NC. Nivel I: 600 a 4.000 · II: 150 a 500 · III: 40 a 120 · IV: 20 o menos (GTC 45).</p>
    </>
  );
}
