import { redirect } from "next/navigation";
import { requireModule, type OrgContext } from "@/lib/core/context";
import { json, type TenantDb } from "@/lib/core/db";
import { prisma } from "@/lib/core/prisma";
import { E } from "./engine";

/**
 * Persistencia de Flipper. Replica el modelo de la versión en la nube de OR-K Flipper:
 *  · settings  → parámetros comerciales + catálogo + consecutivo (lo edita quien tiene flipper.internal)
 *  · internal  → equipo, costos y notas privadas (solo flipper.internal; nunca se envía a los demás)
 *  · clients / quotes → un documento JSON por registro (flipper.write)
 *  · draft     → la cotización en curso de cada usuario
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Doc = Record<string, any>;

export type FlipperPerms = { write: boolean; internal: boolean; approve: boolean };

/**
 * `internal` = costos, equipo, márgenes, rentabilidad, horas internas y notas privadas. Un rol con la restricción
 * "Ocultar costos, márgenes y utilidad" (deny:costs) nunca la recibe, aunque tenga flipper.internal o "*".
 * `approve` = aprobar cotizaciones y descuentos por encima del máximo (flipper.approve, o acceso interno).
 */
export function flipperPerms(ctx: OrgContext): FlipperPerms {
  const internal = ctx.can("flipper.internal") && !ctx.restricted("deny:costs");
  return { write: ctx.can("flipper.write"), internal, approve: internal || ctx.can("flipper.approve") };
}

/** Páginas internas (rentabilidad, equipo y costos, configuración): flipper.internal y sin la restricción de costos. */
export async function requireFlipperInternal() {
  const ctx = await requireModule("flipper", "flipper.internal");
  if (!flipperPerms(ctx).internal) redirect("/forbidden");
  return ctx;
}

/** Otra persona guardó antes: no se sobrescriben sus cambios. */
export class FlipperConflictError extends Error {
  conflict = true;
  constructor(what: string) {
    super(`Otra persona cambió ${what}; recarga para ver sus cambios. Tu cotización en curso se conserva.`);
  }
}

/** Parámetros de margen que solo ve quien tiene acceso interno. */
const MARGIN_KEYS = ["marginTargetPct", "marginTolerancePct"];

/** Límites de una cotización: el cálculo recorre cada unidad, así que cantidades absurdas bloquearían el servidor. */
export const QUOTE_LIMITS = { lines: 200, qty: 1000 };
function quoteProblem(q: Doc): string | null {
  if (q.lines.length > QUOTE_LIMITS.lines) return `Una cotización admite hasta ${QUOTE_LIMITS.lines} capacidades`;
  for (const l of q.lines) {
    const n = Number(l?.qty);
    if (!Number.isInteger(n) || n < 0 || n > QUOTE_LIMITS.qty) return `Cantidad inválida en una capacidad: se admiten hasta ${QUOTE_LIMITS.qty} unidades`;
  }
  return null;
}

/** Horas internas (nunca se muestran al cliente): solo las recibe quien tiene acceso interno. */
function stripCapHours(cap: Doc): Doc {
  if (!isObj(cap)) return cap;
  const c: Doc = { ...cap };
  delete c.fixedHours;
  if (Array.isArray(c.resources)) c.resources = c.resources.map((r: Doc) => { if (!isObj(r)) return r; const x = { ...r }; delete x.hours; return x; });
  return c;
}
function stripQuoteHours(q: Doc | null): Doc | null {
  if (!isObj(q) || !isObj(q.catalog)) return q;
  return { ...q, catalog: Object.fromEntries(Object.entries(q.catalog).map(([k, c]) => [k, stripCapHours(c as Doc)])) };
}
/** Devuelve a la copia de tarifas las horas internas que el navegador no tenía (usuarios sin acceso interno). */
function restoreCapHours(cap: Doc, src: Doc | undefined): Doc {
  if (!isObj(cap) || !isObj(src)) return cap;
  const out: Doc = { ...cap };
  if (src.fixedHours !== undefined) out.fixedHours = src.fixedHours;
  if (Array.isArray(out.resources) && Array.isArray(src.resources)) {
    out.resources = out.resources.map((r: Doc) => {
      const from = src.resources.find((x: Doc) => x?.key === r?.key);
      return isObj(r) && from && from.hours !== undefined ? { ...r, hours: from.hours } : r;
    });
  }
  return out;
}

