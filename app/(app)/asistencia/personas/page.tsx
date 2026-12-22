import NextLink from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, input, PageHeader } from "@/components/ui";
import { people, type AttActor } from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";
import { addPersonAction, saveProfileAction, setPinAction } from "../actions";
import { Drawer } from "../_drawer";
import { attendancePage, Chips, hrefWith, Note, one, PersonRow } from "../_ui";
import { ImportRoster } from "./_import";

export const metadata = { title: "Personas y turnos" };
const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const issues = (p: R.Person) => p.exempt ? [] : [!p.shiftStart && "sin turno", !p.managerId && "sin jefe", !p.documentNumber && "sin cédula", !p.hasPin && "sin PIN"].filter((x): x is string => !!x);

function ShiftFields({ p, all }: { p?: R.Person; all: R.Person[] }) {
  const days = p?.workDays ?? [1, 2, 3, 4, 5, 6];
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <label><span className="mb-1 block text-xs font-medium text-slate-600">Entra</span><input type="time" name="shiftStart" defaultValue={p?.shiftStart ?? ""} className={input} /></label>
        <label><span className="mb-1 block text-xs font-medium text-slate-600">Sale</span><input type="time" name="shiftEnd" defaultValue={p?.shiftEnd ?? ""} className={input} /></label>
      </div>
      <p className="text-xs text-slate-500">Si sale a una hora menor que la de entrada, el turno pasa la medianoche.</p>
      <fieldset><legend className="mb-1 text-xs font-medium text-slate-600">Días que trabaja</legend>
        <div className="flex flex-wrap gap-1.5">
          {[1, 2, 3, 4, 5, 6, 0].map((d) => (
            <label key={d} className="cursor-pointer" title={R.DAY_NAMES[d]}>
              <input type="checkbox" name="workDays" value={d} defaultChecked={days.includes(d)} className="peer sr-only" />
              <span className="grid h-11 w-11 place-items-center rounded-xl border border-slate-300 bg-white font-semibold peer-checked:border-[var(--brand)] peer-checked:bg-[var(--brand)] peer-checked:text-white">{R.DAY_LETTERS[d]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Jefe (supervisor)</span>
        <select name="managerId" defaultValue={p?.managerId ?? ""} className={input}><option value="">Sin jefe</option>{all.filter((x) => x.id !== p?.id && x.active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="exempt" defaultChecked={p?.exempt} className="h-5 w-5" />No marca asistencia (directivos, externos)</label>
    </>
  );
}

function PersonDrawer({ p, all, closeHref, actor }: { p: R.Person; all: R.Person[]; closeHref: string; actor: AttActor }) {
  return (
    <Drawer title={p.name} closeHref={closeHref}>
      {issues(p).length > 0 && <Note title="Por revisar">{issues(p).join(", ")}.</Note>}
      <p className="text-sm text-slate-600">{p.position || "Sin cargo"} · {p.area || "Sin área"}{p.site ? ` · ${p.site}` : ""} · Documento {p.documentNumber ?? "sin registrar"}. Los datos de la ficha se cambian en <NextLink href={`/hr/employees/${p.id}`} className="text-[var(--ork-violet)] underline">Talento Humano</NextLink>.</p>
      <ActionForm action={saveProfileAction} className="space-y-3 rounded-2xl border border-[var(--ork-rule)] bg-white p-4">
        <input type="hidden" name="employeeId" value={p.id} />
        <h3 className="font-semibold">Turno</h3>
        <ShiftFields p={p} all={all} />
        <SubmitButton className={btn.primary}>Guardar</SubmitButton>
      </ActionForm>
      {actor.decide && (
        <ActionForm action={setPinAction} className="space-y-3 rounded-2xl border border-[var(--ork-rule)] bg-white p-4">
          <input type="hidden" name="employeeId" value={p.id} />
          <h3 className="font-semibold">PIN del kiosco</h3>
          <p className="text-sm text-slate-600">{p.hasPin ? "Ya tiene PIN. Puedes asignarle uno nuevo (si lo olvidó) o borrarlo para que cree otro en el portal." : "Aún no tiene PIN. La persona lo puede crear en el portal (Mi asistencia) o se lo asignas aquí."}</p>
          <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Nuevo PIN (4 números)</span><input name="pin" inputMode="numeric" pattern="\d{4}" maxLength={4} autoComplete="off" className={input} /></label>
          <div className="flex flex-wrap gap-2">
            <SubmitButton className={btn.secondary}>Asignar PIN</SubmitButton>
            {p.hasPin && <button name="clear" value="1" className={btn.danger}>Borrar PIN</button>}
          </div>
        </ActionForm>
      )}
      <NextLink href={`/asistencia?p=${p.id}&view=hist`} className={btn.secondary}>Ver historial</NextLink>
    </Drawer>
  );
}

/** Turno, jefe y datos de marcación de cada persona; importación de la plantilla. */
export default async function Roster({ searchParams }: PageProps<"/asistencia/personas">) {
  const { ctx, actor } = await attendancePage("decide");
  const sp = await searchParams;
  const all = await people(ctx, actor, { inactive: true });
  const active = all.filter((p) => p.active);
  const bosses = new Set(active.map((p) => p.managerId).filter(Boolean));
  const f = one(sp, "f") || "todas", q = one(sp, "q");
  const digits = q.replace(/\D/g, "");
  const list = (f === "ina" ? all.filter((p) => !p.active) : active)
    .filter((p) => f !== "rev" || issues(p).length).filter((p) => f !== "jef" || bosses.has(p.id)).filter((p) => f !== "nom" || p.exempt)
    .filter((p) => !q || norm(`${p.name} ${p.position} ${p.area}`).includes(norm(q)) || (digits.length >= 4 && (p.documentNumber ?? "").includes(digits)));
  const H = (c: Record<string, string | null>) => hrefWith("/asistencia/personas", sp, c);
  const sel = one(sp, "p") ? all.find((p) => p.id === one(sp, "p")) : null;
  return (
    <div className="space-y-5">
      <PageHeader title="Personas y turnos" subtitle="Turno, jefe y datos de marcación de cada persona." crumbs={[{ label: "Administración" }, { label: "Asistencia" }]}
        actions={<><NextLink href={H({ imp: "1", p: null })} scroll={false} className={btn.primary}>Importar plantilla de Excel</NextLink><NextLink href={H({ nueva: "1", p: null })} scroll={false} className={btn.secondary}>Agregar persona</NextLink></>} />
      <Card title={`${active.length} personas activas`}>
        <form className="mb-3 flex gap-2" action="/asistencia/personas">
          {f !== "todas" && <input type="hidden" name="f" value={f} />}
          <input type="search" name="q" defaultValue={q} placeholder="Buscar por nombre, cargo, área o cédula" aria-label="Buscar persona" className={input} />
          <button className={btn.secondary}>Buscar</button>
        </form>
        <Chips active={f} items={[["todas", "Todas"], ["rev", "Por revisar"], ["jef", "Jefes"], ["nom", "No marcan"], ["ina", "Retiradas"]].map(([k, l]) => ({ key: k, label: l, href: H({ f: k === "todas" ? null : k, p: null }) }))} />
        <ul className="mt-2 divide-y divide-slate-100">
          {list.map((p) => <PersonRow key={p.id} href={H({ p: p.id })} name={p.name} sub={`${p.position || "Sin cargo"} · ${p.area || "Sin área"} · ${R.shiftText(p.shiftStart, p.shiftEnd)}${p.managerName ? ` · Jefe: ${p.managerName}` : ""}`}
            right={p.exempt ? <Badge>No marca</Badge> : issues(p).length ? <Badge tone="amber">{issues(p)[0]}</Badge> : undefined} />)}
        </ul>
        {!list.length && <p className="py-6 text-center text-sm text-slate-500">Sin resultados.</p>}
      </Card>
      {one(sp, "imp") && <Drawer title="Importar plantilla" closeHref={H({ imp: null })}><ImportRoster /></Drawer>}
      {one(sp, "nueva") && (
        <Drawer title="Agregar persona" closeHref={H({ nueva: null })}>
          <ActionForm action={addPersonAction} className="space-y-3 rounded-2xl border border-[var(--ork-rule)] bg-white p-4">
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Nombre completo</span><input name="name" required className={input} /></label>
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Número de documento</span><input name="documentNumber" inputMode="numeric" required className={input} /></label>
            <div className="grid grid-cols-2 gap-3">
              <label><span className="mb-1 block text-xs font-medium text-slate-600">Cargo</span><input name="position" required className={input} /></label>
              <label><span className="mb-1 block text-xs font-medium text-slate-600">Área</span><input name="area" list="areas" className={input} /></label>
            </div>
            <datalist id="areas">{[...new Set(all.map((p) => p.area).filter(Boolean))].map((a) => <option key={a} value={a} />)}</datalist>
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">Sede o empresa</span><input name="site" className={input} /></label>
            <ShiftFields all={all} />
            <SubmitButton className={btn.primary}>Guardar</SubmitButton>
          </ActionForm>
        </Drawer>
      )}
      {sel && <PersonDrawer p={sel} all={all} actor={actor} closeHref={H({ p: null })} />}
    </div>
  );
}
