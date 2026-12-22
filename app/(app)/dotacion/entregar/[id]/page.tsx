import NextLink from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { SignatureField } from "@/components/signature-field";
import { Badge, btn, Card, Field, input } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";
import { currentSizes } from "@/lib/apps/dotacion/engine";
import { CUT_LABEL, cutFor, ENTITLEMENT, key, periodLabel, sizeOrder } from "@/lib/apps/dotacion/rules";
import { cancelDeliveryAction, decideAction, deliverAction, exchangeAction } from "../../actions";
import { canDeliver, canWrite, dotacionPage, Header, longDay, Note, ProgressBadge, type SP } from "../../_ui";

export const metadata = { title: "Entrega de dotación" };

export default async function DeliverPerson({ params, searchParams }: PageProps<"/dotacion/entregar/[id]">) {
  const { id } = await params;
  const sp: SP = await searchParams;
  const { ctx, period, board } = await dotacionPage(sp);
  if (!period || !board) notFound();
  const p = board.people.find((x) => x.id === id);
  if (!p) notFound();
  const closed = !!period.closedAt, deliverOk = canDeliver(ctx) && !closed, w = canWrite(ctx) && !closed;
  const mine = board.deliveries.filter((d) => d.employeeId === id).reverse();
  const linesOf = (deliveryId: string) => board.lines.filter((l) => l.deliveryId === deliveryId);
  const name = (itemId: string) => board.itemMap.get(itemId)?.name ?? "Prenda";
  const current = await currentSizes(ctx, period.id, id);
  const right = ENTITLEMENT[p.right];
  const kv: [string, string | null][] = [
    ["Cédula", p.document], ["Cargo", p.position], ["Área", p.department], ["Sede", p.site], ["Ingreso", p.hireDate ? longDay(p.hireDate) : null], ["Periodo", periodLabel(period)],
  ];
  const allSizes = [...new Set([...board.itemMap.values()].flatMap((i) => i.sizes))].sort((a, b) => sizeOrder(a) - sizeOrder(b));

  return (
    <>
      <Header title={p.name} subtitle="Marca lo que recibe, revisa la talla y recoge su firma."
        actions={<>
          <NextLink href={`/dotacion/personas/${id}?p=${period.id}`} className={btn.secondary}>Ver ficha y tallas</NextLink>
          <NextLink href={`/dotacion/entregar?p=${period.id}`} className={btn.secondary}>Volver</NextLink>
        </>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Badge tone={right.tone}>{right.label}</Badge>
        <ProgressBadge p={p.progress} />
        {closed && <Badge>Periodo cerrado</Badge>}
      </div>
      <Card className="mb-4">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
          {kv.map(([k, v]) => <div key={k}><dt className="text-xs font-medium text-slate-500">{k}</dt><dd className="text-slate-900">{v || "—"}</dd></div>)}
        </dl>
      </Card>
      {!p.receives && (
        <Note tone="info" title="No recibe en este periodo">
          {p.decision?.reason || (p.kit.length ? right.hint : "No tiene prendas asignadas. Agrégalas en su ficha.")}
        </Note>
      )}
      {p.receives && p.notes.length > 0 && <Note tone="warn" title="Por revisar">{p.notes.join(", ")}.</Note>}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          {p.pending.length > 0 && (
            <Card title="Prendas por entregar">
              {deliverOk ? (
                <ActionForm action={deliverAction} className="space-y-4">
                  <input type="hidden" name="periodId" value={period.id} /><input type="hidden" name="employeeId" value={id} />
                  <ul className="divide-y divide-slate-100">
                    {p.pending.map((x) => {
                      const it = board.itemMap.get(x.itemId)!;
                      const cut = cutFor(it.hasCut, p.sex);
                      const have = (s: string) => board.stock.get(key(x.itemId, cut, s)) ?? 0;
                      return (
                        <li key={x.itemId} className="grid grid-cols-[24px_minmax(0,1fr)_120px] items-center gap-3 py-2.5">
                          <input type="checkbox" name="on" value={x.itemId} id={`on-${x.itemId}`} defaultChecked={!!x.size && cut !== "?"} className="h-5 w-5 accent-[var(--ork-violet)]" />
                          <label htmlFor={`on-${x.itemId}`} className="text-sm text-slate-900">
                            {it.name}{cut && cut !== "?" ? ` ${CUT_LABEL[cut]}` : ""}{x.qty > 1 ? ` × ${x.qty}` : ""}
                            <small className={`block ${cut === "?" ? "text-rose-600" : "text-slate-500"}`}>
                              {cut === "?" ? "Falta el sexo en su ficha para saber el corte" : x.size ? (have(x.size) >= x.qty ? `${have(x.size)} en bodega en talla ${x.size}` : `No alcanza en bodega en talla ${x.size} (hay ${have(x.size)})`) : "Falta la talla"}
                            </small>
                          </label>
                          <input type="hidden" name={`qty.${x.itemId}`} value={x.qty} />
                          <select name={`size.${x.itemId}`} defaultValue={x.size} aria-label={`Talla de ${it.name}`} className={input}>
                            <option value="">Talla</option>
                            {it.sizes.map((s) => <option key={s} value={s}>{s}{cut !== "?" ? ` · ${have(s)}` : ""}</option>)}
                          </select>
                        </li>
                      );
                    })}
                  </ul>
                  <p className="text-xs text-slate-500">Junto a cada talla: unidades en la bodega de Dotación. Si entrega otra talla, su ficha queda con la nueva.</p>
                  <SignatureField name="signature" label="Firma de quien recibe" />
                  <label className="flex min-h-11 items-center gap-3 text-sm text-slate-800"><input type="checkbox" name="paper" className="h-5 w-5 accent-[var(--ork-violet)]" />Firmó el acta en papel</label>
                  <Field label="Observación"><input name="note" className={input} maxLength={500} /></Field>
                  <SubmitButton className={btn.primary} pendingText="Registrando…">Registrar entrega</SubmitButton>
                </ActionForm>
              ) : (
                <ul className="text-sm">{p.pending.map((x) => <li key={x.itemId}>{name(x.itemId)} · talla {x.size || "por confirmar"}{x.qty > 1 ? ` × ${x.qty}` : ""}</li>)}</ul>
              )}
            </Card>
          )}
          {p.receives && !p.pending.length && <Note tone="ok" title="Entrega completa">Recibió todas sus prendas de {periodLabel(period).toLowerCase()}.</Note>}
          {deliverOk && current.size > 0 && (
            <Card title="Cambiar una talla ya entregada">
              <ActionForm action={exchangeAction} className="space-y-3">
                <input type="hidden" name="periodId" value={period.id} /><input type="hidden" name="employeeId" value={id} />
                <Field label="Prenda">
                  <select name="itemId" className={input}>{[...current].map(([itemId, c]) => <option key={itemId} value={itemId}>{name(itemId)}, talla {c.size}</option>)}</select>
                </Field>
                <Field label="Talla nueva"><input name="size" list="dot-sizes" required autoComplete="off" className={input} /></Field>
                <datalist id="dot-sizes">{allSizes.map((s) => <option key={s} value={s} />)}</datalist>
                <Field label="Observación"><input name="note" className={input} maxLength={500} /></Field>
                <SubmitButton className={btn.secondary}>Registrar cambio</SubmitButton>
              </ActionForm>
            </Card>
          )}
          {w && (p.kit.length > 0) && (
            <Card title="Decisión de Talento Humano">
              <ActionForm action={decideAction} className="space-y-3">
                <input type="hidden" name="periodId" value={period.id} /><input type="hidden" name="employeeId" value={id} />
                {p.receives ? <>
                  <input type="hidden" name="value" value="0" />
                  <Field label="Motivo para que no reciba en este periodo"><input name="reason" required className={input} placeholder="Ej. licencia, ya recibió en otra empresa del grupo" /></Field>
                  <SubmitButton className={btn.secondary}>No recibe en este periodo</SubmitButton>
                </> : <>
                  <input type="hidden" name="value" value="1" />
                  <SubmitButton className={btn.secondary}>Incluir en este periodo</SubmitButton>
                </>}
              </ActionForm>
              {p.decision && (
                <ActionForm action={decideAction} className="mt-2">
                  <input type="hidden" name="periodId" value={period.id} /><input type="hidden" name="employeeId" value={id} /><input type="hidden" name="value" value="" />
                  <SubmitButton className={btn.ghost}>Quitar la decisión y volver a la regla</SubmitButton>
                </ActionForm>
              )}
            </Card>
          )}
        </div>

        <Card title="Entregas registradas" padded={false}>
          {mine.length === 0 ? <p className="px-5 py-6 text-sm text-slate-400">Aún no hay entregas en este periodo.</p> : (
            <ul className="divide-y divide-slate-100">
              {mine.map((d) => (
                <li key={d.id} className={`px-5 py-3 text-sm ${d.canceledAt ? "opacity-60" : ""}`}>
                  <p><b>{d.type === "EXCHANGE" ? "Cambio de talla" : "Entrega"} {d.number}</b> · {dateTime(d.deliveredAt)}{d.canceledAt && <> · <Badge tone="rose">Anulada</Badge></>}</p>
                  <p className="text-slate-700">
                    {linesOf(d.id).map((l) => `${name(l.itemId)}${l.cut ? ` ${CUT_LABEL[l.cut]}` : ""} ${l.size}${l.qty > 1 ? ` × ${l.qty}` : ""}${l.returnedSize ? ` (devolvió la ${l.returnedSize})` : ""}`).join(", ")}
                  </p>
                  {d.note && <p className="text-slate-500">{d.note}</p>}
                  <p className="text-xs text-slate-500">{d.canceledAt ? `Anulada: ${d.cancelReason}` : d.type === "EXCHANGE" ? "Cambio" : d.signatureFileId ? "Firmada en pantalla" : "Firmada en papel"}</p>
                  {!d.canceledAt && (
                    <div className="mt-2 flex flex-wrap items-start gap-2">
                      {d.type === "DELIVERY" && <a href={`/print/dotacion/${d.id}`} target="_blank" rel="noreferrer" className={btn.small}>Acta en PDF</a>}
                      {deliverOk && (
                        <details>
                          <summary className={`${btn.small} cursor-pointer list-none text-rose-700`}>Anular</summary>
                          <ActionForm action={cancelDeliveryAction} className="mt-2 flex gap-2">
                            <input type="hidden" name="id" value={d.id} />
                            <input name="reason" required placeholder="Motivo" className={input} />
                            <SubmitButton className={btn.danger} pendingText="…">Confirmar</SubmitButton>
                          </ActionForm>
                        </details>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
