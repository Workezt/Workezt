import type { ReactNode } from "react";
import { Badge, Field, input } from "@/components/ui";
import { SignatureField } from "@/components/signature-field";
import { coDate, coDateTime, coDay } from "@/lib/apps/sst/dates";
import { isBlock, scoreOf, type ChecklistValue, type FieldDef, type FormDef, type Lookups, type RowValue, type Signature } from "@/lib/forms/types";

/** Vistas compartidas del motor de formatos (lib/forms): diligenciar, ver, firmar e imprimir. */

export type Person = { id: string; name: string; position: string | null; documentNumber?: string | null };

const s = (v: unknown) => (v == null ? "" : String(v));
/** Fecha «AAAA-MM-DD» del formulario como día en Colombia (sin correrse por la zona horaria del servidor). */
const day = (v: string) => coDate(v);
/** Hoy en Colombia (después de las 7 p. m. el servidor en UTC ya va en el día siguiente) */
const today = () => coDay();

/** Campos agrupados por su sección, en el orden del catálogo. */
function sectionsOf(fields: FieldDef[]) {
  const out: { title?: string; fields: FieldDef[] }[] = [];
  for (const f of fields) {
    const last = out[out.length - 1];
    if (last && last.title === f.section) last.fields.push(f);
    else out.push({ title: f.section, fields: [f] });
  }
  return out;
}

/** Texto legal del formato (autorizaciones, declaraciones). */
export function TermsView({ def, print = false }: { def: FormDef; print?: boolean }) {
  if (!def.terms?.length) return null;
  return (
    <div className={print ? "mb-4 space-y-1.5 text-justify text-[11px] leading-snug" : "max-h-72 space-y-2 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm leading-relaxed text-slate-700"}>
      {def.terms.map((t, i) => <p key={i}>{t}</p>)}
    </div>
  );
}

