import type { ExecContext } from "@/lib/core/context";
import { emitEvent } from "@/lib/core/events";
import { audit } from "@/lib/core/notify";
import { assertMember, createKnowledge, inTransaction, link } from "./knowledge";
import { createTask } from "./tasks";
import { ValidationError } from "./crm";

/**
 * Sonar: sesiones de trabajo (entrevistas, talleres) donde se registran hallazgos, problemas,
 * decisiones, acciones, procesos y riesgos, y cada registro se convierte en algo estructurado:
 * una tarea, un artículo/proceso de Conocimiento o un insight de Radar.
 */
export const SONAR_KINDS = [
  { value: "FINDING", label: "Hallazgo" }, { value: "PROBLEM", label: "Problema" }, { value: "OPPORTUNITY", label: "Oportunidad" },
  { value: "DECISION", label: "Decisión" }, { value: "ACTION", label: "Acción" }, { value: "PROCESS", label: "Proceso" },
  { value: "KNOWLEDGE", label: "Conocimiento" }, { value: "RISK", label: "Riesgo" },
];
const REPEAT_WINDOW_MS = 20_000;

function cleanTitle(t: string) {
  const title = t?.trim() ?? "";
  if (!title) throw new ValidationError({ title: "Título obligatorio" });
  if (title.length > 200) throw new ValidationError({ title: "El título admite hasta 200 caracteres" });
  return title;
}

export async function createSonarSession(ctx: ExecContext, d: { title: string; area?: string; summary?: string; participants?: string[] }) {
  const title = cleanTitle(d.title);
  // Solo personas activas de esta empresa (se ignoran identificadores ajenos o repetidos)
  const wanted = [...new Set((d.participants ?? []).filter(Boolean))];
  const members = wanted.length ? await ctx.db.membership.findMany({ where: { userId: { in: wanted }, status: "ACTIVE" }, select: { userId: true } }) : [];
  const ok = new Set(members.map((m) => m.userId));
  const recent = await ctx.db.sonarSession.findFirst({
    where: { title, facilitatorId: ctx.actorId, createdAt: { gte: new Date(Date.now() - REPEAT_WINDOW_MS) } },
  });
  if (recent) return recent; // doble clic: se abre la sesión ya creada
  return ctx.db.sonarSession.create({
    data: {
      organizationId: ctx.orgId, title, area: d.area?.trim().slice(0, 120) || null, facilitatorId: ctx.actorId,
      participants: wanted.filter((u) => ok.has(u)), summary: d.summary?.trim().slice(0, 4000) || null,
    },
  });
}

async function findSession(ctx: ExecContext, id: string) {
  const s = id ? await ctx.db.sonarSession.findFirst({ where: { id } }) : null;
  if (!s) throw new ValidationError({ sessionId: "Sesión no encontrada" });
  return s;
}

export async function setSonarSessionStatus(ctx: ExecContext, id: string, status: "open" | "closed") {
  const s = await findSession(ctx, id);
  const r = await ctx.db.sonarSession.updateMany({ where: { id: s.id, status: { not: status } }, data: { status } });
  if (r.count) await audit(ctx, status === "closed" ? "SonarSessionClosed" : "SonarSessionReopened", "sonar_session", s.id, { title: s.title });
  return r.count > 0;
}

export async function addSonarItem(
  ctx: ExecContext,
  sessionId: string,
  d: { kind: string; title: string; description?: string; ownerId?: string | null },
) {
  const session = await findSession(ctx, sessionId);
  if (session.status === "closed") throw new ValidationError({ sessionId: "La sesión está cerrada: reábrela para registrar" });
  if (!SONAR_KINDS.some((k) => k.value === d.kind)) throw new ValidationError({ kind: "Tipo no válido" });
  const title = cleanTitle(d.title);
  const ownerId = d.ownerId || null;
  await assertMember(ctx, ownerId, "ownerId");
  const recent = await ctx.db.sonarItem.findFirst({
    where: { sessionId: session.id, kind: d.kind, title, createdAt: { gte: new Date(Date.now() - REPEAT_WINDOW_MS) } }, select: { id: true },
  });
  if (recent) throw new ValidationError({ title: "Ese registro ya quedó guardado hace un momento" });
  const item = await ctx.db.sonarItem.create({
    data: { organizationId: ctx.orgId, sessionId: session.id, kind: d.kind, title, description: d.description?.trim().slice(0, 4000) || null, ownerId },
  });
  await emitEvent(ctx, "SonarItemCreated", "sonar_item", item.id, { kind: d.kind });
  return item;
}

