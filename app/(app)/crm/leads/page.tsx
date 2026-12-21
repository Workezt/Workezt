import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgUsers } from "@/lib/core/members";
import { Badge, btn, Card, Empty, Field, input, PageHeader, Table, td } from "@/components/ui";
import { ago, money } from "@/lib/ui/format";
import { CLOSED, crmConfig } from "@/lib/apps/crm-pipeline";
import { nextActivities } from "../_ui/data";
import { LeadForm } from "../_ui/lead-form";
import { crmOwnId, opportunityScope } from "@/lib/apps/crm";

export const metadata = { title: "Prospectos" };

/** Prospectos: contactos aún sin calificar. Se califican (convertir → pipeline) o se descartan con motivo. */
export default async function Leads({ searchParams }: PageProps<"/crm/leads">) {
  const ctx = await requireModule("crm", "crm.opportunities.read");
  const params = await searchParams;
  const str = (k: string) => (typeof params[k] === "string" ? (params[k] as string).trim().slice(0, 120) : "");
  const q = str("q"), owner = str("responsable"), source = str("origen"), state = str("estado");
  const match = { contains: q, mode: "insensitive" as const };
  const [leads, users, cfg] = await Promise.all([
    ctx.db.opportunity.findMany({
      where: {
        kind: "LEAD",
        ...opportunityScope(ctx),
        status: state === "descartados" ? "lost" : { notIn: CLOSED },
        ...(owner === "mine" ? { ownerId: ctx.user.id } : owner === "unassigned" ? { ownerId: null } : owner ? { ownerId: owner } : {}),
        ...(source && { source }),
        ...(q && { OR: [{ title: match }, { companyName: match }, { contactName: match }, { email: match }, { phone: match }, { city: match }, { campaign: match }, { taxId: { contains: q.replace(/[\s.]/g, "").toUpperCase() } }] }),
      },
      include: { customer: { select: { name: true } } },
      orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
      take: 300,
    }),
    orgUsers(ctx),
    crmConfig(ctx),
  ]);
  const um = new Map(users.map((u) => [u.id, u.name]));
  const next = await nextActivities(ctx, leads.map((l) => l.id));
  const canWrite = ctx.can("crm.opportunities.write");

  return (
    <>
      <PageHeader title="Prospectos" subtitle={cfg.useLeads ? "Contactos por calificar. Ábrelos para convertirlos en oportunidad o descartarlos." : "Los prospectos están desactivados en Configuración: lo nuevo entra directo al pipeline."} />
      <form className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="Buscar"><input type="search" name="q" defaultValue={q} placeholder="Nombre, empresa, correo o teléfono" className={input} /></Field>
        <Field label="Responsable"><select name="responsable" defaultValue={owner} className={input}>
          <option value="">Todos</option><option value="mine">Mis prospectos</option><option value="unassigned">Sin asignar</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select></Field>
        <Field label="Origen"><select name="origen" defaultValue={source} className={input}><option value="">Todos</option>{cfg.sources.map((s) => <option key={s}>{s}</option>)}</select></Field>
        <Field label="Estado"><select name="estado" defaultValue={state} className={input}><option value="">Por calificar</option><option value="descartados">Descartados</option></select></Field>
        <button className={btn.primary}>Filtrar</button>
        {(q || owner || source || state) && <Link href="/crm/leads" className={btn.secondary}>Limpiar</Link>}
      </form>
      {canWrite && (
        <details className="mb-6 rounded-2xl border border-[var(--ork-rule)] bg-white" open={leads.length === 0 && !q && !state}>
          <summary className="cursor-pointer px-5 py-3 text-sm font-medium">+ Nuevo prospecto</summary>
          <div className="border-t border-[var(--ork-rule)] p-5"><LeadForm kind={cfg.useLeads ? "LEAD" : "OPPORTUNITY"} users={crmOwnId(ctx) ? users.filter((u) => u.id === ctx.user.id) : users} sources={cfg.sources} me={ctx.user.id} /></div>
        </details>
      )}
      {leads.length === 0 ? (
        <Empty title={state ? "No hay prospectos descartados" : q || owner || source ? "Nada coincide con el filtro" : "No hay prospectos por calificar"}>
          {!state && !q && <>Regístralos aquí cuando alguien pregunte por teléfono, WhatsApp o en una feria. Los formularios del <Link href="/website" className="underline">sitio web</Link> los crean solos.</>}
        </Empty>
      ) : (
        <Card padded={false}>
          <Table head={["Prospecto", "Contacto", "Origen", "Valor est.", "Próxima actividad", "Responsable", "Creado"]} right={[3]}>
            {leads.map((l) => {
              const n = next.get(l.id);
              return (
                <tr key={l.id} className="border-t border-stone-100">
                  <td className={td}>
                    <Link href={`/crm/opportunities/${l.id}`} className="font-medium hover:underline">{l.title}</Link>{l.priority > 0 && <span className="ml-1 text-amber-500">{"★".repeat(l.priority)}</span>}
                    {l.status === "lost" && <p className="text-xs text-rose-600">Descartado: {l.lostReason}</p>}
                    {l.tags.length > 0 && <div className="mt-0.5 flex gap-1">{l.tags.slice(0, 3).map((t) => <Badge key={t}>{t}</Badge>)}</div>}
                  </td>
                  <td className={td}>
                    <p>{l.customer?.name ?? (l.companyName || "—")}</p>
                    <p className="text-xs text-stone-500">{[l.contactName, l.email, l.phone].filter(Boolean).join(" · ")}</p>
                  </td>
                  <td className={td}>{l.source || "—"}</td>
                  <td className={`${td} text-right tabular-nums`}>{Number(l.amount) ? money(l.amount, ctx.org.currency) : "—"}</td>
                  <td className={`${td} ${n?.late ? "text-rose-600" : ""}`}>{n ? `${n.when} · ${n.label}` : <span className="text-amber-700">Sin seguimiento</span>}</td>
                  <td className={td}>{l.ownerId ? um.get(l.ownerId) ?? "—" : "Sin asignar"}</td>
                  <td className={`${td} text-stone-500`}>{ago(l.createdAt)}</td>
                </tr>
              );
            })}
          </Table>
        </Card>
      )}
    </>
  );
}
