import type { OrgContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import { ActionForm, SubmitButton } from "./action-form";
import { addAttachmentAction, addNoteAction } from "@/app/(app)/entity-actions";
import { fileUrl } from "@/lib/core/files";
import { btn, Card, input } from "./ui";
import { dateTime } from "@/lib/ui/format";

const TYPE_LABEL: Record<string, string> = { NOTE: "Nota", CALL: "Llamada", MEETING: "Reunión", EMAIL: "Email", SYSTEM: "Sistema", TRACKING: "Cambio de estado" };

export async function ActivityTimeline({ ctx, entityType, entityId, canWrite }: { ctx: OrgContext; entityType: string; entityId: string; canWrite: boolean }) {
  const [items, files] = await Promise.all([
    ctx.db.activity.findMany({ where: { entityType, entityId }, orderBy: { createdAt: "desc" }, take: 50 }),
    ctx.db.fileObject.findMany({ where: { entityType: `att:${entityType}`, entityId }, orderBy: { createdAt: "desc" }, select: { id: true, name: true, size: true } }),
  ]);
  const users = new Map((await prisma.user.findMany({ where: { id: { in: items.map((i) => i.userId ?? "").filter(Boolean) } } })).map((u) => [u.id, u.name]));
  return (
    <Card title="Actividad">
      {canWrite && (
        <ActionForm action={addNoteAction} className="mb-4 space-y-2">
          <input type="hidden" name="entityType" value={entityType} />
          <input type="hidden" name="entityId" value={entityId} />
          <textarea name="content" rows={2} placeholder="Registrar nota, llamada o reunión…" className={input} />
          <div className="flex gap-2">
            <select name="type" className={`${input} !w-auto`}>
              {["NOTE", "CALL", "MEETING", "EMAIL"].map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
            <SubmitButton className={btn.secondary}>Registrar</SubmitButton>
          </div>
        </ActionForm>
      )}
      {(files.length > 0 || canWrite) && (
        <div className="mb-4 rounded-lg border border-slate-200 p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Adjuntos{files.length > 0 && ` (${files.length})`}</p>
          {files.length > 0 && (
            <ul className="mb-2 space-y-1 text-sm">
              {files.map((f) => (
                <li key={f.id} className="flex justify-between gap-2">
                  <a href={fileUrl(f.id)} target="_blank" rel="noopener" className="truncate text-[var(--ork-violet)] hover:underline">📎 {f.name}</a>
                  <span className="shrink-0 text-xs text-slate-400">{f.size < 1048576 ? `${Math.ceil(f.size / 1024)} KB` : `${(f.size / 1048576).toFixed(1)} MB`}</span>
                </li>
              ))}
            </ul>
          )}
          {canWrite && (
            <ActionForm action={addAttachmentAction} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="entityType" value={entityType} />
              <input type="hidden" name="entityId" value={entityId} />
              <input type="file" name="files" multiple aria-label="Archivos a adjuntar" className="min-w-0 flex-1 text-xs file:mr-2 file:rounded-full file:border-0 file:bg-slate-100 file:px-3 file:py-1 file:text-xs" />
              <SubmitButton className={btn.small}>Adjuntar</SubmitButton>
            </ActionForm>
          )}
        </div>
      )}
      {items.length === 0 ? <p className="text-sm text-slate-400">Sin actividad.</p> : (
        <ol className="space-y-3 border-l border-slate-200 pl-4">
          {items.map((a) => (
            <li key={a.id} className="relative">
              <span className={`absolute -left-[21px] top-1.5 h-2 w-2 rounded-full ${a.type === "SYSTEM" ? "bg-slate-300" : "bg-[var(--brand)]"}`} />
              <p className="text-sm text-slate-700">{a.content}</p>
              <p className="text-xs text-slate-400">{TYPE_LABEL[a.type] ?? a.type} · {a.userId ? users.get(a.userId) : "Workezt"} · {dateTime(a.createdAt)}</p>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
