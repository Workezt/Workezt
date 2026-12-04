import NextLink from "next/link";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader } from "@/components/ui";
import { SKILL_LEVEL, skillDots } from "@/lib/ui/skill-labels";
import { dday } from "../../_ui";
import { EmployeeTabs } from "../_tabs";

export const metadata = { title: "Habilidades" };

/**
 * Matriz de habilidades: quién sabe qué y a qué nivel (como Skills Management de Odoo).
 * Sirve para planear turnos, reemplazos y capacitación: señala las habilidades con una sola persona experta.
 */
export default async function SkillsMatrix({ searchParams }: PageProps<"/hr/employees/skills">) {
  const ctx = await requireModule("hr", "hr.employees.read");
  const sp = await searchParams;
  const category = typeof sp.category === "string" ? sp.category : "";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 80) : "";
  const [skills, cats] = await Promise.all([
    ctx.db.employeeSkill.findMany({
      where: { ...(category ? { category } : {}), ...(q ? { name: { contains: q, mode: "insensitive" } } : {}), employee: { status: { not: "TERMINATED" } } },
      include: { employee: { select: { id: true, name: true, position: true } } },
      orderBy: [{ category: "asc" }, { name: "asc" }, { level: "desc" }],
      take: 2000,
    }),
    ctx.db.employeeSkill.groupBy({ by: ["category"], _count: { _all: true }, orderBy: { category: "asc" } }),
  ]);
  const bySkill = new Map<string, typeof skills>();
  for (const s of skills) bySkill.set(`${s.category}\u0000${s.name}`, [...(bySkill.get(`${s.category}\u0000${s.name}`) ?? []), s]);
  const today = new Date();
  const soon = new Date(today.getTime() + 30 * 864e5);
  const expiring = skills.filter((s) => s.expiresAt && s.expiresAt < soon);
  const risky = [...bySkill.values()].filter((list) => list.filter((s) => s.level >= 4).length <= 1).length;

  return (
    <>
      <PageHeader title="Habilidades" subtitle="Quién sabe operar cada máquina, proceso o herramienta, y a qué nivel. Se registran en la ficha de cada colaborador." />
      <EmployeeTabs active="/hr/employees/skills" />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <NextLink href="?" className={`${btn.small} ${!category ? "border-[var(--ork-violet)] text-[var(--ork-violet)]" : ""}`}>Todas</NextLink>
        {cats.map((c) => (
          <NextLink key={c.category} href={`?category=${encodeURIComponent(c.category)}`} className={`${btn.small} ${category === c.category ? "border-[var(--ork-violet)] text-[var(--ork-violet)]" : ""}`}>
            {c.category} · {c._count._all}
          </NextLink>
        ))}
        <form className="ml-auto">
          {category && <input type="hidden" name="category" value={category} />}
          <input name="q" defaultValue={q} placeholder="Buscar habilidad…" aria-label="Buscar habilidad" className="w-56 rounded-full border border-stone-300 bg-white px-3 py-1.5 text-sm" />
        </form>
      </div>
      {(risky > 0 || expiring.length > 0) && (
        <div className="mb-4 flex flex-wrap gap-3 text-sm">
          {risky > 0 && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">{risky} habilidad{risky === 1 ? "" : "es"} con una sola persona avanzada o experta (o ninguna): riesgo si falta.</p>}
          {expiring.length > 0 && <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-900">{expiring.length} certificación{expiring.length === 1 ? "" : "es"} vencida{expiring.length === 1 ? "" : "s"} o por vencer en 30 días.</p>}
        </div>
      )}
      {bySkill.size === 0 ? (
        <Card><p className="text-sm text-slate-500">{q || category ? "Ninguna habilidad coincide con el filtro." : "Aún no hay habilidades registradas. Abre la ficha de un colaborador → pestaña Habilidades."}</p></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[...bySkill.entries()].map(([key, list]) => {
            const [cat, name] = key.split("\u0000");
            const experts = list.filter((s) => s.level >= 4).length;
            return (
              <Card key={key}>
                <div className="mb-2 flex items-start justify-between gap-2">
                  <div><p className="text-[11px] uppercase tracking-wide text-slate-500">{cat}</p><p className="font-semibold">{name}</p></div>
                  <span className={`rounded-full px-2 py-0.5 text-xs ${experts <= 1 ? "bg-amber-100 text-amber-900" : "bg-emerald-50 text-emerald-800"}`}>{experts} avanzado{experts === 1 ? "" : "s"}</span>
                </div>
                <ul className="space-y-1 text-sm">
                  {list.map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-2">
                      <Link href={`/hr/employees/${s.employee.id}?tab=habilidades`} className="truncate hover:underline">{s.employee.name}</Link>
                      <span className="flex shrink-0 items-center gap-2">
                        {s.expiresAt && <span className={`text-[11px] ${s.expiresAt < today ? "font-semibold text-rose-700" : s.expiresAt < soon ? "text-amber-700" : "text-slate-400"}`}>{dday(s.expiresAt)}</span>}
                        <span className="text-xs tracking-widest text-[var(--ork-violet)]" title={SKILL_LEVEL[s.level]} aria-label={`Nivel ${s.level}: ${SKILL_LEVEL[s.level]}`}>{skillDots(s.level)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
