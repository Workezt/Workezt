import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { Badge, btn, Card, PageHeader, Stat, Table, td } from "@/components/ui";
import { coDate as date } from "@/lib/apps/sst/dates";
import { KNOWLEDGE_STATUS, KNOWLEDGE_TYPES, readStatus, REVIEW_STAGE } from "@/lib/apps/knowledge";

export const metadata = { title: "Documentos" };

const TYPE = Object.fromEntries(KNOWLEDGE_TYPES.map((t) => [t.value, t.label]));
const TABS = [["", "En uso"], ["externos", "De afuera"], ["borradores", "En borrador"], ["obsoletos", "Ya no se usan"]] as const;

/**
 * Listado maestro de documentos (ISO 9001:2015 7.5.2 y 7.5.3): código, versión, aprobación, proceso y revisión.
 * Los documentos viven en Conocimiento (con versiones y aprobación); aquí se controlan como sistema.
 */
export default async function QualityDocuments({ searchParams }: PageProps<"/quality/documentos">) {
  const ctx = await requireModule("quality", "quality.read");
  const sp = await searchParams;
  const tab = TABS.some(([k]) => k === sp.vista) ? (sp.vista as string) : "";
  const processId = typeof sp.proceso === "string" ? sp.proceso : "";
  const [all, processes, people] = await Promise.all([
    ctx.db.knowledgeItem.findMany({
      where: { OR: [{ docCode: { not: null } }, { processId: { not: null } }, { origin: "EXTERNAL" }] },
      select: { id: true, docCode: true, title: true, type: true, version: true, status: true, processId: true, origin: true, issuer: true, externalRef: true, ownerId: true, approvedAt: true, reviewDue: true, obsoleteAt: true, obsoleteReason: true, draftAt: true, reviewStage: true, reviewerIds: true },
      orderBy: [{ docCode: "asc" }, { title: "asc" }],
    }),
    ctx.db.qualityProcess.findMany({ orderBy: [{ position: "asc" }, { code: "asc" }], select: { id: true, code: true, name: true } }),
    orgPeople(ctx),
  ]);
  const now = new Date();
  // % leído de la versión vigente (solo documentos con distribución)
  const reads = await readStatus(ctx, all.filter((d) => d.status === "published"));
  const pname = new Map(processes.map((p) => [p.id, p]));
  const owner = new Map(people.map((p) => [p.id, p.name]));
  const inProc = (d: (typeof all)[number]) => !processId || d.processId === processId;
  const internal = all.filter((d) => d.origin !== "EXTERNAL");
  const lists = {
    "": internal.filter((d) => d.status === "published"),
    externos: all.filter((d) => d.origin === "EXTERNAL" && d.status !== "archived"),
    borradores: internal.filter((d) => d.status === "draft" || d.status === "in_review"),
    obsoletos: all.filter((d) => d.status === "archived"),
  } as Record<string, typeof all>;
  const rows = (lists[tab] ?? []).filter(inProc);
  const live = all.filter((d) => d.status !== "archived");
  const late = live.filter((d) => d.reviewDue && d.reviewDue < now);
  const pending = live.filter((d) => d.status === "published" && d.draftAt);
  const noCode = internal.filter((d) => d.status !== "archived" && !d.docCode);
  const flowBadge = (d: (typeof all)[number]) => d.reviewStage && REVIEW_STAGE[d.reviewStage]
    ? <Badge tone={REVIEW_STAGE[d.reviewStage].tone}>{REVIEW_STAGE[d.reviewStage].label}</Badge>
    : d.status === "published" && d.draftAt ? <Badge tone="amber">Revisión pendiente</Badge>
    : d.status === "draft" ? <span className="text-xs text-slate-500">{d.reviewerIds.length ? "En elaboración" : "Por aprobar"}</span>
    : <span className="text-xs text-slate-400">—</span>;
  const readCell = (d: (typeof all)[number]) => {
    const r = reads.get(d.id);
    if (!r || r.pct === null) return <span className="text-xs text-slate-400">Sin distribución</span>;
    return <span title={`${r.read} de ${r.required} confirmaron la v${d.version}`}><Badge tone={r.pct === 100 ? "emerald" : r.pct >= 50 ? "amber" : "rose"}>{r.pct}%</Badge> <span className="text-xs text-slate-500">{r.read}/{r.required}</span></span>;
  };
  const canWrite = ctx.can("knowledge.write") && ctx.hasModule("knowledge");
  const qs = (o: Record<string, string>) => { const q = new URLSearchParams(Object.entries({ vista: tab, proceso: processId, ...o }).filter(([, v]) => v)); return q.size ? `?${q}` : ""; };

  return (
    <>
      <PageHeader title="Documentos"
        subtitle="Los procedimientos, instructivos y documentos de afuera (leyes, normas, documentos de clientes) que se usan hoy, con su versión y cuándo toca revisarlos. Se escriben en Conocimiento."
        actions={canWrite && <>
          <Link href="/knowledge/new?origin=EXTERNAL&type=STANDARD" className={btn.secondary}>Agregar documento de afuera</Link>
          <Link href={`/knowledge/new?type=PROCEDURE${processId ? `&processId=${processId}` : ""}`} className={btn.primary}>Nuevo documento</Link>
        </>} />

      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label="Documentos en uso" value={lists[""].length} href="/quality/documentos" />
        <Stat label="Documentos de afuera" value={lists.externos.length} href="/quality/documentos?vista=externos" />
        <Stat label="Toca revisarlos" value={late.length} hint="Ya pasó la fecha de revisión" />
        <Stat label="Sin código" value={noCode.length} hint={pending.length ? `Sin código asignado · ${pending.length} con revisión pendiente` : "Sin código asignado"} />
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        {TABS.map(([k, l]) => (
          <Link key={k} href={`/quality/documentos${qs({ vista: k })}`} className={`rounded-full px-3 py-1 ${tab === k ? "bg-[var(--ork-ink)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{l} ({lists[k].filter(inProc).length})</Link>
        ))}
        {processes.length > 0 && (
          <span className="ml-auto flex flex-wrap gap-1.5">
            <Link href={`/quality/documentos${qs({ proceso: "" })}`} className={`rounded-full px-3 py-1 ${!processId ? "bg-[var(--ork-violet)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>Todos</Link>
            {processes.map((p) => <Link key={p.id} href={`/quality/documentos${qs({ proceso: p.id })}`} title={p.name} className={`rounded-full px-3 py-1 ${processId === p.id ? "bg-[var(--ork-violet)] text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{p.code}</Link>)}
          </span>
        )}
      </div>

      <Card padded={false}>
        {tab === "externos" ? (
          <Table head={["Documento", "Emisor", "Edición o referencia", "Proceso", "Revisar", "Estado"]} empty={rows.length === 0 && "Registra las normas, leyes y documentos de clientes o proveedores que usa el SGC"}>
            {rows.map((d) => (
              <tr key={d.id}>
                <td className={td}><Link href={`/knowledge/${d.id}`} className="font-medium hover:text-[var(--ork-violet)]">{d.title}</Link>{d.docCode && <span className="ml-2 font-mono text-xs text-slate-400">{d.docCode}</span>}</td>
                <td className={td}>{d.issuer ?? "—"}</td>
                <td className={`${td} max-w-xs break-words text-xs`}>{d.externalRef?.startsWith("http") ? <a href={d.externalRef} target="_blank" rel="noreferrer" className="text-[var(--ork-violet)] hover:underline">{d.externalRef}</a> : d.externalRef ?? "—"}</td>
                <td className={td}>{d.processId ? pname.get(d.processId)?.code ?? "—" : "—"}</td>
                <td className={td}>{d.reviewDue ? <Badge tone={d.reviewDue < now ? "rose" : "slate"}>{date(d.reviewDue)}</Badge> : "—"}</td>
                <td className={td}><Badge tone={KNOWLEDGE_STATUS[d.status]?.tone}>{KNOWLEDGE_STATUS[d.status]?.label ?? d.status}</Badge> {flowBadge(d)}</td>
              </tr>
            ))}
          </Table>
        ) : tab === "obsoletos" ? (
          <Table head={["Código", "Documento", "Última versión", "Obsoleto desde", "Motivo"]} empty={rows.length === 0}>
            {rows.map((d) => (
              <tr key={d.id}>
                <td className={`${td} font-mono text-xs`}>{d.docCode ?? "—"}</td>
                <td className={td}><Link href={`/knowledge/${d.id}`} className="font-medium hover:text-[var(--ork-violet)]">{d.title}</Link></td>
                <td className={td}>v{d.version}</td>
                <td className={td}>{date(d.obsoleteAt)}</td>
                <td className={`${td} text-xs text-slate-500`}>{d.obsoleteReason ?? "—"}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Table head={["Código", "Documento", "Tipo", "Proceso", "Versión", tab ? "Estado" : "Aprobado", "Flujo", ...(tab ? [] : ["Leído"]), "Responsable", "Revisar"]} empty={rows.length === 0 && (tab ? "No hay documentos en elaboración" : "Aún no hay documentos vigentes del SGC: crea uno y asígnale un proceso")}>
            {rows.map((d) => {
              const p = d.processId ? pname.get(d.processId) : null;
              return (
                <tr key={d.id}>
                  <td className={`${td} font-mono text-xs`}>{d.docCode ?? <span className="text-amber-700">Sin código</span>}</td>
                  <td className={td}>
                    <Link href={`/knowledge/${d.id}`} className="font-medium hover:text-[var(--ork-violet)]">{d.title}</Link>
                  </td>
                  <td className={td}>{TYPE[d.type] ?? d.type}</td>
                  <td className={td}>{p ? <span title={p.name}>{p.code}</span> : "—"}</td>
                  <td className={td}>v{d.version}</td>
                  <td className={td}>{tab ? <Badge tone={KNOWLEDGE_STATUS[d.status]?.tone}>{KNOWLEDGE_STATUS[d.status]?.label}</Badge> : date(d.approvedAt)}</td>
                  <td className={td}>{flowBadge(d)}</td>
                  {!tab && <td className={td}>{readCell(d)}</td>}
                  <td className={td}>{d.ownerId ? owner.get(d.ownerId) ?? "—" : "—"}</td>
                  <td className={td}>{d.reviewDue ? <Badge tone={d.reviewDue < now ? "rose" : "slate"}>{date(d.reviewDue)}</Badge> : "—"}</td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
      <p className="mt-3 text-xs text-slate-500">
        Un cambio a un documento vigente queda como revisión pendiente: el documento sigue vigente con su versión aprobada hasta que otra persona apruebe la revisión, que entonces pasa a ser una versión nueva con su descripción; las versiones anteriores quedan en el historial.
        Si el documento tiene revisores, el cambio pasa primero por revisión y luego por aprobación. «Leído» es el porcentaje de la distribución que confirmó «Leí y entendí» la versión vigente.
        Los obsoletos se conservan identificados para consulta.
      </p>
    </>
  );
}
