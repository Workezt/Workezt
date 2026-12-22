import NextLink from "next/link";
import { Badge, btn, Card, input } from "@/components/ui";
import { CHECKS, ENTITLEMENT, norm } from "@/lib/apps/dotacion/rules";
import { Avatar, canWrite, dotacionPage, Header, one, pl, SetupNeeded, type SP } from "../_ui";

export const metadata = { title: "Personas · Dotación" };

/** Prendas, tallas y derecho de cada trabajador activo. */
export default async function People({ searchParams }: PageProps<"/dotacion/personas">) {
  const sp: SP = await searchParams;
  const { ctx, period, board } = await dotacionPage(sp);
  if (!period || !board) return <><Header title="Personas" subtitle="Prendas, tallas y datos de cada trabajador." /><SetupNeeded ctx={ctx} /></>;
  const f = one(sp.f) || "todas", q = one(sp.q), nq = norm(q);
  const filters: [string, string][] = [["todas", "Todas"], ...Object.entries(CHECKS), ["nuevo", "Menos de 3 meses"], ["voluntaria", "Más de 2 salarios"], ["no", "No reciben"]];
  const list = board.people.filter((p) => {
    if (q && !norm(`${p.name} ${p.position ?? ""} ${p.department ?? ""} ${p.document ?? ""}`).includes(nq)) return false;
    if (f === "todas") return true;
    if (f === "nuevo" || f === "voluntaria") return p.right === f;
    if (f === "no") return !p.receives;
    return p.checks.has(f);
  });
  const name = (id: string) => board.itemMap.get(id)?.name ?? "Prenda";
  const chip = (active: boolean) => `${btn.small} shrink-0 ${active ? "border-[var(--ork-violet)] bg-[var(--ork-violet)] text-white hover:text-white" : ""}`;
  const href = (k: string) => `?p=${period.id}&f=${k}${q ? `&q=${encodeURIComponent(q)}` : ""}`;

  return (
    <>
      <Header title="Personas" subtitle="Prendas, tallas y datos de cada trabajador activo. Los datos de la ficha vienen de Talento Humano."
        actions={<>
          {canWrite(ctx) && <NextLink href="/dotacion/personas/importar" className={btn.primary}>Importar Excel</NextLink>}
          {ctx.can("hr.employees.write") && <NextLink href="/hr/employees/new" className={btn.secondary}>Agregar persona</NextLink>}
        </>} />
      <Card>
        <h2 className="mb-1 text-lg font-semibold text-slate-900">{pl(board.people.length, "persona activa", "personas activas")}</h2>
        <p className="mb-3 text-sm text-slate-500">Para completar cédulas y tallas de una vez, descarga el Excel en Resumen, llénalo y vuelve a importarlo.</p>
        <form className="mb-3 flex gap-2">
          <input type="hidden" name="p" value={period.id} /><input type="hidden" name="f" value={f} />
          <input name="q" type="search" defaultValue={q} placeholder="Buscar por nombre, cargo, área o cédula" aria-label="Buscar persona" className={input} />
          <button className={btn.secondary}>Buscar</button>
        </form>
        <div className="mb-3 flex gap-2 overflow-x-auto pb-1">{filters.map(([k, l]) => <NextLink key={k} href={href(k)} className={chip(f === k)}>{l}</NextLink>)}</div>
        <p className="mb-1 text-sm text-slate-500">{pl(list.length, "persona", "personas")}</p>
        {list.length === 0 ? <p className="py-6 text-sm text-slate-400">Sin resultados.</p> : (
          <ul className="divide-y divide-slate-100">
            {list.map((p) => (
              <li key={p.id}>
                <NextLink href={`/dotacion/personas/${p.id}?p=${period.id}`} className="flex min-h-[60px] items-center gap-3 py-2.5 hover:bg-slate-50">
                  <Avatar name={p.name} />
                  <span className="min-w-0 flex-1">
                    <b className="block truncate font-medium text-slate-900">{p.name}</b>
                    <small className="block truncate text-slate-500">{p.kit.length ? p.kit.map((k) => `${name(k.itemId)} ${k.size || "¿?"}${k.qty > 1 ? ` ×${k.qty}` : ""}`).join(", ") : [p.position, p.department].filter(Boolean).join(" · ") || "Sin prendas"}</small>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <Badge tone={ENTITLEMENT[p.right].tone}>{ENTITLEMENT[p.right].label}</Badge>
                    {p.notes[0] && <span className="hidden text-xs text-amber-700 sm:block">{p.notes[0].charAt(0).toUpperCase() + p.notes[0].slice(1)}{p.notes.length > 1 ? ` y ${p.notes.length - 1} más` : ""}</span>}
                  </span>
                </NextLink>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
