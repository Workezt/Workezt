import type { ReactNode } from "react";
import { isBlock, type FieldDef, type FormDef } from "@/lib/forms/types";
import { SignaturesView, TermsView } from "./fields";

const th = "border border-stone-400 bg-stone-100 px-2 py-1 text-left font-semibold";
const tc = "border border-stone-300 px-2 py-1 align-top";

/** Cuerpo de un formato en blanco para diligenciar a mano: mismos campos que en la app. */
export function BlankFormBody({ def, header }: { def: FormDef; header: ReactNode }) {
  const groups: { title?: string; fields: FieldDef[] }[] = [];
  for (const f of def.fields) {
    const last = groups[groups.length - 1];
    if (last && last.title === f.section) last.fields.push(f);
    else groups.push({ title: f.section, fields: [f] });
  }
  return (
    <main className="mx-auto max-w-[900px] bg-white p-8 text-xs text-stone-900 print:p-0">
      {header}
      <TermsView def={def} print />
      {groups.map((g, gi) => (
        <section key={gi} className="mb-4">
          {g.title && <h2 className="mb-1 border-b border-stone-400 pb-0.5 text-[11px] font-bold uppercase tracking-wide">{g.title}</h2>}
          {g.fields.some((f) => !isBlock(f)) && (
            <table className="mb-3 w-full border-collapse">
              <tbody>
                {pairs(g.fields.filter((f) => !isBlock(f))).map((row, i) => (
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
          )}
          {g.fields.filter(isBlock).map((f) => (
            <div key={f.key} className="mb-3">
              <p className="mb-1 font-semibold">{f.label}</p>
              {f.type === "checklist" && (
                <table className="w-full border-collapse">
                  <thead><tr><th className={th}>Ítem</th><th className={th}>C</th><th className={th}>NC</th><th className={th}>N/A</th><th className={th}>Observación</th></tr></thead>
                  <tbody>{f.items.map((it) => <tr key={it} className="break-inside-avoid"><td className={tc}>{it}</td><td className={`${tc} w-8`} /><td className={`${tc} w-8`} /><td className={`${tc} w-8`} /><td className={`${tc} w-48`} /></tr>)}</tbody>
                </table>
              )}
              {f.type === "rows" && (
                <table className="w-full border-collapse">
                  <thead><tr>{f.columns.map((c) => <th key={c.key} className={th}>{c.label}{c.options ? <span className="block font-normal text-stone-500">{c.options.join(" / ")}</span> : null}</th>)}</tr></thead>
                  <tbody>{Array.from({ length: f.rows ?? 4 }, (_, i) => <tr key={i}>{f.columns.map((c) => <td key={c.key} className={`${tc} h-7`} />)}</tr>)}</tbody>
                </table>
              )}
              {f.type === "employees" && (
                <table className="w-full border-collapse">
                  <thead><tr>{["#", "Nombre", "Documento", "Cargo", "Firma"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                  <tbody>{Array.from({ length: 15 }, (_, i) => <tr key={i}><td className={`${tc} h-7 w-8`}>{i + 1}</td><td className={tc} /><td className={tc} /><td className={tc} /><td className={`${tc} w-40`} /></tr>)}</tbody>
                </table>
              )}
            </div>
          ))}
        </section>
      ))}
      <footer className="mt-12"><SignaturesView def={def} signatures={[]} print /></footer>
    </main>
  );
}

/** Campos cortos de a dos por fila; los largos ocupan la fila completa. */
function pairs(fields: FieldDef[]) {
  const long = (f: FieldDef) => f.type === "textarea" || f.wide || ((f.type === "select" || f.type === "multi") && f.options.length > 4);
  const rows: FieldDef[][] = [];
  for (const f of fields) {
    const last = rows[rows.length - 1];
    if (long(f)) rows.push([f]);
    else if (last && last.length === 1 && !long(last[0])) last.push(f);
    else rows.push([f]);
  }
  return rows;
}
