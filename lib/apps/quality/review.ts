import type { ExecContext } from "@/lib/core/context";
import { scoreOf } from "@/lib/forms/types";
import { coDate, coDay, coMonthStart } from "../sst/dates";
import { computeIndicators, CURRENT_RECORD, lastMonths, manualIndicators, type IndicatorResult } from "./indicators";
import { formOf } from "./catalog";
import { NC_SOURCE } from "./nc";
import { auditResultsForPeriod } from "./audits";

/**
 * Borrador de la revisión por la dirección (ISO 9001:2015 9.3.2): arma cada entrada con los datos de la app
 * desde la revisión anterior (o de los últimos 12 meses si es la primera). La dirección lo revisa, lo completa y escribe las salidas (9.3.3).
 */

type Db = ExecContext["db"];
type Data = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const rows = (v: unknown) => (Array.isArray(v) ? (v as Record<string, string>[]) : []);
const fmt = (i: Pick<IndicatorResult, "value" | "unit">) => (i.value === null ? "sin datos" : `${i.value.toLocaleString("es-CO", { maximumFractionDigits: 1 })}${i.unit === "%" ? " %" : ""}`);
const line = (i: IndicatorResult) => `${i.label}: ${fmt(i)} (meta ${i.better === "up" ? "≥" : "≤"} ${i.goal}${i.unit === "%" ? " %" : ""}) · ${i.status === "ok" ? "cumple" : i.status === "warn" ? "cerca de la meta" : i.status === "bad" ? "no cumple" : "sin datos"}`;
const pl = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const tally = (xs: string[]) => {
  const m = new Map<string, number>();
  for (const x of xs) if (x) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}: ${n}`).join(" · ");
};

/**
 * Periodo que cubre la revisión: desde la revisión por la dirección anterior hasta hoy; si no hay ninguna,
 * los últimos 12 meses.
 */
export async function reviewPeriod(ctx: { db: Db }, now = new Date()) {
  const lastRvd = await ctx.db.qualityRecord.findFirst({ where: { status: { notIn: ["void", "superseded"] }, formKey: "revision-direccion", date: { lte: now } }, orderBy: { date: "desc" } });
  const months = lastMonths(now);
  const from = lastRvd?.date ?? coMonthStart(Number(months[0].slice(0, 4)), Number(months[0].slice(5)) - 1);
  return { from, to: now, lastRvd, label: `${coDate(from)} a ${coDate(now)}`, sinceLastReview: !!lastRvd };
}

export async function managementReviewDraft(ctx: { db: Db; org?: { settings: Record<string, unknown> } }, now = new Date()): Promise<Record<string, string>> {
  const { from, lastRvd, label } = await reviewPeriod(ctx, now);
  const live = { status: { not: "void" } };
  const [recs, lastCtx, lastPin, lastPol, ncs, ind, manual] = await Promise.all([
    ctx.db.qualityRecord.findMany({ where: { ...live, date: { gte: from, lte: now }, ...(lastRvd ? { id: { not: lastRvd.id } } : {}) }, select: { code: true, formKey: true, date: true, data: true, title: true, status: true }, orderBy: { date: "asc" } }),
    ctx.db.qualityRecord.findFirst({ where: { ...live, formKey: "contexto" }, orderBy: { date: "desc" } }),
    ctx.db.qualityRecord.findFirst({ where: { ...live, formKey: "partes-interesadas" }, orderBy: { date: "desc" } }),
    ctx.db.qualityRecord.findFirst({ where: { ...live, formKey: "politica" }, orderBy: { date: "desc" } }),
    ctx.db.nonconformity.findMany({ where: { createdAt: { gte: from, lte: now } }, select: { code: true, status: true, kind: true, origin: true, rootCause: true } }),
    computeIndicators(ctx, now, { since: from }),
    manualIndicators(ctx),
  ]);
  const of = (k: string) => recs.filter((r) => r.formKey === k);
  const I = new Map(ind.map((i) => [i.key, i]));
  const out: Record<string, string> = {
    period: label,
    date: coDay(now),
  };

  // a) Acciones de la revisión anterior
  if (lastRvd) {
    const dec = rows((lastRvd.data as Data).decisions).filter((d) => d.action);
    const today = coDay(now);
    out.in_a = dec.length
      ? `Revisión ${lastRvd.code} del ${coDate(lastRvd.date)}:\n${dec.map((d) => `- ${d.action}${d.owner ? ` · ${d.owner}` : ""}${d.date ? ` · ${d.date}${d.date < today ? " (vencida: verificar cumplimiento)" : ""}` : ""}`).join("\n")}`
      : `Revisión ${lastRvd.code} del ${coDate(lastRvd.date)}: no registró decisiones.`;
  } else out.in_a = "Primera revisión por la dirección registrada en el sistema.";

  // b) Cambios en las cuestiones externas e internas
  const b: string[] = [];
  if (lastCtx) {
    const d = lastCtx.data as Data;
    b.push(`Análisis de contexto ${lastCtx.code} (${coDate(lastCtx.date)}): ${pl(rows(d.internal).filter((r) => r.desc).length, "cuestión interna", "cuestiones internas")} y ${pl(rows(d.external).filter((r) => r.desc).length, "externa", "externas")}.${str(d.strategies) ? ` Estrategias: ${str(d.strategies)}` : ""}`);
  } else b.push("No hay análisis de contexto registrado.");
  if (lastPin) {
    const p = rows((lastPin.data as Data).parties).filter((r) => r.party);
    const gaps = p.filter((r) => r.ok === "No" || r.ok === "Parcial");
    b.push(`Partes interesadas ${lastPin.code}: ${pl(p.length, "identificada", "identificadas")}${gaps.length ? `; requisitos sin cumplir o parciales: ${gaps.map((g) => g.party).join(", ")}` : "; todos los requisitos se cumplen"}.`);
  }
  const changes = of("cambio");
  if (changes.length) b.push(`Cambios gestionados en el periodo (${changes.length}): ${changes.map((c) => `${c.code} ${c.title}`).join("; ")}.`);
  out.in_b = b.join("\n");

  // c.1) Satisfacción y retroalimentación
  const c1: string[] = [line(I.get("satisfaction")!)];
  const sat = formOf("satisfaccion")!.scores![0];
  const satAvg = of("satisfaccion").map((r) => scoreOf(sat, r.data as Data)?.value).filter((v): v is number => v !== undefined);
  if (satAvg.length) c1.push(`Promedio de satisfacción: ${(satAvg.reduce((a, b) => a + b, 0) / satAvg.length).toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} de 4 en ${pl(satAvg.length, "encuesta", "encuestas")}.`);
  const pqr = of("queja");
  c1.push(pqr.length ? `Quejas, reclamos y sugerencias: ${tally(pqr.map((r) => str((r.data as Data).kind)))}. ${line(I.get("complaints_on_time")!)}` : "No se recibieron quejas ni reclamos en el periodo.");
  const deliveries = of("entrega");
  const unhappy = deliveries.filter((r) => str((r.data as Data).satisfied) === "No");
  if (deliveries.length) c1.push(`Actas de entrega: ${deliveries.length}; clientes no satisfechos con la entrega: ${unhappy.length}.`);
  out.in_c1 = c1.join("\n");

  // c.2) Objetivos de calidad
  if (lastPol) {
    const objs = rows((lastPol.data as Data).objectives).filter((o) => o.objective);
    const byName = new Map(manual.map((m) => [m.name.toLowerCase(), m]));
    out.in_c2 = objs.length ? objs.map((o) => {
      const m = byName.get((o.indicator ?? "").toLowerCase()) ?? byName.get(o.objective.toLowerCase());
      return `- ${o.objective}${o.goal ? ` (meta ${o.goal})` : ""}: ${m ? `${m.value} en ${m.period} · ${m.meets ? "cumple" : "no cumple"}` : "sin medición registrada"}`;
    }).join("\n") : `La política ${lastPol.code} no tiene objetivos registrados.`;
  } else out.in_c2 = "No hay política y objetivos de calidad registrados.";

  // c.3) Desempeño de los procesos y conformidad del producto
  const c3 = [line(I.get("on_time")!), line(I.get("first_pass")!), line(I.get("outputs_nc")!)];
  const snc = of("salida-nc");
  if (snc.length) c3.push(`Salidas no conformes por tipo: ${tally(snc.map((r) => str((r.data as Data).kind)))}.`);
  if (manual.length) c3.push(`Indicadores de proceso medidos: ${manual.length}, fuera de meta: ${manual.filter((m) => !m.meets).map((m) => m.name).join(", ") || "ninguno"}.`);
  out.in_c3 = c3.join("\n");

  // c.4) No conformidades y acciones correctivas
  const open = ncs.filter((n) => n.status !== "closed");
  out.in_c4 = ncs.length ? [
    `No conformidades registradas: ${ncs.length} (${ncs.filter((n) => n.kind === "IMPROVEMENT").length} de mejora); abiertas: ${open.length}; cerradas: ${ncs.length - open.length}.`,
    `Por origen: ${tally(ncs.map((n) => n.origin ?? "Sin origen")) || "—"}.`,
    open.filter((n) => n.kind === "CORRECTIVE" && !n.rootCause).length ? `Abiertas sin causa raíz: ${open.filter((n) => n.kind === "CORRECTIVE" && !n.rootCause).map((n) => n.code).join(", ")}.` : "",
    line(I.get("actions_on_time")!), line(I.get("nc_effective")!),
  ].filter(Boolean).join("\n") : "No se registraron no conformidades en el periodo.";

  // c.5) Seguimiento y medición
  out.in_c5 = ind.map(line).join("\n");

  // c.6) Auditorías
  const reports = of("auditoria-informe");
  const findings = reports.flatMap((r) => rows((r.data as Data).findings).filter((f) => f.kind || f.desc));
  const structured = await auditResultsForPeriod(ctx.db, from, now);
  out.in_c6 = [
    line(I.get("audit_program")!),
    ...(structured?.lines ?? []),
    reports.length ? `Informes de auditoría interna (formato): ${reports.length}. Hallazgos: ${tally(findings.map((f) => f.kind || "Sin tipo")) || "ninguno"}.` : structured ? "" : "No hay informes de auditoría interna en el periodo.",
    ...reports.map((r) => `- ${r.code} ${r.title}: ${str((r.data as Data).conclusions).slice(0, 300)}`),
  ].filter(Boolean).join("\n");

  // c.7) Proveedores
  const prv = of("proveedor");
  const prs = formOf("proveedor")!.scores![0];
  const rejected = prv.filter((r) => (scoreOf(prs, r.data as Data)?.value ?? 99) < 21);
  out.in_c7 = prv.length
    ? `${line(I.get("suppliers_ok")!)}\nEvaluaciones: ${prv.length}.${rejected.length ? ` No aprobados: ${rejected.map((r) => r.title).join(", ")}.` : ""}`
    : "No se evaluaron proveedores en el periodo.";

  // d) Recursos (personas competentes)
  const training = of("formacion"), induction = of("induccion");
  out.in_d = [
    `Capacitaciones evaluadas: ${training.length}. ${line(I.get("training_ok")!)}`,
    `Inducciones y reinducciones: ${induction.length}.`,
    "Infraestructura, ambiente y recursos financieros: completar.",
  ].join("\n");

  // e) Riesgos y oportunidades
  // Mapa de riesgos vigente: de cada riesgo solo cuenta su última valoración (las reevaluadas quedan reemplazadas)
  const riskAll = await ctx.db.qualityRecord.findMany({ where: { ...CURRENT_RECORD, formKey: "riesgo" }, select: { data: true } });
  const rs = formOf("riesgo")!.scores!;
  const levels = riskAll.map((r) => (scoreOf(rs[1], r.data as Data) ?? scoreOf(rs[0], r.data as Data))?.band?.label ?? "Sin valorar");
  const ineffective = riskAll.filter((r) => str((r.data as Data).effective).startsWith("No eficaz")).length;
  const opps = of("oportunidad");
  out.in_e = [
    riskAll.length ? `Riesgos vigentes: ${riskAll.length} · ${tally(levels)}. Controles no eficaces: ${ineffective}.` : "No hay riesgos registrados.",
    opps.length ? `Oportunidades en el periodo: ${opps.length} · ${tally(opps.map((r) => str((r.data as Data).state) || "Sin estado"))}.` : "",
  ].filter(Boolean).join("\n");

  // f) Oportunidades de mejora
  const pending = opps.filter((r) => ["Por iniciar", "En proceso", ""].includes(str((r.data as Data).state)));
  const off = ind.filter((i) => i.status === "bad");
  out.in_f = [
    off.length ? `Metas que no se cumplen: ${off.map((i) => i.label).join(", ")}.` : "",
    pending.length ? `Oportunidades pendientes: ${pending.map((r) => `${r.code} ${r.title}`).join("; ")}.` : "",
  ].filter(Boolean).join("\n") || "Sin oportunidades pendientes registradas.";

  const tasks = await ctx.db.task.count({ where: { sourceType: NC_SOURCE, status: "OPEN" } });
  if (tasks) out.in_c4 += `\nAcciones correctivas pendientes hoy: ${tasks}.`;
  return out;
}
