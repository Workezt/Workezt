import NextLink from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, input, PageHeader } from "@/components/ui";
import { areaOverlaps, people } from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";
import { PERMIT_SUBTYPE, REQUEST_STATUS, TIME_OFF_TYPE } from "@/lib/ui/hr-labels";
import { decideLeaveAction, requestLeaveAction, revokeLeaveAction } from "../actions";
import { Drawer } from "../_drawer";
import { attendancePage, hrefWith, KV, Note, one, PersonRow } from "../_ui";

export const metadata = { title: "Permisos" };
const key = (d: Date) => d.toISOString().slice(0, 10);
const range = (a: Date, b: Date) => (key(a) === key(b) ? R.shortDay(key(a)) : `${R.shortDay(key(a))} a ${R.shortDay(key(b))}`);

/** Vacaciones, permisos, licencias e incapacidades del equipo (las mismas solicitudes de Talento Humano). */
export default async function Leaves({ searchParams }: PageProps<"/asistencia/permisos">) {
  const { ctx, actor } = await attendancePage();
  const sp = await searchParams;
  const today = R.coKey();
  const team = await people(ctx, actor);
  const ids = team.map((p) => p.id);
  const rows = await ctx.db.timeOffRequest.findMany({
    where: { employeeId: { in: ids }, status: { in: ["PENDING", "APPROVED", "REJECTED"] }, endDate: { gte: new Date(`${R.addDays(today, -90)}T00:00:00.000Z`) } },
    include: { employee: { select: { name: true, managerId: true, department: { select: { name: true } } } } }, orderBy: { startDate: "asc" },
  });
  const pending = rows.filter((r) => r.status === "PENDING");
  const current = rows.filter((r) => r.status === "APPROVED" && key(r.endDate) >= today);
  const past = rows.filter((r) => r.status === "REJECTED" || (r.status === "APPROVED" && key(r.endDate) < today)).reverse().slice(0, 60);
  const H = (c: Record<string, string | null>) => hrefWith("/asistencia/permisos", sp, c);
  const row = (r: (typeof rows)[number]) => (
    <PersonRow key={r.id} href={H({ id: r.id, nueva: null })} name={r.employee.name}
      sub={`${TIME_OFF_TYPE[r.type]}${r.subType ? ` · ${PERMIT_SUBTYPE[r.subType] ?? r.subType}` : ""} · ${range(r.startDate, r.endDate)}`}
      right={<Badge tone={REQUEST_STATUS[r.status]?.tone}>{r.status === "PENDING" ? "Por aprobar" : REQUEST_STATUS[r.status]?.label ?? r.status}</Badge>} />
  );
  const section = (title: string, list: typeof rows, empty?: string) => (list.length || empty) ? (
    <Card title={`${title} · ${list.length}`}><ul className="divide-y divide-slate-100">{list.map(row)}</ul>{!list.length && <p className="py-4 text-center text-sm text-slate-500">{empty}</p>}</Card>
  ) : null;

  const sel = one(sp, "id") ? rows.find((r) => r.id === one(sp, "id")) ?? null : null;
  const overlaps = sel ? await areaOverlaps(ctx, sel.id) : [];
  const canDecide = sel && (ctx.can("hr.approve") || (actor.employeeId && sel.employee.managerId === actor.employeeId));
  return (
    <div className="space-y-5">
      <PageHeader title="Permisos" subtitle="Vacaciones, permisos, licencias e incapacidades. Las aprueba Talento Humano o el jefe inmediato; mientras dura, la persona aparece como ausencia programada."
        crumbs={[{ label: "Administración" }, { label: "Asistencia" }]} actions={<NextLink href={H({ nueva: "1", id: null })} scroll={false} className={btn.primary}>Nueva solicitud</NextLink>} />
      {section("Por aprobar", pending, "No hay solicitudes pendientes.")}
      {section("Vigentes y próximas", current, "Nadie tiene permisos vigentes.")}
      {section("Anteriores y rechazadas", past)}

      {one(sp, "nueva") && (
        <Drawer title="Nueva solicitud" closeHref={H({ nueva: null })}>
          <ActionForm action={requestLeaveAction} className="space-y-3 rounded-2xl border border-[var(--ork-rule)] bg-white p-4">
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Persona</span>
              <select name="employeeId" required className={input} defaultValue=""><option value="" disabled>Elige a la persona</option>{team.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Tipo</span>
              <select name="type" required className={input} defaultValue="VACATION">{Object.entries(TIME_OFF_TYPE).map(([k, v]) => <option key={k} value={k}>{k === "UNPAID" ? "Licencia no remunerada" : v}</option>)}</select></label>
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Clase de permiso (si es permiso)</span>
              <select name="subType" className={input} defaultValue="PERSONAL">{Object.entries(PERMIT_SUBTYPE).filter(([k]) => k !== "HORAS").map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <div className="grid grid-cols-2 gap-3">
              <label><span className="mb-1 block text-xs font-medium text-slate-600">Primer día</span><input type="date" name="startDate" required defaultValue={R.addDays(today, 1)} className={input} /></label>
              <label><span className="mb-1 block text-xs font-medium text-slate-600">Último día</span><input type="date" name="endDate" required defaultValue={R.addDays(today, 1)} className={input} /></label>
            </div>
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Observación</span><textarea name="reason" rows={2} className={input} /></label>
            <p className="text-xs text-slate-500">No se puede registrar si ya tiene otra ausencia en esas fechas. Si coincide con otras personas del área, te avisamos.</p>
            <SubmitButton className={btn.primary}>Enviar solicitud</SubmitButton>
          </ActionForm>
        </Drawer>
      )}

      {sel && (
        <Drawer title={`${TIME_OFF_TYPE[sel.type]} · ${sel.employee.name}`} closeHref={H({ id: null })}>
          <KV items={[
            ["Persona", sel.employee.name], ["Área", sel.employee.department?.name ?? ""], ["Primer día", R.longDay(key(sel.startDate))], ["Último día", R.longDay(key(sel.endDate))],
            ["Días", sel.subType === "HORAS" ? `${sel.hours} h` : String(sel.durationDays)], ["Estado", REQUEST_STATUS[sel.status]?.label ?? sel.status],
            ["Clase", sel.subType ? PERMIT_SUBTYPE[sel.subType] ?? sel.subType : ""], ["Se paga", sel.isPaid === null ? "" : sel.isPaid ? "Sí" : "No"],
            ["Observación", sel.reason ?? ""], ["Nota de la decisión", sel.reviewNote ?? ""],
          ]} />
          {overlaps.length > 0 && <Note title={`Coincide con otras ausencias en ${sel.employee.department?.name ?? "el área"}`}>{overlaps.join(", ")}</Note>}
          {sel.status === "PENDING" && canDecide && (
            <ActionForm action={decideLeaveAction} className="space-y-3 rounded-2xl border border-[var(--ork-rule)] bg-white p-4">
              <input type="hidden" name="id" value={sel.id} />
              {sel.type === "PERMIT" && (
                <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">¿Se paga?</span>
                  <select name="isPaid" className={input} defaultValue=""><option value="">Elige (obligatorio para aprobar)</option><option value="yes">Sí, permiso remunerado</option><option value="no">No, se descuenta</option></select></label>
              )}
              <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Nota (obligatoria si rechazas)</span><input name="reviewNote" className={input} /></label>
              <div className="flex gap-2">
                <button name="status" value="APPROVED" className={btn.primary}>Aprobar</button>
                <button name="status" value="REJECTED" className={btn.danger}>Rechazar</button>
              </div>
            </ActionForm>
          )}
          {sel.status === "PENDING" && !canDecide && <Note tone="info" title="Por aprobar">La aprueba Talento Humano o el jefe inmediato de la persona.</Note>}
          {sel.status === "APPROVED" && canDecide && (
            <details className="rounded-2xl border border-[var(--ork-rule)] bg-white p-4">
              <summary className="cursor-pointer font-medium">Anular (cambio de planes, regreso anticipado)</summary>
              <ActionForm action={revokeLeaveAction} className="mt-3 space-y-3">
                <input type="hidden" name="id" value={sel.id} />
                <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Motivo de la anulación</span><input name="reviewNote" required className={input} /></label>
                <SubmitButton className={btn.danger}>Anular ausencia</SubmitButton>
              </ActionForm>
            </details>
          )}
        </Drawer>
      )}
    </div>
  );
}
