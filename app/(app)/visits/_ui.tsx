import Link from "@/components/plink";
import { Badge, Table, td } from "@/components/ui";
import type { OrgContext } from "@/lib/core/context";
import { fullName, STATUS_LABEL, STATUS_TONE } from "@/lib/apps/visits/engine";
import type { Prisma } from "@/lib/generated/prisma/client";

export const coTime = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" }) : "—";
export const coDate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("es-CO", { weekday: "short", day: "numeric", month: "short", timeZone: "America/Bogota" }) : "—";
export const coDateTime = (d: Date | string | null | undefined) => (d ? `${coDate(d)} · ${coTime(d)}` : "—");

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? "slate"}>{STATUS_LABEL[status] ?? status}</Badge>;
}

export const PRIORITY_TONE: Record<string, string> = { ALTA: "rose", MEDIA: "amber", BAJA: "slate" };

const OUTCOME_STYLE: Record<string, string> = {
  ok: "border-emerald-300 bg-emerald-50 text-emerald-900",
  warn: "border-amber-300 bg-amber-50 text-amber-900",
  bad: "border-rose-300 bg-rose-50 text-rose-900",
  info: "border-slate-200 bg-slate-50 text-slate-800",
};

/** Resultado grande y claro para recepción: verde puede pasar, ámbar espera, rojo no pasa. */
export function OutcomeBanner({ level, title, detail }: { level: string; title: string; detail?: string }) {
  const icon = level === "ok" ? "✓" : level === "bad" ? "✕" : level === "warn" ? "…" : "i";
  return (
    <div role="status" className={`flex items-start gap-4 rounded-2xl border-2 p-5 ${OUTCOME_STYLE[level] ?? OUTCOME_STYLE.info}`}>
      <span aria-hidden className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/70 text-2xl font-bold">{icon}</span>
      <div>
        <p className="text-xl font-semibold">{title}</p>
        {detail && <p className="mt-1 text-sm">{detail}</p>}
      </div>
    </div>
  );
}

/** Nombres de usuarios y departamentos de la empresa, para mostrar sin consultas repetidas. */
export async function directory(ctx: OrgContext) {
  const [ms, units] = await Promise.all([
    ctx.db.membership.findMany({ where: { status: "ACTIVE" }, select: { userId: true, departmentId: true, user: { select: { name: true } } }, orderBy: { user: { name: "asc" } } }),
    ctx.db.orgUnit.findMany({ where: { kind: "DEPARTMENT" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const people = ms.map((m) => ({ id: m.userId, name: m.user.name, departmentId: m.departmentId }));
  const user = new Map(people.map((p) => [p.id, p.name]));
  const dept = new Map(units.map((u) => [u.id, u.name]));
  return { people, units, userName: (id?: string | null) => (id ? user.get(id) ?? "—" : "—"), deptName: (id?: string | null) => (id ? dept.get(id) ?? "—" : "—") };
}

type ListVisit = Prisma.VisitGetPayload<{ include: { site: { select: { name: true } } } }>;

export function VisitTable({ visits, userName, deptName, showDate = false, empty = "No hay visitas" }: {
  visits: ListVisit[]; userName: (id?: string | null) => string; deptName: (id?: string | null) => string; showDate?: boolean; empty?: string;
}) {
  return (
    <Table head={[showDate ? "Fecha" : "Hora", "Visitante", "Atiende", "Sede", "Estado"]} empty={visits.length === 0 && empty}>
      {visits.map((v) => (
        <tr key={v.id} className="border-t border-slate-100 hover:bg-slate-50/60">
          <td className={`${td} whitespace-nowrap`}>{showDate ? coDateTime(v.scheduledAt) : coTime(v.scheduledAt)}</td>
          <td className={td}>
            <Link href={`/visits/${v.id}`} className="font-medium text-slate-900 hover:text-[var(--ork-violet)]">{fullName(v)}</Link>
            <p className="text-xs text-slate-500">
              {v.code}{v.company ? ` · ${v.company}` : ""}{v.origin === "WALK_IN" ? " · Sin cita" : ""}
              {v.priority === "ALTA" && <> · <span className="font-medium text-rose-700">Prioridad alta</span></>}
            </p>
          </td>
          <td className={td}>{userName(v.hostId)}<p className="text-xs text-slate-500">{deptName(v.departmentId)}</p></td>
          <td className={td}>{v.site.name}</td>
          <td className={td}><StatusBadge status={v.status} /></td>
        </tr>
      ))}
    </Table>
  );
}

export function NoSites({ manage }: { manage: boolean }) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 p-6 text-sm text-slate-600">
      <p className="font-medium text-slate-900">Primero hay que crear una sede</p>
      <p className="mt-1">Una sede es el lugar que recibe visitas (planta, oficina, bodega) con sus puntos de control, como portería o recepción.</p>
      {manage ? <Link href="/visits/settings?site=new" className="mt-3 inline-block font-medium text-[var(--ork-violet)]">Crear la primera sede →</Link>
        : <p className="mt-2">Pídele a quien administra Visitas que la cree.</p>}
    </div>
  );
}
