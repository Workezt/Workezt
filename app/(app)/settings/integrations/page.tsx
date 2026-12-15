import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/core/context";
import { CORE_PERMISSIONS } from "@/lib/core/permissions";
import { MODULES } from "@/lib/modules/registry";
import { EVENTS } from "@/lib/core/event-catalog";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { ago, date } from "@/lib/ui/format";
import { createApiKey, createWebhook, retryDelivery, revokeApiKey, syncOdooNow, toggleOdooSync, toggleWebhook } from "../actions";
import { odooConfigured } from "@/lib/integrations/odoo/client";

export const metadata = { title: "API y webhooks" };

export default async function Integrations() {
  const ctx = await requirePermission("integrations.manage");
  // Solo el equipo de Workezt configura integraciones; los clientes no ven esta pantalla
  if (!ctx.user.isPlatformAdmin) notFound();
  const now = new Date();
  const [odooSync, odooLinks, hooks, deliveries, keys] = await Promise.all([
    ctx.db.externalSync.findFirst({ where: { system: "odoo" } }),
    ctx.db.externalRef.count({ where: { system: "odoo" } }),
    ctx.db.webhookEndpoint.findMany({ orderBy: { createdAt: "desc" } }),
    ctx.db.webhookDelivery.findMany({ orderBy: { createdAt: "desc" }, take: 20 }),
    ctx.db.apiKey.findMany({ orderBy: { createdAt: "desc" } }),
  ]);
  const odooStats = Object.entries((odooSync?.lastStats ?? {}) as Record<string, { created: number; updated: number; deleted?: number }>).filter(([, v]) => v.created || v.updated || v.deleted);
  const odooLate = odooSync?.enabled && odooSync.cursor && (!odooSync.lastOkAt || now.getTime() - odooSync.lastOkAt.getTime() > 30 * 60_000);
  const scopes = [...MODULES.filter((m) => ctx.hasModule(m.key)).flatMap((m) => m.permissions), ...CORE_PERMISSIONS.filter((p) => p.key === "import.run")].filter((p) => ctx.can(p.key));
  const webhookEvents = EVENTS.filter((e) => !e.module || ctx.hasModule(e.module)).map((e) => e.webhook);

  return (
    <>
      <PageHeader title="API y webhooks" subtitle="API REST en /api/v1 con llaves por organización y permisos acotados. Webhooks firmados (HMAC-SHA256) con reintentos, registro de entregas e idempotencia." />
      {odooSync && (
        <Card title="Sincronización con Odoo" className="mb-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1 text-sm">
              <p>
                <Badge tone={!odooSync.enabled ? "slate" : odooSync.lastError ? "rose" : odooLate ? "amber" : "emerald"}>
                  {!odooSync.enabled ? "Pausada" : odooSync.lastError ? "Con error" : !odooSync.cursor ? "Falta la copia inicial" : odooLate ? "Atrasada" : "Al día"}
                </Badge>
                <span className="ml-2 text-slate-600">Odoo manda: lo que cambie allá se copia aquí cada pocos minutos. Odoo no se modifica.</span>
              </p>
              <p className="text-slate-600">Última pasada correcta: <b>{odooSync.lastOkAt ? ago(odooSync.lastOkAt) : "nunca"}</b> · historial desde {odooSync.since} · {odooLinks.toLocaleString("es-CO")} registros enlazados</p>
              {!odooConfigured() && <p className="text-amber-700">Falta configurar ODOO_URL, ODOO_DB, ODOO_USER y ODOO_KEY en el servidor.</p>}
              {odooSync.lastError && <p className="break-words font-mono text-xs text-rose-700">{odooSync.lastError}</p>}
              {odooStats.length > 0 && <p className="text-xs text-slate-500">Última pasada: {odooStats.map(([k, v]) => `${k} +${v.created} ~${v.updated}${v.deleted ? ` -${v.deleted}` : ""}`).join(" · ")}</p>}
            </div>
            <div className="flex gap-2">
              {odooSync.cursor && odooSync.enabled && <form action={syncOdooNow}><button className={btn.primary}>Sincronizar ahora</button></form>}
              <form action={toggleOdooSync}><button className={btn.ghost}>{odooSync.enabled ? "Pausar" : "Reanudar"}</button></form>
            </div>
          </div>
        </Card>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Webhooks" padded={false}>
            <Table head={["Destino", "Eventos", "Estado", ""]} empty={hooks.length === 0}>
              {hooks.map((h) => (
                <tr key={h.id}>
                  <td className={td}><p className="break-all font-mono text-xs">{h.url}</p><p className="text-xs text-slate-400">{h.description}</p></td>
                  <td className={td}><div className="flex flex-wrap gap-1">{h.events.map((e) => <Badge key={e}>{e}</Badge>)}</div></td>
                  <td className={td}><Badge tone={h.active ? "emerald" : "slate"}>{h.active ? "Activo" : "Pausado"}</Badge></td>
                  <td className={td}><form action={toggleWebhook}><input type="hidden" name="id" value={h.id} /><button className={btn.ghost}>{h.active ? "Pausar" : "Activar"}</button></form></td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card title="Entregas recientes" padded={false}>
            <Table head={["Evento", "Estado", "Intentos", "Respuesta", ""]} empty={deliveries.length === 0}>
              {deliveries.map((d) => (
                <tr key={d.id}>
                  <td className={td}><p className="font-mono text-xs">{d.eventName}</p><p className="text-xs text-slate-400">{ago(d.createdAt)}</p></td>
                  <td className={td}><Badge tone={d.status === "SUCCESS" ? "emerald" : d.status === "PENDING" ? "amber" : "rose"}>{d.status}</Badge></td>
                  <td className={td}>{d.attempts}</td>
                  <td className={td}>{d.responseCode ?? d.lastError ?? "—"}</td>
                  <td className={td}>{d.status !== "SUCCESS" && <form action={retryDelivery}><input type="hidden" name="id" value={d.id} /><button className={btn.small}>Reintentar</button></form>}</td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card title="API keys" padded={false}>
            <Table head={["Nombre", "Prefijo", "Permisos", "Vence", "Último uso", ""]} empty={keys.length === 0}>
              {keys.map((k) => (
                <tr key={k.id} className={k.revokedAt || (k.expiresAt && k.expiresAt < now) ? "opacity-50" : ""}>
                  <td className={td}>{k.name}</td>
                  <td className={`${td} font-mono text-xs`}>ok_{k.prefix}_…</td>
                  <td className={td}><span className="text-xs">{k.scopes.join(", ")}</span></td>
                  <td className={`${td} text-xs`}>{k.revokedAt ? "Revocada" : !k.expiresAt ? <span className="text-amber-700">Sin vencimiento</span> : k.expiresAt < now ? <span className="text-rose-700">Vencida</span> : date(k.expiresAt)}</td>
                  <td className={td}>{k.lastUsedAt ? ago(k.lastUsedAt) : "Nunca"}</td>
                  <td className={td}>{!k.revokedAt && <form action={revokeApiKey}><input type="hidden" name="id" value={k.id} /><button className="text-xs text-[var(--ork-pink)] hover:underline">Revocar</button></form>}</td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>
        <div className="space-y-6">
          <Card title="Nuevo webhook">
            <ActionForm action={createWebhook} className="space-y-3">
              <Field label="URL *"><input name="url" type="url" required className={input} placeholder="https://…" /></Field>
              <Field label="Descripción"><input name="description" className={input} /></Field>
              <Field label="Eventos *" hint={`Separados por coma. Comodines: * o quote.*. Ej: ${webhookEvents.slice(0, 6).join(", ")}…`}><input name="events" required className={input} placeholder="quote.created, invoice.*" /></Field>
              <SubmitButton className={btn.primary}>Crear webhook</SubmitButton>
            </ActionForm>
          </Card>
          <Card title="Nueva API key">
            <ActionForm action={createApiKey} className="space-y-3">
              <Field label="Nombre"><input name="name" className={input} placeholder="Integración tienda" maxLength={80} /></Field>
              <Field label="Vence en"><select name="days" defaultValue="90" className={input}><option value="30">30 días</option><option value="90">90 días</option><option value="365">1 año</option></select></Field>
              <p className="text-xs text-slate-500">La llave actúa con tus permisos: si los pierdes o sales de la empresa, deja de funcionar.</p>
              <div className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2">
                {scopes.map((p) => <label key={p.key} className="flex items-center gap-2 text-xs"><input type="checkbox" name="scopes" value={p.key} />{p.key}</label>)}
              </div>
              <SubmitButton className={btn.primary}>Generar llave</SubmitButton>
            </ActionForm>
          </Card>
        </div>
      </div>
    </>
  );
}
