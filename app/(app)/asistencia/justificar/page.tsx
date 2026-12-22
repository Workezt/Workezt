import { Card, PageHeader } from "@/components/ui";
import { loadWorld, people } from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";
import { PersonPanel } from "../_person";
import { attendancePage, Chips, hrefWith, Note, one, PersonRow, StatusBadge } from "../_ui";

export const metadata = { title: "Justificar faltas" };

const TABS = [
  { key: "justificar", label: "Por justificar", help: "El jefe registra el motivo de cada falta.", keys: ["falta"] as R.StatusKey[] },
  { key: "decidir", label: "Por decidir", help: "Talento Humano revisa el motivo y decide si se paga, no se paga o es injustificada.", keys: ["rev"] as R.StatusKey[] },
  { key: "cerradas", label: "Decididas", help: "Decisiones de Talento Humano en el periodo.", keys: ["just", "injust"] as R.StatusKey[] },
];

/** Faltas: el jefe registra el motivo y Talento Humano decide. */
export default async function Justify({ searchParams }: PageProps<"/asistencia/justificar">) {
  const { ctx, actor } = await attendancePage();
  const sp = await searchParams;
  const now = new Date(), today = R.coKey(now);
  const tab = TABS.find((x) => x.key === one(sp, "tab")) ?? TABS[0];
  const from = `${R.addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`; // desde el 1 del mes anterior
  const list = await people(ctx, actor, { since: from });
  const w = await loadWorld(ctx, list.map((p) => p.id), from, today);
  const all = R.absences(w, list, from, today, now);
  const of = (keys: R.StatusKey[]) => all.filter((x) => keys.includes(x.s.k));
  const rows = of(tab.keys);
  const H = (c: Record<string, string | null>) => hrefWith("/asistencia/justificar", sp, c);
  return (
    <div className="space-y-5">
      <PageHeader title="Justificar" subtitle="Motivos y decisiones de cada falta. Injustificada o justificada sin pago: el día se descuenta en la nómina." crumbs={[{ label: "Administración" }, { label: "Asistencia" }]} />
      <Chips active={tab.key} items={TABS.map((x) => ({ key: x.key, label: `${x.label} · ${of(x.keys).length}`, href: hrefWith("/asistencia/justificar", {}, { tab: x.key }) }))} />
      {!w.cfg.startDate && <Note tone="info" title="La marcación aún no empieza">Cuando Talento Humano elija la fecha de inicio, las faltas aparecerán aquí.</Note>}
      <Card>
        <p className="mb-2 text-sm text-slate-500">{tab.help} Desde el {R.longDay(from).toLowerCase()}.</p>
        <ul className="divide-y divide-slate-100">
          {rows.map((x) => (
            <PersonRow key={x.p.id + x.f} href={H({ p: x.p.id, pd: x.f, view: null })} name={x.p.name}
              sub={`${R.shortDay(x.f)} · ${R.shiftText(x.p.shiftStart, x.p.shiftEnd)} · ${R.returned(x.s) ? `Devuelta: ${x.s.case?.decisionNote}` : x.s.case?.motive ?? (x.p.managerName || "Sin jefe")}`}
              right={<StatusBadge s={x.s} />} />
          ))}
        </ul>
        {!rows.length && <p className="py-6 text-center text-sm text-slate-500">No hay casos aquí.</p>}
      </Card>
      {one(sp, "p") && <PersonPanel ctx={ctx} actor={actor} employeeId={one(sp, "p")} f={R.isKey(one(sp, "pd")) ? one(sp, "pd") : today} view={one(sp, "view")}
        closeHref={H({ p: null, pd: null, view: null })} hrefFor={(c) => H(c)} />}
    </div>
  );
}
