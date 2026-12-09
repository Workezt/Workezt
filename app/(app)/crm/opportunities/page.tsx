import Link from "@/components/plink";
import { nowMs } from "@/lib/ui/clock";
import { requireModule } from "@/lib/core/context";
import { getWorkflow } from "@/lib/core/workflow";
import { orgUsers } from "@/lib/core/members";
import { plain } from "@/lib/core/entities";
import { btn, Card, Empty, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money, date } from "@/lib/ui/format";
import { CLOSED, crmConfig, probabilityOf, weightedOf } from "@/lib/apps/crm-pipeline";
import { allowedMoves, nextActivities, stageColumns } from "../_ui/data";
import { LeadForm } from "../_ui/lead-form";
import { PipelineBoard, type BoardCard } from "./board";
import { crmOwnId, opportunityScope } from "@/lib/apps/crm";

export const metadata = { title: "Pipeline" };
const DAY = 86_400_000;

/** Pipeline = etapas del workflow "opportunity" (Builder) con probabilidad, ponderado y seguimiento. */
export default async function Opportunities({ searchParams }: PageProps<"/crm/opportunities">) {
  const ctx = await requireModule("crm", "crm.opportunities.read");
  const params = await searchParams;
  const str = (k: string) => (typeof params[k] === "string" ? (params[k] as string).trim().slice(0, 120) : "");
  const q = str("q"), owner = str("responsable"), view = str("vista") === "lista" ? "lista" : "tablero", tag = str("etiqueta"), closed = str("cerradas") === "1", source = str("origen");
  const wf = await getWorkflow(ctx.db, "opportunity");
  if (!wf) return <Empty title="No hay pipeline configurado">Configúralo en Builder → Flujos.</Empty>;
  const match = { contains: q, mode: "insensitive" as const };
  const recent = new Date(nowMs() - 30 * DAY);
  const [opps, users, cfg] = await Promise.all([
    ctx.db.opportunity.findMany({
      where: {
        kind: "OPPORTUNITY",
        ...opportunityScope(ctx),
        ...(owner === "mine" ? { ownerId: ctx.user.id } : owner === "unassigned" ? { ownerId: null } : owner ? { ownerId: owner } : {}),
        ...(q && { OR: [{ title: match }, { customer: { name: match } }, { companyName: match }, { contactName: match }] }),
        ...(tag && { tags: { has: tag } }),
        ...(source && { source }),
        // Cerradas: solo las de los últimos 30 días, salvo que se pidan todas
        ...(closed ? {} : { OR: [{ status: { notIn: CLOSED } }, { wonAt: { gte: recent } }, { lostAt: { gte: recent } }] }),
      },
      include: { customer: { select: { name: true } } },
      orderBy: [{ priority: "desc" }, { amount: "desc" }, { id: "asc" }],
      take: 500,
    }),
    orgUsers(ctx),
    crmConfig(ctx),
  ]);
  const um = new Map(users.map((u) => [u.id, u.name]));
  const canWrite = ctx.can("crm.opportunities.write");
  const next = await nextActivities(ctx, opps.map((o) => o.id));
  const sample = Object.fromEntries(opps.map((o) => [o.status, plain(o)]));
  const allowed = canWrite ? await allowedMoves(ctx, sample) : {};
  const now = nowMs();
  const cards: BoardCard[] = opps.map((o) => ({
    id: o.id, title: o.title, customer: o.customer?.name ?? (o.companyName || o.contactName || "Sin cliente"), amount: Number(o.amount), weighted: weightedOf(o, cfg),
    probability: probabilityOf(o, cfg), owner: o.ownerId ? um.get(o.ownerId) ?? "—" : "Sin asignar", priority: o.priority, tags: o.tags, status: o.status,
    next: next.get(o.id) ?? null, stale: !CLOSED.includes(o.status) && now - o.lastActivityAt.getTime() > cfg.staleDays * DAY,
    closeLabel: o.expectedClose && !CLOSED.includes(o.status) ? date(o.expectedClose) : "", closeLate: !!o.expectedClose && o.expectedClose.getTime() < now && !CLOSED.includes(o.status),
  }));
  const open = opps.filter((o) => !CLOSED.includes(o.status));
  const tags = [...new Set(opps.flatMap((o) => o.tags))].sort();
  const qs = (patch: Record<string, string>) => { const p = new URLSearchParams(Object.entries({ q, responsable: owner, vista: view, etiqueta: tag, cerradas: closed ? "1" : "", origen: source, ...patch }).filter(([, v]) => v)); return `/crm/opportunities${p.size ? `?${p}` : ""}`; };

  return (
    <>
      <PageHeader title="Pipeline" subtitle={`${open.length} abiertas · ${money(open.reduce((s, o) => s + Number(o.amount), 0), ctx.org.currency)} · ponderado ${money(open.reduce((s, o) => s + weightedOf(o, cfg), 0), ctx.org.currency)}`}
        actions={<div className="flex gap-1 rounded-full border border-[var(--ork-rule)] p-0.5 text-sm">
          <Link href={qs({ vista: "" })} className={`rounded-full px-3 py-1 ${view === "tablero" ? "bg-[var(--ork-purple)] text-white" : ""}`}>Tablero</Link>
          <Link href={qs({ vista: "lista" })} className={`rounded-full px-3 py-1 ${view === "lista" ? "bg-[var(--ork-purple)] text-white" : ""}`}>Lista</Link>
        </div>} />
      <form className="mb-4 flex flex-wrap items-end gap-3">
        <input type="hidden" name="vista" value={view === "lista" ? "lista" : ""} />
        <Field label="Buscar"><input type="search" name="q" maxLength={120} defaultValue={q} placeholder="Título, cliente o contacto" className={input} /></Field>
        <Field label="Responsable"><select name="responsable" defaultValue={owner} className={input}>
          <option value="">Todos</option><option value="mine">Mis oportunidades</option><option value="unassigned">Sin asignar</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select></Field>
        <Field label="Origen"><select name="origen" defaultValue={source} className={input}><option value="">Todos</option>{cfg.sources.map((s) => <option key={s}>{s}</option>)}</select></Field>
        {tags.length > 0 && <Field label="Etiqueta"><select name="etiqueta" defaultValue={tag} className={input}><option value="">Todas</option>{tags.map((t) => <option key={t}>{t}</option>)}</select></Field>}
        <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="cerradas" value="1" defaultChecked={closed} /> Incluir cerradas antiguas</label>
        <button className={btn.primary}>Filtrar</button>
        {(q || owner || tag || closed || source) && <Link href={view === "lista" ? "/crm/opportunities?vista=lista" : "/crm/opportunities"} className={btn.secondary}>Limpiar</Link>}
      </form>
      {canWrite && (
        <details className="mb-6 rounded-2xl border border-[var(--ork-rule)] bg-white">
          <summary className="cursor-pointer px-5 py-3 text-sm font-medium">+ Nueva oportunidad</summary>
          <div className="border-t border-[var(--ork-rule)] p-5"><LeadForm kind="OPPORTUNITY" users={crmOwnId(ctx) ? users.filter((u) => u.id === ctx.user.id) : users} sources={cfg.sources} me={ctx.user.id} /></div>
        </details>
      )}
      {opps.length === 0 ? (
        <Empty title={q || owner || tag || source ? "Nada coincide con el filtro" : "Tu pipeline está vacío"}>
          {q || owner || tag || source ? "Prueba con otros filtros." : <>Crea tu primera oportunidad arriba, o registra <Link href="/crm/leads" className="underline">prospectos</Link> y conviértelos cuando estén calificados. Los formularios del sitio web también crean prospectos.</>}
        </Empty>
      ) : view === "tablero" ? (
        <PipelineBoard key={cards.map((c) => c.id + c.status).join()} columns={stageColumns(wf, cfg)} cards={cards} allowed={allowed} lostReasons={cfg.lostReasons} canWrite={canWrite} />
      ) : (
        <Card padded={false}>
          <Table head={["Oportunidad", "Cliente", "Etapa", "Valor", "Prob.", "Ponderado", "Cierre", "Próxima actividad", "Responsable"]} right={[3, 4, 5]}>
            {cards.map((c) => (
              <tr key={c.id} className="border-t border-stone-100">
                <td className={td}><Link href={`/crm/opportunities/${c.id}`} className="font-medium hover:underline">{c.title}</Link>{c.priority > 0 && <span className="ml-1 text-amber-500">{"★".repeat(c.priority)}</span>}</td>
                <td className={td}>{c.customer}</td>
                <td className={td}>{wf.states.find((s) => s.key === c.status)?.label ?? c.status}</td>
                <td className={`${td} text-right tabular-nums`}>{money(c.amount, ctx.org.currency)}</td>
                <td className={`${td} text-right tabular-nums`}>{c.probability} %</td>
                <td className={`${td} text-right tabular-nums`}>{money(c.weighted, ctx.org.currency)}</td>
                <td className={`${td} ${c.closeLate ? "text-rose-600" : ""}`}>{c.closeLabel || "—"}</td>
                <td className={`${td} ${c.next?.late ? "text-rose-600" : ""}`}>{c.next ? `${c.next.when} · ${c.next.label}` : CLOSED.includes(c.status) ? "—" : <span className="text-amber-700">Sin seguimiento</span>}</td>
                <td className={td}>{c.owner}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </>
  );
}
