import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, SEVERITY_LABEL, SEVERITY_TONE, Stat, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { NC_PHASE_LABEL, NC_PHASE_TONE, qualityIndicators } from "@/lib/apps/quality";

export const metadata = { title: "No conformidades" };

const FILTERS = [
  { key: "", label: "Todas" }, { key: "abiertas", label: "Abiertas" }, { key: "vencidas", label: "Con acciones vencidas" },
  { key: "verificar", label: "Por verificar" }, { key: "cerradas", label: "Cerradas" },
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
      <PageHeader title="No conformidades" subtitle={`${k.open} abiertas de ${k.total} registradas`}
        actions={ctx.can("quality.write") && <Link href="/quality/new" className={btn.primary}>Registrar no conformidad</Link>} />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Abiertas" value={k.open} hint={`${k.severeOpen} de severidad alta o crítica`} href="/quality/nc?estado=abiertas" />
        <Stat label="Sin acciones" value={k.noActions} hint="Abiertas sin acción correctiva" />
        <Stat label="Acciones vencidas" value={k.overdueActions} hint="Pendientes con fecha límite pasada" href="/quality/nc?estado=vencidas" />
        <Stat label="Por verificar eficacia" value={k.toVerify} hint="Acciones hechas, falta cerrar" href="/quality/nc?estado=verificar" />
        <Stat label="Cerradas" value={k.closed} hint={k.total ? `${Math.round((k.closed / k.total) * 100)} % del total` : undefined} href="/quality/nc?estado=cerradas" />
      </div>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <Link key={f.key} href={f.key ? `/quality/nc?estado=${f.key}` : "/quality/nc"} className={`${btn.small} ${filter === f.key ? "border-[var(--ork-violet)] text-[var(--ork-violet)]" : ""}`}>{f.label}</Link>
        ))}
      </div>
      <Card padded={false}>
        <Table head={["Código", "Descripción", "Origen", "Proceso", "Severidad", "Estado", "Fecha"]} empty={rows.length === 0}>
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