/** A qué se convierte cada tipo de registro, la app que debe estar activa y el permiso de escritura en ella. */
export function targetOf(kind: string) {
  if (kind === "ACTION" || kind === "DECISION") return { module: "tasks", label: "Tareas", permission: "tasks.write" };
  if (kind === "PROCESS" || kind === "KNOWLEDGE" || kind === "FINDING") return { module: "knowledge", label: "Conocimiento", permission: "knowledge.write" };
  return { module: "radar", label: "Radar", permission: "radar.manage" };
}

/**
 * Convierte un hallazgo de Sonar en una capacidad estructurada:
 *  ACTION/DECISION → Task · PROCESS/KNOWLEDGE/FINDING → KnowledgeItem · RISK/PROBLEM/OPPORTUNITY → Insight de Radar
 * Todo ocurre en una transacción que primero aparta el registro (bloquea la fila): un doble clic o dos personas
 * a la vez no generan dos tareas o artículos, y si algo falla no queda nada creado ni el registro a medias.
 * `ctx.can` (en una petición de usuario) exige además el permiso de escritura en la app de destino.
 */
export async function structureSonarItem(ctx: ExecContext & { can?: (permission: string) => boolean }, itemId: string) {
  const item = itemId ? await ctx.db.sonarItem.findFirst({ where: { id: itemId } }) : null;
  if (!item) throw new ValidationError({ itemId: "Registro no encontrado" });
  if (item.linkedId) return item;
  const target = targetOf(item.kind);
  if (ctx.can && !ctx.can(target.permission)) throw new ValidationError({ itemId: `No tienes permiso para crear en ${target.label}` });
  // Solo se convierte hacia una app activa: si no, la tarea, el artículo o el aviso quedarían donde nadie los ve
  // Las tareas no son una app que se active: todas las empresas las tienen
  if (target.module !== "tasks" && !(await ctx.db.organizationModule.findFirst({ where: { moduleKey: target.module, enabled: true }, select: { id: true } }))) {
    throw new ValidationError({ itemId: `Activa la app ${target.label} para convertir este registro` });
  }
  // Un responsable que ya no está activo no recibe la tarea ni el artículo
  const ownerId = item.ownerId && (await ctx.db.membership.findFirst({ where: { userId: item.ownerId, status: "ACTIVE" }, select: { id: true } })) ? item.ownerId : null;
  return inTransaction(ctx, async (c) => {
    // Registros que quedaron "structuring" por un fallo anterior también se pueden convertir
    const claim = await c.db.sonarItem.updateMany({ where: { id: item.id, linkedId: null }, data: { status: "structuring" } });
    if (!claim.count) return c.db.sonarItem.findFirstOrThrow({ where: { id: item.id } });
    let linkedType: string, linkedId: string;
    if (target.module === "tasks") {
      const t = await createTask(c, { title: item.title.slice(0, 200), description: item.description ?? undefined, assigneeId: ownerId ?? undefined, sourceType: "sonar_item", sourceId: item.id });
      linkedType = "task"; linkedId = t.id;
    } else if (target.module === "knowledge") {
      const k = await createKnowledge(c, {
        type: item.kind === "PROCESS" ? "PROCESS" : "ARTICLE", title: item.title, body: item.description ?? "",
        ownerId, criticality: "MEDIUM",
      }, { allowRepeat: true });
      linkedType = "knowledge"; linkedId = k.id;
      if (ownerId) await link(c, "USER", ownerId, "KNOWS", "KNOWLEDGE", linkedId);
    } else {
      const fp = `sonar:${item.id}`;
      const ins = await c.db.insight.upsert({
        where: { organizationId_fingerprint: { organizationId: c.orgId, fingerprint: fp } },
        update: {},
        create: {
          organizationId: c.orgId, detectorKey: "sonar", fingerprint: fp,
          kind: item.kind === "OPPORTUNITY" ? "OPPORTUNITY" : "RISK", severity: item.kind === "RISK" ? "HIGH" : "MEDIUM",
          title: item.title, detail: item.description, recommendedAction: "Definir plan de acción a partir de la sesión Sonar",
          responsibleUserId: ownerId,
        },
      });
      linkedType = "insight"; linkedId = ins.id;
    }
    return c.db.sonarItem.update({ where: { id: item.id }, data: { linkedType, linkedId, status: "structured" } });
  });
}

/** Cifras por sesión: registros y cuántos ya se convirtieron en algo estructurado. */
export async function sonarSessionStats(ctx: ExecContext) {
  const rows = await ctx.db.sonarItem.groupBy({ by: ["sessionId", "status"], _count: { _all: true } });
  const out = new Map<string, { total: number; structured: number }>();
  for (const r of rows) {
    const s = out.get(r.sessionId) ?? { total: 0, structured: 0 };
    s.total += r._count._all;
    if (r.status === "structured") s.structured += r._count._all;
    out.set(r.sessionId, s);
  }
  return out;
}