/** Fecha de hoy en Colombia (las cotizaciones vencen por día de Bogotá, no por UTC). */
const bogotaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });

/** Estado inicial para el cliente (sin información interna si el usuario no la puede ver). */
export async function loadFlipper(ctx: OrgContext) {
  const perms = flipperPerms(ctx);
  const [settingsRow, internalRow, clients, quotes, draft] = await Promise.all([
    ctx.db.flipperSettings.findFirst(),
    perms.internal ? ctx.db.flipperInternal.findFirst() : null,
    ctx.db.flipperClient.findMany({ orderBy: { updatedAt: "asc" } }),
    ctx.db.flipperQuote.findMany({ orderBy: { updatedAt: "desc" } }),
    ctx.db.flipperDraft.findFirst({ where: { userId: ctx.user.id } }),
  ]);
  const sd = (settingsRow?.data ?? {}) as Doc;
  const internal = (internalRow?.data ?? null) as Doc | null;
  const notes: Record<string, string> = (internal?.notes as Record<string, string>) ?? {};
  const quoteDocs = quotes.map((q) => {
    const d = perms.internal ? (q.data as Doc) : stripQuoteHours(q.data as Doc)!;
    return perms.internal && notes[q.id] ? { ...d, privateNotes: notes[q.id] } : d;
  });
  let draftDoc = (draft?.data ?? null) as Doc | null;
  if (draftDoc && !perms.internal) draftDoc = stripQuoteHours(draftDoc);
  if (draftDoc && perms.internal && notes[`__draft_${ctx.user.id}`]) draftDoc.privateNotes = notes[`__draft_${ctx.user.id}`];
  const catalog = (sd.catalog ?? E.defaultCatalog()) as Doc[];

  return {
    perms,
    userId: ctx.user.id,
    /** true cuando la organización aún no tiene configuración guardada (se usa el catálogo inicial). */
    fresh: !sd.catalog,
    /** Versión de cada registro: el servidor rechaza un guardado hecho sobre datos que otra persona ya cambió. */
    versions: {
      settings: settingsRow?.version ?? 0,
      internal: internalRow?.version ?? 0,
      quotes: Object.fromEntries(quotes.map((q) => [q.id, q.version])) as Record<string, number>,
    } as FlipperVersions,
    state: {
      schema: E.SCHEMA_VERSION,
      app: "OR-K Flipper",
      settings: {
        ...Object.fromEntries(Object.entries((sd.settings ?? {}) as Doc).filter(([k]) => perms.internal || !MARGIN_KEYS.includes(k))),
        companyName: sd.settings?.companyName || ctx.org.branding.displayName || ctx.org.name,
        ...(perms.internal && internal ? { team: internal.team, capProfiles: internal.capProfiles } : {}),
      },
      catalog: perms.internal ? catalog : catalog.map(stripCapHours),
      counters: sd.counters ?? { quote: 0 },
      costs: perms.internal ? (internal?.costs ?? {}) : {},
      clients: clients.map((c) => c.data as Doc),
      quotes: quoteDocs,
      draft: draftDoc,
      hasInternal: !!internal,
    } as Doc,
  };
}

export type FlipperVersions = { settings: number; internal: number; quotes: Record<string, number> };

export type FlipperSyncPayload = {
  settings?: { settings: Doc; catalog: Doc[]; counters: Doc };
  counters?: Doc;
  internal?: { team: Doc[]; capProfiles: Doc; costs: Doc; notes: Record<string, string> };
  clients?: { upsert: Doc[]; remove: string[] };
  quotes?: { upsert: Doc[]; remove: string[] };
  draft?: Doc | null;
  /** Versiones sobre las que el navegador hizo los cambios. Sin este dato (scripts antiguos) no se comprueba. */
  versions?: Partial<FlipperVersions>;
};

/** Lo que el servidor cambió al guardar: el navegador lo aplica a su copia. */
export type FlipperSyncResult = {
  versions: { settings?: number; internal?: number; quotes: Record<string, number> };
  /** Cotizaciones a las que el servidor les dio otro id (el del navegador ya existía en otra empresa) */
  quoteIds: Record<string, string>;
  clientIds: Record<string, string>;
  /** Consecutivo definitivo por id de cotización (cuando el propuesto ya estaba en uso) */
  numbers: Record<string, string>;
  /** Responsable registrado por el servidor en cada descuento: { [quoteId]: { [discountId]: nombre } } */
  authorizedBy: Record<string, Record<string, { name: string; id: string }>>;
  counter: number;
};

