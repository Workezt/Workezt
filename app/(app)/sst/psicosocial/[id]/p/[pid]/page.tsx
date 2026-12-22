import { Fragment } from "react";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { PrintButton } from "@/components/print-button";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, Empty, Field, input, PageHeader } from "@/components/ui";
import { individualResult, isPsychologist } from "@/lib/apps/sst/psychosocial/campaign";
import {
  EXTRA_DIMS, FICHA_FIELDS, INTRA_DIM_NAME, INTRA_DOMAINS, RISK_LABEL, RISK_MEANING, STRESS_LABEL, STRESS_MEANING, type RiskLevel,
} from "@/lib/apps/sst/psychosocial/instruments";
import type { Scored } from "@/lib/apps/sst/psychosocial/scoring";
import { notesAction } from "../../../actions";

export const metadata = { title: "Informe individual · batería psicosocial", robots: { index: false } };

const day = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleDateString("es-CO", { timeZone: "America/Bogota", dateStyle: "medium" }) : "—");
const tone = (l?: string | null) => (l === "muy-alto" || l === "alto" ? "rose" : l === "medio" ? "amber" : l ? "emerald" : "slate");
const num = (v: number | null | undefined) => (v == null ? "—" : String(v).replace(".", ","));

function Row({ name, s, strong }: { name: string; s?: Scored; strong?: boolean }) {
  return (
    <tr className="border-t border-slate-100">
      <td className={`px-3 py-1.5 ${strong ? "font-semibold" : ""}`}>{name}</td>
      <td className="px-3 py-1.5 text-right tabular-nums">{num(s?.score)}</td>
      <td className="px-3 py-1.5">{s?.level ? <Badge tone={tone(s.level)}>{RISK_LABEL[s.level as RiskLevel]}</Badge> : <span className="text-xs text-slate-400">{s ? "Sin dato válido" : "No aplica"}</span>}</td>
    </tr>
  );
}

