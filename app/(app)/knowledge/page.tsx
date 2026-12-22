import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { KNOWLEDGE_STATUS, KNOWLEDGE_TYPES, knowledgeListPage, myPendingReads, REVIEW_STAGE } from "@/lib/apps/knowledge";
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
  const pageNo = Math.max(1, Number(typeof sp.page === "string" ? sp.page : 1) || 1);
  const vista = ["por-leer", "por-revisar", "por-aprobar"].includes(String(sp.vista)) ? String(sp.vista) : "";
  const me = ctx.user.id;
  const [{ items, hasNext }, users, toRead, toReview, toApprove] = await Promise.all([
    knowledgeListPage(ctx, { type, q, page: pageNo }), orgPeople(ctx), myPendingReads(ctx, me),
    ctx.can("knowledge.review") ? ctx.db.knowledgeItem.findMany({ where: { reviewStage: "IN_REVIEW", reviewerIds: { has: me } }, select: { id: true, title: true, docCode: true, version: true, status: true, reviewSubmittedById: true, reviewSubmittedAt: true }, orderBy: { reviewSubmittedAt: "asc" } }) : [],
    ctx.can("knowledge.approve") ? ctx.db.knowledgeItem.findMany({ where: { reviewStage: "TO_APPROVE" }, select: { id: true, title: true, docCode: true, version: true, status: true, reviewedById: true, reviewedAt: true }, orderBy: { reviewedAt: "asc" } }) : [],
  ]);
  const userMap = new Map(users.map((u) => [u.id, u.name]));
  const pageHref = (n: number) => { const p = new URLSearchParams(Object.entries({ type, q, page: n > 1 ? String(n) : "" }).filter(([, v]) => v)); return p.size ? `/knowledge?${p}` : "/knowledge"; };
  return (
    <>
      <PageHeader title="Base de conocimiento" subtitle="Artículos, procedimientos, procesos, políticas y manuales con versiones, dueños y aprobaciones."
        actions={<>
          <Link href="/knowledge/graph" className={btn.secondary}>Grafo</Link>
          {ctx.hasModule("quality") && <Link href="/quality/documentos" className={btn.secondary}>Listado maestro</Link>}
          {ctx.can("knowledge.write") && <Link href="/knowledge/new" className={btn.primary}>Nuevo</Link>}
        </>} />
      {(toRead.length > 0 || toReview.length > 0 || toApprove.length > 0 || vista) && (
        <div className="mb-4 flex flex-wrap gap-2 text-sm">
          <Link href="/knowledge" className={`rounded-full px-3 py-1 ${!vista ? "bg-[var(--ork-ink)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>Todo</Link>
          {([["por-leer", "Por leer", toRead.length], ["por-revisar", "Por revisar", toReview.length], ["por-aprobar", "Por aprobar", toApprove.length]] as const).filter(([k, , n]) => n > 0 || vista === k).map(([k, l, n]) => (
            <Link key={k} href={`/knowledge?vista=${k}`} className={`rounded-full px-3 py-1 ${vista === k ? "bg-[var(--ork-ink)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{l} ({n})</Link>
          ))}
        </div>
      )}
      {vista ? (
        <Card padded={false}>
          <Table head={vista === "por-leer" ? ["Código", "Documento", "Versión", "Publicado", ""] : vista === "por-revisar" ? ["Código", "Documento", "Enviado por", "Desde", ""] : ["Código", "Documento", "Revisado por", "Desde", ""]}
            empty={(vista === "por-leer" ? toRead : vista === "por-revisar" ? toReview : toApprove).length === 0 && "Nada pendiente"}>
            {vista === "por-leer" ? toRead.map((d) => (
              <tr key={d.id}>
                <td className={`${td} font-mono text-xs`}>{d.docCode ?? "—"}</td>
                <td className={td}>{d.title}</td>
                <td className={td}>v{d.version}</td>
                <td className={td}>{date(d.approvedAt)}</td>
                <td className={td}><Link href={`/knowledge/leer/${d.id}`} className={btn.small}>Leer</Link></td>
              </tr>
            )) : vista === "por-revisar" ? toReview.map((d) => (
              <tr key={d.id}>
                <td className={`${td} font-mono text-xs`}>{d.docCode ?? "—"}</td>
                <td className={td}>{d.title} <Badge tone={REVIEW_STAGE.IN_REVIEW.tone}>{d.status === "published" ? `Revisión v${d.version + 1}` : `v${d.version}`}</Badge></td>
                <td className={td}>{d.reviewSubmittedById ? userMap.get(d.reviewSubmittedById) ?? "—" : "—"}</td>
                <td className={td}>{date(d.reviewSubmittedAt)}</td>
                <td className={td}><Link href={`/knowledge/${d.id}`} className={btn.small}>Revisar</Link></td>
              </tr>
            )) : toApprove.map((d) => (
              <tr key={d.id}>
                <td className={`${td} font-mono text-xs`}>{d.docCode ?? "—"}</td>
                <td className={td}>{d.title} <Badge tone={REVIEW_STAGE.TO_APPROVE.tone}>{d.status === "published" ? `Revisión v${d.version + 1}` : `v${d.version}`}</Badge></td>
                <td className={td}>{d.reviewedById ? userMap.get(d.reviewedById) ?? "—" : "—"}</td>
                <td className={td}>{date(d.reviewedAt)}</td>
                <td className={td}><Link href={`/knowledge/${d.id}`} className={btn.small}>Aprobar</Link></td>
              </tr>
            ))}
          </Table>
        </Card>
      ) : <>
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        <Link href={q ? `/knowledge?q=${encodeURIComponent(q)}` : "/knowledge"} className={`${btn.small} ${type ? "" : active}`}>Todo</Link>
        {KNOWLEDGE_TYPES.map((t) => <Link key={t.value} href={`/knowledge?type=${t.value}${q ? `&q=${encodeURIComponent(q)}` : ""}`} className={`${btn.small} ${type === t.value ? active : ""}`}>{t.label}</Link>)}
        <form action="/knowledge" className="ml-auto flex gap-1.5">
          {type && <input type="hidden" name="type" value={type} />}
          <input name="q" defaultValue={q} placeholder="Buscar por título o contenido" aria-label="Buscar" className={`${input} w-64 py-1`} />
          <button type="submit" className={btn.small}>Buscar</button>
        </form>
      </div>
      <Card padded={false}>
        <Table head={["Código", "Título", "Tipo", "Dueño", "Criticidad", "Estado", "Versión", "Actualizado"]} empty={items.length === 0 && (q ? `Nada coincide con «${q}»` : pageNo > 1 ? "No hay más resultados" : true)}>
          {items.map((k) => (
            <tr key={k.id} className="hover:bg-slate-50">
              <td className={`${td} font-mono text-xs`}>{k.docCode ?? "—"}</td>
              <td className={td}><Link href={`/knowledge/${k.id}`} className="font-medium hover:underline">{k.title}</Link></td>
              <td className={td}>{TYPE[k.type]}</td>
              <td className={td}>{k.ownerId ? userMap.get(k.ownerId) ?? "—" : <span className="text-rose-600">Sin dueño</span>}</td>
              <td className={td}><Badge tone={SEVERITY_TONE[k.criticality]}>{SEVERITY_LABEL[k.criticality]}</Badge></td>
              <td className={td}><Badge tone={(KNOWLEDGE_STATUS[k.status] ?? KNOWLEDGE_STATUS.draft).tone}>{(KNOWLEDGE_STATUS[k.status] ?? KNOWLEDGE_STATUS.draft).label}</Badge>{k.status === "published" && k.draftAt && <Badge tone="amber">Revisión pendiente</Badge>}{k.reviewStage && REVIEW_STAGE[k.reviewStage] && <Badge tone={REVIEW_STAGE[k.reviewStage].tone}>{REVIEW_STAGE[k.reviewStage].label}</Badge>}</td>
              <td className={td}>v{k.version}</td>
              <td className={td}>{date(k.updatedAt)}</td>
            </tr>
          ))}
        </Table>
      </Card>
      {(pageNo > 1 || hasNext) && (
        <nav className="mt-3 flex items-center justify-end gap-2 text-sm" aria-label="Páginas">
          {pageNo > 1 && <Link href={pageHref(pageNo - 1)} className={btn.small}>← Anterior</Link>}
          <span className="text-slate-500">Página {pageNo}</span>
          {hasNext && <Link href={pageHref(pageNo + 1)} className={btn.small}>Siguiente →</Link>}
        </nav>
      )}
      </>}
    </>
  );
}
