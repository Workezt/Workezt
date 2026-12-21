import Link from "@/components/plink";
import { Badge, btn, Card, input, PageHeader, Table, td } from "@/components/ui";
import { fullName, VISITOR_STATUS } from "@/lib/apps/visits/engine";
import { visitsPage } from "../_access";
import { coDate } from "../_ui";

export const metadata = { title: "Visitantes" };

const TONE: Record<string, string> = { ACTIVE: "emerald", RESTRICTED: "amber", BLOCKED: "rose" };

/** Perfiles permanentes de la empresa: uno por documento, con su estado de seguridad y su historial. */
export default async function Visitors({ searchParams }: PageProps<"/visits/visitors">) {
  const { ctx } = await visitsPage("reception");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 80) : "";
  const status = typeof sp.status === "string" && sp.status in VISITOR_STATUS ? sp.status : "";
  const doc = q.replace(/[.\s-]/g, "").toUpperCase();
  const rows = await ctx.db.visitor.findMany({
    where: {
      ...(status ? { status } : {}),
      ...(q ? { OR: [{ docNumber: { startsWith: doc } }, { firstName: { contains: q, mode: "insensitive" } }, { lastName: { contains: q, mode: "insensitive" } }, { company: { contains: q, mode: "insensitive" } }] } : {}),
    },
    include: { visits: { select: { scheduledAt: true }, orderBy: { scheduledAt: "desc" }, take: 1 }, _count: { select: { visits: true } } },
    orderBy: { updatedAt: "desc" }, take: 200,
  });
  return (
    <div className="space-y-6">
      <PageHeader title="Visitantes" crumbs={[{ label: "Visitas", href: "/visits" }, { label: "Visitantes" }]}
        subtitle="Cada persona tiene un solo perfil en la empresa, identificado por su documento. Se crea solo al registrar su primer ingreso."
        actions={<Link href="/visits/visitors/new" className={btn.secondary}>Nuevo perfil</Link>} />
      <form className="flex flex-wrap gap-2">
        <input name="q" defaultValue={q} placeholder="Documento, nombre o empresa" className={`${input} max-w-sm`} aria-label="Buscar" />
        <select name="status" defaultValue={status} className={`${input} w-44`} aria-label="Estado">
          <option value="">Todos</option>{Object.entries(VISITOR_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <button className={btn.secondary}>Buscar</button>
      </form>
      <Card padded={false}>
        <Table head={["Visitante", "Documento", "Relación", "Visitas", "Última", "Estado"]} empty={rows.length === 0 && "No hay perfiles"}>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-slate-100 hover:bg-slate-50/60">
              <td className={td}><Link href={`/visits/visitors/${r.id}`} className="font-medium text-slate-900 hover:text-[var(--ork-violet)]">{fullName(r)}</Link>{r.company && <p className="text-xs text-slate-500">{r.company}</p>}</td>
              <td className={td}>{r.docType} {r.docNumber}</td>
              <td className={td}>{r.relation}</td>
              <td className={td}>{r._count.visits}</td>
              <td className={td}>{coDate(r.visits[0]?.scheduledAt)}</td>
              <td className={td}><Badge tone={TONE[r.status]}>{VISITOR_STATUS[r.status as keyof typeof VISITOR_STATUS]}</Badge></td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}
