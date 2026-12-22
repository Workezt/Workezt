import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { money, num } from "@/lib/ui/format";
import { buildExogena, recordAttrs, MINOR_1001_UVT, MINOR_BALANCE_UVT } from "@/lib/apps/tax/exogena/build";
import { FORMAT_CODES, FORMATS, versionFor } from "@/lib/apps/tax/exogena/formats";
import { MAX_RECORDS } from "@/lib/apps/tax/exogena/xml";
import { filingOf } from "@/lib/apps/tax/forms/common";
import { DraftBanner, Filing } from "../forms/_ui/draft-view";

export const metadata = { title: "Información exógena" };

export default async function Exogena({ searchParams }: PageProps<"/tax/exogena">) {
  const ctx = await requireModule("tax", "tax.read");
  const sp = await searchParams;
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : new Date().getFullYear() - 1;
  // El 2276 lleva salarios: solo con permiso de nómina
  const codes = FORMAT_CODES.filter((c) => c !== "2276" || ctx.can("hr.payroll.read"));
  const f = codes.includes(String(sp.f)) ? String(sp.f) : "1001";
  const e = await buildExogena(ctx, year);
  const def = FORMATS[f];
  const rows = e.formats[f];
  const v = versionFor(f, year);
  const ob = e.obligated;
  const deadline = await filingOf(ctx, "EXOGENA", String(year));
  const parts = Math.max(1, Math.ceil(rows.length / MAX_RECORDS));
  const gaps = e.gaps.filter((g) => g.formats.some((x) => codes.includes(x)));
  return (
    <>
      <PageHeader title={`Información exógena · año gravable ${year}`} subtitle="Medios magnéticos (Resolución DIAN 000162 de 2023, compilada en la 000227 de 2025)" crumbs={[{ label: "Impuestos", href: "/tax" }, { label: "Formularios", href: "/tax/forms" }, { label: "Exógena" }]}
        actions={<><Link href={`/tax/exogena?year=${year - 1}&f=${f}`} className={btn.secondary}>← {year - 1}</Link><Link href={`/tax/exogena?year=${year + 1}&f=${f}`} className={btn.secondary}>{year + 1} →</Link></>} />
      <DraftBanner />
      {year !== 2025 && <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Las versiones y columnas se verificaron para el año gravable 2025. Para {year} revisa la resolución vigente (para 2026 cambian el 1001 a la v11 y el 1005 a la v9; el 2276 pasa a v5 en 2027).</p>}

      <Card title="¿La empresa está obligada a reportar?" className="mb-6">
        <div className="grid gap-3 sm:grid-cols-4">
          <Stat label={`Ingresos brutos ${year}`} value={money(ob.gross)} hint={`Tope ${num(ob.threshold)} UVT = ${money(ob.limit)}`} />
          <Stat label={`Ingresos brutos ${year - 1}`} value={money(ob.grossPrev)} hint={`Tope ${money(ob.limitPrev)}`} />
          <Stat label="Agente de retención o autorretenedor" value={ob.agent ? "Sí" : "No"} />
          <Stat label="Conclusión" value={ob.likely ? <Badge tone="amber">Probablemente obligada</Badge> : <Badge>Revisa otros criterios</Badge>} />
        </div>
        <ul className="mt-3 list-disc pl-5 text-sm text-slate-600">{ob.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        <p className="mt-2 text-xs text-slate-400">Art. 1 de la Res. 162 de 2023: personas jurídicas con ingresos brutos de más de 2.400 UVT en el año o el anterior; personas naturales con más de 11.800 UVT; agentes de retención y autorretenedores, entre otros. Los ingresos se toman de facturas, punto de venta e ingresos de Finanzas (incluye ganancias ocasionales si están registradas).</p>
      </Card>

      {gaps.length > 0 && (
        <Card title={`Terceros con datos incompletos (${gaps.length})`} className="mb-6" padded={false}>
          <Table head={["Tercero", "Documento", "Falta", "Formatos", ""]}>
            {gaps.slice(0, 100).map((g) => (
              <tr key={g.third.key}><td className={td}>{g.third.name || "Sin nombre"}</td><td className={td}>{g.third.idType} {g.third.id || "—"}</td><td className={td}>{g.missing.join(", ")}</td><td className={td}>{g.formats.join(", ")}</td><td className={td}>{g.third.href && <Link href={g.third.href} className="text-xs text-sky-700 underline">Corregir</Link>}</td></tr>
            ))}
          </Table>
          {gaps.length > 100 && <p className="px-5 py-2 text-xs text-slate-400">Y {gaps.length - 100} más.</p>}
          <p className="px-5 py-2 text-xs text-slate-400">Los nombres de personas naturales se separan en apellidos y nombres a partir del nombre completo: revísalos en el archivo.</p>
        </Card>
      )}
      {e.warnings.length > 0 && <ul className="mb-4 list-disc rounded-xl border border-slate-200 bg-white px-8 py-3 text-sm text-slate-700">{e.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}

      <div className="mb-4 flex flex-wrap gap-1">{codes.map((c) => <Link key={c} href={`/tax/exogena?year=${year}&f=${c}`} className={c === f ? btn.primary : btn.small}>{c} <span className="opacity-60">({e.formats[c].length})</span></Link>)}</div>
      <Card title={`Formato ${f} v${v.version} · ${def.title}`} padded={false}
        actions={<span className="flex flex-wrap gap-1">
          <a href={`/tax/exogena/download?year=${year}&format=${f}&type=csv`} className={btn.small}>CSV</a>
          {Array.from({ length: parts }, (_, i) => <a key={i} href={`/tax/exogena/download?year=${year}&format=${f}&type=xml&part=${i + 1}&consecutive=${i + 1}`} className={btn.small}>XML{parts > 1 ? ` parte ${i + 1}` : ""}</a>)}
        </span>}>
        <p className="px-5 pt-3 text-xs text-slate-500">
          {def.note ? `${def.note} ` : ""}
          {f === "1001" && `Cuantías menores: terceros con pagos de menos de ${MINOR_1001_UVT} UVT (${money(MINOR_1001_UVT * e.uvt)}) en el año y sin retención, agrupados en el NIT 222222222. `}
          {(f === "1008" || f === "1009") && `Saldos de menos de ${MINOR_BALANCE_UVT} UVT (${money(MINOR_BALANCE_UVT * e.uvt)}) agrupados en el NIT 222222222. `}
          {(f === "1006" || f === "1007") && "Ventas a consumidores sin identificar (punto de venta y consumidor final 222222222222) agrupadas en el NIT 222222222, tipo 43. "}
          El XML sigue el anexo técnico (raíz «mas», encabezado «Cab», elemento «{def.element}»); el número de envío es el consecutivo de la empresa para el formato: cámbialo en el nombre y en NumEnvio si ya enviaste otros.
        </p>
        <Table head={[...(def.fields[0].attr === "cpt" ? ["Concepto"] : []), "Tercero", "Documento", ...def.money.map((a) => def.fields.find((x) => x.attr === a)!.label)]} empty={rows.length === 0}>
          {rows.slice(0, 200).map((r, i) => {
            const a = recordAttrs(f, r);
            return (
              <tr key={i}>
                {def.fields[0].attr === "cpt" && <td className={td} title={def.concepts?.[r.cpt]}>{r.cpt}</td>}
                <td className={td}>{r.third.name}{r.third.kind === "minor" && <Badge>Cuantías menores</Badge>}</td>
                <td className={td}>{r.third.idType} {r.third.id || <span className="text-rose-600">sin documento</span>}{r.third.dv ? `-${r.third.dv}` : ""}</td>
                {def.money.map((m) => <td key={m} className={`${td} text-right tabular-nums`}>{money(Number(a[m]))}</td>)}
              </tr>
            );
          })}
        </Table>
        {rows.length > 200 && <p className="px-5 py-3 text-xs text-slate-400">Se muestran 200 de {num(rows.length)} registros; el CSV y el XML traen todos.</p>}
      </Card>
      <Card title="Presentación" className="mt-6">
        <Filing d={{ form: "EXO", title: "Información exógena", period: String(year), periodLabel: `Año gravable ${year}`, obligation: "EXOGENA", boxes: [], warnings: [], sources: [], payable: 0 }} deadline={deadline} canWrite={ctx.can("tax.write")} />
        <p className="mt-3 text-xs text-slate-400">Fuentes: Resolución DIAN 000162 de 2023 (https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0162_2023.htm) y especificaciones técnicas de la Res. 000227 de 2025, anexos T3.18 a T3.45 (Diario Oficial 53.254).</p>
      </Card>
    </>
  );
}
