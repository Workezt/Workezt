import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn } from "@/components/ui";
import { operationalProducts } from "@/lib/apps/operational-products";
import { listFamilies, type FamilyNode } from "@/lib/apps/families";
import { TemplateEditor } from "./template-editor";
import { num } from "@/lib/ui/format";
import { archiveFamilyAction, assignFamilyAction, loadSuggestedFamiliesAction, saveFamilyAction } from "../actions";

export const metadata = { title: "Familias · Productos" };
const field = "w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm outline-none focus:border-[var(--ork-violet)]";
const label = "block text-xs font-medium text-stone-600";

/** Familias del catálogo: qué es cada producto, con su plantilla de características. Y clasificar productos en bloque. */
export default async function Families({ searchParams }: PageProps<"/products/families">) {
  const ctx = await requireModule("products", "products.read");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 80) : "";
  const onlyNone = sp.none === "1";
  const canWrite = ctx.can("products.write");
  const { tree, options } = await listFamilies(ctx);
  const base = { ...operationalProducts(ctx.org.slug), active: true, parentId: null };
  const [counts, unassigned, found] = await Promise.all([
    ctx.db.product.groupBy({ by: ["familyId"], where: base, _count: { _all: true } }),
    ctx.db.product.count({ where: { ...base, familyId: null } }),
    q || onlyNone ? ctx.db.product.findMany({
      where: { ...base, ...(onlyNone ? { familyId: null } : {}), ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { sku: { contains: q, mode: "insensitive" } }, { category: { contains: q, mode: "insensitive" } }] } : {}) },
      select: { id: true, sku: true, name: true, category: true, familyId: true }, orderBy: { name: "asc" }, take: 200,
    }) : [],
  ]);
  const count = new Map(counts.map((c) => [c.familyId ?? "", c._count._all]));
  const famLabel = new Map(options.map((o) => [o.id, o.label]));
  const famTotal = (f: FamilyNode): number => (count.get(f.id) ?? 0) + f.subs.reduce((s, x) => s + famTotal(x), 0);

  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl uppercase leading-none tracking-tight">Familias</h1>
          <p className="mt-2 max-w-3xl text-sm text-stone-600">Organiza tus artículos en tres niveles: <b>familia › grupo de inventario › subgrupo</b>. La familia dice qué es el producto y trae sus características (material, talla, registro sanitario…). Es opcional: la categoría puede seguir siendo tu clasificación comercial.</p>
        </div>
        {canWrite && tree.length > 0 && (
          <ActionForm action={loadSuggestedFamiliesAction}><SubmitButton className={btn.secondary} pendingText="Creando…">Agregar familias sugeridas</SubmitButton></ActionForm>
        )}
      </div>

      {tree.length === 0 && (
        <div className="mb-6 rounded-2xl border border-dashed border-stone-300 bg-white p-8 text-center">
          <p className="font-semibold">Aún no hay familias</p>
          <p className="mx-auto mt-1 max-w-xl text-sm text-stone-500">Empieza con las 7 sugeridas (industriales, textiles, alimentos, salud, belleza, tecnología y hogar), cada una con grupos y características. Luego renómbralas o archiva las que no uses.</p>
          {canWrite && <ActionForm action={loadSuggestedFamiliesAction} className="mt-4"><SubmitButton className={btn.primary} pendingText="Creando…">Usar las familias sugeridas</SubmitButton></ActionForm>}
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          {tree.length > 0 && (
            <section className="grid gap-3 md:grid-cols-2">
              {tree.map((f) => (
                <details key={f.id} className="group rounded-2xl border border-[var(--ork-rule)] bg-white p-4 open:md:col-span-2">
                  <summary className="flex cursor-pointer list-none items-start justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block font-semibold">{f.name}</span>
                      <span className="mt-0.5 block text-xs text-stone-500">{num(famTotal(f))} productos · {f.fields.length} características{f.subs.length ? ` · ${f.subs.length} ${f.subs.length === 1 ? "grupo" : "grupos"}` : ""}</span>
                      {f.subs.length > 0 && <span className="mt-2 flex flex-wrap gap-1">{f.subs.map((s) => <span key={s.id} className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-700">{s.name} · {num(famTotal(s))}</span>)}</span>}
                    </span>
                    <span className="shrink-0 text-xs font-semibold text-[var(--ork-violet)] group-open:hidden">{canWrite ? "Editar" : "Ver"}</span>
                  </summary>
                  <div className="mt-4 grid gap-4 border-t border-stone-100 pt-4 lg:grid-cols-2">
                    <ActionForm action={saveFamilyAction} className="space-y-2">
                      <input type="hidden" name="id" value={f.id} />
                      <label className={label}>Nombre<input name="name" defaultValue={f.name} required disabled={!canWrite} className={field} /></label>
                      <div className={label}>Características de la familia<TemplateEditor key={JSON.stringify(f.fields)} initial={f.fields} disabled={!canWrite} /></div>
                      {canWrite && <SubmitButton className={btn.small} pendingText="…">Guardar</SubmitButton>}
                    </ActionForm>
                    <div className="space-y-3">
                      <p className="text-xs font-medium text-stone-600">Grupos de inventario y subgrupos</p>
                      {f.subs.map((g) => (
                        <div key={g.id} className="space-y-2 rounded-xl border border-stone-200 p-3">
                          <NameRow id={g.id} parentId={f.id} name={g.name} kind="grupo" canWrite={canWrite} />
                          <div className="space-y-2 border-l-2 border-stone-100 pl-3">
                            {g.subs.map((s) => <NameRow key={s.id} id={s.id} parentId={g.id} name={s.name} kind="subgrupo" canWrite={canWrite} />)}
                            {canWrite && <NewRow parentId={g.id} kind="subgrupo" />}
                          </div>
                        </div>
                      ))}
                      {canWrite && <NewRow parentId={f.id} kind="grupo" />}
                      {canWrite && (
                        <ActionForm action={archiveFamilyAction} className="pt-2">
                          <input type="hidden" name="id" value={f.id} />
                          <SubmitButton className="text-xs text-stone-500 hover:text-rose-600" pendingText="…">Archivar familia</SubmitButton>
                        </ActionForm>
                      )}
                    </div>
                  </div>
                </details>
              ))}
            </section>
          )}

          {/* Clasificar en bloque */}
          {canWrite && tree.length > 0 && (
            <section className="rounded-2xl border border-[var(--ork-rule)] bg-white p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold uppercase tracking-[0.12em] text-stone-700">Clasificar productos</h2>
                <Link href="/products/families?none=1" className="text-xs font-semibold text-[var(--ork-violet)] hover:underline">{num(unassigned)} sin familia →</Link>
              </div>
              <p className="mt-1 text-sm text-stone-500">Busca (por ejemplo «abrazadera»), marca los productos y elige su familia, grupo o subgrupo. Queda registrado en el historial de cada uno.</p>
              <form className="mt-3 flex gap-2">
                <input name="q" defaultValue={q} placeholder="Buscar por nombre, SKU o categoría…" aria-label="Buscar productos para clasificar" className={`${field} max-w-sm`} />
                {onlyNone && <input type="hidden" name="none" value="1" />}
                <button className={btn.small}>Buscar</button>
              </form>
              {(q || onlyNone) && (
                found.length === 0 ? <p className="mt-3 text-sm text-stone-500">Sin resultados.</p> : (
                  <ActionForm action={assignFamilyAction} className="mt-3 space-y-3">
                    <div className="max-h-96 overflow-y-auto rounded-lg border border-stone-200">
                      <table className="w-full text-sm"><tbody>{found.map((p) => (
                        <tr key={p.id} className="border-b border-stone-100 last:border-0">
                          <td className="w-8 py-1.5 pl-3"><input type="checkbox" name="pick" value={p.id} defaultChecked={!p.familyId} aria-label={`Clasificar ${p.name}`} className="h-4 w-4 accent-[var(--ork-violet)]" /></td>
                          <td className="py-1.5"><span className="font-medium">{p.name}</span> <span className="font-mono text-xs text-stone-500">{p.sku}</span></td>
                          <td className="pr-3 text-right text-xs text-stone-500">{p.familyId ? famLabel.get(p.familyId) ?? "—" : p.category ? `Categoría: ${p.category}` : "Sin clasificar"}</td>
                        </tr>
                      ))}</tbody></table>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select name="familyId" required className={`${field} max-w-xs`} aria-label="Familia, grupo o subgrupo a asignar">
                        <option value="">Elige familia, grupo o subgrupo…</option>
                        {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                      </select>
                      <SubmitButton className={btn.primary} pendingText="Clasificando…">Asignar a los marcados</SubmitButton>
                      {found.length === 200 && <span className="text-xs text-stone-500">Se muestran los primeros 200: afina la búsqueda.</span>}
                    </div>
                  </ActionForm>
                )
              )}
            </section>
          )}
        </div>

        {canWrite && (
          <aside className="xl:sticky xl:top-20 xl:self-start">
            <ActionForm action={saveFamilyAction} className="space-y-3 rounded-2xl border border-[var(--ork-rule)] bg-white p-5">
              <h2 className="text-sm font-semibold uppercase tracking-[0.12em] text-stone-700">Nueva familia, grupo o subgrupo</h2>
              <label className={label}>Nombre<input name="name" required placeholder="Construcción" className={field} /></label>
              <label className={label}>Dentro de (opcional)
                <select name="parentId" className={field}><option value="">— Es una familia principal —</option>{options.filter((o) => o.path.length < 3).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
              </label>
              <div className={label}>Características <span className="font-normal text-stone-400">(opcional)</span><TemplateEditor /></div>
              <SubmitButton className={btn.primary} pendingText="Creando…">Crear</SubmitButton>
            </ActionForm>
          </aside>
        )}
      </div>
    </>
  );
}

/** Renombrar o archivar un grupo o subgrupo. */
function NameRow({ id, parentId, name, kind, canWrite }: { id: string; parentId: string; name: string; kind: string; canWrite: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ActionForm action={saveFamilyAction} className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <input type="hidden" name="id" value={id} /><input type="hidden" name="parentId" value={parentId} />
        <input name="name" defaultValue={name} required maxLength={80} disabled={!canWrite} aria-label={`Nombre del ${kind}`} className={`${field} min-w-32 flex-1`} />
        {canWrite && <SubmitButton className={btn.small} pendingText="…">Guardar</SubmitButton>}
      </ActionForm>
      {canWrite && (
        <ActionForm action={archiveFamilyAction}>
          <input type="hidden" name="id" value={id} />
          <SubmitButton className="text-xs text-stone-500 hover:text-rose-600" pendingText="…">Archivar<span className="sr-only"> {name}</span></SubmitButton>
        </ActionForm>
      )}
    </div>
  );
}

function NewRow({ parentId, kind }: { parentId: string; kind: string }) {
  return (
    <ActionForm action={saveFamilyAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="parentId" value={parentId} />
      <input name="name" required maxLength={80} placeholder={`Nuevo ${kind}`} aria-label={`Nuevo ${kind}`} className={`${field} min-w-32 flex-1`} />
      <SubmitButton className={btn.small} pendingText="…">Agregar</SubmitButton>
    </ActionForm>
  );
}
