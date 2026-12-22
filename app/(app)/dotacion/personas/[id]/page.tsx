import NextLink from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { ENTITLEMENT, periodLabel, threeMonthsFrom } from "@/lib/apps/dotacion/rules";
import { saveKitAction } from "../../actions";
import { canWrite, dotacionPage, Header, longDay, N, Note, type SP } from "../../_ui";

export const metadata = { title: "Ficha de dotación" };

export default async function PersonKit({ params, searchParams }: PageProps<"/dotacion/personas/[id]">) {
  const { id } = await params;
  const sp: SP = await searchParams;
  const { ctx, period, board } = await dotacionPage(sp);
  if (!period || !board) notFound();
  const p = board.people.find((x) => x.id === id);
  if (!p) notFound();
  const w = canWrite(ctx);
  const items = [...board.itemMap.values()];
  const active = items.filter((i) => i.active && !p.kit.some((k) => k.itemId === i.id));
  const right = ENTITLEMENT[p.right];
  const seeSalary = ctx.can("hr.payroll.read") || ctx.can("hr.payroll.write");
  const history = await ctx.db.dotacionDelivery.findMany({ where: { employeeId: id, canceledAt: null, type: "DELIVERY" }, orderBy: { deliveredAt: "desc" }, take: 30 });
  const periods = new Map((await ctx.db.dotacionPeriod.findMany()).map((x) => [x.id, x]));

  return (
    <>
      <Header title={p.name} subtitle="Prendas y tallas que recibe en cada entrega, y su derecho en el periodo."
        actions={<>
          <NextLink href={`/dotacion/entregar/${id}?p=${period.id}`} className={btn.primary}>Ver entregas</NextLink>
          {ctx.hasModule("hr") && ctx.can("hr.employees.read") && <NextLink href={`/hr/employees/${id}`} className={btn.secondary}>Ficha en Talento Humano</NextLink>}
        </>} />
      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-3">
          {p.notes.length > 0 && <Note tone="warn" title="Por revisar">{p.notes.join(", ")}.</Note>}
          <Card title="Prendas y tallas">
            {w ? (
              <ActionForm action={saveKitAction} className="space-y-4">
                <input type="hidden" name="employeeId" value={id} />
                {p.kit.length === 0 && <p className="text-sm text-slate-400">Aún no tiene prendas asignadas.</p>}
                <ul className="divide-y divide-slate-100">
                  {p.kit.map((k, i) => {
                    const it = board.itemMap.get(k.itemId)!;
                    return (
                      <li key={k.itemId} className="grid grid-cols-[minmax(0,1fr)_100px_70px_auto] items-center gap-2 py-2">
                        <input type="hidden" name="row" value={i} /><input type="hidden" name={`item.${i}`} value={k.itemId} />
                        <span className="text-sm font-medium text-slate-900">{it.name}{it.hasCut ? <small className="block font-normal text-slate-500">Corte según el sexo</small> : null}</span>
                        <select name={`size.${i}`} defaultValue={k.size} aria-label={`Talla de ${it.name}`} className={input}><option value="">Talla</option>{it.sizes.map((s) => <option key={s}>{s}</option>)}</select>
                        <input type="number" name={`qty.${i}`} min={1} max={20} defaultValue={k.qty} aria-label={`Cantidad de ${it.name}`} className={input} />
                        <label className="flex items-center gap-1 text-xs text-slate-500"><input type="checkbox" name={`remove.${i}`} className="h-4 w-4" />Quitar</label>
                      </li>
                    );
                  })}
                </ul>
                {active.length > 0 && (
                  <div className="grid grid-cols-[minmax(0,1fr)_100px_70px] items-end gap-2 rounded-xl bg-slate-50 p-3">
                    <Field label="Agregar prenda"><select name="add.item" className={input}><option value="">Elegir prenda</option>{active.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></Field>
                    <Field label="Talla"><input name="add.size" className={input} placeholder="M, 32…" /></Field>
                    <Field label="Cant."><input type="number" name="add.qty" min={1} max={20} defaultValue={1} className={input} /></Field>
                  </div>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Sexo, para el corte de las prendas">
                    <select name="sex" defaultValue={p.sex ?? ""} className={input}><option value="">Sin definir</option><option value="F">Mujer</option><option value="M">Hombre</option><option value="X">Otro</option></select>
                  </Field>
                  <Field label="Sede"><input name="site" defaultValue={p.site ?? ""} className={input} /></Field>
                </div>
                <SubmitButton className={btn.primary}>Guardar</SubmitButton>
              </ActionForm>
            ) : (
              <ul className="text-sm">{p.kit.map((k) => <li key={k.itemId}>{board.itemMap.get(k.itemId)?.name} · talla {k.size || "por confirmar"}{k.qty > 1 ? ` × ${k.qty}` : ""}</li>)}</ul>
            )}
          </Card>
        </div>
        <div className="space-y-6 lg:col-span-2">
          <Card title={`Derecho en ${periodLabel(period).toLowerCase()}`}>
            <div className="space-y-2 text-sm">
              <Badge tone={right.tone}>{right.label}</Badge>
              <p className="text-slate-600">{right.hint}.</p>
              <p className="text-slate-600">{p.receives ? "Recibe en este periodo." : "No recibe en este periodo."}{p.decision ? ` Decisión de Talento Humano${p.decision.reason ? `: ${p.decision.reason}` : ""}.` : ""}</p>
              <dl className="grid grid-cols-2 gap-2 pt-2">
                <div><dt className="text-xs text-slate-500">Ingreso</dt><dd>{p.hireDate ? longDay(p.hireDate) : "Sin dato"}</dd></div>
                <div><dt className="text-xs text-slate-500">Cumple 3 meses</dt><dd>{p.hireDate ? longDay(threeMonthsFrom(p.hireDate)) : "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Salario</dt><dd>{p.salary == null ? "Sin dato" : seeSalary ? money(p.salary) : p.salary <= 2 * board.smmlv ? "Hasta 2 salarios mínimos" : "Más de 2 salarios mínimos"}</dd></div>
                <div><dt className="text-xs text-slate-500">Tope (2 SMMLV)</dt><dd>{money(2 * board.smmlv)}</dd></div>
              </dl>
              <p className="pt-2 text-xs text-slate-500">El salario, el ingreso, el cargo y la cédula se corrigen en la ficha de Talento Humano.</p>
            </div>
          </Card>
          <Card title="Entregas anteriores" padded={false}>
            {history.length === 0 ? <p className="px-5 py-6 text-sm text-slate-400">Sin entregas.</p> : (
              <ul className="divide-y divide-slate-100">
                {history.map((d) => (
                  <li key={d.id} className="flex items-center justify-between px-5 py-2.5 text-sm">
                    <span>{d.number} · {periods.get(d.periodId) ? periodLabel(periods.get(d.periodId)!) : ""}</span>
                    <a href={`/print/dotacion/${d.id}`} target="_blank" rel="noreferrer" className={btn.small}>Acta</a>
                  </li>
                ))}
              </ul>
            )}
            <p className="px-5 pb-3 text-xs text-slate-400">{N(history.length)} entregas en total</p>
          </Card>
        </div>
      </div>
    </>
  );
}
