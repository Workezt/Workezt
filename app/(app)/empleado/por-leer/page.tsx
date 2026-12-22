import NextLink from "next/link";
import { Badge, btn, Card, PageHeader } from "@/components/ui";
import { date } from "@/lib/ui/format";
import { KNOWLEDGE_TYPES, myPendingReads } from "@/lib/apps/knowledge";
import { portal } from "../_me";

export const metadata = { title: "Documentos por leer" };
const TYPE = Object.fromEntries(KNOWLEDGE_TYPES.map((t) => [t.value, t.label]));
const DAY = 86_400_000;

/** Procedimientos, políticas e instructivos que la persona debe leer y confirmar («Leí y entendí»). */
export default async function PortalReads() {
  const { ctx } = await portal();
  const [pending, done] = ctx.hasModule("knowledge") ? await Promise.all([
    myPendingReads(ctx, ctx.user.id),
    ctx.db.knowledgeReadAck.findMany({ where: { userId: ctx.user.id }, orderBy: { readAt: "desc" }, take: 20, select: { id: true, version: true, readAt: true, item: { select: { id: true, title: true, docCode: true } } } }),
  ]) : [[], []];
  const now = new Date();
  return (
    <>
      <PageHeader title="Documentos por leer" subtitle="Lo que tu empresa te pide leer: ábrelo, léelo completo y confirma «Leí y entendí»." />
      <Card title={`Pendientes${pending.length ? ` · ${pending.length}` : ""}`} className="mb-6">
        {pending.length === 0 ? <p className="text-sm text-slate-400">No tienes documentos pendientes por leer.</p> : (
          <ul className="divide-y divide-slate-100">{pending.map((d) => {
            const late = d.approvedAt && d.readReminderDays > 0 && now.getTime() - d.approvedAt.getTime() > d.readReminderDays * DAY;
            return (
              <li key={d.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span>
                  <span className="font-medium">{d.docCode ? `${d.docCode} · ` : ""}{d.title}</span> <span className="text-xs text-slate-500">v{d.version}</span>
                  <span className="block text-xs text-slate-500">{TYPE[d.type] ?? d.type}{d.approvedAt ? ` · publicado el ${date(d.approvedAt)}` : ""} {late && <Badge tone="rose">Atrasado</Badge>}</span>
                </span>
                <NextLink href={`/knowledge/leer/${d.id}`} className={btn.small}>Leer</NextLink>
              </li>
            );
          })}</ul>
        )}
      </Card>
      {done.length > 0 && (
        <Card title="Ya leíste">
          <ul className="divide-y divide-slate-100 text-sm">{done.map((a) => (
            <li key={a.id} className="flex justify-between gap-3 py-2"><span>{a.item.docCode ? `${a.item.docCode} · ` : ""}{a.item.title} <span className="text-xs text-slate-500">v{a.version}</span></span><span className="text-xs text-slate-500">{date(a.readAt)}</span></li>
          ))}</ul>
        </Card>
      )}
    </>
  );
}
