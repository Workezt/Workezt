import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, Card, PageHeader, Table, td } from "@/components/ui";
import { num } from "@/lib/ui/format";
import { coDate as date } from "@/lib/apps/sst/dates";
import { CHAPTERS, FORM_BY_KEY, FORMS, formEnabled } from "@/lib/apps/quality/catalog";
import { hiddenQualityForms, qualityStandards, STATUS_LABEL, STATUS_TONE } from "../_ui/data";

export const metadata = { title: "Historial" };

/**
 * Listado maestro de registros (ISO 9001 7.5.3): qué formato lo genera, dónde y cuánto tiempo se conserva,
 * y los registros diligenciados, filtrables por proceso y formato.
 */
export default async function QualityRegistry({ searchParams }: PageProps<"/quality/registros">) {
  const ctx = await requireModule("quality", "quality.read");
  const sp = await searchParams;
  const processId = typeof sp.proceso === "string" ? sp.proceso : "";
  const formKey = typeof sp.formato === "string" && FORM_BY_KEY.has(sp.formato) ? sp.formato : "";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 80) : "";
  const filtered = !!(processId || formKey || q);
  const enabled = qualityStandards(ctx);
  const hidden = hiddenQualityForms(ctx);
  const [processes, groups, records] = await Promise.all([
    ctx.db.qualityProcess.findMany({ orderBy: [{ position: "asc" }, { code: "asc" }], select: { id: true, code: true, name: true } }),
    ctx.db.qualityRecord.groupBy({ by: ["formKey"], where: { status: { not: "void" } }, _count: { _all: true }, _max: { date: true } }),
    filtered ? ctx.db.qualityRecord.findMany({
      where: {
        ...(processId ? { processId } : {}), formKey: formKey ? (hidden.includes(formKey) ? "__reservado__" : formKey) : { notIn: hidden },
        ...(q ? { OR: [{ code: { contains: q, mode: "insensitive" } }, { title: { contains: q, mode: "insensitive" } }] } : {}),
      },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 300,
    }) : [],
  ]);
  const stat = new Map(groups.map((g) => [g.formKey, g]));
  /** Formatos de las normas activas y los que ya tienen registros (aunque luego se quite la norma). */
  const shown = FORMS.filter((f) => formEnabled(f.key, enabled) || stat.has(f.key));
  const pname = new Map(processes.map((p) => [p.id, `${p.code} · ${p.name}`]));
  const sel = "rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm";
  return (
    <>
      <PageHeader title="Historial" subtitle="Todo lo que se ha llenado, con su código y fecha. Abajo está cuánto tiempo se guarda cada formato." />

      <form className="mb-4 flex flex-wrap items-center gap-2" action="/quality/registros">
        <input name="q" defaultValue={q} placeholder="Buscar por código o título" className={`${sel} min-w-60`} />
        <select name="proceso" defaultValue={processId} className={sel}>
          <option value="">Todos los procesos</option>
          {processes.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
        </select>
        <select name="formato" defaultValue={formKey} className={sel}>
          <option value="">Todos los formatos</option>
          {shown.map((f) => <option key={f.key} value={f.key}>{f.prefix} · {f.name}</option>)}
        </select>
        <button className="rounded-lg bg-[var(--ork-ink)] px-3 py-1.5 text-sm text-white">Buscar</button>
        {filtered && <Link href="/quality/registros" className="text-sm text-slate-500 hover:underline">Limpiar</Link>}
      </form>

      {filtered ? (
        <Card padded={false} title={`${num(records.length)} registro${records.length === 1 ? "" : "s"}${records.length === 300 ? " (primeros 300)" : ""}`}>
          <Table head={["Código", "Qué", "Formato", "Proceso", "Fecha", "Estado"]} empty={records.length === 0}>
            {records.map((r) => (
              <tr key={r.id}>
                <td className={`${td} font-mono text-xs`}>{r.code}</td>
                <td className={td}><Link href={`/quality/records/${r.id}`} className="font-medium hover:text-[var(--ork-violet)]">{r.title}</Link></td>
                <td className={td}>{FORM_BY_KEY.get(r.formKey)?.name ?? r.formKey}</td>
                <td className={td}>{r.processId ? pname.get(r.processId) ?? "—" : "—"}</td>
                <td className={td}>{date(r.date)}</td>
                <td className={td}><Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status] ?? r.status}</Badge></td>
              </tr>
            ))}
          </Table>
        </Card>
      ) : (
        <Card padded={false}>
          <Table head={["Prefijo", "Formato", "Norma", "Cuánto se guarda", "Llenados", "Último"]} right={[4]}>
            {CHAPTERS.flatMap((c) => [
              <tr key={c.key} className="bg-slate-50"><td colSpan={6} className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{c.clause} · {c.label}</td></tr>,
              ...shown.filter((f) => f.phase === c.key).map((f) => {
                const s = stat.get(f.key);
                return (
                  <tr key={f.key}>
                    <td className={`${td} font-mono text-xs`}>{f.prefix}</td>
                    <td className={td}><Link href={`/quality/forms/${f.key}`} className="font-medium hover:text-[var(--ork-violet)]">{f.name}</Link></td>
                    <td className={`${td} text-xs text-slate-500`}>{f.norm}</td>
                    <td className={`${td} text-xs text-slate-500`}>{f.retention ?? "—"}</td>
                    <td className={`${td} text-right`}><Link href={`/quality/registros?formato=${f.key}`} className="hover:underline">{num(s?._count._all ?? 0)}</Link></td>
                    <td className={td}>{s?._max.date ? date(s._max.date) : "—"}</td>
                  </tr>
                );
              }),
            ])}
          </Table>
        </Card>
      )}
    </>
  );
}
