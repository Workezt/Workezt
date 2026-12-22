import NextLink from "next/link";
import { btn, Card, input } from "@/components/ui";
import { cutFor, digits, key, norm } from "@/lib/apps/dotacion/rules";
import { Avatar, DeadlineBanner, dotacionPage, Header, one, PeriodChips, pl, ProgressBadge, SetupNeeded, type SP } from "../_ui";

export const metadata = { title: "Entregar dotación" };

const FILTERS: [string, string][] = [["pen", "Por entregar"], ["listo", "Listas en bodega"], ["ok", "Completas"], ["no", "No reciben"]];

/** Busca a la persona, entrega y recoge su firma. */
export default async function Deliver({ searchParams }: PageProps<"/dotacion/entregar">) {
  const sp: SP = await searchParams;
  const { ctx, period, all, board } = await dotacionPage(sp);
  if (!period || !board) return <><Header title="Entregar" subtitle="Busca a la persona, entrega y recoge su firma." /><SetupNeeded ctx={ctx} /></>;
  const f = one(sp.f) || "pen", site = one(sp.sede), q = one(sp.q);
  const sites = [...new Set(board.people.map((p) => p.site).filter((s): s is string => !!s))].sort();
  const nq = norm(q), dq = digits(q);
  const ready = (p: (typeof board.people)[number]) => p.pending.every((x) => {
    if (!x.size) return false;
    const it = board.itemMap.get(x.itemId)!;
    return (board.stock.get(key(x.itemId, cutFor(it.hasCut, p.sex), x.size)) ?? 0) >= x.qty;
  });
  const list = board.people
    .filter((p) => !site || (site === "-" ? !p.site : p.site === site))
    .filter((p) => !q || norm(`${p.name} ${p.department ?? ""} ${p.position ?? ""}`).includes(nq) || (dq.length >= 4 && digits(p.document).includes(dq)))
    .filter((p) => {
      if (q && f === "pen") return true;
      if (f === "pen") return p.progress.status === "pen" || p.progress.status === "par";
      if (f === "listo") return (p.progress.status === "pen" || p.progress.status === "par") && ready(p);
      if (f === "ok") return p.progress.status === "ok";
      return p.progress.status === "no";
    });
  const qs = (o: Record<string, string>) => {
    const u = new URLSearchParams({ p: period.id, f, ...(site ? { sede: site } : {}), ...(q ? { q } : {}), ...o });
    for (const [k, v] of [...u]) if (!v) u.delete(k);
    return `?${u}`;
  };
  const chip = (active: boolean) => `${btn.small} shrink-0 ${active ? "border-[var(--ork-violet)] bg-[var(--ork-violet)] text-white hover:text-white" : ""}`;

  return (
    <>
      <Header title="Entregar" subtitle="Busca a la persona, entrega y recoge su firma."
        actions={<a href={`/print/dotacion?p=${period.id}${site ? `&sede=${encodeURIComponent(site)}` : ""}`} target="_blank" rel="noreferrer" className={btn.secondary}>Descargar actas en PDF</a>} />
      <PeriodChips all={all} current={period.id} path="/dotacion/entregar" extra={`&f=${f}`} />
      <DeadlineBanner board={board} />
      {sites.length > 0 && (
        <div className="mb-3 flex gap-2 overflow-x-auto pb-1">
          <NextLink href={qs({ sede: "" })} className={chip(!site)}>Todas las sedes</NextLink>
          {sites.map((s) => <NextLink key={s} href={qs({ sede: s })} className={chip(site === s)}>{s}</NextLink>)}
          <NextLink href={qs({ sede: "-" })} className={chip(site === "-")}>Sin sede</NextLink>
        </div>
      )}
      <Card>
        <form className="mb-3 flex gap-2">
          <input type="hidden" name="p" value={period.id} /><input type="hidden" name="f" value={f} />{site && <input type="hidden" name="sede" value={site} />}
          <input name="q" type="search" defaultValue={q} placeholder="Buscar por nombre, cédula o área" aria-label="Buscar persona" className={input} />
          <button className={btn.secondary}>Buscar</button>
        </form>
        <div className="mb-3 flex gap-2 overflow-x-auto pb-1">
          {FILTERS.map(([k, label]) => <NextLink key={k} href={qs({ f: k })} className={chip(f === k)}>{label}</NextLink>)}
        </div>
        <p className="mb-1 text-sm text-slate-500">{pl(list.length, "persona", "personas")}</p>
        {list.length === 0 ? <p className="py-6 text-sm text-slate-400">Nadie en este grupo.</p> : (
          <ul className="divide-y divide-slate-100">
            {list.map((p) => (
              <li key={p.id}>
                <NextLink href={`/dotacion/entregar/${p.id}?p=${period.id}`} className="flex min-h-[60px] items-center gap-3 py-2.5 hover:bg-slate-50">
                  <Avatar name={p.name} />
                  <span className="min-w-0 flex-1">
                    <b className="block truncate font-medium text-slate-900">{p.name}</b>
                    <small className="block truncate text-slate-500">{[p.position, p.department, p.site].filter(Boolean).join(" · ") || "Sin cargo ni área"}</small>
                  </span>
                  <ProgressBadge p={p.progress} />
                </NextLink>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
