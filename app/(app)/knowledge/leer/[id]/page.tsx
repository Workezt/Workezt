import NextLink from "next/link";
import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { distributionMembers, KNOWLEDGE_TYPES } from "@/lib/apps/knowledge";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, PageHeader } from "@/components/ui";
import { date, dateTime } from "@/lib/ui/format";
import { confirmRead } from "../../actions";

export const metadata = { title: "Leer documento" };

/**
 * Lectura de un documento distribuido: la versión vigente y «Leí y entendí». La abre quien está en la distribución
 * aunque no tenga acceso a la base de conocimiento (colaboradores del portal); quien tiene knowledge.read también.
 */
export default async function ReadDocument({ params }: PageProps<"/knowledge/leer/[id]">) {
  const ctx = await requireModule("knowledge");
  const { id } = await params;
  const k = await ctx.db.knowledgeItem.findFirst({ where: { id }, select: { id: true, title: true, body: true, docCode: true, type: true, version: true, status: true, approvedAt: true, obsoleteReason: true } });
  if (!k) notFound();
  const inDist = (await distributionMembers(ctx, [id])).get(id)!.has(ctx.user.id);
  if (!inDist && !ctx.can("knowledge.read")) notFound();
  const ack = await ctx.db.knowledgeReadAck.findFirst({ where: { itemId: id, version: k.version, userId: ctx.user.id }, select: { readAt: true } });
  const published = k.status === "published";
  return (
    <>
      <PageHeader title={k.docCode ? `${k.docCode} · ${k.title}` : k.title}
        crumbs={ctx.can("hr.portal") && ctx.hasModule("employee_portal") ? [{ label: "Documentos por leer", href: "/empleado/por-leer" }, { label: k.docCode ?? k.title }] : [{ label: "Conocimiento", href: "/knowledge" }, { label: k.docCode ?? k.title }]}
        subtitle={`${KNOWLEDGE_TYPES.find((t) => t.value === k.type)?.label ?? ""} · versión v${k.version}${k.approvedAt ? ` · vigente desde el ${date(k.approvedAt)}` : ""}`}
        actions={ctx.can("knowledge.read") && <NextLink href={`/knowledge/${k.id}`} className={btn.secondary}>Ver ficha del documento</NextLink>} />
      {!published ? (
        <div role="status" className="mb-6 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {k.status === "archived" ? `Este documento ya no se usa (obsoleto${k.obsoleteReason ? `: ${k.obsoleteReason}` : ""}). No hay lectura por confirmar.` : "Este documento todavía no está aprobado."}
        </div>
      ) : (
        <Card className="mb-6">
          <pre className="whitespace-pre-wrap text-sm leading-relaxed">{k.body || "(sin contenido)"}</pre>
        </Card>
      )}
      {published && inDist && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
          {ack ? <span className="text-emerald-700">Confirmaste que leíste y entendiste la versión v{k.version} el {dateTime(ack.readAt)}.</span> : (
            <>
              <span>Cuando termines de leerlo, confírmalo. Queda registrado con la fecha y la versión.</span>
              <ActionForm action={confirmRead}>
                <input type="hidden" name="id" value={k.id} /><input type="hidden" name="version" value={k.version} />
                <SubmitButton className={btn.primary} pendingText="Confirmando…">Leí y entendí</SubmitButton>
              </ActionForm>
            </>
          )}
        </div>
      )}
    </>
  );
}
