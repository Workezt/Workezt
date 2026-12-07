import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { PrintButton } from "@/components/print-button";
import { formOf, type FieldDef } from "@/lib/apps/sst/catalog";
import { SignaturesView } from "@/app/(app)/sst/_ui/fields";

export const metadata = { title: "Formato SG-SST" };

const th = "border border-stone-400 bg-stone-100 px-2 py-1 text-left font-semibold";
const tc = "border border-stone-300 px-2 py-1 align-top";

/** Formato en blanco para diligenciar a mano: mismos campos que en la app. */
export default async function BlankForm({ params }: PageProps<"/print/sst/form/[form]">) {
  const ctx = await requireModule("sst", "sst.read");
  const { form } = await params;
  const def = formOf(form);
  if (!def) notFound();
  const simple = def.fields.filter((f) => !["checklist", "rows", "employees"].includes(f.type));
  const complex = def.fields.filter((f) => ["checklist", "rows", "employees"].includes(f.type));
  return (
    <main className="mx-auto max-w-[900px] bg-white p-8 text-xs text-stone-900 print:p-0">
      <header className="mb-5 flex items-end justify-between gap-4 border-b-2 border-stone-800 pb-2">
        <div>
          <p className="uppercase tracking-widest text-stone-500">{ctx.org.name} · Sistema de Gestión de SST</p>
          <h1 className="font-display text-2xl leading-tight">{def.name}</h1>
          <p className="mt-1">{def.norm} · Código: {def.prefix}-______ · Versión 1</p>
        </div>
        <span className="print:hidden"><PrintButton /></span>
      </header>
      <table className="mb-4 w-full border-collapse">
        <tbody>
          {pairs(simple).map((row, i) => (
            <tr key={i} className="break-inside-avoid">
              {row.map((f) => (
                <td key={f.key} colSpan={row.length === 1 ? 2 : 1} className={`${tc} ${f.type === "textarea" ? "h-20" : "h-10"} w-1/2`}>
                  <p className="text-[10px] uppercase text-stone-500">{f.label}</p>
                  {(f.type === "select" || f.type === "multi") && <p className="mt-0.5">{f.options.map((o) => `☐ ${o.label}`).join("   ")}</p>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {complex.map((f) => (
        <section key={f.key} className="mb-4">
          <p className="mb-1 font-semibold">{f.label}</p>
          {f.type === "checklist" && (
            <table className="w-full border-collapse">
              <thead><tr><th className={th}>Ítem</th><th className={th}>C</th><th className={th}>NC</th><th className={th}>N/A</th><th className={th}>Observación</th></tr></thead>
              <tbody>{f.items.map((it) => <tr key={it} className="break-inside-avoid"><td className={tc}>{it}</td><td className={`${tc} w-8`} /><td className={`${tc} w-8`} /><td className={`${tc} w-8`} /><td className={`${tc} w-48`} /></tr>)}</tbody>
            </table>
          )}
          {f.type === "rows" && (
            <table className="w-full border-collapse">
              <thead><tr>{f.columns.map((c) => <th key={c.key} className={th}>{c.label}</th>)}</tr></thead>
              <tbody>{Array.from({ length: f.rows ?? 4 }, (_, i) => <tr key={i}>{f.columns.map((c) => <td key={c.key} className={`${tc} h-7`} />)}</tr>)}</tbody>
            </table>
          )}
          {f.type === "employees" && (
            <table className="w-full border-collapse">
              <thead><tr>{["#", "Nombre", "Documento", "Cargo", "Firma"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>{Array.from({ length: 15 }, (_, i) => <tr key={i}><td className={`${tc} h-7 w-8`}>{i + 1}</td><td className={tc} /><td className={tc} /><td className={tc} /><td className={`${tc} w-40`} /></tr>)}</tbody>
            </table>
          )}
        </section>
      ))}
      <footer className="mt-12"><SignaturesView def={def} signatures={[]} print /></footer>
    </main>
  );
}

/** Campos cortos de a dos por fila; los largos ocupan la fila completa. */
function pairs(fields: FieldDef[]) {
  const rows: FieldDef[][] = [];
  for (const f of fields) {
    const last = rows[rows.length - 1];
    if (f.type === "textarea" || f.wide || (f.type === "select" && f.options.length > 4)) rows.push([f]);
    else if (last && last.length === 1 && !(last[0].type === "textarea" || last[0].wide || (last[0].type === "select" && last[0].options.length > 4))) last.push(f);
    else rows.push([f]);
  }
  return rows;
}