/** Campos editables de un formato (nombres `f.<campo>`), con los valores actuales al editar. */
export function FormFields({ def, values = {}, people, lookups = {} }: { def: FormDef; values?: Record<string, unknown>; people: Person[]; lookups?: Lookups }) {
  return (
    <div className="space-y-6">
      <TermsView def={def} />
      {sectionsOf(def.fields).map((sec, i) => (
        <div key={i}>
          {sec.title && <h3 className="mb-3 border-b border-slate-100 pb-1.5 text-sm font-semibold text-[var(--ork-ink)]">{sec.title}</h3>}
          <div className="grid gap-4 sm:grid-cols-2">
            {sec.fields.map((f) => (
              <div key={f.key} className={f.wide || isBlock(f) || ["textarea", "multi"].includes(f.type) ? "sm:col-span-2" : ""}>
                <FieldInput f={f} value={values[f.key]} people={people} lookups={lookups} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function FieldInput({ f, value, people, lookups }: { f: FieldDef; value: unknown; people: Person[]; lookups: Lookups }) {
  const n = `f.${f.key}`;
  const req = "required" in f && f.required;
  const label = `${f.label}${req ? " *" : ""}`;
  switch (f.type) {
    case "textarea":
      return <Field label={label} hint={f.hint}><textarea name={n} rows={3} required={req} defaultValue={s(value)} className={input} /></Field>;
    case "date":
      return <Field label={label} hint={f.hint}><input type="date" name={n} required={req} defaultValue={s(value) || (f.key === "date" ? today() : "")} className={input} /></Field>;
    case "datetime":
      return <Field label={label} hint={f.hint}><input type="datetime-local" name={n} required={req} defaultValue={s(value)} className={input} /></Field>;
    case "number":
      return <Field label={label} hint={f.hint}><input type="number" step="any" min="0" name={n} required={req} defaultValue={s(value)} className={input} /></Field>;
    case "select":
      return (
        <Field label={label} hint={f.hint}>
          <select name={n} required={req} defaultValue={s(value)} className={input}>
            <option value="">Sin seleccionar</option>
            {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
      );
    case "lookup": {
      const list = lookups[f.source] ?? [];
      const empty = { process: "Crea los procesos en Calidad → Procesos", customer: "Registra los clientes en CRM", supplier: "Registra los proveedores en Compras" }[f.source];
      return (
        <Field label={label} hint={f.hint ?? (list.length ? undefined : empty)}>
          <select name={n} required={req} defaultValue={s(value)} className={input}>
            <option value="">Sin seleccionar</option>
            {list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
      );
    }
    case "employee":
      return (
        <Field label={label} hint={f.hint ?? (people.length ? undefined : "Registra los trabajadores en Talento humano")}>
          <select name={n} required={req} defaultValue={s(value)} className={input}>
            <option value="">Sin seleccionar</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.position ? ` · ${p.position}` : ""}</option>)}
          </select>
        </Field>
      );
    case "multi":
    case "employees": {
      const sel = new Set(Array.isArray(value) ? value.map(String) : []);
      const opts = f.type === "multi" ? f.options : people.map((p) => ({ value: p.id, label: `${p.name}${p.position ? ` · ${p.position}` : ""}` }));
      return (
        <fieldset>
          <legend className="mb-1 block text-xs font-medium text-slate-600">{f.label}</legend>
          {f.hint && <p className="mb-1 text-xs text-slate-400">{f.hint}</p>}
          {opts.length === 0 ? <p className="text-xs text-slate-400">Registra los trabajadores en Talento humano para elegirlos aquí.</p> : (
            <div className="grid max-h-56 gap-1 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2 sm:grid-cols-2">
              {opts.map((o) => (
                <label key={o.value} className="flex items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-slate-50">
                  <input type="checkbox" name={n} value={o.value} defaultChecked={sel.has(o.value)} /> {o.label}
                </label>
              ))}
            </div>
          )}
        </fieldset>
      );
    }
    case "checklist": {
      const v = (value ?? {}) as ChecklistValue;
      return (
        <fieldset>
          <legend className="mb-1 block text-xs font-medium text-slate-600">{f.label}</legend>
          {f.hint && <p className="mb-1 text-xs text-slate-400">{f.hint}</p>}
          <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
            {f.items.map((item, i) => (
              <div key={i} className="grid gap-2 px-3 py-2 sm:grid-cols-[1fr_auto_14rem] sm:items-center">
                <span className="text-sm">{item}</span>
                <div className="flex gap-3 text-xs">
                  {(["C", "NC", "NA"] as const).map((a) => (
                    <label key={a} className="flex items-center gap-1"><input type="radio" name={`${n}.${i}`} value={a} defaultChecked={v[i]?.a === a} />{a === "C" ? "Cumple" : a === "NC" ? "No cumple" : "N/A"}</label>
                  ))}
                </div>
                <input name={`${n}.${i}.obs`} placeholder="Observación" defaultValue={v[i]?.obs ?? ""} className={`${input} py-1 text-xs`} />
              </div>
            ))}
          </div>
        </fieldset>
      );
    }
    case "rows": {
      const rows = Array.isArray(value) ? (value as RowValue[]) : [];
      const count = Math.max(f.rows ?? 4, rows.length + 2);
      const cell = "w-full min-w-24 rounded-md border border-slate-200 bg-white px-1.5 py-1 text-sm text-slate-900 outline-none focus:border-[var(--brand)] focus:ring-1 focus:ring-[var(--brand)]/30";
      return (
        <fieldset>
          <legend className="mb-1 block text-xs font-medium text-slate-600">{f.label}</legend>
          {f.hint && <p className="mb-1 text-xs text-slate-400">{f.hint}</p>}
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-slate-200 text-left text-xs text-slate-500">{f.columns.map((c) => <th key={c.key} className="px-2 py-1.5 font-medium">{c.label}</th>)}</tr></thead>
              <tbody>
                {Array.from({ length: count }, (_, i) => (
                  <tr key={i} className="border-b border-slate-100 last:border-0">
                    {f.columns.map((c) => (
                      <td key={c.key} className="p-1">
                        {c.options ? (
                          <select name={`${n}.${i}.${c.key}`} defaultValue={rows[i]?.[c.key] ?? ""} className={cell}>
                            <option value="" />
                            {c.options.map((o) => <option key={o} value={o}>{o}</option>)}
                          </select>
                        ) : (
                          <input name={`${n}.${i}.${c.key}`} type={c.type === "date" ? "date" : c.type === "number" ? "number" : "text"} step="any" defaultValue={rows[i]?.[c.key] ?? ""} className={cell} />
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </fieldset>
      );
    }
    default:
      return <Field label={label} hint={f.hint}><input name={n} required={req} defaultValue={s(value)} className={input} /></Field>;
  }
}

/** Campos de firma que pide el formato (solo los que aún no están firmados). */
export function SignatureInputs({ def, signed = [] }: { def: FormDef; signed?: Signature[] }) {
  const missing = (def.signatures ?? []).filter((x) => !signed.some((y) => y.role === x.role));
  if (!missing.length) return null;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {missing.map((x) => (
        <div key={x.role} className="space-y-2">
          <SignatureField name={`sig.${x.role}`} label={`Firma: ${x.label}`} />
          <input name={`sig.${x.role}.name`} placeholder={`Nombre de quien firma (${x.label.toLowerCase()})`} className={input} />
        </div>
      ))}
    </div>
  );
}

/** Valor legible de un campo (detalle e impresión). */
export function fieldText(f: FieldDef, v: unknown, people: Map<string, Person>, lookups: Lookups = {}): ReactNode {
  if (v == null || v === "" || (Array.isArray(v) && !v.length)) return <span className="text-slate-400">—</span>;
  switch (f.type) {
    case "date": return day(String(v));
    case "datetime": return coDateTime(String(v));
    case "select": return f.options.find((o) => o.value === v)?.label ?? String(v);
    case "lookup": return lookups[f.source]?.find((o) => o.value === v)?.label ?? "Registro eliminado";
    case "employee": return people.get(String(v))?.name ?? "Trabajador retirado";
    case "multi": return (v as string[]).join(", ");
    case "employees": return (v as string[]).map((id) => people.get(id)?.name ?? "—").join(", ");
    default: return String(v);
  }
}

/** Puntajes calculados del registro. */
export function ScoresView({ def, data, print = false }: { def: FormDef; data: Record<string, unknown>; print?: boolean }) {
  const rows = (def.scores ?? []).map((sc) => ({ sc, r: scoreOf(sc, data) })).filter((x) => x.r);
  if (!rows.length) return null;
  return (
    <div className={`flex flex-wrap items-center gap-x-6 gap-y-2 p-3 ${print ? "border border-stone-300" : "rounded-lg border border-slate-200 bg-slate-50"}`}>
      {rows.map(({ sc, r }) => (
        <span key={sc.label} className="flex items-center gap-2">
          {sc.label}: <b>{r!.value}{sc.max ? ` de ${sc.max}` : ""}</b>
          {r!.band && (print ? <b>({r!.band.label})</b> : <Badge tone={r!.band.tone}>{r!.band.label}</Badge>)}
        </span>
      ))}
    </div>
  );
}

/**
 * Vista de solo lectura de un registro. `print`: estilo de papel (bordes y sin color).
 * `summary`: bloque propio del módulo (p. ej. el nivel de riesgo GTC 45 del SG-SST).
 */
export function RecordView({ def, data, people, lookups = {}, print = false, summary }: { def: FormDef; data: Record<string, unknown>; people: Person[]; lookups?: Lookups; print?: boolean; summary?: ReactNode }) {
  const pmap = new Map(people.map((p) => [p.id, p]));
  const box = print ? "border border-stone-300" : "rounded-lg border border-slate-200";
  const th = print ? "border border-stone-400 bg-stone-100 px-2 py-1 text-left font-semibold" : "px-3 py-1.5 text-left text-xs font-medium text-slate-500";
  const tc = print ? "border border-stone-300 px-2 py-1 align-top" : "px-3 py-1.5 align-top";
  const label = print ? "mb-1 font-semibold" : "mb-1 text-xs text-slate-500";
  return (
    <div className="space-y-4">
      <TermsView def={def} print={print} />
      {sectionsOf(def.fields).map((sec, si) => {
        const simple = sec.fields.filter((f) => !isBlock(f));
        const complex = sec.fields.filter(isBlock);
        return (
          <div key={si} className="space-y-4">
            {sec.title && <h3 className={print ? "border-b border-stone-400 pb-0.5 text-[11px] font-bold uppercase tracking-wide" : "border-b border-slate-100 pb-1.5 text-sm font-semibold text-[var(--ork-ink)]"}>{sec.title}</h3>}
            {simple.length > 0 && (
              <dl className={`grid gap-x-6 gap-y-3 ${print ? "grid-cols-3" : "sm:grid-cols-2"}`}>
                {simple.map((f) => (
                  <div key={f.key} className={f.type === "textarea" || f.wide ? (print ? "col-span-3" : "sm:col-span-2") : ""}>
                    <dt className={print ? "text-[10px] uppercase text-stone-500" : "text-xs text-slate-500"}>{f.label}</dt>
                    <dd className="whitespace-pre-wrap">{fieldText(f, data[f.key], pmap, lookups)}</dd>
                  </div>
                ))}
              </dl>
            )}
            {complex.map((f) => {
              const v = data[f.key];
              if (f.type === "employees") {
                const ids = Array.isArray(v) ? (v as string[]) : [];
                return (
                  <div key={f.key}>
                    <p className={label}>{f.label} ({ids.length})</p>
                    {print ? (
                      <table className="w-full border-collapse">
                        <thead><tr>{["#", "Nombre", "Documento", "Cargo", "Firma"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                        <tbody>{ids.map((id, i) => { const p = pmap.get(id); return <tr key={id} className="break-inside-avoid"><td className={tc}>{i + 1}</td><td className={tc}>{p?.name}</td><td className={tc}>{p?.documentNumber}</td><td className={tc}>{p?.position}</td><td className={`${tc} w-40`} /></tr>; })}</tbody>
                      </table>
                    ) : <p>{fieldText(f, v, pmap)}</p>}
                  </div>
                );
              }
              if (f.type === "checklist") {
                const c = (v ?? {}) as ChecklistValue;
                return (
                  <div key={f.key}>
                    <p className={label}>{f.label}</p>
                    <table className={`w-full ${print ? "border-collapse" : `${box} overflow-hidden text-sm`}`}>
                      <thead><tr><th className={th}>Ítem</th><th className={th}>C</th><th className={th}>NC</th><th className={th}>N/A</th><th className={th}>Observación</th></tr></thead>
                      <tbody className={print ? "" : "divide-y divide-slate-100"}>{f.items.map((it, i) => (
                        <tr key={i} className="break-inside-avoid">
                          <td className={tc}>{it}</td>
                          {(["C", "NC", "NA"] as const).map((a) => (
                            <td key={a} className={`${tc} w-10 text-center ${print || c[i]?.a !== a ? "" : a === "NC" ? "font-bold text-rose-600" : a === "C" ? "font-bold text-emerald-600" : "text-slate-500"}`}>
                              {c[i]?.a === a ? (print ? "X" : a === "C" ? "✓" : a === "NC" ? "✕" : "–") : ""}
                            </td>
                          ))}
                          <td className={tc}>{c[i]?.obs}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                );
              }
              if (f.type !== "rows") return null;
              const rows = Array.isArray(v) ? (v as RowValue[]) : [];
              const shown = print ? [...rows, ...Array.from({ length: Math.max(0, 3 - rows.length) }, () => ({}) as RowValue)] : rows;
              if (!print && !rows.length) return null;
              return (
                <div key={f.key}>
                  <p className={label}>{f.label}</p>
                  <div className={print ? "" : "overflow-x-auto"}>
                    <table className={`w-full ${print ? "border-collapse" : `${box} text-sm`}`}>
                      <thead><tr>{f.columns.map((c) => <th key={c.key} className={th}>{c.label}</th>)}</tr></thead>
                      <tbody className={print ? "" : "divide-y divide-slate-100"}>{shown.map((r, i) => (
                        <tr key={i} className="break-inside-avoid">{f.columns.map((c) => <td key={c.key} className={`${tc} ${print ? "h-7" : ""}`}>{c.type === "date" && r[c.key] ? day(r[c.key]) : r[c.key]}</td>)}</tr>
                      ))}</tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
      {summary}
      <ScoresView def={def} data={data} print={print} />
    </div>
  );
}

/** Firmas registradas (imagen, nombre y fecha). */
export function SignaturesView({ def, signatures, print = false }: { def: FormDef; signatures: Signature[]; print?: boolean }) {
  const roles = def.signatures ?? [];
  if (!roles.length) return null;
  return (
    <div className={`grid gap-6 ${print ? "grid-cols-3" : "sm:grid-cols-3"}`}>
      {roles.map((r) => {
        const sig = signatures.find((x) => x.role === r.role);
        return (
          <div key={r.role} className="text-xs">
            {/* eslint-disable-next-line @next/next/no-img-element -- firma en data URL */}
            <div className="flex h-20 items-end">{sig ? <img src={sig.image} alt={`Firma de ${sig.name}`} className="max-h-20 rounded" style={{ backgroundColor: "#ffffff" }} /> : null}</div>
            <div className={`border-t pt-1 ${print ? "border-stone-500" : "border-slate-300"}`}>
              <p className="font-medium">{r.label}</p>
              <p className="text-slate-500">{sig ? `${sig.name} · ${coDate(sig.signedAt)}` : "Nombre, firma y fecha"}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
