import { headers } from "next/headers";
import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyButton } from "@/components/copy-button";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, Field, input, PageHeader, Stat, Table, td } from "@/components/ui";
import {
  CAMPAIGN_STATUS, daysUntil, highRiskPeople, isPsychologist, PARTICIPANT_STATUS, participantLink, progress, VIRTUAL_NOTICE,
} from "@/lib/apps/sst/psychosocial/campaign";
import { FORMA_HELP, INSTRUMENT_SHORT, RISK_LABEL, type RiskLevel } from "@/lib/apps/sst/psychosocial/instruments";
import { addParticipantsAction, campaignStatusAction, interventionAction, participantAction, purgeAction, virtualAction } from "../actions";

export const metadata = { title: "Aplicación de la batería psicosocial" };

const day = (d: Date | null | undefined) => (d ? d.toLocaleDateString("es-CO", { timeZone: "America/Bogota", dateStyle: "medium" }) : "—");

export default async function CampaignPage({ params }: PageProps<"/sst/psicosocial/[id]">) {
  const ctx = await requireModule("sst", "sst.read");
  const { id } = await params;
  const c = await ctx.db.psyCampaign.findUnique({ where: { id } });
  if (!c) notFound();
  const canWrite = ctx.can("sst.write") && c.status !== "closed";
  const psych = isPsychologist(ctx, c);
  const [parts, prog] = await Promise.all([
    ctx.db.psyParticipant.findMany({ where: { campaignId: id }, orderBy: { createdAt: "asc" } }),
    progress(ctx, id),
  ]);
  const emps = await ctx.db.employee.findMany({ where: { OR: [{ id: { in: parts.map((p) => p.employeeId) } }, { status: "ACTIVE" }] }, select: { id: true, name: true, position: true, status: true }, orderBy: { name: "asc" } });
  const name = new Map(emps.map((e) => [e.id, e.name]));
  const included = new Set(parts.map((p) => p.employeeId));
  const candidates = emps.filter((e) => e.status === "ACTIVE" && !included.has(e.id));
  const started = new Set((await ctx.db.psyResponse.findMany({ where: { campaignId: id, instrument: "intralaboral" }, select: { participantId: true } })).map((r) => r.participantId));
  const high = psych && c.status !== "draft" && !c.purgedAt ? await highRiskPeople(ctx, id) : [];
  const st = CAMPAIGN_STATUS[c.status] ?? CAMPAIGN_STATUS.draft;
  const risk = (c.companyRisk ?? {}) as Record<string, { n: number; score: number | null; level: RiskLevel | null }>;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const origin = `${h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")}://${host}`;

  return (
    <>
      <PageHeader title={c.name} crumbs={[{ label: "Riesgo psicosocial", href: "/sst/psicosocial" }]}
        subtitle={<>{c.code} · {day(c.periodStart)} – {day(c.periodEnd)} · <Badge tone={st.tone}>{st.label}</Badge> · {c.instruments.map((i) => INSTRUMENT_SHORT[i as keyof typeof INSTRUMENT_SHORT]).join(", ")}</>}
        actions={<>
          <Link href={`/sst/psicosocial/${id}/resultados`} className={btn.secondary}>Resultados agregados</Link>
          {canWrite && <Link href={`/sst/psicosocial/${id}/edit`} className={btn.secondary}>Editar</Link>}
        </>} />

      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label="Incluidos" value={String(prog.total)} />
        <Stat label="Completaron" value={`${prog.by.completed ?? 0} (${prog.pct} %)`} />
        <Stat label="Respondiendo" value={String(prog.by.consented ?? 0)} hint={`${prog.by.pending ?? 0} sin consentimiento`} />
        <Stat label="No aceptaron" value={String(prog.by.declined ?? 0)} />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Trabajadores incluidos" padded={false}>
            <Table head={["Trabajador", "Área · cargo", "Forma", "Estado", ""]} empty={parts.length === 0 && "Incluya a los trabajadores que van a responder"}>
              {parts.map((p) => {
                const ps = PARTICIPANT_STATUS[p.status] ?? PARTICIPANT_STATUS.pending;
                const editable = canWrite && !started.has(p.id);
                return (
                  <tr key={p.id}>
                    <td className={td}><span className="font-medium">{name.get(p.employeeId) ?? "—"}</span>{p.consentAt && <p className="text-xs text-slate-400">Consentimiento: {day(p.consentAt)}</p>}</td>
                    <td className={`${td} text-sm`}>{p.area ?? "Sin área"}<p className="text-xs text-slate-400">{p.position ?? "Sin cargo"}</p></td>
                    <td className={td}>
                      {editable ? (
                        <ActionForm action={participantAction} className="flex items-center gap-1">
                          <input type="hidden" name="id" value={id} /><input type="hidden" name="participantId" value={p.id} /><input type="hidden" name="op" value="forma" />
                          <select name="forma" defaultValue={p.forma} className="rounded-md border border-slate-300 px-2 py-1 text-sm" aria-label="Forma"><option value="A">A</option><option value="B">B</option></select>
                          <SubmitButton className={btn.small} pendingText="…">Cambiar</SubmitButton>
                        </ActionForm>
                      ) : <Badge>{p.forma}</Badge>}
                      {p.formaSuggested?.endsWith("?") && !started.has(p.id) && <p className="mt-1 text-xs text-amber-700">Sugerida por el cargo: revísela</p>}
                    </td>
                    <td className={td}><Badge tone={ps.tone}>{ps.label}</Badge></td>
                    <td className={`${td} space-y-1 text-right`}>
                      {psych && c.status === "open" && ["pending", "consented"].includes(p.status) && <Link href={`/sst/psicosocial/${id}/p/${p.id}/transcribir`} className={btn.small}>Transcribir</Link>}
                      {psych && p.status === "completed" && !c.purgedAt && <Link href={`/sst/psicosocial/${id}/p/${p.id}`} className={btn.small}>Informe individual</Link>}
                      {psych && c.virtualEnabled && c.status === "open" && ["pending", "consented"].includes(p.status) && <span className="block"><CopyButton text={`${origin}${participantLink(p)}`} label="Copiar enlace personal" /></span>}
                      {canWrite && !p.consentAt && !started.has(p.id) && (
                        <ActionForm action={participantAction}>
                          <input type="hidden" name="id" value={id} /><input type="hidden" name="participantId" value={p.id} /><input type="hidden" name="op" value="remove" />
                          <SubmitButton className={btn.ghost} pendingText="…">Quitar</SubmitButton>
                        </ActionForm>
                      )}
                    </td>
                  </tr>
                );
              })}
            </Table>
          </Card>

          {canWrite && candidates.length > 0 && (
            <Card title="Incluir trabajadores">
              <ActionForm action={addParticipantsAction} className="space-y-3">
                <input type="hidden" name="id" value={id} />
                <p className="text-xs text-slate-500">La forma se sugiere por el cargo. <strong>A</strong>: {FORMA_HELP.A} <strong>B</strong>: {FORMA_HELP.B}</p>
                <div className="grid max-h-72 gap-1 overflow-y-auto rounded-lg border border-slate-200 p-2 sm:grid-cols-2">
                  {candidates.map((e) => (
                    <label key={e.id} className="flex items-center gap-2 text-sm"><input type="checkbox" name="employeeIds" value={e.id} />{e.name}<span className="text-xs text-slate-400">{e.position}</span></label>
                  ))}
                </div>
                <SubmitButton className={btn.primary}>Incluir seleccionados</SubmitButton>
              </ActionForm>
            </Card>
          )}

          {psych && high.length > 0 && (
            <Card title="Personas para vigilancia epidemiológica (solo usted las ve)">
              <ul className="space-y-1 text-sm">
                {high.map((h) => <li key={h.participantId}><Link href={`/sst/psicosocial/${id}/p/${h.participantId}`} className="font-medium hover:underline">{h.name}</Link> · Forma {h.forma} · {h.flags.join(" · ")}</li>)}
              </ul>
              <p className="mt-2 text-xs text-slate-400">Cada consulta de esta lista y de los informes individuales queda en la auditoría.</p>
            </Card>
          )}
        </div>

        <div className="space-y-6">
          <Card title="Psicóloga responsable">
            <dl className="space-y-1 text-sm">
              <div><dt className="inline text-slate-500">Nombre: </dt><dd className="inline">{c.psychologistName || "—"}</dd></div>
              <div><dt className="inline text-slate-500">Tarjeta profesional: </dt><dd className="inline">{c.psychologistCard || "—"}</dd></div>
              <div><dt className="inline text-slate-500">Licencia en SST: </dt><dd className="inline">{c.psychologistLicense || "—"}{c.psychologistLicenseDate ? ` (${day(c.psychologistLicenseDate)})` : ""}</dd></div>
              <div><dt className="inline text-slate-500">Posgrado: </dt><dd className="inline">{c.psychologistPostgrad || "—"}</dd></div>
            </dl>
            {psych ? <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800">Usted es la psicóloga responsable: puede transcribir formatos y ver los informes individuales.</p>
              : <p className="mt-3 text-xs text-slate-500">Los resultados individuales solo los ve la psicóloga responsable. Usted ve el avance y los resultados agregados.</p>}
          </Card>

          {ctx.can("sst.write") && c.status !== "closed" && (
            <Card title="Estado">
              {c.status === "draft" ? (
                <ActionForm action={campaignStatusAction}>
                  <input type="hidden" name="id" value={id} /><input type="hidden" name="to" value="open" />
                  <p className="mb-3 text-sm text-slate-600">Al abrirla, los trabajadores pueden firmar el consentimiento y responder (en línea si está activa, o la psicóloga transcribe).</p>
                  <SubmitButton className={btn.primary}>Abrir la aplicación</SubmitButton>
                </ActionForm>
              ) : (
                <ActionForm action={campaignStatusAction} className="space-y-3">
                  <input type="hidden" name="id" value={id} /><input type="hidden" name="to" value="closed" />
                  <p className="text-sm text-slate-600">Al cerrar se calcula el nivel de la empresa por forma y la próxima aplicación, y se guardan los resultados agregados. Quien no haya terminado ya no podrá responder.</p>
                  <Field label="Inicio de las acciones de intervención" hint="Desde aquí cuenta la periodicidad (art. 3). Si no la sabe, déjela vacía y se toma la fecha de cierre."><input type="date" name="interventionStart" className={input} /></Field>
                  <SubmitButton className={btn.primary} pendingText="Cerrando…">Cerrar la aplicación</SubmitButton>
                </ActionForm>
              )}
            </Card>
          )}

          {c.status === "closed" && (
            <Card title="Resultado de la empresa">
              <ul className="space-y-1 text-sm">
                {(["A", "B"] as const).filter((f) => risk[f]).map((f) => <li key={f}>Forma {f}: <strong>{risk[f].level ? RISK_LABEL[risk[f].level!] : "—"}</strong>{psych || risk[f].n >= c.minGroupSize ? ` · ${String(risk[f].score).replace(".", ",")} (${risk[f].n} personas)` : ""}</li>)}
              </ul>
              <p className="mt-2 text-sm">Próxima aplicación: <strong>{day(c.nextDueDate)}</strong>{c.nextDueDate && daysUntil(c.nextDueDate) < 0 ? " (vencida)" : ""}</p>
              {ctx.can("sst.write") && (
                <ActionForm action={interventionAction} className="mt-3 flex items-end gap-2">
                  <input type="hidden" name="id" value={id} />
                  <Field label="Inicio de la intervención" className="flex-1"><input type="date" name="date" defaultValue={c.interventionStart?.toISOString().slice(0, 10)} className={input} /></Field>
                  <SubmitButton className={btn.small}>Guardar</SubmitButton>
                </ActionForm>
              )}
            </Card>
          )}

          {ctx.can("sst.write") && c.status !== "closed" && (
            <Card title="Aplicación en línea">
              <p className="text-sm text-slate-600">{c.virtualEnabled ? "Activa: los trabajadores responden desde «Evaluación psicosocial» en el portal, o con el enlace personal que les envía la psicóloga." : "Apagada: la psicóloga aplica los formatos en papel y los transcribe aquí."}</p>
              <ActionForm action={virtualAction} className="mt-3 space-y-2">
                <input type="hidden" name="id" value={id} /><input type="hidden" name="enabled" value={c.virtualEnabled ? "0" : "1"} />
                {!c.virtualEnabled && (
                  <>
                    <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{VIRTUAL_NOTICE}</p>
                    <label className="flex items-start gap-2 text-xs text-slate-700"><input type="checkbox" name="ack" className="mt-0.5" /> Leí el aviso y confirmo que la empresa puede aplicar la batería en línea</label>
                  </>
                )}
                <SubmitButton className={c.virtualEnabled ? btn.secondary : btn.primary}>{c.virtualEnabled ? "Apagar la aplicación en línea" : "Activar la aplicación en línea"}</SubmitButton>
              </ActionForm>
            </Card>
          )}

          {psych && c.status === "closed" && !c.purgedAt && (
            <Card title="Custodia de los cuestionarios">
              <p className="text-sm text-slate-600">El empleador no puede conservar copia de los cuestionarios (Res. 2764/2022 art. 5). Cuando haya llevado los informes individuales a la historia clínica ocupacional, borre aquí las respuestas y resultados individuales. Los agregados se conservan.</p>
              <ActionForm action={purgeAction} className="mt-3 space-y-2">
                <input type="hidden" name="id" value={id} />
                <Field label="Escriba BORRAR para confirmar"><input name="confirm" className={input} autoComplete="off" /></Field>
                <SubmitButton className={btn.danger} pendingText="Borrando…">Borrar respuestas individuales</SubmitButton>
              </ActionForm>
            </Card>
          )}
          {c.purgedAt && <p className="text-xs text-slate-500">Las respuestas individuales se borraron el {day(c.purgedAt)}.</p>}
        </div>
      </div>
    </>
  );
}