const isObj = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);
const idOk = (v: unknown): v is string => typeof v === "string" && /^[\w-]{3,80}$/.test(v);

/** JSON con llaves ordenadas: compara documentos sin depender del orden de las llaves. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
/** Lo que define el precio de una capacidad (sin textos ni horas internas). */
function capPriceKey(cap: Doc | undefined): string {
  if (!isObj(cap)) return "";
  const n = (x: unknown) => E.nonNeg(x);
  return stable({
    price: n(cap.price), taxable: cap.taxable !== false,
    resources: (Array.isArray(cap.resources) ? cap.resources : []).map((r: Doc) => ({ key: r?.key, perUnit: n(r?.perUnit), refValue: n(r?.refValue) })),
    extras: (Array.isArray(cap.extras) ? cap.extras : []).map((x: Doc) => ({ id: x?.id, price: n(x?.price), amount: n(x?.amount), resourceKey: x?.resourceKey })),
  });
}
const DISCOUNT_FIELDS = ["type", "value", "target"] as const;
const discountChanged = (d: Doc, prev: Doc | undefined) => !prev || DISCOUNT_FIELDS.some((k) => String(d[k] ?? "") !== String(prev[k] ?? ""));

/** Consecutivo con el prefijo de la empresa y el año de Colombia: COT-2026-0001. */
function formatNumber(prefixRaw: unknown, n: number) {
  const prefix = String(prefixRaw || "COT").replace(/[^A-Za-z0-9]/g, "") || "COT";
  return `${prefix}-${bogotaToday().slice(0, 4)}-${String(n).padStart(4, "0")}`;
}

