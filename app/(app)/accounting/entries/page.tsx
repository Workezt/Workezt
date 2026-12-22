import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ControlPanel } from "@/components/list/control-panel";
import { Badge, Card, Table, td } from "@/components/ui";
import { customCondition, dateWhere, parseList, ruleGroupsWhere, type ListField, type Rule } from "@/lib/ui/list-query";
import { applyDefaultFavorite, listFavorites } from "@/lib/ui/favorites";
import { dayDate, localDay, pendingPostings } from "@/lib/apps/accounting";
import type { Prisma } from "@/lib/generated/prisma/client";
import { amt, day, PendingBanner, SOURCE_LABEL, sourceLabel } from "../shared";

export const metadata = { title: "Asientos · Contabilidad" };
const PAGE = 100;

export default async function Entries({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireModule("accounting", "accounting.read");
  const sp = await searchParams;
  const [favorites, journals, accounts, pending] = await Promise.all([
    listFavorites(ctx, "journal_entry"),
    ctx.db.journal.findMany({ orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
    ctx.db.account.findMany({ orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
    pendingPostings(ctx),
  ]);
  applyDefaultFavorite(favorites, Object.keys(sp).length === 0, "/accounting/entries");
  const L = parseList(sp, "text");
  const fields: ListField[] = [
    { key: "number", label: "Número", kind: "text" },
    { key: "memo", label: "Concepto", kind: "text" },
    { key: "reference", label: "Referencia", kind: "text" },
    { key: "date", label: "Fecha", kind: "date" },
    { key: "total", label: "Valor", kind: "number" },
    { key: "sourceType", label: "Origen", kind: "select", options: Object.entries(SOURCE_LABEL).map(([value, label]) => ({ value, label })), groupable: true },
    { key: "journalId", label: "Diario", kind: "select", options: journals.map((j) => ({ value: j.id, label: `${j.code} · ${j.name}` })), groupable: true },
    { key: "status", label: "Estado", kind: "select", options: [{ value: "posted", label: "Contabilizado" }, { value: "reversed", label: "Reversado" }], groupable: true },
    { key: "account", label: "Cuenta (alguna línea)", kind: "select", options: accounts.map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` })) },
    { key: "partner", label: "Tercero o NIT (alguna línea)", kind: "text" },
  ];
  const and: Prisma.JournalEntryWhereInput[] = [];
  const src = L.filters.filter((k) => k.startsWith("src:")).map((k) => k.slice(4));
  if (src.length) and.push({ sourceType: { in: src } });
  if (L.filters.includes("reversed")) and.push({ status: "reversed" });
  if (L.filters.includes("month")) and.push({ date: { gte: dayDate(`${localDay().slice(0, 7)}-01`) } }); // mes en hora de Colombia
  const ci = (v: string) => ({ contains: v, mode: "insensitive" as const });
  for (const v of L.search.get("text") ?? []) and.push({ OR: [{ number: ci(v) }, { memo: ci(v) }, { reference: ci(v) }] });
  and.push(...(dateWhere(L.dates, (f) => (f === "date" ? f : null)) as Prisma.JournalEntryWhereInput[]));
  const ruleWhere = (r: Rule): Prisma.JournalEntryWhereInput | undefined => {
    const fd = fields.find((x) => x.key === r.field);
    const cond = fd ? customCondition(fd.kind, r.op, r.value) : undefined;
    if (cond === undefined) return undefined;
    // Las líneas no tienen organizationId propio: siempre bajo el asiento de esta organización
    if (r.field === "account") return { lines: { some: { accountId: cond as Prisma.StringFilter } } };
    if (r.field === "partner") return { lines: { some: { OR: [{ partnerName: cond as Prisma.StringFilter }, { partnerNit: cond as Prisma.StringFilter }] } } };
    return { [r.field]: cond } as Prisma.JournalEntryWhereInput;
  };
  for (const r of L.custom) { const w = ruleWhere(r); if (w) and.push(w); }
  and.push(...ruleGroupsWhere(L.customGroups, ruleWhere));
  const where: Prisma.JournalEntryWhereInput = { AND: and };
  const [entries, count] = await Promise.all([
    ctx.db.journalEntry.findMany({ where, orderBy: [{ date: "desc" }, { number: "desc" }], take: L.groups.length ? 3000 : PAGE, skip: L.groups.length ? 0 : (L.page - 1) * PAGE }),
    ctx.db.journalEntry.count({ where }),
  ]);
  const jName = new Map(journals.map((j) => [j.id, `${j.code} · ${j.name}`]));
  const label = (g: string, e: (typeof entries)[number]) =>
    g === "sourceType" ? sourceLabel(e.sourceType) : g === "journalId" ? jName.get(e.journalId ?? "") ?? "Sin diario" : g === "status" ? (e.status === "reversed" ? "Reversado" : "Contabilizado")
      : g === "month" ? e.date.toLocaleDateString("es-CO", { month: "long", year: "numeric", timeZone: "UTC" }) : "—";
  const groups = new Map<string, typeof entries>();
  if (L.groups.length) for (const e of entries) { const k = L.groups.map((g) => label(g, e)).join("  ›  "); groups.set(k, [...(groups.get(k) ?? []), e]); }
  const sections = L.groups.length ? [...groups.entries()] : [["", entries] as const];

  return (
    <>
      <ControlPanel
        title="Asientos contables" newHref={ctx.can("accounting.write") ? "/accounting/entries/new" : undefined} newLabel="+ Nuevo asiento" entityType="journal_entry" favorites={favorites} fields={fields}
        searchFields={[{ key: "text", label: "Número, concepto o referencia" }]} dateFields={[{ key: "date", label: "Fecha" }]}
        filters={[
          { group: "periodo", options: [{ key: "month", label: "Este mes" }, { key: "reversed", label: "Reversados" }] },
          { group: "origen", options: Object.entries(SOURCE_LABEL).map(([k, v]) => ({ key: `src:${k}`, label: v })) },
        ]}
        groupBys={[{ key: "sourceType", label: "Origen" }, { key: "journalId", label: "Diario" }, { key: "month", label: "Mes" }, { key: "status", label: "Estado" }]}
        views={[{ key: "list", label: "Lista", icon: "list" }]}
        pager={L.groups.length ? undefined : { from: count ? (L.page - 1) * PAGE + 1 : 0, to: Math.min(L.page * PAGE, count), total: count }}
      />
      <PendingBanner pending={pending} canWrite={ctx.can("accounting.write")} />
      <div className="space-y-4">
        {sections.map(([title, rows]) => (
          <Card key={title || "all"} title={title ? `${title} · ${rows.length}` : undefined} padded={false}>
            <Table head={["Número", "Fecha", "Origen", "Concepto", "Referencia", "Valor", ""]} right={[5]} empty={rows.length === 0}>
              {rows.map((e) => (
                <tr key={e.id}>
                  <td className={td}><Link href={`/accounting/entries/${e.id}`} className="font-medium text-[var(--ork-violet)] hover:underline">{e.number}</Link></td>
                  <td className={`${td} whitespace-nowrap`}>{day(e.date)}</td>
                  <td className={td}><Badge tone={e.sourceType === "manual" ? "violet" : "slate"}>{sourceLabel(e.sourceType)}</Badge></td>
                  <td className={td}>{e.memo}</td>
                  <td className={`${td} text-xs text-slate-500`}>{e.reference}</td>
                  <td className={`${td} text-right tabular-nums`}>{amt(Number(e.total))}</td>
                  <td className={td}>{e.status === "reversed" && <Badge tone="rose">Reversado</Badge>}</td>
                </tr>
              ))}
            </Table>
          </Card>
        ))}
      </div>
    </>
  );
}
