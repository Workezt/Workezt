import type { Condition, ConditionGroup, ConditionNode } from "./conditions";
import type { OrgContext } from "./context";
import { formatFieldValue } from "./custom-fields";
import { getEntityOrNull } from "./entities";

const leaves = (n: ConditionNode | null | undefined): Condition[] => (!n ? [] : "field" in n ? [n] : [...(n.all ?? []), ...(n.any ?? [])].flatMap(leaves));

/** Nombres para mostrar condiciones a una persona: el del campo y el de su valor (opción, usuario, cliente…). */
export async function namesFor(ctx: OrgContext, entityType: string, guards: (ConditionGroup | null)[]) {
  const used = guards.flatMap(leaves);
  const key = (c: Condition) => c.field.replace(/^customFields\./, "");
  const [defs, wf] = used.length ? await Promise.all([
    ctx.db.customFieldDefinition.findMany({ where: { entityType, key: { in: used.map(key) } } }),
    ctx.db.workflow.findFirst({ where: { entityType, isDefault: true }, include: { states: true } }),
  ]) : [[], null];
  const rows = used.map((c) => ({ [key(c)]: c.value }));
  const relations = defs.some((d) => d.type === "relation") ? await (await import("@/lib/apps/custom-chain")).relationNames(ctx, defs, rows) : {};
  const people = defs.some((d) => d.type === "user") ? new Map((await ctx.db.membership.findMany({ include: { user: true } })).map((m) => [m.userId, m.user.name])) : undefined;
  return (c: Condition) => {
    // Un campo del Builder se puede nombrar con o sin «customFields.»; lo propio de la entidad manda
    const native = getEntityOrNull(entityType)?.fields.some((f) => f.key === c.field);
    const d = native ? undefined : defs.find((x) => x.key === key(c));
    if (c.field === "status") return { field: "Estado", value: wf?.states.find((s) => s.key === c.value)?.label ?? String(c.value ?? "") };
    if (!d) return { field: getEntityOrNull(entityType)?.fields.find((f) => f.key === c.field)?.label ?? key(c), value: String(c.value ?? "") };
    return { field: d.label, value: c.value === undefined || c.value === "" ? "" : formatFieldValue(d.type === "multiselect" ? { ...d, type: "select" } : d, c.value, people, relations) };
  };
}
