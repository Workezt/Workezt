import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { SignatureField } from "@/components/signature-field";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { coDay, parseCo } from "@/lib/apps/sst/dates";
import { DOC_TYPES, findForCheckIn, fullName, operatesSite, RELATIONS, VISITOR_STATUS } from "@/lib/apps/visits/engine";
import { visitsPage } from "../_access";
import { coTime, directory, NoSites, OutcomeBanner } from "../_ui";
import { checkInVisit } from "../actions";

export const metadata = { title: "Registrar ingreso" };

/**
 * Recepción o portería: busca la visita de hoy por documento, nombre o código (o registra una sin cita),
 * toma los datos, equipos, fotos, firma y aceptación del aviso de privacidad, y muestra el resultado.
 */
export default async function CheckIn({ searchParams }: PageProps<"/visits/checkin">) {
  const { ctx, actor } = await visitsPage("reception");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const sites = (await ctx.db.visitSite.findMany({ where: { active: true }, orderBy: { name: "asc" } })).filter((s) => operatesSite(actor, s));
  const visitId = typeof sp.visit === "string" ? sp.visit : "";
  const walkIn = sp.walkin === "1";
  const visit = visitId ? await ctx.db.visit.findFirst({ where: { id: visitId, siteId: { in: sites.map((s) => s.id) } }, include: { site: true, visitor: true } }) : null;
  const start = parseCo(`${coDay()}T00:00`)!;
  const results = q ? await findForCheckIn(ctx, actor, q)
    : !visit && !walkIn ? await ctx.db.visit.findMany({ where: { siteId: { in: sites.map((s) => s.id) }, status: "SCHEDULED", scheduledAt: { gte: start, lt: new Date(start.getTime() + 86_400_000) } }, orderBy: { scheduledAt: "asc" }, take: 30 })
    : [];
  const { people, units, userName, deptName } = await directory(ctx);
  // Si ya se escribió un documento en la búsqueda, se revisa el perfil: recepción ve el estado de seguridad antes de llenar nada
  const docQ = q.replace(/[.\s-]/g, "").toUpperCase();
  const known = docQ.length >= 5 ? await ctx.db.visitor.findFirst({ where: { docNumber: docQ } }) : null;
  const profile = visit?.visitor ?? (walkIn ? known : null);

  if (sites.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader title="Registrar ingreso" crumbs={[{ label: "Visitas", href: "/visits" }, { label: "Ingreso" }]} />
        {actor.manage ? <NoSites manage /> : <p className="text-sm text-slate-600">No tienes sedes asignadas. Pide a la administración de Visitas que te asigne a una sede.</p>}
      </div>
    );
  }

  const showForm = (visit && visit.status === "SCHEDULED") || walkIn;
  const pre = {
    docType: visit?.docType ?? profile?.docType ?? "CC", docNumber: visit?.docNumber ?? profile?.docNumber ?? (walkIn ? docQ : ""),
    firstName: visit?.firstName ?? profile?.firstName ?? "", lastName: visit?.lastName ?? profile?.lastName ?? "",
    company: visit?.company ?? profile?.company ?? "", plate: visit?.plate ?? profile?.plate ?? "",
    phone: profile?.phone ?? "", eps: profile?.eps ?? "", arl: profile?.arl ?? "", relation: profile?.relation ?? "Visitante",
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Registrar ingreso" crumbs={[{ label: "Visitas", href: "/visits" }, { label: "Ingreso" }]}
        subtitle="Busca la visita de hoy por documento, nombre o código. Si no tiene cita, regístrala como visita sin cita."
        actions={!walkIn && <Link href={`/visits/checkin?walkin=1${q ? `&q=${encodeURIComponent(q)}` : ""}`} className={btn.secondary}>Visita sin cita</Link>} />

      {!showForm && (
        <Card>
          <form className="flex gap-2">
            <input name="q" defaultValue={q} autoFocus placeholder="Número de documento, nombre o código VIS-…" className={`${input} text-lg`} aria-label="Buscar visita" inputMode="search" />
            <button className={btn.primary}>Buscar</button>
          </form>
          {known && known.status !== "ACTIVE" && (
            <div className="mt-4"><OutcomeBanner level="bad" title={`Perfil ${VISITOR_STATUS[known.status as keyof typeof VISITOR_STATUS].toLowerCase()}`} detail={`${fullName(known)}: ${((known.statusHistory as { reason?: string }[]).at(-1)?.reason) ?? "Consulte a la administración de Visitas."}`} /></div>
          )}
          <ul className="mt-4 divide-y divide-slate-100">
            {results.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-medium text-slate-900">{fullName(r)} <span className="text-sm font-normal text-slate-500">· {coTime(r.scheduledAt)}</span></p>
                  <p className="text-xs text-slate-500">{r.code} · Atiende {userName(r.hostId)} · {deptName(r.departmentId)} · {r.reason}</p>
                </div>
                <Link href={`/visits/checkin?visit=${r.id}`} className={btn.primary}>Registrar llegada</Link>
              </li>
            ))}
          </ul>
          {results.length === 0 && (
            <p className="mt-4 text-sm text-slate-500">
              {q ? <>No hay una visita agendada hoy con «{q}». <Link href={`/visits/checkin?walkin=1&q=${encodeURIComponent(q)}`} className="font-medium text-[var(--ork-violet)]">Registrarla como visita sin cita</Link></> : "No quedan visitas agendadas por llegar hoy."}
            </p>
          )}
        </Card>
      )}

      {visit && visit.status !== "SCHEDULED" && (
        <OutcomeBanner level="info" title="Esta visita ya tiene la llegada registrada o está cerrada" detail="Ábrela para ver en qué va." />
      )}
      {visit && visit.status !== "SCHEDULED" && <Link href={`/visits/${visit.id}`} className={btn.primary}>Abrir la visita</Link>}

      {showForm && (
        <ActionForm action={checkInVisit} className="space-y-6">
          {visit && <input type="hidden" name="visitId" value={visit.id} />}
          {visit && (
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-lg font-semibold text-slate-900">{fullName(visit)}</p>
                  <p className="text-sm text-slate-600">{visit.code} · {coTime(visit.scheduledAt)} · Atiende {userName(visit.hostId)} · {deptName(visit.departmentId)}</p>
                  <p className="text-sm text-slate-600">{visit.reason}</p>
                </div>
                <div className="flex flex-wrap gap-1">
                  {visit.priority === "ALTA" && <Badge tone="rose">Prioridad alta</Badge>}
                  {visit.escort && <Badge tone="violet">Requiere acompañamiento</Badge>}
                  {visit.requireEpsArl && <Badge tone="amber">Exige EPS y ARL</Badge>}
                </div>
              </div>
              {(visit.recommendation || visit.expectedEquipment) && (
                <div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
                  {visit.recommendation && <p><b>Recomendación:</b> {visit.recommendation}</p>}
                  {visit.expectedEquipment && <p><b>Equipos esperados:</b> {visit.expectedEquipment}</p>}
                </div>
              )}
            </Card>
          )}
          {profile && profile.status !== "ACTIVE" && (
            <OutcomeBanner level="bad" title={`Perfil ${VISITOR_STATUS[profile.status as keyof typeof VISITOR_STATUS].toLowerCase()}`} detail={((profile.statusHistory as { reason?: string }[]).at(-1)?.reason) ?? "El sistema no permitirá el ingreso."} />
          )}

          {walkIn && (
            <Card title="Visita sin cita">
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Sede"><select name="siteId" required className={input}>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
                <Field label="Departamento que lo recibe">
                  <select name="departmentId" className={input}><option value="">Sin departamento</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
                </Field>
                <Field label="¿A quién busca?" hint="Recibirá el aviso para autorizarlo.">
                  <select name="hostId" required className={input} defaultValue=""><option value="" disabled>Elige la persona</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                </Field>
                <Field label="Motivo"><input name="reason" required className={input} placeholder="p. ej. Entrega de documentos" /></Field>
              </div>
            </Card>
          )}

          <Card title="Identidad">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Documento">
                <div className="flex gap-2">
                  <select name="docType" defaultValue={pre.docType} className={`${input} w-24`}>{DOC_TYPES.map((d) => <option key={d}>{d}</option>)}</select>
                  <input name="docNumber" required defaultValue={pre.docNumber} className={input} inputMode="numeric" autoComplete="off" />
                </div>
              </Field>
              {(visit ? visit.site.points : sites[0].points).length > 1 && (
                <Field label="Punto de llegada">
                  <select name="point" className={input}>{(visit ? visit.site.points : sites.flatMap((s) => s.points)).map((p) => <option key={p}>{p}</option>)}</select>
                </Field>
              )}
              <Field label="Nombres"><input name="firstName" required defaultValue={pre.firstName} className={input} autoComplete="off" /></Field>
              <Field label="Apellidos"><input name="lastName" required defaultValue={pre.lastName} className={input} autoComplete="off" /></Field>
              <Field label="Empresa"><input name="company" defaultValue={pre.company} className={input} /></Field>
              <Field label="Celular"><input name="phone" defaultValue={pre.phone} className={input} inputMode="tel" /></Field>
              <Field label="EPS"><input name="eps" defaultValue={pre.eps} className={input} /></Field>
              <Field label="ARL"><input name="arl" defaultValue={pre.arl} className={input} /></Field>
              <Field label="Placa"><input name="plate" defaultValue={pre.plate} className={input} /></Field>
              {!profile && (
                <Field label="Relación con la empresa"><select name="relation" defaultValue={pre.relation} className={input}>{RELATIONS.map((r) => <option key={r}>{r}</option>)}</select></Field>
              )}
            </div>
          </Card>

          <Card title="Equipos que ingresa">
            <p className="mb-3 text-xs text-slate-500">Se revisan a la salida. Deja en blanco las filas que no uses.</p>
            <div className="space-y-2">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex flex-wrap gap-2">
                  <input name={`eq.desc.${i}`} placeholder="Equipo (p. ej. Portátil)" className={`${input} min-w-40 flex-1`} aria-label={`Equipo ${i + 1}`} />
                  <input name={`eq.serial.${i}`} placeholder="Serie" className={`${input} w-36`} aria-label={`Serie ${i + 1}`} />
                  <input name={`eq.qty.${i}`} type="number" min={1} defaultValue={1} className={`${input} w-20`} aria-label={`Cantidad ${i + 1}`} />
                </div>
              ))}
            </div>
          </Card>

          <Card title="Evidencia">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Foto del visitante" hint="Opcional. Desde el celular abre la cámara.">
                <input type="file" name="photo" accept="image/*" capture="user" className="text-sm" />
              </Field>
              <Field label="Foto del documento" hint="Opcional.">
                <input type="file" name="docPhoto" accept="image/*" capture="environment" className="text-sm" />
              </Field>
            </div>
            <div className="mt-4"><SignatureField name="signature" label="Firma del visitante" /></div>
            <label className="mt-4 flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
              <input type="checkbox" name="consent" required className="mt-0.5" />
              <span>El visitante autoriza el tratamiento de sus datos personales para el control de acceso y la seguridad de las instalaciones (Ley 1581 de 2012). Los datos se usan solo para este fin y puede consultarlos o pedir su corrección.</span>
            </label>
          </Card>

          <div className="flex gap-2">
            <SubmitButton className={`${btn.primary} px-6 py-3 text-base`} pendingText="Verificando…">Registrar llegada y verificar</SubmitButton>
            <Link href="/visits/checkin" className={btn.secondary}>Volver</Link>
          </div>
        </ActionForm>
      )}
    </div>
  );
}
