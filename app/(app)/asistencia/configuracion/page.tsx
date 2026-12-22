import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, input, PageHeader } from "@/components/ui";
import { prisma } from "@/lib/core/prisma";
import { loadSettings } from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";
import { saveSettingsAction } from "../actions";
import { attendancePage } from "../_ui";

export const metadata = { title: "Configuración de asistencia" };

const ACTIONS: Record<string, string> = {
  AttendanceSettingsUpdated: "Cambió la configuración", AttendancePunchEdited: "Corrigió una marcación", AttendanceCaseReported: "Registró el motivo de una falta",
  AttendanceCaseDecided: "Decidió una falta", AttendanceCoverAssigned: "Asignó un reemplazo", AttendanceCoverRemoved: "Quitó un reemplazo",
  AttendancePeriodClosed: "Cerró una quincena", AttendancePeriodReopened: "Reabrió una quincena", AttendanceProfileSaved: "Cambió un turno",
  AttendanceRosterImported: "Importó la plantilla", AttendancePinAssigned: "Asignó un PIN", AttendancePinCleared: "Borró un PIN", AttendancePinChanged: "Cambió su PIN",
  AttendancePinLocked: "PIN bloqueado por intentos fallidos",
};

/** Fecha de inicio, tolerancias, festivos, código de salida del kiosco y sitios para marcar desde el celular. */
export default async function AttendanceSettings() {
  const { ctx } = await attendancePage("decide");
  const c = await loadSettings(ctx);
  const log = await ctx.db.auditLog.findMany({ where: { action: { in: Object.keys(ACTIONS) } }, orderBy: { createdAt: "desc" }, take: 40 });
  const [users, emps] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [...new Set(log.map((l) => l.actorId).filter((x): x is string => !!x))] } }, select: { id: true, name: true } }),
    ctx.db.employee.findMany({ where: { id: { in: log.filter((l) => l.entityType === "employee" && l.entityId).map((l) => l.entityId!) } }, select: { id: true, name: true } }),
  ]);
  const name = (id: string | null, list: { id: string; name: string }[]) => list.find((x) => x.id === id)?.name;
  return (
    <div className="space-y-5">
      <PageHeader title="Configuración" subtitle="Reglas de la marcación para toda la empresa." crumbs={[{ label: "Administración" }, { label: "Asistencia" }]} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Reglas">
          <ActionForm action={saveSettingsAction} className="space-y-4">
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">La marcación en Workezt empieza el</span><input type="date" name="startDate" defaultValue={c.startDate ?? ""} className={input} />
              <span className="mt-1 block text-xs text-slate-400">Desde ese día, quien no marque aparece como retraso y después como falta. Hoy o una fecha futura.</span></label>
            <div className="grid grid-cols-2 gap-3">
              <label><span className="mb-1 block text-xs font-medium text-slate-600">Tolerancia de llegada (minutos)</span><input type="number" name="toleranceMin" min={0} max={60} required defaultValue={c.toleranceMin} className={input} /></label>
              <label><span className="mb-1 block text-xs font-medium text-slate-600">Se vuelve falta después de (minutos)</span><input type="number" name="absentAfterMin" min={5} max={480} required defaultValue={c.absentAfterMin} className={input} /></label>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="holidaysOff" defaultChecked={c.holidaysOff} className="h-5 w-5" />Los festivos de Colombia son descanso</label>
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Código para salir del kiosco de marcación</span><input name="exitPin" inputMode="numeric" autoComplete="off" maxLength={8} placeholder={c.kioskExitPinHash ? "Ya hay un código. Escribe uno nuevo para cambiarlo." : "4 a 8 números"} className={input} />
              <span className="mt-1 block text-xs text-slate-400">Sin este código nadie puede cerrar el kiosco en el equipo de la empresa. Es obligatorio para abrir el kiosco.</span></label>
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Sitios para marcar desde el celular (opcional)</span>
              <textarea name="sitesText" rows={3} defaultValue={c.sites.map((s) => `${s.name} | ${s.lat} | ${s.lng} | ${s.radiusM}`).join("\n")} placeholder="Planta principal | 6.2442 | -75.5812 | 150" className={`${input} font-mono text-xs`} />
              <span className="mt-1 block text-xs text-slate-400">Una línea por sitio: nombre | latitud | longitud | radio en metros. Si alguien marca lejos de todos los sitios, se marca como «Fuera del sitio» (no se bloquea).</span></label>
            <SubmitButton className={btn.primary}>Guardar</SubmitButton>
          </ActionForm>
        </Card>
        <Card title="Últimos cambios">
          <ul className="divide-y divide-slate-100 text-sm">
            {log.map((l) => {
              const ch = l.changes as Record<string, unknown>;
              return (
                <li key={l.id} className="py-2">
                  {ACTIONS[l.action]}{l.entityType === "employee" && name(l.entityId, emps) ? ` · ${name(l.entityId, emps)}` : ""}{typeof ch.date === "string" ? ` · ${R.shortDay(ch.date)}` : ""}{typeof ch.reason === "string" && ch.reason ? ` · ${ch.reason}` : ""}
                  <span className="block text-xs text-slate-500">{name(l.actorId, users) ?? "Sistema"} · {l.createdAt.toLocaleString("es-CO", { timeZone: "America/Bogota", dateStyle: "medium", timeStyle: "short" })}</span>
                </li>
              );
            })}
          </ul>
          {!log.length && <p className="py-4 text-center text-sm text-slate-500">Sin cambios registrados.</p>}
        </Card>
      </div>
    </div>
  );
}
