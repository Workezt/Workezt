import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ControlPanel } from "@/components/list/control-panel";
import { Badge, Card, Table, td } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";
import { customCondition, dateWhere, parseList, ruleGroupsWhere, type ListField, type Rule } from "@/lib/ui/list-query";
import { applyDefaultFavorite, listFavorites } from "@/lib/ui/favorites";
import { agents, CHANNELS, ensureHelpdesk, OPEN_STAGES, PRIORITIES, PRIORITY_LABEL, PRIORITY_TONE, slaFailed, STAGES, STAGE_LABEL, STAGE_TONE } from "@/lib/apps/helpdesk";
import type { Prisma } from "@/lib/generated/prisma/client";

export const metadata = { title: "Tickets · Soporte al cliente" };

export default async function Tickets({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireModule("helpdesk", "helpdesk.read");
  await ensureHelpdesk(ctx);
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const [users, teams, favorites] = await Promise.all([agents(ctx), ctx.db.helpdeskTeam.findMany({ orderBy: { name: "asc" } }), listFavorites(ctx, "helpdesk_ticket")]);
  applyDefaultFavorite(favorites, Object.keys(sp).length === 0, "/helpdesk/tickets");
  const L = parseList(sp, "text");
  // Compatibilidad con los enlaces del tablero (?stage=, ?priority=, ?assignee=, ?team=, ?overdue=1, ?all=1)
  const f = [...L.filters];
  if (one("stage")) f.push(`stage:${one("stage")}`);
  if (one("priority")) f.push(`prio:${one("priority")}`);
  if (one("assignee") === "none") f.push("unassigned"); else if (one("assignee")) f.push(`assignee:${one("assignee")}`);
  if (one("team")) f.push(`team:${one("team")}`);
  if (one("overdue")) f.push("overdue");
  const now = new Date();

  const fields: ListField[] = [
    { key: "number", label: "Número", kind: "text" },
    { key: "subject", label: "Asunto", kind: "text" },
    { key: "contactName", label: "Contacto", kind: "text", groupable: true },
    { key: "contactEmail", label: "Correo", kind: "text" },
    { key: "teamId", label: "Equipo", kind: "select", options: teams.map((t) => ({ value: t.id, label: t.name })), groupable: true },
    { key: "stage", label: "Etapa", kind: "select", options: STAGES.map((s) => ({ value: s.id, label: s.label })), groupable: true },
    { key: "priority", label: "Prioridad", kind: "number" },
    { key: "assigneeId", label: "Responsable", kind: "select", options: users.map((u) => ({ value: u.id, label: u.name })), groupable: true },
    { key: "channel", label: "Canal", kind: "select", options: Object.entries(CHANNELS).map(([value, label]) => ({ value, label })), groupable: true },
    { key: "createdAt", label: "Creado", kind: "date" },
    { key: "slaDeadline", label: "Fecha límite (SLA)", kind: "date" },
    { key: "closedAt", label: "Cerrado", kind: "date" },
    { key: "rating", label: "Calificación", kind: "number" },
  ];

  const and = dateWhere(L.dates, (field) => field === "createdAt" ? field : null) as Prisma.HelpdeskTicketWhereInput[];
  const stages = f.filter((k) => k.startsWith("stage:")).map((k) => k.slice(6));
  if (stages.length) and.push({ stage: { in: stages } });
  else if (!f.includes("all") && !one("all")) and.push({ stage: { in: OPEN_STAGES } });
  const prios = f.filter((k) => k.startsWith("prio:")).map((k) => Number(k.slice(5))).filter((priority) => PRIORITIES.some((p) => p.id === priority));
  if (prios.length) and.push({ priority: { gte: Math.min(...prios) } });
  if (f.includes("mine")) and.push({ assigneeId: ctx.user.id });
  if (f.includes("unassigned")) and.push({ assigneeId: null });
  const assignee = f.find((k) => k.startsWith("assignee:"));
  if (assignee) and.push({ assigneeId: assignee.slice(9) });
  const team = f.find((k) => k.startsWith("team:"));
  if (team) and.push({ teamId: team.slice(5) });
  if (f.includes("overdue")) and.push({ slaDeadline: { lt: now }, stage: { in: OPEN_STAGES } });
  const ci = (v: string) => ({ contains: v, mode: "insensitive" as const });
  for (const v of L.search.get("text") ?? []) and.push({ OR: [{ number: ci(v) }, { subject: ci(v) }, { contactName: ci(v) }, { contactEmail: ci(v) }] });
  const ruleWhere = (r: Rule): Prisma.HelpdeskTicketWhereInput | undefined => {
    const fd = fields.find((x) => x.key === r.field);
    const cond = fd ? customCondition(fd.kind, r.op, r.value) : undefined;
    return cond === undefined ? undefined : ({ [r.field]: cond } as Prisma.HelpdeskTicketWhereInput);
  };
  for (const r of L.custom) { const w = ruleWhere(r); if (w) and.push(w); }
  and.push(...ruleGroupsWhere(L.customGroups, ruleWhere));

  const tickets = await ctx.db.helpdeskTicket.findMany({ where: { AND: and }, include: { team: { select: { name: true } } }, orderBy: [{ priority: "desc" }, { slaDeadline: "asc" }], take: 500 });
  const userName = new Map(users.map((u) => [u.id, u.name]));
  const teamName = new Map(teams.map((t) => [t.id, t.name]));

  // Agrupación (uno o varios niveles)
  const label = (g: string, t: (typeof tickets)[number]) =>
    g === "stage" ? STAGE_LABEL[t.stage] : g === "teamId" ? teamName.get(t.teamId) ?? "—" : g === "assigneeId" ? userName.get(t.assigneeId ?? "") ?? "Sin asignar"
      : g === "channel" ? CHANNELS[t.channel] ?? t.channel : g === "priority" ? PRIORITY_LABEL[t.priority] : g === "contactName" ? t.contactName || "Sin contacto" : "—";
  const groups = new Map<string, typeof tickets>();
  if (L.groups.length) for (const t of tickets) { const k = L.groups.map((g) => label(g, t)).join("  ›  "); groups.set(k, [...(groups.get(k) ?? []), t]); }
  const sections = L.groups.length ? [...groups.entries()] : [["", tickets] as const];

  return (
    <>
      <ControlPanel
        title="Tickets" newHref={ctx.can("helpdesk.write") ? "/helpdesk/tickets/new" : undefined} entityType="helpdesk_ticket" favorites={favorites} fields={fields}
        searchFields={[{ key: "text", label: "Número, asunto o contacto" }]}
        dateFields={[{ key: "createdAt", label: "Creado" }]}
        filters={[
          { group: "propios", options: [{ key: "mine", label: "Mis tickets" }, { key: "unassigned", label: "Sin asignar" }, { key: "overdue", label: "Vencidos (SLA)" }] },
          { group: "etapa", options: [...STAGES.map((s) => ({ key: `stage:${s.id}`, label: s.label })), { key: "all", label: "Todas las etapas" }] },
          { group: "prioridad", options: PRIORITIES.filter((p) => p.id >= 2).map((p) => ({ key: `prio:${p.id}`, label: `${p.label} o más` })) },
        ]}
        groupBys={[{ key: "stage", label: "Etapa" }, { key: "assigneeId", label: "Responsable" }, { key: "teamId", label: "Equipo" }, { key: "priority", label: "Prioridad" }, { key: "channel", label: "Canal" }]}
        views={[{ key: "list", label: "Lista", icon: "list" }]}
        pager={{ from: tickets.length ? 1 : 0, to: tickets.length, total: tickets.length }}
      />
      <div className="space-y-4">
        {sections.map(([title, rows]) => (
          <Card key={title || "all"} title={title ? `${title} · ${rows.length}` : undefined} padded={false}>
            <Table head={["Ticket", "Cliente", "Equipo", "Prioridad", "Etapa", "Responsable", "Vence"]} empty={rows.length === 0}>
              {rows.map((t) => {
                const late = slaFailed(t, now);
                return (
                  <tr key={t.id}>
                    <td className={td}><Link href={`/helpdesk/tickets/${t.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{t.number}</Link><p className="max-w-xs truncate text-xs text-slate-600">{t.subject}</p></td>
                    <td className={td}>{t.contactName || "—"}<p className="text-xs text-slate-400">{t.contactEmail}</p></td>
                    <td className={`${td} text-xs`}>{t.team.name}</td>
                    <td className={td}><Badge tone={PRIORITY_TONE[t.priority]}>{PRIORITY_LABEL[t.priority]}</Badge></td>
                    <td className={td}><Badge tone={STAGE_TONE[t.stage]}>{STAGE_LABEL[t.stage]}</Badge></td>
                    <td className={`${td} text-xs`}>{t.assigneeId ? userName.get(t.assigneeId) ?? "—" : <span className="text-amber-700">Sin asignar</span>}</td>
                    <td className={`${td} whitespace-nowrap text-xs ${late ? "font-semibold text-rose-600" : "text-slate-500"}`}>{t.slaDeadline ? dateTime(t.slaDeadline) : "—"}{late && " · vencido"}</td>
                  </tr>
                );
              })}
            </Table>
          </Card>
        ))}
      </div>
    </>
  );
}
