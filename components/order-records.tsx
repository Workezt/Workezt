import Link from "@/components/plink";
import { Badge, btn, Card } from "@/components/ui";
import { chainObjects, recordsOfOrder } from "@/lib/apps/custom-chain";
import type { OrgContext } from "@/lib/core/context";
import { getWorkflow } from "@/lib/core/workflow";
import { num } from "@/lib/ui/format";

/** En un pedido: los registros del Builder ligados a él y un botón por renglón para crear el que falte. */
export async function OrderRecords({ ctx, order }: { ctx: OrgContext; order: { id: string; status: string; lines: { id: string; productId: string | null; kind: string; description: string; quantity: unknown }[] } }) {
  const objects = (await chainObjects(ctx)).filter((o) => o.chain.orderField && ctx.can(`custom.${o.ent.key}.read`));
  const rows = await Promise.all(objects.map(async (o) => ({ o, records: await recordsOfOrder(ctx, o, order.id), wf: await getWorkflow(ctx.db, `x:${o.ent.key}`) })));
  const lines = order.lines.filter((l) => l.kind === "PRODUCT" && l.productId);
  return rows.map(({ o, records, wf }) => {
    const canCreate = order.status !== "canceled" && ctx.can(`custom.${o.ent.key}.write`);
    if (!records.length && !canCreate) return null;
    const create = `/x/${o.ent.key}/new?pedido=${order.id}`;
    return (
      <Card key={o.ent.id} title={o.ent.labelPlural}>
        <div className="space-y-2 text-sm">
          {records.map((r) => { const s = wf?.states.find((x) => x.key === r.status); return <p key={r.id}><Link href={`/x/${o.ent.key}/${r.id}`} className="font-mono text-xs font-semibold text-[var(--ork-violet)] underline">{r.number}</Link> <Badge tone={s?.color ?? "slate"}>{s?.label ?? r.status}</Badge></p>; })}
          {!records.length && <p className="text-slate-500">Este pedido todavía no tiene.</p>}
        </div>
        {canCreate && (
          <ul className="mt-4 space-y-2 border-t border-slate-100 pt-3 text-sm">
            {(o.chain.productField ? lines : []).map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0">{l.description} · {num(l.quantity)}</span>
                <Link href={`${create}&linea=${l.id}`} aria-label={`Crear ${o.ent.label} para ${l.description}`} className={btn.small}>Crear {o.ent.label}</Link>
              </li>
            ))}
            {(!o.chain.productField || !lines.length) && <li><Link href={create} className={btn.small}>Crear {o.ent.label}</Link></li>}
          </ul>
        )}
      </Card>
    );
  });
}

/** Aviso de que algo está retenido hasta que se libere un registro. */
export function HoldNotice({ text }: { text: string | null }) {
  return text ? <p role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{text}.</p> : null;
}
