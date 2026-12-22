import { notFound, redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { PrintButton } from "@/components/print-button";
import { SignaturesView } from "@/components/forms/fields";
import { coDate as date, coDateTime } from "@/lib/apps/sst/dates";
import type { Signature } from "@/lib/forms/types";
import { AUDIT_SIGN_DEF, AUDIT_STATUS_LABEL, auditAccess, MONTHS, RESULT_LABEL, standardsOf } from "@/lib/apps/quality/audits";
import { STANDARD_SHORT } from "@/lib/apps/quality/audit-clauses";

export const metadata = { title: "Informe de auditoría interna" };

const ids = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);
const Block = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div><p className="font-semibold uppercase tracking-wide text-stone-500">{label}</p><div className="whitespace-pre-wrap">{children || "—"}</div></div>
);

/** Informe de la auditoría interna (ISO 9001 9.2.2 · ISO 19011 6.5), listo para imprimir o guardar como PDF. */
export default async function PrintAudit({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("quality");
  const { id } = await params;
  const a = await ctx.db.qualityAudit.findFirst({ where: { id } });
  if (!a) notFound();
  if (!(await auditAccess(ctx, a)).read) redirect("/forbidden?p=quality.read");
  const [program, proc, auditors, items, findings] = await Promise.all([
    ctx.db.qualityAuditProgram.findFirst({ where: { id: a.programId }, select: { year: true } }),
    a.processId ? ctx.db.qualityProcess.findFirst({ where: { id: a.processId }, select: { code: true, name: true } }) : null,
    ctx.db.qualityAuditor.findMany({ select: { id: true, name: true } }),
    ctx.db.qualityAuditItem.findMany({ where: { auditId: a.id }, orderBy: { position: "asc" } }),
    ctx.db.qualityAuditFinding.findMany({ where: { auditId: a.id }, orderBy: { createdAt: "asc" } }),
  ]);
  const ncs = await ctx.db.nonconformity.findMany({ where: { id: { in: findings.map((f) => f.nonconformityId).filter((x): x is string => !!x && !x.startsWith("claim:")) } }, select: { id: true, code: true } });
  const ncCode = new Map(ncs.map((n) => [n.id, n.code]));
  const auditorName = new Map(auditors.map((x) => [x.id, x.name]));
  const by = (k: string) => findings.filter((f) => f.kind === k);
  const byClause = [...new Set(findings.map((f) => f.clause ?? "Sin numeral"))];

  return (
    <main className="mx-auto max-w-[900px] bg-white p-8 text-xs text-stone-900 print:p-0">
      <header className="mb-5 flex items-end justify-between gap-4 border-b-2 border-stone-800 pb-2">
        <div>
          <p className="uppercase tracking-widest text-stone-500">{ctx.org.name} · Sistema de gestión integrado</p>
          <h1 className="font-display text-2xl leading-tight">Informe de auditoría interna</h1>
          <p className="mt-1">{a.code} · {a.title} · {AUDIT_STATUS_LABEL[a.status]} · {standardsOf(a.standards).map((s) => STANDARD_SHORT[s]).join(" · ")} · ISO 9001 9.2.2 · ISO 19011 6.5</p>
        </div>
        <span className="print:hidden"><PrintButton /></span>
      </header>

      <section className="mb-5 grid grid-cols-3 gap-4">
        <Block label="Proceso o área">{proc ? `${proc.code} · ${proc.name}` : a.area}</Block>
        <Block label="Fechas">{a.startDate ? `${date(a.startDate)}${a.endDate ? ` a ${date(a.endDate)}` : ""}` : `${MONTHS[a.plannedMonth - 1]} ${program?.year ?? ""}`}</Block>
        <Block label="Equipo auditor">{[a.leadAuditorId ? `${auditorName.get(a.leadAuditorId)} (líder)` : "", ...ids(a.teamIds).map((t) => auditorName.get(t) ?? "")].filter(Boolean).join(", ")}</Block>
        <Block label="Objetivo">{a.objective}</Block>
        <Block label="Alcance">{a.scope}</Block>
        <Block label="Criterios">{a.criteria}</Block>
        <Block label="Auditados">{a.auditees}</Block>
        <Block label="Reunión de apertura">{[a.openingAt ? coDateTime(a.openingAt) : "", a.openingNotes].filter(Boolean).join(" · ")}</Block>
        <Block label="Reunión de cierre">{[a.closingAt ? coDateTime(a.closingAt) : "", a.closingNotes].filter(Boolean).join(" · ")}</Block>
      </section>

      <section className="mb-5 space-y-3">
        <Block label="Resumen">{a.summary}</Block>
        <Block label="Fortalezas">{a.strengths}</Block>
      </section>

      <h2 className="mb-1 text-sm font-semibold">Hallazgos: {by("NC").length} no conformidades ({by("NC").filter((f) => f.severity === "major").length} mayores, {by("NC").filter((f) => f.severity === "minor").length} menores), {by("OBS").length} observaciones y {by("OM").length} oportunidades de mejora</h2>
      <table className="mb-5 w-full border-collapse">
        <thead><tr className="border-b border-stone-500 text-left"><th className="py-1 pr-2">Requisito</th><th className="py-1 pr-2">Tipo</th><th className="py-1 pr-2">Hallazgo y evidencia</th><th className="py-1">Problema</th></tr></thead>
        <tbody>
          {byClause.flatMap((c) => findings.filter((f) => (f.clause ?? "Sin numeral") === c).map((f) => (
            <tr key={f.id} className="border-b border-stone-200 align-top">
              <td className="py-1 pr-2">{c}</td>
              <td className="py-1 pr-2">{RESULT_LABEL[f.kind]}{f.severity ? ` ${f.severity === "major" ? "mayor" : "menor"}` : ""}</td>
              <td className="py-1 pr-2"><p>{f.description}</p>{f.evidence && <p className="text-stone-500">Evidencia: {f.evidence}</p>}</td>
              <td className="py-1">{f.nonconformityId ? ncCode.get(f.nonconformityId) ?? "" : f.kind === "NC" ? "Se abre al cerrar" : "—"}</td>
            </tr>
          )))}
          {findings.length === 0 && <tr><td colSpan={4} className="py-2 text-stone-500">Sin hallazgos.</td></tr>}
        </tbody>
      </table>

      <h2 className="mb-1 text-sm font-semibold">Lista de verificación</h2>
      <table className="mb-5 w-full border-collapse">
        <thead><tr className="border-b border-stone-500 text-left"><th className="py-1 pr-2">Requisito</th><th className="py-1 pr-2">Pregunta</th><th className="py-1 pr-2">Resultado</th><th className="py-1">Evidencia</th></tr></thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id} className="border-b border-stone-200 align-top">
              <td className="py-1 pr-2">{i.clause ?? "—"}</td><td className="py-1 pr-2">{i.question}</td>
              <td className="py-1 pr-2">{i.result ? RESULT_LABEL[i.result] : "Pendiente"}</td><td className="py-1 whitespace-pre-wrap">{i.evidence ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <section className="mb-10"><Block label="Conclusiones">{a.conclusions}</Block></section>
      <footer><SignaturesView def={AUDIT_SIGN_DEF} signatures={(Array.isArray(a.signatures) ? a.signatures : []) as Signature[]} print /></footer>
      <p className="mt-6 text-[10px] text-stone-400">Conservación: Digital en Workezt · 3 años desde su cierre · Eliminación segura</p>
    </main>
  );
}
