import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, PageHeader } from "@/components/ui";
import { candidatesFor, loadWorld, people } from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";
import { assignCoverAction, removeCoverAction } from "../actions";
import { Drawer } from "../_drawer";
import { attendancePage, Chips, DayNav, dayParam, hrefWith, KV, Note, one, PersonRow } from "../_ui";

export const metadata = { title: "Cobertura de turnos" };
const NEEDS: R.StatusKey[] = [...R.ABSENT, "prog", "retraso"];

/** Puestos vacíos del día y quién puede cubrirlos (mismo cargo o área, sin cruce de turno). */
export default async function Coverage({ searchParams }: PageProps<"/asistencia/cobertura">) {
  const { ctx, actor } = await attendancePage();
  const sp = await searchParams;
  const now = new Date(), today = R.coKey(now), f = dayParam(sp, now), site = one(sp, "s");
  const all = await people(ctx, actor);
  const sites = [...new Set(all.map((p) => p.site).filter(Boolean))].sort();
  const list = site ? all.filter((p) => p.site === site) : all;
  const w = await loadWorld(ctx, list.map((p) => p.id), f, f);
  const everyone = await people(ctx, actor, { all: true });
  const names = new Map(everyone.map((p) => [p.id, p.name]));
  const out = list.map((p) => ({ p, s: R.dayStatus(w, p, f, now) })).filter((x) => x.s.shift && NEEDS.includes(x.s.k))
    .sort((a, b) => a.s.shift![0] - b.s.shift![0] || a.p.area.localeCompare(b.p.area));
  const cov = (id: string) => w.covers.get(R.k(id, f));
  const open = out.filter((x) => !cov(x.p.id) && x.s.k !== "retraso"), late = out.filter((x) => !cov(x.p.id) && x.s.k === "retraso"), covered = out.filter((x) => cov(x.p.id));
  const H = (c: Record<string, string | null>) => hrefWith("/asistencia/cobertura", sp, c);
  const section = (title: string, rows: typeof out, empty?: string) => (
    <Card title={`${title} · ${rows.length}`}>
      <ul className="divide-y divide-slate-100">
        {rows.map((x) => {
          const c = cov(x.p.id);
          return <PersonRow key={x.p.id} href={H({ p: x.p.id })} name={`${x.p.position || "Sin cargo"} · ${R.shiftText(x.p.shiftStart, x.p.shiftEnd)}`} sub={`${x.p.area || "Sin área"} · ausente: ${x.p.name}`}
            right={c ? <Badge tone="emerald">Cubre {(names.get(c.replacementId) ?? "").split(" ")[0]}</Badge> : <Badge tone="violet">Buscar reemplazo</Badge>} />;
        })}
      </ul>
      {!rows.length && <p className="py-4 text-center text-sm text-slate-500">{empty}</p>}
    </Card>
  );

  const pid = one(sp, "p");
  const detail = pid ? await candidatesFor(ctx, actor, pid, f, now).catch(() => null) : null;
  const closed = detail ? !!(await ctx.db.attendanceClose.findFirst({ where: { period: R.periodOf(f).id, closed: true } })) : false;
  return (
    <div className="space-y-5">
      <PageHeader title="Cobertura" subtitle="Puestos vacíos y quién puede cubrirlos." crumbs={[{ label: "Administración" }, { label: "Asistencia" }]} />
      <DayNav f={f} hrefFor={(d) => H({ d: d === today ? null : d, p: null })} />
      {sites.length > 1 && <Chips active={site} items={[{ key: "", label: "Todas las sedes", href: H({ s: null }) }, ...sites.map((x) => ({ key: x, label: x, href: H({ s: x }) }))]} />}
      {!R.liveOn(w.cfg, f) ? <Note tone="info" title="Este día no tiene control de asistencia" /> : <>
        {section("Puestos sin cubrir", open, "Todos los puestos están cubiertos.")}
        {late.length > 0 && section("Con retraso, aún pueden llegar", late)}
        {covered.length > 0 && section("Cubiertos", covered)}
      </>}
      {pid && (
        <Drawer title="Buscar reemplazo" closeHref={H({ p: null })}>
          {!detail ? <Note title="Sin acceso">Esta persona no es de tu equipo.</Note> : <>
            <KV items={[["Puesto", detail.e.position], ["Turno", R.shiftText(detail.e.shiftStart, detail.e.shiftEnd)], ["Jornada", R.longDay(f)], ["Ausente", detail.e.name]]} />
            {detail.w.covers.get(R.k(detail.e.id, f)) && (
              <div className="space-y-2">
                <Note tone="info" title={`Cubre ${names.get(detail.w.covers.get(R.k(detail.e.id, f))!.replacementId) ?? ""}`} />
                {!closed && <ActionForm action={removeCoverAction}><input type="hidden" name="absentId" value={detail.e.id} /><input type="hidden" name="date" value={f} /><SubmitButton className={btn.danger}>Quitar reemplazo</SubmitButton></ActionForm>}
              </div>
            )}
            {!NEEDS.includes(detail.s.k) ? <Note tone="info" title="No hay ausencia que cubrir ese día" /> : (
              <Card title={`Personas disponibles · ${detail.list.length}`}>
                <p className="mb-2 text-sm text-slate-500">Del mismo cargo o área, sin cruce de turno. Primero quien tiene el mismo cargo y 8 horas o más de descanso.</p>
                <ul className="divide-y divide-slate-100">
                  {detail.list.slice(0, 25).map((c) => (
                    <li key={c.p.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                      <span className="min-w-0"><b className="block text-sm">{c.p.name}</b><span className="text-xs text-slate-500">{c.samePosition ? "Mismo cargo" : `Misma área, ${c.p.position || "sin cargo"}`} · {c.resting ? "descansa este día" : R.shiftText(c.p.shiftStart, c.p.shiftEnd)}</span></span>
                      <span className="flex items-center gap-2">
                        {c.gap < 480 ? <Badge tone="amber">{c.gap <= 0 ? "Doblaría turno" : `Solo ${R.duration(c.gap)} de descanso`}</Badge> : <Badge tone="emerald">Disponible</Badge>}
                        {!closed && <ActionForm action={assignCoverAction}><input type="hidden" name="absentId" value={detail.e.id} /><input type="hidden" name="date" value={f} /><input type="hidden" name="replacementId" value={c.p.id} /><SubmitButton className={btn.small}>Asignar</SubmitButton></ActionForm>}
                      </span>
                    </li>
                  ))}
                </ul>
                {!detail.list.length && <p className="py-4 text-center text-sm text-slate-500">No hay nadie disponible con el mismo cargo o área.</p>}
              </Card>
            )}
          </>}
        </Drawer>
      )}
    </div>
  );
}