/** Informe individual con la estructura del formato modelo del manual (anexos 4 y 5). Solo la psicóloga responsable; cada apertura queda en la auditoría. */
export default async function Individual({ params }: PageProps<"/sst/psicosocial/[id]/p/[pid]">) {
  const ctx = await requireModule("sst", "sst.read");
  const { id, pid } = await params;
  const c = await ctx.db.psyCampaign.findUnique({ where: { id } });
  const p = await ctx.db.psyParticipant.findUnique({ where: { id: pid } });
  if (!c || !p || p.campaignId !== id) notFound();
  if (!isPsychologist(ctx, c)) return <><PageHeader title="Informe individual" /><Empty title="Solo la psicóloga responsable de esta aplicación puede ver los resultados individuales.">Usted puede consultar los resultados agregados de la aplicación.</Empty></>;
  const r = await individualResult(ctx, pid);
  const emp = await ctx.db.employee.findUnique({ where: { id: p.employeeId }, select: { name: true, documentNumber: true, position: true } });
  const res = r.result;
  const ficha = r.ficha ?? {};
  const t = (k: string) => ficha[k] ?? "—";

  return (
    <>
      <PageHeader title={`Informe individual · ${emp?.name ?? ""}`} crumbs={[{ label: "Riesgo psicosocial", href: "/sst/psicosocial" }, { label: c.code, href: `/sst/psicosocial/${id}` }]}
        subtitle="Confidencial: hace parte de la historia clínica ocupacional (Res. 2764/2022 art. 5). Esta consulta quedó registrada en la auditoría." actions={<PrintButton />} />
      {!res ? <Empty title="Todavía no hay resultado calificado" /> : (
        <div className="space-y-6">
          <Card title="Datos generales del trabajador y del evaluador">
            <div className="grid gap-4 text-sm sm:grid-cols-2">
              <dl className="space-y-1">
                <div>Nombre del trabajador: <strong>{emp?.name}</strong></div>
                <div>Número de identificación: {emp?.documentNumber ?? "—"}</div>
                <div>Cargo: {p.position ?? t("cargo")}</div>
                <div>Departamento o sección: {p.area ?? t("area")}</div>
                <div>Año de nacimiento: {t("nacimiento")} · Sexo: {t("sexo")}</div>
                <div>Fecha de aplicación: {day(p.completedAt)} · Forma {res.forma}</div>
              </dl>
              <dl className="space-y-1">
                <div>Nombre del evaluador: <strong>{c.psychologistName}</strong></div>
                <div>Identificación: {c.psychologistDoc || "—"} · Profesión: {c.psychologistProfession}</div>
                <div>Posgrado: {c.psychologistPostgrad || "—"}</div>
                <div>Tarjeta profesional: {c.psychologistCard || "—"}</div>
                <div>Licencia en salud ocupacional: {c.psychologistLicense || "—"} · Expedición: {day(c.psychologistLicenseDate)}</div>
              </dl>
            </div>
            {(!c.psychologistCard || !c.psychologistLicense) && <p className="mt-2 text-xs text-rose-600">El manual indica que todo informe que carezca de los datos del evaluador (tarjeta profesional y licencia) no será válido.</p>}
          </Card>

          {res.intralaboral && (
            <Card title={`Cuestionario de factores de riesgo psicosocial intralaboral – Forma ${res.forma}`} padded={false}>
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-slate-500"><th className="px-3 py-2">Dominio / dimensión</th><th className="px-3 py-2 text-right">Puntaje transformado</th><th className="px-3 py-2">Nivel de riesgo</th></tr></thead>
                <tbody>
                  {INTRA_DOMAINS.map((d) => (
                    <Fragment key={d.key}>{d.dims.filter((k) => k in res.intralaboral!.dims).map((k) => <Row key={k} name={INTRA_DIM_NAME[k]} s={res.intralaboral!.dims[k]} />)}
                      <Row name={`Dominio: ${d.name}`} s={res.intralaboral!.domains[d.key]} strong /></Fragment>
                  ))}
                  <Row name="Total general factores de riesgo psicosocial intralaboral" s={res.intralaboral.total} strong />
                </tbody>
              </table>
              {res.intralaboral.incomplete.length > 0 && <p className="px-3 pb-3 text-xs text-amber-700">Sin el mínimo de ítems respondidos: {res.intralaboral.incomplete.map((k) => INTRA_DIM_NAME[k]).join(", ")}.</p>}
              <p className="px-3 pb-3 text-xs text-slate-500">Servicio a clientes o usuarios: {res.filters.servicio == null ? "—" : res.filters.servicio ? "Sí" : "No"}{res.forma === "A" ? ` · Jefe de otras personas: ${res.filters.jefe == null ? "—" : res.filters.jefe ? "Sí" : "No"}` : ""}</p>
            </Card>
          )}
          {res.extralaboral && (
            <Card title="Cuestionario de factores de riesgo psicosocial extralaboral" padded={false}>
              <table className="w-full text-sm"><tbody>
                {EXTRA_DIMS.map((d) => <Row key={d.key} name={d.name} s={res.extralaboral!.dims[d.key]} />)}
                <Row name="Total general factores de riesgo psicosocial extralaboral" s={res.extralaboral.total} strong />
                <Row name="Total general de la evaluación (intralaboral + extralaboral)" s={res.general} strong />
              </tbody></table>
            </Card>
          )}
          {res.estres && (
            <Card title="Cuestionario para la evaluación del estrés – tercera versión">
              <p className="text-sm">Puntaje transformado: <strong>{num(res.estres.score)}</strong> · Nivel de síntomas de estrés: {res.estres.level ? <Badge tone={tone(res.estres.level)}>{STRESS_LABEL[res.estres.level]}</Badge> : "Sin dato válido (faltan respuestas)"}</p>
              {res.estres.level && <p className="mt-2 text-xs text-slate-600">{STRESS_MEANING[res.estres.level]}</p>}
            </Card>
          )}
          {r.ficha && (
            <Card title="Ficha de datos generales">
              <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                {FICHA_FIELDS.map((f) => {
                  const v = f.type === "place" ? [ficha[`${f.key}.city`], ficha[`${f.key}.dept`]].filter(Boolean).join(", ") : f.type === "years" ? (ficha[`${f.key}.less`] ? "Menos de un año" : ficha[`${f.key}.years`] ? `${ficha[`${f.key}.years`]} años` : "") : ficha[f.key];
                  return <div key={f.key}><dt className="inline text-slate-500">{f.n}. {f.label.replace(/:$/, "")}: </dt><dd className="inline">{v || "—"}</dd></div>;
                })}
              </dl>
            </Card>
          )}
          <Card title="Interpretación genérica de los niveles de riesgo">
            <ul className="space-y-1 text-xs text-slate-600">{(Object.keys(RISK_MEANING) as RiskLevel[]).map((l) => <li key={l}><strong>{RISK_LABEL[l]}:</strong> {RISK_MEANING[l]}</li>)}</ul>
          </Card>
          <Card title="Observaciones y recomendaciones del evaluador">
            <ActionForm action={notesAction} className="space-y-3">
              <input type="hidden" name="participantId" value={pid} />
              <Field label="Observaciones y comentarios del evaluador"><textarea name="observations" rows={4} defaultValue={r.notes?.observations} className={input} /></Field>
              <Field label="Recomendaciones particulares"><textarea name="recommendations" rows={4} defaultValue={r.notes?.recommendations} className={input} /></Field>
              <SubmitButton className={btn.primary}>Guardar</SubmitButton>
            </ActionForm>
          </Card>
        </div>
      )}
    </>
  );
}
