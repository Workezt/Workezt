import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn } from "@/components/ui";
import { money, num } from "@/lib/ui/format";
import type { variantCandidates, variantSummary } from "@/lib/apps/variants";
import { createVariantsAction, linkVariantsAction, unlinkVariantAction } from "../actions";

type Summary = Awaited<ReturnType<typeof variantSummary>>;
type Candidate = Awaited<ReturnType<typeof variantCandidates>>[number];
const field = "w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm outline-none focus:border-[var(--ork-violet)]";
const summaryCls = "cursor-pointer select-none text-sm font-semibold text-[var(--ork-violet)] hover:underline";

const Values = ({ values }: { values: Record<string, string> }) => (
  <span className="flex flex-wrap gap-1">
    {Object.entries(values).map(([k, v]) => <span key={k} className="rounded-full bg-[var(--ork-violet)]/10 px-2 py-0.5 text-xs" title={k}>{v}</span>)}
  </span>
);

/** Variantes del producto principal: las que tiene, crear nuevas y agrupar productos sueltos que ya existen. */
export function VariantsCard({ productId, unit, currency, sum, candidates, attributes, canWrite }: {
  productId: string; unit: string; currency: string; sum: Summary; candidates: Candidate[];
  attributes: { id: string; name: string; values: string[] }[]; canWrite: boolean;
}) {
  const has = sum.variants.length > 0;
  return (
    <section id="variantes" className="scroll-mt-24 rounded-2xl border border-[var(--ork-rule)] bg-white p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-[0.12em] text-stone-700">Variantes</h2>
        {has && (
          <p className="text-sm text-stone-600">
            {sum.variants.length} {sum.variants.length === 1 ? "variante" : "variantes"} · {num(sum.totalStock)} {unit} en total · {sum.minPrice === sum.maxPrice ? money(sum.minPrice, currency) : `${money(sum.minPrice, currency)} – ${money(sum.maxPrice, currency)}`}
          </p>
        )}
      </div>
      {!has && <p className="mt-1 text-sm text-stone-500">¿Este producto viene en varias tallas, medidas o colores? Crea sus variantes aquí: cada una tiene su propio SKU, precio y existencias.</p>}

      {has && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead><tr className="text-left text-[13px] font-semibold"><th className="py-1.5">Variante</th><th>SKU</th><th className="text-right">Precio</th><th className="text-right">Existencias</th>{canWrite && <th />}</tr></thead>
            <tbody>{sum.variants.map((v) => (
              <tr key={v.id} className={`border-t border-stone-100 ${v.active ? "" : "opacity-50"}`}>
                <td className="py-1.5"><Link href={`/products/${v.id}`} className="hover:underline">{Object.keys(v.values).length ? <Values values={v.values} /> : v.name}</Link></td>
                <td className="font-mono text-xs">{v.sku}</td>
                <td className="text-right tabular-nums">{money(v.price, currency)}</td>
                <td className="text-right tabular-nums">{num(v.stock)} {v.unit}</td>
                {canWrite && (
                  <td className="pl-2 text-right">
                    <form action={unlinkVariantAction}><input type="hidden" name="id" value={v.id} />
                      <button className="text-xs text-stone-500 hover:text-rose-600" title="Vuelve a ser un producto independiente. No se borra nada.">Desvincular</button></form>
                  </td>
                )}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}

      {canWrite && candidates.length > 0 && (
        <details className="mt-5 rounded-xl border border-amber-200 bg-amber-50/60 p-4" open={!has}>
          <summary className={summaryCls}>Encontramos {candidates.length} producto(s) parecidos que podrían ser variantes de este</summary>
          <p className="mt-2 text-xs text-stone-600">Se agrupan bajo este producto conservando su SKU, existencias e historial; no se borra ni se crea nada nuevo. Revisa el valor de cada uno y desmarca los que no correspondan. Puedes desvincularlos después.</p>
          <ActionForm action={linkVariantsAction} className="mt-3 space-y-3">
            <input type="hidden" name="parentId" value={productId} />
            <label className="block max-w-xs text-xs text-stone-600">¿Qué los diferencia?
              <input name="attribute" required list="variant-attrs" placeholder="Medida, Talla, Color…" className={field} />
            </label>
            <datalist id="variant-attrs">{attributes.map((a) => <option key={a.id} value={a.name} />)}</datalist>
            <div className="max-h-80 overflow-y-auto rounded-lg border border-stone-200 bg-white">
              <table className="w-full text-sm">
                <tbody>{candidates.map((c) => (
                  <tr key={c.id} className="border-b border-stone-100 last:border-0">
                    <td className="w-8 py-1.5 pl-3"><input type="checkbox" name="pick" value={c.id} defaultChecked aria-label={`Agrupar ${c.name}`} className="h-4 w-4 accent-[var(--ork-violet)]" /></td>
                    <td className="py-1.5 pr-2"><span className="font-medium">{c.name}</span> <span className="font-mono text-xs text-stone-500">{c.sku}</span></td>
                    <td className="w-40 py-1.5 pr-3"><input name={`value:${c.id}`} defaultValue={c.suggested} aria-label={`Valor de ${c.name}`} className={field} /></td>
                    <td className="w-24 pr-3 text-right text-xs tabular-nums text-stone-500">{num(c.stock)} {unit}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <SubmitButton className={btn.primary} pendingText="Agrupando…">Agrupar como variantes</SubmitButton>
          </ActionForm>
        </details>
      )}

      {canWrite && (
        <details className="mt-5" open={!has && candidates.length === 0}>
          <summary className={summaryCls}>+ Crear variantes nuevas</summary>
          <ActionForm action={createVariantsAction} className="mt-3 space-y-4">
            <input type="hidden" name="productId" value={productId} />
            {attributes.map((a) => (
              <fieldset key={a.id}>
                <legend className="mb-1 text-xs font-medium text-stone-600">{a.name}</legend>
                <div className="flex flex-wrap gap-2">{a.values.map((v) => (
                  <label key={v} className="flex items-center gap-1.5 rounded-full border border-stone-300 px-3 py-1 text-sm"><input type="checkbox" name={`attr:${a.name}`} value={v} className="accent-[var(--ork-violet)]" /> {v}</label>
                ))}</div>
              </fieldset>
            ))}
            <div className="grid gap-2 sm:grid-cols-[200px_minmax(0,1fr)]">
              <label className="text-xs text-stone-600">{attributes.length ? "U otra característica" : "¿Qué cambia entre variantes?"}<input name="newAttr" placeholder="Talla" className={field} /></label>
              <label className="text-xs text-stone-600">Valores, separados por coma<input name="newValues" placeholder="S, M, L, XL" className={field} /></label>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <SubmitButton className={btn.primary} pendingText="Creando…">Crear variantes</SubmitButton>
              <span className="text-xs text-stone-500">Copian precio, costo, IVA y categoría de este producto; luego ajustas cada una.</span>
            </div>
          </ActionForm>
        </details>
      )}
    </section>
  );
}

/** Aviso en la ficha de una variante: a qué producto pertenece y sus hermanas. */
export function VariantOfBanner({ parent, values, siblings }: {
  parent: { id: string; name: string; sku: string }; values: Record<string, string>; siblings: { id: string; name: string; values: Record<string, string> }[];
}) {
  return (
    <section className="rounded-2xl border border-[var(--ork-rule)] bg-white px-5 py-4 text-sm">
      <p>Variante de <Link href={`/products/${parent.id}`} className="font-semibold text-[var(--ork-violet)] hover:underline">{parent.name}</Link> <span className="font-mono text-xs text-stone-500">{parent.sku}</span></p>
      {Object.keys(values).length > 0 && <div className="mt-1.5"><Values values={values} /></div>}
      {siblings.length > 0 && (
        <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-stone-500">Otras:
          {siblings.map((s) => <Link key={s.id} href={`/products/${s.id}`} className="rounded-full border border-stone-200 px-2 py-0.5 hover:border-[var(--ork-violet)]">{Object.values(s.values).join(" · ") || s.name}</Link>)}
        </p>
      )}
    </section>
  );
}
