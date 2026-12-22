import { notFound, redirect } from "next/navigation";
import { canSee } from "../../_ui/data";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Table, td } from "@/components/ui";
import { coDate as date, coDay } from "@/lib/apps/sst/dates";
import { formOf } from "@/lib/apps/sst/catalog";
import { investigationState, riskOf } from "@/lib/apps/sst/engine";

export const metadata = { title: "Registros SG-SST" };

export default async function FormRecords({ params, searchParams }: PageProps<"/sst/forms/[form]">) {
  const ctx = await requireModule("sst", "sst.read");
  const { form } = await params;
  const def = formOf(form);
  if (!def) notFound();
  if (!canSee(ctx, def.key)) redirect("/forbidden?p=sst.confidential");
  const sp = await searchParams;
  const status = sp.status === "open" || sp.status === "closed" || sp.status === "void" ? sp.status : "";
  const records = await ctx.db.sstRecord.findMany({ where: { formKey: def.key, ...(status ? { status } : { status: { not: "void" } }) }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 500 });
  const today = coDay();
  // Reporte de accidente: estado de la investigación (solo una investigación cerrada lo da por investigado)
  const invs = def.key === "accidente" ? await ctx.db.sstRecord.findMany({ where: { formKey: "investigacion", status: { not: "void" } }, select: { id: true, code: true, formKey: true, date: true, status: true, data: true, employeeId: true, title: true, updatedAt: true } }) : null;
  return (
    <>
      <PageHeader
        title={def.name}
        crumbs={[{ label: "Formatos", href: "/sst/forms" }, { label: def.name }]}
        subtitle={<>{def.description}<br /><span className="text-xs text-slate-400">{def.norm} · {def.frequency}</span></>}
        actions={<>
          <Link href={`/print/sst/form/${def.key}`} target="_blank" className={btn.secondary}>Formato en blanco</Link>
          {ctx.can("sst.write") && <Link href={`/sst/forms/${def.key}/new`} className={btn.primary}>Diligenciar</Link>}
        </>}
      />
      {(
        <div className="mb-3 flex gap-2 text-sm">
          {(def.closable ? [["", "Vigentes"], ["open", "Abiertos"], ["closed", "Cerrados"], ["void", "Anulados"]] : [["", "Vigentes"], ["void", "Anulados"]]).map(([v, l]) => (
            <Link key={v} href={`/sst/forms/${def.key}${v ? `?status=${v}` : ""}`} className={`rounded-full px-3 py-1 ${status === v ? "bg-[var(--ork-ink)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{l}</Link>
          ))}
        </div>
      )}
      <Card padded={false}>
        <Table head={["Código", "Registro", "Fecha", ...(def.dueField ? ["Vence"] : []), ...(def.key === "peligro" ? ["Riesgo"] : []), ...(invs ? ["Investigación"] : []), "Firmas", "Estado"]} empty={records.length === 0}>
          {records.map((r) => {
            const risk = def.key === "peligro" ? riskOf(r.data as Record<string, unknown>) : null;
            const sigs = (r.signatures as unknown[]).length;
            return (
              <tr key={r.id}>
                <td className={`${td} font-mono text-xs`}>{r.code}</td>
                <td className={td}><Link href={`/sst/records/${r.id}`} className="font-medium hover:text-[var(--ork-violet)]">{r.title}</Link></td>
                <td className={td}>{date(r.date)}</td>
                {def.dueField && <td className={td}>{r.dueDate ? <Badge tone={r.status === "open" && coDay(r.dueDate) < today ? "rose" : "slate"}>{date(r.dueDate)}</Badge> : "—"}</td>}
                {def.key === "peligro" && <td className={td}>{risk ? <Badge tone={risk.tone}>{risk.level} · {risk.acceptability}</Badge> : "—"}</td>}
                {invs && (() => { const st = investigationState(r, invs); return <td className={td}><Badge tone={r.status === "void" ? "slate" : st.tone}>{st.label}</Badge></td>; })()}
                <td className={td}>{def.signatures?.length ? `${sigs} de ${def.signatures.length}` : "—"}</td>
                <td className={td}><Badge tone={r.status === "void" ? "rose" : r.status === "closed" ? "emerald" : "slate"}>{r.status === "void" ? "Anulado" : r.status === "closed" ? "Cerrado" : "Abierto"}</Badge></td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </>
  );
}
