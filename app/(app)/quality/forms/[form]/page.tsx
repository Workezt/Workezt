import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Table, td } from "@/components/ui";
import { coDate as date, coDay } from "@/lib/apps/sst/dates";
import { formOf } from "@/lib/apps/quality/catalog";
import { scoreOf } from "@/lib/forms/types";
import { STATUS_LABEL, STATUS_TONE } from "../../_ui/data";

export const metadata = { title: "Registros del SGC" };

export default async function QualityFormRecords({ params, searchParams }: PageProps<"/quality/forms/[form]">) {
  const ctx = await requireModule("quality", "quality.read");
  const { form } = await params;
  const def = formOf(form);
  if (!def) notFound();
  const sp = await searchParams;
  const status = sp.status === "open" || sp.status === "closed" || sp.status === "void" ? sp.status : "";
  const processId = typeof sp.proceso === "string" ? sp.proceso : "";
  const hasProcess = def.fields.some((f) => f.key === "process");
  const [records, processes] = await Promise.all([
    ctx.db.qualityRecord.findMany({
      where: { formKey: def.key, ...(status ? { status } : { status: { not: "void" } }), ...(processId ? { processId } : {}) },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 500,
    }),
    hasProcess ? ctx.db.qualityProcess.findMany({ orderBy: [{ position: "asc" }, { code: "asc" }], select: { id: true, code: true, name: true } }) : [],
  ]);
  const pname = new Map(processes.map((p) => [p.id, `${p.code} · ${p.name}`]));
  const score = def.scores?.[0];
  const today = coDay();
  const tabs = def.closable ? [["", "Vigentes"], ["open", "Abiertos"], ["closed", "Cerrados"], ["void", "Anulados"]] : [["", "Vigentes"], ["void", "Anulados"]];
  const qs = (o: Record<string, string>) => { const q = new URLSearchParams(Object.entries({ status, proceso: processId, ...o }).filter(([, v]) => v)); return q.size ? `?${q}` : ""; };
  return (
    <>
      <PageHeader
        title={def.name}
        crumbs={[{ label: "Formatos", href: "/quality/forms" }, { label: def.name }]}
        subtitle={<>{def.description}<br /><span className="text-xs text-slate-400">{def.norm} · {def.frequency}</span></>}
        actions={<>
          <Link href={`/print/quality/form/${def.key}`} target="_blank" className={btn.secondary}>Formato en blanco</Link>
          {ctx.can("quality.write") && <Link href={`/quality/forms/${def.key}/new`} className={btn.primary}>Diligenciar</Link>}
        </>}
      />
      <div className="mb-3 flex flex-wrap gap-2 text-sm">
        {tabs.map(([v, l]) => (
          <Link key={v} href={`/quality/forms/${def.key}${qs({ status: v })}`} className={`rounded-full px-3 py-1 ${status === v ? "bg-[var(--ork-ink)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{l}</Link>
        ))}
        {hasProcess && processes.length > 0 && (
          <span className="ml-auto flex flex-wrap gap-1.5">
            <Link href={`/quality/forms/${def.key}${qs({ proceso: "" })}`} className={`rounded-full px-3 py-1 ${!processId ? "bg-[var(--ork-violet)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>Todos los procesos</Link>
            {processes.map((p) => (
              <Link key={p.id} href={`/quality/forms/${def.key}${qs({ proceso: p.id })}`} title={p.name} className={`rounded-full px-3 py-1 ${processId === p.id ? "bg-[var(--ork-violet)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{p.code}</Link>
            ))}
          </span>
        )}
      </div>
      <Card padded={false}>
        <Table head={["Código", "Registro", ...(hasProcess ? ["Proceso"] : []), "Fecha", ...(def.dueField ? ["Vence"] : []), ...(score ? [score.label] : []), "Firmas", "Estado"]} empty={records.length === 0}>
          {records.map((r) => {
            const sigs = (r.signatures as unknown[]).length;
            const sc = score ? scoreOf(score, r.data as Record<string, unknown>) : null;
            return (
              <tr key={r.id}>
                <td className={`${td} font-mono text-xs`}>{r.code}</td>
                <td className={td}><Link href={`/quality/records/${r.id}`} className="font-medium hover:text-[var(--ork-violet)]">{r.title}</Link></td>
                {hasProcess && <td className={td}>{r.processId ? pname.get(r.processId) ?? "—" : "—"}</td>}
                <td className={td}>{date(r.date)}</td>
                {def.dueField && <td className={td}>{r.dueDate ? <Badge tone={r.status === "open" && coDay(r.dueDate) < today ? "rose" : "slate"}>{date(r.dueDate)}</Badge> : "—"}</td>}
                {score && <td className={td}>{sc ? <Badge tone={sc.band?.tone ?? "slate"}>{sc.value}{sc.band ? ` · ${sc.band.label}` : ""}</Badge> : "—"}</td>}
                <td className={td}>{def.signatures?.length ? `${sigs} de ${def.signatures.length}` : "—"}</td>
                <td className={td}><Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status] ?? r.status}</Badge></td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </>
  );
}
