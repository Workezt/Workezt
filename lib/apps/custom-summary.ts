import type { OrgContext } from "@/lib/core/context";
import { formatFieldValue, getFieldDefs, type FieldDef } from "@/lib/core/custom-fields";
import { orgPeople } from "@/lib/core/members";
import { getWorkflow } from "@/lib/core/workflow";
import { relationNames } from "./custom-chain";
import { entityType, lineType } from "./custom-objects";

export type RecordSummary = { object: string; title: string | null; status: string; fields: { label: string; value: string }[]; lines: string[]; moreLines: number };

const MAX_FIELDS = 8, MAX_LINES = 5;
const filled = (v: unknown) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length);

/** Lo que hay que ver de un registro del Builder para decidir sin abrirlo: sus campos llenos y sus últimas líneas. */
export async function recordSummary(ctx: OrgContext, key: string, entity: Record<string, unknown>): Promise<RecordSummary | null> {
  const ent = await ctx.db.customEntity.findFirst({ where: { key } });
  if (!ent) return null;
  const [defs, lineDefs, people, wf] = await Promise.all([getFieldDefs(ctx.db, entityType(key)), getFieldDefs(ctx.db, lineType(key)), orgPeople(ctx), getWorkflow(ctx.db, entityType(key))]);
  const data = (entity.customFields ?? {}) as Record<string, unknown>;
  const rows = (Array.isArray(entity.lines) ? (entity.lines as { position: number; data: Record<string, unknown> }[]) : []).toSorted((a, b) => a.position - b.position);
  const last = rows.slice(-MAX_LINES);
  const relations = await relationNames(ctx, [...defs, ...lineDefs], [data, ...last.map((l) => l.data)]), names = new Map(people.map((p) => [p.id, p.name]));
  const show = (d: FieldDef, v: unknown) => formatFieldValue(d, v, names, relations);
  const titleDef = defs.find((d) => d.key === ent.titleField && filled(data[d.key]));
  return {
    object: ent.label, title: titleDef ? show(titleDef, data[titleDef.key]) : null,
    status: wf?.states.find((s) => s.key === entity.status)?.label ?? String(entity.status),
    fields: defs.filter((d) => d !== titleDef && filled(data[d.key])).slice(0, MAX_FIELDS).map((d) => ({ label: d.label, value: show(d, data[d.key]) })),
    lines: last.map((l) => lineDefs.filter((d) => filled(l.data[d.key])).map((d) => show(d, l.data[d.key])).join(" · ")).filter(Boolean), moreLines: rows.length - last.length,
  };
}