/** Guarda los cambios que envía el navegador en una sola transacción. Cada bloque exige su permiso. */
export async function syncFlipper(ctx: OrgContext, p: FlipperSyncPayload): Promise<FlipperSyncResult> {
  const perms = flipperPerms(ctx);
  const actor = ctx.user.id;
  const result: FlipperSyncResult = { versions: { quotes: {} }, quoteIds: {}, clientIds: {}, numbers: {}, authorizedBy: {}, counter: 0 };

  // Permisos y validaciones antes de escribir nada: un bloque rechazado no deja el resto guardado a medias
  if (p.settings) {
    if (!perms.internal) throw new Error("Solo un administrador de Flipper puede cambiar la configuración y el catálogo");
    if (!isObj(p.settings.settings) || !Array.isArray(p.settings.catalog)) throw new Error("Configuración inválida");
  }
  if (p.internal && !perms.internal) throw new Error("Sin permiso para la información interna de Flipper");
  if (p.clients && !perms.write) throw new Error("Sin permiso para editar clientes de Flipper");
  if (p.quotes && !perms.write) throw new Error("Sin permiso para editar cotizaciones de Flipper");
  const quotesIn: Doc[] = p.quotes ? p.quotes.upsert.filter((q) => isObj(q) && idOk(q.id) && Array.isArray(q.lines)).map((q) => ({ ...q })) : [];
  const clientsIn: Doc[] = p.clients ? p.clients.upsert.filter((c) => isObj(c) && idOk(c.id)).map((c) => ({ ...c })) : [];
  for (const q of quotesIn) {
    const problem = quoteProblem(q);
    if (problem) throw new Error(problem);
  }
  let draftIn: Doc | null | undefined = p.draft === undefined ? undefined : isObj(p.draft) ? { ...p.draft } : null;
  const notesIn = p.internal && isObj(p.internal.notes) ? { ...p.internal.notes } : undefined;

  // Los ids los genera el navegador y son únicos en toda la base: si ya existe en otra empresa, se le da uno nuevo
  // (así nunca falla el guardado a medias ni se toca el registro ajeno).
  const foreignIds = (rows: { id: string; organizationId: string }[]) => new Set(rows.filter((r) => r.organizationId !== ctx.orgId).map((r) => r.id));
  const [foreignClients, foreignQuotes] = await Promise.all([
    clientsIn.length ? prisma.flipperClient.findMany({ where: { id: { in: clientsIn.map((c) => c.id) } }, select: { id: true, organizationId: true } }).then(foreignIds) : new Set<string>(),
    quotesIn.length ? prisma.flipperQuote.findMany({ where: { id: { in: quotesIn.map((q) => q.id) } }, select: { id: true, organizationId: true } }).then(foreignIds) : new Set<string>(),
  ]);
  for (const c of clientsIn) if (foreignClients.has(c.id)) { const nid = E.uid("cli"); result.clientIds[c.id] = nid; c.id = nid; }
  const remapClient = (q: Doc | null | undefined) => {
    if (!q) return;
    if (result.clientIds[q.clientId]) q.clientId = result.clientIds[q.clientId];
    if (isObj(q.client) && result.clientIds[q.client.id]) q.client = { ...q.client, id: result.clientIds[q.client.id] };
  };
  for (const q of quotesIn) {
    remapClient(q);
    if (foreignQuotes.has(q.id)) {
      const nid = E.uid("q"); result.quoteIds[q.id] = nid;
      if (notesIn && notesIn[q.id] !== undefined) { notesIn[nid] = notesIn[q.id]; delete notesIn[q.id]; }
      if (draftIn && draftIn.id === q.id) draftIn = { ...draftIn, id: nid };
      q.id = nid;
    }
  }
  remapClient(draftIn);

  await ctx.db.$transaction(async (t) => {
    const tx = t as unknown as TenantDb;
    // Un solo escritor a la vez para la configuración y el consecutivo de esta empresa
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`flipper-settings:${ctx.orgId}`}))::text`;
    const settingsRow = await tx.flipperSettings.findFirst();
    const cur = (settingsRow?.data ?? {}) as Doc;
    const curCatalog = (cur.catalog ?? E.defaultCatalog()) as Doc[];
    const curSettings = (cur.settings ?? {}) as Doc;
    let counter = Math.max(Number(cur.counters?.quote) || 0, perms.write ? Number(p.counters?.quote) || 0 : 0, Number(p.settings?.counters?.quote) || 0);
    let settingsData: Doc | null = null;
    let bumpSettings = false;

    if (p.settings) {
      if (p.versions?.settings !== undefined && settingsRow && settingsRow.version !== p.versions.settings) throw new FlipperConflictError("la configuración o el catálogo");
      settingsData = { settings: { ...p.settings.settings, team: undefined, capProfiles: undefined }, catalog: p.settings.catalog };
      bumpSettings = true;
    }

    /* ---------- cotizaciones ---------- */
    const stored = new Map((quotesIn.length ? await tx.flipperQuote.findMany({ where: { id: { in: quotesIn.map((q) => q.id) } } }) : []).map((r) => [r.id, r]));
    const pricing = { ...E.defaultPricing(), ...((settingsData?.settings ?? curSettings).pricing ?? {}) };
    const legacyRules = { ...E.defaultPricing(), comboEnabled: false, maxHoursPerUnit: 0, volumeEnabled: false };
    const effSettings = { ...E.defaultSettings(), ...(settingsData?.settings ?? curSettings) };
    const catalogNow = (settingsData?.catalog ?? curCatalog) as Doc[];
    const removed = new Set((p.quotes?.remove ?? []).filter(idOk));

    for (const q of quotesIn) {
      const prev = stored.get(q.id);
      const prevDoc = (prev?.data ?? null) as Doc | null;
      if (prev && p.versions?.quotes && p.versions.quotes[q.id] !== prev.version) throw new FlipperConflictError(`la cotización ${prev.number ?? q.name ?? ""}`.trim());

      // Tarifas y reglas: quien no tiene acceso interno solo usa las del catálogo vigente o las que la cotización ya tenía
      const catalogIn: Doc = isObj(q.catalog) ? { ...q.catalog } : {};
      for (const [capId, cap] of Object.entries(catalogIn)) {
        const fromQuote = prevDoc?.catalog?.[capId] as Doc | undefined;
        const fromCatalog = catalogNow.find((c) => c?.id === capId);
        if (!perms.internal) {
          const k = capPriceKey(cap as Doc);
          const sameAsQuote = !!fromQuote && k === capPriceKey(fromQuote);
          if (!sameAsQuote && k !== capPriceKey(fromCatalog)) throw new Error(`Solo quien tiene acceso interno de Flipper puede cambiar el precio o el contenido de «${(cap as Doc)?.name ?? capId}». Restaura la tarifa del catálogo o pide a un administrador que la ajuste.`);
          catalogIn[capId] = restoreCapHours(cap as Doc, sameAsQuote ? fromQuote : fromCatalog);
        }
      }
      q.catalog = catalogIn;
      if (!perms.internal) {
        const r = stable(q.rules ?? null);
        if (r !== stable(prevDoc?.rules ?? null) && r !== stable(pricing) && !(prevDoc && !prevDoc.rules && r === stable(legacyRules))) throw new Error("Solo quien tiene acceso interno de Flipper puede cambiar las reglas de precio de una cotización.");
        if (String(q.maxDiscountPct ?? "") !== String(prevDoc ? prevDoc.maxDiscountPct ?? "" : effSettings.maxDiscountPct ?? "") && String(q.maxDiscountPct ?? "") !== String(effSettings.maxDiscountPct ?? "")) throw new Error("Solo quien tiene acceso interno de Flipper puede cambiar el descuento máximo de una cotización.");
        if (E.nonNeg(q.ivaBp) !== E.nonNeg(prevDoc ? prevDoc.ivaBp : E.pctToBp(effSettings.ivaPct)) && E.nonNeg(q.ivaBp) !== E.pctToBp(effSettings.ivaPct)) throw new Error("Solo quien tiene acceso interno de Flipper puede cambiar el IVA de una cotización.");
      }

      // Descuentos: el responsable lo registra el servidor (el usuario que lo crea o cambia), no un texto libre
      const prevDisc = new Map(((prevDoc?.discounts ?? []) as Doc[]).filter(isObj).map((d) => [String(d.id), d]));
      const discounts = (Array.isArray(q.discounts) ? q.discounts : []).filter(isObj).map((d: Doc) => ({ ...d }));
      let touched = false;
      for (const d of discounts) {
        const before = prevDisc.get(String(d.id));
        if (discountChanged(d, before)) {
          touched = true;
          d.authorizedBy = ctx.user.name; d.authorizedById = actor;
          (result.authorizedBy[q.id] ??= {})[String(d.id)] = { name: ctx.user.name, id: actor };
        } else {
          d.authorizedBy = before!.authorizedBy ?? ""; d.authorizedById = before!.authorizedById ?? null;
        }
      }
      q.discounts = discounts;
      if (touched && !perms.approve) {
        const maxBp = E.pctToBp(q.maxDiscountPct ?? effSettings.maxDiscountPct);
        const over = discounts.some((d) => d.type === "pct" && E.pctToBp(d.value) > maxBp);
        let totalOver = false;
        try {
          const t = E.computeTotals({ ...q, privateNotes: "" });
          const manual = t.discounts - t.combo.amount - t.volume.amount;
          totalOver = manual > E.applyBp(t.commercial, maxBp);
        } catch { totalOver = false; }
        if (over || totalOver) throw new Error(`Los descuentos superan el máximo permitido de ${q.maxDiscountPct ?? effSettings.maxDiscountPct}%. Solo un usuario con permiso para aprobar cotizaciones de Flipper puede autorizarlos.`);
      }

      // Estado «Aprobada»: solo quien puede aprobar
      if (q.status === "Aprobada" && prevDoc?.status !== "Aprobada" && !perms.approve) throw new Error("Solo un usuario con permiso para aprobar cotizaciones de Flipper puede marcarla como Aprobada.");
    }

    // Consecutivo atómico: el propuesto por el navegador se respeta si está libre; si no, se asigna el siguiente
    const claims = quotesIn.filter((q) => q.number && String(q.number) !== (stored.get(q.id)?.number ?? null));
    if (claims.length) {
      const prefix = (settingsData?.settings ?? curSettings).quotePrefix;
      const taken = new Set((await tx.flipperQuote.findMany({ where: { number: { not: null } }, select: { id: true, number: true } }))
        .filter((r) => !removed.has(r.id) && !quotesIn.some((q) => q.id === r.id)).map((r) => r.number as string));
      for (const q of quotesIn) if (q.number && !claims.includes(q)) taken.add(String(q.number));
      for (const q of claims) {
        let num = String(q.number).slice(0, 60);
        if (taken.has(num)) {
          do { counter++; num = formatNumber(prefix, counter); } while (taken.has(num));
          result.numbers[q.id] = num;
          if (draftIn && draftIn.id === q.id && draftIn.number === q.number) draftIn = { ...draftIn, number: num };
        }
        const m = /-(\d+)$/.exec(num);
        if (m && num === formatNumber(prefix, Number(m[1]))) counter = Math.max(counter, Number(m[1]));
        q.number = num; taken.add(num);
      }
    }
    result.counter = counter;

    // Configuración y consecutivo (el consecutivo nunca retrocede y no cuenta como cambio de la configuración)
    if (settingsData || counter !== (Number(cur.counters?.quote) || 0) || (!settingsRow && p.counters && perms.write)) {
      const data = json({ ...(settingsData ?? { ...cur, catalog: curCatalog, settings: curSettings }), counters: { ...(cur.counters ?? {}), quote: counter } });
      const version = (settingsRow?.version ?? 0) + (bumpSettings ? 1 : 0);
      if (settingsRow) await tx.flipperSettings.update({ where: { id: settingsRow.id }, data: { data, version, updatedById: actor } });
      else await tx.flipperSettings.create({ data: { organizationId: ctx.orgId, data, version, updatedById: actor } });
      if (bumpSettings) result.versions.settings = version;
    }

    if (p.internal) {
      const row = await tx.flipperInternal.findFirst({ select: { id: true, version: true } });
      const base = p.versions?.internal;
      if (row && base !== undefined && row.version !== base) throw new FlipperConflictError("el equipo, los costos o las notas privadas");
      const data = json({ ...p.internal, notes: notesIn ?? {} });
      if (row) {
        const n = await tx.flipperInternal.updateMany({ where: { id: row.id, version: row.version }, data: { data, version: { increment: 1 }, updatedById: actor } });
        if (!n.count) throw new FlipperConflictError("el equipo, los costos o las notas privadas");
        result.versions.internal = row.version + 1;
      } else {
        await tx.flipperInternal.create({ data: { organizationId: ctx.orgId, data, version: 1, updatedById: actor } });
        result.versions.internal = 1;
      }
    }

    if (p.clients) {
      for (const c of clientsIn) {
        const data = json(c);
        const name = String(c.name ?? "").slice(0, 200);
        await tx.flipperClient.upsert({ where: { id: c.id }, create: { id: c.id, organizationId: ctx.orgId, name, data, updatedById: actor }, update: { name, data, updatedById: actor } });
      }
      const rm = p.clients.remove.filter(idOk);
      if (rm.length) await tx.flipperClient.deleteMany({ where: { id: { in: rm } } });
    }

    if (p.quotes) {
      // Primero se borran (un consecutivo liberado puede reutilizarse en el mismo guardado)
      if (removed.size) await tx.flipperQuote.deleteMany({ where: { id: { in: [...removed] } } });
      for (const q of quotesIn) {
        const doc = { ...q, privateNotes: "" };
        let net = 0;
        try { net = E.computeTotals(doc).net; } catch { net = 0; }
        const row = { number: q.number ? String(q.number) : null, clientName: String(q.client?.name ?? ""), status: String(q.status ?? "Borrador"), net, data: json(doc), updatedById: actor };
        const prev = stored.get(q.id);
        if (prev) {
          const n = await tx.flipperQuote.updateMany({ where: { id: q.id, version: prev.version }, data: { ...row, version: { increment: 1 } } });
          if (!n.count) throw new FlipperConflictError(`la cotización ${prev.number ?? ""}`.trim());
          result.versions.quotes[q.id] = prev.version + 1;
        } else {
          await tx.flipperQuote.create({ data: { id: q.id, organizationId: ctx.orgId, ...row, version: 1 } });
          result.versions.quotes[q.id] = 1;
        }
      }
    }

    if (draftIn !== undefined) {
      const data = draftIn ? json({ ...draftIn, privateNotes: "" }) : undefined;
      await tx.flipperDraft.upsert({
        where: { organizationId_userId: { organizationId: ctx.orgId, userId: ctx.user.id } },
        create: { organizationId: ctx.orgId, userId: ctx.user.id, data },
        update: { data: data ?? json(null) },
      });
    }
  }, { timeout: 20_000 });

  return result;
}
