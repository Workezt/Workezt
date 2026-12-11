import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { KNOWLEDGE_STATUS, KNOWLEDGE_TYPES, knowledgeSearchWhere } from "@/lib/apps/knowledge";
import { Badge, btn, Card, input, PageHeader, SEVERITY_LABEL, SEVERITY_TONE, Table, td } from "@/components/ui";
import { date } from "@/lib/ui/format";

export const metadata = { title: "Conocimiento" };
const TYPE = Object.fromEntries(KNOWLEDGE_TYPES.map((t) => [t.value, t.label]));
const active = "border-[var(--ork-violet)] text-[var(--ork-violet)]";

export default async function Knowledge({ searchParams }: PageProps<"/knowledge">) {
  const ctx = await requireModule("knowledge", "knowledge.read");
  const sp = await searchParams;
  const type = typeof sp.type === "string" && KNOWLEDGE_TYPES.some((t) => t.value === sp.type) ? sp.type : "";
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const [items, users] = await Promise.all([
    ctx.db.knowledgeItem.findMany({
      where: { ...(type ? { type } : {}), ...knowledgeSearchWhere(q) },
      select: { id: true, title: true, type: true, ownerId: true, criticality: true, status: true, version: true, updatedAt: true, docCode: true },
      orderBy: { updatedAt: "desc" },
    }),
    orgPeople(ctx),
  ]);
  const userMap = new Map(users.map((u) => [u.id, u.name]));
  return (
    <>
      <PageHeader title="Base de conocimiento" subtitle="Artículos, procedimientos, procesos, políticas y manuales con versiones, dueños y aprobaciones."
        actions={<>
          <Link href="/knowledge/graph" className={btn.secondary}>Grafo</Link>
          {ctx.hasModule("quality") && <Link href="/quality/documentos" className={btn.secondary}>Listado maestro</Link>}
          {ctx.can("knowledge.write") && <Link href="/knowledge/new" className={btn.primary}>Nuevo</Link>}
        </>} />
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        <Link href={q ? `/knowledge?q=${encodeURIComponent(q)}` : "/knowledge"} className={`${btn.small} ${type ? "" : active}`}>Todo</Link>
        {KNOWLEDGE_TYPES.map((t) => <Link key={t.value} href={`/knowledge?type=${t.value}${q ? `&q=${encodeURIComponent(q)}` : ""}`} className={`${btn.small} ${type === t.value ? active : ""}`}>{t.label}</Link>)}
        <form action="/knowledge" className="ml-auto flex gap-1.5">
          {type && <input type="hidden" name="type" value={type} />}
          <input name="q" defaultValue={q} placeholder="Buscar en títulos y contenido" aria-label="Buscar" className={`${input} w-64 py-1`} />
          <button type="submit" className={btn.small}>Buscar</button>
        </form>
      </div>
      <Card padded={false}>
        <Table head={["Código", "Título", "Tipo", "Dueño", "Criticidad", "Estado", "Versión", "Actualizado"]} empty={items.length === 0 && (q ? `Nada coincide con «${q}»` : true)}>
          {items.map((k) => (
            <tr key={k.id} className="hover:bg-slate-50">
              <td className={`${td} font-mono text-xs`}>{k.docCode ?? "—"}</td>
              <td className={td}><Link href={`/knowledge/${k.id}`} className="font-medium hover:underline">{k.title}</Link></td>
              <td className={td}>{TYPE[k.type]}</td>
              <td className={td}>{k.ownerId ? userMap.get(k.ownerId) ?? "—" : <span className="text-rose-600">Sin dueño</span>}</td>
              <td className={td}><Badge tone={SEVERITY_TONE[k.criticality]}>{SEVERITY_LABEL[k.criticality]}</Badge></td>
              <td className={td}><Badge tone={(KNOWLEDGE_STATUS[k.status] ?? KNOWLEDGE_STATUS.draft).tone}>{(KNOWLEDGE_STATUS[k.status] ?? KNOWLEDGE_STATUS.draft).label}</Badge></td>
              <td className={td}>v{k.version}</td>
              <td className={td}>{date(k.updatedAt)}</td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
