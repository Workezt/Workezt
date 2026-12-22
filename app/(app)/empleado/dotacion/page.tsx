import { Badge, btn, Card, Empty, PageHeader } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";
import { loadBoard, pickPeriod } from "@/lib/apps/dotacion/engine";
import { CUT_LABEL, ENTITLEMENT, periodLabel } from "@/lib/apps/dotacion/rules";
import { NoProfile, portal } from "../_me";

export const metadata = { title: "Mi dotación" };

const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Mis tallas, si me corresponde dotación en el periodo y mis entregas con su acta. */
export default async function MyDotacion() {
  const { ctx, me } = await portal();
  if (!me) return <NoProfile title="Mi dotación" />;
  if (!ctx.hasModule("dotacion")) return <><PageHeader title="Mi dotación" /><Empty title="La dotación no está activa en tu empresa." /></>;
  const { period } = await pickPeriod(ctx);
  if (!period) return <><PageHeader title="Mi dotación" /><Empty title="Talento Humano aún no ha preparado la dotación." /></>;
  const board = await loadBoard(ctx, period.id);
  const p = board.people.find((x) => x.id === me.id);
  const [deliveries, periods] = await Promise.all([
    ctx.db.dotacionDelivery.findMany({ where: { employeeId: me.id, canceledAt: null }, orderBy: { deliveredAt: "desc" }, take: 50 }),
    ctx.db.dotacionPeriod.findMany(),
  ]);
  const lines = deliveries.length ? await ctx.db.dotacionDeliveryLine.findMany({ where: { deliveryId: { in: deliveries.map((d) => d.id) } } }) : [];
  const P = new Map(periods.map((x) => [x.id, x]));
  const name = (id: string) => board.itemMap.get(id)?.name ?? "Prenda";

  return (
    <>
      <PageHeader title="Mi dotación" subtitle="Tus prendas y tallas, si te corresponde dotación en este periodo y las actas de lo que has recibido." />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title={periodLabel(period)}>
            {!p ? <p className="text-sm text-slate-500">Tu ficha no está activa.</p> : (
              <div className="space-y-2 text-sm">
                <div className="flex flex-wrap gap-2"><Badge tone={ENTITLEMENT[p.right].tone}>{ENTITLEMENT[p.right].label}</Badge><Badge tone={p.receives ? "emerald" : "slate"}>{p.receives ? "Recibes en este periodo" : "No recibes en este periodo"}</Badge></div>
                <p className="text-slate-600">La entrega de ley es a más tardar el {longDay(board.deadline)}.{p.receives ? ` Has recibido ${p.progress.done} de ${p.progress.total} prendas.` : ""}</p>
                {p.decision?.reason && !p.receives && <p className="text-slate-600">Motivo: {p.decision.reason}</p>}
              </div>
            )}
          </Card>
          <Card title="Mis entregas" padded={false}>
            {deliveries.length === 0 ? <p className="px-5 py-6 text-sm text-slate-400">Aún no has recibido dotación.</p> : (
              <ul className="divide-y divide-slate-100">
                {deliveries.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                    <div>
                      <p className="font-medium text-slate-900">{d.type === "EXCHANGE" ? "Cambio de talla" : "Entrega"} {d.number} · {P.get(d.periodId) ? periodLabel(P.get(d.periodId)!) : ""}</p>
                      <p className="text-slate-500">{dateTime(d.deliveredAt)} · {lines.filter((l) => l.deliveryId === d.id).map((l) => `${name(l.itemId)}${l.cut ? ` ${CUT_LABEL[l.cut]}` : ""} ${l.size}${l.qty > 1 ? ` × ${l.qty}` : ""}`).join(", ")}</p>
                    </div>
                    {d.type === "DELIVERY" && <a href={`/print/dotacion/${d.id}`} target="_blank" rel="noreferrer" className={btn.small}>Acta</a>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <Card title="Mis tallas">
          {!p?.kit.length ? <p className="text-sm text-slate-400">Aún no tienes prendas asignadas.</p> : (
            <ul className="divide-y divide-slate-100 text-sm">
              {p.kit.map((k) => <li key={k.itemId} className="flex justify-between py-2"><span>{name(k.itemId)}{k.qty > 1 ? ` × ${k.qty}` : ""}</span><b>{k.size || "Por confirmar"}</b></li>)}
            </ul>
          )}
          <p className="mt-3 text-xs text-slate-500">Si alguna talla cambió, avísale a Talento Humano antes de la entrega.</p>
        </Card>
      </div>
    </>
  );
}
