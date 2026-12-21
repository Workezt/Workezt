"use client";

/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable react-hooks/immutability -- Flipper muta su estado (S) al aplicar lo que devuelve el servidor, igual que en el resto del módulo. */
import { createContext, useCallback, useContext, useEffect, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { E } from "@/lib/apps/flipper/engine";
import type { FlipperPerms, FlipperSyncPayload, FlipperSyncResult, FlipperVersions } from "@/lib/apps/flipper/server";
import { saveFlipper } from "../actions";

/**
 * Estado de Flipper en el navegador. Igual que la versión en la nube de OR-K Flipper:
 * todo el estado vive en memoria (S), cada cambio llama a commit() y los registros que
 * cambiaron se guardan en la base de datos 700 ms después.
 */
export type View = "dashboard" | "quoter" | "clients" | "catalog" | "quotes" | "scenarios" | "kpis" | "profit" | "team" | "settings";
export const VIEW_PATH: Record<View, string> = {
  dashboard: "/flipper", quoter: "/flipper/quoter", clients: "/flipper/clients", catalog: "/flipper/catalog", quotes: "/flipper/quotes",
  scenarios: "/flipper/scenarios", kpis: "/flipper/kpis", profit: "/flipper/profit", team: "/flipper/team", settings: "/flipper/settings",
};

type Modal = { id: number; title: string; body: () => ReactNode; footer?: (close: (r?: unknown) => void) => ReactNode; wide?: boolean; resolve?: (r: unknown) => void };
type Toast = { id: number; msg: string; kind: "" | "ok" | "err" };
export type SaveStatus = "ok" | "pending" | "saving" | "error";

export type Flipper = {
  S: any;
  ui: any;
  perms: FlipperPerms;
  /** Modo interno (no presentación): muestra notas privadas, ajustes de negociación e indicadores. */
  isInternal: boolean;
  /** Puede ver costos, márgenes, equipo y configuración. */
  isAdmin: boolean;
  status: SaveStatus;
  commit: () => void;
  rerender: () => void;
  go: (v: View, patch?: Record<string, unknown>) => void;
  setMode: (m: "internal" | "present") => void;
  toast: (msg: string, kind?: Toast["kind"]) => void;
  confirm: (title: string, body: ReactNode, opts?: { ok?: string; danger?: boolean; cancel?: string }) => Promise<boolean>;
  info: (title: string, body: ReactNode) => void;
  openModal: (m: Omit<Modal, "id">) => Promise<unknown>;
  closeModal: (r?: unknown) => void;
};

const Ctx = createContext<Flipper | null>(null);
export function useFlipper() {
  const f = useContext(Ctx);
  if (!f) throw new Error("useFlipper fuera de FlipperProvider");
  return f;
}

const MODE_KEY = "wz.flipper.mode";
/** Modo interno / presentación por navegador; `memMode` cubre el caso sin localStorage. */
let memMode: "internal" | "present" | null = null;
const modeListeners = new Set<() => void>();
function subscribeMode(l: () => void) { modeListeners.add(l); return () => { modeListeners.delete(l); }; }
function readMode(): "internal" | "present" {
  if (memMode) return memMode;
  try { return localStorage.getItem(MODE_KEY) === "present" ? "present" : "internal"; } catch { return "internal"; }
}
function writeMode(m: "internal" | "present") {
  memMode = m;
  try { localStorage.setItem(MODE_KEY, m); } catch {}
  modeListeners.forEach((l) => l());
}

/** Huella de lo guardado: permite enviar solo lo que cambió (como la versión en la nube). */
function snapshot(S: any, userId: string) {
  const pub = { ...S.settings };
  delete pub.team; delete pub.capProfiles;
  const notes: Record<string, string> = {};
  S.quotes.forEach((q: any) => { if (q.privateNotes) notes[q.id] = q.privateNotes; });
  if (S.draft?.privateNotes) notes[`__draft_${userId}`] = S.draft.privateNotes;
  const strip = (q: any) => { if (!q) return q; const c = E.clone(q); c.privateNotes = ""; return c; };
  return {
    settings: JSON.stringify({ settings: pub, catalog: S.catalog }),
    counters: JSON.stringify(S.counters),
    internal: JSON.stringify({ team: S.settings.team, capProfiles: S.settings.capProfiles, costs: S.costs, notes }),
    clients: Object.fromEntries(S.clients.map((c: any) => [c.id, JSON.stringify(c)])) as Record<string, string>,
    quotes: Object.fromEntries(S.quotes.map((q: any) => [q.id, JSON.stringify(strip(q))])) as Record<string, string>,
    draft: JSON.stringify(strip(S.draft)),
  };
}
type Snap = ReturnType<typeof snapshot>;

/** Aplica a un documento lo que el servidor decidió al guardar: id nuevo, consecutivo y responsable de cada descuento. */
function patchFromServer(doc: any, r: FlipperSyncResult, sentId: string) {
  if (!doc) return doc;
  const newId = r.quoteIds[sentId];
  if (doc.id === sentId) {
    if (newId) doc.id = newId;
    const finalId = newId ?? sentId;
    if (r.numbers[finalId]) doc.number = r.numbers[finalId];
    const auth = r.authorizedBy[finalId];
    if (auth && Array.isArray(doc.discounts)) doc.discounts.forEach((d: any) => { const a = auth[d.id]; if (a) { d.authorizedBy = a.name; d.authorizedById = a.id; } });
  }
  if (doc._sourceId === sentId && newId) doc._sourceId = newId;
  if (r.clientIds[doc.clientId]) doc.clientId = r.clientIds[doc.clientId];
  if (doc.client && r.clientIds[doc.client.id]) doc.client.id = r.clientIds[doc.client.id];
  return doc;
}

export function FlipperProvider({ initial, perms, userId, fresh, versions, children }: { initial: any; perms: FlipperPerms; userId: string; fresh: boolean; versions: FlipperVersions; children: ReactNode }) {
  const router = useRouter();
  // Objetos mutables y estables durante toda la visita (se crean una sola vez)
  const [S] = useState<any>(() => {
    const s = E.normalizeState(initial);
    delete s._migrated;
    // Usuarios sin acceso interno: no hay equipo ni costos en memoria
    if (!perms.internal) { s.settings.team = []; s.settings.capProfiles = {}; s.costs = {}; }
    return s;
  });
  const [ui] = useState<any>(() => ({ open: {}, open3: {}, step: 1, clientSearch: "", quoteSearch: "", quoteFilter: "all", distView: "capability", adminTab: "general", compare: [], compareGroup: null, profitQuoteId: null, clientId: null, capEditId: null }));
  const [firstSnap] = useState<Snap>(() => {
    // Organización sin configuración guardada: se sube el catálogo inicial en el primer guardado
    const snap = snapshot(S, userId);
    return { ...snap, settings: fresh ? "" : snap.settings, internal: initial.hasInternal ? snap.internal : "" };
  });
  const synced = useRef<Snap>(firstSnap);
  // Versión de cada registro tal como la conoce este navegador (control de cambios simultáneos)
  const ver = useRef<FlipperVersions>({ settings: versions.settings, internal: versions.internal, quotes: { ...versions.quotes } });
  const [, tick] = useReducer((x: number) => x + 1, 0);
  const mode = useSyncExternalStore(subscribeMode, readMode, () => "internal" as const);
  const [status, setStatus] = useState<SaveStatus>("ok");
  const [modals, setModals] = useState<Modal[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pushing = useRef(false);
  const again = useRef(false);
  const seq = useRef(0);

  const toast = useCallback((msg: string, kind: Toast["kind"] = "") => {
    const id = ++seq.current;
    setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "err" ? 5200 : 3000);
  }, []);

  const openModal = useCallback((m: Omit<Modal, "id">) => new Promise<unknown>((resolve) => {
    setModals((ms) => [...ms, { ...m, id: ++seq.current, resolve }]);
  }), []);
  const push = useCallback(async () => {
    if (pushing.current) { again.current = true; return; }
    pushing.current = true;
    setStatus("saving");
    const cur = snapshot(S, userId);
    const prev = synced.current!;
    const changed = (a: Record<string, string>, b: Record<string, string>) => Object.keys(a).filter((k) => a[k] !== b[k]);
    const p: FlipperSyncPayload = {};
    if (perms.internal && cur.settings !== prev.settings) p.settings = { ...JSON.parse(cur.settings), counters: S.counters };
    else if (cur.counters !== prev.counters) p.counters = S.counters;
    if (perms.internal && cur.internal !== prev.internal) p.internal = JSON.parse(cur.internal);
    if (perms.write) {
      const cc = changed(cur.clients, prev.clients); const cr = Object.keys(prev.clients).filter((id) => !(id in cur.clients));
      if (cc.length || cr.length) p.clients = { upsert: cc.map((id) => JSON.parse(cur.clients[id])), remove: cr };
      const qc = changed(cur.quotes, prev.quotes); const qr = Object.keys(prev.quotes).filter((id) => !(id in cur.quotes));
      if (qc.length || qr.length) p.quotes = { upsert: qc.map((id) => JSON.parse(cur.quotes[id])), remove: qr };
    }
    if (cur.draft !== prev.draft) p.draft = JSON.parse(cur.draft);
    try {
      if (Object.keys(p).length) {
        p.versions = { settings: ver.current.settings, internal: ver.current.internal, quotes: { ...ver.current.quotes } };
        const r = await saveFlipper(p);
        if (r?.error) {
          if (r.conflict) {
            // Otra persona guardó antes: no se sobrescribe. Se conserva al menos la cotización en curso.
            if (p.draft !== undefined) {
              const d = await saveFlipper({ draft: p.draft }).catch(() => null);
              if (d && !d.error) synced.current = { ...synced.current!, draft: cur.draft };
            }
            setStatus("error");
            void openModal({
              title: "Otra persona hizo cambios",
              body: () => <div className="space-y-2 text-sm"><p>{r.error}</p><p>Al recargar verás la información más reciente.</p></div>,
              footer: (close) => (<>
                <button className="fl-btn" onClick={() => close()}>Después</button>
                <button className="fl-btn primary" autoFocus onClick={() => window.location.reload()}>Recargar ahora</button>
              </>),
            });
            return;
          }
          throw new Error(r.error);
        }
        const res = r?.result;
        if (res) {
          // Versiones nuevas y ajustes del servidor (ids, consecutivos, responsables de descuentos)
          if (res.versions.settings !== undefined) ver.current.settings = res.versions.settings;
          if (res.versions.internal !== undefined) ver.current.internal = res.versions.internal;
          for (const id of p.quotes?.remove ?? []) delete ver.current.quotes[id];
          Object.assign(ver.current.quotes, res.versions.quotes);
          for (const [oldId, newId] of Object.entries(res.clientIds)) {
            const c = S.clients.find((x: any) => x.id === oldId); if (c) c.id = newId;
            if (S.activeClientId === oldId) S.activeClientId = newId;
            if (cur.clients[oldId]) { const j = JSON.parse(cur.clients[oldId]); j.id = newId; cur.clients[newId] = JSON.stringify(j); delete cur.clients[oldId]; }
          }
          const sent = (p.quotes?.upsert ?? []).map((q: any) => q.id as string);
          const reassigned: string[] = [];
          for (const id of sent) {
            const finalId = res.quoteIds[id] ?? id;
            S.quotes.forEach((q: any) => patchFromServer(q, res, id));
            patchFromServer(S.draft, res, id);
            if (cur.quotes[id]) { const j = patchFromServer(JSON.parse(cur.quotes[id]), res, id); delete cur.quotes[id]; cur.quotes[finalId] = JSON.stringify(j); }
            if (cur.draft && cur.draft !== "null") cur.draft = JSON.stringify(patchFromServer(JSON.parse(cur.draft), res, id));
            if (res.quoteIds[id]) { const n = cur.internal ? JSON.parse(cur.internal) : null; if (n?.notes?.[id] !== undefined) { n.notes[finalId] = n.notes[id]; delete n.notes[id]; cur.internal = JSON.stringify(n); } }
            if (res.numbers[finalId]) reassigned.push(res.numbers[finalId]);
          }
          if (Object.keys(res.clientIds).length) { S.quotes.forEach((q: any) => patchFromServer(q, res, "__none__")); patchFromServer(S.draft, res, "__none__"); }
          if (Object.keys(res.clientIds).length) cur.quotes = Object.fromEntries(Object.entries(cur.quotes).map(([k, v]) => [k, JSON.stringify(patchFromServer(JSON.parse(v), res, "__none__"))]));
          if (res.counter > (Number(S.counters.quote) || 0)) { S.counters.quote = res.counter; cur.counters = JSON.stringify(S.counters); }
          if (reassigned.length) toast(`El consecutivo ya estaba en uso: la cotización quedó como ${reassigned.join(", ")}.`, "ok");
          if (reassigned.length || Object.keys(res.quoteIds).length || Object.keys(res.authorizedBy).length) tick();
        }
      }
      synced.current = cur;
      setStatus("ok");
    } catch (e) {
      setStatus("error");
      toast(`No se pudo guardar: ${(e as Error).message}`, "err");
    } finally {
      pushing.current = false;
      if (again.current) { again.current = false; void push(); }
    }
  }, [S, perms, userId, toast, openModal]);

  const commit = useCallback(() => {
    tick();
    if (timer.current) clearTimeout(timer.current);
    setStatus("pending");
    timer.current = setTimeout(() => { void push(); }, 700);
  }, [push]);

  // Guarda lo pendiente antes de salir
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (timer.current && status !== "ok") { void push(); e.preventDefault(); } };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [push, status]);

  const closeModal = useCallback((r?: unknown) => {
    setModals((ms) => {
      const last = ms[ms.length - 1];
      last?.resolve?.(r);
      return ms.slice(0, -1);
    });
  }, []);
  const confirm = useCallback((title: string, body: ReactNode, o: { ok?: string; danger?: boolean; cancel?: string } = {}) =>
    openModal({
      title, body: () => <div className="space-y-2 text-sm">{body}</div>,
      footer: (close) => (<>
        <button className="fl-btn" onClick={() => close(false)}>{o.cancel ?? "Cancelar"}</button>
        <button className={`fl-btn ${o.danger ? "danger" : "primary"}`} autoFocus onClick={() => close(true)}>{o.ok ?? "Confirmar"}</button>
      </>),
    }).then((r) => r === true), [openModal]);
  const info = useCallback((title: string, body: ReactNode) => {
    void openModal({ title, body: () => <div className="space-y-2 text-sm">{body}</div>, footer: (close) => <button className="fl-btn primary" autoFocus onClick={() => close()}>Entendido</button> });
  }, [openModal]);

  const go = useCallback((v: View, patch: Record<string, unknown> = {}) => {
    Object.assign(ui, patch);
    tick();
    router.push(VIEW_PATH[v]);
    window.scrollTo(0, 0);
  }, [router, ui]);

  const setMode = useCallback((m: "internal" | "present") => {
    writeMode(m);
    toast(m === "present" ? "Modo presentación: costos, márgenes y notas privadas ocultos en pantalla." : "Modo interno activo.");
  }, [toast]);

  const isInternal = mode !== "present";
  // Objeto nuevo en cada render: así cada commit() vuelve a pintar las vistas que leen S
  const value: Flipper = {
    S, ui, perms, isInternal, isAdmin: isInternal && perms.internal, status,
    commit, rerender: tick, go, setMode, toast, confirm, info, openModal, closeModal,
  };

  // Esc cierra el modal superior
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape" && modals.length) closeModal(false); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [modals.length, closeModal]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {modals.map((m) => (
        <div key={m.id} className="fl-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) closeModal(false); }}>
          <div className={`fl-modal ${m.wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={m.title}>
            <div className="fl-modal-h">
              <h2>{m.title}</h2>
              <button className="fl-btn ghost icon" aria-label="Cerrar" onClick={() => closeModal(false)}>✕</button>
            </div>
            <div className="fl-modal-b">{m.body()}</div>
            {m.footer && <div className="fl-modal-f">{m.footer(closeModal)}</div>}
          </div>
        </div>
      ))}
      <div className="fl-toasts" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={`fl-toast ${t.kind}`}>{t.msg}</div>)}
      </div>
    </Ctx.Provider>
  );
}
