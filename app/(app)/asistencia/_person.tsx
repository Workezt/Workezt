import NextLink from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, input } from "@/components/ui";
import { prisma } from "@/lib/core/prisma";
import { fileUrl } from "@/lib/core/files";
import type { OrgContext } from "@/lib/core/context";
import { closeRow, inScope, loadWorld, person, type AttActor } from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";
import { decideCaseAction, manualPunchAction, reportCaseAction } from "./actions";
import { Drawer } from "./_drawer";
import { KV, Note, StatusBadge } from "./_ui";

const geoText = (g: R.Geo) => (!g ? "" : g.site ? (g.out ? ` · fuera de ${g.site} (${g.dist} m)` : ` · en ${g.site}`) : " · con ubicación");
const SOURCE: Record<string, string> = { KIOSK: "kiosco", PORTAL: "celular", MANUAL: "corrección manual", IMPORT: "importada" };

/** Panel de una persona en una jornada: estado, marcas, motivo del jefe, decisión de Talento Humano, corrección y reemplazo. */
export async function PersonPanel({ ctx, actor, employeeId, f, closeHref, hrefFor, view }: {
  ctx: OrgContext; actor: AttActor; employeeId: string; f: string; closeHref: string; hrefFor: (q: Record<string, string | null>) => string; view?: string;
}) {
  const p = await person(ctx, employeeId);
  if (!p || !inScope(actor, { id: p.id, managerId: p.managerId })) return <Drawer title="Sin acceso" closeHref={closeHref}><Note title="Esta persona no es de tu equipo">Solo su jefe o Talento Humano pueden verla.</Note></Drawer>;
  const now = new Date();
  if (view === "hist") {
    const today = R.coKey(now), from = R.addDays(today, -44);
    const w = await loadWorld(ctx, [p.id], from, today);
    const rows: { f: string; s: R.DayStatus }[] = [];
    for (let d = today; d >= from; d = R.addDays(d, -1)) { const s = R.dayStatus(w, p, d, now); if (!["nodato", "descanso", "exento"].includes(s.k)) rows.push({ f: d, s }); }
    return (
      <Drawer title={`Historial de ${p.name}`} closeHref={closeHref}>
        <p className="text-sm text-slate-500">Últimos 45 días.</p>
        <ul className="divide-y divide-slate-100 rounded-2xl border border-[var(--ork-rule)] bg-white px-3">
          {rows.map(({ f: d, s }) => (
            <li key={d}>
              <NextLink href={hrefFor({ p: p.id, pd: d, view: null })} scroll={false} className="flex items-center justify-between gap-3 py-2.5 hover:bg-slate-50">
                <span><b className="block text-sm">{R.longDay(d)}</b><span className="text-xs text-slate-500">{s.punch?.in ? `${R.clock12(s.punch.in)}${s.punch.out ? ` a ${R.clock12(s.punch.out)}` : ""}` : s.case?.motive ?? R.shiftText(p.shiftStart, p.shiftEnd)}</span></span>
                <StatusBadge s={s} />
              </NextLink>
            </li>
          ))}
          {!rows.length && <li className="py-6 text-center text-sm text-slate-500">Todavía no hay registros.</li>}
        </ul>
      </Drawer>
    );
  }

  const w = await loadWorld(ctx, [p.id], f, f);
  const s = R.dayStatus(w, p, f, now);
  const closed = !!(await closeRow(ctx, R.periodOf(f).id))?.closed;
  const cover = w.covers.get(R.k(p.id, f));
  const userIds = [s.case?.reportedById, s.case?.decidedById].filter((x): x is string => !!x);
  const [users, replacement] = await Promise.all([
    userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [],
    cover ? ctx.db.employee.findFirst({ where: { id: cover.replacementId }, select: { name: true } }) : null,
  ]);
  const who = (id: string | null | undefined) => users.find((u) => u.id === id)?.name ?? "—";
  const canReport = !closed && ["falta", "rev", "retraso"].includes(s.k);
  const canDecide = actor.decide && !closed && ["falta", "rev", "just", "injust"].includes(s.k);
  const c = s.case;
  const decisionNow = c?.decision && c.decision !== "RETURNED" ? c.decision : "";
  return (
    <Drawer title={p.name} closeHref={closeHref}>
      <div className="flex flex-wrap gap-2"><StatusBadge s={s} />{closed && <span className="rounded-md bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700">Quincena cerrada</span>}</div>
      <KV items={[
        ["Jornada", R.longDay(f)], ["Turno", R.shiftText(p.shiftStart, p.shiftEnd)], ["Cargo", p.position], ["Área", p.area], ["Jefe", p.managerName],
        ...(s.punch?.in ? ([["Entrada", `${R.clock12(s.punch.in)}${s.lateMin ? ` (${R.duration(s.lateMin)} tarde)` : ""} · ${SOURCE[s.punch.source ?? ""] ?? ""}${geoText(s.punch.inGeo ?? null)}`],
          ["Salida", s.punch.out ? `${R.clock12(s.punch.out)}${s.earlyMin ? ` (${R.duration(s.earlyMin)} antes)` : ""}${geoText(s.punch.outGeo ?? null)}` : "Sin marcar"]] as [string, string][]) : []),
        ...(s.punch?.editReason ? ([["Corrección", s.punch.editReason]] as [string, string][]) : []),
        ...(replacement ? ([["Reemplazo", replacement.name]] as [string, string][]) : []),
        ...(s.leave ? ([["Ausencia aprobada", `${R.LEAVE_LABEL[s.leave.type] ?? s.leave.type} del ${R.shortDay(s.leave.start)} al ${R.shortDay(s.leave.end)}`]] as [string, string][]) : []),
      ]} />
      {R.returned(s) && <Note title="Talento Humano devolvió el caso">{c?.decisionNote}</Note>}
      {s.k === "noini" && <Note tone="info" title="Todavía no es una falta">Su turno no había empezado a esta hora.</Note>}
      {s.k === "sinturno" && <Note title="Sin turno asignado">Talento Humano debe asignarle el turno en Personas para saber si llegó tarde o faltó.</Note>}
      {c?.motive && (
        <div className="rounded-2xl border border-[var(--ork-rule)] bg-white p-4 text-sm">
          <h3 className="font-semibold text-slate-900">Motivo registrado: {c.motive}</h3>
          <p className="mt-1 text-slate-700">{c.note || "Sin observación."}</p>
          <p className="mt-2 text-xs text-slate-500">{who(c.reportedById)}{c.reportedAt ? ` · ${R.shortDay(R.coKey(c.reportedAt))}, ${R.clock12(c.reportedAt)}` : ""} · {c.fileId ? <a href={fileUrl(c.fileId)} target="_blank" className="text-[var(--ork-violet)] hover:underline">Ver soporte</a> : c.hasSupport ? "Entregó soporte" : "Sin soporte"}</p>
          {c.decision && c.decision !== "RETURNED" && <p className="mt-2 text-xs text-slate-600"><b>{R.DECISIONS[c.decision]}</b> · {who(c.decidedById)}{c.decisionNote ? ` · ${c.decisionNote}` : ""}</p>}
        </div>
      )}
      {!c?.motive && c?.decision && c.decision !== "RETURNED" && <Note tone="info" title={R.DECISIONS[c.decision]}>{who(c.decidedById)}{c.decisionNote ? ` · ${c.decisionNote}` : ""}</Note>}

      {canReport && (
        <ActionForm action={reportCaseAction} className="space-y-3 rounded-2xl border border-[var(--ork-rule)] bg-white p-4">
          <input type="hidden" name="employeeId" value={p.id} /><input type="hidden" name="date" value={f} />
          <h3 className="font-semibold text-slate-900">{c?.motive ? "Corregir el motivo" : "Registrar el motivo"}</h3>
          <fieldset><legend className="mb-1 text-xs font-medium text-slate-600">Motivo</legend>
            <div className="flex flex-wrap gap-1.5">
              {R.MOTIVES.map((m) => (
                <label key={m} className="cursor-pointer">
                  <input type="radio" name="motive" value={m} defaultChecked={c?.motive === m} className="peer sr-only" required />
                  <span className="inline-flex min-h-[40px] items-center rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium peer-checked:border-[var(--brand)] peer-checked:bg-[var(--brand)] peer-checked:text-white peer-focus-visible:ring-2">{m}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Observación</span><textarea name="note" rows={2} defaultValue={c?.note ?? ""} className={input} /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="hasSupport" defaultChecked={c?.hasSupport} className="h-5 w-5" />Entregó el soporte</label>
          <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Adjuntar soporte (opcional: foto o PDF)</span><input type="file" name="file" accept="image/*,application/pdf" className="text-sm" /></label>
          <SubmitButton className={btn.primary}>Guardar motivo</SubmitButton>
        </ActionForm>
      )}

      {canDecide && (
        <ActionForm action={decideCaseAction} className="space-y-3 rounded-2xl border border-[var(--ork-rule)] bg-white p-4">
          <input type="hidden" name="employeeId" value={p.id} /><input type="hidden" name="date" value={f} />
          <h3 className="font-semibold text-slate-900">Decisión de Talento Humano</h3>
          {!c?.motive && <p className="text-sm text-slate-500">El jefe aún no registra el motivo. Puedes decidir de todas formas.</p>}
          <div className="flex flex-wrap gap-1.5">
            {(["JUST_PAID", "JUST_UNPAID", "UNJUSTIFIED", ...(c?.motive ? ["RETURNED"] : [])] as string[]).map((d) => (
              <label key={d} className="cursor-pointer">
                <input type="radio" name="decision" value={d} defaultChecked={decisionNow === d} className="peer sr-only" required />
                <span className="inline-flex min-h-[40px] items-center rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium peer-checked:border-[var(--brand)] peer-checked:bg-[var(--brand)] peer-checked:text-white">{R.DECISIONS[d]}</span>
              </label>
            ))}
          </div>
          <p className="text-xs text-slate-500">Injustificada y justificada sin pago: el día se descuenta en la nómina.</p>
          <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Nota (obligatoria si devuelves el caso)</span><input name="note" defaultValue={c?.decisionNote ?? ""} className={input} /></label>
          <SubmitButton className={btn.primary}>Guardar decisión</SubmitButton>
        </ActionForm>
      )}

      {actor.decide && !closed && s.k !== "prog" && f <= R.coKey(now) && (
        <details className="rounded-2xl border border-[var(--ork-rule)] bg-white p-4">
          <summary className="cursor-pointer font-medium text-slate-900">Registrar o corregir la marcación</summary>
          <ActionForm action={manualPunchAction} className="mt-3 space-y-3">
            <input type="hidden" name="employeeId" value={p.id} /><input type="hidden" name="date" value={f} />
            <div className="grid grid-cols-2 gap-3">
              <label><span className="mb-1 block text-xs font-medium text-slate-600">Entrada</span><input type="time" name="checkIn" defaultValue={s.punch?.in ? R.coClock(s.punch.in) : ""} className={input} /></label>
              <label><span className="mb-1 block text-xs font-medium text-slate-600">Salida</span><input type="time" name="checkOut" defaultValue={s.punch?.out ? R.coClock(s.punch.out) : ""} className={input} /></label>
            </div>
            <p className="text-xs text-slate-500">Si la salida es menor que la entrada, cuenta como el día siguiente (turno de noche). Sin horas, se borra la marcación.</p>
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Razón del cambio</span><input name="reason" required className={input} /></label>
            <SubmitButton className={btn.secondary}>Guardar marcación</SubmitButton>
          </ActionForm>
        </details>
      )}

      <div className="flex flex-wrap gap-2">
        <NextLink href={hrefFor({ p: p.id, view: "hist" })} scroll={false} className={btn.secondary}>Ver historial</NextLink>
        {s.shift && [...R.ABSENT, "prog", "retraso"].includes(s.k) && <NextLink href={`/asistencia/cobertura?d=${f}&p=${p.id}`} className={btn.secondary}>Buscar reemplazo</NextLink>}
      </div>
    </Drawer>
  );
}
