import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { num } from "@/lib/ui/format";
import { coDate as date, coDay, coMonthStart, coYear } from "@/lib/apps/sst/dates";
import { FORM_BY_KEY } from "@/lib/apps/sst/catalog";
import { EVAL_KEY, legalAlerts, riskOf } from "@/lib/apps/sst/engine";
import { BAND_LABEL, BAND_TONE } from "@/lib/apps/sst/standards";
import { loadManagementAlerts, managementHref, MANAGEMENT_NAMES } from "@/lib/apps/sst/management";
import { canSee, DUTIES, hiddenForms, LIVE, sstPeople } from "./_ui/data";

export const metadata = { title: "SG-SST" };

const DAY = 86400000;
/** Formatos donde un registro nuevo reemplaza al anterior del mismo grupo: solo vence el último. */
const SUPERSEDES: Record<string, (r: { employeeId: string | null; data: unknown }) => string> = {
  examen: (r) => r.employeeId ?? "",
  brigada: (r) => r.employeeId ?? "",
  comite: (r) => { const d = r.data as Record<string, string>; return `${d.committee}|${d.site ?? ""}`; },
  documento: (r) => (r.data as Record<string, string>).name?.toLowerCase() ?? "",
  psicosocial: () => "",
};

export default async function SstHome() {
  const ctx = await requireModule("sst", "sst.read");
  const now = new Date();
  const soon = new Date(now.getTime() + 30 * DAY);
  const year = coYear(now);
  const yearStart = coMonthStart(year, 0);
  const hidden = hiddenForms(ctx);
  const [people, lastEval, openEval, hazards, withDue, recent, accidents, lastByForm, alerts, mgmt] = await Promise.all([
    sstPeople(ctx),
    // Resultado oficial: la última autoevaluación completa; una incompleta posterior solo se señala
    ctx.db.sstRecord.findFirst({ where: { formKey: EVAL_KEY, status: "closed" }, orderBy: { createdAt: "desc" } }),
    ctx.db.sstRecord.findFirst({ where: { formKey: EVAL_KEY, status: "open" }, orderBy: { createdAt: "desc" }, select: { id: true, createdAt: true } }),
    ctx.db.sstRecord.findMany({ where: { formKey: "peligro", ...LIVE }, select: { data: true } }),
    ctx.db.sstRecord.findMany({ where: { dueDate: { not: null }, status: "open", formKey: { notIn: hidden } }, orderBy: { date: "desc" } }),
    ctx.db.sstRecord.findMany({ where: { formKey: { notIn: hidden } }, orderBy: { createdAt: "desc" }, take: 8 }),
    ctx.db.sstRecord.findMany({ where: { formKey: "accidente", ...LIVE }, orderBy: { date: "desc" }, select: { date: true, data: true } }),
    ctx.db.sstRecord.groupBy({ by: ["formKey"], where: LIVE, _max: { date: true } }),
    // Sin sst.confidential no salen las alertas del ausentismo y la de egreso no enlaza al formato de exámenes
    legalAlerts(ctx, { now }),
    loadManagementAlerts(ctx, now),
  ]);
  // En formatos que se reemplazan (exámenes, brigada, comités, documentos, batería psicosocial) solo vence el último de cada grupo
  const seen = new Set<string>();
  const pending = withDue.filter((r) => {
    const key = SUPERSEDES[r.formKey];
    if (!key) return r.dueDate! <= soon;
    const k = `${r.formKey}:${key(r)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return r.dueDate! <= soon;
  }).sort((x, y) => x.dueDate!.getTime() - y.dueDate!.getTime());

  const evalData = lastEval?.data as { score?: number; band?: keyof typeof BAND_LABEL } | undefined;
  const risks = hazards.map((h) => riskOf(h.data as Record<string, unknown>)).filter(Boolean);
  const notAcceptable = risks.filter((r) => r!.level === "I" || r!.level === "II").length;
  const at = accidents.filter((a) => (a.data as Record<string, unknown>).kind === "Accidente de trabajo");
  const atYear = at.filter((a) => a.date >= yearStart).length;
  const daysWithout = at[0] ? Math.floor((now.getTime() - at[0].date.getTime()) / DAY) : null;
  const last = new Map(lastByForm.map((g) => [g.formKey, g._max.date]));
  // Vence al terminar su día en Colombia, no al mediodía en que quedó guardada la fecha
  const today = coDay(now);
  const isLate = (d: Date) => coDay(d) < today;
  const overdue = pending.filter((r) => isLate(r.dueDate!)).length;

  return (
    <>
      <PageHeader
        title="Seguridad y Salud en el Trabajo"
        subtitle="Sistema de Gestión de SST según el Decreto 1072 de 2015 y la Resolución 0312 de 2019: estándares mínimos, peligros, formatos con firma, comités, accidentes e indicadores."
        actions={ctx.can("sst.write") && <><Link href="/sst/evaluation" className={btn.secondary}>Autoevaluarse</Link><Link href="/sst/forms" className={btn.primary}>Diligenciar formato</Link></>}
      />
      <div className="mb-6 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Estándares mínimos" href="/sst/evaluation" value={evalData?.score != null ? `${evalData.score}%` : "—"} hint={`${evalData?.band ? BAND_LABEL[evalData.band] : "Sin autoevaluación completa"}${openEval && (!lastEval || openEval.createdAt > lastEval.createdAt) ? " · hay una incompleta" : ""}`} />
        <Stat label="Trabajadores activos" value={num(people.active.length)} />
        <Stat label="Riesgos no aceptables" href="/sst/hazards" value={num(notAcceptable)} hint={`de ${num(risks.length)} peligros valorados`} />
        <Stat label="Pendientes vencidos" value={num(overdue)} hint={`${num(pending.length)} en los próximos 30 días`} />
        <Stat label={`Accidentes ${year}`} href="/sst/indicators" value={num(atYear)} />
        <Stat label="Días sin accidentes" value={daysWithout == null ? "—" : num(daysWithout)} hint={at[0] ? `Último: ${date(at[0].date)}` : "Sin accidentes registrados"} />
      </div>

      {alerts.length > 0 && (
        <Card title={`Plazos legales (${alerts.length})`} padded={false} className="mb-6 border-rose-200">
          <Table head={["Pendiente", "Norma y plazo", "Vence"]}>
            {alerts.map((a, i) => (
              <tr key={i}>
                <td className={td}><Link href={a.href} className="font-medium hover:text-[var(--ork-violet)]">{a.title}</Link><p className="text-xs text-slate-500">{a.detail}</p></td>
                <td className={`${td} text-xs text-slate-500`}>{a.norm}</td>
                <td className={td}><Badge tone={a.due < now ? "rose" : "amber"}>{a.due < now ? `Vencido ${date(a.due)}` : date(a.due)}</Badge></td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      {mgmt.length > 0 && (
        <Card title={`Gestión del SG-SST ${year} (${mgmt.length})`} padded={false} className="mb-6">
          <Table head={["Pendiente", "Norma", ""]}>
            {mgmt.map((a, i) => (
              <tr key={i}>
                <td className={td}><Link href={a.href} className="font-medium hover:text-[var(--ork-violet)]">{a.title}</Link><p className="text-xs text-slate-500">{a.detail}</p></td>
                <td className={`${td} text-xs text-slate-500`}>{a.norm ?? ""}</td>
                <td className={td}><Badge tone={a.tone}>{a.tone === "rose" ? "Urgente" : a.tone === "amber" ? "Atención" : "Por hacer"}</Badge></td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Obligaciones periódicas" padded={false}>
          <Table head={["Obligación", "Último registro", "Estado"]}>
            {DUTIES.map((d) => {
              const l = last.get(d.form);
              const late = !l || now.getTime() - l.getTime() > d.days * DAY;
              const href = d.form === EVAL_KEY ? "/sst/evaluation" : `/sst/forms/${d.form}`;
              return (
                <tr key={d.form}>
                  <td className={td}>{d.form === EVAL_KEY || canSee(ctx, d.form) ? <Link href={href} className="font-medium hover:text-[var(--ork-violet)]">{d.label}</Link> : <span className="font-medium">{d.label}</span>}<p className="text-xs text-slate-400">{d.norm}</p></td>
                  <td className={td}>{date(l)}</td>
                  <td className={td}><Badge tone={!l ? "slate" : late ? "rose" : "emerald"}>{!l ? "Sin registro" : late ? "Vencida" : "Al día"}</Badge></td>
                </tr>
              );
            })}
          </Table>
        </Card>

        <Card title="Vencimientos y pendientes" padded={false}>
          <Table head={["Registro", "Formato", "Vence"]} empty={pending.length === 0}>
            {pending.map((r) => (
              <tr key={r.id}>
                <td className={td}><Link href={`/sst/records/${r.id}`} className="hover:text-[var(--ork-violet)]"><span className="font-mono text-xs text-slate-500">{r.code}</span> {r.title}</Link></td>
                <td className={td}>{FORM_BY_KEY.get(r.formKey)?.name ?? r.formKey}</td>
                <td className={td}><Badge tone={isLate(r.dueDate!) ? "rose" : "amber"}>{date(r.dueDate)}</Badge></td>
              </tr>
            ))}
          </Table>
        </Card>

        <Card title="Últimos registros" padded={false} className="lg:col-span-2">
          <Table head={["Código", "Registro", "Formato", "Fecha", "Estado"]} empty={recent.length === 0}>
            {recent.map((r) => (
              <tr key={r.id}>
                <td className={`${td} font-mono text-xs`}>{r.code}</td>
                <td className={td}><Link href={r.formKey === EVAL_KEY ? "/sst/evaluation" : managementHref(r) ?? `/sst/records/${r.id}`} className="hover:text-[var(--ork-violet)]">{r.title}</Link></td>
                <td className={td}>{r.formKey === EVAL_KEY ? "Autoevaluación de estándares mínimos" : MANAGEMENT_NAMES[r.formKey] ?? FORM_BY_KEY.get(r.formKey)?.name}</td>
                <td className={td}>{date(r.date)}</td>
                <td className={td}><Badge tone={r.status === "void" ? "rose" : r.status === "closed" ? "emerald" : "slate"}>{r.status === "void" ? "Anulado" : r.status === "closed" ? "Cerrado" : "Abierto"}</Badge></td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
      {evalData?.band && <p className="mt-4 text-xs text-slate-400">Última autoevaluación: <Badge tone={BAND_TONE[evalData.band]}>{BAND_LABEL[evalData.band]}</Badge> · {date(lastEval!.date)}</p>}
    </>
  );
}
