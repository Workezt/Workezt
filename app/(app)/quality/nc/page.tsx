import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, SEVERITY_LABEL, SEVERITY_TONE, Stat, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { NC_PHASE_LABEL, NC_PHASE_TONE, qualityIndicators } from "@/lib/apps/quality";

export const metadata = { title: "Problemas" };

const FILTERS = [
  { key: "", label: "Todos" }, { key: "abiertas", label: "Abiertos" }, { key: "vencidas", label: "Con tareas atrasadas" },
  { key: "verificar", label: "Listos para cerrar" }, { key: "cerradas", label: "Cerrados" },
];

export default async function Quality({ searchParams }: PageProps<"/quality/nc">) {
  const ctx = await requireModule("quality", "quality.read");
  const { estado } = await searchParams;
  const filter = typeof estado === "string" ? estado : "";
  const [ncs, k, processes] = await Promise.all([
    ctx.db.nonconformity.findMany({ include: { supplier: { select: { name: true } } }, orderBy: { createdAt: "desc" } }),
    qualityIndicators(ctx),
    ctx.db.qualityProcess.findMany({ select: { id: true, code: true, name: true } }),
  ]);
  const proc = new Map(processes.map((p) => [p.id, p]));
  const rows = ncs.filter((n) => {
    const phase = k.phases.get(n.id);
    if (filter === "abiertas") return n.status !== "closed";
    if (filter === "cerradas") return n.status === "closed";
    if (filter === "verificar") return phase === "to_verify";
    if (filter === "vencidas") return (k.overdueByNc.get(n.id) ?? 0) > 0;
    return true;
  });
  return (
    <>
      <PageHeader title="Problemas" subtitle={`${k.open} ${k.open === 1 ? "abierto" : "abiertos"} de ${k.total}. Un problema se cierra cuando se arregló la causa y se comprobó que no se repite. En la norma se llaman «no conformidades».`}
        actions={ctx.can("quality.write") && <Link href="/quality/new" className={btn.primary}>Reportar un problema</Link>} />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Abiertos" value={k.open} hint={`${k.severeOpen} graves`} href="/quality/nc?estado=abiertas" />
        <Stat label="Sin plan" value={k.noActions} hint="Abiertos sin nada planeado para arreglarlos" />
        <Stat label="Tareas atrasadas" value={k.overdueActions} hint="Con la fecha pasada" href="/quality/nc?estado=vencidas" />
        <Stat label="Listos para cerrar" value={k.toVerify} hint="Todo hecho: falta comprobar que funcionó" href="/quality/nc?estado=verificar" />
        <Stat label="Cerrados" value={k.closed} hint={k.total ? `${Math.round((k.closed / k.total) * 100)} % del total` : undefined} href="/quality/nc?estado=cerradas" />
      </div>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <Link key={f.key} href={f.key ? `/quality/nc?estado=${f.key}` : "/quality/nc"} className={`${btn.small} ${filter === f.key ? "border-[var(--ork-violet)] text-[var(--ork-violet)]" : ""}`}>{f.label}</Link>
        ))}
      </div>
      <Card padded={false}>
        <Table head={["Código", "Qué pasó", "Cómo se detectó", "Proceso", "Gravedad", "Estado", "Fecha"]} empty={rows.length === 0}>
          {rows.map((n) => {
            const phase = k.phases.get(n.id) ?? "no_actions";
            const overdue = k.overdueByNc.get(n.id) ?? 0;
            return (
              <tr key={n.id} className="hover:bg-slate-50">
                <td className={`${td} font-mono text-xs`}><Link href={`/quality/${n.id}`} className="hover:underline">{n.code}</Link></td>
                <td className={td}>
                  <Link href={`/quality/${n.id}`} className="font-medium hover:underline">{n.title}</Link>
                  <p className="text-xs text-slate-500">{n.kind === "IMPROVEMENT" ? "Mejora" : "Correctiva"}{n.supplier ? ` · ${n.supplier.name}` : ""}</p>
                </td>
                <td className={`${td} text-xs`}>{n.origin ?? "—"}{n.sourceRef && <span className="block font-mono text-slate-400">{n.sourceRef}</span>}</td>
                <td className={td}>{n.processId && proc.get(n.processId) ? <span title={proc.get(n.processId)!.name}>{proc.get(n.processId)!.code}</span> : "—"}</td>
                <td className={td}><Badge tone={SEVERITY_TONE[n.severity]}>{SEVERITY_LABEL[n.severity] ?? n.severity}</Badge></td>
                <td className={td}>
                  <Badge tone={NC_PHASE_TONE[phase]}>{NC_PHASE_LABEL[phase]}</Badge>
                  {overdue > 0 && <span className="ml-1"><Badge tone="rose">{overdue} vencida{overdue === 1 ? "" : "s"}</Badge></span>}
                </td>
                <td className={td}>{date(n.createdAt)}</td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </>
  );
}
