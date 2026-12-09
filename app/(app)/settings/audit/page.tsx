import Link from "@/components/plink";
import { requirePermission } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { AUDIT_AREAS, actionLabel, actorNames, auditWhere, describeChanges, filterParams, readFilters, resolveEntities, savedTitle, typeLabel } from "@/lib/core/audit-view";
import { btn, Card, input, PageHeader, Table, td } from "@/components/ui";

export const metadata = { title: "Auditoría" };
const PAGE = 50;

const when = (d: Date) => ({
  day: d.toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric", timeZone: "America/Bogota" }),
  time: d.toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: "America/Bogota" }),
});

export default async function Audit({ searchParams }: PageProps<"/settings/audit">) {
  const ctx = await requirePermission("audit.read");
  const sp = await searchParams;
  const f = readFilters((k) => (typeof sp[k] === "string" ? (sp[k] as string) : ""));
  const where = auditWhere(f);
  const [total, people] = await Promise.all([ctx.db.auditLog.count({ where }), orgPeople(ctx)]);
  const pages = Math.max(1, Math.ceil(total / PAGE));
  // Una página fuera de rango (o un número enorme en la URL) muestra la última que existe
  const page = Math.min(pages, Math.max(1, Math.trunc(Number(sp.pagina)) || 1));
  const logs = await ctx.db.auditLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE, take: PAGE });
  const [refs, names] = await Promise.all([
    resolveEntities(ctx, logs),
    actorNames(ctx, logs.map((l) => l.actorId), new Map(people.map((u) => [u.id, u.name]))),
  ]);
  const params = filterParams(f);
  const filtered = Object.keys(params).length > 0;
  const href = (n: number) => `/settings/audit?${new URLSearchParams({ ...params, pagina: String(n) })}`;

  return (
    <>
      <PageHeader title="Auditoría" subtitle="Quién hizo qué y cuándo en esta empresa. Los registros no se pueden editar ni borrar." />
      <form className="mb-4 grid gap-2 rounded-2xl border border-slate-200 bg-white p-3 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_auto_auto_auto]">
        <input name="q" defaultValue={f.q} placeholder="Buscar: producto, traslado, contraseña…" aria-label="Buscar acción o tipo de registro" className={input} />
        <select name="usuario" defaultValue={f.person} aria-label="Usuario" className={input}>
          <option value="">Todos los usuarios</option>
          <option value="sistema">Sistema (automático)</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? "" : " (inactivo)"}</option>)}
        </select>
        <select name="area" defaultValue={f.area} aria-label="Área" className={input}>
          <option value="">Todas las áreas</option>
          {AUDIT_AREAS.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-xs text-slate-500">Desde<input type="date" name="desde" defaultValue={f.from} className={`${input} w-auto`} /></label>
        <label className="flex items-center gap-1.5 text-xs text-slate-500">Hasta<input type="date" name="hasta" defaultValue={f.to} className={`${input} w-auto`} /></label>
        <div className="flex gap-2">
          <button className={btn.primary}>Filtrar</button>
          {filtered && <Link href="/settings/audit" className={btn.secondary}>Limpiar</Link>}
        </div>
      </form>

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-500">
        <span>{total.toLocaleString("es-CO")} registro{total === 1 ? "" : "s"}{filtered ? " con estos filtros" : ""}</span>
        {total > 0 && !ctx.restricted("deny:export") && <a href={`/settings/audit/export?${new URLSearchParams(params)}`} className={btn.small} download>Descargar CSV (Excel)</a>}
      </div>

      <Card padded={false}>
        <Table head={["Fecha", "Quién", "Qué pasó", "Registro", "Detalle"]} empty={logs.length === 0 ? (filtered ? "No hay registros con estos filtros." : true) : false}>
          {logs.map((l) => {
            const w = when(l.createdAt);
            const ref = l.entityId ? refs.get(`${l.entityType}:${l.entityId}`) : undefined;
            const lines = describeChanges(l.action, l.changes);
            const who = l.actorId ? names.get(l.actorId) ?? "Usuario eliminado" : null;
            return (
              <tr key={l.id} className="align-top">
                <td className={`${td} whitespace-nowrap`}><span className="block text-sm">{w.day}</span><span className="text-xs text-slate-500">{w.time}</span></td>
                <td className={`${td} whitespace-nowrap`}>{who ?? <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">Sistema</span>}</td>
                <td className={`${td} font-medium`}>{actionLabel(l.action, l.entityType)}</td>
                <td className={td}>
                  <span className="block text-xs text-slate-500">{typeLabel(l.entityType)}</span>
                  {ref ? (ref.href ? <Link href={ref.href} className="text-[var(--ork-violet)] hover:underline">{ref.title}</Link> : <span>{ref.title}</span>)
                    : l.entityId ? <span>{savedTitle(l.changes) ?? ""} <span className="text-xs text-slate-400">{savedTitle(l.changes) ? "(eliminado)" : "Ya no existe"}</span></span> : null}
                </td>
                <td className={`${td} text-xs text-slate-600`}>
                  {lines.length > 0 && <ul className="space-y-0.5">{lines.map((s, i) => <li key={i}>{s}</li>)}</ul>}
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[11px] text-slate-400 hover:text-slate-600">Datos técnicos</summary>
                    <pre className="mt-1 max-w-md overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-slate-50 p-2 font-mono text-[10px] text-slate-500">{l.action} · {l.entityType}{l.entityId ? ` · ${l.entityId}` : ""}{"\n"}{JSON.stringify(l.changes, null, 2)}</pre>
                  </details>
                </td>
              </tr>
            );
          })}
        </Table>
      </Card>

      {pages > 1 && (
        <div className="mt-4 flex items-center gap-3 text-sm">
          {page > 1 && <Link href={href(page - 1)} className={btn.small}>Anterior</Link>}
          <span>Página {page} de {pages}</span>
          {page < pages && <Link href={href(page + 1)} className={btn.small}>Siguiente</Link>}
        </div>
      )}
    </>
  );
}
