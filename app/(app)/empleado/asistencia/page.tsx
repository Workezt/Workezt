import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Empty, input, PageHeader } from "@/components/ui";
import { loadWorld, person } from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";
import { myPinAction } from "../../asistencia/actions";
import { StatusBadge } from "../../asistencia/_ui";
import { NoProfile, portal } from "../_me";
import { PunchButton } from "./_punch";

export const metadata = { title: "Mi asistencia" };

/** El colaborador marca entrada y salida desde el celular, ve su turno y sus últimos días, y crea su PIN del kiosco. */
export default async function MyAttendance() {
  const { ctx, me } = await portal();
  if (!me) return <NoProfile title="Mi asistencia" />;
  if (!ctx.hasModule("attendance")) return <><PageHeader title="Mi asistencia" /><Empty title="Tu empresa todavía no usa el control de asistencia." /></>;
  const p = (await person(ctx, me.id))!;
  const now = new Date(), today = R.coKey(now), from = R.addDays(today, -29);
  const w = await loadWorld(ctx, [p.id], from, today);
  const s = R.dayStatus(w, p, today, now);
  const next = R.nextPunch(w, p, now);
  const live = R.liveOn(w.cfg, today);
  const days: { f: string; s: R.DayStatus }[] = [];
  for (let f = today; f >= from; f = R.addDays(f, -1)) { const x = R.dayStatus(w, p, f, now); if (!["nodato", "descanso", "exento"].includes(x.k)) days.push({ f, s: x }); }
  const label = next.kind === "punch" ? (next.q === "in" ? "Marcar entrada" : next.f !== today ? "Marcar salida del turno de anoche" : "Marcar salida") : next.kind === "done" ? "Ya marcaste hoy" : "Marcar";
  return (
    <div className="space-y-5">
      <PageHeader title="Mi asistencia" subtitle="Marca tu entrada y tu salida desde el celular. Para el kiosco de la empresa usa tu cédula y tu PIN." />
      <Card title="Hoy">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2"><b className="text-lg">{R.longDay(today)}</b>{live && <StatusBadge s={s} />}</div>
          <p className="text-sm text-slate-600">Tu turno: <b>{R.shiftText(p.shiftStart, p.shiftEnd)}</b>{p.exempt ? " · No necesitas marcar" : ""}</p>
          {s.punch?.in && <p className="text-sm text-slate-600">Entrada {R.clock12(s.punch.in)}{s.punch.out ? ` · Salida ${R.clock12(s.punch.out)}` : ""}</p>}
          {!live ? <p className="text-sm text-slate-500">{w.cfg.startDate ? `La marcación empieza el ${R.longDay(w.cfg.startDate).toLowerCase()}.` : "Tu empresa todavía no eligió la fecha de inicio de la marcación."}</p>
            : next.kind === "done" ? <p className="text-sm text-emerald-700">Ya marcaste entrada y salida en esta jornada.</p>
              : <PunchButton label={label} />}
          <p className="text-xs text-slate-400">Al marcar te pedimos la ubicación del celular para confirmar que estás en el sitio de trabajo.</p>
        </div>
      </Card>
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Mis últimos días">
          <ul className="divide-y divide-slate-100">
            {days.map(({ f, s: x }) => (
              <li key={f} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span><b className="block">{R.longDay(f)}</b><span className="text-xs text-slate-500">{x.punch?.in ? `${R.clock12(x.punch.in)}${x.punch.out ? ` a ${R.clock12(x.punch.out)}` : ""}` : x.case?.motive ?? ""}</span></span>
                <StatusBadge s={x} />
              </li>
            ))}
          </ul>
          {!days.length && <p className="py-4 text-center text-sm text-slate-500">Todavía no hay registros.</p>}
        </Card>
        <Card title="Mi PIN del kiosco">
          <ActionForm action={myPinAction} className="space-y-3">
            <p className="text-sm text-slate-600">{p.hasPin ? "Ya tienes PIN. Para cambiarlo escribe el actual y el nuevo." : "Crea tu PIN de 4 números. Con tu cédula y este PIN marcas en el kiosco de la empresa. No lo compartas."}</p>
            {p.hasPin && <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">PIN actual</span><input name="current" type="password" inputMode="numeric" maxLength={4} autoComplete="off" required className={input} /></label>}
            <div className="grid grid-cols-2 gap-3">
              <label><span className="mb-1 block text-xs font-medium text-slate-600">Nuevo PIN</span><input name="pin" type="password" inputMode="numeric" pattern="\d{4}" maxLength={4} autoComplete="off" required className={input} /></label>
              <label><span className="mb-1 block text-xs font-medium text-slate-600">Repítelo</span><input name="pin2" type="password" inputMode="numeric" pattern="\d{4}" maxLength={4} autoComplete="off" required className={input} /></label>
            </div>
            <SubmitButton className={btn.primary}>{p.hasPin ? "Cambiar PIN" : "Crear PIN"}</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </div>
  );
}
