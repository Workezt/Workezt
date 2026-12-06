import Link from "@/components/plink";
import { requirePermission } from "@/lib/core/context";
import { orgPeople } from "@/lib/core/members";
import { btn, Card, input, PageHeader, Table, td } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";

export const metadata = { title: "Auditoría" };
const PAGE = 100;

export default async function Audit({ searchParams }: PageProps<"/settings/audit">) {
  const ctx = await requirePermission("audit.read");
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  const q = one("q"), person = one("usuario"), page = Math.max(1, Math.trunc(Number(one("pagina"))) || 1);
  const where = {
    ...(person ? { actorId: person } : {}),
    ...(q ? { OR: [{ action: { contains: q, mode: "insensitive" as const } }, { entityType: { contains: q, mode: "insensitive" as const } }, { entityId: q }] } : {}),
  };
  const [logs, total, people] = await Promise.all([
    ctx.db.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE, take: PAGE }), ctx.db.auditLog.count({ where }), orgPeople(ctx),
  ]);
  const names = new Map(people.map((u) => [u.id, u.name]));
  const href = (n: number) => `/settings/audit?${new URLSearchParams({ ...(q ? { q } : {}), ...(person ? { usuario: person } : {}), pagina: String(n) })}`;
  return (
    <>
      <PageHeader title="Auditoría" subtitle="Quién hizo qué y cuándo en esta empresa." />
      <form className="mb-4 flex flex-wrap gap-2">
        <input name="q" defaultValue={q} placeholder="Acción o tipo de registro" aria-label="Buscar" className={`${input} max-w-64`} />
        <select name="usuario" defaultValue={person} aria-label="Usuario" className={`${input} max-w-56`}><option value="">Todos los usuarios</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? "" : " (inactivo)"}</option>)}</select>
        <button className={btn.secondary}>Filtrar</button>
      </form>
      <Card padded={false}>
        <Table head={["Fecha", "Usuario", "Acción", "Entidad", "Detalle"]} empty={logs.length === 0}>
          {logs.map((l) => (
            <tr key={l.id}>
              <td className={`${td} whitespace-nowrap text-xs`}>{dateTime(l.createdAt)}</td>
              <td className={td}>{l.actorId ? names.get(l.actorId) ?? "API" : "Workezt"}</td>
              <td className={`${td} font-mono text-xs`}>{l.action}</td>
              <td className={`${td} text-xs`}>{l.entityType}{l.entityId ? ` · ${l.entityId.slice(-6)}` : ""}</td>
              <td className={`${td} max-w-sm truncate font-mono text-[11px] text-slate-500`}>{JSON.stringify(l.changes)}</td>
            </tr>
          ))}
        </Table>
      </Card>
      {total > PAGE && (
        <div className="mt-4 flex items-center gap-3 text-sm">
          {page > 1 && <Link href={href(page - 1)} className={btn.small}>Anterior</Link>}
          <span>Página {page} de {Math.ceil(total / PAGE)}</span>
          {page * PAGE < total && <Link href={href(page + 1)} className={btn.small}>Siguiente</Link>}
        </div>
      )}
    </>
  );
}
